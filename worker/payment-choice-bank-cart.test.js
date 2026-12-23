// #5140 (part of #5126), slice 3: paying a cart by bank. A cart is one payment, so the card companies' charge is worked out
// once on the cart and paying by bank takes exactly that off, split over the lines; every seller is sent what a card payment
// sends them. `POST /basket/pay-ways` prices the cart both ways before any payment exists, `paymentMethod: 'bank'` on the
// checkout makes an ACH payment for the bank total, and while it settles the cart's one payment waits in bank_payments like
// one product's does. With PAYMENT_CHOICE_ENABLED off there is no choice and a bank payment is refused. Stripe is faked at
// the fetch boundary. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { recordBankPaymentStatus } from './lib/bank-payments.js';
import { sweepPendingBasketOrders, BASKET_CANCEL_AFTER_MS, BASKET_BANK_CANCEL_AFTER_MS } from './lib/basket-sweeps.js';
import { sweepWaitingBankPayments, BANK_PAYMENT_RECHECK_AFTER_MS } from './lib/bank-payment-sweeps.js';
import { bankPaymentArrivedNotice, bankPaymentFailedNotice } from '../shared/payment-copy.js';
import { cardChargeCents } from '../shared/payment-price.js';
import { PLAYER_ERROR_COPY } from '../src/errorCopy.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('pbc-admin')).session;
});
afterEach(() => { env.BASKET_CHECKOUT_ENABLED = undefined; env.SALES_TAX_ENABLED = undefined; delete env.PAYMENT_CHOICE_ENABLED; });

