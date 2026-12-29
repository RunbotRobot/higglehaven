// #6007: a seller whose sales the provider's own schedule paid to their bank can delete their account. Orders that have a Transfer, whose seller's
// balance holds nothing and who has no payout on its way, are marked settled (worker/lib/seller-settled-by-provider.js); everything else keeps the
// deletion refused as before. The provider is the repo's stateful fake (scripts/fake-stripe-lib.mjs) answered at the fetch boundary. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { createFakeStripe } from '../scripts/fake-stripe-lib.mjs';
import { PROVIDER_SCHEDULE_PAYOUT_MARK } from './lib/seller-settled-by-provider.js';

const PASSWORD = 'a fine long password here';
const originalFetch = globalThis.fetch;
let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('provider-paid-admin')).session;
});
afterEach(() => { globalThis.fetch = originalFetch; delete env.STRIPE_SECRET_KEY; });

let providers = 0;
function provider() {
  const fake = createFakeStripe({ firstId: 1000 * (providers += 1) });
  const lose = { balance: false };
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  globalThis.fetch = async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.startsWith('https://api.stripe.com/v1/')) return originalFetch(input, init);
    const path = url.slice('https://api.stripe.com/v1/'.length);
    const headers = init.headers || {};
    if (lose.balance && path === 'balance') return new Response('{}', { status: 500 });
    const [status, body] = fake.handle({ method: init.method || 'GET', path, body: String(init.body || ''), idempotencyKey: headers['idempotency-key'] || null, stripeAccount: headers['stripe-account'] || null });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fake, lose };
}

