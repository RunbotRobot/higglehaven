// #5769 (owner, 2026-12-26): a free product from a seller who has finished payouts was sent to a card payment of 0 cents, which the provider
// refuses ("Payment didn't go through"), in Buy and in the cart. A total of 0 never reaches a payment provider, whoever the seller is.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller, TEST_SHIPPING_ADDRESS } from './test-helpers.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('free-payouts-admin')).session;
});
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; env.BASKET_CHECKOUT_ENABLED = undefined; env.SHIPPING_COSTS_ENABLED = undefined; });

// Stripe answers every call, and records which ones were made: the test is that no payment was ever asked for the free total.
function mockStripe() {
  const calls = [];
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const form = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, amount: form.get('amount') });
    const body = path === 'payment_intents'
      ? { id: `pi_${crypto.randomUUID()}`, client_secret: 'cs', amount: Number(form.get('amount')), metadata: {} }
      : { id: `tr_${calls.length}` };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}
const paymentsAsked = (calls) => calls.filter((c) => c.path === 'payment_intents');

// A host lándlet with one product per spec line: { priceCents, category?, metadata? }, each from its own seller whose payouts are complete.
async function world(tag, spec) {
  const host = await signupBuilder(`fpp-host-${tag}`);
  const buyer = await signupBuilder(`fpp-buyer-${tag}`);
  const landletId = `fpp-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const lines = [];
  for (const [i, line] of spec.entries()) {
    const seller = await signupSeller(`fpp-s${i}-${tag}`);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    const templateId = `fpp-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, category: line.category ?? 'furniture', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: line.priceCents, sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    if (line.metadata) await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?').bind(JSON.stringify(line.metadata), templateId).run();
    const instanceId = `fpp-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    lines.push({ instanceId, templateId });
  }
  return { buyer, lines };
}
const addToCart = async (buyer, instanceId) => expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId }) }))).response.status).toBe(201);
const ordersOf = async (templateId) => (await env.DB.prepare('SELECT total_cents, commission_cents FROM purchases WHERE template_id = ?').bind(templateId).all()).results;
const cartOf = async (buyer) => (await api('/basket', buyer.session())).body.lines.map((l) => l.instanceId);
const DIGITAL = { digitalGoodDisclaimer: true };

describe('a free product from a seller with payouts (#5769)', () => {
  it('Buy: the quote says no card and the purchase is written with no payment asked for', async () => {
    const calls = mockStripe();
    const { buyer, lines } = await world('buy', [{ priceCents: 0 }]);
    const quote = await api(`/instances/${lines[0].instanceId}/purchase-quote`, buyer.session());
    expect(quote.response.status).toBe(200);
    expect(quote.body.paysWithCard).toBe(false);
    const taken = await api(`/instances/${lines[0].instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ shippingAddress: TEST_SHIPPING_ADDRESS }) }));
    expect(taken.response.status).toBe(201);
    expect(await ordersOf(lines[0].templateId)).toEqual([{ total_cents: 0, commission_cents: 0 }]);
    expect(paymentsAsked(calls)).toEqual([]);
  });

  it('Buy: a free avatar is granted to the buyer', async () => {
    const calls = mockStripe();
    const { buyer, lines } = await world('avatar', [{ priceCents: 0, category: 'avatar' }]);
    const taken = await api(`/instances/${lines[0].instanceId}/purchase`, buyer.session({ method: 'POST' }));
    expect(taken.response.status).toBe(201);
    expect(await ordersOf(lines[0].templateId)).toEqual([{ total_cents: 0, commission_cents: 0 }]);
    expect(paymentsAsked(calls)).toEqual([]);
  });

  it('Buy: a priced product from the same kind of seller still goes to a card', async () => {
    mockStripe();
    const { buyer, lines } = await world('priced', [{ priceCents: 1000 }]);
    const quote = await api(`/instances/${lines[0].instanceId}/purchase-quote`, buyer.session());
    expect(quote.body.paysWithCard).toBe(true);
  });

  it('Buy: a free product that costs something to send is not free: it stays on the card (shipping is the charge)', async () => {
    mockStripe();
    const { buyer, lines } = await world('shipped', [{ priceCents: 0, metadata: { shippingZones: ['us'], shippingZoneCosts: { us: 500 } } }]);
    env.SHIPPING_COSTS_ENABLED = 'true'; // after the product exists: while on, a physical product must state its shipping to be listed
    const quote = await api(`/instances/${lines[0].instanceId}/purchase-quote`, buyer.session());
    expect(quote.body.paysWithCard).toBe(true);
  });

  it('cart: a cart of only free products is taken with no payment asked for, and the cart empties', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const calls = mockStripe();
    const { buyer, lines } = await world('cartfree', [{ priceCents: 0, metadata: DIGITAL }, { priceCents: 0, category: 'avatar' }]);
    for (const line of lines) await addToCart(buyer, line.instanceId);
    const quote = await api('/basket/quote', buyer.session());
    expect(quote.body.payable).toBe(true);
    expect(quote.body.totals.totalCents).toBe(0);
    const done = await api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify({}) }));
    expect(done.response.status).toBe(200);
    expect(done.body.requiresPayment).toBe(false);
    expect(done.body.purchases.length).toBe(2);
    for (const line of lines) expect(await ordersOf(line.templateId)).toEqual([{ total_cents: 0, commission_cents: 0 }]);
    expect(await cartOf(buyer)).toEqual([]);
    expect(paymentsAsked(calls)).toEqual([]);
  });

  it('cart: a free line beside a priced one charges only the priced one', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const calls = mockStripe();
    const { buyer, lines } = await world('cartmixed', [{ priceCents: 0, metadata: DIGITAL }, { priceCents: 2000, metadata: DIGITAL }]);
    for (const line of lines) await addToCart(buyer, line.instanceId);
    const done = await api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify({}) }));
    expect(done.response.status).toBe(200);
    expect(done.body.requiresPayment).toBe(true);
    const asked = paymentsAsked(calls);
    expect(asked.length).toBe(1);
    expect(done.body.freePurchases.map((p) => p.instanceId)).toEqual([lines[0].instanceId]); // #5784: so the page can celebrate it
    expect(Number(asked[0].amount)).toBe(2000);
    expect(await ordersOf(lines[0].templateId)).toEqual([{ total_cents: 0, commission_cents: 0 }]);
    expect(await ordersOf(lines[1].templateId)).toEqual([]); // the priced one is recorded when its payment succeeds
    expect(await cartOf(buyer)).toEqual([lines[1].instanceId]);
  });

  it('cart: a refusal of the priced lines (under the card minimum) takes nothing: the free line stays in the cart', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const calls = mockStripe();
    const { buyer, lines } = await world('cartrefused', [{ priceCents: 0, metadata: DIGITAL }, { priceCents: 30, metadata: DIGITAL }]);
    for (const line of lines) await addToCart(buyer, line.instanceId);
    const refused = await api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify({}) }));
    expect(refused.response.status).toBe(400);
    expect(await ordersOf(lines[0].templateId)).toEqual([]);
    expect((await cartOf(buyer)).sort()).toEqual(lines.map((l) => l.instanceId).sort());
    expect(paymentsAsked(calls)).toEqual([]);
  });
});

