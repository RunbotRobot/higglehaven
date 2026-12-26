// #680 (sub-issue of #679, N53 — owner's Control Room direction: "I do want
// to allow users to upload whatever avatar model they want... also want
// them to be able to sell them as digital products"). Covers the backend
// half only: purchasing an "avatar"-category catalog template grants the
// buyer equippable ownership (owned_avatars, migrations/0083), and
// GET/PUT /api/builders/me/avatar sets/reads which one (if any) is
// currently equipped. Rendering the equipped model in-world is #681's own
// scope, not this file's.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { writePurchaseRow } from './lib/purchase-creation.js';
import { api, signupAdmin, signupBuilder, grantAdminTo } from './test-helpers.js';

let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('avatar-ownership-admin');
  adminSession = admin.session;
});

async function createGreenbeltLandlet(landletId, areaM2 = 1000) {
  return api('/landlets', adminSession({
    method: 'POST', body: JSON.stringify({ landletId, name: `Test ${landletId}`, areaM2, status: 'greenbelt' }),
  }));
}

async function claim(landletId, builder) {
  return api(`/landlets/${landletId}/claim`, builder.session({ method: 'POST' }));
}

async function createAvatarTemplate(templateId, { priceCents = 500 } = {}) {
  const created = await api('/catalog', {
    method: 'POST',
    body: JSON.stringify({
      templateId,
      name: `Sellable avatar ${templateId}`,
      category: 'avatar',
      color: '#654321',
      dimensions: { width: 1, depth: 1, height: 2 },
      priceCents,
    }),
  });
  expect(created.response.status).toBe(201);
  return templateId;
}

async function placeInstance(instanceId, landletId, templateId, builder) {
  const placed = await api('/instances', builder.session({
    method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 0, y: 0 }),
  }));
  expect(placed.response.status).toBe(201);
  return instanceId;
}

// Purchasing is now gated on a real, verified session (N44) regardless of
// who's buying — the seller's own session here is just the simplest way
// to get one, same shortcut worker/commerce.test.js's own #683 test uses.
// #653: every one of this file's own templates sells through a seller who
// never completes Stripe Connect onboarding, so this always hits the now
// admin-only simulated path — promote the buyer in place here rather than
// at each call site.
async function purchase(instanceId, buyer) {
  await grantAdminTo(buyer);
  return api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST' }));
}

// #4462: the server now refuses a second purchase of something already owned, but the state this file's
// refund tests need (two purchases backing one ownership) is still reachable by a race between two
// buyers' checkouts, so it is made here the way that race would: by writing the second purchase directly.
async function purchaseRaced(instanceId, buyer) {
  const instance = await env.DB.prepare('SELECT * FROM placed_instances WHERE instance_id = ?').bind(instanceId).first();
  const template = await env.DB.prepare('SELECT * FROM catalog_templates WHERE template_id = ?').bind(instance.template_id).first();
  const landlet = await env.DB.prepare('SELECT * FROM landlets WHERE landlet_id = ?').bind(instance.landlet_id).first();
  const amounts = {
    quantity: 1, buyerLabel: null, unitPriceCents: template.price_cents, totalCents: template.price_cents,
    commissionCents: 0, builderShareCents: template.price_cents, platformShareCents: 0,
  };
  await grantAdminTo(buyer);
  const response = await writePurchaseRow(env, instance, template, landlet, amounts, null, false, buyer.builderId);
  return { response, body: await response.clone().json() };
}

