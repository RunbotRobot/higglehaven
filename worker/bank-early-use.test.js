// #5141 (part of #5126): an avatar or animation is the buyer's to use while their bank payment is on its way
// (migration 0289, worker/lib/bank-early-use.js). Only the ownership is early: no order, no payout and no earnings exist until
// the payment arrives. It leaves again if the payment fails, is capped ($25 until a bank payment of theirs has cleared, $100
// after) and is not given to an account whose last bank payment failed. Card payments, and everything with the payment switch
// off, are as they were. Stripe is faked at the fetch boundary; webhooks are signed like Stripe's. Own file (own D1).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { grantEarlyUse, endEarlyUse, EARLY_USE_CAP_BEFORE_FIRST_CLEARED_CENTS, EARLY_USE_CAP_CENTS } from './lib/bank-early-use.js';
import { recordBankPaymentStatus } from './lib/bank-payments.js';
import { sweepBankPaymentLeftovers } from './lib/bank-payment-sweeps.js';
import {
  bankOnItsWayMessage, bankPaymentArrivedNotice, bankPaymentFailedNotice, BANK_EARLY_USE_NOTE, BANK_FAILED_EARLY_USE_ENDED, BANK_PAYMENT_WAITING_NOTE,
} from '../shared/payment-copy.js';

let seller;
let host;
let landletId;
let placedAt = 0;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
  const adminSession = (await signupAdmin('beu-admin')).session;
  seller = await signupSeller('beu-seller');
  host = await signupAdmin('beu-host');
  landletId = 'beu-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_beu', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});
afterEach(() => { delete env.PAYMENT_CHOICE_ENABLED; env.BASKET_CHECKOUT_ENABLED = undefined; });
afterAll(() => { env.STRIPE_WEBHOOK_SECRET = undefined; });

// A placed product: an avatar unless told otherwise ('animation', or 'physical' for a thing that is shipped).
async function product(tag, priceCents = 1000, kind = 'avatar') {
  const templateId = `beu-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, ...(kind === 'physical' ? {} : { category: kind }), color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `beu-instance-${tag}`;
  placedAt += 2;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: placedAt % 12, y: Math.floor(placedAt / 12) * 2 }) }))).response.status).toBe(201);
  return { instanceId, templateId, name: `Thing ${tag}` };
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
    const method = init?.method || 'GET';
    calls.push({ path, method, body: new URLSearchParams(String(init?.body || '')) });
    const held = method === 'GET' ? stored.get(path.replace('payment_intents/', '')) : undefined;
    const answer = held || { id: `obj_beu_${calls.length}_${crypto.randomUUID().slice(0, 8)}`, client_secret: 'cs_beu' };
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await fn(calls); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}
const metadataOf = (sent) => Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
const intentFrom = (id, calls) => {
  const sent = calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST').at(-1).body;
  return { id, client_secret: 'cs_beu', amount: Number(sent.get('amount')), latest_charge: 'ch_beu', metadata: metadataOf(sent) };
};

// Starts a payment for one product the way the Buy sheet does and answers the PaymentIntent as Stripe would hold it.
async function startPayment(item, buyer, paymentMethod, body = {}) {
  env.PAYMENT_CHOICE_ENABLED = 'true';
  return withStripe(async (calls) => {
    const started = await api(`/instances/${item.instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod, ...body }) }));
    expect(started.response.status, JSON.stringify(started.body)).toBe(200);
    return intentFrom(started.body.paymentIntentId, calls);
  });
}
// Puts the products in the buyer's cart and starts one bank payment for all of them.
async function startCartPayment(items, buyer) {
  env.PAYMENT_CHOICE_ENABLED = 'true';
  env.BASKET_CHECKOUT_ENABLED = 'true';
  for (const item of items) expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId: item.instanceId }) }))).response.status).toBe(201);
  return withStripe(async (calls) => {
    const started = await api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod: 'bank' }) }));
    expect(started.response.status, JSON.stringify(started.body)).toBe(200);
    return intentFrom(started.body.paymentIntentId, calls);
  });
}

