// #5140 (part of #5126), slice 2: a bank payment while it settles (migration 0277, worker/lib/bank-payments.js). A bank payment
// is `processing` for up to four business days: it is listed in My purchases as on its way, the order is made only when Stripe
// says it succeeded, and one that fails makes no order and tells the buyer. Card payments, and everything with the payment
// switch off, are as they were. Stripe is faked at the fetch boundary; webhooks are signed like Stripe's. Own file (own D1).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { isBankPaymentIntent, recordBankPaymentStatus } from './lib/bank-payments.js';
import { sweepWaitingBankPayments, BANK_PAYMENT_RECHECK_AFTER_MS } from './lib/bank-payment-sweeps.js';
import { bankPaymentWaitingLine, bankPaymentArrivedNotice, bankPaymentFailedNotice, BANK_PAYMENT_WAITING_NOTE, BANK_FAILED_EARLY_USE_ENDED } from '../shared/payment-copy.js';
import { bankPaymentWaitingNameText, bankPaymentWaitingNoteText } from '../src/account/myPurchases.js';

let seller;
let host;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
  const adminSession = (await signupAdmin('pbw-admin')).session;
  seller = await signupSeller('pbw-seller');
  host = await signupAdmin('pbw-host');
  landletId = 'pbw-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_pbw', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});
afterEach(() => { delete env.PAYMENT_CHOICE_ENABLED; env.BASKET_CHECKOUT_ENABLED = undefined; });
afterAll(() => { env.STRIPE_WEBHOOK_SECRET = undefined; });

// An avatar (owned once, nothing to ship) unless `physical`, which is a thing that is shipped and can be bought again.
async function product(tag, priceCents = 1000, { physical = false } = {}) {
  const templateId = `pbw-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, ...(physical ? {} : { category: 'avatar' }), color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `pbw-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return instanceId;
}

// Runs `fn` with Stripe faked. Creating a payment answers a new id; reading one answers whatever `stored` holds for it.
async function withStripe(fn, stored = new Map()) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    calls.push({ path, method: init?.method || 'GET', body: new URLSearchParams(String(init?.body || '')) });
    if ((init?.method || 'GET') === 'POST' && path.endsWith('/cancel')) {
      const id = path.split('/')[1];
      const refusal = stored.get(`${id}:cancel`); // 'refuse', or a status the payment moved on to (which is why it is refused)
      if (refusal) {
        if (refusal !== 'refuse') stored.set(id, { ...stored.get(id), status: refusal });
        return new Response(JSON.stringify({ error: { message: 'This PaymentIntent cannot be cancelled.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      if (stored.has(id)) stored.set(id, { ...stored.get(id), status: 'canceled' });
      return new Response(JSON.stringify({ id, status: 'canceled' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const held = (init?.method || 'GET') === 'GET' ? stored.get(path.replace('payment_intents/', '')) : undefined;
    if (held === 'unreadable') return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } });
    const answer = held || { id: `pi_pbw_${calls.length}_${crypto.randomUUID().slice(0, 8)}`, client_secret: 'cs_pbw' };
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await fn(calls); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}
const metadataOf = (sent) => Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));

// Starts a payment for the product the way the Buy sheet does and answers the PaymentIntent as Stripe would hold it.
async function startPayment(instanceId, buyer, paymentMethod, body = {}) {
  env.PAYMENT_CHOICE_ENABLED = 'true';
  return withStripe(async (calls) => {
    const started = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod, ...body }) }));
    expect(started.response.status, JSON.stringify(started.body)).toBe(200);
    const sent = calls.find((c) => c.path === 'payment_intents').body;
    return { id: started.body.paymentIntentId, client_secret: 'cs_pbw', amount: Number(sent.get('amount')), metadata: metadataOf(sent) };
  });
}

let eventCount = 0;
async function postStripeWebhook(type, paymentIntent, created = Math.floor(Date.now() / 1000)) {
  eventCount += 1;
  const rawBody = JSON.stringify({ id: `evt_pbw_${eventCount}`, type, created, data: { object: paymentIntent } });
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const response = await SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody,
  });
  expect(response.status).toBe(200);
}
const mine = async (buyer) => (await api('/purchases/mine', buyer.session())).body;
const bankRow = (id) => env.DB.prepare('SELECT user_id, buyer_builder_id, product_name, product_count, quantity, amount_cents, status FROM bank_payments WHERE payment_intent_id = ?').bind(id).first();
const bankNotices = async (builderId) => (await env.DB.prepare("SELECT message, kind FROM notifications WHERE builder_id = ? AND message LIKE 'Your bank payment%' ORDER BY created_at, notification_id").bind(builderId).all()).results;
const orderCount = async (id) => (await env.DB.prepare('SELECT count(*) AS n FROM purchases WHERE payment_intent_id = ?').bind(id).first()).n;