describe('Avatar ownership (#680)', () => {
  it('does not grant ownership for an ordinary (non-avatar) purchase', async () => {
    const seller = await signupBuilder('avatar-ownership-ordinary-seller');
    await createGreenbeltLandlet('avatar-ownership-ordinary-landlet');
    await claim('avatar-ownership-ordinary-landlet', seller);
    const created = await api('/catalog', {
      method: 'POST',
      body: JSON.stringify({
        templateId: 'avatar-ownership-ordinary-template', name: 'Plain product', color: '#111111',
        dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 500,
      }),
    });
    expect(created.response.status).toBe(201);
    await placeInstance('avatar-ownership-ordinary-instance', 'avatar-ownership-ordinary-landlet', 'avatar-ownership-ordinary-template', seller);

    const purchased = await purchase('avatar-ownership-ordinary-instance', seller);
    expect(purchased.response.status).toBe(201);

    const owned = await env.DB.prepare('SELECT * FROM owned_avatars WHERE builder_id = ?').bind(seller.builderId).all();
    expect(owned.results).toHaveLength(0);
  });

  it('grants the buyer equippable ownership of an avatar-category purchase', async () => {
    const seller = await signupBuilder('avatar-ownership-seller');
    await createGreenbeltLandlet('avatar-ownership-landlet');
    await claim('avatar-ownership-landlet', seller);
    await createAvatarTemplate('avatar-ownership-template');
    await placeInstance('avatar-ownership-instance', 'avatar-ownership-landlet', 'avatar-ownership-template', seller);

    const purchased = await purchase('avatar-ownership-instance', seller);
    expect(purchased.response.status).toBe(201);

    const listed = await api('/builders/me/avatars', seller.session());
    expect(listed.response.status).toBe(200);
    expect(listed.body.avatars.map((a) => a.templateId)).toContain('avatar-ownership-template');
  });

  it('refuses a repeat purchase of the same avatar template, and grants it once (#4462)', async () => {
    const seller = await signupBuilder('avatar-ownership-repeat-seller');
    await createGreenbeltLandlet('avatar-ownership-repeat-landlet');
    await claim('avatar-ownership-repeat-landlet', seller);
    await createAvatarTemplate('avatar-ownership-repeat-template');
    await placeInstance('avatar-ownership-repeat-instance-1', 'avatar-ownership-repeat-landlet', 'avatar-ownership-repeat-template', seller);
    await placeInstance('avatar-ownership-repeat-instance-2', 'avatar-ownership-repeat-landlet', 'avatar-ownership-repeat-template', seller);

    expect((await purchase('avatar-ownership-repeat-instance-1', seller)).response.status).toBe(201);
    const second = await purchase('avatar-ownership-repeat-instance-2', seller);
    expect(second.response.status).toBe(409);
    expect(second.body.code).toBe('already_owned');

    const owned = await env.DB.prepare(
      'SELECT * FROM owned_avatars WHERE builder_id = ? AND template_id = ?',
    ).bind(seller.builderId, 'avatar-ownership-repeat-template').all();
    expect(owned.results).toHaveLength(1);
  });

  it('grants ownership to the actual buyer, not the hosting lándlet owner', async () => {
    const seller = await signupBuilder('avatar-ownership-buyer-seller');
    const buyer = await signupBuilder('avatar-ownership-buyer-buyer');
    await createGreenbeltLandlet('avatar-ownership-buyer-landlet');
    await claim('avatar-ownership-buyer-landlet', seller);
    await createAvatarTemplate('avatar-ownership-buyer-template');
    await placeInstance('avatar-ownership-buyer-instance', 'avatar-ownership-buyer-landlet', 'avatar-ownership-buyer-template', seller);

    const purchased = await purchase('avatar-ownership-buyer-instance', buyer);
    expect(purchased.response.status).toBe(201);

    const buyerOwns = await api('/builders/me/avatars', buyer.session());
    expect(buyerOwns.body.avatars.map((a) => a.templateId)).toContain('avatar-ownership-buyer-template');
    const sellerOwns = await api('/builders/me/avatars', seller.session());
    expect(sellerOwns.body.avatars.map((a) => a.templateId)).not.toContain('avatar-ownership-buyer-template');
  });
});

// #888: the real Stripe checkout -> finalize path locks isAvatarCategory
// into the PaymentIntent's own metadata at checkout time (same reasoning
// as isDigitalGood), specifically so a template's live, mutable category
// can't retroactively change whether a purchase grants/withholds an
// owned_avatars row. writePurchaseRow is the function both that real path
// and the simulated path share -- exercised directly here (rather than via
// HTTP) because the real checkout->finalize flow only actually reaches this
// with a live Stripe call, which this test suite deliberately never
// configures (see worker/commerce.test.js's "Stripe is never configured in
// this test suite" comment). Building amounts/instance/template/landlet by
// hand instead of via computePurchaseAmounts (also unexported) -- only the
// fields writePurchaseRow itself reads need to be present.
describe('writePurchaseRow honors an explicit isAvatarCategory over template.category (#888)', () => {
  async function seedForWrite(prefix) {
    const seller = await signupBuilder(`${prefix}-seller`);
    const buyer = await signupBuilder(`${prefix}-buyer`);
    await createGreenbeltLandlet(`${prefix}-landlet`);
    await claim(`${prefix}-landlet`, seller);
    return { seller, buyer };
  }

  async function fetchRows(templateId, landletId, instanceId) {
    const template = await env.DB.prepare('SELECT * FROM catalog_templates WHERE template_id = ?').bind(templateId).first();
    const landlet = await env.DB.prepare('SELECT * FROM landlets WHERE landlet_id = ?').bind(landletId).first();
    const instance = await env.DB.prepare('SELECT * FROM placed_instances WHERE instance_id = ?').bind(instanceId).first();
    return { template, landlet, instance };
  }

  function amountsFor(template) {
    return {
      quantity: 1, buyerLabel: null, unitPriceCents: template.price_cents, totalCents: template.price_cents,
      commissionCents: 0, builderShareCents: template.price_cents, platformShareCents: 0,
    };
  }

  it('does not grant owned_avatars when isAvatarCategory is explicitly false, even though template.category is avatar', async () => {
    const prefix = 'write-purchase-row-snapshot-false';
    const { seller, buyer } = await seedForWrite(prefix);
    await createAvatarTemplate(`${prefix}-template`);
    await placeInstance(`${prefix}-instance`, `${prefix}-landlet`, `${prefix}-template`, seller);
    const { template, landlet, instance } = await fetchRows(`${prefix}-template`, `${prefix}-landlet`, `${prefix}-instance`);
    expect(template.category).toBe('avatar');

    await writePurchaseRow(env, instance, template, landlet, amountsFor(template), 'pi_888_snapshot_false', false, buyer.builderId, false);

    const owned = await env.DB.prepare(
      'SELECT * FROM owned_avatars WHERE builder_id = ? AND template_id = ?',
    ).bind(buyer.builderId, `${prefix}-template`).all();
    expect(owned.results).toHaveLength(0);
  });

  it('grants owned_avatars when isAvatarCategory is explicitly true, even though template.category is not avatar', async () => {
    const prefix = 'write-purchase-row-snapshot-true';
    const { seller, buyer } = await seedForWrite(prefix);
    const created = await api('/catalog', {
      method: 'POST',
      body: JSON.stringify({
        templateId: `${prefix}-template`, name: 'Plain product', color: '#222222',
        dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 500,
      }),
    });
    expect(created.response.status).toBe(201);
    await placeInstance(`${prefix}-instance`, `${prefix}-landlet`, `${prefix}-template`, seller);
    const { template, landlet, instance } = await fetchRows(`${prefix}-template`, `${prefix}-landlet`, `${prefix}-instance`);
    expect(template.category).not.toBe('avatar');

    await writePurchaseRow(env, instance, template, landlet, amountsFor(template), 'pi_888_snapshot_true', false, buyer.builderId, true);

    const owned = await env.DB.prepare(
      'SELECT * FROM owned_avatars WHERE builder_id = ? AND template_id = ?',
    ).bind(buyer.builderId, `${prefix}-template`).all();
    expect(owned.results).toHaveLength(1);
  });
});