// Two sellers, one digital product each ($10.00 and $25.00 unless told otherwise), both in the buyer's cart.
async function world(tag, { prices = [1000, 2500], physical = false } = {}) {
  const host = await signupBuilder(`pbc-host-${tag}`);
  const buyer = await signupBuilder(`pbc-buyer-${tag}`);
  const sellers = [await signupSeller(`pbc-s1-${tag}`), await signupSeller(`pbc-s2-${tag}`)];
  const landletId = `pbc-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  for (const [i, seller] of sellers.entries()) {
    const templateId = `pbc-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, ...(physical ? {} : { category: 'avatar' }), color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: prices[i], sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    const instanceId = `pbc-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId }) }))).response.status).toBe(201);
  }
  const account = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(buyer.builderId).first();
  return { buyer, userId: account.user_id, sellers, tag, host, landletId };
}

// Stripe faked. A created payment is remembered with everything sent in its metadata; reading one answers it with the
// status in `statusOf` (by payment id), `requires_payment_method` unless set.
function mockStripe() {
  const calls = [];
  const intents = new Map();
  const statusOf = new Map();
  const flags = { refuseCancel: false, refuseCreate: null, movedOnTo: null, rateLookups: 0 };
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.RESEND_API_KEY = 'test-resend-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('api.resend.com')) return new Response('{}', { status: 200 });
    if (url.includes('webgis.dor.wa.gov')) { // the state's rate service
      flags.rateLookups += 1;
      return new Response('LocationCode=1726 Rate=0.1055 ResultCode=2', { status: 200 });
    }
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const method = init?.method || 'GET';
    const form = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, method, body: form });
    const answer = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (method === 'GET' && path.startsWith('payment_intents/')) {
      const intent = intents.get(path.split('/')[1]);
      if (!intent) return new Response('{}', { status: 500 });
      return answer({ ...intent, status: statusOf.get(intent.id) || 'requires_payment_method' });
    }
    if (method === 'POST' && path.endsWith('/cancel')) {
      if (flags.refuseCancel) {
        if (flags.movedOnTo) statusOf.set(path.split('/')[1], flags.movedOnTo); // why Stripe refused: it is no longer what was read
        return new Response(JSON.stringify({ error: { message: 'This PaymentIntent cannot be cancelled.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      const id = path.split('/')[1];
      statusOf.set(id, 'canceled');
      return answer({ id, status: 'canceled' });
    }
    if (path === 'payment_intents') {
      if (flags.refuseCreate) return new Response(JSON.stringify({ error: { message: flags.refuseCreate } }), { status: 400, headers: { 'content-type': 'application/json' } });
      const metadata = Object.fromEntries([...form.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
      const intent = { id: `pi_pbc_${crypto.randomUUID()}`, client_secret: 'cs_pbc', amount: Number(form.get('amount')), latest_charge: 'ch_pbc', metadata };
      intents.set(intent.id, intent);
      return answer(intent);
    }
    return answer({ id: `obj_${calls.length}` });
  };
  return {
    calls, intents, statusOf, flags,
    created: () => calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST'),
    restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; env.RESEND_API_KEY = undefined; },
  };
}
async function withStripe(fn) {
  const stripe = mockStripe();
  try { return await fn(stripe); } finally { stripe.restore(); }
}
const on = () => { env.BASKET_CHECKOUT_ENABLED = 'true'; env.PAYMENT_CHOICE_ENABLED = 'true'; };
const checkout = (who, body = {}) => api('/basket/checkout', who.session({ method: 'POST', body: JSON.stringify(body) }));
const payWays = (who, body = {}) => api('/basket/pay-ways', who.session({ method: 'POST', body: JSON.stringify(body) }));
const orderRow = (id) => env.DB.prepare('SELECT total_cents, payment_method, card_charge_cents, bank_discount_cents, status FROM basket_orders WHERE basket_order_id = ?').bind(id).first();
const lineRows = async (id) => (await env.DB.prepare('SELECT total_cents, commission_cents, card_charge_cents, bank_discount_cents FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no').bind(id).all()).results;
const purchaseRows = async (id) => (await env.DB.prepare('SELECT total_cents, commission_cents, payment_method, card_charge_cents, bank_discount_cents FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(id).all()).results;
const bankRow = (id) => env.DB.prepare('SELECT user_id, buyer_builder_id, basket_order_id, product_name, product_count, quantity, amount_cents, status FROM bank_payments WHERE payment_intent_id = ?').bind(id).first();
const bankNotices = async (builderId) => (await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE 'Your bank payment%' ORDER BY created_at, notification_id").bind(builderId).all()).results.map((r) => r.message);
const orderCount = async (userId) => (await env.DB.prepare('SELECT count(*) AS n FROM basket_orders WHERE user_id = ?').bind(userId).first()).n;
const cartCount = async (userId) => (await env.DB.prepare('SELECT count(*) AS n FROM basket_lines WHERE user_id = ?').bind(userId).first()).n;
const mine = async (buyer) => (await api('/purchases/mine', buyer.session())).body;

describe('with the payment switch off (what is live)', () => {
  it('offers no choice for a cart, refuses a bank payment before anything is made, and charges a card as it always did', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer, userId } = await world('off');
    await withStripe(async (stripe) => {
      expect((await payWays(buyer)).response.status).toBe(404);
      expect('choosesHowToPay' in (await api('/basket/quote', buyer.session())).body).toBe(false); // so the leaf never asks pay-ways while it is off
      const refused = await checkout(buyer, { paymentMethod: 'bank' });
      expect(refused.response.status).toBe(400);
      expect(refused.body.code).toBe('bank_not_offered');
      expect(stripe.created()).toHaveLength(0);
      expect(await orderCount(userId)).toBe(0);
      const card = await checkout(buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(card.body.totalCents).toBe(3500);
      expect('paymentMethod' in card.body).toBe(false);
      expect('bankDiscountCents' in card.body).toBe(false);
      const sent = stripe.created()[0].body;
      expect(sent.get('amount')).toBe('3500');
      expect(sent.get('payment_method_types[0]')).toBe('card');
      expect(sent.get('metadata[paymentMethod]')).toBeNull();
      expect(sent.get('metadata[buyerUserId]')).toBeNull();
    });
  });

  it('the cart has no pay-ways route while cart checkout itself is off', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { buyer } = await world('nocart');
    expect((await payWays(buyer)).response.status).toBe(404);
  });
});

describe('pricing a cart both ways (#5140)', () => {
  // $10.00 + $25.00: by card $35.00. The card companies charge 102 + 30 = 132 cents on that once, so by bank it is $33.68.
  it('gives the card total, the bank total and the saving, and creates nothing', async () => {
    expect(cardChargeCents(3500)).toBe(132);
    on();
    const { buyer, userId } = await world('ways');
    await withStripe(async (stripe) => {
      expect((await api('/basket/quote', buyer.session())).body.choosesHowToPay).toBe(true); // the leaf asks pay-ways only when told to
      expect((await api('/basket/quote?priceForMe=1', buyer.session())).body.choosesHowToPay).toBe(true);
      const ways = await payWays(buyer);
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      expect(ways.body).toEqual({ card: { totalCents: 3500, taxCents: 0 }, bank: { offered: true, totalCents: 3368, savingCents: 132, taxCents: 0 }, shippingCents: 0 });
      expect(stripe.created()).toHaveLength(0);
      expect(await orderCount(userId)).toBe(0);
    });
  });

  // No seller's account is asked whether it can take a bank payment (the cart is one payment on the platform's own account),
  // so if Stripe will not make one the refusal comes when the payment is created. The buyer reads our words, never
  // Stripe's, nothing is listed as on its way, the cart is untouched and a card still works.
  it('answers in our own words, with nothing charged, when Stripe refuses to create the cart\'s bank payment', async () => {
    on();
    const { buyer, userId } = await world('refused');
    await withStripe(async (stripe) => {
      expect((await payWays(buyer)).body.bank).toEqual({ offered: true, totalCents: 3368, savingCents: 132, taxCents: 0 });
      stripe.flags.refuseCreate = 'The payment method type "us_bank_account" is invalid. Please ensure the provided type is activated in your dashboard (https://dashboard.stripe.com/account/payments/settings).';
      const refused = await checkout(buyer, { paymentMethod: 'bank' });
      expect(refused.response.status).toBe(400);
      expect(refused.body.code).toBe('payment_not_started');
      expect(JSON.stringify(refused.body)).not.toMatch(/stripe|dashboard|us_bank_account/i);
      expect((await env.DB.prepare('SELECT count(*) AS n FROM bank_payments WHERE user_id = ?').bind(userId).first()).n).toBe(0);
      expect(await cartCount(userId)).toBe(2);
      stripe.flags.refuseCreate = null;
      const card = await checkout(buyer);
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(card.body).toMatchObject({ totalCents: 3500, paymentMethod: 'card' });
    });
  });

  // #5141: stock held while the cart's one payment is on its way (migration 0286). Two placed copies of one product are held
  // together and each line's order consumes its own part; the other product has no stock count and is untouched.
  const stockOf = async (templateId) => (await env.DB.prepare('SELECT stock_quantity FROM catalog_templates WHERE template_id = ?').bind(templateId).first()).stock_quantity;
  const holdRows = async (paymentIntentId) => (await env.DB.prepare('SELECT template_id, quantity, applied FROM bank_stock_holds WHERE payment_intent_id = ? ORDER BY template_id').bind(paymentIntentId).all()).results;
  async function cartWithTwoCopies(tag, stock) {
    // #5256: an avatar is bought once (one line, quantity one), so two placed copies of one product are physical goods here.
    const made = await world(tag, { physical: true });
    const templateId = `pbc-t0-${tag}`;
    await env.DB.prepare('UPDATE catalog_templates SET stock_quantity = ? WHERE template_id = ?').bind(stock, templateId).run();
    const second = `pbc-i0b-${tag}`;
    expect((await api('/instances', made.host.session({ method: 'POST', body: JSON.stringify({ instanceId: second, landletId: made.landletId, templateId, x: 5, y: 0 }) }))).response.status).toBe(201);
    expect((await api('/basket', made.buyer.session({ method: 'POST', body: JSON.stringify({ instanceId: second }) }))).response.status).toBe(201);
    return { ...made, templateId };
  }

  it('holds the stock of a cart paid by bank while it is on its way, and its orders take it once', async () => {
    on();
    const { buyer, templateId } = await cartWithTwoCopies('held', 5);
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank', shippingAddress: TEST_SHIPPING_ADDRESS });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      const intent = stripe.intents.get(started.body.paymentIntentId);
      expect(await stockOf(templateId)).toBe(5);
      const t0 = Math.floor(Date.now() / 1000);
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'processing' }, 'processing', t0);
      expect(await stockOf(templateId)).toBe(3);
      expect(await holdRows(intent.id)).toEqual([{ template_id: templateId, quantity: 2, applied: 1 }]); // nothing for the product with no stock count
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'processing' }, 'processing', t0); // a redelivery
      expect(await stockOf(templateId)).toBe(3);

      const done = await finalizeSucceededPaymentIntent(env, { ...intent, status: 'succeeded' });
      expect(done.status).toBe(200);
      expect(await purchaseRows(started.body.basketOrderId)).toHaveLength(3);
      expect(await stockOf(templateId)).toBe(3); // two units, taken once
      expect(await holdRows(intent.id)).toEqual([]);
    });
  });

  it('gives a cart\'s held stock back when its bank payment fails', async () => {
    on();
    const { buyer, templateId } = await cartWithTwoCopies('held-fails', 2);
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank', shippingAddress: TEST_SHIPPING_ADDRESS });
      const intent = stripe.intents.get(started.body.paymentIntentId);
      const t0 = Math.floor(Date.now() / 1000);
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'processing' }, 'processing', t0);
      expect(await stockOf(templateId)).toBe(0);
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'requires_payment_method' }, 'failed', t0 + 100);
      expect(await stockOf(templateId)).toBe(2);
      expect(await holdRows(intent.id)).toEqual([]);
      expect(await purchaseRows(started.body.basketOrderId)).toEqual([]);
    });
  });

  // #5141: an account whose bank returned an earlier payment (a row in bank_returns, not yet settled) is not offered the
  // bank for a cart either, and a cart checkout that asks for it is refused before any payment or order is made.
  it('does not offer bank for a cart after a returned payment that is not settled, says why, and a card still works', async () => {
    on();
    const { buyer, userId } = await world('returned');
    await withStripe(async (stripe) => {
      expect((await payWays(buyer)).body.bank.offered).toBe(true);
      const now = new Date().toISOString();
      await env.DB.prepare(`INSERT INTO bank_returns (purchase_id, payment_intent_id, user_id, returned_cents, seller_share_cents, recovery_state, created_at, updated_at)
        VALUES ('purchase-pbc-returned', 'pi_pbc_returned', ?, 941, 913, 'recovered', ?, ?)`).bind(userId, now, now).run();
      expect((await payWays(buyer)).body.bank).toEqual({ offered: false, notOfferedReason: 'returned_payment', totalCents: 3368, savingCents: 132, taxCents: 0 });
      const refused = await checkout(buyer, { paymentMethod: 'bank' });
      expect(refused.response.status).toBe(400);
      expect(refused.body.code).toBe('bank_off_after_return');
      expect(refused.body.error).toContain('your bank returned an earlier payment');
      expect(stripe.created()).toHaveLength(0);
      expect(await orderCount(userId)).toBe(0);
      expect(await cartCount(userId)).toBe(2);
      const card = await checkout(buyer);
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(card.body).toMatchObject({ totalCents: 3500, paymentMethod: 'card' });
      // Settled: offered again.
      await env.DB.prepare("UPDATE bank_returns SET settled_at = ? WHERE purchase_id = 'purchase-pbc-returned'").bind(now).run();
      expect((await payWays(buyer)).body.bank.offered).toBe(true);
    });
  });

  it('does not offer bank for a cart whose bank total is under a bank payment\'s minimum', async () => {
    on();
    // 30 + 30 cents: 60 by card (above the card minimum); the charge on it is 2 + 30, so by bank it is 28 cents.
    const { buyer } = await world('small', { prices: [30, 30] });
    await withStripe(async (stripe) => {
      expect((await payWays(buyer)).body.bank).toMatchObject({ offered: false, totalCents: 28, savingCents: 32 });
      const refused = await checkout(buyer, { paymentMethod: 'bank' });
      expect(refused.response.status).toBe(400);
      expect(refused.body.code).toBe('bank_not_offered');
      expect(stripe.created()).toHaveLength(0);
      expect((await checkout(buyer)).response.status).toBe(200); // a card still works
    });
  });
});

describe('paying a cart by bank (#5140)', () => {
  it('starts one ACH payment for the bank total and records what paying by bank took off each line', async () => {
    on();
    const { buyer, userId } = await world('start');
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank' });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body).toMatchObject({ requiresPayment: true, totalCents: 3368, paymentMethod: 'bank', bankDiscountCents: 132 });
      const sent = stripe.created()[0].body;
      expect(sent.get('amount')).toBe('3368');
      expect(sent.get('payment_method_types[0]')).toBe('us_bank_account');
      expect(sent.get('payment_method_options[us_bank_account][verification_method]')).toBe('automatic');
      expect(sent.get('transfer_data[destination]')).toBeNull(); // a cart's sellers are paid by transfers after it succeeds
      expect(sent.get('metadata[paymentMethod]')).toBe('bank');
      expect(sent.get('metadata[buyerUserId]')).toBe(userId);
      expect(await orderRow(started.body.basketOrderId)).toEqual({ total_cents: 3368, payment_method: 'bank', card_charge_cents: 0, bank_discount_cents: 132, status: 'pending' });
      // The lines' prices and commissions are the ones a card payment has: only who is charged the 132 cents differs.
      expect(await lineRows(started.body.basketOrderId)).toEqual([
        { total_cents: 962, commission_cents: 29, card_charge_cents: 0, bank_discount_cents: 38 },
        { total_cents: 2406, commission_cents: 72, card_charge_cents: 0, bank_discount_cents: 94 },
      ]);
    });
  });

  it('hands a double tap the bank payment it started, and never hands it to a shopper who then chooses a card', async () => {
    on();
    const { buyer, userId } = await world('retry');
    await withStripe(async (stripe) => {
      const first = await checkout(buyer, { paymentMethod: 'bank' });
      const again = await checkout(buyer, { paymentMethod: 'bank' });
      expect(again.body.paymentIntentId).toBe(first.body.paymentIntentId);
      expect(again.body).toMatchObject({ totalCents: 3368, paymentMethod: 'bank', bankDiscountCents: 132 });
      expect(stripe.created()).toHaveLength(1);
      const card = await checkout(buyer, { paymentMethod: 'card' });
      expect(card.body.paymentIntentId).not.toBe(first.body.paymentIntentId);
      expect(card.body).toMatchObject({ totalCents: 3500, paymentMethod: 'card', bankDiscountCents: 0 });
      expect(stripe.created()).toHaveLength(2);
      expect(stripe.created()[1].body.get('payment_method_types[0]')).toBe('card');
      expect(await orderCount(userId)).toBe(2);
    });
  });

  it('waits as one payment on its way, then makes the orders and pays each seller what a card payment sends them', async () => {
    on();
    const { buyer, userId, tag } = await world('arrives');
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank' });
      const intent = stripe.intents.get(started.body.paymentIntentId);
      const t0 = Math.floor(Date.now() / 1000);

      expect(await recordBankPaymentStatus(env.DB, { ...intent, status: 'processing' }, 'processing', t0)).toEqual({ changed: true, previousStatus: null });
      expect(await bankRow(intent.id)).toEqual({
        user_id: userId, buyer_builder_id: buyer.builderId, basket_order_id: started.body.basketOrderId,
        product_name: `Thing 0 ${tag}`, product_count: 2, quantity: 1, amount_cents: 3368, status: 'processing',
      });
      const waiting = await mine(buyer);
      expect(waiting.purchases).toEqual([]);
      expect(waiting.bankPayments).toHaveLength(1);
      expect(waiting.bankPayments[0]).toMatchObject({ productName: `Thing 0 ${tag}`, productCount: 2, amountCents: 3368 });
      expect(stripe.calls.filter((c) => c.path === 'transfers')).toHaveLength(0); // nobody is paid while it settles
      expect(await cartCount(userId)).toBe(0); // the products have left the cart, so they cannot be paid for twice while it settles

      const done = await finalizeSucceededPaymentIntent(env, { ...intent, status: 'succeeded' });
      expect(done.status).toBe(200);
      expect(await purchaseRows(started.body.basketOrderId)).toEqual([
        { total_cents: 962, commission_cents: 29, payment_method: 'bank', card_charge_cents: 0, bank_discount_cents: 38 },
        { total_cents: 2406, commission_cents: 72, payment_method: 'bank', card_charge_cents: 0, bank_discount_cents: 94 },
      ]);
      const transfers = stripe.calls.filter((c) => c.path === 'transfers');
      expect(Object.fromEntries(transfers.map((c) => [c.body.get('destination'), c.body.get('amount')]))).toEqual({ [`acct_0_${tag}`]: '933', [`acct_1_${tag}`]: '2334' });
      // The platform keeps the two commissions; there is no card charge to pay on.
      expect(3368 - transfers.reduce((sum, c) => sum + Number(c.body.get('amount')), 0)).toBe(29 + 72);
      expect((await orderRow(started.body.basketOrderId)).status).toBe('paid');
      expect((await bankRow(intent.id)).status).toBe('succeeded');
      expect(await bankNotices(buyer.builderId)).toEqual([bankPaymentArrivedNotice(`Thing 0 ${tag}`, 1)]);
      const after = await mine(buyer);
      expect(after.bankPayments).toEqual([]);
      expect(after.purchases).toHaveLength(2);
      expect(after.purchases.map((p) => p.chargedCents).sort((a, b) => a - b)).toEqual([962, 2406]);
      expect(await cartCount(userId)).toBe(0);

      await finalizeSucceededPaymentIntent(env, { ...intent, status: 'succeeded' }); // a redelivery
      expect(await bankNotices(buyer.builderId)).toHaveLength(1);
      expect(await purchaseRows(started.body.basketOrderId)).toHaveLength(2);
    });
  });

  it('a cart payment that does not go through makes no order, pays nobody, and puts the products back in the cart', async () => {
    on();
    const { buyer, userId, tag } = await world('fails');
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank' });
      const intent = stripe.intents.get(started.body.paymentIntentId);
      const t0 = Math.floor(Date.now() / 1000);
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'processing' }, 'processing', t0);
      expect(await cartCount(userId)).toBe(0);
      // While it settles the shopper puts one of the two back in the cart themselves, three of it.
      await env.DB.prepare('INSERT INTO basket_lines (user_id, instance_id, quantity) VALUES (?, ?, 3)').bind(userId, `pbc-i0-${tag}`).run();
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'requires_payment_method' }, 'failed', t0 + 60);
      // Both are in the cart again, and the line the shopper added is theirs, untouched.
      expect((await env.DB.prepare('SELECT instance_id, quantity FROM basket_lines WHERE user_id = ? ORDER BY instance_id').bind(userId).all()).results)
        .toEqual([{ instance_id: `pbc-i0-${tag}`, quantity: 3 }, { instance_id: `pbc-i1-${tag}`, quantity: 1 }]);
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'requires_payment_method' }, 'failed', t0 + 60); // a redelivery puts nothing back twice
      expect((await bankRow(intent.id)).status).toBe('failed');
      expect(await bankNotices(buyer.builderId)).toEqual([bankPaymentFailedNotice(`Thing 0 ${tag}`, 3368, { moreCount: 1, inCart: true })]);
      expect(await purchaseRows(started.body.basketOrderId)).toEqual([]);
      expect(stripe.calls.filter((c) => c.path === 'transfers')).toHaveLength(0);
      expect((await mine(buyer)).bankPayments).toEqual([]);
      expect(await cartCount(userId)).toBe(2);
    });
  });

  it('the buyer\'s own finalize call answers that a cart\'s bank payment is on its way', async () => {
    on();
    const { buyer } = await world('finalize');
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(started.body.paymentIntentId, 'processing');
      const answer = await api('/purchases/finalize', { method: 'POST', body: JSON.stringify({ paymentIntentId: started.body.paymentIntentId }) });
      expect(answer.response.status, JSON.stringify(answer.body)).toBe(202);
      expect(answer.body).toEqual({ processing: true, bankPayment: { amountCents: 3368, usableNow: false } }); // #5141: over what is handed over early
      expect(await bankRow(started.body.paymentIntentId)).toMatchObject({ basket_order_id: started.body.basketOrderId, product_count: 2, status: 'processing' });
      expect(await purchaseRows(started.body.basketOrderId)).toEqual([]);
    });
  });

  it('a failure that was never seen on its way leaves the cart alone (nothing was taken out of it)', async () => {
    on();
    const { buyer, userId, tag } = await world('failearly');
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank' });
      const intent = stripe.intents.get(started.body.paymentIntentId);
      await env.DB.prepare('DELETE FROM basket_lines WHERE user_id = ? AND instance_id = ?').bind(userId, `pbc-i1-${tag}`).run(); // the shopper took one out
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'requires_payment_method' }, 'failed', Math.floor(Date.now() / 1000));
      expect(await cartCount(userId)).toBe(1); // what they took out stays out
      expect(await bankNotices(buyer.builderId)).toHaveLength(1);
    });
  });

  it('a payment that names a cart order it does not belong to records nothing', async () => {
    on();
    const { buyer } = await world('forged');
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank' });
      const intent = stripe.intents.get(started.body.paymentIntentId);
      expect(await recordBankPaymentStatus(env.DB, { ...intent, id: 'pi_someone_elses', status: 'processing' }, 'processing', 1)).toBeNull();
      expect(await recordBankPaymentStatus(env.DB, { ...intent, id: 'pi_x', metadata: { paymentMethod: 'bank', basketOrderId: 'bko_missing' } }, 'processing', 1)).toBeNull();
      expect((await env.DB.prepare("SELECT count(*) AS n FROM bank_payments WHERE payment_intent_id IN ('pi_someone_elses', 'pi_x')").first()).n).toBe(0);
    });
  });
});

describe('the sweep of unpaid cart orders and a bank payment (#5140)', () => {
  const age = (orderId, ms) => env.DB.prepare('UPDATE basket_orders SET created_at = ? WHERE basket_order_id = ?').bind(new Date(Date.now() - ms).toISOString(), orderId).run();
  const cancels = (stripe) => stripe.calls.filter((c) => c.path.endsWith('/cancel'));

  it('leaves a bank order waiting on its bank account being confirmed until Stripe\'s own ten days are over', async () => {
    on();
    const { buyer } = await world('sweepwait');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'requires_action'); // waiting on the two small deposits
      await age(bank.body.basketOrderId, BASKET_CANCEL_AFTER_MS + 60 * 60 * 1000); // a day and an hour: a card order would be cancelled
      await sweepPendingBasketOrders(env);
      expect(cancels(stripe)).toHaveLength(0);
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('pending');
      await age(bank.body.basketOrderId, BASKET_BANK_CANCEL_AFTER_MS + 60 * 60 * 1000);
      await sweepPendingBasketOrders(env);
      expect(cancels(stripe)).toHaveLength(1);
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('cancelled');
    });
  });

  it('still cancels an unpaid card order after a day, and never touches a bank payment that is on its way', async () => {
    on();
    const { buyer } = await world('sweepcard');
    await withStripe(async (stripe) => {
      const card = await checkout(buyer, { paymentMethod: 'card' });
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'processing');
      await age(card.body.basketOrderId, BASKET_CANCEL_AFTER_MS + 60 * 60 * 1000);
      await age(bank.body.basketOrderId, BASKET_BANK_CANCEL_AFTER_MS + 60 * 60 * 1000);
      await sweepPendingBasketOrders(env);
      expect((await orderRow(card.body.basketOrderId)).status).toBe('cancelled');
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('pending');
      expect(cancels(stripe)).toHaveLength(1);
    });
  });

  it('finishes a bank order whose success was never delivered, and closes its waiting row', async () => {
    on();
    const { buyer, tag } = await world('sweepheal');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      const intent = stripe.intents.get(bank.body.paymentIntentId);
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'processing' }, 'processing', Math.floor(Date.now() / 1000));
      stripe.statusOf.set(intent.id, 'succeeded');
      await age(bank.body.basketOrderId, 60 * 60 * 1000);
      expect(await sweepPendingBasketOrders(env)).toMatchObject({ healed: 1 });
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('paid');
      expect((await bankRow(intent.id)).status).toBe('succeeded');
      expect(await bankNotices(buyer.builderId)).toEqual([bankPaymentArrivedNotice(`Thing 0 ${tag}`, 1)]);
    });
  });
});

// #5140, from the second read of #5345: a bank payment can sit for days (a bank account being confirmed by two small
// deposits, or the debit itself), and nothing in a cart may be paid for twice in that time.
describe('nothing in a cart is paid for twice (#5140)', () => {
  const age = (orderId, ms) => env.DB.prepare('UPDATE basket_orders SET created_at = ? WHERE basket_order_id = ?').bind(new Date(Date.now() - ms).toISOString(), orderId).run();
  const cancels = (stripe) => stripe.calls.filter((c) => c.path.endsWith('/cancel'));
  const DAY = 24 * 60 * 60 * 1000;

  it('paying by card while a bank payment waits on its bank account being confirmed cancels the bank payment first', async () => {
    on();
    const { buyer } = await world('replace');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'requires_action'); // the two small deposits are on their way
      await age(bank.body.basketOrderId, 2 * DAY);
      const card = await checkout(buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(card.body.paymentIntentId).not.toBe(bank.body.paymentIntentId);
      expect(cancels(stripe).map((c) => c.path)).toEqual([`payment_intents/${bank.body.paymentIntentId}/cancel`]);
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('cancelled');
      expect((await orderRow(card.body.basketOrderId)).status).toBe('pending');
    });
  });

  it('coming back days later to finish paying by bank is handed the same payment, and nothing is cancelled', async () => {
    on();
    const { buyer, userId } = await world('comeback');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'requires_action');
      await age(bank.body.basketOrderId, 3 * DAY);
      const again = await checkout(buyer, { paymentMethod: 'bank' });
      expect(again.response.status, JSON.stringify(again.body)).toBe(200);
      expect(again.body.paymentIntentId).toBe(bank.body.paymentIntentId);
      expect(cancels(stripe)).toHaveLength(0);
      expect(stripe.created()).toHaveLength(1);
      expect(await orderCount(userId)).toBe(1);
    });
  });

  it('a changed cart replaces a bank payment that was waiting on its bank account, even when paying by bank again', async () => {
    on();
    const { buyer, userId, tag } = await world('changed');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'requires_action');
      await env.DB.prepare('DELETE FROM basket_lines WHERE user_id = ? AND instance_id = ?').bind(userId, `pbc-i1-${tag}`).run(); // one product taken out
      const next = await checkout(buyer, { paymentMethod: 'bank' });
      expect(next.response.status, JSON.stringify(next.body)).toBe(200);
      expect(next.body.paymentIntentId).not.toBe(bank.body.paymentIntentId);
      expect(cancels(stripe)).toHaveLength(1);
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('cancelled');
    });
  });

  it('refuses a second payment when the bank payment is already on its way, and brings the cart and My purchases up to date', async () => {
    on();
    const { buyer, userId } = await world('onway');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'processing'); // Stripe knows; no webhook or finalize has told us yet
      expect(await bankRow(bank.body.paymentIntentId)).toBeNull();
      const card = await checkout(buyer, { paymentMethod: 'card' });
      expect(card.response.status).toBe(409);
      expect(card.body.code).toBe('bank_payment_exists');
      expect(stripe.created()).toHaveLength(1);
      expect(cancels(stripe)).toHaveLength(0);
      expect((await bankRow(bank.body.paymentIntentId)).status).toBe('processing');
      expect(await cartCount(userId)).toBe(0);
      expect((await mine(buyer)).bankPayments).toHaveLength(1);
      expect(await orderCount(userId)).toBe(1);
      // These are avatars, which a buyer owns only once: putting one back in the cart and paying again stays refused while
      // the first payment is on its way.
      await env.DB.prepare('INSERT INTO basket_lines (user_id, instance_id, quantity) VALUES (?, ?, 1)').bind(userId, 'pbc-i0-onway').run();
      const again = await checkout(buyer, { paymentMethod: 'card' });
      expect(again.response.status).toBe(409);
      expect(again.body.code).toBe('bank_payment_exists');
      expect(stripe.created()).toHaveLength(1);
    });
  });

  it('a thing that is shipped can be bought again on purpose once its bank payment is listed as on its way', async () => {
    on();
    const { buyer, userId, tag } = await world('again', { physical: true });
    const address = { shippingAddress: TEST_SHIPPING_ADDRESS };
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank', ...address });
      expect(bank.response.status, JSON.stringify(bank.body)).toBe(200);
      stripe.statusOf.set(bank.body.paymentIntentId, 'processing');
      expect((await checkout(buyer, { paymentMethod: 'card', ...address })).response.status).toBe(409); // news to us: refused once
      expect(await cartCount(userId)).toBe(0);
      await env.DB.prepare('INSERT INTO basket_lines (user_id, instance_id, quantity) VALUES (?, ?, 1)').bind(userId, `pbc-i0-${tag}`).run();
      const another = await checkout(buyer, { paymentMethod: 'card', ...address });
      expect(another.response.status, JSON.stringify(another.body)).toBe(200);
      expect(stripe.created()).toHaveLength(2);
    });
  });

  it('buying one of a cart\'s products by itself cancels the cart\'s unfinished bank payment first', async () => {
    on();
    const { buyer, tag } = await world('single');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'requires_action');
      const one = await api(`/instances/pbc-i0-${tag}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod: 'card' }) }));
      expect(one.response.status, JSON.stringify(one.body)).toBe(200);
      expect(cancels(stripe).map((c) => c.path)).toEqual([`payment_intents/${bank.body.paymentIntentId}/cancel`]);
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('cancelled');
    });
  });

  it('refuses a second payment when the bank payment has already arrived, and makes its orders', async () => {
    on();
    const { buyer, userId } = await world('arrived');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'succeeded'); // the success was never delivered
      const again = await checkout(buyer, { paymentMethod: 'bank' });
      expect(again.response.status).toBe(409);
      expect(again.body.code).toBe('bank_payment_exists');
      expect(stripe.created()).toHaveLength(1);
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('paid');
      expect(await purchaseRows(bank.body.basketOrderId)).toHaveLength(2);
      expect((await bankRow(bank.body.paymentIntentId)).status).toBe('succeeded');
      expect(await cartCount(userId)).toBe(0);
    });
  });

  it('refuses rather than risk two payments when the earlier bank payment cannot be read or cancelled, and never says "already paid" unless it is', async () => {
    on();
    const { buyer, userId } = await world('unreadable');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'requires_action');
      // Stripe will not cancel it and it is still not paid: we do not know why, so nothing is started and nothing is claimed.
      stripe.flags.refuseCancel = true;
      const stuck = await checkout(buyer, { paymentMethod: 'card' });
      expect(stuck.response.status).toBe(503);
      expect(stuck.body.code).toBe('payment_not_started');
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('pending');
      // Stripe will not cancel it because it went on its way between our look and the cancel: that is "already paid".
      stripe.flags.movedOnTo = 'processing';
      const moved = await checkout(buyer, { paymentMethod: 'card' });
      expect(moved.response.status).toBe(409);
      expect(moved.body.code).toBe('bank_payment_exists');
      expect((await bankRow(bank.body.paymentIntentId)).status).toBe('processing');
      expect(await cartCount(userId)).toBe(0);
      expect(stripe.created()).toHaveLength(1);
    });
    const next = await world('unread');
    await withStripe(async (stripe) => {
      const bank = await checkout(next.buyer, { paymentMethod: 'bank' });
      stripe.intents.delete(bank.body.paymentIntentId); // Stripe cannot say where it stands
      const unread = await checkout(next.buyer, { paymentMethod: 'card' });
      expect(unread.response.status).toBe(503);
      expect(unread.body.code).toBe('payment_not_started');
      expect(stripe.created()).toHaveLength(1);
    });
  });

  it('a bank payment nobody confirmed, or a failed one waiting for another try, is cancelled before a card payment is made', async () => {
    // Its client secret stays live for as long as its order is kept, so a sheet left open on another tab or device could
    // still confirm it after the card payment.
    on();
    const { buyer } = await world('afterfail');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' }); // its status reads requires_payment_method
      await age(bank.body.basketOrderId, DAY);
      const card = await checkout(buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(cancels(stripe).map((c) => c.path)).toEqual([`payment_intents/${bank.body.paymentIntentId}/cancel`]);
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('cancelled');
      expect(stripe.created()).toHaveLength(2);
    });
    const second = await world('unconfirmed');
    await withStripe(async (stripe) => {
      const bank = await checkout(second.buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'requires_confirmation'); // a bank account collected, the mandate not accepted
      const card = await checkout(second.buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(cancels(stripe)).toHaveLength(1);
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('cancelled');
    });
  });

  it('closes the order of an earlier bank payment that Stripe has already cancelled, and carries on', async () => {
    on();
    const { buyer } = await world('wascancelled');
    await withStripe(async (stripe) => {
      const bank = await checkout(buyer, { paymentMethod: 'bank' });
      stripe.statusOf.set(bank.body.paymentIntentId, 'canceled');
      const card = await checkout(buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(cancels(stripe)).toHaveLength(0);
      expect((await orderRow(bank.body.basketOrderId)).status).toBe('cancelled');
    });
  });

  it('has player copy for the refusal that says nothing was charged this time', () => {
    expect(PLAYER_ERROR_COPY.bank_payment_exists).toContain('My purchases');
    expect(PLAYER_ERROR_COPY.bank_payment_exists).toContain('You were not charged');
  });
});

