// #5098 slice 1: the amount that may go to the company's bank is the Stripe balance minus what builders are owed minus a cushion.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  PAYOUT_CUSHION_FLOOR_CENTS, computeSafePayout, cushionCents, heldSharesCents, owedToBuildersCents, safePayoutCents,
  salesTaxNotYetDueCents, taxNotYetDueSince, disputePutBacksOwedCents, providerFeesReservedCents,
} from './lib/payout-safe-amount.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

describe('safePayoutCents (pure)', () => {
  it('subtracts what builders are owed and the cushion', () => {
    expect(safePayoutCents({ availableCents: 100000, owedCents: 30000, cushionCents: 5000 }))
      .toMatchObject({ known: true, safeCents: 65000 });
  });
  it('is zero, never negative, when builders are owed more than the balance', () => {
    expect(safePayoutCents({ availableCents: 10000, owedCents: 30000, cushionCents: 5000 })).toMatchObject({ known: true, safeCents: 0 });
  });
  it('is unknown, and pays nothing, when the balance call failed or gave no USD figure', () => {
    for (const availableCents of [null, undefined, NaN]) {
      expect(safePayoutCents({ availableCents, owedCents: 0, cushionCents: 0 })).toEqual({ known: false, safeCents: 0 });
    }
  });
});

describe('what is owed and the cushion, from the database', () => {
  it('counts every builder\'s balance and a redemption not yet at Stripe, but not a finished one', async () => {
    expect(await owedToBuildersCents(env.DB)).toBe(0);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO builders (builder_id, label, higgles_balance_cents) VALUES (?, ?, ?)').bind('pay-b1', 'b1', 4000),
      env.DB.prepare('INSERT INTO builders (builder_id, label, higgles_balance_cents) VALUES (?, ?, ?)').bind('pay-b2', 'b2', 1500),
      env.DB.prepare('INSERT INTO higgles_redemptions (redemption_id, builder_id, amount_cents, stripe_transfer_id, stripe_payout_id) VALUES (?, ?, ?, NULL, NULL)').bind('pay-r1', 'pay-b1', 700),
      env.DB.prepare('INSERT INTO higgles_redemptions (redemption_id, builder_id, amount_cents, stripe_transfer_id, stripe_payout_id) VALUES (?, ?, ?, ?, ?)').bind('pay-r2', 'pay-b1', 900, 'tr_1', 'po_1'),
    ]);
    expect(await owedToBuildersCents(env.DB)).toBe(4000 + 1500 + 700);
  });
  it('#5248: the parts of balances under a cent are owed too, and what is owed is rounded up to the cent', async () => {
    const before = await owedToBuildersCents(env.DB);
    await env.DB.prepare('UPDATE builders SET higgles_fraction_units = 400000 WHERE builder_id = ?').bind('pay-b1').run();
    expect(await owedToBuildersCents(env.DB)).toBe(before + 1); // 0.4 of a cent is owed: one whole cent is kept back
    await env.DB.prepare('UPDATE builders SET higgles_fraction_units = 700000 WHERE builder_id = ?').bind('pay-b2').run();
    expect(await owedToBuildersCents(env.DB)).toBe(before + 2); // 1.1 cents in all: two are kept back
    await env.DB.prepare('UPDATE builders SET higgles_fraction_units = 0').run();
    expect(await owedToBuildersCents(env.DB)).toBe(before);
  });
  it('keeps at least the floor, and the recent commission when that is larger', async () => {
    expect(await cushionCents(env.DB)).toBe(PAYOUT_CUSHION_FLOOR_CENTS);
    const insert = (id, commission, when) => env.DB.prepare(`
      INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, unit_price_cents, quantity, total_cents,
        commission_cents, builder_share_cents, platform_share_cents, created_at)
      VALUES (?, 'i', 't', NULL, 1, 1, 1, ?, 0, 0, ?)`).bind(id, commission, when).run();
    const now = new Date('2026-12-06T12:00:00Z');
    await insert('pay-p-recent', 8000, '2026-12-01T00:00:00.000Z');
    await insert('pay-p-old', 99999, '2026-10-01T00:00:00.000Z');
    expect(await cushionCents(env.DB, now)).toBe(8000);
  });
  it('puts the three together', async () => {
    const now = new Date('2026-12-06T12:00:00Z');
    expect(await computeSafePayout(env.DB, 50000, now)).toMatchObject({ known: true, owedCents: 6200, cushionCents: 8000, safeCents: 35800 });
    expect(await computeSafePayout(env.DB, null, now)).toEqual({ known: false, safeCents: 0, salesTaxCents: 0 });
  });
});