describe('Equip endpoint (GET/PUT /api/builders/me/avatar, #680)', () => {
  it('requires a session for both GET and PUT', async () => {
    const got = await api('/builders/me/avatar');
    expect(got.response.status).toBe(401);
    const put = await api('/builders/me/avatar', { method: 'PUT', body: JSON.stringify({ templateId: 'x' }) });
    expect(put.response.status).toBe(401);
  });

  it('defaults to no equipped avatar (the hardcoded default) for a fresh account', async () => {
    const account = await signupBuilder('avatar-equip-fresh');
    const got = await api('/builders/me/avatar', account.session());
    expect(got.response.status).toBe(200);
    expect(got.body.avatar).toMatchObject({ equippedTemplateId: null, modelUrl: null });
  });

  it('rejects equipping a template the account does not own', async () => {
    const seller = await signupBuilder('avatar-equip-unowned-seller');
    await createGreenbeltLandlet('avatar-equip-unowned-landlet');
    await claim('avatar-equip-unowned-landlet', seller);
    await createAvatarTemplate('avatar-equip-unowned-template');

    const account = await signupBuilder('avatar-equip-unowned-account');
    const rejected = await api('/builders/me/avatar', account.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-equip-unowned-template' }),
    }));
    expect(rejected.response.status).toBe(403);
  });

  it('equips an owned avatar, returning its modelUrl', async () => {
    const seller = await signupBuilder('avatar-equip-owned-seller');
    await createGreenbeltLandlet('avatar-equip-owned-landlet');
    await claim('avatar-equip-owned-landlet', seller);
    await createAvatarTemplate('avatar-equip-owned-template');
    await placeInstance('avatar-equip-owned-instance', 'avatar-equip-owned-landlet', 'avatar-equip-owned-template', seller);
    await purchase('avatar-equip-owned-instance', seller);

    // Give the template a real modelUrl so the equip response has
    // something concrete to check — createAvatarTemplate itself leaves it
    // unset, matching every other template in this suite.
    await env.DB.prepare('UPDATE catalog_templates SET model_url = ? WHERE template_id = ?')
      .bind('/uploads/avatar-equip-owned-template.glb', 'avatar-equip-owned-template').run();

    const equipped = await api('/builders/me/avatar', seller.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-equip-owned-template' }),
    }));
    expect(equipped.response.status).toBe(200);
    expect(equipped.body.avatar).toMatchObject({
      equippedTemplateId: 'avatar-equip-owned-template', modelUrl: '/uploads/avatar-equip-owned-template.glb',
    });
    // #3313: nobody chose which clips play which motion, so the field is there but null.
    expect(equipped.body.avatar.clipRoles).toBeNull();
    // #5841: nor has the seller turned the product, so no orientation; once they have, the read carries it (the worn model stands that way).
    expect(equipped.body.avatar.orientation).toBeNull();
    await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?')
      .bind('{"orientation":{"rotationX":1.5707963267948966,"rotationY":0,"rotationZ":0}}', 'avatar-equip-owned-template').run();
    const turned = await api('/builders/me/avatar', seller.session());
    expect(turned.body.avatar.orientation).toEqual({ rotationX: 1.5707963267948966, rotationY: 0, rotationZ: 0 });
    await env.DB.prepare("UPDATE catalog_templates SET metadata_json = '{}' WHERE template_id = ?").bind('avatar-equip-owned-template').run();

    // ... and once the seller has chosen, the equip and read responses carry it.
    await env.DB.prepare('UPDATE catalog_templates SET clip_roles = ? WHERE template_id = ?')
      .bind('{"idle":null,"walk":"mixamo.com","fly":null}', 'avatar-equip-owned-template').run();
    const got = await api('/builders/me/avatar', seller.session());
    expect(got.body.avatar).toMatchObject({
      equippedTemplateId: 'avatar-equip-owned-template', modelUrl: '/uploads/avatar-equip-owned-template.glb',
      clipRoles: { idle: null, walk: 'mixamo.com', fly: null },
    });
  });

  it('reports no clipRoles when nothing is equipped (#3313)', async () => {
    const account = await signupBuilder('avatar-equip-noroles-account');
    const got = await api('/builders/me/avatar', account.session());
    expect(got.body.avatar).toEqual({ equippedTemplateId: null, modelUrl: null, skeletonSignature: null, clipRoles: null, orientation: null });
  });

  it('reverts to the default avatar when equipped with a null templateId', async () => {
    const seller = await signupBuilder('avatar-equip-clear-seller');
    await createGreenbeltLandlet('avatar-equip-clear-landlet');
    await claim('avatar-equip-clear-landlet', seller);
    await createAvatarTemplate('avatar-equip-clear-template');
    await placeInstance('avatar-equip-clear-instance', 'avatar-equip-clear-landlet', 'avatar-equip-clear-template', seller);
    await purchase('avatar-equip-clear-instance', seller);
    await api('/builders/me/avatar', seller.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-equip-clear-template' }),
    }));

    const cleared = await api('/builders/me/avatar', seller.session({
      method: 'PUT', body: JSON.stringify({ templateId: null }),
    }));
    expect(cleared.response.status).toBe(200);
    expect(cleared.body.avatar).toMatchObject({ equippedTemplateId: null, modelUrl: null });
  });

  it('falls back to the default avatar if the equipped template is later deleted', async () => {
    const seller = await signupBuilder('avatar-equip-deleted-seller');
    await createGreenbeltLandlet('avatar-equip-deleted-landlet');
    await claim('avatar-equip-deleted-landlet', seller);
    await createAvatarTemplate('avatar-equip-deleted-template');
    await placeInstance('avatar-equip-deleted-instance', 'avatar-equip-deleted-landlet', 'avatar-equip-deleted-template', seller);
    await purchase('avatar-equip-deleted-instance', seller);
    await api('/builders/me/avatar', seller.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-equip-deleted-template' }),
    }));

    // purchases.template_id is deliberately not a foreign key (migrations/
    // 0051's own comment), but placed_instances.template_id IS one with ON
    // DELETE RESTRICT (migrations/0001) — so the still-placed instance has
    // to go first before the template itself can be deleted. Removing both
    // directly at the DB layer here rather than via the real DELETE
    // endpoints, since that's not what this test is exercising.
    await env.DB.prepare('DELETE FROM placed_instances WHERE instance_id = ?').bind('avatar-equip-deleted-instance').run();
    await env.DB.prepare('DELETE FROM catalog_templates WHERE template_id = ?').bind('avatar-equip-deleted-template').run();

    const got = await api('/builders/me/avatar', seller.session());
    expect(got.response.status).toBe(200);
    expect(got.body.avatar).toMatchObject({ equippedTemplateId: null, modelUrl: null });
  });

  // #1057: PUT had no rate limit at all, unlike every comparable
  // authenticated mutation resource in this file (friendship-mutate #899,
  // bundle-mutate #892, ...).
  it('rate-limits repeated equip attempts from the same account', async () => {
    const account = await signupBuilder('avatar-equip-rate-limit');
    for (let i = 0; i < 20; i++) {
      const attempt = await api('/builders/me/avatar', account.session({
        method: 'PUT', body: JSON.stringify({ templateId: null }),
      }));
      expect(attempt.response.status).not.toBe(429);
    }
    const limited = await api('/builders/me/avatar', account.session({
      method: 'PUT', body: JSON.stringify({ templateId: null }),
    }));
    expect(limited.response.status).toBe(429);
  });
});

