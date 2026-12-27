// #5798: an avatar is one fact. The owner bought a product whose card said "equippable avatar" and was granted nothing, because the notice
// (metadata.digitalGoodDisclaimer = 'avatar-model') and the category (what a purchase reads) disagreed. Covers the rule on save, the refusal
// at purchase for a row that still disagrees, and the migration that puts existing rows and orders right.
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { writePurchaseRow } from './lib/purchase-creation.js';
import { reconcileEquippable, equippableMismatch } from './lib/equippable.js';
import { api, signupAdmin, signupBuilder, grantAdminTo, glbFile } from './test-helpers.js';

let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('equippable-admin');
  adminSession = admin.session;
});

const body = (templateId, extra = {}) => JSON.stringify({
  templateId, name: `Product ${templateId}`, color: '#654321', dimensions: { width: 1, depth: 1, height: 2 }, priceCents: 500, ...extra,
});
const categoryOf = async (templateId) => (await env.DB.prepare('SELECT category, metadata_json FROM catalog_templates WHERE template_id = ?').bind(templateId).first());

describe('the one-fact rule (pure)', () => {
  it('the avatar notice makes a product an avatar; an avatar or animation keeps only its own notice', () => {
    expect(reconcileEquippable('placeholder', { digitalGoodDisclaimer: 'avatar-model' })).toEqual({ category: 'avatar', metadata: { digitalGoodDisclaimer: 'avatar-model' } });
    expect(reconcileEquippable('avatar', { digitalGoodDisclaimer: 'avatar-model' }).category).toBe('avatar');
    expect(reconcileEquippable('avatar', { digitalGoodDisclaimer: 'art-file', description: 'x' })).toEqual({ category: 'avatar', metadata: { description: 'x' } });
    expect(reconcileEquippable('animation', { digitalGoodDisclaimer: 'avatar-model' })).toEqual({ category: 'animation', metadata: {} });
    expect(reconcileEquippable('placeholder', { digitalGoodDisclaimer: 'gift-card' })).toEqual({ category: 'placeholder', metadata: { digitalGoodDisclaimer: 'gift-card' } });
    expect(reconcileEquippable('placeholder', {})).toEqual({ category: 'placeholder', metadata: {} });
  });
  it('names a row whose notice promises an avatar and whose category grants nothing', () => {
    expect(equippableMismatch({ category: 'placeholder', metadata_json: '{"digitalGoodDisclaimer":"avatar-model"}' })).toBe(true);
    expect(equippableMismatch({ category: 'avatar', metadata_json: '{"digitalGoodDisclaimer":"avatar-model"}' })).toBe(false);
    expect(equippableMismatch({ category: 'placeholder', metadata_json: '{}' })).toBe(false);
    expect(equippableMismatch({ category: 'placeholder', metadata_json: 'not json' })).toBe(false);
  });
});

async function uploadTestModel() {
  const form = new FormData();
  form.set('file', glbFile());
  const response = await SELF.fetch('https://higglehaven.test/api/models', { method: 'POST', body: form });
  return (await response.json()).modelUrl;
}