describe('the words for a bank payment on its way (#5140)', () => {
  it('say what is being paid, how long a bank takes, and how it ended', () => {
    expect(bankPaymentWaitingLine(941)).toBe('Paying by bank · $9.41');
    expect(BANK_PAYMENT_WAITING_NOTE).toBe('A bank payment takes up to four business days. Your order is placed when it arrives.');
    expect(bankPaymentArrivedNotice('Blue Chair')).toBe('Your bank payment for "Blue Chair" arrived and your order is placed. It is in My purchases.');
    expect(bankPaymentFailedNotice('Blue Chair', 941)).toBe('Your bank payment of $9.41 for "Blue Chair" did not go through, so you have not been charged and the order was not placed. You can buy it again in Shop.');
    // A cart's one payment names its first product and how many more, and says where the products are now.
    expect(bankPaymentArrivedNotice('Blue Chair', 2)).toBe('Your bank payment for "Blue Chair" and 2 more arrived and your order is placed. It is in My purchases.');
    expect(bankPaymentFailedNotice('Blue Chair', 3368, { moreCount: 1, inCart: true })).toBe('Your bank payment of $33.68 for "Blue Chair" and 1 more did not go through, so you have not been charged and the order was not placed. The products are in your cart.');
    expect(bankPaymentFailedNotice('Blue Chair', 941, { inCart: true })).toContain('The product is in your cart.');
  });
  it('name the product, with its quantity or how many more products came with it', () => {
    expect(bankPaymentWaitingNameText({ productName: 'Blue Chair', quantity: 1, productCount: 1 })).toBe('Blue Chair');
    expect(bankPaymentWaitingNameText({ productName: 'Blue Chair', quantity: 3, productCount: 1 })).toBe('Blue Chair · Qty 3');
    expect(bankPaymentWaitingNameText({ productName: 'Blue Chair', quantity: 1, productCount: 3 })).toBe('Blue Chair and 2 more');
    expect(bankPaymentWaitingNameText({ productName: 'Blue Chair' })).toBe('Blue Chair');
    // #5141: the row's second line, with and without something that can be used already.
    expect(bankPaymentWaitingNoteText({ productName: 'Blue Chair' })).toBe(BANK_PAYMENT_WAITING_NOTE);
    expect(bankPaymentWaitingNoteText({ productName: 'Moss Walker', usableNow: true })).toBe(`${BANK_PAYMENT_WAITING_NOTE} You can use it now. If the payment does not go through, it leaves what you own.`);
  });
  for (const text of [BANK_PAYMENT_WAITING_NOTE, bankPaymentArrivedNotice('x'), bankPaymentArrivedNotice('x', 2), bankPaymentFailedNotice('x', 100), bankPaymentFailedNotice('x', 100, { moreCount: 2, inCart: true })]) {
    it(`uses no internal word: ${text.slice(0, 40)} ... ${text.slice(-30)}`, () => {
      expect(text).not.toMatch(/ACH|PaymentIntent|Stripe|processing|webhook|item\b/i);
    });
  }
});

describe('which payments are bank payments of ours', () => {
  it('only a payment our checkout made by bank for a product', () => {
    const ours = { id: 'pi_1', metadata: { paymentMethod: 'bank', instanceId: 'i', templateId: 't' } };
    expect(isBankPaymentIntent(ours)).toBe(true);
    expect(isBankPaymentIntent({ ...ours, metadata: { ...ours.metadata, paymentMethod: 'card' } })).toBe(false);
    expect(isBankPaymentIntent({ id: 'pi_1', metadata: { instanceId: 'i', templateId: 't' } })).toBe(false); // made with the switch off
    expect(isBankPaymentIntent({ id: 'pi_1', metadata: { paymentMethod: 'bank' } })).toBe(false); // not from our checkout
    expect(isBankPaymentIntent({ id: 'pi_1', metadata: { paymentMethod: 'bank', basketOrderId: 'bko_1' } })).toBe(true); // a cart's one payment
    expect(isBankPaymentIntent({ id: 'pi_1', metadata: { basketOrderId: 'bko_1' } })).toBe(false); // a cart paid by card
    expect(isBankPaymentIntent({ metadata: ours.metadata })).toBe(false);
    expect(isBankPaymentIntent(null)).toBe(false);
  });
  it('locks the paying account into a bank payment, and leaves a card payment as it was', async () => {
    const instanceId = await product('meta');
    const buyer = await signupBuilder('pbw-buyer-meta');
    const bank = await startPayment(instanceId, buyer, 'bank');
    const account = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(buyer.builderId).first();
    expect(bank.metadata.buyerUserId).toBe(account.user_id);
    const card = await startPayment(instanceId, buyer, 'card');
    expect('buyerUserId' in card.metadata).toBe(false);
  });
});

describe('a bank payment that arrives (#5140)', () => {
  it('is listed as on its way, makes no order until it succeeds, then becomes the order and tells the buyer once', async () => {
    const instanceId = await product('arrives');
    const buyer = await signupBuilder('pbw-buyer-arrives');
    const other = await signupBuilder('pbw-other-arrives');
    const intent = await startPayment(instanceId, buyer, 'bank');
    expect((await mine(buyer)).bankPayments).toEqual([]); // nothing until the bank has been asked

    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' });
    expect(await bankRow(intent.id)).toMatchObject({ buyer_builder_id: buyer.builderId, product_name: 'Thing arrives', product_count: 1, quantity: 1, amount_cents: 941, status: 'processing' });
    const waiting = await mine(buyer);
    expect(waiting.purchases).toEqual([]);
    expect(waiting.bankPayments).toHaveLength(1);
    expect(Object.keys(waiting.bankPayments[0]).sort()).toEqual(['amountCents', 'productCount', 'productName', 'quantity', 'startedAt', 'usableNow']); // no payment id
    expect(waiting.bankPayments[0]).toMatchObject({ productName: 'Thing arrives', productCount: 1, quantity: 1, amountCents: 941 });
    expect(await orderCount(intent.id)).toBe(0); // nothing delivered, nobody paid
    expect((await mine(other)).bankPayments).toEqual([]); // only its own account sees it
    // The person's data export carries it, and nobody else's does.
    const exported = (await api('/auth/export-data', buyer.session())).body.commerce.bankPayments;
    expect(exported).toHaveLength(1);
    expect(exported[0]).toMatchObject({ productName: 'Thing arrives', productCount: 1, quantity: 1, amountCents: 941, status: 'processing' });
    expect((await api('/auth/export-data', other.session())).body.commerce.bankPayments).toEqual([]);
    expect(await bankNotices(buyer.builderId)).toEqual([]); // the sheet says it is on its way; no notice for that

    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' }); // a redelivery
    expect((await mine(buyer)).bankPayments).toHaveLength(1);

    await postStripeWebhook('payment_intent.succeeded', { ...intent, status: 'succeeded' });
    expect((await bankRow(intent.id)).status).toBe('succeeded');
    const after = await mine(buyer);
    expect(after.bankPayments).toEqual([]);
    expect(after.purchases).toHaveLength(1);
    expect(after.purchases[0]).toMatchObject({ productName: 'Thing arrives', totalCents: 941, chargedCents: 941, paymentMethod: 'bank', bankDiscountCents: 59 });
    expect(await bankNotices(buyer.builderId)).toEqual([{ message: bankPaymentArrivedNotice('Thing arrives'), kind: 'purchases' }]);

    await postStripeWebhook('payment_intent.succeeded', { ...intent, status: 'succeeded' }); // a redelivery
    expect(await orderCount(intent.id)).toBe(1);
    expect(await bankNotices(buyer.builderId)).toHaveLength(1);
    // A late "did not go through" for a payment that has arrived changes nothing: arrived is final.
    await postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' });
    expect((await bankRow(intent.id)).status).toBe('succeeded');
    expect(await bankNotices(buyer.builderId)).toHaveLength(1);
  });

  it('only the first page of My purchases carries the waiting payments', async () => {
    const instanceId = await product('pages');
    const buyer = await signupBuilder('pbw-buyer-pages');
    const done = await startPayment(instanceId, buyer, 'bank');
    await postStripeWebhook('payment_intent.succeeded', { ...done, status: 'succeeded' });
    const first = await mine(buyer);
    expect(first.bankPayments).toEqual([]);
    const cursor = btoa(JSON.stringify(['2999-01-01T00:00:00.000Z', 'z']));
    const later = await api(`/purchases/mine?cursor=${encodeURIComponent(cursor)}`, buyer.session());
    expect(later.response.status).toBe(200);
    expect(later.body.purchases).toHaveLength(1);
    expect('bankPayments' in later.body).toBe(false);
  });
});

