import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, glbFile, signupAdmin, signupSeller } from './test-helpers.js';

// #4980: the seller is told when a physical order is waiting to ship. Own file (own D1/worker isolate).
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

async function notices(builderId) {
  const { results } = await env.DB.prepare('SELECT message, kind FROM notifications WHERE builder_id = ? ORDER BY created_at, notification_id')
    .bind(builderId).all();
  return results;
}
const shipNotices = async (builderId) => (await notices(builderId)).filter((n) => n.message.includes('ready to ship'));

// A seller's product on a landlet. `hostIsSeller` puts it on the seller's own lándlet (the seller is the hosting builder);
// otherwise a separate builder hosts it. A third account buys, by the simulated (admin, no-card) path.
async function uploadTestModel() {
  const form = new FormData();
  form.set('file', glbFile());
  return (await (await SELF.fetch('https://higglehaven.test/api/models', { method: 'POST', body: form })).json()).modelUrl;
}

async function purchaseWorld(label, { hostIsSeller = false, metadata = undefined } = {}) {
  const adminSession = (await signupAdmin(`${label}-admin`)).session;
  const seller = await signupSeller(`${label}-seller`);
  const sellerBuilder = (await api('/builders/me', seller.session())).body.builder.builderId;
  const host = hostIsSeller ? seller : await signupAdmin(`${label}-host`);
  const hostBuilder = hostIsSeller ? sellerBuilder : (await api('/builders/me', host.session())).body.builder.builderId;
  const buyer = await signupAdmin(`${label}-buyer`);
  const landletId = `${label}-landlet`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: label, areaM2: 1000, status: 'greenbelt' }) }));
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBeLessThan(300);
  const created = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId: `${label}-template`, sellerId: seller.sellerId, name: `Lamp ${label}`, color: '#123456',
    dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 6000, ...(metadata ? { metadata, modelUrl: await uploadTestModel() } : {}),
  }) }));
  expect(created.response.status, JSON.stringify(created.body)).toBe(201);
  await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: `${label}-instance`, landletId, templateId: `${label}-template`, x: 0, y: 0 }) }));
  const buy = (body = {}) => api(`/instances/${label}-instance/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ quantity: 2, ...body }) }));
  return { sellerBuilder, hostBuilder, buy };
}

describe('a seller is told an order is waiting to ship (#4980)', () => {
  it('tells a seller whose product stands on someone else\'s lándlet, once, with a tap that opens Orders and no amount', async () => {
    const w = await purchaseWorld('sn-other');
    const bought = await w.buy();
    expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
    const mine = await shipNotices(w.sellerBuilder);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toEqual({ message: '"Lamp sn-other" (2x) was bought and is ready to ship. Open Orders to see where it goes.', kind: 'orders' });
    expect(mine[0].message).not.toMatch(/\$|\d{5}/);
    // The hosting builder still gets the sale notice, and not the shipping one.
    const hosted = await notices(w.hostBuilder);
    expect(hosted.filter((n) => n.message.includes('sold (2x'))).toHaveLength(1);
    expect(hosted.filter((n) => n.message.includes('ready to ship'))).toHaveLength(0);
  });

  it('sends one notice, not two, when the seller is also the hosting builder (the sale notice already opens Orders)', async () => {
    const w = await purchaseWorld('sn-self', { hostIsSeller: true });
    expect((await w.buy()).response.status).toBe(201);
    const all = await notices(w.sellerBuilder);
    expect(all.filter((n) => n.message.includes('sold (2x'))).toHaveLength(1);
    expect(all.filter((n) => n.message.includes('ready to ship'))).toHaveLength(0);
    expect(all.filter((n) => n.kind === 'orders').length).toBeGreaterThanOrEqual(1);
  });

  it('sends nothing for a digital good (there is nothing to ship)', async () => {
    const w = await purchaseWorld('sn-digital', { metadata: { digitalGoodDisclaimer: 'software-tool' } });
    expect((await w.buy()).response.status).toBe(201);
    expect(await shipNotices(w.sellerBuilder)).toHaveLength(0);
  });

  it('does not tell the seller a second time when the same purchase is retried with the same key', async () => {
    const w = await purchaseWorld('sn-retry');
    const first = await w.buy({ idempotencyKey: 'sn-retry-key-1' });
    expect(first.response.status, JSON.stringify(first.body)).toBe(201);
    const again = await w.buy({ idempotencyKey: 'sn-retry-key-1' });
    expect(again.body.purchase.purchaseId).toBe(first.body.purchase.purchaseId);
    expect(await shipNotices(w.sellerBuilder)).toHaveLength(1);
  });
});
