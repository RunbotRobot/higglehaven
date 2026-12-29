// #5921 leaf 5: what a payout may send while a card sale can still be disputed: the delay (the seller's share of card sales younger than 14 days stays in the
// balance) and the new-seller cap ($200 a payout while the first sale is under 30 days old), both behind DISPUTE_COST_TO_SELLER_ENABLED. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { signupSeller } from './test-helpers.js';
import {
  sendableAfterGuards, payoutSendable, DISPUTE_PAYOUT_DELAY_DAYS, NEW_SELLER_DAYS, NEW_SELLER_PAYOUT_CAP_CENTS,
} from './lib/payout-dispute-guard.js';
import { sweepSellerPayouts, payoutMonth, payoutRunId } from './lib/seller-payout-job.js';
import { payoutFloorCents } from './lib/provider-payout-charges.js';
import { paidPayoutQuote, payoutHeldNote } from './lib/seller-paid-payout.js';
import { api } from './test-helpers.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  env.STRIPE_SECRET_KEY = undefined;
  env.SELLER_PAYOUT_SCHEDULE_ENABLED = undefined;
  delete env.DISPUTE_COST_TO_SELLER_ENABLED;
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-28T03:00:00Z');
const daysAgo = (n) => new Date(NOW - n * DAY).toISOString();
let counter = 0;
async function seller(label) {
  const made = await signupSeller(`${label}${counter += 1}`);
  await env.DB.prepare(`UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete' WHERE seller_id = ?`).bind(`acct_${label}${counter}`, made.sellerId).run();
  return { ...made, accountId: `acct_${label}${counter}` };
}
// A sale of `totalCents` with a 3% commission (so the seller's share is 97%), `ageDays` old.
async function sale(sellerId, totalCents, ageDays, { method = 'card', refunded = false, physical = false, shippedDaysAgo = null, delivered = false } = {}) {
  counter += 1;
  await env.DB.prepare(`
    INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, seller_id, unit_price_cents, quantity, total_cents, commission_cents,
      builder_share_cents, platform_share_cents, payment_method, created_at, refunded_at, payment_intent_id, is_digital_good, shipped_at, delivery_confirmed_at)
    VALUES (?, 'i', 't', NULL, ?, ?, 1, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?)
  `).bind(`pdg-${counter}`, sellerId, totalCents, totalCents, Math.round(totalCents * 0.03), method, daysAgo(ageDays), refunded ? daysAgo(ageDays - 1) : null,
    physical ? `pi_pdg_${counter}` : null, physical ? 0 : 0, shippedDaysAgo === null ? null : daysAgo(shippedDaysAgo), delivered ? daysAgo(1) : null).run();
}

describe('the arithmetic', () => {
  it('holds the delayed money first and caps what is left for a new seller', () => {
    expect(sendableAfterGuards({ availableCents: 50000, heldCents: 12000, newSeller: false })).toMatchObject({ sendableCents: 38000, heldCents: 12000, cappedCents: 0 });
    expect(sendableAfterGuards({ availableCents: 50000, heldCents: 0, newSeller: true })).toMatchObject({ sendableCents: NEW_SELLER_PAYOUT_CAP_CENTS, cappedCents: 30000 });
    // Both: $500 available, $120 held, a new seller: $380 after the delay, then the cap takes it to $200.
    expect(sendableAfterGuards({ availableCents: 50000, heldCents: 12000, newSeller: true })).toMatchObject({ sendableCents: 20000, heldCents: 12000, cappedCents: 18000 });
    // Under the cap nothing is capped; more held than there is sends nothing.
    expect(sendableAfterGuards({ availableCents: 15000, heldCents: 0, newSeller: true })).toMatchObject({ sendableCents: 15000, cappedCents: 0 });
    expect(sendableAfterGuards({ availableCents: 5000, heldCents: 9000, newSeller: false })).toMatchObject({ sendableCents: 0, heldCents: 5000 });
  });
});