let eventCount = 0;
async function postStripeWebhook(type, paymentIntent, created = Math.floor(Date.now() / 1000)) {
  eventCount += 1;
  const rawBody = JSON.stringify({ id: `evt_beu_${eventCount}`, type, created, data: { object: paymentIntent } });
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const response = await SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody,
  });
  expect(response.status).toBe(200);
}
// Each event a little later than the last, as Stripe's are, so none is taken for an older one delivered late.
let clock = Math.floor(Date.now() / 1000);
const onItsWay = (intent) => postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' }, clock += 10);
const failed = (intent) => postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' }, clock += 10);
const arrived = (intent) => withStripe(() => postStripeWebhook('payment_intent.succeeded', { ...intent, status: 'succeeded' }, clock += 10));

const mine = async (buyer) => (await api('/purchases/mine', buyer.session())).body;
const ownedAvatars = async (buyer) => (await api('/builders/me/avatars', buyer.session())).body.avatars.map((a) => a.templateId);
const ownedAnimations = async (buyer) => (await api('/builders/me/animations', buyer.session())).body.animations.map((a) => a.templateId);
const wear = (buyer, templateId) => api('/builders/me/avatar', buyer.session({ method: 'PUT', body: JSON.stringify({ templateId }) }));
const worn = async (buyer) => (await env.DB.prepare('SELECT equipped_avatar_template_id AS avatar, equipped_animation_template_id AS animation FROM builders WHERE builder_id = ?').bind(buyer.builderId).first());
const grants = async (paymentIntentId) => (await env.DB.prepare('SELECT template_id, kind, amount_cents, applied, ended_at FROM bank_early_grants WHERE payment_intent_id = ? ORDER BY template_id').bind(paymentIntentId).all()).results;
const orders = async (paymentIntentId) => (await env.DB.prepare('SELECT count(*) AS n FROM purchases WHERE payment_intent_id = ?').bind(paymentIntentId).first()).n;
const bankNotices = async (buyer) => (await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE 'Your bank payment%' ORDER BY created_at, notification_id").bind(buyer.builderId).all()).results.map((r) => r.message);
const sellerEarnings = async () => (await env.DB.prepare('SELECT COALESCE(SUM(total_cents), 0) AS cents FROM purchases WHERE seller_id = ?').bind(seller.sellerId).first()).cents;

describe('the words for early use (#5141)', () => {
  it('say it can be used now and what happens if the payment fails, only when something can', () => {
    expect(BANK_EARLY_USE_NOTE).toBe('You can use it now. If the payment does not go through, it leaves what you own.');
    expect(bankOnItsWayMessage(941, { usableNow: true })).toBe(`${bankOnItsWayMessage(941)} ${BANK_EARLY_USE_NOTE}`);
    expect(bankOnItsWayMessage(941)).not.toContain('use it now');
    expect(bankOnItsWayMessage(941)).toContain(BANK_PAYMENT_WAITING_NOTE);
    expect(BANK_FAILED_EARLY_USE_ENDED).toBe('What you could use while it was on its way has left what you own.');
    expect(EARLY_USE_CAP_BEFORE_FIRST_CLEARED_CENTS).toBe(2500);
    expect(EARLY_USE_CAP_CENTS).toBe(10000);
  });
});

describe('an avatar while its bank payment is on its way (#5141)', () => {
  it('is theirs to wear at once, with no order and nobody paid, and stays theirs when the payment arrives', async () => {
    const item = await product('arrives');
    const buyer = await signupBuilder('beu-buyer-arrives');
    const earnedBefore = await sellerEarnings();
    const intent = await startPayment(item, buyer, 'bank');
    expect(await ownedAvatars(buyer)).toEqual([]); // started only: no debit has been asked for
    expect(await grants(intent.id)).toEqual([]);

    await onItsWay(intent);
    expect(await ownedAvatars(buyer)).toEqual([item.templateId]);
    expect(await grants(intent.id)).toEqual([{ template_id: item.templateId, kind: 'avatar', amount_cents: 941, applied: 1, ended_at: null }]);
    expect((await wear(buyer, item.templateId)).response.status).toBe(200);
    expect((await mine(buyer)).bankPayments).toMatchObject([{ productName: item.name, usableNow: true }]);
    // Only the ownership is early.
    expect(await orders(intent.id)).toBe(0);
    expect((await mine(buyer)).purchases).toEqual([]);
    expect(await sellerEarnings()).toBe(earnedBefore);
    // The same event again, and the buyer's own finalize call, change nothing and say so.
    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' }, clock);
    expect(await grants(intent.id)).toHaveLength(1);
    await withStripe(async () => {
      const answer = await api('/purchases/finalize', { method: 'POST', body: JSON.stringify({ paymentIntentId: intent.id }) });
      expect(answer.body).toEqual({ processing: true, bankPayment: { amountCents: 941, usableNow: true } });
    }, new Map([[intent.id, { ...intent, status: 'processing' }]]));

    await arrived(intent);
    expect(await orders(intent.id)).toBe(1);
    expect(await ownedAvatars(buyer)).toEqual([item.templateId]);
    expect((await worn(buyer)).avatar).toBe(item.templateId); // it does not come off when the order takes over
    const [grant] = await grants(intent.id);
    expect(grant.ended_at).toBeTruthy();
    const backing = await env.DB.prepare('SELECT count(*) AS n FROM owned_avatar_purchases WHERE builder_id = ? AND template_id = ?').bind(buyer.builderId, item.templateId).first();
    expect(backing.n).toBe(1); // the order backs it now, like any purchase
    expect(await bankNotices(buyer)).toEqual([bankPaymentArrivedNotice(item.name)]);
    expect((await mine(buyer)).bankPayments).toEqual([]);
  });

  it('leaves what they own, and comes off, when the payment does not go through; the notice says so once', async () => {
    const item = await product('fails');
    const buyer = await signupBuilder('beu-buyer-fails');
    const intent = await startPayment(item, buyer, 'bank');
    await onItsWay(intent);
    expect((await wear(buyer, item.templateId)).response.status).toBe(200);

    await failed(intent);
    expect(await ownedAvatars(buyer)).toEqual([]);
    expect((await worn(buyer)).avatar).toBeNull();
    expect((await wear(buyer, item.templateId)).response.status).toBe(403);
    expect(await orders(intent.id)).toBe(0);
    const notice = `${bankPaymentFailedNotice(item.name, 941)} ${BANK_FAILED_EARLY_USE_ENDED}`;
    expect(await bankNotices(buyer)).toEqual([notice]);
    expect((await grants(intent.id))[0].ended_at).toBeTruthy();

    // The failure delivered again, and an "on its way" older than it delivered late, change nothing.
    await postStripeWebhook('payment_intent.payment_failed', { ...intent, status: 'requires_payment_method' }, clock);
    await postStripeWebhook('payment_intent.processing', { ...intent, status: 'processing' }, clock - 15);
    expect(await ownedAvatars(buyer)).toEqual([]);
    expect(await bankNotices(buyer)).toEqual([notice]);

    // The same payment tried again with another bank account is on its way again, but is not handed over a second time.
    await onItsWay(intent);
    expect((await mine(buyer)).bankPayments).toMatchObject([{ usableNow: false }]);
    expect(await ownedAvatars(buyer)).toEqual([]);
    // It still arrives like any payment, and then the order grants it.
    await arrived(intent);
    expect(await ownedAvatars(buyer)).toEqual([item.templateId]);
    expect(await orders(intent.id)).toBe(1);
  });

  it('an animation is handed over and taken back the same way', async () => {
    const item = await product('sway', 500, 'animation');
    const buyer = await signupBuilder('beu-buyer-sway');
    const intent = await startPayment(item, buyer, 'bank');
    await onItsWay(intent);
    expect(await ownedAnimations(buyer)).toEqual([item.templateId]);
    expect((await grants(intent.id))[0]).toMatchObject({ kind: 'animation', applied: 1 });
    expect((await api('/builders/me/animation', buyer.session({ method: 'PUT', body: JSON.stringify({ templateId: item.templateId }) }))).response.status).toBe(200);
    await failed(intent);
    expect(await ownedAnimations(buyer)).toEqual([]);
    expect((await worn(buyer)).animation).toBeNull();
    expect((await bankNotices(buyer))[0]).toContain(BANK_FAILED_EARLY_USE_ENDED);
  });

  it('nothing else is early: a product that is shipped waits for the payment, and its failure notice is as it was', async () => {
    const item = await product('chair', 1000, 'physical');
    const buyer = await signupBuilder('beu-buyer-chair');
    const intent = await startPayment(item, buyer, 'bank', { shippingAddress: TEST_SHIPPING_ADDRESS });
    await onItsWay(intent);
    expect(await grants(intent.id)).toEqual([]);
    expect((await mine(buyer)).bankPayments).toMatchObject([{ usableNow: false }]);
    await failed(intent);
    expect(await bankNotices(buyer)).toEqual([bankPaymentFailedNotice(item.name, 941)]);
  });

  it('a card payment hands nothing over early and leaves no record here', async () => {
    const item = await product('card');
    const buyer = await signupBuilder('beu-buyer-card');
    const intent = await startPayment(item, buyer, 'card');
    await arrived(intent);
    expect(await ownedAvatars(buyer)).toEqual([item.templateId]);
    expect((await env.DB.prepare('SELECT count(*) AS n FROM bank_early_grants WHERE builder_id = ?').bind(buyer.builderId).first()).n).toBe(0);
  });
});

describe('how much is handed over early (#5141)', () => {
  it('is capped at $25 of open payments until a bank payment has cleared, and $100 after; over the cap the product simply waits', async () => {
    const small = await product('cap-small'); // $9.41 by bank
    const second = await product('cap-second', 2000); // $19.12 by bank: with the first, over $25
    const third = await product('cap-third', 5000); // $48.25 by bank
    const fourth = await product('cap-fourth', 9000); // $86.09 by bank: with the third, over $100
    const buyer = await signupBuilder('beu-buyer-cap');

    const first = await startPayment(small, buyer, 'bank');
    await onItsWay(first);
    const waits = await startPayment(second, buyer, 'bank');
    await onItsWay(waits);
    expect(await ownedAvatars(buyer)).toEqual([small.templateId]);
    expect(await grants(waits.id)).toEqual([]);
    const listed = (await mine(buyer)).bankPayments;
    expect(listed.find((p) => p.productName === second.name).usableNow).toBe(false);
    expect(listed.find((p) => p.productName === small.name).usableNow).toBe(true);
    // Not theirs yet, so buying it again is refused as a payment that already exists, not as something they own.
    await withStripe(async () => {
      env.PAYMENT_CHOICE_ENABLED = 'true';
      const again = await api(`/instances/${second.instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod: 'card' }) }));
      expect(again.body.code).toBe('bank_payment_exists');
    });

    await arrived(first);
    await arrived(waits);
    expect((await ownedAvatars(buyer)).sort()).toEqual([second.templateId, small.templateId].sort());

    // A bank payment of theirs has cleared: $100 now.
    const bigger = await startPayment(third, buyer, 'bank');
    await onItsWay(bigger);
    expect(await ownedAvatars(buyer)).toContain(third.templateId);
    const over = await startPayment(fourth, buyer, 'bank');
    await onItsWay(over);
    expect(await ownedAvatars(buyer)).not.toContain(fourth.templateId);
    // When the open one ends, the room comes back for the next payment.
    await arrived(bigger);
    await arrived(over);
    const later = await product('cap-later', 9000);
    const last = await startPayment(later, buyer, 'bank');
    await onItsWay(last);
    expect(await ownedAvatars(buyer)).toContain(later.templateId);
  });

  it('is not given to an account whose last bank payment did not go through, and comes back once one has', async () => {
    const buyer = await signupBuilder('beu-buyer-afterfail');
    const lost = await startPayment(await product('afterfail-1'), buyer, 'bank');
    await onItsWay(lost);
    await failed(lost);

    const next = await product('afterfail-2');
    const waits = await startPayment(next, buyer, 'bank');
    await onItsWay(waits);
    expect(await ownedAvatars(buyer)).toEqual([]);
    expect(await grants(waits.id)).toEqual([]);
    await withStripe(async () => {
      const answer = await api('/purchases/finalize', { method: 'POST', body: JSON.stringify({ paymentIntentId: waits.id }) });
      expect(answer.body).toEqual({ processing: true, bankPayment: { amountCents: 941, usableNow: false } });
    }, new Map([[waits.id, { ...waits, status: 'processing' }]]));
    await arrived(waits);
    expect(await ownedAvatars(buyer)).toEqual([next.templateId]);

    const after = await product('afterfail-3');
    const early = await startPayment(after, buyer, 'bank');
    await onItsWay(early);
    expect(await ownedAvatars(buyer)).toContain(after.templateId);
  });

  it('someone else\'s failed payment or open grants do not count against a buyer', async () => {
    const unlucky = await signupBuilder('beu-buyer-other-1');
    const lost = await startPayment(await product('other-1'), unlucky, 'bank');
    await onItsWay(lost);
    await failed(lost);
    const buyer = await signupBuilder('beu-buyer-other-2');
    const item = await product('other-2', 2500); // $23.97 by bank: inside a first buyer's $25 alone
    const intent = await startPayment(item, buyer, 'bank');
    await onItsWay(intent);
    expect(await ownedAvatars(buyer)).toEqual([item.templateId]);
  });
});

describe('the cap under pressure (#5141)', () => {
  it('two payments recorded at the same moment cannot both pass it', async () => {
    const buyer = await signupBuilder('beu-buyer-race');
    const one = await startPayment(await product('race-1', 2000), buyer, 'bank'); // $19.12 each: either alone is inside $25
    const two = await startPayment(await product('race-2', 2000), buyer, 'bank');
    const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(buyer.builderId).first();
    const who = { userId, builderId: buyer.builderId };
    await Promise.all([grantEarlyUse(env.DB, one, who), grantEarlyUse(env.DB, two, who)]);
    expect(await ownedAvatars(buyer)).toHaveLength(1);
    const open = await env.DB.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM bank_early_grants WHERE user_id = ? AND ended_at IS NULL').bind(userId).first();
    expect(open.cents).toBe(1912);
  });

  it('a bank payment that arrived and was refunded has not cleared: the cap stays at $25', async () => {
    const buyer = await signupBuilder('beu-buyer-refunded');
    const first = await startPayment(await product('refunded-1'), buyer, 'bank');
    await onItsWay(first);
    await arrived(first);
    await env.DB.prepare("UPDATE purchases SET refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE payment_intent_id = ?").bind(first.id).run();
    const big = await product('refunded-2', 5000); // $48.25 by bank: inside $100, over $25
    const waits = await startPayment(big, buyer, 'bank');
    await onItsWay(waits);
    expect(await ownedAvatars(buyer)).not.toContain(big.templateId);
    // A small one is still early: they have not failed a payment, they have only not cleared one.
    const small = await product('refunded-3');
    const early = await startPayment(small, buyer, 'bank');
    await onItsWay(early);
    expect(await ownedAvatars(buyer)).toContain(small.templateId);
  });
});

describe('early use that outlives its payment (#5141, the sweep)', () => {
  it('closes a grant left open after the payment arrived, keeps the product, and gives the cap its room back', async () => {
    const item = await product('sweep-open');
    const buyer = await signupBuilder('beu-buyer-sweep-open');
    const intent = await startPayment(item, buyer, 'bank');
    await onItsWay(intent);
    await arrived(intent);
    await env.DB.prepare('UPDATE bank_early_grants SET ended_at = NULL WHERE payment_intent_id = ?').bind(intent.id).run(); // as if closing it had thrown
    const counts = await sweepBankPaymentLeftovers(env);
    expect(counts.grantsEnded).toBeGreaterThanOrEqual(1);
    expect((await grants(intent.id))[0].ended_at).toBeTruthy();
    expect(await ownedAvatars(buyer)).toEqual([item.templateId]); // the order backs it
  });

  it('takes back what a failed payment left behind, and leaves a payment still on its way alone however old', async () => {
    const item = await product('sweep-failed');
    const buyer = await signupBuilder('beu-buyer-sweep-failed');
    const intent = await startPayment(item, buyer, 'bank');
    await onItsWay(intent);
    await env.DB.prepare("UPDATE bank_payments SET status = 'failed' WHERE payment_intent_id = ?").bind(intent.id).run(); // ended, steps not run
    await sweepBankPaymentLeftovers(env);
    expect(await ownedAvatars(buyer)).toEqual([]);

    const kept = await product('sweep-waiting');
    const other = await signupBuilder('beu-buyer-sweep-waiting');
    const going = await startPayment(kept, other, 'bank');
    await onItsWay(going);
    await sweepBankPaymentLeftovers(env, Date.now() + 60 * 24 * 60 * 60 * 1000); // two months on
    expect(await ownedAvatars(other)).toEqual([kept.templateId]); // early use is not expired: the payment has not failed
    expect((await grants(going.id))[0].ended_at).toBeNull();
  });
});

describe('a cart paid by bank (#5141)', () => {
  it('hands over each avatar in it, all or none, and takes them back if the payment fails', async () => {
    const items = [await product('cart-a'), await product('cart-b')];
    const buyer = await signupBuilder('beu-buyer-cart');
    const intent = await startCartPayment(items, buyer);
    await onItsWay(intent);
    expect((await ownedAvatars(buyer)).sort()).toEqual(items.map((i) => i.templateId).sort());
    const rows = await grants(intent.id);
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, row) => sum + row.amount_cents, 0)).toBeLessThanOrEqual(intent.amount);
    expect((await mine(buyer)).bankPayments).toMatchObject([{ productCount: 2, usableNow: true }]);

    await failed(intent);
    expect(await ownedAvatars(buyer)).toEqual([]);
    expect((await bankNotices(buyer))[0]).toContain(BANK_FAILED_EARLY_USE_ENDED);
    // The products are back in the cart and can be bought: nothing of theirs says "already owned".
    await withStripe(async () => {
      env.PAYMENT_CHOICE_ENABLED = 'true';
      env.BASKET_CHECKOUT_ENABLED = 'true';
      const again = await api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod: 'card' }) }));
      expect(again.response.status, JSON.stringify(again.body)).toBe(200);
    });
  });

  it('keeps them when the payment arrives, each backed by its own order', async () => {
    const items = [await product('cart-c'), await product('cart-d')];
    const buyer = await signupBuilder('beu-buyer-cart-ok');
    const intent = await startCartPayment(items, buyer);
    await onItsWay(intent);
    env.BASKET_CHECKOUT_ENABLED = 'true';
    await arrived(intent);
    expect(await orders(intent.id)).toBe(2);
    expect((await ownedAvatars(buyer)).sort()).toEqual(items.map((i) => i.templateId).sort());
    expect((await grants(intent.id)).every((row) => row.ended_at)).toBe(true);
    const backing = await env.DB.prepare('SELECT count(*) AS n FROM owned_avatar_purchases WHERE builder_id = ?').bind(buyer.builderId).first();
    expect(backing.n).toBe(2);
  });

  it('a cart over the cap hands nothing over, not a part of it', async () => {
    const items = [await product('cart-e'), await product('cart-f', 2500)];
    const buyer = await signupBuilder('beu-buyer-cart-over');
    const intent = await startCartPayment(items, buyer);
    await onItsWay(intent);
    expect(await ownedAvatars(buyer)).toEqual([]);
    expect(await grants(intent.id)).toEqual([]);
  });
});

describe('the grant and its end, called directly (#5141)', () => {
  const intentFor = (id, templateId, amount = 941) => ({ id, amount, metadata: { templateId, isAvatarCategory: 'true' } });
  const person = async (tag) => {
    const buyer = await signupBuilder(`beu-direct-${tag}`);
    const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(buyer.builderId).first();
    return { buyer, who: { userId, builderId: buyer.builderId } };
  };

  it('never takes away something the buyer owned before the payment', async () => {
    const item = await product('direct-owned');
    const { buyer, who } = await person('owned');
    await env.DB.prepare('INSERT INTO owned_avatars (builder_id, template_id, purchase_id) VALUES (?, ?, NULL)').bind(buyer.builderId, item.templateId).run();
    await grantEarlyUse(env.DB, intentFor('pi_beu_direct_owned', item.templateId), who);
    expect(await grants('pi_beu_direct_owned')).toEqual([]);
    expect(await endEarlyUse(env.DB, 'pi_beu_direct_owned')).toBe(0);
    expect(await ownedAvatars(buyer)).toEqual([item.templateId]);
  });

  it('ends once: a second call takes nothing, even from someone who has it again by then', async () => {
    const item = await product('direct-once');
    const { buyer, who } = await person('once');
    await grantEarlyUse(env.DB, intentFor('pi_beu_direct_once', item.templateId), who);
    await grantEarlyUse(env.DB, intentFor('pi_beu_direct_once', item.templateId), who); // repeated: still one
    expect(await grants('pi_beu_direct_once')).toHaveLength(1);
    expect(await endEarlyUse(env.DB, 'pi_beu_direct_once')).toBe(1);
    expect(await ownedAvatars(buyer)).toEqual([]);
    await env.DB.prepare('INSERT INTO owned_avatars (builder_id, template_id, purchase_id) VALUES (?, ?, NULL)').bind(buyer.builderId, item.templateId).run();
    expect(await endEarlyUse(env.DB, 'pi_beu_direct_once')).toBe(0);
    expect(await ownedAvatars(buyer)).toEqual([item.templateId]);
  });

  it('hands nothing over for a product or a buyer that is not there, or a payment with no buyer on record', async () => {
    const item = await product('direct-missing');
    const { who } = await person('missing');
    await grantEarlyUse(env.DB, intentFor('pi_beu_direct_m1', 'beu-template-no-such-thing'), who);
    await grantEarlyUse(env.DB, intentFor('pi_beu_direct_m2', item.templateId), { userId: who.userId, builderId: 'no-such-builder' });
    await grantEarlyUse(env.DB, intentFor('pi_beu_direct_m3', item.templateId), { userId: null, builderId: null });
    for (const id of ['pi_beu_direct_m1', 'pi_beu_direct_m2', 'pi_beu_direct_m3']) expect(await grants(id)).toEqual([]);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM owned_avatars WHERE builder_id = 'no-such-builder'").first()).n).toBe(0);
  });
});

describe('a step that fails part way (#5141)', () => {
  it('still tells the buyer their payment failed and what leaves, and the next delivery finishes the job without telling them twice', async () => {
    const item = await product('halfway');
    const buyer = await signupBuilder('beu-buyer-halfway');
    const intent = await startPayment(item, buyer, 'bank');
    await onItsWay(intent);
    // The database refuses to close the grant, once.
    await env.DB.prepare("CREATE TRIGGER beu_refuse_end BEFORE UPDATE ON bank_early_grants BEGIN SELECT RAISE(ABORT, 'refused for the test'); END").run();
    const gone = { ...intent, status: 'requires_payment_method' };
    let threw = false;
    try { await recordBankPaymentStatus(env.DB, gone, 'failed', clock += 10); } catch { threw = true; } finally { await env.DB.prepare('DROP TRIGGER beu_refuse_end').run(); }
    expect(threw).toBe(true); // so the delivery fails and Stripe sends it again
    const notice = `${bankPaymentFailedNotice(item.name, 941)} ${BANK_FAILED_EARLY_USE_ENDED}`;
    expect(await bankNotices(buyer)).toEqual([notice]);
    expect(await ownedAvatars(buyer)).toEqual([item.templateId]); // not yet
    await postStripeWebhook('payment_intent.payment_failed', gone, clock);
    expect(await ownedAvatars(buyer)).toEqual([]);
    expect(await bankNotices(buyer)).toEqual([notice]);
  });
});

describe('the person\'s own data (#5141)', () => {
  it('carries what was theirs to use early, and when that ended', async () => {
    const item = await product('export');
    const buyer = await signupBuilder('beu-buyer-export');
    const intent = await startPayment(item, buyer, 'bank');
    await onItsWay(intent);
    const open = (await api('/auth/export-data', buyer.session())).body;
    expect(open.commerce.bankEarlyUse).toMatchObject([{ productName: item.name, kind: 'avatar', amountCents: 941, endedAt: null }]);
    await failed(intent);
    const closed = (await api('/auth/export-data', buyer.session())).body;
    expect(closed.commerce.bankEarlyUse[0].endedAt).toBeTruthy();
  });
});
