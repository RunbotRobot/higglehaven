// #5139 (part of #5126), slice 4: the card side of a cart. A cart is one payment, so with PAYMENT_CHOICE_ENABLED on the card
// companies' charge is worked out once on the cart's card total and split over its lines; the payment charges the sum of the
// prices shown; each seller is sent their lines' price net of the charge, less the commission; and the order and its lines
// record how they were paid. With the switch off worker/basket-checkout.test.js pins that nothing changed. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { cardChargeCents } from '../shared/payment-price.js';
import { salesTaxCents } from './lib/sales-tax-amount.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('pcart-admin')).session;
});
afterEach(() => { env.BASKET_CHECKOUT_ENABLED = undefined; env.SALES_TAX_ENABLED = undefined; delete env.PAYMENT_CHOICE_ENABLED; });

// Two sellers, one product each ($10.00 and $25.00), both in the buyer's cart.
async function world(tag, prices = [1000, 2500]) {
  const host = await signupBuilder(`pcart-host-${tag}`);
  const buyer = await signupBuilder(`pcart-buyer-${tag}`);
  const sellers = [await signupSeller(`pcart-s1-${tag}`), await signupSeller(`pcart-s2-${tag}`)];
  const landletId = `pcart-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const instances = [];
  for (const [i, seller] of sellers.entries()) {
    const templateId = `pcart-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: prices[i], sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    const instanceId = `pcart-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    instances.push(instanceId);
    expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId }) }))).response.status).toBe(201);
  }
  return { buyer, sellers, instances, tag };
}

function mockStripe() {
  const calls = [];
  const intents = new Map();
  const emails = [];
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.RESEND_API_KEY = 'test-resend-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('api.resend.com')) {
      emails.push(JSON.parse(String(init?.body || '{}')));
      return new Response('{}', { status: 200 });
    }
    if (url.includes('webgis.dor.wa.gov')) return new Response('LocationCode=1726 Rate=0.1055 ResultCode=2', { status: 200 }); // the state's rate service
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const form = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, method: init?.method, body: form });
    if (init?.method === 'GET' && path.startsWith('payment_intents/')) {
      const intent = intents.get(path.split('/')[1]);
      if (!intent) return new Response('{}', { status: 500 });
      return new Response(JSON.stringify({ ...intent, status: 'requires_payment_method' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    let body = { id: `tr_${calls.length}` };
    if (path === 'payment_intents') {
      body = { id: `pi_pcart_${crypto.randomUUID()}`, client_secret: 'cs_pcart', amount: Number(form.get('amount')), metadata: { basketOrderId: form.get('metadata[basketOrderId]'), shippingAddress: form.get('metadata[shippingAddress]') ?? '' } };
      intents.set(body.id, body);
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, emails, restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; env.RESEND_API_KEY = undefined; } };
}

const checkout = (who) => api('/basket/checkout', who.session({ method: 'POST', body: JSON.stringify({ shippingAddress: TEST_SHIPPING_ADDRESS }) }));
const succeeded = (started, amount) => ({
  id: started.body.paymentIntentId, status: 'succeeded', amount, latest_charge: 'ch_pcart',
  metadata: { basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) },
});
const orderRow = (id) => env.DB.prepare('SELECT total_cents, payment_method, card_charge_cents, bank_discount_cents, status FROM basket_orders WHERE basket_order_id = ?').bind(id).first();
const lineRows = async (id) => (await env.DB.prepare('SELECT total_cents, commission_cents, card_charge_cents, bank_discount_cents FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no').bind(id).all()).results;
const purchaseRows = async (id) => (await env.DB.prepare('SELECT total_cents, commission_cents, payment_method, card_charge_cents, bank_discount_cents FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(id).all()).results;

describe('paying a cart by card with the payment switch on (#5139)', () => {
  // $10.00 + $25.00: the card total is $35.00, the card companies charge 102 + 30 = 132 cents once, split 38 and 94.
  // The shares are taken on $9.62 and $24.06: commissions 29 and 72, so the sellers are sent $9.33 and $23.34.
  it('charges the sum of the prices shown, once, and records the one card charge split over the lines', async () => {
    expect(cardChargeCents(3500)).toBe(132);
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { buyer } = await world('start');
    const stripe = mockStripe();
    try {
      const started = await checkout(buyer);
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body.totalCents).toBe(3500); // the sheet's amount: the prices shown, never a fee line
      const created = stripe.calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST');
      expect(created).toHaveLength(1);
      expect(created[0].body.get('amount')).toBe('3500');
      // The order's total is what its one payment charges; 132 cents of it is the card charge, and the lines' own totals add up to the rest.
      expect(await orderRow(started.body.basketOrderId)).toEqual({ total_cents: 3500, payment_method: 'card', card_charge_cents: 132, bank_discount_cents: 0, status: 'pending' });
      expect(await lineRows(started.body.basketOrderId)).toEqual([
        { total_cents: 962, commission_cents: 29, card_charge_cents: 38, bank_discount_cents: 0 },
        { total_cents: 2406, commission_cents: 72, card_charge_cents: 94, bank_discount_cents: 0 },
      ]);
    } finally { stripe.restore(); }
  });

  it('records each line as paid by card and sends each seller their price net of the charge, less the commission', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { buyer, tag } = await world('paid');
    const stripe = mockStripe();
    try {
      const started = await checkout(buyer);
      const done = await finalizeSucceededPaymentIntent(env, succeeded(started, 3500));
      expect(done.status).toBe(200);
      expect(await purchaseRows(started.body.basketOrderId)).toEqual([
        { total_cents: 962, commission_cents: 29, payment_method: 'card', card_charge_cents: 38, bank_discount_cents: 0 },
        { total_cents: 2406, commission_cents: 72, payment_method: 'card', card_charge_cents: 94, bank_discount_cents: 0 },
      ]);
      const transfers = stripe.calls.filter((c) => c.path === 'transfers');
      expect(Object.fromEntries(transfers.map((c) => [c.body.get('destination'), c.body.get('amount')]))).toEqual({ [`acct_0_${tag}`]: '933', [`acct_1_${tag}`]: '2334' });
      // What stays with the platform is the two commissions and the card charge it pays on to Stripe.
      const sent = transfers.reduce((sum, c) => sum + Number(c.body.get('amount')), 0);
      expect(3500 - sent).toBe(29 + 72 + 132);
      expect((await orderRow(started.body.basketOrderId)).status).toBe('paid');
      // The receipt shows what was paid for each line and their sum.
      const receipt = stripe.emails.find((e) => /\$35\.00/.test(JSON.stringify(e)));
      expect(receipt, JSON.stringify(stripe.emails)).toBeTruthy();
      expect(JSON.stringify(receipt)).toContain('$10.00');
      expect(JSON.stringify(receipt)).toContain('$25.00');
      expect(JSON.stringify(receipt)).not.toContain('$9.62');
    } finally { stripe.restore(); }
  });

  it('refuses a payment whose amount is the lines\' prices without the card charge', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { buyer } = await world('mismatch');
    const stripe = mockStripe();
    try {
      const started = await checkout(buyer);
      await expect(finalizeSucceededPaymentIntent(env, succeeded(started, 3368))).rejects.toThrow(/does not match its order/);
      expect(await purchaseRows(started.body.basketOrderId)).toEqual([]);
    } finally { stripe.restore(); }
  });

  it('hands a retry the payment it already started, at the amount that payment charges', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { buyer } = await world('retry');
    const stripe = mockStripe();
    try {
      const first = await checkout(buyer);
      const second = await checkout(buyer);
      expect(second.body.paymentIntentId).toBe(first.body.paymentIntentId);
      expect(second.body.basketOrderId).toBe(first.body.basketOrderId);
      expect(second.body.totalCents).toBe(3500);
      expect(stripe.calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST')).toHaveLength(1);
    } finally { stripe.restore(); }
  });

  it('does not hand a cart priced with the switch on the payment it started with the switch off', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer } = await world('flip');
    const stripe = mockStripe();
    try {
      const before = await checkout(buyer);
      expect(before.body.totalCents).toBe(3500);
      expect(await orderRow(before.body.basketOrderId)).toMatchObject({ total_cents: 3500, payment_method: 'card', card_charge_cents: 0 });
      env.PAYMENT_CHOICE_ENABLED = 'true';
      const after = await checkout(buyer);
      expect(after.body.basketOrderId).not.toBe(before.body.basketOrderId);
      expect(await orderRow(after.body.basketOrderId)).toMatchObject({ total_cents: 3500, card_charge_cents: 132 });
      expect((await lineRows(after.body.basketOrderId)).map((l) => l.total_cents)).toEqual([962, 2406]);
      // The payment started before the switch still finishes as it was quoted.
      delete env.PAYMENT_CHOICE_ENABLED;
      await finalizeSucceededPaymentIntent(env, succeeded(before, 3500));
      expect(await purchaseRows(before.body.basketOrderId)).toEqual([
        { total_cents: 1000, commission_cents: 20, payment_method: 'card', card_charge_cents: 0, bank_discount_cents: 0 },
        { total_cents: 2500, commission_cents: 50, payment_method: 'card', card_charge_cents: 0, bank_discount_cents: 0 },
      ]);
    } finally { stripe.restore(); }
  });

  it('counts the 50-cent card minimum against what the card is charged, not against the price net of the charge', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { buyer } = await world('small', [30, 30]); // 60 cents by card: allowed, though the shares are taken on 28 cents
    const stripe = mockStripe();
    try {
      const started = await checkout(buyer);
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body.totalCents).toBe(60);
      const order = await orderRow(started.body.basketOrderId);
      expect(order.card_charge_cents).toBe(cardChargeCents(60));
      expect(order.total_cents).toBe(60);
      const lines = await lineRows(started.body.basketOrderId);
      expect(lines.reduce((sum, l) => sum + l.total_cents + l.card_charge_cents, 0)).toBe(60);
    } finally { stripe.restore(); }
  });
});

describe('a cart paid by card to a Washington address, with both switches on (#5139, #5114)', () => {
  it('charges the prices shown plus tax on them, and still sends each seller the price net of the card charge, less the commission', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    env.SALES_TAX_ENABLED = 'true';
    const { buyer, tag } = await world('taxed');
    const stripe = mockStripe();
    try {
      const address = { name: 'Test Buyer', line1: '1 Pike Street', line2: '', city: 'Seattle', region: 'WA', postalCode: '98101', country: 'US' };
      const started = await api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify({ shippingAddress: address }) }));
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      // Tax is on what the buyer pays for each line before tax: the price shown, $10.00 and $25.00.
      const tax = [salesTaxCents(1000, 1055), salesTaxCents(2500, 1055)];
      expect(tax.every((cents) => cents > 0)).toBe(true);
      const charged = 3500 + tax[0] + tax[1];
      expect(started.body.totalCents).toBe(charged);
      expect(stripe.calls.find((c) => c.path === 'payment_intents' && c.method === 'POST').body.get('amount')).toBe(String(charged));
      expect(await orderRow(started.body.basketOrderId)).toMatchObject({ total_cents: charged, card_charge_cents: 132 });
      expect(await lineRows(started.body.basketOrderId)).toEqual([
        { total_cents: 962, commission_cents: 29, card_charge_cents: 38, bank_discount_cents: 0 },
        { total_cents: 2406, commission_cents: 72, card_charge_cents: 94, bank_discount_cents: 0 },
      ]);
      await finalizeSucceededPaymentIntent(env, { ...succeeded(started, charged), metadata: { basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(address) } });
      const transfers = stripe.calls.filter((c) => c.path === 'transfers');
      expect(Object.fromEntries(transfers.map((c) => [c.body.get('destination'), c.body.get('amount')]))).toEqual({ [`acct_0_${tag}`]: '933', [`acct_1_${tag}`]: '2334' });
      // The platform is left with the commissions, the card charge and the tax it holds for the state.
      expect(charged - 933 - 2334).toBe(29 + 72 + 132 + tax[0] + tax[1]);
    } finally { stripe.restore(); }
  });
});

describe('a line whose seller was stopped after the payment (#4616, #5139)', () => {
  it('gets back everything paid for it, its share of the card charge included', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { buyer, sellers } = await world('stopped');
    const stripe = mockStripe();
    try {
      const started = await checkout(buyer);
      const sellerUser = (await env.DB.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(sellers[0].sellerId).first()).user_id;
      await env.DB.prepare("INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at) VALUES ('sus-pcart', ?, ?, 'x', '2099-01-01T00:00:00Z')").bind(sellerUser, sellerUser).run();
      await finalizeSucceededPaymentIntent(env, succeeded(started, 3500));
      const refunds = stripe.calls.filter((c) => c.path === 'refunds');
      expect(refunds).toHaveLength(1);
      expect(refunds[0].body.get('amount')).toBe(String(962 + 38)); // the $10.00 the buyer paid for that line
      const rows = await env.DB.prepare('SELECT refunded_at, refunded_amount_cents, total_cents FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
      expect(rows.results.map((r) => !!r.refunded_at)).toEqual([true, false]);
      expect(rows.results[0].refunded_amount_cents).toBe(962);
    } finally { stripe.restore(); }
  });
});
