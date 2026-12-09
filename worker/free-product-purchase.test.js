// #5160 slice (b): charging needs payouts, giving away does not. A verified buyer may take a real seller's free product (price 0)
// whether or not the seller has set up payouts; a priced one from the same seller is still refused with the coded sentence; a
// product with no seller (the built-ins, scenery) is still refused even at price 0. The quote agrees with the purchase.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller } from './test-helpers.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('free-product-admin')).session;
});

async function stand(tag, { priceCents, withSeller = true }) {
  const seller = await signupSeller(`freeprod${tag}`);
  const landletId = `free-product-landlet-${tag}`;
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, seller.session({ method: 'POST' }))).response.status).toBe(200);
  const templateId = `free-product-template-${tag}`;
  const made = await api('/catalog', withSeller
    ? seller.session({ method: 'POST', body: JSON.stringify({ templateId, sellerId: seller.sellerId, name: `Free ${tag}`, category: 'furniture', color: '#654321', dimensions: { width: 1, depth: 1, height: 2 }, priceCents }) })
    : { method: 'POST', body: JSON.stringify({ templateId, name: `Free ${tag}`, category: 'furniture', color: '#654321', dimensions: { width: 1, depth: 1, height: 2 }, priceCents }) });
  expect(made.response.status).toBe(201);
  const instanceId = `free-product-instance-${tag}`;
  expect((await api('/instances', seller.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return { instanceId, templateId, seller };
}

const buy = (instanceId, buyer) => api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST' }));
const purchases = async (templateId) => (await env.DB.prepare('SELECT total_cents, commission_cents FROM purchases WHERE template_id = ?').bind(templateId).all()).results;

describe('a free product needs no payouts (#5160)', () => {
  it('lets a verified buyer take a real seller\'s free product with no payout account, charging nothing', async () => {
    const { instanceId, templateId } = await stand('free', { priceCents: 0 });
    const shopper = await signupBuilder('free-product-shopper-1');
    const quote = await api(`/instances/${instanceId}/purchase-quote`, shopper.session());
    expect(quote.response.status).toBe(200);
    expect(quote.body.paysWithCard).toBe(false);
    const taken = await buy(instanceId, shopper);
    expect(taken.response.status).toBe(201);
    const rows = await purchases(templateId);
    expect(rows.length).toBe(1);
    expect(rows[0].total_cents).toBe(0);
    expect(rows[0].commission_cents).toBe(0);
  });

  it('still refuses a priced product from the same kind of seller, with the coded sentence', async () => {
    const { instanceId, templateId } = await stand('priced', { priceCents: 500 });
    const shopper = await signupBuilder('free-product-shopper-2');
    const refused = await buy(instanceId, shopper);
    expect(refused.response.status).toBe(403);
    expect(refused.body.code).toBe('seller_not_ready');
    expect((await api(`/instances/${instanceId}/purchase-quote`, shopper.session())).response.status).toBe(403);
    expect(await purchases(templateId)).toEqual([]);
  });

  it('still refuses a product with no seller at price 0 (the built-ins are scenery)', async () => {
    const { instanceId, templateId } = await stand('builtin', { priceCents: 0, withSeller: false });
    const shopper = await signupBuilder('free-product-shopper-3');
    const refused = await buy(instanceId, shopper);
    expect(refused.response.status).toBe(403);
    expect(refused.body.code).toBe('seller_not_ready');
    expect(await purchases(templateId)).toEqual([]);
  });
});