describe('sellers\' held shares stay in the balance (#5272)', () => {
  it('the pure figure subtracts what is held, and a missing figure changes nothing', () => {
    expect(safePayoutCents({ availableCents: 100000, owedCents: 30000, cushionCents: 5000, heldCents: 12000 }))
      .toMatchObject({ known: true, safeCents: 53000, heldCents: 12000 });
    expect(safePayoutCents({ availableCents: 100000, owedCents: 30000, cushionCents: 5000 })).toMatchObject({ safeCents: 65000, heldCents: 0 });
    expect(safePayoutCents({ availableCents: 10000, owedCents: 0, cushionCents: 0, heldCents: 99999 }).safeCents).toBe(0);
  });
  it('counts held rows only, not transferred or voided ones, and the payout figure follows', async () => {
    expect(await heldSharesCents(env.DB)).toBe(0);
    const insert = (id, cents, state) => env.DB.prepare('INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents, state) VALUES (?, ?, ?, ?)').bind(id, 's1', cents, state).run();
    await insert('h-1', 4000, 'held');
    await insert('h-2', 2500, 'held');
    await insert('h-3', 9000, 'transferred');
    await insert('h-4', 7000, 'voided');
    expect(await heldSharesCents(env.DB)).toBe(6500);
    const now = new Date('2026-12-06T12:00:00Z');
    expect(await computeSafePayout(env.DB, 50000, now)).toMatchObject({ known: true, heldCents: 6500, owedCents: 6200, safeCents: 35800 - 6500 });
  });
});

// #5921 leaf 6: money taken from a seller for a dispute they then won is sent back out of this balance; while it waits it is owed to them.
describe('put-backs owed to sellers who won a dispute (#5921)', () => {
  it('the pure figure subtracts what is owed, and a missing figure changes nothing', () => {
    expect(safePayoutCents({ availableCents: 100000, owedCents: 30000, cushionCents: 5000, disputeOwedCents: 7000 }))
      .toMatchObject({ known: true, safeCents: 58000, disputeOwedCents: 7000 });
    expect(safePayoutCents({ availableCents: 100000, owedCents: 30000, cushionCents: 5000 })).toMatchObject({ safeCents: 65000, disputeOwedCents: 0 });
  });
  it('counts waiting rows only, not sent ones, and the payout figure follows', async () => {
    expect(await disputePutBacksOwedCents(env.DB)).toBe(0);
    const insert = (id, cents, state) => env.DB.prepare(`
      INSERT INTO dispute_recoveries (purchase_id, dispute_id, seller_id, disputed_cents, seller_share_cents, recovered_cents, recovery_state, put_back_state)
      VALUES (?, ?, 's1', ?, ?, ?, 'recovered', ?)`).bind(id, `dp-${id}`, cents, cents, cents, state).run();
    await insert('pb-1', 3000, 'waiting');
    await insert('pb-2', 1500, 'waiting');
    await insert('pb-3', 9000, 'sent');
    await insert('pb-4', 2000, null);
    expect(await disputePutBacksOwedCents(env.DB)).toBe(4500);
    const now = new Date('2026-12-06T12:00:00Z');
    expect(await computeSafePayout(env.DB, 50000, now)).toMatchObject({ known: true, disputeOwedCents: 4500, safeCents: 35800 - 6500 - 4500 });
    await env.DB.prepare("DELETE FROM dispute_recoveries WHERE seller_id = 's1'").run(); // the figures of the tests below start from none
  });
});