describe('Refund revokes avatar ownership (#754)', () => {
  it('deletes the owned_avatars grant and clears an equipped avatar when its purchase is refunded', async () => {
    const seller = await signupBuilder('avatar-refund-seller');
    const buyer = await signupBuilder('avatar-refund-buyer');
    await createGreenbeltLandlet('avatar-refund-landlet');
    await claim('avatar-refund-landlet', seller);
    await createAvatarTemplate('avatar-refund-template');
    await placeInstance('avatar-refund-instance', 'avatar-refund-landlet', 'avatar-refund-template', seller);

    const purchased = await purchase('avatar-refund-instance', buyer);
    expect(purchased.response.status).toBe(201);
    const { purchaseId } = purchased.body.purchase;

    const equipped = await api('/builders/me/avatar', buyer.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-refund-template' }),
    }));
    expect(equipped.response.status).toBe(200);

    // This template has no sellerId (createAvatarTemplate's own default),
    // so the refund falls to the admin fallback — same pattern as
    // worker/commerce.test.js's own refund tests.
    const refunded = await api(`/purchases/${purchaseId}/refund`, adminSession({ method: 'POST' }));
    expect(refunded.response.status).toBe(200);

    const owned = await env.DB.prepare(
      'SELECT * FROM owned_avatars WHERE builder_id = ? AND template_id = ?',
    ).bind(buyer.builderId, 'avatar-refund-template').all();
    expect(owned.results).toHaveLength(0);

    const got = await api('/builders/me/avatar', buyer.session());
    expect(got.body.avatar).toMatchObject({ equippedTemplateId: null, modelUrl: null });

    // Re-equipping is rejected — the grant is genuinely gone, not just the
    // equip cleared out from under it.
    const reEquip = await api('/builders/me/avatar', buyer.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-refund-template' }),
    }));
    expect(reEquip.response.status).toBe(403);
  });

  // #1033: a buyer can legitimately hold TWO separate, unrefunded purchases
  // of the same avatar template (two separately-placed instances, both
  // bought) — owned_avatars' own single purchase_id column only ever
  // tracked the first one (INSERT OR IGNORE is a no-op for the second), so
  // refunding that first purchase used to revoke ownership even while the
  // second, still-valid purchase backed the exact same grant.
  it('keeps ownership and equip state when a SECOND unrefunded purchase of the same template still exists', async () => {
    const seller = await signupBuilder('avatar-refund-multi-seller');
    const buyer = await signupBuilder('avatar-refund-multi-buyer');
    await createGreenbeltLandlet('avatar-refund-multi-landlet');
    await claim('avatar-refund-multi-landlet', seller);
    await createAvatarTemplate('avatar-refund-multi-template');
    await placeInstance('avatar-refund-multi-instance-1', 'avatar-refund-multi-landlet', 'avatar-refund-multi-template', seller);
    await placeInstance('avatar-refund-multi-instance-2', 'avatar-refund-multi-landlet', 'avatar-refund-multi-template', seller);

    const firstPurchase = await purchase('avatar-refund-multi-instance-1', buyer);
    expect(firstPurchase.response.status).toBe(201);
    const secondPurchase = await purchaseRaced('avatar-refund-multi-instance-2', buyer);
    expect(secondPurchase.response.status).toBe(201);

    const equipped = await api('/builders/me/avatar', buyer.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-refund-multi-template' }),
    }));
    expect(equipped.response.status).toBe(200);

    // Refund only the FIRST purchase — the second is still fully valid.
    const refunded = await api(`/purchases/${firstPurchase.body.purchase.purchaseId}/refund`, adminSession({ method: 'POST' }));
    expect(refunded.response.status).toBe(200);

    const stillOwned = await env.DB.prepare(
      'SELECT * FROM owned_avatars WHERE builder_id = ? AND template_id = ?',
    ).bind(buyer.builderId, 'avatar-refund-multi-template').all();
    expect(stillOwned.results).toHaveLength(1);

    const stillEquipped = await api('/builders/me/avatar', buyer.session());
    expect(stillEquipped.body.avatar.equippedTemplateId).toBe('avatar-refund-multi-template');

    // Now refund the SECOND (last remaining) purchase — ownership and equip
    // should finally be revoked.
    const secondRefunded = await api(`/purchases/${secondPurchase.body.purchase.purchaseId}/refund`, adminSession({ method: 'POST' }));
    expect(secondRefunded.response.status).toBe(200);

    const finallyRevoked = await env.DB.prepare(
      'SELECT * FROM owned_avatars WHERE builder_id = ? AND template_id = ?',
    ).bind(buyer.builderId, 'avatar-refund-multi-template').all();
    expect(finallyRevoked.results).toHaveLength(0);

    const finallyUnequipped = await api('/builders/me/avatar', buyer.session());
    expect(finallyUnequipped.body.avatar).toMatchObject({ equippedTemplateId: null, modelUrl: null });
  });

  // #1261: clawBackPurchaseCommission's revocation used to be a separate
  // "is this still backed by another purchase" SELECT, read after the
  // refunded purchase's own owned_avatar_purchases row was deleted but
  // before the owned_avatars DELETE/equip-clear that read's result
  // justified — a non-atomic gap a concurrent grant of a brand-new,
  // unrefunded purchase of the exact same template could land in, between
  // the stale "nothing else backs this" read and the unconditional delete
  // it justified. Hooks env.DB.batch (the same binding object the worker's
  // own fetch handler sees, per vitest-pool-workers) to grant a second,
  // independent purchase of the same template for the same builder at the
  // exact moment the revocation's own cleanup batch runs — simulating a
  // real concurrent purchase landing in that gap — same technique
  // worker/worker-api.test.js's own #932 test uses for a different handler.
  it('does not revoke ownership (or clear equip) when a second purchase of the same template is granted concurrently with a refund of the first', async () => {
    const seller = await signupBuilder('avatar-refund-concurrent-grant-seller');
    const buyer = await signupBuilder('avatar-refund-concurrent-grant-buyer');
    await createGreenbeltLandlet('avatar-refund-concurrent-grant-landlet');
    await claim('avatar-refund-concurrent-grant-landlet', seller);
    await createAvatarTemplate('avatar-refund-concurrent-grant-template');
    await placeInstance('avatar-refund-concurrent-grant-instance-1', 'avatar-refund-concurrent-grant-landlet', 'avatar-refund-concurrent-grant-template', seller);
    await placeInstance('avatar-refund-concurrent-grant-instance-2', 'avatar-refund-concurrent-grant-landlet', 'avatar-refund-concurrent-grant-template', seller);

    const firstPurchase = await purchase('avatar-refund-concurrent-grant-instance-1', buyer);
    expect(firstPurchase.response.status).toBe(201);

    const equipped = await api('/builders/me/avatar', buyer.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-refund-concurrent-grant-template' }),
    }));
    expect(equipped.response.status).toBe(200);

    const originalBatch = env.DB.batch.bind(env.DB);
    const originalPrepare = env.DB.prepare.bind(env.DB);
    const taggedBound = new WeakSet();
    let armed = true;
    env.DB.prepare = (sql) => {
      const stmt = originalPrepare(sql);
      if (sql.includes('DELETE FROM owned_avatars WHERE builder_id = ? AND template_id = ?')) {
        const originalBind = stmt.bind.bind(stmt);
        return {
          bind: (...bindArgs) => {
            const bound = originalBind(...bindArgs);
            taggedBound.add(bound);
            return bound;
          },
        };
      }
      return stmt;
    };
    let secondPurchase;
    env.DB.batch = async (statements) => {
      if (armed && statements.some((s) => taggedBound.has(s))) {
        armed = false;
        // The concurrent purchase must actually commit before the
        // revocation batch runs, not just be fired -- awaiting it first
        // here (rather than firing it unawaited alongside the real batch)
        // is what makes this deterministic instead of a coin flip on which
        // write lands first, same reasoning #932's own test gives for its
        // own await. A real purchase through the ordinary endpoint (not a
        // hand-built row) so it goes through the exact same grant path
        // (ownedAvatarStatements) any other buyer's concurrent purchase
        // would.
        secondPurchase = await purchaseRaced('avatar-refund-concurrent-grant-instance-2', buyer);
      }
      return originalBatch(statements);
    };
    let refunded;
    try {
      refunded = await api(`/purchases/${firstPurchase.body.purchase.purchaseId}/refund`, adminSession({ method: 'POST' }));
    } finally {
      env.DB.prepare = originalPrepare;
      env.DB.batch = originalBatch;
    }
    expect(refunded.response.status).toBe(200);
    expect(secondPurchase?.response.status).toBe(201);

    // The second purchase is unrefunded and genuinely backs the same
    // ownership -- it must survive the first purchase's refund regardless
    // of the race, not get silently wiped by the first purchase's own
    // now-stale "nothing else backs this" conclusion.
    const stillOwned = await env.DB.prepare(
      'SELECT * FROM owned_avatars WHERE builder_id = ? AND template_id = ?',
    ).bind(buyer.builderId, 'avatar-refund-concurrent-grant-template').all();
    expect(stillOwned.results).toHaveLength(1);

    const stillEquipped = await api('/builders/me/avatar', buyer.session());
    expect(stillEquipped.body.avatar.equippedTemplateId).toBe('avatar-refund-concurrent-grant-template');
  });

  // #801: revocation used to be gated on the template's *live* category
  // instead of the purchase-time-locked owned_avatars row — a seller
  // changing category away from 'avatar' between purchase and refund
  // silently skipped revocation entirely, letting the buyer keep the item
  // (and their refund) forever.
  it('still revokes ownership on refund even if the template\'s category was changed away from avatar first', async () => {
    const seller = await signupBuilder('avatar-refund-recat-seller');
    const buyer = await signupBuilder('avatar-refund-recat-buyer');
    await createGreenbeltLandlet('avatar-refund-recat-landlet');
    await claim('avatar-refund-recat-landlet', seller);
    await createAvatarTemplate('avatar-refund-recat-template');
    await placeInstance('avatar-refund-recat-instance', 'avatar-refund-recat-landlet', 'avatar-refund-recat-template', seller);

    const purchased = await purchase('avatar-refund-recat-instance', buyer);
    expect(purchased.response.status).toBe(201);
    const { purchaseId } = purchased.body.purchase;

    const equipped = await api('/builders/me/avatar', buyer.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-refund-recat-template' }),
    }));
    expect(equipped.response.status).toBe(200);

    // The template has no sellerId (createAvatarTemplate's own default),
    // so this PATCH is reachable unauthenticated too — same as the real
    // exploit path (a seller who has since deleted their account).
    const recategorized = await api('/catalog/avatar-refund-recat-template', {
      method: 'PATCH', body: JSON.stringify({ category: 'furniture' }),
    });
    expect(recategorized.response.status).toBe(200);
    expect(recategorized.body.template.category).toBe('furniture');

    const refunded = await api(`/purchases/${purchaseId}/refund`, adminSession({ method: 'POST' }));
    expect(refunded.response.status).toBe(200);

    const owned = await env.DB.prepare(
      'SELECT * FROM owned_avatars WHERE builder_id = ? AND template_id = ?',
    ).bind(buyer.builderId, 'avatar-refund-recat-template').all();
    expect(owned.results).toHaveLength(0);

    const got = await api('/builders/me/avatar', buyer.session());
    expect(got.body.avatar).toMatchObject({ equippedTemplateId: null, modelUrl: null });
  });

  it('leaves a different builder\'s own equipped grant of the same template untouched', async () => {
    const seller = await signupBuilder('avatar-refund-scope-seller');
    const buyerA = await signupBuilder('avatar-refund-scope-buyer-a');
    const buyerB = await signupBuilder('avatar-refund-scope-buyer-b');
    await createGreenbeltLandlet('avatar-refund-scope-landlet');
    await claim('avatar-refund-scope-landlet', seller);
    await createAvatarTemplate('avatar-refund-scope-template');
    await placeInstance('avatar-refund-scope-instance-a', 'avatar-refund-scope-landlet', 'avatar-refund-scope-template', seller);
    await placeInstance('avatar-refund-scope-instance-b', 'avatar-refund-scope-landlet', 'avatar-refund-scope-template', seller);

    const purchasedA = await purchase('avatar-refund-scope-instance-a', buyerA);
    const { purchaseId: purchaseIdA } = purchasedA.body.purchase;
    await purchase('avatar-refund-scope-instance-b', buyerB);

    await api('/builders/me/avatar', buyerA.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-refund-scope-template' }),
    }));
    await api('/builders/me/avatar', buyerB.session({
      method: 'PUT', body: JSON.stringify({ templateId: 'avatar-refund-scope-template' }),
    }));

    await api(`/purchases/${purchaseIdA}/refund`, adminSession({ method: 'POST' }));

    const gotA = await api('/builders/me/avatar', buyerA.session());
    expect(gotA.body.avatar).toMatchObject({ equippedTemplateId: null, modelUrl: null });
    const gotB = await api('/builders/me/avatar', buyerB.session());
    expect(gotB.body.avatar.equippedTemplateId).toBe('avatar-refund-scope-template');

    const buyerBStillOwns = await env.DB.prepare(
      'SELECT * FROM owned_avatars WHERE builder_id = ? AND template_id = ?',
    ).bind(buyerB.builderId, 'avatar-refund-scope-template').all();
    expect(buyerBStillOwns.results).toHaveLength(1);
  });

  it('refunds an ordinary (non-avatar) purchase without touching owned_avatars at all', async () => {
    const seller = await signupBuilder('avatar-refund-ordinary-seller');
    await createGreenbeltLandlet('avatar-refund-ordinary-landlet');
    await claim('avatar-refund-ordinary-landlet', seller);
    const created = await api('/catalog', {
      method: 'POST',
      body: JSON.stringify({
        templateId: 'avatar-refund-ordinary-template', name: 'Plain product', color: '#222222',
        dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 500,
      }),
    });
    expect(created.response.status).toBe(201);
    await placeInstance('avatar-refund-ordinary-instance', 'avatar-refund-ordinary-landlet', 'avatar-refund-ordinary-template', seller);
    const purchased = await purchase('avatar-refund-ordinary-instance', seller);
    const { purchaseId } = purchased.body.purchase;

    const refunded = await api(`/purchases/${purchaseId}/refund`, adminSession({ method: 'POST' }));
    expect(refunded.response.status).toBe(200);
  });

  // #1529: idx_owned_avatars_purchase_id (#1016) was dropped once
  // migrations/0094's owned_avatar_purchases side table took over every
  // query that used to filter owned_avatars by purchase_id -- nothing left
  // in the app does, so re-adding it would just be dead weight on every
  // write again.
  it('does not re-add a dead index on owned_avatars.purchase_id', async () => {
    const indexes = (await env.DB.prepare('PRAGMA index_list(owned_avatars)').all()).results;
    expect(indexes.some((idx) => idx.name === 'idx_owned_avatars_purchase_id')).toBe(false);
  });
});