describe('what is held and who is new, from the seller\'s own sales', () => {
  it('is the whole balance, unchanged, while the switch is off', async () => {
    const s = await seller('pdgoff');
    await sale(s.sellerId, 10000, 1);
    expect(await payoutSendable(env, env.DB, s.sellerId, 50000, NOW)).toMatchObject({ sendableCents: 50000, heldCents: 0, cappedCents: 0, guarded: false });
  });

  it('holds the share of card sales inside 14 days, not bank sales, refunded ones or older ones, and caps a seller whose first sale is under 30 days old', async () => {
    env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
    const s = await seller('pdgheld');
    await sale(s.sellerId, 10000, 3); // card, 3 days: held ($97.00 share)
    await sale(s.sellerId, 20000, 13.9); // card, inside the window: held ($194.00)
    await sale(s.sellerId, 30000, DISPUTE_PAYOUT_DELAY_DAYS + 0.1); // card, just outside: not held
    await sale(s.sellerId, 40000, 2, { method: 'bank' }); // bank: not held
    await sale(s.sellerId, 50000, 2, { refunded: true }); // refunded: its money went back
    await sale(s.sellerId, 1000, 60); // an old sale: the seller is not new
    const got = await payoutSendable(env, env.DB, s.sellerId, 100000, NOW);
    expect(got).toMatchObject({ heldCents: 9700 + 19400, newSeller: false, cappedCents: 0, sendableCents: 100000 - 9700 - 19400, guarded: true });
    // The same seller without the old sale is new, and the cap applies after the delay.
    const fresh = await seller('pdgnew');
    await sale(fresh.sellerId, 10000, 3);
    expect(await payoutSendable(env, env.DB, fresh.sellerId, 100000, NOW)).toMatchObject({ newSeller: true, heldCents: 9700, sendableCents: NEW_SELLER_PAYOUT_CAP_CENTS });
    // A sale 29 days old still makes a seller new; one 31 days old does not.
    const edge = await seller('pdgedge');
    await sale(edge.sellerId, 1000, NEW_SELLER_DAYS - 1);
    expect((await payoutSendable(env, env.DB, edge.sellerId, 100000, NOW)).newSeller).toBe(true);
    const old = await seller('pdgold');
    await sale(old.sellerId, 1000, NEW_SELLER_DAYS + 1);
    expect((await payoutSendable(env, env.DB, old.sellerId, 100000, NOW)).newSeller).toBe(false);
    // An old free order does not age a seller out of the cap: the clock starts at the first paid sale.
    const freebie = await seller('pdgfree');
    await sale(freebie.sellerId, 0, NEW_SELLER_DAYS + 5);
    await sale(freebie.sellerId, 1000, 2);
    expect((await payoutSendable(env, env.DB, freebie.sellerId, 100000, NOW)).newSeller).toBe(true);
  });
});

