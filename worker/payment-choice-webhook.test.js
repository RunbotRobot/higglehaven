// #5139 (part of #5126), slice 6: a refund made in Stripe's dashboard, or a dispute, on a charge that holds more than the
// price (a card payment priced with the payment switch on carries the card companies' charge on top). Stripe reports the
// refund against the whole charge; the order's own figures are in terms of the price. A charge that holds only the price,
// which is every purchase made with the switch off, is recorded exactly as before. Own file (own D1 and worker isolate).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin } from './test-helpers.js';
import { priceTermsOfChargeRefund, chargeTermsOfPriceRefund } from './lib/stripe.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
  adminSession = (await signupAdmin('pcw-admin')).session;
});
afterAll(() => { env.STRIPE_WEBHOOK_SECRET = undefined; });

async function postStripeWebhook(eventObject) {
  const rawBody = JSON.stringify(eventObject);
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const response = await SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody,
  });
  expect(response.status).toBe(200);
}
const chargeRefunded = (paymentIntentId, charge, previous = undefined) => ({
  id: `evt_refund_${paymentIntentId}_${charge.amount_refunded}`, type: 'charge.refunded',
  data: { object: { payment_intent: paymentIntentId, ...charge }, ...(previous === undefined ? {} : { previous_attributes: { amount_refunded: previous } }) },
});