let n = 0;
// A seller with one real-money sale (written as the sibling deletion tests write it), its payout account `acct_pp_<tag>`, and a Transfer on the order.
async function sellerWithSale({ transfer = true } = {}) {
  const tag = `pp${n += 1}`;
  const seller = await signupSeller(`provider-paid-seller-${tag}`);
  const host = await signupAdmin(`provider-paid-host-${tag}`);
  const landletId = `provider-paid-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const templateId = `provider-paid-t-${tag}`;
  expect((await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({ templateId, name: `Thing ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 3000, sellerId: seller.sellerId }) }))).response.status).toBe(201);
  const instanceId = `provider-paid-i-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 0, y: 0 }) }))).response.status).toBe(201);
  const purchased = await api(`/instances/${instanceId}/purchase`, host.session({ method: 'POST' }));
  const { purchaseId } = purchased.body.purchase;
  const account = `acct_pp_${tag}`;
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(account, seller.sellerId).run();
  await env.DB.prepare('UPDATE purchases SET payment_intent_id = ?, stripe_transfer_id = ? WHERE purchase_id = ?').bind(`pi_${tag}`, transfer ? `tr_${tag}` : null, purchaseId).run();
  return { tag, seller, purchaseId, account };
}
// A second order of the same seller, copied from the first (new id), with or without a Transfer.
async function copyOrder(purchaseId, { transfer }) {
  const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info('purchases')").all();
  const cols = results.map((c) => c.name).filter((c) => c !== 'purchase_id');
  const newId = `${purchaseId}-copy`;
  await env.DB.prepare(`INSERT INTO purchases (purchase_id, ${cols.join(', ')}) SELECT ?, ${cols.map((c) => (c === 'payment_intent_id' || c === 'stripe_transfer_id' ? 'NULL' : c)).join(', ')} FROM purchases WHERE purchase_id = ?`).bind(newId, purchaseId).run();
  await env.DB.prepare('UPDATE purchases SET stripe_transfer_id = ?, payment_intent_id = ? WHERE purchase_id = ?').bind(transfer ? `tr_${newId}` : null, `pi_${newId}`, newId).run();
  return newId;
}
const deleteAccount = (seller) => api('/auth/delete-account', seller.session({ method: 'POST', body: JSON.stringify({ password: PASSWORD }) }));
const sellerExists = async (id) => !!(await env.DB.prepare('SELECT 1 AS ok FROM sellers WHERE seller_id = ?').bind(id).first());

describe('a seller paid out by the provider\'s own schedule can delete their account (#6007)', () => {
  it('deletes when the order has a Transfer, the balance holds nothing and no payout is on its way', async () => {
    const w = await sellerWithSale();
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 0;
    const deleted = await deleteAccount(w.seller);
    expect(deleted.response.status, JSON.stringify(deleted.body)).toBe(200);
    expect(await sellerExists(w.seller.sellerId)).toBe(false);
    const order = await env.DB.prepare('SELECT stripe_payout_id, paid_out_at FROM purchases WHERE purchase_id = ?').bind(w.purchaseId).first();
    expect(order).toMatchObject({ stripe_payout_id: PROVIDER_SCHEDULE_PAYOUT_MARK });
    expect(order.paid_out_at).toBeTruthy();
  });

  it('is refused, and nothing is marked, while the seller\'s balance still holds money', async () => {
    const w = await sellerWithSale();
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 1500;
    const refused = await deleteAccount(w.seller);
    expect(refused.response.status).toBe(409);
    expect(refused.body.error).toMatch(/while the money from a real-money sale is still unpaid/);
    expect(await sellerExists(w.seller.sellerId)).toBe(true);
    expect((await env.DB.prepare('SELECT stripe_payout_id FROM purchases WHERE purchase_id = ?').bind(w.purchaseId).first()).stripe_payout_id).toBeNull();
  });

  it('is refused while a payout of theirs is on its way', async () => {
    const w = await sellerWithSale();
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 500;
    fake.handle({ method: 'POST', path: 'payouts', body: 'amount=500&currency=usd', stripeAccount: w.account }); // takes the balance to nothing, status pending
    expect(fake.state.accountBalances[w.account]).toBe(0);
    const refused = await deleteAccount(w.seller);
    expect(refused.response.status).toBe(409);
    expect(await sellerExists(w.seller.sellerId)).toBe(true);
  });

  it('is refused for an order with no Transfer yet, even with a zero balance (the platform still owes it)', async () => {
    const w = await sellerWithSale({ transfer: false });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 0;
    const refused = await deleteAccount(w.seller);
    expect(refused.response.status).toBe(409);
    expect(await sellerExists(w.seller.sellerId)).toBe(true);
  });

  it('is refused while a share is held for payout set-up', async () => {
    const w = await sellerWithSale();
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 0;
    await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents, state) VALUES (?, ?, 2900, 'held')").bind(w.purchaseId, w.seller.sellerId).run();
    const refused = await deleteAccount(w.seller);
    expect(refused.response.status).toBe(409);
    expect(await sellerExists(w.seller.sellerId)).toBe(true);
    await env.DB.prepare('DELETE FROM held_seller_shares WHERE purchase_id = ?').bind(w.purchaseId).run();
  });

  it('says to try again when the provider cannot be asked, and deletes nothing', async () => {
    const w = await sellerWithSale();
    const { fake, lose } = provider();
    fake.state.accountBalances[w.account] = 0;
    lose.balance = true;
    const refused = await deleteAccount(w.seller);
    expect(refused.response.status).toBe(503);
    expect(refused.body.error).toBe('We could not check with Stripe whether your sales have been paid out just now, so nothing was deleted. Try again in a moment.');
    expect(await sellerExists(w.seller.sellerId)).toBe(true);
  });

  it('does not touch the provider, or relax anything, for an order a Cash out has claimed but not finished', async () => {
    const w = await sellerWithSale();
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 0;
    await env.DB.prepare("UPDATE purchases SET paid_out_at = '2026-12-29T00:00:00.000Z' WHERE purchase_id = ?").bind(w.purchaseId).run();
    const refused = await deleteAccount(w.seller);
    expect(refused.response.status).toBe(409);
    expect(fake.state.calls.filter((c) => c.path === 'balance')).toEqual([]);
  });

  it('takes the mark back when the deletion is refused, so the settled order can still be refunded (second read of #6013)', async () => {
    const w = await sellerWithSale();
    const waiting = await copyOrder(w.purchaseId, { transfer: false }); // a physical order awaiting delivery: the guard still blocks on it
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 0;
    const refused = await deleteAccount(w.seller);
    expect(refused.response.status).toBe(409);
    expect(await sellerExists(w.seller.sellerId)).toBe(true);
    const rows = await env.DB.prepare('SELECT purchase_id, paid_out_at, stripe_payout_id FROM purchases WHERE purchase_id IN (?, ?)').bind(w.purchaseId, waiting).all();
    for (const row of rows.results) expect({ paid: row.paid_out_at, payout: row.stripe_payout_id }).toEqual({ paid: null, payout: null });
  });

  it('marks only the orders it listed before asking the provider: a sale whose Transfer lands after the answer keeps blocking', async () => {
    const w = await sellerWithSale();
    const late = await copyOrder(w.purchaseId, { transfer: false });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 0;
    const answer = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
      const response = await answer(input, init);
      if (String(typeof input === 'string' ? input : input.url).endsWith('/balance')) {
        await env.DB.prepare('UPDATE purchases SET stripe_transfer_id = ? WHERE purchase_id = ?').bind('tr_late', late).run(); // the Transfer is made after the provider answered
      }
      return response;
    };
    const refused = await deleteAccount(w.seller);
    expect(refused.response.status).toBe(409);
    expect(await sellerExists(w.seller.sellerId)).toBe(true);
    expect((await env.DB.prepare('SELECT stripe_payout_id FROM purchases WHERE purchase_id = ?').bind(late).first()).stripe_payout_id).toBeNull();
  });

  it('the Payouts screen leaves out what the provider has already paid out, and keeps it while the balance still holds it', async () => {
    const w = await sellerWithSale();
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 1500;
    const holding = await api('/sellers/me/payouts', w.seller.session());
    expect(holding.response.status, JSON.stringify(holding.body)).toBe(200);
    expect(holding.body.availableCents + holding.body.heldCents).toBeGreaterThan(0);
    fake.state.accountBalances[w.account] = 0;
    const paid = await api('/sellers/me/payouts', w.seller.session());
    expect(paid.body.availableCents).toBe(0);
    expect(paid.body.heldCents).toBe(0);
  });
});
