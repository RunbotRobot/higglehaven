// #5141 (part of #5126): one product paid by bank whose seller was stopped (suspended, or closed) in the days the payment was
// on its way (worker/lib/bank-seller-stopped.js). When the payment arrives the order is written, as the record that it did,
// and refunded whole at once with the seller's transfer reversed: the same rule a cart line already has (#4616). A seller who
// is fine, a card payment, and a later delivery of the same event are as they were. Stripe is faked at the fetch boundary;
// webhooks are signed like Stripe's. Own file (own D1).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { bankPaymentArrivedNotice } from '../shared/payment-copy.js';
import { SELLER_STOPPED_BUYER_REASON } from './lib/bank-seller-stopped.js';

let host;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
  const adminSession = (await signupAdmin('bss-admin')).session;
  host = await signupAdmin('bss-host');
  landletId = 'bss-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
});
afterEach(() => { delete env.PAYMENT_CHOICE_ENABLED; });
afterAll(() => { env.STRIPE_WEBHOOK_SECRET = undefined; });

// Stripe, faked for the whole test. `refuseRefund` makes the refund call answer as Stripe does when it will not make one.
function mockStripe() {
  const calls = [];
  const flags = { refuseRefund: false };
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const method = init?.method || 'GET';
    calls.push({ path, method, body: new URLSearchParams(String(init?.body || '')), key: new Headers(init?.headers || {}).get('idempotency-key') });
    if (method === 'POST' && path === 'refunds' && flags.refuseRefund) return answer({ error: { message: 'Insufficient funds in Stripe account.' } }, 400);
    return answer({ id: `obj_bss_${calls.length}_${crypto.randomUUID().slice(0, 8)}`, client_secret: 'cs_bss' });
  };
  return {
    calls, flags,
    refunds: () => calls.filter((c) => c.method === 'POST' && c.path === 'refunds'),
    restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; },
  };
}
const metadataOf = (sent) => Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));

