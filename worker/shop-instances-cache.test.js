// #5654: Shop's read of a draft lándlet (`GET /api/instances?shop=1`) is shared between shoppers for a short while at the edge; the lándlet's own
// builder never reads or fills a copy; Build's reads (no flag) never touch it; and the Worker variable switches it off.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller, createGreenbeltLandletAs } from './test-helpers.js';
import { shopInstancesCacheTtlS, SHOP_INSTANCES_CACHE_TTL_S } from './lib/shop-instances-cache.js';

let adminSession;
let visitor;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('shop-inst-admin')).session;
  visitor = await signupBuilder('shop-inst-visitor');
});
afterEach(() => { env.SHOP_INSTANCES_CACHE_TTL_S = '0'; }); // the suite pins it off; a test that wants it on sets it

let nextCentre = 80;
async function landletWithProducts(tag, count) {
  const host = await signupBuilder(`shop-inst-host-${tag}`); // a builder may claim one lándlet
  nextCentre += 1;
  const landletId = `shop-inst-${tag}`;
  const created = await createGreenbeltLandletAs(adminSession, landletId, { x: nextCentre * 600, y: -nextCentre * 600 });
  expect(created.response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  const seller = await signupSeller(`shop-inst-seller-${tag}`);
  const templateId = `shop-inst-t-${tag}`;
  expect((await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({ templateId, sellerId: seller.sellerId, name: `T ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 0 }) }))).response.status).toBe(201);
  for (let i = 0; i < count; i += 1) {
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: `shop-inst-${tag}-${i}`, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
  }
  return { landletId, templateId, host };
}
const shopRead = (landletId, who) => api(`/instances?landletId=${landletId}&limit=100&shop=1`, who.session());
const plainRead = (landletId, who) => api(`/instances?landletId=${landletId}&limit=100`, who.session());

describe('the Worker variable (#5654)', () => {
  it('is a minute by default, off at 0, and bounded', () => {
    expect(shopInstancesCacheTtlS({})).toBe(SHOP_INSTANCES_CACHE_TTL_S);
    expect(shopInstancesCacheTtlS({ SHOP_INSTANCES_CACHE_TTL_S: '0' })).toBe(0);
    expect(shopInstancesCacheTtlS({ SHOP_INSTANCES_CACHE_TTL_S: '120' })).toBe(120);
    expect(shopInstancesCacheTtlS({ SHOP_INSTANCES_CACHE_TTL_S: '99999' })).toBe(600);
    expect(shopInstancesCacheTtlS({ SHOP_INSTANCES_CACHE_TTL_S: 'soon' })).toBe(SHOP_INSTANCES_CACHE_TTL_S);
  });
});

describe('Shop reads of a draft lándlet share one answer (#5654)', () => {
  it('a second shopper is served the first one\'s answer, and an edit shows only after it expires', async () => {
    env.SHOP_INSTANCES_CACHE_TTL_S = '60';
    const { landletId, templateId, host } = await landletWithProducts('shared', 2);
    const first = await shopRead(landletId, visitor);
    expect(first.response.status).toBe(200);
    expect(first.body.instances).toHaveLength(2);
    expect(first.response.headers.get('x-shop-instances-cache')).toBeNull(); // the miss built it
    // The builder places a third copy; another shopper still reads the shared answer (the bounded lag is the stated price).
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: 'shop-inst-shared-late', landletId, templateId, x: 9, y: 0 }) }))).response.status).toBe(201);
    const second = await shopRead(landletId, await signupBuilder('shop-inst-visitor-2'));
    expect(second.response.headers.get('x-shop-instances-cache')).toBe('hit');
    expect(second.body.instances).toHaveLength(2);
    // Build's own read (no flag) is never the shared one.
    expect((await plainRead(landletId, visitor)).body.instances).toHaveLength(3);
  });

  it('the lándlet\'s own builder is never served a copy and never fills one', async () => {
    env.SHOP_INSTANCES_CACHE_TTL_S = '60';
    const { landletId, templateId, host } = await landletWithProducts('owner', 1);
    const owners = await shopRead(landletId, host); // the owner reads first: nothing may be stored from this
    expect(owners.body.instances).toHaveLength(1);
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: 'shop-inst-owner-late', landletId, templateId, x: 5, y: 0 }) }))).response.status).toBe(201);
    const ownerAgain = await shopRead(landletId, host);
    expect(ownerAgain.body.instances).toHaveLength(2); // their own latest edit, at once
    const stranger = await shopRead(landletId, visitor); // a first stranger read builds from the database, not from the owner's earlier answer
    expect(stranger.response.headers.get('x-shop-instances-cache')).toBeNull();
    expect(stranger.body.instances).toHaveLength(2);
    expect((await shopRead(landletId, host)).response.headers.get('x-shop-instances-cache')).toBeNull(); // and the owner is still not served it
  });

  it('is off when the variable is 0: every read is the database\'s', async () => {
    env.SHOP_INSTANCES_CACHE_TTL_S = '0';
    const { landletId, templateId, host } = await landletWithProducts('off', 1);
    expect((await shopRead(landletId, visitor)).body.instances).toHaveLength(1);
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: 'shop-inst-off-late', landletId, templateId, x: 5, y: 0 }) }))).response.status).toBe(201);
    const again = await shopRead(landletId, visitor);
    expect(again.body.instances).toHaveLength(2);
    expect(again.response.headers.get('x-shop-instances-cache')).toBeNull();
  });
});
