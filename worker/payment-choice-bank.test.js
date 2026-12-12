// #5140 (part of #5126), slice 1: paying by bank for one product, server side. The way of paying is chosen before the payment
// exists: `POST /instances/:id/pay-ways` prices the order both ways, and `paymentMethod: 'bank'` on the purchase creates an ACH
// payment for the bank total. With PAYMENT_CHOICE_ENABLED off there is no choice and a bank payment is refused; with it on, a
// bank payment is offered only when the seller's account can take one and the total reaches a bank payment's minimum.
// Stripe is faked at the fetch boundary. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';
import { finalizeSucceededPaymentIntent, requestedPaymentMethod, sellerTakesBankPayments } from './lib/purchase-creation.js';
import { PLAYER_ERROR_COPY } from '../src/errorCopy.js';

let seller;
let host;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const adminSession = (await signupAdmin('pcb-admin')).session;
  seller = await signupSeller('pcb-seller');
  host = await signupAdmin('pcb-host');
  landletId = 'pcb-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_pcb', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});
afterEach(async () => {
  delete env.PAYMENT_CHOICE_ENABLED;
  await env.DB.prepare('UPDATE sellers SET bank_payments_status = NULL WHERE seller_id = ?').bind(seller.sellerId).run();
});
const sellerCanTakeBank = () => env.DB.prepare("UPDATE sellers SET bank_payments_status = 'active' WHERE seller_id = ?").bind(seller.sellerId).run();

async function product(tag, priceCents) {
  const templateId = `pcb-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `pcb-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return instanceId;
}

// Runs `fn` with Stripe faked; `calls` holds every request made to it (path, form fields, idempotency key).
async function withStripe(fn) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    calls.push({ path: url.split('/v1/')[1], body: new URLSearchParams(String(init?.body || '')), key: new Headers(init?.headers || {}).get('idempotency-key') });
    return new Response(JSON.stringify({ id: `pi_pcb_${calls.length}_${crypto.randomUUID().slice(0, 8)}`, client_secret: 'cs_pcb' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await fn(calls); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}
const buy = (instanceId, buyer, body = {}) => api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify(body) }));
const payWays = (instanceId, buyer, body = {}) => api(`/instances/${instanceId}/pay-ways`, buyer.session({ method: 'POST', body: JSON.stringify(body) }));
const intents = (calls) => calls.filter((c) => c.path === 'payment_intents');
const metadataOf = (sent) => Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));

describe('the way of paying a request asks for (#5140)', () => {
  it('is a card unless it says bank, and bank only while the payment switch is on', () => {
    const on = { PAYMENT_CHOICE_ENABLED: 'true' };
    expect(requestedPaymentMethod({}, {})).toBe('card');
    expect(requestedPaymentMethod({}, { paymentMethod: 'card' })).toBe('card');
    expect(requestedPaymentMethod(on, undefined)).toBe('card');
    expect(requestedPaymentMethod(on, { paymentMethod: 'bank' })).toBe('bank');
    let off;
    try { requestedPaymentMethod({}, { paymentMethod: 'bank' }); } catch (e) { off = e; }
    expect(off?.status).toBe(400);
    expect(off.code).toBe('bank_not_offered');
    expect(() => requestedPaymentMethod(on, { paymentMethod: 'cash' })).toThrow(/card or bank/);
  });
  it('a seller takes bank payments only when Stripe has said their account can', () => {
    expect(sellerTakesBankPayments({ bank_payments_status: 'active' })).toBe(true);
    for (const seller of [null, undefined, {}, { bank_payments_status: null }, { bank_payments_status: 'pending' }, { bank_payments_status: 'inactive' }]) {
      expect(sellerTakesBankPayments(seller)).toBe(false);
    }
  });
  it('has player copy that says nothing was charged and names the way that works', () => {
    expect(PLAYER_ERROR_COPY.bank_not_offered).toContain('You were not charged');
    expect(PLAYER_ERROR_COPY.bank_not_offered).toContain('pay by card');
  });
});