describe('a bank payment that does not go through (#5140)', () => {
  it('makes no order, leaves My purchases, and tells the buyer once that they were not charged', async () => {
    const instanceId = await product('fails');
    const buyer = await signupBuilder('pbw-buyer-fails');
    const intent = await startPayment(instanceId, buyer, 'bank');
    const t0 = Math.floor(Date.now() / 1000);
    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' }, t0);
    await postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' }, t0 + 100);
    expect((await bankRow(intent.id)).status).toBe('failed');
    const after = await mine(buyer);
    expect(after.bankPayments).toEqual([]);
    expect(after.purchases).toEqual([]);
    expect(await orderCount(intent.id)).toBe(0);
    // #5141: the avatar was theirs to use while the payment was on its way (worker/bank-early-use.test.js), so the notice says it has gone.
    const failedNotice = `${bankPaymentFailedNotice('Thing fails', 941)} ${BANK_FAILED_EARLY_USE_ENDED}`;
    expect(await bankNotices(buyer.builderId)).toEqual([{ message: failedNotice, kind: 'purchases' }]);

    await postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' }, t0 + 100); // a redelivery
    expect(await bankNotices(buyer.builderId)).toHaveLength(1);
    // The "on its way" event delivered late (it is older than the failure) does not bring the payment back.
    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' }, t0);
    expect((await bankRow(intent.id)).status).toBe('failed');
    expect((await mine(buyer)).bankPayments).toEqual([]);
    // The same payment tried again with another bank account is on its way again, and can still arrive.
    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' }, t0 + 200);
    expect((await bankRow(intent.id)).status).toBe('processing');
    expect((await mine(buyer)).bankPayments).toHaveLength(1);
    await postStripeWebhook('payment_intent.succeeded', { ...intent, status: 'succeeded' }, t0 + 300);
    expect(await orderCount(intent.id)).toBe(1);
    expect((await bankNotices(buyer.builderId)).map((n) => n.message)).toEqual([failedNotice, bankPaymentArrivedNotice('Thing fails')]);
  });

  it('a failure that arrives before the payment was ever recorded as on its way still tells the buyer, and blocks a late "on its way"', async () => {
    // The "on its way" delivery can be the one that was lost, so the buyer may have left the sheet believing it was fine.
    const instanceId = await product('early');
    const buyer = await signupBuilder('pbw-buyer-early');
    const intent = await startPayment(instanceId, buyer, 'bank');
    const t0 = Math.floor(Date.now() / 1000);
    await postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' }, t0 + 50);
    expect((await bankRow(intent.id)).status).toBe('failed');
    expect(await bankNotices(buyer.builderId)).toEqual([{ message: bankPaymentFailedNotice('Thing early', 941), kind: 'purchases' }]);
    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' }, t0);
    expect((await bankRow(intent.id)).status).toBe('failed');
    expect((await mine(buyer)).bankPayments).toEqual([]);
    await postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' }, t0 + 50); // a redelivery
    expect(await bankNotices(buyer.builderId)).toHaveLength(1);
  });

  it('two events in the same second: the one that ended the payment wins, whichever is applied first', async () => {
    const t0 = Math.floor(Date.now() / 1000);
    const failed = { status: 'requires_payment_method' };
    // "on its way" first, then the failure with the same time: the failure is applied.
    const a = await startPayment(await product('tie-a'), await signupBuilder('pbw-buyer-tie-a'), 'bank');
    await postStripeWebhook('payment_intent.processing', { ...a, status: 'processing' }, t0);
    await postStripeWebhook('payment_intent.payment_failed', { ...a, ...failed }, t0);
    expect((await bankRow(a.id)).status).toBe('failed');
    // The failure first, then "on its way" with the same time: it does not bring the payment back.
    const b = await startPayment(await product('tie-b'), await signupBuilder('pbw-buyer-tie-b'), 'bank');
    await postStripeWebhook('payment_intent.payment_failed', { ...b, ...failed }, t0);
    await postStripeWebhook('payment_intent.processing', { ...b, status: 'processing' }, t0);
    expect((await bankRow(b.id)).status).toBe('failed');
  });

  it('a payment that failed and then succeeded on a retry tells the buyer it arrived', async () => {
    const instanceId = await product('retry');
    const buyer = await signupBuilder('pbw-buyer-retry');
    const intent = await startPayment(instanceId, buyer, 'bank');
    const t0 = Math.floor(Date.now() / 1000);
    await postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' }, t0);
    await postStripeWebhook('payment_intent.succeeded', { ...intent, status: 'succeeded' }, t0 + 100); // no "on its way" seen in between
    expect((await bankRow(intent.id)).status).toBe('succeeded');
    expect(await orderCount(intent.id)).toBe(1);
    expect((await bankNotices(buyer.builderId)).map((n) => n.message)).toEqual([bankPaymentFailedNotice('Thing retry', 941), bankPaymentArrivedNotice('Thing retry')]);
  });

  it('ignores a card that was declined, and a payment that is not from our checkout', async () => {
    const instanceId = await product('card');
    const buyer = await signupBuilder('pbw-buyer-card');
    const card = await startPayment(instanceId, buyer, 'card');
    await postStripeWebhook('payment_intent.payment_failed', { ...card, status: 'requires_payment_method' });
    await postStripeWebhook('payment_intent.processing', { ...card, status: 'processing' });
    await postStripeWebhook('payment_intent.processing', { id: 'pi_not_ours', amount: 500, status: 'processing', metadata: { paymentMethod: 'bank' } });
    expect((await env.DB.prepare("SELECT count(*) AS n FROM bank_payments WHERE payment_intent_id IN (?, 'pi_not_ours')").bind(card.id).first()).n).toBe(0);
    expect(await bankNotices(buyer.builderId)).toEqual([]);
    expect(await recordBankPaymentStatus(env.DB, card, 'processing')).toBeNull();
    expect(await recordBankPaymentStatus(env.DB, { ...card, metadata: { ...card.metadata, paymentMethod: 'bank' } }, 'refunded')).toBeNull(); // not a status
  });
});