describe('saving a product', () => {
  it('a new product with the avatar notice and no category is saved as an avatar', async () => {
    const modelUrl = await uploadTestModel();
    const created = await api('/catalog', { method: 'POST', body: body('equip-new-1', { modelUrl, metadata: { digitalGoodDisclaimer: 'avatar-model' } }) });
    expect(created.response.status).toBe(201);
    expect(created.body.template.category).toBe('avatar');
    expect((await categoryOf('equip-new-1')).category).toBe('avatar');
  });
  it('#5865: a new avatar or animation that carries a digital-good line is saved without it (an avatar is not one of the three things it names)', async () => {
    const modelUrl = await uploadTestModel();
    for (const category of ['avatar', 'animation']) {
      const id = `equip-new-${category}-line`;
      const created = await api('/catalog', { method: 'POST', body: body(id, { modelUrl, category, metadata: { digitalGoodDisclaimer: 'art-file' } }) });
      expect(created.response.status).toBe(201);
      const row = await categoryOf(id);
      expect(row.category).toBe(category);
      expect(JSON.parse(row.metadata_json).digitalGoodDisclaimer).toBeUndefined();
    }
  });
  it('an edit that adds the avatar notice to a plain product makes it an avatar; a stray notice on an avatar is dropped', async () => {
    const modelUrl = await uploadTestModel();
    const plain = await api('/catalog', { method: 'POST', body: body('equip-edit-1', { modelUrl }) });
    expect(plain.response.status).toBe(201);
    expect((await categoryOf('equip-edit-1')).category).toBe('placeholder');
    const patched = await api('/catalog/equip-edit-1', { method: 'PATCH', body: JSON.stringify({ metadata: { digitalGoodDisclaimer: 'avatar-model' } }) });
    expect(patched.response.status).toBe(200);
    const row = await categoryOf('equip-edit-1');
    expect(row.category).toBe('avatar');
    expect(JSON.parse(row.metadata_json).digitalGoodDisclaimer).toBe('avatar-model');

    const stray = await api('/catalog/equip-edit-1', { method: 'PATCH', body: JSON.stringify({ metadata: { digitalGoodDisclaimer: 'art-file' } }) });
    expect(stray.response.status).toBe(200);
    expect(JSON.parse((await categoryOf('equip-edit-1')).metadata_json).digitalGoodDisclaimer).toBeUndefined();
    expect((await categoryOf('equip-edit-1')).category).toBe('avatar');
  });
  it('an edit that touches neither (a price) corrects a legacy row that disagrees', async () => {
    const modelUrl = await uploadTestModel();
    await api('/catalog', { method: 'POST', body: body('equip-legacy-1', { modelUrl, category: 'avatar' }) });
    await env.DB.prepare("UPDATE catalog_templates SET category = 'placeholder', metadata_json = ? WHERE template_id = ?").bind('{"digitalGoodDisclaimer":"avatar-model"}', 'equip-legacy-1').run();
    const patched = await api('/catalog/equip-legacy-1', { method: 'PATCH', body: JSON.stringify({ priceCents: 600 }) });
    expect(patched.response.status).toBe(200);
    expect((await categoryOf('equip-legacy-1')).category).toBe('avatar');
  });
});

describe('a category the request names wins', () => {
  it('PATCH category placeholder on an avatar that carries the notice makes it a plain product and drops the notice', async () => {
    const modelUrl = await uploadTestModel();
    await api('/catalog', { method: 'POST', body: body('equip-wins-1', { modelUrl, category: 'avatar', metadata: { digitalGoodDisclaimer: 'avatar-model' } }) });
    expect((await categoryOf('equip-wins-1')).category).toBe('avatar');
    const patched = await api('/catalog/equip-wins-1', { method: 'PATCH', body: JSON.stringify({ category: 'placeholder' }) });
    expect(patched.response.status).toBe(200);
    const row = await categoryOf('equip-wins-1');
    expect(row.category).toBe('placeholder');
    expect(JSON.parse(row.metadata_json).digitalGoodDisclaimer).toBeUndefined();
  });
  it('the pure rule: with categoryWins the avatar key is dropped, not promoted', () => {
    expect(reconcileEquippable('placeholder', { digitalGoodDisclaimer: 'avatar-model' }, { categoryWins: true })).toEqual({ category: 'placeholder', metadata: {} });
    expect(reconcileEquippable('avatar', { digitalGoodDisclaimer: 'avatar-model' }, { categoryWins: true }).category).toBe('avatar');
  });
});

describe('a row that still disagrees is never sold', () => {
  it('Buy refuses it before any charge and writes no order', async () => {
    const seller = await signupBuilder('equip-refuse-seller');
    await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId: 'equip-refuse-landlet', name: 'Equip', areaM2: 1000, status: 'greenbelt' }) }));
    await api('/landlets/equip-refuse-landlet/claim', seller.session({ method: 'POST' }));
    await api('/catalog', { method: 'POST', body: body('equip-refuse-template', { category: 'avatar' }) });
    await env.DB.prepare("UPDATE catalog_templates SET category = 'placeholder', metadata_json = ? WHERE template_id = ?").bind('{"digitalGoodDisclaimer":"avatar-model"}', 'equip-refuse-template').run();
    const placed = await api('/instances', seller.session({ method: 'POST', body: JSON.stringify({ instanceId: 'equip-refuse-instance', landletId: 'equip-refuse-landlet', templateId: 'equip-refuse-template', x: 0, y: 0 }) }));
    expect(placed.response.status).toBe(201);
    await grantAdminTo(seller);
    const bought = await api('/instances/equip-refuse-instance/purchase', seller.session({ method: 'POST' }));
    expect(bought.response.status).toBe(400);
    expect(bought.body.code).toBe('not_for_sale');
    const orders = await env.DB.prepare('SELECT count(*) AS n FROM purchases WHERE template_id = ?').bind('equip-refuse-template').first();
    expect(orders.n).toBe(0);
  });
});

