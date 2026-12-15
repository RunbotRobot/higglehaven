// #5265: a seller can always delete their own product. Placed on other builders' lándlets, the delete takes every copy off (kept
// as permanent Removed products with the name), tells each builder once, delists the product when something still names it, and
// leaves orders alone. A product nobody owns still waits for its placements to be cleared (that tool is the admin one, #5287).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupSeller } from './test-helpers.js';

let seller;
let other;
let hostA;
let hostB;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  seller = await signupSeller('sd-seller');
  other = await signupSeller('sd-other');
  hostA = await signupBuilder('sd-host-a');
  hostB = await signupBuilder('sd-host-b');
  await env.DB.prepare("INSERT INTO landlets (landlet_id, name, status, owner_builder_id) VALUES ('sd-land-a', 'A', 'claimed', ?), ('sd-land-b', 'B', 'claimed', ?)")
    .bind(hostA.builderId, hostB.builderId).run();
});

const addTemplate = (id, name, sellerId = seller.sellerId) => env.DB.prepare(
  "INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id) VALUES (?, ?, '#aaaaaa', 1, 1, 1, 0, ?)",
).bind(id, name, sellerId).run();
const place = (instanceId, landletId, templateId) => env.DB.prepare(
  'INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m) VALUES (?, ?, ?, 1, 1)',
).bind(instanceId, landletId, templateId).run();
const row = (id) => env.DB.prepare('SELECT delisted_at FROM catalog_templates WHERE template_id = ?').bind(id).first();
const notices = async (builder) => (await env.DB.prepare('SELECT message FROM notifications WHERE builder_id = ?').bind(builder.builderId).all()).results;

describe('a seller deleting a product that is placed (#5265)', () => {
  it('previews how many lándlets hold it, for the seller only', async () => {
    await addTemplate('sd-preview', 'Preview door');
    await place('sd-p1', 'sd-land-a', 'sd-preview');
    await place('sd-p2', 'sd-land-a', 'sd-preview');
    await place('sd-p3', 'sd-land-b', 'sd-preview');
    const preview = await api('/catalog/sd-preview/removal-preview', seller.session());
    expect(preview.response.status).toBe(200);
    expect(preview.body).toEqual({ landlets: 2, yourLandlets: 0 });
    expect((await api('/catalog/sd-preview/removal-preview', other.session())).response.status).toBe(403);
  });

  it('takes the copies off, keeps them as removed products, tells each builder once, and deletes what nothing else names', async () => {
    await addTemplate('sd-door', 'Door');
    await place('sd-d1', 'sd-land-a', 'sd-door');
    await place('sd-d2', 'sd-land-a', 'sd-door');
    await place('sd-d3', 'sd-land-b', 'sd-door');
    const deleted = await api('/catalog/sd-door', seller.session({ method: 'DELETE' }));
    expect(deleted.response.status, JSON.stringify(deleted.body)).toBe(200);
    expect(deleted.body).toEqual({ deleted: true, delisted: false });
    expect(await row('sd-door')).toBeNull();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM placed_instances WHERE template_id = 'sd-door'").first()).n).toBe(0);
    const snaps = await env.DB.prepare("SELECT template_name, permanent_at FROM suspended_seller_instance_snapshots WHERE template_id = 'sd-door'").all();
    expect(snaps.results).toHaveLength(3);
    expect(snaps.results.every((s) => s.template_name === 'Door' && s.permanent_at)).toBe(true);
    // The builder sees what used to stand there: the Removed products list names it, permanent, with its pose, and a builder
    // who placed nothing of it sees nothing (the ghost mechanism the delisted and out-of-stock cases already use).
    const listed = await api('/instances/pending-restoration', hostA.session());
    expect(listed.response.status).toBe(200);
    const doors = listed.body.pendingRestorations.filter((slot) => slot.templateName === 'Door');
    expect(doors).toHaveLength(2);
    expect(doors.every((slot) => slot.permanentAt && slot.landletId === 'sd-land-a' && slot.position)).toBe(true);
    // #5265: the row says the product was removed (its seller's account is fine), not that the account was closed.
    expect(doors.every((slot) => slot.productRemoved === true)).toBe(true);
    expect((await api('/instances/pending-restoration', seller.session())).body.pendingRestorations.filter((slot) => slot.templateName === 'Door')).toHaveLength(0);
    for (const host of [hostA, hostB]) {
      const messages = (await notices(host)).filter((n) => n.message.includes('"Door"'));
      expect(messages).toHaveLength(1);
      expect(messages[0].message).toContain('removed by its seller');
    }
  });

  it('delists, not deletes, a product an order still names, and leaves the order alone', async () => {
    await addTemplate('sd-bought', 'Bought lamp');
    await place('sd-b1', 'sd-land-a', 'sd-bought');
    await env.DB.prepare(`
      INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, buyer_user_id, buyer_label, unit_price_cents, quantity,
        total_cents, commission_cents, builder_share_cents, platform_share_cents)
      VALUES ('sd-purchase', 'i', 'sd-bought', ?, NULL, 'someone', 500, 1, 500, 10, 5, 5)
    `).bind(hostA.builderId).run();
    const deleted = await api('/catalog/sd-bought', seller.session({ method: 'DELETE' }));
    expect(deleted.body).toEqual({ deleted: true, delisted: true });
    expect((await row('sd-bought')).delisted_at).toBeTruthy();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM placed_instances WHERE template_id = 'sd-bought'").first()).n).toBe(0);
    expect(await env.DB.prepare("SELECT total_cents FROM purchases WHERE purchase_id = 'sd-purchase'").first()).toEqual({ total_cents: 500 });
  });

  it('handles a batch of the seller\'s own products the same way, and refuses another seller\'s', async () => {
    await addTemplate('sd-batch-1', 'Batch one');
    await addTemplate('sd-batch-2', 'Batch two');
    await place('sd-bt1', 'sd-land-b', 'sd-batch-1');
    const refused = await api('/catalog/batch', other.session({ method: 'DELETE', body: JSON.stringify({ templateIds: ['sd-batch-1'] }) }));
    expect(refused.response.status).toBe(403);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM placed_instances WHERE template_id = 'sd-batch-1'").first()).n).toBe(1);
    const done = await api('/catalog/batch', seller.session({ method: 'DELETE', body: JSON.stringify({ templateIds: ['sd-batch-1', 'sd-batch-2'] }) }));
    expect(done.response.status, JSON.stringify(done.body)).toBe(200);
    expect(await row('sd-batch-1')).toBeNull();
    expect(await row('sd-batch-2')).toBeNull();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM placed_instances WHERE template_id = 'sd-batch-1'").first()).n).toBe(0);
  });

  it('still refuses to hard-delete a product nobody owns while it is placed', async () => {
    await env.DB.prepare(
      "INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id) VALUES ('sd-unowned', 'Unowned', '#aaaaaa', 1, 1, 1, 0, NULL)",
    ).run();
    await place('sd-u1', 'sd-land-a', 'sd-unowned');
    const refused = await api('/catalog/sd-unowned', { method: 'DELETE' });
    expect(refused.response.status).toBe(409);
    expect(refused.body.error).toMatch(/still placed on a lándlet/);
  });
});
