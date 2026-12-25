// #5654: GET /api/landlets/:id/versions/:versionId is what Shop reads for every published lándlet in range on every
// arrival. A version never changes once it exists, so its answer is kept in the edge cache under the version's id and a
// later read costs the one row that says the version is still there.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, createGreenbeltLandletAs } from './test-helpers.js';

const LANDLET = 'version-read-cost-landlet';
const COUNT = 300;
let builder;

const rowsReadOf = (response) => Number(/d1rows;dur=0;desc="(\d+) rows read"/.exec(response.headers.get('server-timing') || '')?.[1]);
const readVersion = (versionId) => api(`/landlets/${LANDLET}/versions/${versionId}`, { headers: { 'x-server-timing': '1' } });

async function publish(name) {
  const versioned = await api(`/landlets/${LANDLET}/versions`, builder.session({ method: 'POST', body: JSON.stringify({ name }) }));
  expect(versioned.response.status).toBe(201);
  const versionId = versioned.body.version.versionId;
  expect((await api(`/landlets/${LANDLET}/versions/${versionId}/activate`, builder.session({ method: 'POST' }))).response.status).toBe(200);
  return versionId;
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('version-cost-admin');
  const seller = await signupSeller('version-cost-seller');
  builder = await signupAdmin('version-cost-builder');
  expect((await api('/catalog', seller.session({
    method: 'POST',
    body: JSON.stringify({ templateId: 'version-cost-brick', sellerId: seller.sellerId, name: 'Version cost brick', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 500 }),
  }))).response.status).toBe(201);
  expect((await createGreenbeltLandletAs(admin.session, LANDLET, { x: 9000, y: 9000 })).response.status).toBe(201);
  expect((await api(`/landlets/${LANDLET}/claim`, builder.session({ method: 'POST' }))).response.status).toBe(200);
  const statements = [];
  for (let i = 0; i < COUNT; i += 1) {
    statements.push(env.DB.prepare(`
      INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m, z_m, rotation_z_rad)
      VALUES (?, ?, 'version-cost-brick', ?, ?, 0, 0)
    `).bind(`version-cost-${i}`, LANDLET, (i % 20) * 0.5, Math.floor(i / 20) * 0.5));
  }
  for (let i = 0; i < statements.length; i += 100) await env.DB.batch(statements.slice(i, i + 100));
});

describe('reading a published version (#5654)', () => {
  it('reads the placements once and answers the same from what it kept', async () => {
    const versionId = await publish('v1');
    const first = await readVersion(versionId);
    expect(first.response.status).toBe(200);
    expect(first.body.version.instances).toHaveLength(COUNT);
    expect(first.body.version.instanceCount).toBe(COUNT);
    const firstRows = rowsReadOf(first.response);
    expect(firstRows).toBeGreaterThanOrEqual(COUNT);

    const second = await readVersion(versionId);
    expect(second.response.status).toBe(200);
    expect(second.response.headers.get('content-type')).toMatch(/application\/json/);
    expect(second.body).toEqual(first.body);
    // Measured: 602 rows the first time (each placement twice: the count and the read) and 1 the second; 601 both times before.
    expect(rowsReadOf(second.response)).toBeLessThan(10);
  });

  it('gives a new version its own answer', async () => {
    await env.DB.prepare("DELETE FROM placed_instances WHERE landlet_id = ? AND instance_id >= 'version-cost-2'").bind(LANDLET).run();
    const left = (await env.DB.prepare('SELECT count(*) AS n FROM placed_instances WHERE landlet_id = ?').bind(LANDLET).first()).n;
    const versionId = await publish('v2');
    const read = await readVersion(versionId);
    expect(read.body.version.instances).toHaveLength(left);
    expect(left).toBeLessThan(COUNT);
  });

  it('answers 404 for a version that has been deleted, even though its answer was kept', async () => {
    const versionId = await publish('v3');
    expect((await readVersion(versionId)).response.status).toBe(200);
    expect((await readVersion(versionId)).response.status).toBe(200);
    await env.DB.prepare('UPDATE landlets SET active_version_id = NULL WHERE landlet_id = ?').bind(LANDLET).run();
    await env.DB.prepare('DELETE FROM landlet_versions WHERE version_id = ?').bind(versionId).run();
    expect((await readVersion(versionId)).response.status).toBe(404);
    // And a version read through another lándlet's address is not found (the kept answer is under both ids).
    expect((await api(`/landlets/no-such-landlet/versions/${versionId}`)).response.status).toBe(404);
  });
});
