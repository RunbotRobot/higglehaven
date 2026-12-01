import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { computePurchaseAmounts } from './lib/purchase-creation.js';

// #4954 (part of #4603): the simulated PAID purchase (E2E_SIMULATE_PAID_PURCHASES + simulatePaidPurchaseForTests) stands in for the card
// checkout, so with the shipping switch on it prices the order with the buyer's destination, the same `computePurchaseAmounts` call the
// card path makes. It used to pass no destination, so a local world could never show what a buyer in each zone is charged. A purchase
// that charges nothing (an admin's no-card buy, no simulated payment) stays goods-only, and the switch off charges no shipping.
let seller;
let host;
let landletId;

const metadata = { shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500, ca: 1250 }, shippingZoneAdditionalCosts: { us: 200 } };
const address = (country, extra = {}) => ({ name: 'Sam Rivera', line1: '12 Pine Street', line2: '', city: 'Somewhere', region: country === 'CA' ? 'ON' : 'WA', postalCode: country === 'CA' ? 'M5V 2T6' : '98101', country, ...extra });

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('pss-admin');
  seller = await signupSeller('pss-seller');
  host = await signupAdmin('pss-host');
  landletId = 'pss-landlet';
  expect((await api('/landlets', admin.session({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
});

afterEach(() => {
  delete env.SHIPPING_COSTS_ENABLED;
  delete env.E2E_SIMULATE_PAID_PURCHASES;
});

let counter = 0;
async function product() {
  const tag = `p${++counter}`;
  const templateId = `pss-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'furniture', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 2000, sellerId: seller.sellerId, metadata,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `pss-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return { instanceId, template: { price_cents: 2000, metadata_json: JSON.stringify(metadata), category: 'furniture' } };
}

async function buy(instanceId, body) {
  const buyer = await signupAdmin(`pss-buyer-${++counter}`); // an admin passes the purchase gate without a card, as the other shipping tests do
  return api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify(body) }));
}

describe('a simulated paid purchase prices shipping like the card path (#4954)', () => {
  it('with the switch on, one price per destination: goods + the zone cost, each-additional for the rest', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    env.E2E_SIMULATE_PAID_PURCHASES = 'true';
    for (const [country, quantity, shippingCents] of [['US', 1, 500], ['US', 3, 900], ['CA', 1, 1250], ['CA', 2, 2500]]) {
      const { instanceId, template } = await product();
      const bought = await buy(instanceId, { shippingAddress: address(country), quantity, simulatePaidPurchaseForTests: true });
      expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
      const expected = computePurchaseAmounts(template, { quantity }, 'b', { enabled: true, destinationCountry: country });
      expect(expected.shippingCents).toBe(shippingCents);
      expect(bought.body.purchase).toMatchObject({
        shippingCents,
        totalCents: 2000 * quantity + shippingCents,
        commissionCents: expected.commissionCents, // 2% of the one price, shipping included
      });
    }
  });

  it('with the switch off the order is the goods alone, whatever the seller stored', async () => {
    env.E2E_SIMULATE_PAID_PURCHASES = 'true';
    const { instanceId } = await product();
    const bought = await buy(instanceId, { shippingAddress: address('US'), quantity: 2, simulatePaidPurchaseForTests: true });
    expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
    expect(bought.body.purchase).toMatchObject({ shippingCents: 0, totalCents: 4000 });
  });

  it('a purchase that charges nothing stays goods-only even with the switch on', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const { instanceId } = await product();
    const bought = await buy(instanceId, { shippingAddress: address('US'), quantity: 2 }); // no simulatePaidPurchaseForTests: nobody is charged
    expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
    expect(bought.body.purchase).toMatchObject({ shippingCents: 0, totalCents: 4000 });
  });
});