// #3279 (owner decision, 2026-11-08; supersedes #1291): a seller removing an
// avatar/animation product that shoppers own DELISTS it. Owners keep it
// unchanged -- owned, equipped, model served -- and are told nothing. Only a
// product nobody owns is hard-deleted.
async function ownAvatar(builder, templateId) {
  await env.DB.prepare(
    'INSERT INTO owned_avatars (builder_id, template_id, purchased_at) VALUES (?, ?, ?)',
  ).bind(builder.builderId, templateId, '2026-11-02T00:00:00Z').run();
}

describe('Deleting an owned/equipped avatar template delists it (#3279)', () => {
  it('keeps ownership and the equipped avatar, tells nobody, and hides the listing', async () => {
    await createAvatarTemplate('avatar-delist-template');
    const equipper = await signupBuilder('avatar-delist-equipper');
    const owner = await signupBuilder('avatar-delist-owner');
    await ownAvatar(equipper, 'avatar-delist-template');
    await ownAvatar(owner, 'avatar-delist-template');
    await env.DB.prepare(
      'UPDATE builders SET equipped_avatar_template_id = ? WHERE builder_id = ?',
    ).bind('avatar-delist-template', equipper.builderId).run();

    const deleted = await api('/catalog/avatar-delist-template', { method: 'DELETE' });
    expect(deleted.response.status).toBe(200);
    expect(deleted.body).toEqual({ deleted: true, delisted: true });

    const row = await env.DB.prepare(
      'SELECT equipped_avatar_template_id AS e FROM builders WHERE builder_id = ?',
    ).bind(equipper.builderId).first();
    expect(row.e).toBe('avatar-delist-template');
    const kept = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM owned_avatars WHERE template_id = ?',
    ).bind('avatar-delist-template').first();
    expect(kept.n).toBe(2);

    const equipperNotices = await api('/notifications', equipper.session());
    expect(equipperNotices.body.notifications).toHaveLength(0);
    const ownerNotices = await api('/notifications', owner.session());
    expect(ownerNotices.body.notifications).toHaveLength(0);

    // The owner's own view still shows it, equipped and with its model.
    await env.DB.prepare('UPDATE catalog_templates SET model_url = ? WHERE template_id = ?')
      .bind('/uploads/avatar-delist-template.glb', 'avatar-delist-template').run();
    const mine = await api('/builders/me/avatar', equipper.session());
    expect(mine.body.avatar).toMatchObject({
      equippedTemplateId: 'avatar-delist-template', modelUrl: '/uploads/avatar-delist-template.glb',
    });

    // Gone from browsing, and a second delete reads as already gone.
    const browse = await api('/catalog?limit=100');
    expect(browse.body.templates.some((t) => t.templateId === 'avatar-delist-template')).toBe(false);
    const again = await api('/catalog/avatar-delist-template', { method: 'DELETE' });
    expect(again.response.status).toBe(404);
    const edit = await api('/catalog/avatar-delist-template', {
      method: 'PATCH', body: JSON.stringify({ name: 'Renamed' }),
    });
    expect(edit.response.status).toBe(404);
  });

  // #4887 (found walking #4749): buyers buy from a placed listing, so a bought product is nearly always still placed on a
  // builder's lándlet, which its seller cannot change. That used to refuse the removal ("remove every placed instance of it
  // first"); delisting touches no row anything points at, so it goes through, and a never-bought one stays refused.
  it('delists an owned avatar that is still placed on a builder\'s lándlet, and still refuses a placed one nobody owns', async () => {
    await createGreenbeltLandlet('avatar-delist-placed-landlet');
    const host = await signupBuilder('avatar-delist-placed-host');
    await claim('avatar-delist-placed-landlet', host);
    await createAvatarTemplate('avatar-delist-placed-owned');
    await createAvatarTemplate('avatar-delist-placed-unowned');
    for (const templateId of ['avatar-delist-placed-owned', 'avatar-delist-placed-unowned']) {
      const placed = await api('/instances', host.session({ method: 'POST', body: JSON.stringify({
        instanceId: `${templateId}-inst`, landletId: 'avatar-delist-placed-landlet', templateId, x: 1, y: 1, z: 0,
      }) }));
      expect(placed.response.status, JSON.stringify(placed.body)).toBe(201);
    }
    const owner = await signupBuilder('avatar-delist-placed-owner');
    await ownAvatar(owner, 'avatar-delist-placed-owned');

    const delisted = await api('/catalog/avatar-delist-placed-owned', { method: 'DELETE' });
    expect(delisted.response.status, JSON.stringify(delisted.body)).toBe(200);
    expect(delisted.body).toEqual({ deleted: true, delisted: true });
    const stillThere = await env.DB.prepare('SELECT delisted_at FROM catalog_templates WHERE template_id = ?').bind('avatar-delist-placed-owned').first();
    expect(stillThere.delisted_at).toBeTruthy();
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM placed_instances WHERE template_id = ?').bind('avatar-delist-placed-owned').first()).n).toBe(1);

    const refused = await api('/catalog/avatar-delist-placed-unowned', { method: 'DELETE' });
    expect(refused.response.status).toBe(409);
    expect(refused.body.error).toMatch(/still placed on a lándlet/);
  });

  it('still hard-deletes an avatar nobody owns', async () => {
    await createAvatarTemplate('avatar-unowned-delete-template');
    const deleted = await api('/catalog/avatar-unowned-delete-template', { method: 'DELETE' });
    expect(deleted.response.status).toBe(200);
    expect(deleted.body).toEqual({ deleted: true, delisted: false });
    const row = await env.DB.prepare(
      'SELECT 1 AS x FROM catalog_templates WHERE template_id = ?',
    ).bind('avatar-unowned-delete-template').first();
    expect(row).toBeNull();
  });

  it('delists the owned ones and deletes the rest of a batch, naming both', async () => {
    await createAvatarTemplate('avatar-batch-owned-template');
    await createAvatarTemplate('avatar-batch-unowned-template');
    const owner = await signupBuilder('avatar-batch-owner');
    await ownAvatar(owner, 'avatar-batch-owned-template');

    const deleted = await api('/catalog/batch', {
      method: 'DELETE',
      body: JSON.stringify({ templateIds: ['avatar-batch-owned-template', 'avatar-batch-unowned-template'] }),
    });
    expect(deleted.response.status).toBe(200);
    expect(deleted.body.deletedTemplateIds).toEqual(['avatar-batch-owned-template', 'avatar-batch-unowned-template']);
    expect(deleted.body.delistedTemplateIds).toEqual(['avatar-batch-owned-template']);
    const rows = await env.DB.prepare(
      "SELECT template_id, delisted_at FROM catalog_templates WHERE template_id LIKE 'avatar-batch-%'",
    ).all();
    expect(rows.results.map((r) => r.template_id)).toEqual(['avatar-batch-owned-template']);
    expect(rows.results[0].delisted_at).not.toBeNull();
  });

  it('a delisted template can no longer be bought', async () => {
    await createAvatarTemplate('avatar-delist-purchase-template');
    const landletId = 'avatar-delist-purchase-landlet';
    await createGreenbeltLandlet(landletId);
    const host = await signupBuilder('avatar-delist-purchase-host');
    await claim(landletId, host);
    await placeInstance('avatar-delist-purchase-instance', landletId, 'avatar-delist-purchase-template', host);
    await env.DB.prepare(
      "UPDATE catalog_templates SET delisted_at = '2026-11-08T00:00:00Z' WHERE template_id = ?",
    ).bind('avatar-delist-purchase-template').run();
    const buyer = await signupBuilder('avatar-delist-purchase-buyer');
    const bought = await purchase('avatar-delist-purchase-instance', buyer);
    expect(bought.response.status).toBe(400);
    expect(bought.body.error).toContain('no longer for sale');
    expect(bought.body.code).toBe('not_for_sale'); // #3948
  });
});
