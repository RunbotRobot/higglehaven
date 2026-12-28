// #5912: a sale is named in the higgle history. The lines of one sale are all `sale` with its purchase id, and every line of the
// builder adds up to the exact balance. Own file (own D1 and worker isolate).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin } from './test-helpers.js';

const U = 1_000_000;
let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('ledger-sale-admin')).session;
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
  return { host, instanceId: `${label}-instance` };
}
const lines = async (id) => (await env.DB.prepare('SELECT * FROM higgles_balance_changes WHERE builder_id = ? ORDER BY change_id').bind(id).all()).results;

describe('a sale in the higgle history (#5912)', () => {
  it('names every line of a sale, and the lines add up to the balance', async () => {
    const ctx = await hostWithProduct('ledger-sale-a', 50); // a 50 cent sale: half a cent, all of it the carry; bought twice
    const first = await api(`/instances/${ctx.instanceId}/purchase`, ctx.host.session({ method: 'POST' }));
    expect(first.response.status).toBe(201);
    const second = await api(`/instances/${ctx.instanceId}/purchase`, ctx.host.session({ method: 'POST' }));
    expect(second.response.status).toBe(201);
    const builderId = ctx.host.builderId;
    const rows = await lines(builderId);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.kind).toBe('sale');
    expect(rows.map((r) => r.purchase_id).every((id) => [first.body.purchase.purchaseId, second.body.purchase.purchaseId].includes(id))).toBe(true);
    const b = await env.DB.prepare('SELECT higgles_balance_cents AS c, higgles_fraction_units AS u FROM builders WHERE builder_id = ?').bind(builderId).first();
    expect(rows.reduce((sum, r) => sum + r.delta_units, 0)).toBe(b.c * U + b.u);
    expect((await env.DB.prepare('SELECT count(*) AS n FROM higgles_change_notes WHERE builder_id = ?').bind(builderId).first()).n).toBe(0);
  });
});