describe('with the payment switch off (what is live)', () => {
  it('offers no choice, refuses a bank payment before anything is sent, and charges a card as it always did', async () => {
    const instanceId = await product('off', 1000);
    const buyer = await signupBuilder('pcb-buyer-off');
    await sellerCanTakeBank(); // even a seller who could take one
    await withStripe(async (calls) => {
      expect((await payWays(instanceId, buyer)).response.status).toBe(404);
      const refused = await buy(instanceId, buyer, { paymentMethod: 'bank' });
      expect(refused.response.status).toBe(400);
      expect(refused.body.code).toBe('bank_not_offered');
      expect(intents(calls)).toHaveLength(0);
      const card = await buy(instanceId, buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect('paymentMethod' in card.body).toBe(false);
      const sent = intents(calls)[0].body;
      expect(sent.get('amount')).toBe('1000');
      expect(sent.get('application_fee_amount')).toBe('20');
      expect(sent.get('payment_method_types[0]')).toBeNull();
      expect(sent.get('payment_method_options[us_bank_account][verification_method]')).toBeNull();
    });
  });
});

describe('with the payment switch on (#5140)', () => {
  it('prices the order both ways before any payment exists', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const instanceId = await product('ways', 1000);
    const buyer = await signupBuilder('pcb-buyer-ways');
    await withStripe(async (calls) => {
      // The seller's account cannot take a bank payment yet: the bank figures are there, but it is not offered.
      const before = await payWays(instanceId, buyer);
      expect(before.response.status, JSON.stringify(before.body)).toBe(200);
      expect(before.body).toEqual({ card: { totalCents: 1000, taxCents: 0 }, bank: { offered: false, totalCents: 941, savingCents: 59, taxCents: 0 }, shippingCents: 0 });
      await sellerCanTakeBank();
      const after = await payWays(instanceId, buyer, { quantity: 2 });
      expect(after.body.card.totalCents).toBe(2000);
      expect(after.body.bank).toEqual({ offered: true, totalCents: 1912, savingCents: 88, taxCents: 0 }); // one payment: 58 + 30, not 2 x 59
      expect(intents(calls)).toHaveLength(0); // asking creates nothing
    });
  });

  it('does not offer a bank payment under a bank payment\'s minimum', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    await sellerCanTakeBank();
    const instanceId = await product('small', 50); // 50 cents by card; 19 cents by bank, under the 50-cent minimum
    const buyer = await signupBuilder('pcb-buyer-small');
    await withStripe(async (calls) => {
      const ways = await payWays(instanceId, buyer);
      expect(ways.body.bank).toMatchObject({ offered: false, totalCents: 19, savingCents: 31 });
      const refused = await buy(instanceId, buyer, { paymentMethod: 'bank' });
      expect(refused.response.status).toBe(400);
      expect(refused.body.code).toBe('bank_not_offered');
      expect(intents(calls)).toHaveLength(0);
    });
  });

  it('refuses a bank payment for a seller whose account cannot take one, and a way of paying it does not know', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const instanceId = await product('nocap', 1000);
    const buyer = await signupBuilder('pcb-buyer-nocap');
    await withStripe(async (calls) => {
      const refused = await buy(instanceId, buyer, { paymentMethod: 'bank' });
      expect(refused.response.status).toBe(400);
      expect(refused.body.code).toBe('bank_not_offered');
      expect((await buy(instanceId, buyer, { paymentMethod: 'cash' })).response.status).toBe(400);
      expect(intents(calls)).toHaveLength(0);
    });
  });

  it('starts an ACH payment for the bank total, and the seller is sent what a card sale sends them', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    await sellerCanTakeBank();
    const instanceId = await product('bank', 1000);
    const buyer = await signupBuilder('pcb-buyer-bank');
    let metadata;
    let paymentIntentId;
    await withStripe(async (calls) => {
      const started = await buy(instanceId, buyer, { paymentMethod: 'bank', idempotencyKey: 'attempt-1' });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body).toMatchObject({ requiresPayment: true, chargeCents: 941, paymentMethod: 'bank', bankDiscountCents: 59 });
      paymentIntentId = started.body.paymentIntentId;
      const sent = intents(calls)[0];
      // $10.00 in the world: by bank the shopper pays $9.41; the commission is 28 and the seller's transfer $9.13, as by card.
      expect(sent.body.get('amount')).toBe('941');
      expect(sent.body.get('application_fee_amount')).toBe('28');
      expect(Number(sent.body.get('amount')) - Number(sent.body.get('application_fee_amount'))).toBe(913);
      expect(sent.body.get('payment_method_types[0]')).toBe('us_bank_account');
      expect(sent.body.get('payment_method_options[us_bank_account][verification_method]')).toBe('automatic');
      expect(sent.body.get('transfer_data[destination]')).toBe('acct_pcb');
      metadata = metadataOf(sent.body);
      expect(metadata).toMatchObject({ totalCents: '941', commissionCents: '28', paymentMethod: 'bank', cardChargeCents: '0', bankDiscountCents: '59', unitPriceCents: '1000' });
      // A card payment for the same product and the same attempt is a different payment, with a different key.
      const card = await buy(instanceId, buyer, { paymentMethod: 'card', idempotencyKey: 'attempt-1' });
      expect(card.response.status).toBe(200);
      expect(card.body).toMatchObject({ chargeCents: 1000, paymentMethod: 'card' });
      const [bankCall, cardCall] = intents(calls);
      expect(bankCall.key).toBe(`${cardCall.key}:bank`);
      expect(cardCall.body.get('payment_method_types[0]')).toBeNull();
    });
    // When the payment succeeds, the order records that it was paid by bank and what that took off.
    await finalizeSucceededPaymentIntent(env, { id: paymentIntentId, status: 'succeeded', amount: 941, metadata });
    const row = await env.DB.prepare('SELECT total_cents, commission_cents, payment_method, card_charge_cents, bank_discount_cents FROM purchases WHERE payment_intent_id = ?').bind(paymentIntentId).first();
    expect(row).toEqual({ total_cents: 941, commission_cents: 28, payment_method: 'bank', card_charge_cents: 0, bank_discount_cents: 59 });
    const mine = await api('/purchases/mine', buyer.session());
    expect(mine.body.purchases[0]).toMatchObject({ totalCents: 941, chargedCents: 941, paymentMethod: 'bank', bankDiscountCents: 59 });
  });
});