describe('when a cart\'s bank payment arrives (#5140)', () => {
  it('keeps a product the shopper put back in the cart while the payment settled', async () => {
    on();
    const { buyer, userId, tag } = await world('readded');
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank' });
      const intent = stripe.intents.get(started.body.paymentIntentId);
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'processing' }, 'processing', Math.floor(Date.now() / 1000));
      expect(await cartCount(userId)).toBe(0);
      await env.DB.prepare('INSERT INTO basket_lines (user_id, instance_id, quantity) VALUES (?, ?, 3)').bind(userId, `pbc-i0-${tag}`).run(); // wants more of it
      await finalizeSucceededPaymentIntent(env, { ...intent, status: 'succeeded' });
      expect(await purchaseRows(started.body.basketOrderId)).toHaveLength(2);
      expect((await env.DB.prepare('SELECT instance_id, quantity FROM basket_lines WHERE user_id = ?').bind(userId).all()).results).toEqual([{ instance_id: `pbc-i0-${tag}`, quantity: 3 }]);
    });
  });

  it('still empties the cart for a bank payment that was never recorded as on its way', async () => {
    on();
    const { buyer, userId } = await world('direct');
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank' });
      await finalizeSucceededPaymentIntent(env, { ...stripe.intents.get(started.body.paymentIntentId), status: 'succeeded' });
      expect(await cartCount(userId)).toBe(0);
    });
  });
});