describe('the buyer\'s own finalize call while a bank payment is on its way (#5140)', () => {
  const finalize = (paymentIntentId) => api('/purchases/finalize', { method: 'POST', body: JSON.stringify({ paymentIntentId }) });

  it('answers that it is on its way instead of an error, and lists it even before the webhook', async () => {
    const instanceId = await product('finalize');
    const buyer = await signupBuilder('pbw-buyer-finalize');
    const intent = await startPayment(instanceId, buyer, 'bank');
    const stored = new Map([[intent.id, { ...intent, status: 'processing' }]]);
    await withStripe(async () => {
      const answer = await finalize(intent.id);
      expect(answer.response.status, JSON.stringify(answer.body)).toBe(202);
      expect(answer.body).toEqual({ processing: true, bankPayment: { amountCents: 941, usableNow: true } }); // #5141: an avatar, usable while it is on its way
      expect((await finalize(intent.id)).response.status).toBe(202); // asked again: the same answer, still one row
    }, stored);
    expect((await mine(buyer)).bankPayments).toHaveLength(1);
    expect(await orderCount(intent.id)).toBe(0);
    // The webhook's failure closes a row this call made, and a later call here cannot reopen what a webhook closed.
    await postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' });
    expect((await bankRow(intent.id)).status).toBe('failed');
    expect(await recordBankPaymentStatus(env.DB, { ...intent, status: 'processing' }, 'processing')).toEqual({ changed: false, previousStatus: 'failed' });
    expect((await bankRow(intent.id)).status).toBe('failed');
  });

  it('makes the order when the payment has succeeded by then, and closes the waiting row', async () => {
    const instanceId = await product('late');
    const buyer = await signupBuilder('pbw-buyer-late');
    const intent = await startPayment(instanceId, buyer, 'bank');
    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' });
    const stored = new Map([[intent.id, { ...intent, status: 'succeeded' }]]);
    await withStripe(async () => {
      const answer = await finalize(intent.id);
      expect(answer.response.status, JSON.stringify(answer.body)).toBe(201);
      expect(answer.body.purchase).toMatchObject({ totalCents: 941, paymentMethod: 'bank' });
    }, stored);
    expect((await bankRow(intent.id)).status).toBe('succeeded');
    expect((await mine(buyer)).bankPayments).toEqual([]);
  });

  it('still refuses a card payment that has not completed, as before', async () => {
    const instanceId = await product('cardwait');
    const buyer = await signupBuilder('pbw-buyer-cardwait');
    const card = await startPayment(instanceId, buyer, 'card');
    const stored = new Map([[card.id, { ...card, status: 'processing' }]]);
    await withStripe(async () => {
      const answer = await finalize(card.id);
      expect(answer.response.status).toBe(400);
      expect(answer.body.code).toBe('payment_processing');
    }, stored);
    expect(await bankRow(card.id)).toBeNull();
  });
});

describe('My purchases never shows a paid order as still on its way', () => {
  it('leaves out a waiting row whose order exists', async () => {
    const instanceId = await product('guard');
    const buyer = await signupBuilder('pbw-buyer-guard');
    const intent = await startPayment(instanceId, buyer, 'bank');
    await postStripeWebhook('payment_intent.succeeded', { ...intent, status: 'succeeded' });
    expect((await bankRow(intent.id)).status).toBe('succeeded'); // recorded as arrived even though it was never seen on its way
    expect((await bankNotices(buyer.builderId)).map((n) => n.message)).toEqual([bankPaymentArrivedNotice('Thing guard')]); // and the buyer is told: a bank payment never arrives while they are on the sheet
    // As if the write that closed the row had been lost.
    await env.DB.prepare("UPDATE bank_payments SET status = 'processing' WHERE payment_intent_id = ?").bind(intent.id).run();
    const page = await mine(buyer);
    expect(page.purchases).toHaveLength(1);
    expect(page.bankPayments).toEqual([]);
  });
});