// Stripe, answered locally: a balance per account and a payout POST that records its amount.
function fakeStripe(accounts, calls) {
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const headers = init.headers || {};
    if (url === 'https://api.stripe.com/v1/balance') return new Response(JSON.stringify({ available: [{ currency: 'usd', amount: accounts[headers['stripe-account']] ?? 0 }] }), { status: 200 });
    if (url === 'https://api.stripe.com/v1/payouts' && init.method === 'POST') {
      calls.push({ account: headers['stripe-account'], amount: Number(new URLSearchParams(String(init.body)).get('amount')) });
      return new Response(JSON.stringify({ id: `po_${calls.length}`, status: 'pending' }), { status: 200 });
    }
    return originalFetch(input, init);
  };
}
const turnOn = () => { env.STRIPE_SECRET_KEY = 'test-stripe-key'; env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true'; };

describe('the payout job under the guards', () => {
  it('sends the whole balance with the switch off, and balance less the held share, capped for a new seller, with it on', async () => {
    turnOn();
    const floor = payoutFloorCents();
    const balance = floor + 50000;
    const offSeller = await seller('pdgjoboff');
    await sale(offSeller.sellerId, 10000, 1);
    let calls = [];
    fakeStripe({ [offSeller.accountId]: balance }, calls);
    // The job looks at five sellers a run, in an order that follows their (random) ids: run until this one is seen, as the second half does.
    for (let run = 0; run < 4 && !calls.some((c) => c.account === offSeller.accountId); run += 1) await sweepSellerPayouts(env, NOW);
    expect(calls.filter((c) => c.account === offSeller.accountId).map((c) => c.amount)).toEqual([balance]);

    env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
    // An established seller with $97.00 of card sales inside the window: the balance less $97.00.
    const oldSeller = await seller('pdgjobold');
    await sale(oldSeller.sellerId, 1000, 90);
    await sale(oldSeller.sellerId, 10000, 2);
    // A new seller with the same sale: after the delay the $200 cap leaves less than the free-payout floor (about $289), so nothing is sent by the job until their
    // first sale is 30 days old (a paid payout, below, is the way to take up to the cap sooner).
    const newSeller = await seller('pdgjobnew');
    await sale(newSeller.sellerId, 10000, 2);
    calls = [];
    fakeStripe({ [oldSeller.accountId]: balance, [newSeller.accountId]: balance }, calls);
    // The job looks at five sellers a run, the one looked at longest ago first: run until both are seen.
    await sweepSellerPayouts(env, NOW);
    await sweepSellerPayouts(env, NOW);
    expect(calls.find((c) => c.account === oldSeller.accountId)?.amount).toBe(balance - 9700);
    expect(calls.filter((c) => c.account === newSeller.accountId)).toEqual([]);
    expect(NEW_SELLER_PAYOUT_CAP_CENTS).toBeLessThan(floor);
    // The run row of the established seller says what was sent, not the whole balance.
    const row = await env.DB.prepare('SELECT amount_cents FROM seller_payout_runs WHERE run_id = ?').bind(payoutRunId(oldSeller.sellerId, payoutMonth(NOW))).first();
    expect(row.amount_cents).toBe(balance - 9700);
  });

  it('a paid payout is worked out on the sendable figure: held card sales stay, and a new seller is capped', async () => {
    turnOn();
    env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
    const s = await seller('pdgpaid');
    await sale(s.sellerId, 10000, 2); // $97.00 held, and a new seller
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v1/balance') return new Response(JSON.stringify({ available: [{ currency: 'usd', amount: 60000 }] }), { status: 200 });
      return originalFetch(input, init);
    };
    const row = await env.DB.prepare('SELECT * FROM sellers WHERE seller_id = ?').bind(s.sellerId).first();
    const quote = await paidPayoutQuote(env, env.DB, row, NOW);
    expect(quote).toMatchObject({ available: true, availableCents: NEW_SELLER_PAYOUT_CAP_CENTS, heldCents: 9700, cappedCents: 60000 - 9700 - NEW_SELLER_PAYOUT_CAP_CENTS });
    expect(quote.sendCents).toBe(NEW_SELLER_PAYOUT_CAP_CENTS - quote.chargeCents);
    // #6011: the whole balance and the sentence that says what stays and why travel with the quote.
    expect(quote.balanceCents).toBe(60000);
    expect(quote.heldNote).toBe('Of your balance of $600.00, $200.00 can be taken now: the money from card sales is held for 14 days in case of a dispute, and a payout is at most $200.00 while your first sale is under 30 days old.');
    // With the switch off the same balance is quoted whole.
    delete env.DISPUTE_COST_TO_SELLER_ENABLED;
    expect(await paidPayoutQuote(env, env.DB, row, NOW)).toMatchObject({ available: true, availableCents: 60000, heldCents: 0, heldNote: '' });
  });

  it('sends nothing when what is left after the delay is under the floor', async () => {
    turnOn();
    env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
    const s = await seller('pdgjobfloor');
    await sale(s.sellerId, 1000, 90);
    const floor = payoutFloorCents();
    await sale(s.sellerId, 100000, 1); // $970.00 of share held
    const calls = [];
    fakeStripe({ [s.accountId]: floor + 90000 }, calls); // balance less the held $970.00 is under the floor
    await sweepSellerPayouts(env, NOW);
    expect(calls.filter((c) => c.account === s.accountId)).toEqual([]);
  });

  it('#6006: an unshipped or recently shipped physical order stays in the balance, with the dispute rule off, and an order both holds claim is counted once', async () => {
    delete env.DISPUTE_COST_TO_SELLER_ENABLED;
    const who = await seller('pdgdeliv');
    await sale(who.sellerId, 10000, 40, { physical: true });                                   // never shipped: held ($97)
    await sale(who.sellerId, 10000, 40, { physical: true, shippedDaysAgo: 3 });                // shipped 3 days ago: held ($97)
    await sale(who.sellerId, 10000, 40, { physical: true, shippedDaysAgo: 8 });               // shipped 8 days ago: released
    await sale(who.sellerId, 10000, 40, { physical: true, shippedDaysAgo: 1, delivered: true }); // delivered: released
    await sale(who.sellerId, 10000, 40, { physical: true, refunded: true });                   // refunded: nothing to hold
    await sale(who.sellerId, 10000, 40);                                                       // no payment intent (simulated or digital): not held
    const off = await payoutSendable(env, env.DB, who.sellerId, 100000, NOW);
    expect(off).toMatchObject({ heldCents: 9700 * 2, deliveryHeldCents: 9700 * 2, disputeHeldCents: 0, newSeller: false, sendableCents: 100000 - 9700 * 2 });
    // With the dispute rule on, a young unshipped card order is claimed by both holds and held once, named as delivery; a young card sale shipped long ago is the dispute's.
    env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
    await sale(who.sellerId, 10000, 2, { physical: true });
    await sale(who.sellerId, 10000, 2, { physical: true, shippedDaysAgo: 8 });
    const on = await payoutSendable(env, env.DB, who.sellerId, 100000, NOW);
    expect(on).toMatchObject({ deliveryHeldCents: 9700 * 3, disputeHeldCents: 9700 });
    expect(on.heldCents).toBe(9700 * 4);
  });
});

