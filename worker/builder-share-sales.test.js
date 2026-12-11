// #5248 (leaf 2): a sale credits the builder's exact share (whole cents through the cents paths, the part under a cent to the
// builder's carry), and every way a sale is reversed takes exactly that back. Own file (own D1 and worker isolate).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin } from './test-helpers.js';
import { finalizeSucceededPaymentIntent, computePurchaseAmounts, LIVE_COMMISSION, THREE_SHARE_COMMISSION } from './lib/purchase-creation.js';
import { saleShareParts } from './lib/builder-share.js';
import { createBasketOrder } from './lib/basket-orders.js';

const U = 1_000_000;
let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
  adminSession = (await signupAdmin('share-sales-admin')).session;
});
afterAll(() => { env.STRIPE_WEBHOOK_SECRET = undefined; });

async function postStripeWebhook(eventObject) {
  const rawBody = JSON.stringify(eventObject);
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const response = await SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody,
  });
  expect(response.status).toBe(200);
}
const chargeRefunded = (paymentIntentId, charge) => ({
  id: `evt_refund_${paymentIntentId}_${charge.amount_refunded}`, type: 'charge.refunded', data: { object: { payment_intent: paymentIntentId, ...charge } },
});
const dispute = (type, paymentIntentId, created) => ({
  id: `evt_${type}_${paymentIntentId}_${created}`, type, created, data: { object: { id: `dp_${paymentIntentId}`, payment_intent: paymentIntentId } },
});