describe('a cart\'s bank payment whose failure was never delivered (#5140)', () => {
  it('is closed by the sweep, which puts the products back in the cart and tells the buyer', async () => {
    on();
    const { buyer, userId, tag } = await world('lostfail');
    await withStripe(async (stripe) => {
      const started = await checkout(buyer, { paymentMethod: 'bank' });
      const intent = stripe.intents.get(started.body.paymentIntentId);
      await recordBankPaymentStatus(env.DB, { ...intent, status: 'processing' }, 'processing', Math.floor(Date.now() / 1000) - 7 * 60 * 60);
      expect(await cartCount(userId)).toBe(0);
      await env.DB.prepare('UPDATE bank_payments SET updated_at = ? WHERE payment_intent_id = ?').bind(new Date(Date.now() - BANK_PAYMENT_RECHECK_AFTER_MS - 60 * 1000).toISOString(), intent.id).run();
      // Stripe says the debit did not go through (the payment is waiting for another try); our row still says on its way.
      expect(await sweepWaitingBankPayments(env)).toMatchObject({ failed: 1 });
      expect((await bankRow(intent.id)).status).toBe('failed');
      expect(await cartCount(userId)).toBe(2);
      expect(await bankNotices(buyer.builderId)).toEqual([bankPaymentFailedNotice(`Thing 0 ${tag}`, 3368, { moreCount: 1, inCart: true })]);
      expect((await mine(buyer)).bankPayments).toEqual([]);
      expect(await purchaseRows(started.body.basketOrderId)).toEqual([]);
    });
  });
});

describe('pricing a taxed cart both ways (#5140)', () => {
  it('asks the state for the rate once, however many lines and however many times the cart is priced', async () => {
    on();
    env.SALES_TAX_ENABLED = 'true';
    const { buyer } = await world('taxonce', { physical: true });
    await withStripe(async (stripe) => {
      const address = { name: 'Test Buyer', line1: '1 Pike Street', line2: '', city: 'Seattle', region: 'WA', postalCode: '98101', country: 'US' };
      const ways = await payWays(buyer, { shippingAddress: address });
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      expect(ways.body.card.taxCents).toBeGreaterThan(0);
      expect(ways.body.bank.taxCents).toBeGreaterThan(0);
      expect(stripe.flags.rateLookups).toBe(1);
    });
  });
});
