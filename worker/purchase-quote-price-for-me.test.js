import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { computePurchaseAmounts } from './lib/purchase-creation.js';
import { rateLimitStanding } from './lib/rate-limit.js';

// #4958 (part of #4603): the product card shows the one price (shipping included) for the signed-in buyer's default address, from
// `GET /api/instances/:id/purchase-quote?priceForMe=1`. The figure is `computePurchaseAmounts` for that address, the same function the
// card checkout charges with, so what the card says, what the sheet charges and what the order carries cannot differ; it is there only
// with the switch on, only for a shipped product, only with a saved default address the product is sent to, and the address itself
// is never in the answer.
let adminSession;
let seller;
let host;
let landletId;

const HOME = (extra = {}) => ({ recipientName: 'Sam Rivera', line1: '12 Pine Street', line2: '', city: 'Seattle', region: 'WA', postalCode: '98101', country: 'US', phone: '', ...extra });
const metadataCosts = { shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500, ca: 1250 } };

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('pfm-admin')).session;
  seller = await signupSeller('pfm-seller');
  host = await signupAdmin('pfm-host');
  landletId = 'pfm-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_pfm', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

afterEach(() => { delete env.SHIPPING_COSTS_ENABLED; });

async function product(tag, { metadata = metadataCosts, category = 'furniture', priceCents = 2000 } = {}) {
  const templateId = `pfm-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId, metadata,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `pfm-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  const template = { price_cents: priceCents, metadata_json: JSON.stringify(metadata), category };
  return { instanceId, templateId, template };
}

async function buyerWith(tag, address) {
  const buyer = await signupAdmin(`pfm-buyer-${tag}`); // an admin passes the purchase gate without a card, as the other shipping tests do
  if (address) expect((await api('/addresses', buyer.session({ method: 'POST', body: JSON.stringify(address) }))).response.status).toBe(201);
  return buyer;
}

const priceFor = (instanceId, buyer) => api(`/instances/${instanceId}/purchase-quote?priceForMe=1`, buyer.session());

// What the card checkout really charges for an address, with Stripe mocked (the same mock the shipping charge tests use).
async function cardCharge(instanceId, buyer, shippingAddress) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  let created = null;
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('stripe.com')) {
      if (url.endsWith('/payment_intents')) created = new URLSearchParams(String(init?.body || ''));
      return new Response(JSON.stringify({ id: `pi_pfm_${instanceId}`, client_secret: 'cs_pfm' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  };
  try {
    const started = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ shippingAddress }) }));
    expect(started.response.status, JSON.stringify(started.body)).toBe(200);
    return Number(created.get('amount'));
  } finally {
    globalThis.fetch = originalFetch;
    env.STRIPE_SECRET_KEY = undefined;
  }
}

const sheetAddress = (a) => ({ name: a.recipientName, line1: a.line1, line2: a.line2 || '', city: a.city, region: a.region, postalCode: a.postalCode, country: a.country });

describe('the card price for the buyer, shipping included (#4958)', () => {
  it('adds nothing with the switch off, without ?priceForMe, or for someone with no saved address', async () => {
    const { instanceId } = await product('off');
    const buyer = await buyerWith('off', HOME());
    const noAddress = await buyerWith('noaddr', null);
    // Off: the card's goods price stands, whatever is saved.
    const off = await priceFor(instanceId, buyer);
    expect(off.response.status).toBe(200);
    expect(off.body).not.toHaveProperty('shippingIncluded');
    env.SHIPPING_COSTS_ENABLED = 'true';
    // On, but asked the ordinary way (Buy's own quote): unchanged.
    const plain = await api(`/instances/${instanceId}/purchase-quote`, buyer.session());
    expect(plain.body).not.toHaveProperty('shippingIncluded');
    // On, no saved address: the goods price.
    expect((await priceFor(instanceId, noAddress)).body).not.toHaveProperty('shippingIncluded');
    // On, a saved address: the one price.
    expect((await priceFor(instanceId, buyer)).body.shippingIncluded).toEqual({ totalCents: 2500 });
  });

  it('equals computePurchaseAmounts and what the card checkout charges, for each destination', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const usRegions = { shippingZones: ['us'], shippingZoneCosts: { us: 500 }, shippingUsRegionCosts: { west: 900 } };
    const cases = [
      ['us', metadataCosts, HOME(), 2500],
      ['ca', metadataCosts, HOME({ country: 'CA', region: 'BC', postalCode: 'V6B 1A1' }), 3250],
      ['west', usRegions, HOME({ postalCode: '97201', region: 'OR' }), 2900],
      ['rest', usRegions, HOME({ postalCode: '10001', region: 'NY' }), 2500],
    ];
    for (const [tag, metadata, address, expected] of cases) {
      const { instanceId, template } = await product(`eq-${tag}`, { metadata });
      const buyer = await buyerWith(`eq-${tag}`, address);
      const quoted = (await priceFor(instanceId, buyer)).body.shippingIncluded;
      expect(quoted, tag).toEqual({ totalCents: expected });
      const amounts = computePurchaseAmounts(template, {}, null, { enabled: true, destinationCountry: address.country, destinationPostalCode: address.postalCode });
      expect(quoted.totalCents, tag).toBe(amounts.chargeCents);
      expect(await cardCharge(instanceId, buyer, sheetAddress(address)), tag).toBe(quoted.totalCents);
    }
  });

  it('says nothing for a digital good, a country with no cost, or a country the product is not sent to', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const digital = await product('digital', { category: 'avatar' });
    const noCost = await product('nocost', { metadata: { shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500 } } });
    const usOnly = await product('usonly', { metadata: { shippingZones: ['us'], shippingZoneCosts: { us: 500 } } });
    const us = await buyerWith('misc-us', HOME());
    const ca = await buyerWith('misc-ca', HOME({ country: 'CA', region: 'BC', postalCode: 'V6B 1A1' }));
    expect((await priceFor(digital.instanceId, us)).body).not.toHaveProperty('shippingIncluded');
    expect((await priceFor(noCost.instanceId, ca)).body).not.toHaveProperty('shippingIncluded');
    const refusedFree = await priceFor(usOnly.instanceId, ca);
    expect(refusedFree.response.status).toBe(200);
    expect(refusedFree.body).not.toHaveProperty('shippingIncluded');
  });

  it('never carries the address, and needs a signed-in buyer', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const { instanceId } = await product('privacy');
    const buyer = await buyerWith('privacy', HOME({ line1: '77 Secret Lane' }));
    const text = JSON.stringify((await priceFor(instanceId, buyer)).body);
    for (const part of ['Secret Lane', 'Sam Rivera', '98101', 'Seattle']) expect(text).not.toContain(part);
    expect((await api(`/instances/${instanceId}/purchase-quote?priceForMe=1`)).response.status).toBe(401);
  });

  it('has its own rate limit, so looking at products does not use up Buy\'s quote', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const { instanceId } = await product('limit');
    const buyer = await buyerWith('limit', HOME());
    const me = (await api('/auth/me', buyer.session())).body.user.userId;
    const used = async (kind) => 1000 - (await rateLimitStanding(env.DB, `${kind}:${me}`, 1000)).remaining;
    await priceFor(instanceId, buyer);
    expect(await used('purchase-price')).toBe(1);
    expect(await used('purchase-quote')).toBe(0);
  });
});