// From the second read of #5345: a bank payment ends days after the shopper has left and only a webhook says how, so a
// waiting row that has heard nothing for hours is looked up at Stripe (worker/lib/bank-payment-sweeps.js).
describe('the sweep of bank payments left on their way (#5140)', () => {
  // As if the payment went on its way that long ago and nothing has been heard since (the row's last change and the time of
  // the event that made it are both that old).
  const quiet = (id, ms = BANK_PAYMENT_RECHECK_AFTER_MS + 60 * 1000) => env.DB.prepare('UPDATE bank_payments SET updated_at = ?, status_event_at = ? WHERE payment_intent_id = ?')
    .bind(new Date(Date.now() - ms).toISOString(), Math.floor((Date.now() - ms) / 1000), id).run();
  const reads = (calls) => calls.filter((c) => c.method === 'GET' && c.path.startsWith('payment_intents/'));
  async function waiting(tag) {
    const instanceId = await product(tag);
    const buyer = await signupBuilder(`pbw-buyer-${tag}`);
    const intent = await startPayment(instanceId, buyer, 'bank');
    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' });
    return { buyer, intent };
  }
  // Earlier tests leave rows on their way; none of them is old enough to be looked at unless this block makes it so.

  it('makes the order for a payment whose success was never delivered, and tells the buyer', async () => {
    const { buyer, intent } = await waiting('sweep-ok');
    await quiet(intent.id);
    const counts = await withStripe(() => sweepWaitingBankPayments(env), new Map([[intent.id, { ...intent, status: 'succeeded' }]]));
    expect(counts).toEqual({ arrived: 1, failed: 0, waiting: 0, cancelled: 0 });
    expect(await orderCount(intent.id)).toBe(1);
    expect((await bankRow(intent.id)).status).toBe('succeeded');
    expect((await bankNotices(buyer.builderId)).map((n) => n.message)).toEqual([bankPaymentArrivedNotice('Thing sweep-ok')]);
    expect((await mine(buyer)).bankPayments).toEqual([]);
  });

  it('closes a payment whose failure was never delivered, and tells the buyer they were not charged', async () => {
    const { buyer, intent } = await waiting('sweep-fail');
    await quiet(intent.id);
    const counts = await withStripe(() => sweepWaitingBankPayments(env), new Map([[intent.id, { ...intent, status: 'requires_payment_method' }]]));
    expect(counts).toEqual({ arrived: 0, failed: 1, waiting: 0, cancelled: 0 });
    expect((await bankRow(intent.id)).status).toBe('failed');
    expect(await orderCount(intent.id)).toBe(0);
    expect((await bankNotices(buyer.builderId)).map((n) => n.message)).toEqual([`${bankPaymentFailedNotice('Thing sweep-fail', 941)} ${BANK_FAILED_EARLY_USE_ENDED}`]);
    // The failure's own webhook arriving afterwards changes nothing and tells nobody again.
    await postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' });
    expect(await bankNotices(buyer.builderId)).toHaveLength(1);
  });

  it('leaves a payment that is still on its way, and does not ask about it again until it has been quiet as long again', async () => {
    const { buyer, intent } = await waiting('sweep-wait');
    await quiet(intent.id);
    const stored = new Map([[intent.id, { ...intent, status: 'processing' }]]);
    await withStripe(async (calls) => {
      expect(await sweepWaitingBankPayments(env)).toEqual({ arrived: 0, failed: 0, waiting: 1, cancelled: 0 });
      expect(reads(calls)).toHaveLength(1);
      expect(await sweepWaitingBankPayments(env)).toEqual({ arrived: 0, failed: 0, waiting: 0, cancelled: 0 });
      expect(reads(calls)).toHaveLength(1); // not asked again
    }, stored);
    expect((await bankRow(intent.id)).status).toBe('processing');
    expect(await bankNotices(buyer.builderId)).toEqual([]);
  });

  it('does not ask Stripe about a payment that went on its way a moment ago', async () => {
    const { intent } = await waiting('sweep-fresh');
    await withStripe(async (calls) => {
      await sweepWaitingBankPayments(env);
      expect(reads(calls).filter((c) => c.path.endsWith(intent.id))).toHaveLength(0);
    }, new Map([[intent.id, { ...intent, status: 'succeeded' }]]));
    expect((await bankRow(intent.id)).status).toBe('processing');
  });

  it('leaves a payment it cannot read as it was, tells nobody, and puts it at the back of the queue', async () => {
    const { buyer, intent } = await waiting('sweep-unread');
    await quiet(intent.id);
    await withStripe(async (calls) => {
      expect(await sweepWaitingBankPayments(env)).toEqual({ arrived: 0, failed: 0, waiting: 0, cancelled: 0 });
      expect(reads(calls)).toHaveLength(1);
      await sweepWaitingBankPayments(env);
      expect(reads(calls)).toHaveLength(1);
    }, new Map([[intent.id, 'unreadable']]));
    expect((await bankRow(intent.id)).status).toBe('processing');
    expect(await bankNotices(buyer.builderId)).toEqual([]);
  });

  it('a retry that began after the sweep read Stripe is not lost: its "on its way" still applies after the failure', async () => {
    const { intent } = await waiting('sweep-retry');
    await quiet(intent.id);
    const sweepBeganMs = Date.now();
    await withStripe(() => sweepWaitingBankPayments(env, sweepBeganMs), new Map([[intent.id, { ...intent, status: 'requires_payment_method' }]]));
    expect((await bankRow(intent.id)).status).toBe('failed');
    // The shopper tried again in the very second the sweep began: that event is still newer than the failure the sweep wrote.
    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' }, Math.floor(sweepBeganMs / 1000));
    expect((await bankRow(intent.id)).status).toBe('processing');
  });

  it('does not close a payment that has heard something newer than the sweep, and does not count it as closed', async () => {
    const { buyer, intent } = await waiting('sweep-newer');
    // Quiet by the clock on the row, but the event that put it on its way is dated now (a retry a moment ago).
    await env.DB.prepare('UPDATE bank_payments SET updated_at = ? WHERE payment_intent_id = ?').bind(new Date(Date.now() - BANK_PAYMENT_RECHECK_AFTER_MS - 60 * 1000).toISOString(), intent.id).run();
    // The sweep dates its failure one second before its own clock, and an ending wins a tie, so on a slow runner a sweep that
    // started a second or more after the webhook would (rightly) close the payment. Give it the event's own time as its clock
    // so "newer than the sweep" is true by construction and the test does not depend on how fast the machine is (#5356).
    const { status_event_at: eventAtS } = await env.DB.prepare('SELECT status_event_at FROM bank_payments WHERE payment_intent_id = ?').bind(intent.id).first();
    const counts = await withStripe(() => sweepWaitingBankPayments(env, eventAtS * 1000), new Map([[intent.id, { ...intent, status: 'requires_payment_method' }]]));
    expect(counts).toEqual({ arrived: 0, failed: 0, waiting: 1, cancelled: 0 });
    expect((await bankRow(intent.id)).status).toBe('processing');
    expect(await bankNotices(buyer.builderId)).toEqual([]);
  });

  it('does nothing while Stripe is not configured', async () => {
    expect(await sweepWaitingBankPayments(env)).toEqual({ arrived: 0, failed: 0, waiting: 0, cancelled: 0 });
  });
});