// A $10.00 order recorded for the host (who buys their own placed product by the admin no-card path), then given a payment and,
// for `cardChargeCents` above 0, the figures a card payment priced with the switch on stores: price 941, card charge 59.
async function order(tag, cardChargeCents) {
  const host = await signupAdmin(`pcw-host-${tag}`);
  const landletId = `pcw-landlet-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: tag, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const templateId = `pcw-template-${tag}`;
  expect((await api('/catalog', { method: 'POST', body: JSON.stringify({ templateId, name: `Product ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000 }) })).response.status).toBe(201);
  const instanceId = `pcw-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 0, y: 0 }) }))).response.status).toBe(201);
  const purchased = await api(`/instances/${instanceId}/purchase`, host.session({ method: 'POST' }));
  expect(purchased.response.status).toBe(201);
  const purchaseId = purchased.body.purchase.purchaseId;
  const paymentIntentId = `pi_pcw_${tag}`;
  await env.DB.prepare('UPDATE purchases SET payment_intent_id = ?, total_cents = ?, card_charge_cents = ? WHERE purchase_id = ?')
    .bind(paymentIntentId, 1000 - cardChargeCents, cardChargeCents, purchaseId).run();
  return { purchaseId, paymentIntentId, buyerBuilderId: purchased.body.purchase.buyerBuilderId };
}
const row = (purchaseId) => env.DB.prepare('SELECT total_cents, card_charge_cents, refunded_at, refunded_amount_cents FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
const refundNotices = async (builderId) => (await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%was refunded:%' ORDER BY created_at, notification_id").bind(builderId).all()).results.map((r) => r.message);

describe('converting a refund between the charge and the price (#5139)', () => {
  const plain = { total_cents: 1000, card_charge_cents: 0, tax_cents: 0 };
  const card = { total_cents: 941, card_charge_cents: 59, tax_cents: 0 };
  it('leaves an amount alone when the charge holds only the price', () => {
    for (const cents of [0, 1, 500, 999, 1000]) {
      expect(priceTermsOfChargeRefund(plain, cents)).toBe(cents);
      expect(chargeTermsOfPriceRefund(plain, cents)).toBe(cents);
    }
    expect(priceTermsOfChargeRefund({ total_cents: 1000 }, 400)).toBe(400); // an order from before the columns existed
  });
  it('scales in proportion when the charge holds a card charge, and never passes the whole', () => {
    expect(priceTermsOfChargeRefund(card, 500)).toBe(471); // half the charge is half the price, to the cent
    expect(priceTermsOfChargeRefund(card, 1000)).toBe(941);
    expect(priceTermsOfChargeRefund(card, 950)).toBe(894); // not 950, which is more than the price itself
    expect(priceTermsOfChargeRefund(card, 5000)).toBe(941);
    expect(chargeTermsOfPriceRefund(card, 941)).toBe(1000);
    expect(chargeTermsOfPriceRefund(card, 0)).toBe(0);
  });
  it('counts tax held on the charge the same way', () => {
    expect(priceTermsOfChargeRefund({ total_cents: 1000, card_charge_cents: 0, tax_cents: 100 }, 550)).toBe(500);
  });
});

describe('a refund made in Stripe\'s dashboard (#5139)', () => {
  it('on a charge that holds only the price is recorded as it always was', async () => {
    const o = await order('plain', 0);
    await postStripeWebhook(chargeRefunded(o.paymentIntentId, { refunded: false, amount_refunded: 400 }, 0));
    expect(await row(o.purchaseId)).toMatchObject({ refunded_at: null, refunded_amount_cents: 400 });
    await postStripeWebhook(chargeRefunded(o.paymentIntentId, { refunded: true, amount_refunded: 1000 }, 400));
    const after = await row(o.purchaseId);
    expect(after.refunded_at).toBeTruthy();
    expect(after.refunded_amount_cents).toBe(1000);
    const notices = await refundNotices(o.buyerBuilderId);
    expect(notices).toHaveLength(2);
    expect(notices[0]).toContain('$4.00');
    expect(notices[1]).toContain('$6.00');
  });

  it('for part of a charge that holds a card charge is recorded in terms of the price, and the buyer is told what went back', async () => {
    const o = await order('card', 59);
    await postStripeWebhook(chargeRefunded(o.paymentIntentId, { refunded: false, amount_refunded: 500 }, 0));
    expect(await row(o.purchaseId)).toMatchObject({ refunded_at: null, refunded_amount_cents: 471 });
    // A redelivery, or a refund too small to move the price figure, changes nothing.
    await postStripeWebhook(chargeRefunded(o.paymentIntentId, { refunded: false, amount_refunded: 500 }, 0));
    expect((await row(o.purchaseId)).refunded_amount_cents).toBe(471);
    // Most of the charge: more than the price in cents, but never recorded as more than the price.
    await postStripeWebhook(chargeRefunded(o.paymentIntentId, { refunded: false, amount_refunded: 950 }, 500));
    expect(await row(o.purchaseId)).toMatchObject({ refunded_at: null, refunded_amount_cents: 894 });
    // The rest: the order is fully refunded at its price, and the three notices add up to the $10.00 that was charged.
    await postStripeWebhook(chargeRefunded(o.paymentIntentId, { refunded: true, amount_refunded: 1000 }, 950));
    const after = await row(o.purchaseId);
    expect(after.refunded_at).toBeTruthy();
    expect(after.refunded_amount_cents).toBe(941);
    const notices = await refundNotices(o.buyerBuilderId);
    expect(notices).toHaveLength(3);
    expect(notices[0]).toContain('$5.00');
    expect(notices[1]).toContain('$4.50');
    expect(notices[2]).toContain('$0.50');
  });

  it('for the whole of such a charge tells the buyer the whole charge came back, not the price alone', async () => {
    const o = await order('whole', 59);
    await postStripeWebhook(chargeRefunded(o.paymentIntentId, { refunded: true, amount_refunded: 1000 }, 0));
    const after = await row(o.purchaseId);
    expect(after.refunded_at).toBeTruthy();
    expect(after.refunded_amount_cents).toBe(941);
    const notices = await refundNotices(o.buyerBuilderId);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('$10.00 is on its way back');
    expect(notices[0]).not.toContain('card companies'); // the whole charge went back, so nothing was kept
  });

  it('works the newly refunded amount out from the order when the event does not say what the charge had before', async () => {
    const o = await order('noprev', 59);
    await postStripeWebhook(chargeRefunded(o.paymentIntentId, { refunded: false, amount_refunded: 500 }));
    await postStripeWebhook(chargeRefunded(o.paymentIntentId, { refunded: true, amount_refunded: 1000 }));
    const notices = await refundNotices(o.buyerBuilderId);
    expect(notices[0]).toContain('$5.00');
    expect(notices[1]).toMatch(/\$(4\.99|5\.00|5\.01)/); // within a cent of the $5.00 that followed
  });
});
