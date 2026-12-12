// #5112 (Washington sales tax 4/9, part of #1402): the amount of tax a sale carries and where it is kept. Nothing charges tax yet
// (SALES_TAX_ENABLED stays off; #5113 and #5114 pass the rate), so with no rate every figure is exactly what it was. Own file
// (own D1 and worker isolate).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin } from './test-helpers.js';
import { finalizeSucceededPaymentIntent, computePurchaseAmounts, LIVE_COMMISSION } from './lib/purchase-creation.js';
import { salesTaxCents } from './lib/sales-tax-amount.js';
import { createBasketOrder } from './lib/basket-orders.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('sales-tax-admin')).session;
});

describe('salesTaxCents', () => {
  it.each([
    // [base cents, rate bps, tax cents, why]
    [2000, 890, 178, 'a $20 product at 8.9% is $1.78'],
    [500, 1055, 53, '52.75 rounds up'],
    [1001, 1055, 106, '105.6 rounds up'],
    [10, 1000, 1, 'exactly one cent'],
    [5, 1000, 1, 'a half cent rounds up'],
    [4, 1000, 0, 'under a half cent is nothing'],
    [0, 1055, 0, 'nothing to tax'],
  ])('%i cents at %i bps is %i cents (%s)', (base, rate, tax) => {
    expect(salesTaxCents(base, rate)).toBe(tax);
  });

  it('no rate is no tax, and a bad figure fails loudly instead of charging a wrong tax', () => {
    expect(salesTaxCents(2000, null)).toBe(0);
    expect(salesTaxCents(2000, undefined)).toBe(0);
    expect(() => salesTaxCents(-1, 890)).toThrow(TypeError);
    expect(() => salesTaxCents(20.5, 890)).toThrow(TypeError);
    expect(() => salesTaxCents(2000, 8.9)).toThrow(TypeError);
    expect(() => salesTaxCents(2000, 10_000)).toThrow(TypeError);
  });
});