// The design on #5140 (2026-12-15): a bank payment for one product is recorded the moment it is made, so buying the same
// product again finds it before a second payment exists (worker/lib/bank-payment-guard.js, shared with the cart).
describe('one product is not paid for twice because a bank payment was left unfinished (#5140)', () => {
  const buy = (instanceId, buyer, body) => api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify(body) }));
  const created = (calls) => calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST');
  const cancels = (calls) => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/cancel')).map((c) => c.path.split('/')[1]);
  const fullRow = (id) => env.DB.prepare('SELECT instance_id, quantity, amount_cents, status FROM bank_payments WHERE payment_intent_id = ?').bind(id).first();
  const unfinished = (intent, status = 'requires_action') => new Map([[intent.id, { ...intent, status }]]);

  it('records a bank payment as started when it is made: not listed in My purchases, and nothing for a card', async () => {
    const instanceId = await product('started');
    const buyer = await signupBuilder('pbw-buyer-started');
    const bank = await startPayment(instanceId, buyer, 'bank');
    expect(await fullRow(bank.id)).toEqual({ instance_id: instanceId, quantity: 1, amount_cents: 941, status: 'started' });
    expect((await mine(buyer)).bankPayments).toEqual([]);
    expect((await api('/auth/export-data', buyer.session())).body.commerce.bankPayments).toMatchObject([{ status: 'started', amountCents: 941 }]);
    const other = await signupBuilder('pbw-buyer-started-card');
    const card = await startPayment(instanceId, other, 'card');
    expect(await fullRow(card.id)).toBeNull();
  });

  it('paying by card while a bank payment for the same product is unfinished cancels the bank payment first, and tells nobody', async () => {
    const instanceId = await product('replace');
    const buyer = await signupBuilder('pbw-buyer-replace');
    const bank = await startPayment(instanceId, buyer, 'bank');
    await withStripe(async (calls) => {
      const card = await buy(instanceId, buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(card.body.paymentIntentId).not.toBe(bank.id);
      expect(cancels(calls)).toEqual([bank.id]);
      expect(created(calls)).toHaveLength(1);
    }, unfinished(bank));
    expect((await fullRow(bank.id)).status).toBe('cancelled');
    expect(await bankNotices(buyer.builderId)).toEqual([]);
    // Cancelled is final: an event for it that turns up later changes nothing.
    await postStripeWebhook('payment_intent.processing', { ...bank, status: 'processing' });
    await postStripeWebhook('payment_intent.payment_failed', { ...bank, status: 'requires_payment_method' });
    expect((await fullRow(bank.id)).status).toBe('cancelled');
    expect(await bankNotices(buyer.builderId)).toEqual([]);
  });

  it('coming back to finish the same bank payment is handed that payment: nothing is cancelled and nothing new is made', async () => {
    const instanceId = await product('comeback');
    const buyer = await signupBuilder('pbw-buyer-comeback');
    const bank = await startPayment(instanceId, buyer, 'bank');
    await withStripe(async (calls) => {
      const again = await buy(instanceId, buyer, { paymentMethod: 'bank' });
      expect(again.response.status, JSON.stringify(again.body)).toBe(200);
      expect(again.body).toMatchObject({ requiresPayment: true, paymentIntentId: bank.id, clientSecret: 'cs_pbw', chargeCents: 941, paymentMethod: 'bank', bankDiscountCents: 59 });
      expect(cancels(calls)).toEqual([]);
      expect(created(calls)).toHaveLength(0);
    }, unfinished(bank));
    expect((await fullRow(bank.id)).status).toBe('started');
  });

  it('a different quantity is a different payment: the unfinished one is cancelled and a new one started', async () => {
    const instanceId = await product('quantity');
    const buyer = await signupBuilder('pbw-buyer-quantity');
    const bank = await startPayment(instanceId, buyer, 'bank');
    let second;
    await withStripe(async (calls) => {
      second = await buy(instanceId, buyer, { paymentMethod: 'bank', quantity: 2 });
      expect(second.response.status, JSON.stringify(second.body)).toBe(200);
      expect(second.body.paymentIntentId).not.toBe(bank.id);
      expect(cancels(calls)).toEqual([bank.id]);
    }, unfinished(bank, 'requires_payment_method'));
    expect((await fullRow(bank.id)).status).toBe('cancelled');
    expect(await fullRow(second.body.paymentIntentId)).toMatchObject({ instance_id: instanceId, quantity: 2, status: 'started' });
  });

  it('refuses once when the bank payment is already on its way and we had not heard, then lets the shopper buy another on purpose', async () => {
    // A thing that is shipped can be bought again: once the first payment is listed in My purchases, a second is a choice.
    const instanceId = await product('onway', 1000, { physical: true });
    const buyer = await signupBuilder('pbw-buyer-onway');
    const address = { shippingAddress: TEST_SHIPPING_ADDRESS };
    const bank = await startPayment(instanceId, buyer, 'bank', address);
    await withStripe(async (calls) => {
      const refused = await buy(instanceId, buyer, { paymentMethod: 'card', ...address });
      expect(refused.response.status).toBe(409);
      expect(refused.body.code).toBe('bank_payment_exists');
      expect(created(calls)).toHaveLength(0);
      expect(cancels(calls)).toEqual([]);
      expect((await fullRow(bank.id)).status).toBe('processing');
      expect((await mine(buyer)).bankPayments).toHaveLength(1); // now the shopper can see it
      const another = await buy(instanceId, buyer, { paymentMethod: 'card', ...address });
      expect(another.response.status, JSON.stringify(another.body)).toBe(200);
      expect(created(calls)).toHaveLength(1);
    }, unfinished(bank, 'processing'));
  });

  // #5141: an avatar is the buyer's to use while a small bank payment is on its way, and then the refusal is the plain "you
  // already own this". This one is priced over what is handed over early, so it is not theirs yet and the bank payment refuses.
  it('keeps refusing an avatar while its bank payment is on its way: a buyer owns it only once, and does not own it yet', async () => {
    const instanceId = await product('ownedonce', 3000);
    const buyer = await signupBuilder('pbw-buyer-ownedonce');
    const bank = await startPayment(instanceId, buyer, 'bank');
    await postStripeWebhook('payment_intent.processing', { ...bank, status: 'processing' }); // recorded, listed in My purchases
    // The same avatar placed somewhere else is the same avatar.
    const elsewhere = 'pbw-instance-ownedonce-2';
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: elsewhere, landletId, templateId: 'pbw-template-ownedonce', x: 3, y: 0 }) }))).response.status).toBe(201);
    await withStripe(async (calls) => {
      for (const where of [instanceId, elsewhere]) {
        for (const paymentMethod of ['card', 'bank']) {
          const refused = await buy(where, buyer, { paymentMethod });
          expect(refused.response.status, `${where} ${paymentMethod}`).toBe(409);
          expect(refused.body.code).toBe('bank_payment_exists');
        }
      }
      expect(created(calls)).toHaveLength(0);
      expect(calls.filter((c) => c.method === 'GET')).toHaveLength(0); // our own record is enough to refuse
    });
    // Someone else can still buy it.
    const stranger = await signupBuilder('pbw-stranger-ownedonce');
    await withStripe(async () => {
      expect((await buy(instanceId, stranger, { paymentMethod: 'card' })).response.status).toBe(200);
    });
    // And when the payment does not go through, the buyer can buy it after all.
    await postStripeWebhook('payment_intent.payment_failed', { ...bank, status: 'requires_payment_method' }, Math.floor(Date.now() / 1000) + 60);
    await withStripe(async () => {
      expect((await buy(instanceId, buyer, { paymentMethod: 'card' })).response.status).toBe(200);
    });
  });

  it('an unfinished bank payment for an avatar is found from wherever else that avatar is placed', async () => {
    const instanceId = await product('twoplaces');
    const buyer = await signupBuilder('pbw-buyer-twoplaces');
    const bank = await startPayment(instanceId, buyer, 'bank');
    const elsewhere = 'pbw-instance-twoplaces-2';
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: elsewhere, landletId, templateId: 'pbw-template-twoplaces', x: 4, y: 0 }) }))).response.status).toBe(201);
    await withStripe(async (calls) => {
      // By bank again, but at the other place: a different payment, so the unfinished one is cancelled, not handed back.
      const second = await buy(elsewhere, buyer, { paymentMethod: 'bank' });
      expect(second.response.status, JSON.stringify(second.body)).toBe(200);
      expect(second.body.paymentIntentId).not.toBe(bank.id);
      expect(cancels(calls)).toEqual([bank.id]);
    }, unfinished(bank));
    expect((await fullRow(bank.id)).status).toBe('cancelled');
  });

  it('a cart is covered too: it cancels an unfinished one-product bank payment for a product in it, and is refused for an avatar on its way', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const inCart = (buyer, instanceId) => api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId }) }));
    const checkout = (buyer, body = {}) => api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify(body) }));
    // An unfinished one-product bank payment, then the same product paid for through the cart by card.
    const first = await product('cart-unfinished');
    const buyer = await signupBuilder('pbw-buyer-cart-unfinished');
    const bank = await startPayment(first, buyer, 'bank');
    env.BASKET_CHECKOUT_ENABLED = 'true';
    expect((await inCart(buyer, first)).response.status).toBe(201);
    await withStripe(async (calls) => {
      const paid = await checkout(buyer, { paymentMethod: 'card' });
      expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
      expect(cancels(calls)).toEqual([bank.id]);
    }, unfinished(bank));
    expect((await fullRow(bank.id)).status).toBe('cancelled');
    // An avatar whose one-product bank payment is on its way cannot be bought again through the cart.
    const second = await product('cart-onway', 3000); // over what is handed over early (#5141), so not theirs yet
    const other = await signupBuilder('pbw-buyer-cart-onway');
    const going = await startPayment(second, other, 'bank');
    await postStripeWebhook('payment_intent.processing', { ...going, status: 'processing' });
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    expect((await inCart(other, second)).response.status).toBe(201);
    await withStripe(async (calls) => {
      const refused = await checkout(other, { paymentMethod: 'card' });
      expect(refused.response.status).toBe(409);
      expect(refused.body.code).toBe('bank_payment_exists');
      expect(created(calls)).toHaveLength(0);
    });
  });

  it('refuses when the bank payment has already arrived, and makes its order', async () => {
    const instanceId = await product('paid');
    const buyer = await signupBuilder('pbw-buyer-paid');
    const bank = await startPayment(instanceId, buyer, 'bank');
    await withStripe(async (calls) => {
      const refused = await buy(instanceId, buyer, { paymentMethod: 'bank' });
      expect(refused.response.status).toBe(409);
      expect(refused.body.code).toBe('bank_payment_exists');
      expect(created(calls)).toHaveLength(0);
    }, unfinished(bank, 'succeeded'));
    expect(await orderCount(bank.id)).toBe(1);
    expect((await fullRow(bank.id)).status).toBe('succeeded');
  });

  it('refuses rather than risk two payments when the earlier one cannot be read or cancelled, and says "already paid" only when it is', async () => {
    const instanceId = await product('stuck');
    const buyer = await signupBuilder('pbw-buyer-stuck');
    const bank = await startPayment(instanceId, buyer, 'bank');
    await withStripe(async (calls) => {
      const unread = await buy(instanceId, buyer, { paymentMethod: 'card' });
      expect(unread.response.status).toBe(503);
      expect(unread.body.code).toBe('payment_not_started');
      expect(created(calls)).toHaveLength(0);
    }, new Map([[bank.id, 'unreadable']]));
    await withStripe(async (calls) => {
      const stuck = await buy(instanceId, buyer, { paymentMethod: 'card' });
      expect(stuck.response.status).toBe(503);
      expect(stuck.body.code).toBe('payment_not_started');
      expect(created(calls)).toHaveLength(0);
    }, new Map([[bank.id, { ...bank, status: 'requires_action' }], [`${bank.id}:cancel`, 'refuse']]));
    expect((await fullRow(bank.id)).status).toBe('started');
    await withStripe(async (calls) => {
      const moved = await buy(instanceId, buyer, { paymentMethod: 'card' });
      expect(moved.response.status).toBe(409);
      expect(moved.body.code).toBe('bank_payment_exists');
      expect(created(calls)).toHaveLength(0);
    }, new Map([[bank.id, { ...bank, status: 'requires_action' }], [`${bank.id}:cancel`, 'processing']]));
    expect((await fullRow(bank.id)).status).toBe('processing');
  });

  it('looks only at this buyer\'s payments for this product', async () => {
    const instanceId = await product('mine-only');
    const elsewhere = await product('mine-other');
    const buyer = await signupBuilder('pbw-buyer-mine-only');
    const stranger = await signupBuilder('pbw-stranger-mine-only');
    const theirs = await startPayment(instanceId, stranger, 'bank');
    const mineElsewhere = await startPayment(elsewhere, buyer, 'bank');
    await withStripe(async (calls) => {
      const card = await buy(instanceId, buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(calls.filter((c) => c.method === 'GET')).toHaveLength(0); // nothing of anyone's was read
      expect(cancels(calls)).toEqual([]);
    }, new Map([[theirs.id, { ...theirs, status: 'requires_action' }], [mineElsewhere.id, { ...mineElsewhere, status: 'requires_action' }]]));
    expect((await fullRow(theirs.id)).status).toBe('started');
    expect((await fullRow(mineElsewhere.id)).status).toBe('started');
  });
});