// A seller of their own with one product placed on the host's lándlet: an avatar (digital, owned once) unless `physical`.
let placedAt = 0;
async function world(tag, { physical = false } = {}) {
  const seller = await signupSeller(`bss-seller-${tag}`);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(`acct_bss_${tag}`, new Date().toISOString(), seller.sellerId).run();
  const templateId = `bss-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, ...(physical ? {} : { category: 'avatar' }), color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `bss-instance-${tag}`;
  placedAt += 2;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: placedAt % 12, y: Math.floor(placedAt / 12) * 2 }) }))).response.status).toBe(201);
  const buyer = await signupBuilder(`bss-buyer-${tag}`);
  const sellerUserId = (await env.DB.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(seller.sellerId).first()).user_id;
  const sellerBuilderId = (await env.DB.prepare('SELECT builder_id FROM builders WHERE user_id = ?').bind(sellerUserId).first())?.builder_id;
  return { seller, sellerUserId, sellerBuilderId, templateId, instanceId, buyer, tag };
}
const suspend = (w) => env.DB.prepare("INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at) VALUES (?, ?, ?, 'x', '2099-01-01T00:00:00Z')")
  .bind(`sus-bss-${w.tag}`, w.sellerUserId, w.sellerUserId).run();

async function startPayment(w, stripe, paymentMethod, physical = false) {
  env.PAYMENT_CHOICE_ENABLED = 'true';
  const started = await api(`/instances/${w.instanceId}/purchase`, w.buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod, ...(physical ? { shippingAddress: TEST_SHIPPING_ADDRESS } : {}) }) }));
  expect(started.response.status, JSON.stringify(started.body)).toBe(200);
  const sent = stripe.calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST').at(-1).body;
  return { id: started.body.paymentIntentId, client_secret: 'cs_bss', amount: Number(sent.get('amount')), metadata: metadataOf(sent) };
}

let eventCount = 0;
async function postStripeWebhook(type, paymentIntent, created = Math.floor(Date.now() / 1000)) {
  eventCount += 1;
  const rawBody = JSON.stringify({ id: `evt_bss_${eventCount}`, type, created, data: { object: paymentIntent } });
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const response = await SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody,
  });
  expect(response.status).toBe(200);
}
const onItsWay = (intent) => postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' });
const arrived = (intent) => postStripeWebhook('payment_intent.succeeded', { ...intent, status: 'succeeded' });

const order = (paymentIntentId) => env.DB.prepare('SELECT * FROM purchases WHERE payment_intent_id = ?').bind(paymentIntentId).first();
const notices = async (builderId) => (await env.DB.prepare('SELECT message FROM notifications WHERE builder_id = ? ORDER BY created_at, notification_id').bind(builderId).all()).results.map((r) => r.message);
const owns = async (w) => !!(await env.DB.prepare('SELECT 1 FROM owned_avatars WHERE builder_id = ? AND template_id = ?').bind(w.buyer.builderId, w.templateId).first());
const higgles = async () => (await env.DB.prepare('SELECT higgles_balance_cents AS cents FROM builders WHERE builder_id = ?').bind(host.builderId).first()).cents;

describe('a bank payment that arrives for a seller stopped while it was on its way (#5141)', () => {
  it('writes the order, refunds it whole with the seller\'s transfer reversed, delivers nothing and tells the buyer what happened', async () => {
    const stripe = mockStripe();
    try {
      const w = await world('halted');
      const intent = await startPayment(w, stripe, 'bank');
      await onItsWay(intent);
      expect(await owns(w)).toBe(true); // #5141: theirs to use while it is on its way (worker/bank-early-use.test.js)
      await suspend(w);
      const before = await higgles();

      await arrived(intent);

      const row = await order(intent.id);
      expect(row).toMatchObject({ payment_method: 'bank', total_cents: 941, refunded_amount_cents: 941 }); // the record that the payment arrived
      expect(row.refunded_at).toBeTruthy();
      // One refund: the whole charge, with the transfer Stripe made to the seller pulled back and the application fee handed
      // back, so the seller is out exactly what they were sent and the platform keeps nothing.
      const refunds = stripe.refunds();
      expect(refunds).toHaveLength(1);
      expect(Object.fromEntries(refunds[0].body)).toEqual({ payment_intent: intent.id, amount: '941', reverse_transfer: 'true', refund_application_fee: 'true' });
      expect(refunds[0].key).toBe(`refund-seller-stopped:${row.purchase_id}`);
      expect(await owns(w)).toBe(false); // nothing delivered
      expect(await higgles()).toBe(before); // the builder's share came and went
      const told = await notices(w.buyer.builderId);
      expect(told.filter((m) => m.includes(SELLER_STOPPED_BUYER_REASON))).toEqual([
        `Your payment for "Thing halted" was refunded: $9.41 is on its way back to your original payment method. ${SELLER_STOPPED_BUYER_REASON}`,
      ]);
      expect(told).not.toContain(bankPaymentArrivedNotice('Thing halted')); // "arrived and your order is placed" would be untrue
      expect(told.join(' ')).not.toMatch(/suspend/i);
      // The payment is no longer listed as on its way.
      expect((await env.DB.prepare('SELECT status FROM bank_payments WHERE payment_intent_id = ?').bind(intent.id).first()).status).toBe('succeeded');
      expect((await api('/purchases/mine', w.buyer.session())).body.bankPayments).toEqual([]);

      await arrived(intent); // a redelivery refunds nothing more and tells nobody again
      expect(stripe.refunds()).toHaveLength(1);
      expect((await notices(w.buyer.builderId)).filter((m) => m.includes(SELLER_STOPPED_BUYER_REASON))).toHaveLength(1);
    } finally { stripe.restore(); }
  });

  it('does the same for a seller whose account was closed, and never tells them an order is waiting to ship', async () => {
    const stripe = mockStripe();
    try {
      const w = await world('closed', { physical: true });
      const intent = await startPayment(w, stripe, 'bank', true);
      await onItsWay(intent);
      await env.DB.prepare('INSERT INTO closed_sellers (seller_id, user_id) VALUES (?, ?)').bind(w.seller.sellerId, w.sellerUserId).run();
      await arrived(intent);
      expect((await order(intent.id)).refunded_at).toBeTruthy();
      expect(stripe.refunds()).toHaveLength(1);
      expect((await notices(w.sellerBuilderId)).filter((m) => /ship/i.test(m))).toEqual([]);
    } finally { stripe.restore(); }
  });

  it('leaves the order standing when the seller is fine, and says it arrived', async () => {
    const stripe = mockStripe();
    try {
      const w = await world('fine');
      const intent = await startPayment(w, stripe, 'bank');
      await onItsWay(intent);
      await arrived(intent);
      expect((await order(intent.id)).refunded_at).toBeNull();
      expect(stripe.refunds()).toEqual([]);
      expect(await owns(w)).toBe(true);
      expect(await notices(w.buyer.builderId)).toContain(bankPaymentArrivedNotice('Thing fine'));
    } finally { stripe.restore(); }
  });

  it('never refunds a completed sale because its seller was stopped afterwards and the event came again', async () => {
    const stripe = mockStripe();
    try {
      const w = await world('later');
      const intent = await startPayment(w, stripe, 'bank');
      await onItsWay(intent);
      await arrived(intent);
      await suspend(w);
      await arrived(intent); // a late redelivery
      expect((await order(intent.id)).refunded_at).toBeNull();
      expect(stripe.refunds()).toEqual([]);
      expect(await owns(w)).toBe(true);
    } finally { stripe.restore(); }
  });

  it('leaves the order standing, and nothing half-done, when Stripe will not make the refund', async () => {
    const stripe = mockStripe();
    try {
      const w = await world('refused');
      const intent = await startPayment(w, stripe, 'bank');
      await onItsWay(intent);
      await suspend(w);
      stripe.flags.refuseRefund = true;
      await arrived(intent); // the webhook still answers 200: the order is recorded
      const row = await order(intent.id);
      expect(row.refunded_at).toBeNull();
      expect(row.refunded_amount_cents || 0).toBe(0);
      expect(stripe.refunds()).toHaveLength(1);
      expect(await owns(w)).toBe(true); // as it stood before this rule existed
      expect((await notices(w.buyer.builderId)).filter((m) => m.includes(SELLER_STOPPED_BUYER_REASON))).toEqual([]);
      expect(await notices(w.buyer.builderId)).toContain(bankPaymentArrivedNotice('Thing refused'));
    } finally { stripe.restore(); }
  });

  // The refund has been sent but the reversal after it fails part way (forced here by a trigger on the table it deletes
  // from). Nothing retries that, so it must be somewhere the owner reads.
  it('writes a row in the admin log when the money went back but the reversal after it did not finish', async () => {
    const stripe = mockStripe();
    await env.DB.prepare("CREATE TRIGGER bss_force_failure BEFORE DELETE ON owned_avatar_purchases BEGIN SELECT RAISE(ABORT, 'forced failure'); END").run();
    try {
      const w = await world('unfinished');
      const intent = await startPayment(w, stripe, 'bank');
      await onItsWay(intent);
      await suspend(w);
      await arrived(intent); // still answers 200: the order is recorded and the money has gone back
      const row = await order(intent.id);
      expect(row.refunded_at).toBeTruthy(); // marked, so it can never be refunded twice
      expect(stripe.refunds()).toHaveLength(1);
      const logged = await env.DB.prepare("SELECT admin_user_id, target_type, target_id, detail_json FROM admin_action_log WHERE action_type = 'bank_seller_stopped_reversal_unfinished'").all();
      expect(logged.results).toHaveLength(1);
      expect(logged.results[0]).toMatchObject({ admin_user_id: null, target_type: 'purchase', target_id: row.purchase_id });
      expect(JSON.parse(logged.results[0].detail_json)).toMatchObject({ refundedCents: 941, sellerId: w.seller.sellerId });
      await arrived(intent); // a redelivery sends no second refund and writes no second row
      expect(stripe.refunds()).toHaveLength(1);
      expect((await env.DB.prepare("SELECT count(*) AS n FROM admin_action_log WHERE action_type = 'bank_seller_stopped_reversal_unfinished'").first()).n).toBe(1);
    } finally {
      await env.DB.prepare('DROP TRIGGER IF EXISTS bss_force_failure').run();
      stripe.restore();
    }
  });

  it('leaves a card payment as it was: the order stands even if its seller was stopped in the seconds it took', async () => {
    const stripe = mockStripe();
    try {
      const w = await world('card');
      const intent = await startPayment(w, stripe, 'card');
      await suspend(w);
      await arrived(intent);
      expect((await order(intent.id)).refunded_at).toBeNull();
      expect(stripe.refunds()).toEqual([]);
      expect(await owns(w)).toBe(true);
    } finally { stripe.restore(); }
  });
});