describe('computePurchaseAmounts with a tax', () => {
  const template = { template_id: 't', seller_id: null, price_cents: 2000, category: 'furniture' };
  const withoutTax = () => computePurchaseAmounts(template, {}, 'someone', null, LIVE_COMMISSION);

  it('with no tax every figure is what it was, and the charge is the price', () => {
    const a = withoutTax();
    expect(a).toMatchObject({ totalCents: 2000, commissionCents: 40, builderShareCents: 20, platformShareCents: 20, chargeCents: 2000, taxCents: 0, taxRateBps: null, taxLocationCode: null });
    expect(computePurchaseAmounts(template, {}, 'someone', null, LIVE_COMMISSION, null, null)).toEqual(a);
  });

  it('a $20 product at 8.9%: the charge is $21.78 and the commission and shares stay on the $20', () => {
    const plain = withoutTax();
    const taxed = computePurchaseAmounts(template, {}, 'someone', null, LIVE_COMMISSION, null, { rateBps: 890, locationCode: 1726 });
    expect(taxed).toMatchObject({ totalCents: 2000, taxCents: 178, taxRateBps: 890, taxLocationCode: 1726, chargeCents: 2178 });
    for (const key of ['totalCents', 'commissionCents', 'builderShareCents', 'builderShareUnits', 'platformShareCents', 'shippingCents']) {
      expect(taxed[key]).toBe(plain[key]);
    }
  });

  it('shipping is inside the price, so it is taxed with the goods', () => {
    const taxed = computePurchaseAmounts(template, {}, 'someone', { enabled: true, fixedCents: 500 }, LIVE_COMMISSION, null, { rateBps: 890, locationCode: 1726 });
    expect(taxed).toMatchObject({ totalCents: 2500, shippingCents: 500, taxCents: 223, chargeCents: 2723, commissionCents: 50 });
  });

  it('a quantity of three is taxed once on the whole, not per unit', () => {
    const three = computePurchaseAmounts({ ...template, price_cents: 333 }, { quantity: 3 }, 'someone', null, LIVE_COMMISSION, null, { rateBps: 1000, locationCode: 1 });
    expect(three).toMatchObject({ totalCents: 999, taxCents: 100, chargeCents: 1099 }); // 99.9 -> 100; per unit it would be 33 x 3 = 99
  });

  it.each(['card', 'bank'])('with a way of paying (%s) the tax is on what the buyer pays before tax, and the shares are still on the price net of the card charge', (method) => {
    const plain = computePurchaseAmounts(template, {}, 'someone', null, LIVE_COMMISSION, { method });
    const taxed = computePurchaseAmounts(template, {}, 'someone', null, LIVE_COMMISSION, { method }, { rateBps: 890, locationCode: 1726 });
    expect(taxed.taxCents).toBe(salesTaxCents(plain.chargeCents, 890));
    expect(taxed.chargeCents).toBe(plain.chargeCents + taxed.taxCents);
    for (const key of ['totalCents', 'commissionCents', 'builderShareCents', 'builderShareUnits', 'platformShareCents', 'cardChargeCents', 'bankDiscountCents', 'applicationFeeCents', 'sellerReceivesCents']) {
      expect(taxed[key]).toBe(plain[key]);
    }
  });

  it('a rate of zero is a tax of zero with the rate and location still recorded', () => {
    expect(computePurchaseAmounts(template, {}, 'someone', null, LIVE_COMMISSION, null, { rateBps: 0, locationCode: 2 })).toMatchObject({ taxCents: 0, taxRateBps: 0, taxLocationCode: 2, chargeCents: 2000 });
  });
});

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
const metadataFor = (ctx, extra = {}) => ({
  instanceId: ctx.instanceId, templateId: ctx.templateId, builderId: ctx.host.builderId, sellerId: '', quantity: '1', buyerLabel: 'someone',
  unitPriceCents: '2000', totalCents: '2000', shippingCents: '0', commissionCents: '40', builderShareCents: '20', builderShareUnits: '20000000', platformShareCents: '20',
  isDigitalGood: 'false', buyerBuilderId: '', isAvatarCategory: 'false', isAnimationCategory: 'false', shippingAddress: '', ...extra,
});
const stored = (purchaseId) => env.DB.prepare(
  'SELECT total_cents, commission_cents, builder_share_cents, platform_share_cents, tax_cents, tax_rate_bps, tax_location_code FROM purchases WHERE purchase_id = ?',
).bind(purchaseId).first();