describe('the sweep and a bank payment nobody finished (#5140)', () => {
  const age = (id, { quietMs, madeMs }) => env.DB.prepare('UPDATE bank_payments SET updated_at = ?, created_at = ? WHERE payment_intent_id = ?')
    .bind(new Date(Date.now() - quietMs).toISOString(), new Date(Date.now() - madeMs).toISOString(), id).run();
  const DAY = 24 * 60 * 60 * 1000;
  const status = async (id) => (await env.DB.prepare('SELECT status FROM bank_payments WHERE payment_intent_id = ?').bind(id).first()).status;
  async function unfinishedPayment(tag) {
    const instanceId = await product(tag);
    const buyer = await signupBuilder(`pbw-buyer-${tag}`);
    return { buyer, intent: await startPayment(instanceId, buyer, 'bank') };
  }

  it('leaves one that is days old and can still be finished, and asks about it once a day', async () => {
    const { intent } = await unfinishedPayment('unf-young');
    await age(intent.id, { quietMs: DAY + 60 * 1000, madeMs: 3 * DAY });
    await withStripe(async (calls) => {
      expect(await sweepWaitingBankPayments(env)).toMatchObject({ cancelled: 0, arrived: 0 });
      await sweepWaitingBankPayments(env);
      expect(calls.filter((c) => c.method === 'GET' && c.path.endsWith(intent.id))).toHaveLength(1);
      expect(calls.filter((c) => c.path.endsWith('/cancel'))).toHaveLength(0);
    }, new Map([[intent.id, { ...intent, status: 'requires_action' }]]));
    expect(await status(intent.id)).toBe('started');
  });

  it('cancels one that is older than a bank payment is kept, at Stripe and here, and tells nobody', async () => {
    const { buyer, intent } = await unfinishedPayment('unf-old');
    await age(intent.id, { quietMs: DAY + 60 * 1000, madeMs: 12 * DAY });
    await withStripe(async (calls) => {
      expect(await sweepWaitingBankPayments(env)).toMatchObject({ cancelled: 1 });
      expect(calls.filter((c) => c.path.endsWith('/cancel')).map((c) => c.path.split('/')[1])).toEqual([intent.id]);
    }, new Map([[intent.id, { ...intent, status: 'requires_payment_method' }]]));
    expect(await status(intent.id)).toBe('cancelled');
    expect(await bankNotices(buyer.builderId)).toEqual([]);
  });

  it('finds a payment whose every event was lost: one that arrived gets its order, one on its way is listed', async () => {
    const paid = await unfinishedPayment('unf-paid');
    const going = await unfinishedPayment('unf-going');
    await age(paid.intent.id, { quietMs: DAY + 60 * 1000, madeMs: 2 * DAY });
    await age(going.intent.id, { quietMs: DAY + 60 * 1000, madeMs: 2 * DAY });
    await withStripe(() => sweepWaitingBankPayments(env), new Map([
      [paid.intent.id, { ...paid.intent, status: 'succeeded' }], [going.intent.id, { ...going.intent, status: 'processing' }],
    ]));
    expect(await status(paid.intent.id)).toBe('succeeded');
    expect(await orderCount(paid.intent.id)).toBe(1);
    expect(await status(going.intent.id)).toBe('processing');
    expect((await mine(going.buyer)).bankPayments).toHaveLength(1);
    // The failure of the one on its way, arriving later with its own (older) time, still applies.
    await postStripeWebhook('payment_intent.payment_failed', { ...going.intent, status: 'requires_payment_method' }, Math.floor(Date.now() / 1000) - 3600);
    expect(await status(going.intent.id)).toBe('failed');
  });

  it('does not ask about one made a moment ago', async () => {
    const { intent } = await unfinishedPayment('unf-fresh');
    await withStripe(async (calls) => {
      await sweepWaitingBankPayments(env);
      expect(calls.filter((c) => c.path.endsWith(intent.id))).toHaveLength(0);
    }, new Map([[intent.id, { ...intent, status: 'succeeded' }]]));
    expect(await status(intent.id)).toBe('started');
  });
});
