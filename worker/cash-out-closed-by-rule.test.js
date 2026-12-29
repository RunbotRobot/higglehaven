// #5910: with the payout rule on (SELLER_PAYOUT_SCHEDULE_ENABLED) there is one way to be paid, the rule's: the old "Cash out"
// (POST /api/sellers/me/payouts) sent whatever had cleared at no charge to the seller and at the platform's cost, so while the rule is on it
// is refused before anything is claimed or asked of the provider, and the Payouts screen is told what the seller's balance with the
// provider holds instead of figures worked out from the orders. With the rule off both are exactly as before.
// Stripe is faked at the fetch boundary; own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupSeller } from './test-helpers.js';
import { cashOutClosedMessage, readRuleBalance } from './lib/seller-payouts-tax.js';
import { payoutFloorCents } from './lib/provider-payout-charges.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  env.STRIPE_SECRET_KEY = undefined;
  env.SELLER_PAYOUT_SCHEDULE_ENABLED = undefined;
});

// `balance` is what the provider's balance read answers: a body, or a status that is not 200.
function fakeStripe(balance = { available: [{ currency: 'usd', amount: 1940 }], pending: [] }) {
  const calls = [];
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const method = init?.method || 'GET';
    calls.push({ url, method, account: init?.headers?.['stripe-account'] ?? null });
    if (url === 'https://api.stripe.com/v1/balance' && method === 'GET') {
      return typeof balance === 'number'
        ? new Response(JSON.stringify({ error: { message: 'no' } }), { status: balance })
        : new Response(JSON.stringify(balance), { status: 200 });
    }
    if (url === 'https://api.stripe.com/v1/payouts' && method === 'POST') return new Response(JSON.stringify({ id: 'po_old_cash_out' }), { status: 200 });
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  return calls;
}

let counter = 0;
// A seller with a complete payout account and one delivered real-money sale of $20.00 whose share ($19.40) the old Cash out would send.
async function sellerWithSale(tag, { complete = true } = {}) {
  const seller = await signupSeller(`coc-${tag}-${counter += 1}`);
  const account = `acct_coc_${tag}_${counter}`;
  if (complete) await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(account, seller.sellerId).run();
  await env.DB.prepare(`INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_label, unit_price_cents, quantity, total_cents,
    commission_cents, builder_share_cents, platform_share_cents, payment_intent_id, is_digital_good, created_at)
    VALUES (?, 'i', 't', NULL, ?, 'x', 2000, 1, 2000, 60, 20, 20, ?, 1, '2026-12-20T00:00:00.000Z')`).bind(`${seller.sellerId}-sale`, seller.sellerId, `pi_coc_${counter}`).run();
  return { ...seller, account };
}
const saleRow = (seller) => env.DB.prepare('SELECT paid_out_at, stripe_payout_id FROM purchases WHERE purchase_id = ?').bind(`${seller.sellerId}-sale`).first();
const cashOut = (seller) => api('/sellers/me/payouts', seller.session({ method: 'POST' }));

describe('the old Cash out while the payout rule is on (#5910)', () => {
  it('is refused with the rule in dollars, claims nothing and asks the provider nothing', async () => {
    const calls = fakeStripe();
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const seller = await sellerWithSale('closed');
    const { response, body } = await cashOut(seller);
    expect(response.status).toBe(409);
    expect(body.error).toBe(cashOutClosedMessage());
    expect(body.error).toBe(`Your balance is paid out once a month, free, when it reaches $${(payoutFloorCents() / 100).toFixed(2)}. To be paid sooner, take a payout now in Payouts.`);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0); // no payout
    expect(calls.filter((c) => c.url.endsWith('/v1/balance'))).toHaveLength(0);
    expect(await saleRow(seller)).toEqual({ paid_out_at: null, stripe_payout_id: null }); // nothing claimed
  });

  it('does not finish a claim an earlier request left open: that money is still in the balance, where the rule pays it', async () => {
    const calls = fakeStripe();
    const seller = await sellerWithSale('stuck');
    await env.DB.prepare("UPDATE purchases SET paid_out_at = '2026-12-21T00:00:00.000Z' WHERE purchase_id = ?").bind(`${seller.sellerId}-sale`).run();
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const { response } = await cashOut(seller);
    expect(response.status).toBe(409);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect((await saleRow(seller)).stripe_payout_id).toBeNull();
  });

  it('with the rule off it pays out as it always did', async () => {
    const calls = fakeStripe();
    const seller = await sellerWithSale('open');
    const { response, body } = await cashOut(seller);
    expect(response.status).toBe(200);
    expect(body.payoutCents).toBe(1940);
    expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/v1/payouts'))).toHaveLength(1);
    expect((await saleRow(seller)).stripe_payout_id).toBe('po_old_cash_out');
  });
});

describe('what the Payouts screen is told a seller is owed (#5910)', () => {
  it('with the rule off there is no payoutRule, and the figures are the ones worked out from the orders', async () => {
    fakeStripe();
    const seller = await sellerWithSale('off');
    const { response, body } = await api('/sellers/me/payouts', seller.session());
    expect(response.status).toBe(200);
    expect(body.payoutRule).toBeUndefined();
    expect(body.availableCents).toBe(1940);
  });

  it('with the rule on it carries the balance the provider holds for the seller, the available part and the part still clearing', async () => {
    const calls = fakeStripe({ available: [{ currency: 'usd', amount: 1710 }, { currency: 'eur', amount: 999 }], pending: [{ currency: 'usd', amount: 230 }] });
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const seller = await sellerWithSale('on');
    const { response, body } = await api('/sellers/me/payouts', seller.session());
    expect(response.status).toBe(200);
    expect(body.payoutRule).toEqual({ balance: { availableCents: 1710, pendingCents: 230 } });
    const balanceReads = calls.filter((c) => c.url.endsWith('/v1/balance'));
    expect(balanceReads).toHaveLength(1);
    expect(balanceReads[0].account).toBe(seller.account); // the seller's own balance, never the platform's
  });

  it('says the balance is not known when the provider cannot be read, or there is no complete account to ask about', async () => {
    fakeStripe(503);
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const seller = await sellerWithSale('unread');
    expect((await api('/sellers/me/payouts', seller.session())).body.payoutRule).toEqual({ balance: null });
    const calls = fakeStripe();
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const noAccount = await sellerWithSale('none', { complete: false });
    expect((await api('/sellers/me/payouts', noAccount.session())).body.payoutRule).toEqual({ balance: null });
    expect(calls.filter((c) => c.url.endsWith('/v1/balance'))).toHaveLength(0);
  });

  it('readRuleBalance never asks without a key, an account or a complete set-up', async () => {
    const calls = fakeStripe();
    expect(await readRuleBalance(env, { stripe_account_id: null, stripe_onboarding_status: 'complete' })).toBeNull();
    expect(await readRuleBalance(env, { stripe_account_id: 'acct_x', stripe_onboarding_status: 'pending' })).toBeNull();
    env.STRIPE_SECRET_KEY = undefined;
    expect(await readRuleBalance(env, { stripe_account_id: 'acct_x', stripe_onboarding_status: 'complete' })).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