// #5829: the same product from a seller who has NOT finished payouts. Priced 0 with nothing to send it for, it is still given away (#5160); priced 0 with a
// shipping amount it is a priced product "not on sale yet", never taken for nothing while the cart's quote counts its shipping.
describe('a free product with a shipping amount, from a seller without payouts (#5829)', () => {
  const withoutPayouts = async (templateId) => env.DB.prepare(
    "UPDATE sellers SET stripe_account_id = NULL, stripe_onboarding_status = 'not_started' WHERE seller_id = (SELECT seller_id FROM catalog_templates WHERE template_id = ?)",
  ).bind(templateId).run();

  it('Buy: refused as not ready, and no order is written', async () => {
    mockStripe();
    const { buyer, lines } = await world('nopayship', [{ priceCents: 0, metadata: { shippingZones: ['us'], shippingZoneCosts: { us: 500 } } }]);
    env.SHIPPING_COSTS_ENABLED = 'true';
    await withoutPayouts(lines[0].templateId);
    const taken = await api(`/instances/${lines[0].instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ shippingAddress: TEST_SHIPPING_ADDRESS }) }));
    expect(taken.response.status).toBe(403);
    expect(await ordersOf(lines[0].templateId)).toEqual([]);
  });

  it('Buy: a free product with nothing to send is still given away by a seller without payouts', async () => {
    mockStripe();
    const { buyer, lines } = await world('nopayfree', [{ priceCents: 0 }]);
    env.SHIPPING_COSTS_ENABLED = 'true';
    await withoutPayouts(lines[0].templateId);
    const taken = await api(`/instances/${lines[0].instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ shippingAddress: TEST_SHIPPING_ADDRESS }) }));
    expect(taken.response.status).toBe(201);
    expect(await ordersOf(lines[0].templateId)).toEqual([{ total_cents: 0, commission_cents: 0 }]);
  });

  it('cart: the line cannot be bought, so the cart is not payable and nothing is taken', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const calls = mockStripe();
    const { buyer, lines } = await world('nopaycart', [{ priceCents: 0, metadata: { shippingZones: ['us'], shippingZoneCosts: { us: 500 } } }]);
    env.SHIPPING_COSTS_ENABLED = 'true';
    await addToCart(buyer, lines[0].instanceId);
    await withoutPayouts(lines[0].templateId);
    const quote = await api('/basket/quote?country=US', buyer.session());
    expect(quote.body.payable).toBe(false);
    const refused = await api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify({ shippingAddress: TEST_SHIPPING_ADDRESS }) }));
    expect(refused.response.status).toBe(409);
    expect(await ordersOf(lines[0].templateId)).toEqual([]);
    expect(paymentsAsked(calls)).toEqual([]);
  });
});
