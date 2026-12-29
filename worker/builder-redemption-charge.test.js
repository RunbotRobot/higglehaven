// #5910 (leaf 6): a redemption of higgles for cash carries the payment provider's charge when it is below the break-even floor or a second one in a
// month, behind SELLER_PAYOUT_SCHEDULE_ENABLED. Stripe is answered locally.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';
import { payoutFloorCents, providerPayoutChargeCents } from './lib/provider-payout-charges.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  env.STRIPE_SECRET_KEY = undefined;
  env.SELLER_PAYOUT_SCHEDULE_ENABLED = undefined;
});

let n = 0;
async function builderWith(balanceCents) {
  const b = await signupBuilder(`rdc${n += 1}`);
  await env.DB.prepare(`UPDATE builders SET stripe_account_id = ?, stripe_onboarding_status = 'complete', higgles_balance_cents = ? WHERE builder_id = ?`)
    .bind(`acct_rdc_${n}`, balanceCents, b.builderId).run();
  return b;
}
function fakeStripe(calls) {
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === 'https://api.stripe.com/v1/transfers' && init?.method === 'POST') {
      calls.push({ what: 'transfer', amount: Number(new URLSearchParams(String(init.body)).get('amount')) });
      return new Response(JSON.stringify({ id: `tr_rdc_${calls.length}` }), { status: 200 });
    }
    if (url === 'https://api.stripe.com/v1/payouts' && init?.method === 'POST') {
      calls.push({ what: 'payout', amount: Number(new URLSearchParams(String(init.body)).get('amount')) });
      return new Response(JSON.stringify({ id: `po_rdc_${calls.length}` }), { status: 200 });
    }
    return originalFetch(input, init);
  };
}
const redeem = (b, body) => api('/builders/me/redeem', b.session({ method: 'POST', body: JSON.stringify(body) }));
const balance = async (b) => (await env.DB.prepare('SELECT higgles_balance_cents FROM builders WHERE builder_id = ?').bind(b.builderId).first()).higgles_balance_cents;

describe('a redemption and the payment provider\'s charge (#5910 leaf 6)', () => {
  it('is paid in full, as before, while the switch is off', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const b = await builderWith(5000);
    const calls = [];
    fakeStripe(calls);
    const done = await redeem(b, {});
    expect(done.response.status).toBe(200);
    expect(done.body).toMatchObject({ redeemedCents: 5000, chargeCents: 0, sentCents: 5000 });
    expect(calls.map((c) => c.amount)).toEqual([5000, 5000]);
    const quote = await api('/builders/me/redeem', b.session());
    expect(quote.body.redemptionChargeCents).toBe(0);
  });

  it('below the floor: the charge is named, must be confirmed, is taken off what is sent, and the higgles are debited in full', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const b = await builderWith(5000);
    const calls = [];
    fakeStripe(calls);
    const charge = providerPayoutChargeCents(5000, { firstThisMonth: true });
    expect((await api('/builders/me/redeem', b.session())).body.redemptionChargeCents).toBe(charge);
    // not confirmed: refused with the figure, nothing debited
    const unconfirmed = await redeem(b, {});
    expect(unconfirmed.response.status).toBe(409);
    expect(unconfirmed.body.error).toContain(`$${(charge / 100).toFixed(2)}`);
    expect(await balance(b)).toBe(5000);
    expect(calls).toEqual([]);
    const done = await redeem(b, { expectedChargeCents: charge });
    expect(done.response.status).toBe(200);
    expect(done.body).toMatchObject({ redeemedCents: 5000, chargeCents: charge, sentCents: 5000 - charge });
    expect(calls).toEqual([{ what: 'transfer', amount: 5000 - charge }, { what: 'payout', amount: 5000 - charge }]);
    expect(await balance(b)).toBe(0);
    expect((await env.DB.prepare('SELECT charge_cents FROM higgles_redemptions WHERE builder_id = ?').bind(b.builderId).first()).charge_cents).toBe(charge);
  });

  it('at or above the floor the first one of the month is free; the second carries the charge without the $2 again', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const floor = payoutFloorCents();
    const b = await builderWith(floor * 3);
    const calls = [];
    fakeStripe(calls);
    const first = await redeem(b, { amountCents: floor });
    expect(first.body).toMatchObject({ chargeCents: 0, sentCents: floor });
    // Free to the builder, but the provider still bills the platform for it: the row says what, so the safe-payout figure can keep it back.
    const firstRow = await env.DB.prepare('SELECT charge_cents, provider_cost_cents FROM higgles_redemptions WHERE builder_id = ? ORDER BY created_at ASC').bind(b.builderId).first();
    expect(firstRow).toEqual({ charge_cents: 0, provider_cost_cents: providerPayoutChargeCents(floor, { firstThisMonth: true }) });
    const second = await redeem(b, { amountCents: floor, expectedChargeCents: providerPayoutChargeCents(floor, { firstThisMonth: false }) });
    expect(second.response.status).toBe(200);
    expect(second.body.chargeCents).toBe(providerPayoutChargeCents(floor, { firstThisMonth: false }));
    expect(second.body.chargeCents).toBeLessThan(providerPayoutChargeCents(floor, { firstThisMonth: true }));
    const rows = await env.DB.prepare('SELECT charge_cents, provider_cost_cents FROM higgles_redemptions WHERE builder_id = ? ORDER BY created_at ASC, rowid ASC').bind(b.builderId).all();
    expect(rows.results[1]).toEqual({ charge_cents: second.body.chargeCents, provider_cost_cents: second.body.chargeCents }); // a charge taken off the builder is the whole cost
  });

  it('GET quotes a smaller amount when asked, and the too-little message does not promise a free payout after a redemption this month', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const b = await builderWith(5000);
    const calls = [];
    fakeStripe(calls);
    const small = await api('/builders/me/redeem?amountCents=1000', b.session());
    expect(small.body).toMatchObject({ redemptionQuotedCents: 1000, redemptionChargeCents: providerPayoutChargeCents(1000, { firstThisMonth: true }) });
    expect((await api('/builders/me/redeem?amountCents=999999', b.session())).body.redemptionQuotedCents).toBe(5000);
    const first = await redeem(b, { amountCents: 2000, expectedChargeCents: providerPayoutChargeCents(2000, { firstThisMonth: true }) });
    expect(first.response.status).toBe(200);
    // a balance of $1.20 left over for the next ask: a redemption this month, so the free-payout hint is not given
    await env.DB.prepare('UPDATE builders SET higgles_balance_cents = 120 WHERE builder_id = ?').bind(b.builderId).run();
    const tiny = await redeem(b, { expectedChargeCents: 1 });
    expect(tiny.response.status).toBe(400);
    expect(tiny.body.error).toMatch(/Wait until next month/);
    expect(tiny.body.error).not.toMatch(/free payout/);
  });

  it('refuses a redemption that would leave less than a dollar after the charge', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const b = await builderWith(300);
    const calls = [];
    fakeStripe(calls);
    const small = await redeem(b, { expectedChargeCents: 1 });
    expect(small.response.status).toBe(400);
    expect(small.body.error).toMatch(/too little/);
    expect(await balance(b)).toBe(300);
    expect(calls).toEqual([]);
  });
});
