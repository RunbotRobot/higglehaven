// #5287 (slice 2): POST /auth/admin-products-remove, Remove from the admin dashboard's Products table.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin } from './test-helpers.js';

let admin;
let viewer;
let person;
let hostA;
let hostB;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('rm-products-admin');
  viewer = await signupBuilder('rm-products-viewer');
  await env.DB.prepare('UPDATE users SET is_admin_viewer = 1 WHERE email = ?').bind(viewer.email).run();
  person = await signupBuilder('rm-products-person');
  hostA = await signupBuilder('rm-products-host-a');
  hostB = await signupBuilder('rm-products-host-b');
  await env.DB.prepare("INSERT INTO landlets (landlet_id, name, status, owner_builder_id) VALUES ('rm-land-a', 'A', 'claimed', ?), ('rm-land-b', 'B', 'claimed', ?)")
    .bind(hostA.builderId, hostB.builderId).run();
});

const addTemplate = (id, name = id) => env.DB.prepare(
  "INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id) VALUES (?, ?, '#aaaaaa', 1, 1, 1, 100, NULL)",
).bind(id, name).run();
const place = (instanceId, landletId, templateId) => env.DB.prepare(
  'INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m) VALUES (?, ?, ?, 1, 1)',
).bind(instanceId, landletId, templateId).run();
const remove = (who, templateIds) => api('/auth/admin-products-remove', who.session({ method: 'POST', body: JSON.stringify({ templateIds }) }));
const exists = async (id) => !!(await env.DB.prepare('SELECT 1 AS x FROM catalog_templates WHERE template_id = ?').bind(id).first());
const delisted = async (id) => (await env.DB.prepare('SELECT delisted_at FROM catalog_templates WHERE template_id = ?').bind(id).first())?.delisted_at;

describe('POST /auth/admin-products-remove (#5287)', () => {
  it('refuses a signed-out caller, an ordinary person and a look-only admin, and changes nothing', async () => {
    await addTemplate('rm-guard');
    expect((await api('/auth/admin-products-remove', { method: 'POST', body: JSON.stringify({ templateIds: ['rm-guard'] }), headers: { 'content-type': 'application/json' } })).response.status).toBe(401);
    expect((await remove(person, ['rm-guard'])).response.status).toBe(403);
    expect((await remove(viewer, ['rm-guard'])).response.status).toBe(403);
    expect(await exists('rm-guard')).toBe(true);
  });

  it('asks for something to remove, and not too many at once', async () => {
    expect((await remove(admin, [])).response.status).toBe(400);
    expect((await remove(admin, Array.from({ length: 51 }, (_, i) => `x${i}`))).response.status).toBe(400);
  });

  it('deletes an unreferenced product, and says so for one that is not there', async () => {
    await addTemplate('rm-free');
    const result = await remove(admin, ['rm-free', 'rm-missing']);
    expect(result.response.status).toBe(200);
    expect(result.body.removed).toEqual([
      { templateId: 'rm-free', name: 'rm-free', outcome: 'deleted', copiesRemoved: 0, landletsAffected: 0 },
      { templateId: 'rm-missing', outcome: 'not_found' },
    ]);
    expect(await exists('rm-free')).toBe(false);
  });

  it('takes placed copies off every lándlet, tells each builder once, keeps the removed products, and logs it', async () => {
    await addTemplate('rm-placed-1', 'Stray brick');
    await addTemplate('rm-placed-2', 'Stray door');
    await place('rm-i1', 'rm-land-a', 'rm-placed-1');
    await place('rm-i2', 'rm-land-a', 'rm-placed-1');
    await place('rm-i3', 'rm-land-a', 'rm-placed-2');
    await place('rm-i4', 'rm-land-b', 'rm-placed-1');
    const result = await remove(admin, ['rm-placed-1', 'rm-placed-2']);
    expect(result.response.status).toBe(200);
    expect(result.body.buildersNotified).toBe(2);
    expect(result.body.removed.find((r) => r.templateId === 'rm-placed-1')).toMatchObject({ outcome: 'deleted', copiesRemoved: 3, landletsAffected: 2 });
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM placed_instances WHERE template_id IN ('rm-placed-1', 'rm-placed-2')").first();
    expect(left.n).toBe(0);
    const snapshots = await env.DB.prepare("SELECT builder_id, template_name, seller_id, permanent_at FROM suspended_seller_instance_snapshots WHERE template_id IN ('rm-placed-1', 'rm-placed-2') ORDER BY snapshot_id").all();
    expect(snapshots.results).toHaveLength(4);
    expect(snapshots.results.every((s) => s.seller_id === '' && s.permanent_at)).toBe(true);
    for (const host of [hostA, hostB]) {
      const { results } = await env.DB.prepare('SELECT message FROM notifications WHERE builder_id = ?').bind(host.builderId).all();
      expect(results).toHaveLength(1);
      expect(results[0].message).toContain('removed from higglehaven');
    }
    const log = await env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'admin_remove_product' AND target_id = 'rm-placed-1'").first();
    expect(JSON.parse(log.detail_json)).toMatchObject({ outcome: 'deleted', copiesRemoved: 3, landletsAffected: 2 });
  });

  it('delists, not deletes, a product an order still names', async () => {
    await addTemplate('rm-bought', 'Bought thing');
    await env.DB.prepare(`
      INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, buyer_user_id, buyer_label, unit_price_cents, quantity,
        total_cents, commission_cents, builder_share_cents, platform_share_cents)
      VALUES ('rm-purchase', 'i', 'rm-bought', ?, NULL, 'someone', 500, 1, 500, 10, 5, 5)
    `).bind(hostA.builderId).run();
    const result = await remove(admin, ['rm-bought']);
    expect(result.body.removed[0]).toMatchObject({ templateId: 'rm-bought', outcome: 'delisted' });
    expect(await exists('rm-bought')).toBe(true);
    expect(await delisted('rm-bought')).toBeTruthy();
    // a second tap finds it already delisted and changes nothing more
    const again = await remove(admin, ['rm-bought']);
    expect(again.body.removed[0].outcome).toBe('already_delisted');
  });
});