describe('migration 0307 puts existing rows and orders right', () => {
  it('turns the product into an avatar, grants the buyer the avatar they paid for, fixes the order copy, and leaves a refunded order ungranted', async () => {
    const seller = await signupBuilder('equip-mig-seller');
    const buyer = await signupBuilder('equip-mig-buyer');
    const refundedBuyer = await signupBuilder('equip-mig-refunded-buyer');
    await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId: 'equip-mig-landlet', name: 'Mig', areaM2: 1000, status: 'greenbelt' }) }));
    await api('/landlets/equip-mig-landlet/claim', seller.session({ method: 'POST' }));
    await api('/catalog', { method: 'POST', body: body('equip-mig-template', { category: 'avatar' }) });
    await env.DB.prepare("UPDATE catalog_templates SET category = 'placeholder', metadata_json = ? WHERE template_id = ?").bind('{"digitalGoodDisclaimer":"avatar-model"}', 'equip-mig-template').run();
    const placed = await api('/instances', seller.session({ method: 'POST', body: JSON.stringify({ instanceId: 'equip-mig-instance', landletId: 'equip-mig-landlet', templateId: 'equip-mig-template', x: 0, y: 0 }) }));
    expect(placed.response.status).toBe(201);

    const instance = await env.DB.prepare('SELECT * FROM placed_instances WHERE instance_id = ?').bind('equip-mig-instance').first();
    const template = await env.DB.prepare('SELECT * FROM catalog_templates WHERE template_id = ?').bind('equip-mig-template').first();
    const landlet = await env.DB.prepare('SELECT * FROM landlets WHERE landlet_id = ?').bind('equip-mig-landlet').first();
    const amounts = { quantity: 1, buyerLabel: null, unitPriceCents: 500, totalCents: 500, commissionCents: 0, builderShareCents: 500, platformShareCents: 0 };
    await grantAdminTo(buyer);
    await grantAdminTo(refundedBuyer);
    // The sale as it was made before the rule: the order is written, nothing is granted.
    const sold = await writePurchaseRow(env, instance, template, landlet, amounts, null, true, buyer.builderId);
    const soldBody = await sold.clone().json();
    const refunded = await writePurchaseRow(env, instance, template, landlet, amounts, null, true, refundedBuyer.builderId);
    const refundedBody = await refunded.clone().json();
    await env.DB.prepare("UPDATE purchases SET refunded_at = '2026-12-26T00:00:00.000Z' WHERE purchase_id = ?").bind(refundedBody.purchaseId ?? refundedBody.purchase?.purchaseId).run();
    expect((await env.DB.prepare('SELECT count(*) AS n FROM owned_avatars WHERE template_id = ?').bind('equip-mig-template').first()).n).toBe(0);

    const migration = env.TEST_MIGRATIONS.find((m) => m.name.includes('0307_equippable_one_fact'));
    expect(migration).toBeTruthy();
    for (const query of migration.queries) await env.DB.prepare(query).run();

    const row = await categoryOf('equip-mig-template');
    expect(row.category).toBe('avatar');
    expect(JSON.parse(row.metadata_json).digitalGoodDisclaimer).toBe('avatar-model');
    const owned = await env.DB.prepare('SELECT builder_id, purchase_id FROM owned_avatars WHERE template_id = ?').bind('equip-mig-template').all();
    expect(owned.results.map((r) => r.builder_id)).toEqual([buyer.builderId]);
    expect(owned.results[0].purchase_id).toBe(soldBody.purchaseId ?? soldBody.purchase?.purchaseId);
    const granting = await env.DB.prepare('SELECT count(*) AS n FROM owned_avatar_purchases WHERE template_id = ?').bind('equip-mig-template').first();
    expect(granting.n).toBe(1);
    const kinds = await env.DB.prepare('SELECT DISTINCT product_kind FROM purchases WHERE template_id = ?').bind('equip-mig-template').all();
    expect(kinds.results.map((r) => r.product_kind)).toEqual(['avatar']);

    // Run again: nothing changes (the migration is a one-time fix, but its statements are idempotent).
    for (const query of migration.queries) await env.DB.prepare(query).run();
    expect((await env.DB.prepare('SELECT count(*) AS n FROM owned_avatars WHERE template_id = ?').bind('equip-mig-template').first()).n).toBe(1);
  });
});
