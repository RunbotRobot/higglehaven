// #5282: while shipping costs are on, a seller adding a physical product must say what shipping costs to every place it ships:
// an amount for each zone, an explicit 0 included. A missing amount is refused with a sentence naming the places, never read as 0.
// Digital goods, avatars and animations have no shipping to state, and with the switch off nothing changes.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupSeller } from './test-helpers.js';

let seller;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  seller = await signupSeller('shipstated-seller');
});
afterEach(() => { delete env.SHIPPING_COSTS_ENABLED; });

let n = 0;
function create(metadata, extra = {}) {
  n += 1;
  return api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId: `shipstated-t${n}`, name: `Shipping thing ${n}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 },
    priceCents: 1000, sellerId: seller.sellerId, metadata, ...extra,
  }) }));
}

describe('a physical product states its shipping amount (#5282)', () => {
  it('with the switch off nothing is asked (as before)', async () => {
    expect((await create({})).response.status).toBe(201);
  });

  it('with it on, a product with no stated amount is refused, naming where it ships', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const none = await create({});
    expect(none.response.status).toBe(400);
    expect(none.body.error).toMatch(/United States/);
    expect(none.body.error).toMatch(/enter 0 for free shipping/i);
    const some = await create({ shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500 } });
    expect(some.response.status).toBe(400);
    expect(some.body.error).toMatch(/Canada/);
    expect(some.body.error).not.toMatch(/United States/);
  });

  it('an explicit 0 is a stated amount, and so is an amount for every zone', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    expect((await create({ shippingZones: ['us'], shippingZoneCosts: { us: 0 } })).response.status).toBe(201);
    expect((await create({ shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500, ca: 1250 } })).response.status).toBe(201);
  });

  it('an avatar and an animation have no shipping to state (a digital good, with its own model, is skipped the same way)', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    expect((await create({}, { category: 'avatar' })).response.status).toBe(201);
    expect((await create({}, { category: 'animation' })).response.status).toBe(201);
  });
});
