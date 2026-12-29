// #5784 (slice 3b, first part): an admin's test purchase through the cart. An admin buying a priced product from a seller whose payouts
// are not finished takes the no-card path (#653, #5120): the order is recorded, nothing is charged, nobody is paid. It was Buy's alone
// ("the cart refuses a priced line that does not pay by card"); before the Buy button goes the cart takes it, the way it takes a free
// line (#5769), says on the line that it is a test, and counts it in no total. Nobody but an admin is ever offered it. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { takeFreeCartLines } from './lib/basket-checkout.js';
import { cardTotalCents } from '../shared/bank-price.js';

let admin;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('btp-admin');
});
const originalFetch = globalThis.fetch;
const SWITCHES = ['STRIPE_SECRET_KEY', 'BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED'];
afterEach(() => { globalThis.fetch = originalFetch; for (const name of SWITCHES) env[name] = undefined; });

// Stripe answers every call and records which were made: the test is that no payment is ever asked for a test line.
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
const DIGITAL = { digitalGoodDisclaimer: true };

// A host lándlet with one product per spec line, each from its own seller: { priceCents, payouts (true: complete), category?, metadata? }.
async function world(tag, spec) {
  const host = await signupBuilder(`btp-host-${tag}`);
  const landletId = `btp-lot-${tag}`;
  await api('/landlets', admin.session({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const lines = [];
  for (const [i, line] of spec.entries()) {
    const seller = await signupSeller(`btp-s${i}-${tag}`);
    if (line.payouts) {
      await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
        .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    }
    const templateId = `btp-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, category: line.category ?? 'furniture', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: line.priceCents, sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    if (line.metadata) await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?').bind(JSON.stringify(line.metadata), templateId).run();
    const instanceId = `btp-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    lines.push({ instanceId, templateId, seller });
  }
  return lines;
}
const addToCart = async (who, instanceId) => expect((await api('/basket', who.session({ method: 'POST', body: JSON.stringify({ instanceId }) }))).response.status).toBe(201);
const emptyCart = async (who) => { for (const line of (await api('/basket', who.session())).body.lines) await api(`/basket/${line.instanceId}`, who.session({ method: 'DELETE' })); };
const ordersOf = async (templateId) => (await env.DB.prepare('SELECT total_cents, payment_intent_id FROM purchases WHERE template_id = ?').bind(templateId).all()).results;
const cartOf = async (who) => (await api('/basket', who.session())).body.lines.map((l) => l.instanceId);
const quoteOf = async (who) => (await api('/basket/quote', who.session())).body;
const checkout = (who, body = {}) => api('/basket/checkout', who.session({ method: 'POST', body: JSON.stringify(body) }));

describe('an admin\'s test purchase through the cart (#5784)', () => {
  it('a priced product from a seller without payouts: the line says it is a test, the total is nothing, and paying records the order with no payment asked for', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const calls = mockStripe();
    const [line] = await world('alone', [{ priceCents: 1000, payouts: false, metadata: DIGITAL }]);
    await emptyCart(admin);
    await addToCart(admin, line.instanceId);
    const quote = await quoteOf(admin);
    expect(quote.payable).toBe(true);
    expect(quote.lines[0]).toMatchObject({ status: 'ok', paysWithCard: false, unitPriceCents: 1000, testPurchase: true, payoutsState: 'none' });
    // #5804: the line says what it is in the order's terms (the product and the kind it is bought as), for the confirmation after a purchase.
    expect(quote.lines[0]).toMatchObject({ productName: 'Thing 0 alone', productKind: expect.any(String), templateId: expect.any(String) });
    expect(quote.totals.totalCents).toBe(0);
    const done = await checkout(admin);
    expect(done.response.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.requiresPayment).toBe(false);
    expect(done.body.purchases.map((p) => p.instanceId)).toEqual([line.instanceId]);
    // #5804: the answer names what was bought from the order's own record, and the kind it was bought as.
    expect(done.body.purchases[0]).toMatchObject({ productName: 'Thing 0 alone', productKind: quote.lines[0].productKind });
    expect(await ordersOf(line.templateId)).toEqual([{ total_cents: 1000, payment_intent_id: null }]);
    expect(await cartOf(admin)).toEqual([]);
    expect(paymentsAsked(calls)).toEqual([]);
    // My purchases calls it what it is.
    const mine = await api('/purchases/mine', admin.session());
    expect(mine.body.purchases.find((p) => p.productName === 'Thing 0 alone')?.testPurchase).toBe(true);
  });

  it('beside a product that is paid for: only that one is charged, and the test line is recorded and handed back for the page to show', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const calls = mockStripe();
    const [test, paid] = await world('mixed', [{ priceCents: 1000, payouts: false, metadata: DIGITAL }, { priceCents: 2000, payouts: true, metadata: DIGITAL }]);
    await emptyCart(admin);
    for (const line of [test, paid]) await addToCart(admin, line.instanceId);
    const quote = await quoteOf(admin);
    expect(quote.totals.totalCents).toBe(2000);
    expect(quote.lines.map((l) => l.testPurchase === true)).toEqual([true, false]);
    const done = await checkout(admin);
    expect(done.response.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.requiresPayment).toBe(true);
    expect(paymentsAsked(calls).map((c) => Number(c.amount))).toEqual([2000]);
    expect(done.body.freePurchases.map((p) => p.instanceId)).toEqual([test.instanceId]);
    expect(await ordersOf(test.templateId)).toEqual([{ total_cents: 1000, payment_intent_id: null }]);
    expect(await ordersOf(paid.templateId)).toEqual([]); // recorded when its payment succeeds
    expect(await cartOf(admin)).toEqual([paid.instanceId]);
  });

  it('under the price model the card total is the paid line\'s alone', async () => {
    for (const name of ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED']) env[name] = 'true';
    const calls = mockStripe();
    const [test, paid] = await world('model', [{ priceCents: cardTotalCents(1000), payouts: false, metadata: DIGITAL }, { priceCents: cardTotalCents(2000), payouts: true, metadata: DIGITAL }]);
    await emptyCart(admin);
    for (const line of [test, paid]) await addToCart(admin, line.instanceId);
    const quote = await quoteOf(admin);
    expect(quote.totals).toMatchObject({ totalCents: cardTotalCents(2000), bankTotalCents: 2000 });
    expect(quote.lines[0]).toMatchObject({ testPurchase: true, paysWithCard: false });
    const done = await checkout(admin, { paymentMethod: 'card' });
    expect(done.response.status, JSON.stringify(done.body)).toBe(200);
    expect(paymentsAsked(calls).map((c) => Number(c.amount))).toEqual([cardTotalCents(2000)]);
    expect(done.body.freePurchases.map((p) => p.instanceId)).toEqual([test.instanceId]);
  });

  it('a shipped test product asks where it goes like any other: refused without an address with nothing written, recorded with one', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const calls = mockStripe();
    const [line] = await world('ship', [{ priceCents: 1500, payouts: false }]);
    await emptyCart(admin);
    await addToCart(admin, line.instanceId);
    expect((await quoteOf(admin)).lines[0]).toMatchObject({ testPurchase: true, requiresShippingAddress: true });
    const refused = await checkout(admin);
    expect(refused.response.status).toBe(400);
    expect(await ordersOf(line.templateId)).toEqual([]);
    const done = await checkout(admin, { shippingAddress: TEST_SHIPPING_ADDRESS });
    expect(done.response.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.requiresPayment).toBe(false);
    expect(await ordersOf(line.templateId)).toEqual([{ total_cents: 1500, payment_intent_id: null }]);
    expect(paymentsAsked(calls)).toEqual([]);
  });

  it('nobody but an admin is offered it: for a shopper the line cannot be bought, the cart cannot be paid, and nothing is written', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const calls = mockStripe();
    const [line] = await world('shopper', [{ priceCents: 1000, payouts: false, metadata: DIGITAL }]);
    const shopper = await signupBuilder('btp-shopper');
    await addToCart(shopper, line.instanceId);
    const quote = await quoteOf(shopper);
    expect(quote.payable).toBe(false);
    expect(quote.lines[0]).toMatchObject({ status: 'seller_not_ready' });
    expect(quote.lines[0].testPurchase).toBeUndefined();
    expect((await checkout(shopper)).response.status).toBe(409);
    expect(await ordersOf(line.templateId)).toEqual([]);
    expect(paymentsAsked(calls)).toEqual([]);
  });

  it('a line that has become one a card pays for since the cart was judged is never written as an order nobody paid for', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    mockStripe();
    // A shopper's "free" line whose product has since been given a price, by a seller with payouts: looked at afresh it pays by card.
    const [line] = await world('changed', [{ priceCents: 2000, payouts: true, metadata: DIGITAL }]);
    const shopper = await signupBuilder('btp-changed');
    const user = await env.DB.prepare('SELECT u.* FROM users u JOIN builders b ON b.user_id = u.user_id WHERE b.builder_id = ?').bind(shopper.builderId).first();
    const buyerBuilder = await env.DB.prepare('SELECT * FROM builders WHERE builder_id = ?').bind(shopper.builderId).first();
    await expect(takeFreeCartLines(env, { db: env.DB, user, input: {}, buyerBuilder, freeLines: [{ instance_id: line.instanceId, quantity: 1 }] }))
      .rejects.toMatchObject({ status: 409 });
    expect(await ordersOf(line.templateId)).toEqual([]);
  });
});