describe('a sale still held for payout set-up is not held back again (#6006)', () => {
  it('leaves out an order whose share is held (#5272): none of it is in the balance', async () => {
    delete env.DISPUTE_COST_TO_SELLER_ENABLED;
    const who = await seller('pdgheld');
    await sale(who.sellerId, 10000, 40, { physical: true });
    const waiting = `pdg-${counter}`;
    await sale(who.sellerId, 10000, 40, { physical: true });
    const before = await payoutSendable(env, env.DB, who.sellerId, 100000, NOW);
    expect(before.deliveryHeldCents).toBe(9700 * 2);
    await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents, state) VALUES (?, ?, 9700, 'held')").bind(waiting, who.sellerId).run();
    const after = await payoutSendable(env, env.DB, who.sellerId, 100000, NOW);
    expect(after.deliveryHeldCents).toBe(9700);
    await env.DB.prepare('DELETE FROM held_seller_shares WHERE purchase_id = ?').bind(waiting).run();
  });
});

describe('what a payout leaves in the balance is said (#6011)', () => {
  it('says nothing when nothing is left, the held part alone, the cap alone, or both, in dollars and days from the constants', () => {
    expect(payoutHeldNote(50000, { sendableCents: 50000, heldCents: 0, cappedCents: 0 })).toBe('');
    expect(payoutHeldNote(50000, undefined)).toBe('');
    expect(payoutHeldNote(50000, { sendableCents: 38000, heldCents: 12000, cappedCents: 0 }))
      .toBe(`Of your balance of $500.00, $380.00 can be taken now: the money from card sales is held for ${DISPUTE_PAYOUT_DELAY_DAYS} days in case of a dispute.`);
    expect(payoutHeldNote(50000, { sendableCents: 20000, heldCents: 0, cappedCents: 30000 }))
      .toBe(`Of your balance of $500.00, $200.00 can be taken now: a payout is at most $${(NEW_SELLER_PAYOUT_CAP_CENTS / 100).toFixed(2)} while your first sale is under ${NEW_SELLER_DAYS} days old.`);
  });

  it('GET /api/sellers/me/payout-now carries the whole balance, the two parts and the sentence; none of them while nothing is held', async () => {
    turnOn();
    env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
    const s = await seller('pdgroute');
    // An established seller (a sale 90 days before now) with $97.00 of a card sale two days old, by this machine's own clock: the route reads now.
    const at = (days) => new Date(Date.now() - days * DAY).toISOString();
    for (const [total, days] of [[1000, 90], [10000, 2]]) {
      counter += 1;
      await env.DB.prepare(`INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, seller_id, unit_price_cents, quantity, total_cents, commission_cents,
        builder_share_cents, platform_share_cents, payment_method, created_at) VALUES (?, 'i', 't', NULL, ?, ?, 1, ?, ?, 0, 0, 'card', ?)`)
        .bind(`pdg-${counter}`, s.sellerId, total, total, Math.round(total * 0.03), at(days)).run();
    }
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v1/balance') return new Response(JSON.stringify({ available: [{ currency: 'usd', amount: 50000 }] }), { status: 200 });
      return originalFetch(input, init);
    };
    const held = (await api('/sellers/me/payout-now', s.session())).body;
    expect(held).toMatchObject({
      available: true, balanceCents: 50000 - 9700, wholeBalanceCents: 50000, heldCents: 9700, cappedCents: 0,
      heldNote: 'Of your balance of $500.00, $403.00 can be taken now: the money from card sales is held for 14 days in case of a dispute.',
    });
    expect(held.sendCents).toBe(held.balanceCents - held.chargeCents);
    // With the dispute cost off nothing is held, and the answer is the one it always was.
    delete env.DISPUTE_COST_TO_SELLER_ENABLED;
    const whole = (await api('/sellers/me/payout-now', s.session())).body;
    expect(whole).toMatchObject({ available: true, balanceCents: 50000 });
    for (const key of ['wholeBalanceCents', 'heldCents', 'cappedCents', 'heldNote']) expect(whole).not.toHaveProperty(key);
  });
});