// #5636: sales tax a buyer paid sits in the same balance. A refund returns all of it from there, so the cushion counts it; and what
// is not yet due to the state is shown beside a payout (never subtracted: the state is paid from the bank).
describe('sales tax in the balance (#5636)', () => {
  const insert = (id, commission, tax, when, refundedAt = null) => env.DB.prepare(`
    INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, unit_price_cents, quantity, total_cents,
      commission_cents, builder_share_cents, platform_share_cents, tax_cents, created_at, refunded_at)
    VALUES (?, 'i', 't', NULL, 1, 1, 1, ?, 0, 0, ?, ?, ?)`).bind(id, commission, tax, when, refundedAt).run();

  it('a quarter stops counting when its return is due, at the end of the month after it', () => {
    const since = (iso) => taxNotYetDueSince(new Date(iso)).toISOString().slice(0, 10);
    expect(since('2027-05-10T00:00:00Z')).toBe('2027-04-01');
    expect(since('2027-04-10T00:00:00Z')).toBe('2027-01-01'); // the first quarter's return is due at the end of April
    expect(since('2027-01-15T00:00:00Z')).toBe('2026-10-01'); // across the year
    expect(since('2027-03-31T23:59:59Z')).toBe('2027-01-01');
  });

  it('the cushion counts the tax of recent sales not refunded, and the figure shown is the tax of the quarters not yet due', async () => {
    const now = new Date('2027-05-10T12:00:00Z');
    expect(await salesTaxNotYetDueCents(env.DB, now)).toBe(0);
    await insert('tax-a', 4000, 93900, '2027-05-01T00:00:00.000Z');
    await insert('tax-b-refunded', 50, 500, '2027-05-02T00:00:00.000Z', '2027-05-03T00:00:00.000Z'); // its tax has already gone back
    await insert('tax-c', 0, 300, '2027-04-02T00:00:00.000Z'); // this quarter, but before the cushion's 30 days
    await insert('tax-d-last-quarter', 0, 200, '2027-03-20T00:00:00.000Z'); // its return was due at the end of April
    expect(await cushionCents(env.DB, now)).toBe(4000 + 50 + 93900);
    expect(await salesTaxNotYetDueCents(env.DB, now)).toBe(93900 + 300);
    const payout = await computeSafePayout(env.DB, 200000, now);
    expect(payout).toMatchObject({ known: true, cushionCents: 97950, salesTaxCents: 94200 });
    expect(payout.safeCents).toBe(200000 - payout.owedCents - payout.heldCents - 97950); // the shown tax is not subtracted a second time
  });
});

describe('the payment provider\'s charges on payouts, not yet billed (#5910)', () => {
  it('is taken off the safe figure, and shown, only once a payout has cost a charge', () => {
    expect(safePayoutCents({ availableCents: 100000, owedCents: 30000, cushionCents: 5000, providerFeeCents: 238 }))
      .toMatchObject({ known: true, safeCents: 100000 - 30000 - 5000 - 238, providerFeeCents: 238 });
    expect(safePayoutCents({ availableCents: 100000, owedCents: 30000, cushionCents: 5000 })).toMatchObject({ safeCents: 65000, providerFeeCents: 0 });
  });
  it('counts the charges of payouts sent this month and last, of sellers and of builders, and nothing older or unsent', async () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const seller = (await env.DB.prepare('SELECT seller_id FROM sellers LIMIT 1').first())?.seller_id;
    const builder = 'pay-b1';
    expect(await providerFeesReservedCents(env.DB, now)).toBe(0);
    const run = (id, state, charge, at) => env.DB.prepare(`INSERT INTO seller_payout_runs (run_id, seller_id, stripe_account_id, month, kind, amount_cents, provider_charge_cents, state, created_at)
      VALUES (?, ?, 'acct_x', ?, 'free', 30000, ?, ?, ?)`).bind(id, seller || 'seller-x', id, charge, state, at); // the month column is only a key here: one per run
    const redemption = (id, charge, payout, at) => env.DB.prepare('INSERT INTO higgles_redemptions (redemption_id, builder_id, amount_cents, charge_cents, stripe_transfer_id, stripe_payout_id, created_at) VALUES (?, ?, 5000, ?, ?, ?, ?)')
      .bind(id, builder, charge, payout ? 'tr_f' : null, payout, at);
    await env.DB.batch([
      run('fee-run-now', 'sent', 238, '2026-12-03T00:00:00.000Z'),
      run('fee-run-last', 'sent', 300, '2026-11-20T00:00:00.000Z'),
      run('fee-run-old', 'sent', 999, '2026-10-30T00:00:00.000Z'), // before last month began: already billed
      run('fee-run-started', 'started', 777, '2026-12-04T00:00:00.000Z'), // nothing sent yet
      redemption('fee-red-now', 250, 'po_f1', '2026-12-05T00:00:00.000Z'),
      redemption('fee-red-pending', 111, null, '2026-12-06T00:00:00.000Z'), // no payout yet
    ]);
    expect(await providerFeesReservedCents(env.DB, now)).toBe(238 + 300 + 250);
    // A redemption that was free to the builder (charge 0) still cost the platform the provider's charge: that cost is reserved too.
    await env.DB.prepare('INSERT INTO higgles_redemptions (redemption_id, builder_id, amount_cents, charge_cents, provider_cost_cents, stripe_transfer_id, stripe_payout_id, created_at) VALUES (?, ?, 40000, 0, 227, ?, ?, ?)')
      .bind('fee-red-free', builder, 'tr_free', 'po_free', '2026-12-07T00:00:00.000Z').run();
    expect(await providerFeesReservedCents(env.DB, now)).toBe(238 + 300 + 250 + 227);
  });
});