describe('the order keeps its tax', () => {
  it('a payment whose metadata carries a tax is recorded with it, and the price figures are unchanged', async () => {
    const ctx = await hostWithProduct('taxed', 2000);
    const response = await finalizeSucceededPaymentIntent(env, { id: 'pi_tax_1', metadata: metadataFor(ctx, { taxCents: '178', taxRateBps: '890', taxLocationCode: '1726' }) });
    const { purchase } = await response.json();
    expect(purchase).toMatchObject({ totalCents: 2000, taxCents: 178, taxRateBps: 890, taxLocationCode: 1726, commissionCents: 40, builderShareCents: 20 });
    expect(await stored(purchase.purchaseId)).toEqual({
      total_cents: 2000, commission_cents: 40, builder_share_cents: 20, platform_share_cents: 20, tax_cents: 178, tax_rate_bps: 890, tax_location_code: 1726,
    });
    const balance = await env.DB.prepare('SELECT higgles_balance_cents AS cents FROM builders WHERE builder_id = ?').bind(ctx.host.builderId).first();
    expect(balance.cents).toBe(20); // the builder's share is on the price, not the tax
  });

  it('a payment from before sales tax (no tax in its metadata) is recorded with no tax', async () => {
    const ctx = await hostWithProduct('untaxed', 2000);
    const { purchase } = await (await finalizeSucceededPaymentIntent(env, { id: 'pi_tax_none', metadata: metadataFor(ctx) })).json();
    expect(purchase).toMatchObject({ taxCents: 0, taxRateBps: null, taxLocationCode: null });
    expect(await stored(purchase.purchaseId)).toMatchObject({ tax_cents: 0, tax_rate_bps: null, tax_location_code: null });
  });

  it('a malformed tax in the metadata is read as no tax, never a guess', async () => {
    const ctx = await hostWithProduct('badtax', 2000);
    const { purchase } = await (await finalizeSucceededPaymentIntent(env, { id: 'pi_tax_bad', metadata: metadataFor(ctx, { taxCents: '-5', taxRateBps: 'abc', taxLocationCode: '1.5' }) })).json();
    expect(purchase).toMatchObject({ taxCents: 0, taxRateBps: null, taxLocationCode: null });
  });

  it('the tax on an order cannot be changed afterwards, but the rest of the order still can', async () => {
    const ctx = await hostWithProduct('fixed', 2000);
    const { purchase } = await (await finalizeSucceededPaymentIntent(env, { id: 'pi_tax_fixed', metadata: metadataFor(ctx, { taxCents: '178', taxRateBps: '890', taxLocationCode: '1726' }) })).json();
    for (const sql of ['tax_cents = 0', 'tax_cents = 179', 'tax_rate_bps = 1000', 'tax_rate_bps = NULL', 'tax_location_code = 1']) {
      await expect(env.DB.prepare(`UPDATE purchases SET ${sql} WHERE purchase_id = ?`).bind(purchase.purchaseId).run()).rejects.toThrow(/sales tax is fixed/);
    }
    await env.DB.prepare('UPDATE purchases SET refunded_amount_cents = 100, tax_cents = 178 WHERE purchase_id = ?').bind(purchase.purchaseId).run(); // the same value is no change
    expect(await stored(purchase.purchaseId)).toMatchObject({ tax_cents: 178, tax_rate_bps: 890, tax_location_code: 1726 });
  });

  it("a cart's line keeps the tax it was quoted, and cannot be changed afterwards", async () => {
    const line = {
      instanceId: 'i', templateId: 't', quantity: 1, unitPriceCents: 2000, totalCents: 2000, commissionCents: 40, builderShareCents: 20,
      platformShareCents: 20, taxCents: 178, taxRateBps: 890, taxLocationCode: 1726,
    };
    const { basketOrderId } = await createBasketOrder(env, { userId: 'user-tax-cart', lines: [line, { ...line, taxCents: undefined, taxRateBps: undefined, taxLocationCode: undefined }] });
    const { results } = await env.DB.prepare('SELECT tax_cents, tax_rate_bps, tax_location_code FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no').bind(basketOrderId).all();
    expect(results).toEqual([{ tax_cents: 178, tax_rate_bps: 890, tax_location_code: 1726 }, { tax_cents: 0, tax_rate_bps: null, tax_location_code: null }]);
    await expect(env.DB.prepare('UPDATE basket_order_lines SET tax_cents = 0 WHERE basket_order_id = ? AND line_no = 1').bind(basketOrderId).run()).rejects.toThrow(/sales tax is fixed/);
  });
});

// #5115: a refund returns all of the tax, on top of the 99% of the price (#651). Stripe is mocked and the calls it received are read back.
function mockStripeForRefund() {
  const calls = [];
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const body = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, method: init?.method, body });
    let out = { id: `re_${calls.length}` };
    if (init?.method === 'GET' && path.startsWith('payment_intents/')) out = { id: 'pi', latest_charge: { id: 'ch_x', transfer: 'tr_x', application_fee: 'fee_x' } };
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; } };
}