// A host builder with a lándlet and one placed product at `priceCents`. The host buys its own placed product (the admin
// no-card path), so the host is the builder who earns the share.
async function hostWithProduct(label, priceCents) {
  const host = await signupAdmin(`${label}-host`);
  const landletId = `${label}-landlet`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: label, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const created = await api('/catalog', {
    method: 'POST',
    body: JSON.stringify({ templateId: `${label}-template`, name: `Product ${label}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents }),
  });
  expect(created.response.status).toBe(201);
  const placed = await api('/instances', host.session({
    method: 'POST', body: JSON.stringify({ instanceId: `${label}-instance`, landletId, templateId: `${label}-template`, x: 0, y: 0 }),
  }));
  expect(placed.response.status).toBe(201);
  return { host, instanceId: `${label}-instance`, templateId: `${label}-template` };
}
async function buy(ctx, paymentIntentId = null) {
  const purchased = await api(`/instances/${ctx.instanceId}/purchase`, ctx.host.session({ method: 'POST' }));
  expect(purchased.response.status).toBe(201);
  const { purchase } = purchased.body;
  if (paymentIntentId) {
    await env.DB.prepare('UPDATE purchases SET payment_intent_id = ? WHERE purchase_id = ?').bind(paymentIntentId, purchase.purchaseId).run();
  }
  return purchase;
}
async function balance(builderId) {
  const row = await env.DB.prepare('SELECT higgles_balance_cents AS cents, higgles_fraction_units AS units FROM builders WHERE builder_id = ?').bind(builderId).first();
  return { cents: row.cents, units: row.units };
}
async function ledger(purchaseId) {
  const { results } = await env.DB.prepare('SELECT amount_cents AS cents, amount_units AS units FROM higgles_earnings_events WHERE purchase_id = ? ORDER BY created_at').bind(purchaseId).all();
  return results;
}
async function notices(builderId, like) {
  const { results } = await env.DB.prepare('SELECT message FROM notifications WHERE builder_id = ? AND message LIKE ? ORDER BY created_at, notification_id').bind(builderId, like).all();
  return results.map((row) => row.message);
}
const taken = async (purchaseId) => (await env.DB.prepare('SELECT builder_fraction_taken_units AS t FROM purchases WHERE purchase_id = ?').bind(purchaseId).first()).t;

describe('computePurchaseAmounts', () => {
  it("splits the owner's 50 cent sale half a cent each, and a third each way under the three shares", () => {
    const template = { price_cents: 50 };
    const live = computePurchaseAmounts(template, {}, null, null, LIVE_COMMISSION);
    expect(live).toMatchObject({ commissionCents: 1, builderShareCents: 0, builderShareUnits: U / 2, platformShareCents: 1 });
    const three = computePurchaseAmounts({ price_cents: 100 }, {}, null, null, THREE_SHARE_COMMISSION);
    expect(three).toMatchObject({ commissionCents: 3, builderShareCents: 1, builderShareUnits: U, platformShareCents: 2 });
    const third = computePurchaseAmounts({ price_cents: 50 }, {}, null, null, THREE_SHARE_COMMISSION);
    expect(third).toMatchObject({ commissionCents: 2, builderShareCents: 0, builderShareUnits: 666666, platformShareCents: 2 });
  });

  it('charges exactly what it charged before (the total and the commission do not move)', () => {
    for (const priceCents of [1, 24, 25, 50, 75, 99, 150, 750, 2400, 123457]) {
      const amounts = computePurchaseAmounts({ price_cents: priceCents }, { quantity: 3 }, null, null, LIVE_COMMISSION);
      expect(amounts.totalCents, `${priceCents}`).toBe(priceCents * 3);
      expect(amounts.chargeCents, `${priceCents}`).toBe(priceCents * 3);
      expect(amounts.commissionCents, `${priceCents}`).toBe(Math.round(priceCents * 3 * 0.02));
    }
  });
});

describe('a sale credits the exact share', () => {
  it('a 50 cent sale gives half a cent, says so, and two of them make one cent', async () => {
    const ctx = await hostWithProduct('half', 50);
    const first = await buy(ctx);
    expect(first).toMatchObject({ commissionCents: 1, builderShareCents: 0, builderShareUnits: U / 2, platformShareCents: 1 });
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 0, units: U / 2 });
    expect(await ledger(first.purchaseId)).toEqual([{ cents: 0, units: U / 2 }]);
    expect(await notices(ctx.host.builderId, '%sold%')).toEqual([
      '"Product half" sold (1x, $0.50 total) — you earned $0.005 in higgles.',
    ]);

    const second = await buy(ctx);
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 1, units: 0 });
    expect(await ledger(second.purchaseId)).toEqual([{ cents: 0, units: U / 2 }]);
  });

  it('a sale with whole cents and a fraction carries both on one ledger row', async () => {
    const ctx = await hostWithProduct('mixed', 750);
    const purchase = await buy(ctx);
    expect(purchase).toMatchObject({ commissionCents: 15, builderShareCents: 7, builderShareUnits: 7 * U + U / 2, platformShareCents: 8 });
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 7, units: U / 2 });
    expect(await ledger(purchase.purchaseId)).toEqual([{ cents: 7, units: U / 2 }]);
    expect(await notices(ctx.host.builderId, '%sold%')).toEqual(['"Product mixed" sold (1x, $7.50 total) — you earned $0.075 in higgles.']);
  });

  it('a sale whose commission splits evenly reads and credits exactly as it always did', async () => {
    const ctx = await hostWithProduct('even', 2400);
    const purchase = await buy(ctx);
    expect(purchase).toMatchObject({ commissionCents: 48, builderShareCents: 24, builderShareUnits: 24 * U, platformShareCents: 24 });
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 24, units: 0 });
    expect(await ledger(purchase.purchaseId)).toEqual([{ cents: 24, units: 0 }]);
    expect(await notices(ctx.host.builderId, '%sold%')).toEqual(['"Product even" sold (1x, $24.00 total) — you earned $0.24 in higgles.']);
  });
});

describe('a reversal takes back exactly what the sale gave', () => {
  it('a full refund returns the balance to where it was, once, and says the exact amount', async () => {
    const ctx = await hostWithProduct('refund', 50);
    await buy(ctx);
    const before = await balance(ctx.host.builderId);
    const refunded = await buy(ctx, 'pi_share_refund');
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 1, units: 0 });

    const event = chargeRefunded('pi_share_refund', { refunded: true, amount_refunded: 50 });
    await postStripeWebhook(event);
    expect(await balance(ctx.host.builderId)).toEqual(before);
    expect(await taken(refunded.purchaseId)).toBe(U / 2);
    expect(await ledger(refunded.purchaseId)).toEqual([]);
    await postStripeWebhook(event);
    expect(await balance(ctx.host.builderId)).toEqual(before);
    expect(await notices(ctx.host.builderId, '%comes off your higgles%')).toEqual([
      'A sale of "Product refund" was refunded, so $0.005 comes off your higgles.',
    ]);
  });

  it('a partial refund takes its proportion of the fraction, cumulatively, and a full refund then takes the rest', async () => {
    const ctx = await hostWithProduct('partial', 150);
    const purchase = await buy(ctx, 'pi_share_partial');
    expect(purchase).toMatchObject({ commissionCents: 3, builderShareCents: 1, builderShareUnits: U + U / 2 });
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 1, units: U / 2 });

    // A third refunded: a third of the half cent, rounded down, and the cents part by its own long-standing rule (round(1/3) = 0).
    const third = chargeRefunded('pi_share_partial', { refunded: false, amount_refunded: 50 });
    await postStripeWebhook(third);
    await postStripeWebhook(third);
    expect(await taken(purchase.purchaseId)).toBe(166666);
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 1, units: U / 2 - 166666 });

    // Two thirds refunded in all: the figure moves to the cumulative proportion, not by a second independently rounded step.
    await postStripeWebhook(chargeRefunded('pi_share_partial', { refunded: false, amount_refunded: 100 }));
    expect(await taken(purchase.purchaseId)).toBe(333333);

    await postStripeWebhook(chargeRefunded('pi_share_partial', { refunded: true, amount_refunded: 150 }));
    expect(await taken(purchase.purchaseId)).toBe(U / 2);
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 0, units: 0 });
  });

  it('a dispute takes the whole share and a dispute won gives it all back, fraction included', async () => {
    const ctx = await hostWithProduct('dispute', 50);
    const purchase = await buy(ctx, 'pi_share_dispute');
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 0, units: U / 2 });

    await postStripeWebhook(dispute('charge.dispute.funds_withdrawn', 'pi_share_dispute', 1000));
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 0, units: 0 });
    expect(await taken(purchase.purchaseId)).toBe(U / 2);

    const won = dispute('charge.dispute.funds_reinstated', 'pi_share_dispute', 2000);
    await postStripeWebhook(won);
    await postStripeWebhook(won);
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 0, units: U / 2 });
    expect(await taken(purchase.purchaseId)).toBe(0);
    expect(await ledger(purchase.purchaseId)).toEqual([{ cents: 0, units: U / 2 }]);
    expect(await notices(ctx.host.builderId, '%went your way%')).toEqual([
      'The dispute on "Product dispute" went your way, so $0.005 is back in your higgles.',
    ]);
  });

  it('a refund after the carried cent was spent borrows it back (the balance goes negative, as a cents clawback may)', async () => {
    const ctx = await hostWithProduct('borrow', 50);
    await buy(ctx);
    const refunded = await buy(ctx, 'pi_share_borrow');
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 1, units: 0 });
    await env.DB.prepare('UPDATE builders SET higgles_balance_cents = 0 WHERE builder_id = ?').bind(ctx.host.builderId).run(); // redeemed
    await postStripeWebhook(chargeRefunded('pi_share_borrow', { refunded: true, amount_refunded: 50 }));
    expect(await balance(ctx.host.builderId)).toEqual({ cents: -1, units: U / 2 });
    expect(await taken(refunded.purchaseId)).toBe(U / 2);
  });
});

describe('amounts locked in before the exact share existed', () => {
  it('a payment whose metadata has no exact share is finalized with the whole-cent share it was quoted', async () => {
    const ctx = await hostWithProduct('inflight', 50);
    const metadata = {
      instanceId: ctx.instanceId, templateId: ctx.templateId, builderId: ctx.host.builderId, sellerId: '', quantity: '1', buyerLabel: 'someone',
      unitPriceCents: '50', totalCents: '50', shippingCents: '0', commissionCents: '1', builderShareCents: '1', platformShareCents: '0',
      isDigitalGood: 'false', buyerBuilderId: '', isAvatarCategory: 'false', isAnimationCategory: 'false', shippingAddress: '',
    };
    const response = await finalizeSucceededPaymentIntent(env, { id: 'pi_share_inflight_old', metadata });
    const { purchase } = await response.json();
    expect(purchase).toMatchObject({ builderShareCents: 1, builderShareUnits: U });
    const stored = await env.DB.prepare('SELECT builder_share_units AS u FROM purchases WHERE purchase_id = ?').bind(purchase.purchaseId).first();
    expect(stored.u).toBeNull();
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 1, units: 0 });

    // The same sale quoted after: the exact share travels in the metadata and is what is credited.
    const after = await finalizeSucceededPaymentIntent(env, { id: 'pi_share_inflight_new', metadata: { ...metadata, builderShareCents: '0', builderShareUnits: '500000', platformShareCents: '1' } });
    expect((await after.json()).purchase).toMatchObject({ builderShareCents: 0, builderShareUnits: U / 2 });
    expect(await balance(ctx.host.builderId)).toEqual({ cents: 1, units: U / 2 });
  });

  it('saleShareParts reads a missing or malformed exact share as whole cents', () => {
    expect(saleShareParts({ builderShareCents: 3 })).toEqual({ shareUnits: null, fractionUnits: 0, exactUnits: 3 * U });
    expect(saleShareParts({ builderShareCents: 3, builderShareUnits: null })).toEqual({ shareUnits: null, fractionUnits: 0, exactUnits: 3 * U });
    expect(saleShareParts({ builderShareCents: 3, builderShareUnits: 3.5 })).toEqual({ shareUnits: null, fractionUnits: 0, exactUnits: 3 * U });
    expect(saleShareParts({ builderShareCents: 0, builderShareUnits: U / 2 })).toEqual({ shareUnits: U / 2, fractionUnits: U / 2, exactUnits: U / 2 });
  });

  it("a cart's line keeps the exact share it was quoted", async () => {
    const line = {
      instanceId: 'i', templateId: 't', quantity: 1, unitPriceCents: 50, totalCents: 50, commissionCents: 1, builderShareCents: 0,
      builderShareUnits: U / 2, platformShareCents: 1,
    };
    const { basketOrderId } = await createBasketOrder(env, { userId: 'user-share-cart', lines: [line, { ...line, builderShareUnits: undefined }] });
    const { results } = await env.DB.prepare('SELECT builder_share_units AS u FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no').bind(basketOrderId).all();
    expect(results.map((row) => row.u)).toEqual([U / 2, null]);
  });
});
