// #5113 (Washington sales tax 5/9, part of #1402): a card purchase carries the tax when SALES_TAX_ENABLED is on, and is exactly what it
// was when it is off. Stripe and the state's rate service are mocked; the test reads the PaymentIntent the checkout asked for.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { salesTaxCents } from './lib/sales-tax-amount.js';
import { PLAYER_ERROR_COPY } from '../src/errorCopy.js';

let seller;
let host;
let landletId;
let adminSession;
const PRICE = 2000;
const COMMISSION = 40; // the live 2% of $20

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('stc-admin')).session;
  seller = await signupSeller('stc-seller');
  host = await signupAdmin('stc-host');
  landletId = 'stc-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_stc', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});
afterEach(() => { env.SALES_TAX_ENABLED = undefined; });

async function product(tag) {
  const templateId = `stc-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: PRICE, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `stc-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return instanceId;
}

// `rateAnswer` is the state's reply text, or null for "the service is down".
async function withMocks(rateAnswer, fn) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const state = { intents: [], rateAsks: 0 };
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('stripe.com') && url.endsWith('/payment_intents')) {
      state.intents.push(Object.fromEntries(new URLSearchParams(init.body)));
      return new Response(JSON.stringify({ id: 'pi_stc', client_secret: 'cs_stc' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('webgis.dor.wa.gov')) {
      state.rateAsks += 1;
      return rateAnswer ? new Response(rateAnswer, { status: 200 }) : new Response('down', { status: 503 });
    }
    return originalFetch(input, init);
  };
  try { return await fn(state); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}

const buy = (buyer, instanceId, body = {}) => api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify(body) }));

describe('single-purchase checkout and sales tax (#5113)', () => {
  it('with the switch off nothing changes: no lookup, the charge is the price, the fee is the commission', async () => {
    const instanceId = await product('off');
    const buyer = await signupAdmin('stc-buyer-off');
    await withMocks('LocationCode=1726 Rate=0.1055 ResultCode=5', async (state) => {
      const res = await buy(buyer, instanceId, { taxZip: '98101' });
      expect(res.response.status, JSON.stringify(res.body)).toBe(200);
      expect(state.rateAsks).toBe(0);
      expect(state.intents).toHaveLength(1);
      expect(state.intents[0]).toMatchObject({ amount: String(PRICE), application_fee_amount: String(COMMISSION) });
      expect(state.intents[0]['metadata[taxCents]']).toBe('0');
      expect(res.body.taxCents).toBe(0);
      expect(res.body.chargeCents).toBe(PRICE);
    });
  });

  it('on, a Washington ZIP is taxed: the charge and the fee carry it, the seller\'s transfer does not change', async () => {
    env.SALES_TAX_ENABLED = 'true';
    const instanceId = await product('wa');
    const buyer = await signupAdmin('stc-buyer-wa');
    await withMocks('LocationCode=1726 Rate=0.1055 ResultCode=5', async (state) => {
      const res = await buy(buyer, instanceId, { taxZip: '98101' });
      expect(res.response.status, JSON.stringify(res.body)).toBe(200);
      const tax = salesTaxCents(PRICE, 1055);
      expect(tax).toBe(211);
      const pi = state.intents[0];
      expect(Number(pi.amount)).toBe(PRICE + tax);
      expect(Number(pi.application_fee_amount)).toBe(COMMISSION + tax);
      expect(Number(pi.amount) - Number(pi.application_fee_amount)).toBe(PRICE - COMMISSION); // what the seller receives
      expect(pi['metadata[taxCents]']).toBe(String(tax));
      expect(pi['metadata[taxRateBps]']).toBe('1055');
      expect(pi['metadata[taxLocationCode]']).toBe('1726');
      expect(pi['metadata[commissionCents]']).toBe(String(COMMISSION)); // the shares are still taken on the price alone
      expect(res.body).toMatchObject({ chargeCents: PRICE + tax, taxCents: tax });
    });
  });

  it('on, a ZIP outside Washington is not taxed', async () => {
    env.SALES_TAX_ENABLED = 'true';
    const instanceId = await product('ny');
    const buyer = await signupAdmin('stc-buyer-ny');
    await withMocks('LocationCode=1726 Rate=0.1055 ResultCode=5', async (state) => {
      const res = await buy(buyer, instanceId, { taxZip: '10001' });
      expect(res.response.status, JSON.stringify(res.body)).toBe(200);
      expect(state.rateAsks).toBe(0);
      expect(Number(state.intents[0].amount)).toBe(PRICE);
      expect(Number(state.intents[0].application_fee_amount)).toBe(COMMISSION);
      expect(res.body.taxCents).toBe(0);
    });
  });

  it('on, a digital good with no address on file asks for a ZIP before any card is touched; a bad ZIP says so', async () => {
    env.SALES_TAX_ENABLED = 'true';
    const instanceId = await product('ask');
    const buyer = await signupAdmin('stc-buyer-ask');
    await withMocks('LocationCode=1726 Rate=0.1055 ResultCode=5', async (state) => {
      const ask = await buy(buyer, instanceId);
      expect(ask.response.status).toBe(400);
      expect(ask.body.code).toBe('tax_zip_needed');
      const bad = await buy(buyer, instanceId, { taxZip: 'abc' });
      expect(bad.response.status).toBe(400);
      expect(bad.body.code).toBe('tax_zip_invalid');
      expect(state.intents).toHaveLength(0);
    });
    for (const code of ['tax_zip_needed', 'tax_zip_invalid', 'tax_unavailable']) expect(PLAYER_ERROR_COPY[code]).toContain('You were not charged');
  });

  it('on, a Washington sale the state cannot answer for is refused, never charged untaxed or at a guess', async () => {
    env.SALES_TAX_ENABLED = 'true';
    const instanceId = await product('down');
    const buyer = await signupAdmin('stc-buyer-down');
    await withMocks(null, async (state) => {
      const res = await buy(buyer, instanceId, { taxZip: '98199' });
      expect(res.response.status).toBe(503);
      expect(res.body.code).toBe('tax_unavailable');
      expect(state.intents).toHaveLength(0);
    });
  });
});