describe('a refund returns all of the tax (#5115)', () => {
  it('a taxed one-product purchase: the buyer gets 99% of the price plus all the tax, the Transfer is reversed by the price part and the fee refunded by its commission share only, so the seller is down exactly what an untaxed refund takes and the tax goes to the buyer from the platform', async () => {
    const ctx = await hostWithProduct('refund-taxed', 2000);
    const { purchase } = await (await finalizeSucceededPaymentIntent(env, { id: 'pi_refund_taxed', metadata: metadataFor(ctx, { taxCents: '211', taxRateBps: '1055', taxLocationCode: '1726' }) })).json();
    const stripe = mockStripeForRefund();
    try {
      const refunded = await api(`/purchases/${purchase.purchaseId}/refund`, adminSession({ method: 'POST' }));
      expect(refunded.response.status, JSON.stringify(refunded.body)).toBe(200);
      const refund = stripe.calls.find((c) => c.path === 'refunds');
      expect(refund.body.get('amount')).toBe(String(1980 + 211));
      expect(refund.body.get('reverse_transfer')).toBeNull(); // Stripe's proportional reversal would dock the seller for part of the tax
      expect(refund.body.get('refund_application_fee')).toBeNull();
      const reversal = stripe.calls.find((c) => c.path === 'transfers/tr_x/reversals');
      // On a destination charge the Transfer is the whole charge and the fee is collected back from the seller, so the seller's net change is
      // -reversal + feeRefund. Reversing the price part and refunding the commission's share of it leaves them down exactly (price - commission) * 99%,
      // as without tax; the tax is never refunded to the seller.
      expect(reversal.body.get('amount')).toBe('1980');
      const feeBack = stripe.calls.find((c) => c.path === 'application_fees/fee_x/refunds');
      expect(feeBack.body.get('amount')).toBe(String(Math.round(40 * 1980 / 2000)));
      expect(Number(reversal.body.get('amount')) - Number(feeBack.body.get('amount'))).toBe(1980 - 40); // the seller's net change: the same 99% of price less commission share as an untaxed refund
    } finally { stripe.restore(); }
  });

  it('an untaxed purchase is refunded exactly as before: one call with the proportional reversals', async () => {
    const ctx = await hostWithProduct('refund-plain', 2000);
    const { purchase } = await (await finalizeSucceededPaymentIntent(env, { id: 'pi_refund_plain', metadata: metadataFor(ctx) })).json();
    const stripe = mockStripeForRefund();
    try {
      expect((await api(`/purchases/${purchase.purchaseId}/refund`, adminSession({ method: 'POST' }))).response.status).toBe(200);
      expect(stripe.calls.map((c) => c.path)).toEqual(['refunds']);
      const body = stripe.calls[0].body;
      expect([body.get('amount'), body.get('reverse_transfer'), body.get('refund_application_fee')]).toEqual(['1980', 'true', 'true']);
    } finally { stripe.restore(); }
  });

  it('a taxed purchase whose charge cannot be read from Stripe is not refunded, and can be pressed again', async () => {
    const ctx = await hostWithProduct('refund-unread', 2000);
    const { purchase } = await (await finalizeSucceededPaymentIntent(env, { id: 'pi_refund_unread', metadata: metadataFor(ctx, { taxCents: '211', taxRateBps: '1055', taxLocationCode: '1726' }) })).json();
    const originalFetch = globalThis.fetch;
    const sent = [];
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    globalThis.fetch = async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (!url.includes('stripe.com')) return originalFetch(input, init);
      sent.push(url.split('/v1/')[1]);
      return new Response(JSON.stringify({ id: 'pi', latest_charge: null }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    try {
      const refused = await api(`/purchases/${purchase.purchaseId}/refund`, adminSession({ method: 'POST' }));
      expect(refused.response.status).toBe(502);
      expect(sent.every((p) => p.startsWith('payment_intents/'))).toBe(true); // nothing was sent to the buyer
      expect((await env.DB.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(purchase.purchaseId).first()).refunded_at).toBeNull();
    } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
  });

  it('the plan the owner confirms (count and total) includes the tax that goes back', async () => {
    const { refundDetailsForBatch } = await import('./lib/refund-amounts.js');
    const details = await refundDetailsForBatch(env.DB, [{ purchase_id: 'p1', total_cents: 2000, tax_cents: 211 }, { purchase_id: 'p2', total_cents: 2000 }]);
    expect(details.get('p1')).toMatchObject({ refundCents: 1980, taxCents: 211 });
    expect(details.get('p2')).toMatchObject({ refundCents: 1980, taxCents: 0 });
  });
});
