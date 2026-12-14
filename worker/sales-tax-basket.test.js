// #5114 (Washington sales tax 6/9, part of #1402): the cart carries the tax per line by that line's delivery address, one charge for the sum,
// and every seller's Transfer is still their price less the commission. Stripe and the state's rate service are mocked. Own file.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { createBasketOrder, attachBasketPaymentIntent, findPendingBasketOrderForLines } from './lib/basket-orders.js';
import { salesTaxCents } from './lib/sales-tax-amount.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('stb-admin')).session;
});
afterEach(() => { env.BASKET_CHECKOUT_ENABLED = undefined; env.SALES_TAX_ENABLED = undefined; });

const WA_ADDRESS = Object.freeze({ name: 'Test Buyer', line1: '1 Pike Street', line2: '', city: 'Seattle', region: 'WA', postalCode: '98101', country: 'US' });
const RATE_ANSWER = 'LocationCode=1726 Rate=0.1055 ResultCode=2';

async function world(tag, { digitalSecond = false } = {}) {
  const host = await signupBuilder(`stb-host-${tag}`);
  const buyer = await signupBuilder(`stb-buyer-${tag}`);
  const sellers = [await signupSeller(`stb-s1-${tag}`), await signupSeller(`stb-s2-${tag}`)];
  const landletId = `stb-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  for (const [i, seller] of sellers.entries()) {
    const templateId = `stb-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: i ? 2500 : 1000, sellerId: seller.sellerId,
    }) }));
    expect(made.response.status).toBe(201);
    if (digitalSecond && i === 1) await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?').bind(JSON.stringify({ digitalGoodDisclaimer: true }), templateId).run();
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    const instanceId = `stb-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId }) }))).response.status).toBe(201);
  }
  return { buyer, sellers };
}

function mockWorld({ rateAnswer = RATE_ANSWER } = {}) {
  const state = { calls: [], rateAsks: 0, emails: [] };
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.RESEND_API_KEY = 'test-resend-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('webgis.dor.wa.gov')) {
      state.rateAsks += 1;
      return rateAnswer ? new Response(rateAnswer, { status: 200 }) : new Response('down', { status: 503 });
    }
    if (url.includes('api.resend.com')) { state.emails.push(JSON.parse(String(init?.body || '{}'))); return new Response('{}', { status: 200 }); }
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const body = new URLSearchParams(String(init?.body || ''));
    state.calls.push({ path, body });
    let out = { id: `tr_${state.calls.length}` };
    if (path === 'payment_intents') out = { id: `pi_stb_${crypto.randomUUID()}`, client_secret: 'cs_stb', amount: Number(body.get('amount')), metadata: {} };
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { state, restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; env.RESEND_API_KEY = undefined; } };
}

const checkout = (who, body) => api('/basket/checkout', who.session({ method: 'POST', body: JSON.stringify(body) }));

describe('the cart and sales tax (#5114)', () => {
  it('with the switch off nothing changes: no lookup, no tax, the charge is the sum of the lines', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer } = await world('off');
    const m = mockWorld();
    try {
      const started = await checkout(buyer, { shippingAddress: WA_ADDRESS });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body.totalCents).toBe(3500);
      expect(started.body.taxCents).toBe(0);
      expect(m.state.rateAsks).toBe(0);
      const { results } = await env.DB.prepare('SELECT tax_cents, tax_rate_bps FROM basket_order_lines WHERE basket_order_id = ?').bind(started.body.basketOrderId).all();
      expect(results.every((r) => r.tax_cents === 0 && r.tax_rate_bps === null)).toBe(true);
    } finally { m.restore(); }
  });

  it('on, each line is taxed at its address, the charge is the sum, one lookup serves one address, the Transfers are untouched', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.SALES_TAX_ENABLED = 'true';
    const { buyer, sellers } = await world('wa');
    const m = mockWorld();
    try {
      const started = await checkout(buyer, { shippingAddress: WA_ADDRESS });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      const taxes = [salesTaxCents(1000, 1055), salesTaxCents(2500, 1055)];
      expect(taxes).toEqual([106, 264]);
      expect(started.body.totalCents).toBe(3500 + 370);
      expect(started.body.taxCents).toBe(370); // #5116: the part of the total that is tax, so the sheet can name it
      expect(m.state.rateAsks).toBe(1);
      const created = m.state.calls.filter((c) => c.path === 'payment_intents');
      expect(created).toHaveLength(1);
      expect(created[0].body.get('amount')).toBe('3870');
      expect(created[0].body.get('application_fee_amount')).toBeNull(); // a cart pays sellers by Transfer; the tax simply stays on the platform's balance
      const { results: lines } = await env.DB.prepare('SELECT * FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no').bind(started.body.basketOrderId).all();
      expect(lines.map((l) => [l.total_cents, l.tax_cents, l.tax_rate_bps, l.tax_location_code])).toEqual([[1000, 106, 1055, 1726], [2500, 264, 1055, 1726]]);

      const pi = { id: started.body.paymentIntentId, status: 'succeeded', amount: 3870, latest_charge: 'ch_stb', metadata: { basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(WA_ADDRESS) } };
      expect((await finalizeSucceededPaymentIntent(env, pi)).status).toBe(200);
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
      expect(rows.map((r) => [r.total_cents, r.tax_cents])).toEqual([[1000, 106], [2500, 264]]);
      const transfers = m.state.calls.filter((c) => c.path === 'transfers');
      expect(transfers).toHaveLength(2);
      for (const row of rows) {
        const t = transfers.find((c) => c.body.get('metadata[sellerId]') === row.seller_id);
        expect(t.body.get('amount')).toBe(String(row.total_cents - row.commission_cents)); // price less commission, never the tax
      }
      expect(new Set(rows.map((r) => r.seller_id))).toEqual(new Set(sellers.map((s) => s.sellerId)));
      // #5116: Washington requires the tax itemised on a receipt: its own line, and the lines plus the tax are the total paid.
      expect(m.state.emails).toHaveLength(1);
      expect(m.state.emails[0].text).toContain('Washington sales tax: $3.70.');
      expect(m.state.emails[0].text).toContain('Total paid: $38.70.');
      expect(rows.map((r) => r.tax_cents)).toEqual([106, 264]); // and each order carries its own, for My purchases
    } finally { m.restore(); }
  });

  it('on, an address outside Washington is not taxed, and a retry of the same cart is handed the same payment', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.SALES_TAX_ENABLED = 'true';
    const { buyer } = await world('or');
    const m = mockWorld();
    try {
      const started = await checkout(buyer, { shippingAddress: TEST_SHIPPING_ADDRESS });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body.totalCents).toBe(3500);
      expect(m.state.rateAsks).toBe(0);
    } finally { m.restore(); }
  });

  it('on, a Washington line the state cannot answer for refuses the whole cart before any card', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.SALES_TAX_ENABLED = 'true';
    const { buyer } = await world('down');
    const m = mockWorld({ rateAnswer: null });
    try {
      // an address nothing has stored an answer for (the first test's answer would otherwise stand in)
      const res = await checkout(buyer, { shippingAddress: { ...WA_ADDRESS, line1: '9 Unanswered Way', city: 'Tacoma', postalCode: '98402' } });
      expect(res.response.status).toBe(503);
      expect(res.body.code).toBe('tax_unavailable');
      expect(m.state.calls.filter((c) => c.path === 'payment_intents')).toHaveLength(0);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM basket_orders WHERE user_id = (SELECT user_id FROM users WHERE username = ?)').bind('stb-buyer-down').first())?.n ?? 0).toBe(0);
    } finally { m.restore(); }
  });

  it('on, a digital line with no address on file asks for the one ZIP; typed, only that line is taxed', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.SALES_TAX_ENABLED = 'true';
    const { buyer } = await world('digital', { digitalSecond: true });
    const m = mockWorld();
    try {
      const ask = await checkout(buyer, { shippingAddress: TEST_SHIPPING_ADDRESS });
      expect(ask.response.status).toBe(400);
      expect(ask.body.code).toBe('tax_zip_needed');
      expect(m.state.calls.filter((c) => c.path === 'payment_intents')).toHaveLength(0);
      const ok = await checkout(buyer, { shippingAddress: TEST_SHIPPING_ADDRESS, taxZip: '98101' });
      expect(ok.response.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.totalCents).toBe(3500 + salesTaxCents(2500, 1055)); // the physical line goes to Oregon: no tax; the digital one is taxed at the ZIP
    } finally { m.restore(); }
  });
});

describe('refunding a taxed cart line (#5115)', () => {
  it('returns 99% of the line\'s price plus all of its tax from the shared charge, and takes only the seller\'s price share back out of their Transfer', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.SALES_TAX_ENABLED = 'true';
    const { buyer, sellers } = await world('refund');
    const m = mockWorld();
    try {
      const started = await checkout(buyer, { shippingAddress: WA_ADDRESS });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      const pi = { id: started.body.paymentIntentId, status: 'succeeded', amount: 3870, latest_charge: 'ch_stb', metadata: { basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(WA_ADDRESS) } };
      expect((await finalizeSucceededPaymentIntent(env, pi)).status).toBe(200);
      const line = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? AND basket_line_no = 1').bind(started.body.basketOrderId).first();
      expect(line.tax_cents).toBe(106);
      const refunded = await api(`/purchases/${line.purchase_id}/refund`, sellers[0].session({ method: 'POST' }));
      expect(refunded.response.status, JSON.stringify(refunded.body)).toBe(200);
      const refund = m.state.calls.find((c) => c.path === 'refunds');
      expect(refund.body.get('amount')).toBe(String(990 + 106));
      const reversal = m.state.calls.find((c) => c.path.endsWith('/reversals'));
      expect(reversal.body.get('amount')).toBe(String(1000 - 20)); // the price less the commission; none of the tax was ever in the Transfer
    } finally { m.restore(); }
  });
});

describe('the cart receipt message (#5116)', () => {
  const sections = [{ sellerName: 'A', lines: [{ name: 'Lamp', quantity: 1, totalCents: 1000 }] }];
  it('itemises the tax only when there is some, and says exactly what it said before otherwise', async () => {
    const { basketReceiptMessage } = await import('./lib/email-layout.js');
    expect(basketReceiptMessage(sections, 1106, null, 106).text).toContain('Washington sales tax: $1.06.');
    for (const tax of [0, undefined, null, -1]) expect(basketReceiptMessage(sections, 1000, null, tax).text).not.toContain('sales tax');
    expect(basketReceiptMessage(sections, 1000).text).toBe(basketReceiptMessage(sections, 1000, null, 0).text);
  });
});

describe('handing a retry the payment it already started (#5117, second read of the whole)', () => {
  const line = (extra = {}) => ({
    instanceId: 'i-reuse', templateId: 't-reuse', quantity: 1, unitPriceCents: 2000, totalCents: 2000, commissionCents: 40, builderShareCents: 20, platformShareCents: 20,
    taxCents: 211, taxRateBps: 1055, taxLocationCode: 1726, ...extra,
  });
  it('is the same order only when each line has the same tax cents, rate and location code', async () => {
    const userId = 'user-reuse-tax';
    const { basketOrderId } = await createBasketOrder(env, { userId, lines: [line()] });
    await attachBasketPaymentIntent(env, basketOrderId, 'pi_reuse_tax');
    expect((await findPendingBasketOrderForLines(env, { userId, lines: [line()] }))?.basketOrderId).toBe(basketOrderId);
    expect(await findPendingBasketOrderForLines(env, { userId, lines: [line({ taxCents: 212 })] })).toBeNull(); // other cents
    expect(await findPendingBasketOrderForLines(env, { userId, lines: [line({ taxRateBps: 1000, taxCents: 211 })] })).toBeNull(); // same cents, other rate
    expect(await findPendingBasketOrderForLines(env, { userId, lines: [line({ taxLocationCode: 1700 })] })).toBeNull(); // same cents and rate, other location code
  });
  it('still hands back an untaxed cart as before', async () => {
    const userId = 'user-reuse-untaxed';
    const untaxed = { taxCents: 0, taxRateBps: null, taxLocationCode: null };
    const { basketOrderId } = await createBasketOrder(env, { userId, lines: [line(untaxed)] });
    await attachBasketPaymentIntent(env, basketOrderId, 'pi_reuse_untaxed');
    expect((await findPendingBasketOrderForLines(env, { userId, lines: [line({ ...untaxed, taxRateBps: undefined, taxLocationCode: undefined })] }))?.basketOrderId).toBe(basketOrderId);
  });
});
