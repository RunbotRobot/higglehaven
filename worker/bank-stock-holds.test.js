// #5141 (part of #5126): stock held while a bank payment is on its way (migration 0286, worker/lib/bank-payments.js).
// A bank payment takes up to four business days, so the quantity it pays for leaves stock when the payment is first on its
// way, is consumed (not taken twice) by the order when the payment arrives, and goes back when it fails. A card payment, and
// a product with no stock count, are as they were. Stripe is faked at the fetch boundary; webhooks are signed like Stripe's.
// The cart's side is in worker/payment-choice-bank-cart.test.js. Own file (own D1).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { recordBankPaymentStatus } from './lib/bank-payments.js';
import { sweepBankPaymentLeftovers, BANK_STOCK_HOLD_EXPIRES_AFTER_MS } from './lib/bank-payment-sweeps.js';

let seller;
let host;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
  const adminSession = (await signupAdmin('bsh-admin')).session;
  seller = await signupSeller('bsh-seller');
  host = await signupAdmin('bsh-host');
  landletId = 'bsh-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_bsh', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});
afterEach(() => { delete env.PAYMENT_CHOICE_ENABLED; });
afterAll(() => { env.STRIPE_WEBHOOK_SECRET = undefined; });

// A thing that is shipped (so it can be bought more than once and in a quantity), with `stock` units, or unlimited when null.
let placedAt = 0;
async function product(tag, stock) {
  const templateId = `bsh-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000, sellerId: seller.sellerId,
    ...(stock === null ? {} : { stockQuantity: stock }),
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `bsh-instance-${tag}`;
  placedAt += 2;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: placedAt % 12, y: Math.floor(placedAt / 12) * 2 }) }))).response.status).toBe(201);
  return { instanceId, templateId };
}

async function withStripe(fn) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    calls.push({ path, method: init?.method || 'GET', body: new URLSearchParams(String(init?.body || '')) });
    return new Response(JSON.stringify({ id: `pi_bsh_${calls.length}_${crypto.randomUUID().slice(0, 8)}`, client_secret: 'cs_bsh' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await fn(calls); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}
const metadataOf = (sent) => Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
const buy = (instanceId, buyer, body) => api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ shippingAddress: TEST_SHIPPING_ADDRESS, ...body }) }));

// Starts a payment the way the Buy sheet does and answers the PaymentIntent as Stripe would hold it.
async function startPayment(instanceId, buyer, paymentMethod, quantity = 1) {
  env.PAYMENT_CHOICE_ENABLED = 'true';
  return withStripe(async (calls) => {
    const started = await buy(instanceId, buyer, { paymentMethod, quantity });
    expect(started.response.status, JSON.stringify(started.body)).toBe(200);
    const sent = calls.find((c) => c.path === 'payment_intents').body;
    return { id: started.body.paymentIntentId, client_secret: 'cs_bsh', amount: Number(sent.get('amount')), metadata: metadataOf(sent) };
  });
}

let eventCount = 0;
async function postStripeWebhook(type, paymentIntent, created = Math.floor(Date.now() / 1000)) {
  eventCount += 1;
  const rawBody = JSON.stringify({ id: `evt_bsh_${eventCount}`, type, created, data: { object: paymentIntent } });
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const response = await withStripe(() => SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody,
  }));
  expect(response.status).toBe(200);
}
const onItsWay = (intent, at) => postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' }, at);
const failed = (intent, at) => postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' }, at);
const arrived = (intent, at) => postStripeWebhook('payment_intent.succeeded', { ...intent, status: 'succeeded' }, at);

const stockOf = async (templateId) => (await env.DB.prepare('SELECT stock_quantity FROM catalog_templates WHERE template_id = ?').bind(templateId).first()).stock_quantity;
const holds = async (paymentIntentId) => (await env.DB.prepare('SELECT template_id, quantity, applied FROM bank_stock_holds WHERE payment_intent_id = ?').bind(paymentIntentId).all()).results;
const orders = async (paymentIntentId) => (await env.DB.prepare('SELECT quantity FROM purchases WHERE payment_intent_id = ?').bind(paymentIntentId).all()).results;
const placed = async (instanceId) => !!(await env.DB.prepare('SELECT 1 FROM placed_instances WHERE instance_id = ?').bind(instanceId).first());

describe('stock while a bank payment is on its way (#5141)', () => {
  it('holds the last unit from the moment the payment is on its way, sells it to nobody else, and takes it once when the payment arrives', async () => {
    const { instanceId, templateId } = await product('last', 1);
    const buyer = await signupBuilder('bsh-buyer-last');
    const other = await signupBuilder('bsh-other-last');
    const intent = await startPayment(instanceId, buyer, 'bank');
    expect(await stockOf(templateId)).toBe(1); // nothing is held for a payment that has only been started
    expect(await holds(intent.id)).toEqual([]);

    await onItsWay(intent);
    expect(await stockOf(templateId)).toBe(0);
    expect(await holds(intent.id)).toEqual([{ template_id: templateId, quantity: 1, applied: 1 }]);
    // Nobody else can buy it, by card or by bank, and it is still standing where it was placed: the payment may yet fail.
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const refused = await withStripe(() => buy(instanceId, other, { paymentMethod: 'card' }));
    expect(refused.response.status).toBe(400);
    expect(refused.body.code).toBe('sold_out');
    expect(await placed(instanceId)).toBe(true);
    expect(await orders(intent.id)).toEqual([]);

    await onItsWay(intent); // a redelivery holds nothing more
    expect(await stockOf(templateId)).toBe(0);
    expect(await holds(intent.id)).toHaveLength(1);

    await arrived(intent);
    expect(await orders(intent.id)).toEqual([{ quantity: 1 }]);
    expect(await stockOf(templateId)).toBe(0); // taken once, not twice (and never below zero)
    expect(await holds(intent.id)).toEqual([]);
    // Sold out for good now, so what a sale that sells a product out does has happened: its placed copy is gone, with a marker.
    expect(await placed(instanceId)).toBe(false);
    expect((await env.DB.prepare('SELECT count(*) AS n FROM sold_out_markers WHERE template_id = ?').bind(templateId).first()).n).toBe(1);

    await arrived(intent); // a redelivery changes nothing
    expect(await orders(intent.id)).toHaveLength(1);
    expect(await stockOf(templateId)).toBe(0);
  });

  it('gives the quantity back when the payment fails, once, and holds it again if the same payment is tried again', async () => {
    const { instanceId, templateId } = await product('fails', 3);
    const buyer = await signupBuilder('bsh-buyer-fails');
    const intent = await startPayment(instanceId, buyer, 'bank', 2);
    const t0 = Math.floor(Date.now() / 1000);

    await onItsWay(intent, t0);
    expect(await stockOf(templateId)).toBe(1);
    expect(await holds(intent.id)).toEqual([{ template_id: templateId, quantity: 2, applied: 1 }]);

    await failed(intent, t0 + 100);
    expect(await stockOf(templateId)).toBe(3);
    expect(await holds(intent.id)).toEqual([]);
    await failed(intent, t0 + 100); // a redelivery gives nothing more back
    expect(await stockOf(templateId)).toBe(3);
    await onItsWay(intent, t0); // the "on its way" event delivered late (older than the failure) holds nothing
    expect(await stockOf(templateId)).toBe(3);
    expect(await holds(intent.id)).toEqual([]);

    await onItsWay(intent, t0 + 200); // tried again with another bank account
    expect(await stockOf(templateId)).toBe(1);
    await arrived(intent, t0 + 300);
    expect(await orders(intent.id)).toEqual([{ quantity: 2 }]);
    expect(await stockOf(templateId)).toBe(1);
    expect(await holds(intent.id)).toEqual([]);
    expect(await placed(instanceId)).toBe(true); // one is left, so nothing was swept
  });

  it('holds only what is left when less remains than was paid for, and gives back only that', async () => {
    const { instanceId, templateId } = await product('short', 2);
    const buyer = await signupBuilder('bsh-buyer-short');
    const intent = await startPayment(instanceId, buyer, 'bank', 2);
    // Someone else's card payment took one in the meantime.
    await env.DB.prepare('UPDATE catalog_templates SET stock_quantity = 1 WHERE template_id = ?').bind(templateId).run();
    const t0 = Math.floor(Date.now() / 1000);
    await onItsWay(intent, t0);
    expect(await stockOf(templateId)).toBe(0);
    expect(await holds(intent.id)).toEqual([{ template_id: templateId, quantity: 1, applied: 1 }]);
    await failed(intent, t0 + 100);
    expect(await stockOf(templateId)).toBe(1); // not 2: one was never there to hold
  });

  it('when it arrives short, records the order all the same and leaves stock at zero, as a card payment does', async () => {
    const { instanceId, templateId } = await product('oversold', 2);
    const buyer = await signupBuilder('bsh-buyer-oversold');
    const intent = await startPayment(instanceId, buyer, 'bank', 2);
    await env.DB.prepare('UPDATE catalog_templates SET stock_quantity = 1 WHERE template_id = ?').bind(templateId).run();
    await onItsWay(intent);
    await arrived(intent);
    expect(await orders(intent.id)).toEqual([{ quantity: 2 }]);
    expect(await stockOf(templateId)).toBe(0);
    expect(await holds(intent.id)).toEqual([]);
  });

  it('gives nothing back to a product its seller has since made unlimited, and keeps no record of it', async () => {
    const { instanceId, templateId } = await product('unlimited-later', 2);
    const buyer = await signupBuilder('bsh-buyer-unlimited-later');
    const intent = await startPayment(instanceId, buyer, 'bank');
    const t0 = Math.floor(Date.now() / 1000);
    await onItsWay(intent, t0);
    expect(await stockOf(templateId)).toBe(1);
    await env.DB.prepare('UPDATE catalog_templates SET stock_quantity = NULL WHERE template_id = ?').bind(templateId).run();
    await failed(intent, t0 + 100);
    expect(await stockOf(templateId)).toBeNull();
    expect(await holds(intent.id)).toEqual([]);
  });

  // A cart line that can no longer be bought when the payment arrives (its seller suspended in those days) is refunded, not
  // ordered, so nothing consumes its hold. Shown here at its smallest: the payment is recorded as arrived with no order written.
  it('gives back what no order consumed when the payment arrives', async () => {
    const { instanceId, templateId } = await product('unconsumed', 1);
    const buyer = await signupBuilder('bsh-buyer-unconsumed');
    const intent = await startPayment(instanceId, buyer, 'bank');
    await onItsWay(intent);
    expect(await stockOf(templateId)).toBe(0);
    expect(await recordBankPaymentStatus(env.DB, { ...intent, status: 'succeeded' }, 'succeeded')).toMatchObject({ changed: true });
    expect(await stockOf(templateId)).toBe(1);
    expect(await holds(intent.id)).toEqual([]);
  });

  it('holds nothing for a product with no stock count', async () => {
    const { instanceId, templateId } = await product('unlimited', null);
    const buyer = await signupBuilder('bsh-buyer-unlimited');
    const intent = await startPayment(instanceId, buyer, 'bank');
    await onItsWay(intent);
    expect(await stockOf(templateId)).toBeNull();
    expect(await holds(intent.id)).toEqual([]);
    await arrived(intent);
    expect(await orders(intent.id)).toHaveLength(1);
    expect(await stockOf(templateId)).toBeNull();
  });

  it('takes stock with the order, as before, for a bank payment never seen on its way and for a card payment', async () => {
    const { instanceId, templateId } = await product('plain', 5);
    const bankBuyer = await signupBuilder('bsh-buyer-plain-bank');
    const cardBuyer = await signupBuilder('bsh-buyer-plain-card');
    const bank = await startPayment(instanceId, bankBuyer, 'bank', 2);
    await arrived(bank); // its "on its way" delivery was lost
    expect(await orders(bank.id)).toEqual([{ quantity: 2 }]);
    expect(await stockOf(templateId)).toBe(3);

    const card = await startPayment(instanceId, cardBuyer, 'card');
    expect(await stockOf(templateId)).toBe(3);
    await arrived(card);
    expect(await orders(card.id)).toEqual([{ quantity: 1 }]);
    expect(await stockOf(templateId)).toBe(2);
    expect(await holds(bank.id)).toEqual([]);
    expect(await holds(card.id)).toEqual([]);
  });
});

describe('a hold that outlives its payment (#5141, the sweep)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const expiryRows = async (paymentIntentId) => (await env.DB.prepare(
    "SELECT admin_user_id, target_type, detail_json FROM admin_action_log WHERE action_type = 'bank_stock_hold_expired' AND target_id = ?",
  ).bind(paymentIntentId).all()).results;

  it('leaves alone a hold whose payment is still on its way and is not old', async () => {
    const { instanceId, templateId } = await product('sweep-fresh', 2);
    const buyer = await signupBuilder('bsh-buyer-sweep-fresh');
    const intent = await startPayment(instanceId, buyer, 'bank');
    await onItsWay(intent);
    await sweepBankPaymentLeftovers(env);
    expect(await stockOf(templateId)).toBe(1);
    expect(await holds(intent.id)).toEqual([{ template_id: templateId, quantity: 1, applied: 1 }]);
    // Thirteen days on it is still held; a bank payment that slow is unheard of, but it is not yet given up on.
    await sweepBankPaymentLeftovers(env, Date.now() + BANK_STOCK_HOLD_EXPIRES_AFTER_MS - DAY);
    expect(await stockOf(templateId)).toBe(1);
  });

  it('gives back a hold whose payment never ends after two weeks, once, with a line for the owner; the payment is not held for again', async () => {
    const { instanceId, templateId } = await product('sweep-stuck', 3);
    const buyer = await signupBuilder('bsh-buyer-sweep-stuck');
    const intent = await startPayment(instanceId, buyer, 'bank', 2);
    await onItsWay(intent);
    expect(await stockOf(templateId)).toBe(1);

    const later = Date.now() + BANK_STOCK_HOLD_EXPIRES_AFTER_MS + DAY;
    const counts = await sweepBankPaymentLeftovers(env, later);
    expect(counts.holdsExpired).toBeGreaterThanOrEqual(1);
    expect(await stockOf(templateId)).toBe(3); // back on sale
    expect(await holds(intent.id)).toEqual([{ template_id: templateId, quantity: 0, applied: 1 }]); // kept, with nothing in it
    expect(await expiryRows(intent.id)).toEqual([{ admin_user_id: null, target_type: 'payment', detail_json: JSON.stringify({ unitsBackOnSale: 2 }) }]);

    // Again: nothing more comes back and nothing more is written.
    await sweepBankPaymentLeftovers(env, later + DAY);
    expect(await stockOf(templateId)).toBe(3);
    expect(await expiryRows(intent.id)).toHaveLength(1);
    // The payment read as on its way once more (a redelivery, the buyer's own finalize call) takes no stock a second time.
    await recordBankPaymentStatus(env.DB, { ...intent, status: 'processing' }, 'processing');
    expect(await stockOf(templateId)).toBe(3);

    // If it does arrive after all, its order takes its quantity from stock, as a card payment's would, and the row goes.
    await arrived(intent);
    expect(await orders(intent.id)).toEqual([{ quantity: 2 }]);
    expect(await stockOf(templateId)).toBe(1);
    expect(await holds(intent.id)).toEqual([]);
  });

  it('gives back an old hold whose payment has no record left', async () => {
    const { templateId } = await product('sweep-orphan', 5);
    const old = new Date(Date.now() - BANK_STOCK_HOLD_EXPIRES_AFTER_MS - DAY).toISOString();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO bank_stock_holds (payment_intent_id, template_id, quantity, applied, created_at) VALUES ('pi_bsh_orphan', ?, 2, 1, ?)").bind(templateId, old),
      env.DB.prepare('UPDATE catalog_templates SET stock_quantity = 3 WHERE template_id = ?').bind(templateId),
    ]);
    await sweepBankPaymentLeftovers(env);
    expect(await stockOf(templateId)).toBe(5);
    expect(await expiryRows('pi_bsh_orphan')).toHaveLength(1);
  });

  it('finishes the ending of a payment whose hold was left behind, and never touches one that is on its way again', async () => {
    // A failed payment whose give-back never ran (the step threw): the row is still there.
    const left = await product('sweep-left', 2);
    const buyer = await signupBuilder('bsh-buyer-sweep-left');
    const intent = await startPayment(left.instanceId, buyer, 'bank');
    await onItsWay(intent);
    await env.DB.prepare("UPDATE bank_payments SET status = 'failed' WHERE payment_intent_id = ?").bind(intent.id).run(); // ended, steps not run
    expect(await stockOf(left.templateId)).toBe(1);
    const counts = await sweepBankPaymentLeftovers(env);
    expect(counts.holdsReleased).toBeGreaterThanOrEqual(1);
    expect(await stockOf(left.templateId)).toBe(2);
    expect(await holds(intent.id)).toEqual([]);
    await sweepBankPaymentLeftovers(env); // again: nothing twice
    expect(await stockOf(left.templateId)).toBe(2);

    // The guard inside the give-back: asked to release for a payment that is on its way, it does nothing.
    const going = await product('sweep-going', 2);
    const other = await signupBuilder('bsh-buyer-sweep-going');
    const live = await startPayment(going.instanceId, other, 'bank');
    await onItsWay(live);
    const { releaseStockHolds } = await import('./lib/bank-payments.js');
    await releaseStockHolds(env.DB, live.id, { onlyIfEnded: true });
    expect(await stockOf(going.templateId)).toBe(1);
    expect(await holds(live.id)).toHaveLength(1);
  });
});
