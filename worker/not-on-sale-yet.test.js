// #5160 (owner revised): a priced product whose seller has no complete payout account is "not on sale yet": saved, left out
// of the catalog list a builder or shopper reads, and back by itself when the payout account is complete. Its seller still
// sees it; a free product, and an admin seller's product, are never off sale. Products are made with the rule off (as the
// fixtures do), then it is turned on to read.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupSeller, signupAdmin, signupBuilder, createGreenbeltLandletAs } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
afterEach(() => { env.PAYOUTS_REQUIRED_TO_CHARGE = 'false'; });

function create(seller, templateId, priceCents) {
  return api('/catalog', seller.session({
    method: 'POST',
    body: JSON.stringify({ templateId, sellerId: seller.sellerId, name: `Sale ${templateId}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents }),
  }));
}
async function ids(init) {
  const { body } = await api('/catalog?limit=100', init);
  return body.templates.map((t) => t.templateId);
}

describe('not on sale yet (#5160)', () => {
  it('hides a priced product of an unpaid seller from everyone but its seller, and shows it again once payouts are complete', async () => {
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'false';
    const seller = await signupSeller('notonsale1');
    const other = await signupSeller('notonsale2');
    expect((await create(seller, 'nos-priced', 700)).response.status).toBe(201);
    expect((await create(seller, 'nos-free', 0)).response.status).toBe(201);
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'true';
    const anonymous = await ids();
    expect(anonymous).toContain('nos-free');
    expect(anonymous).not.toContain('nos-priced');
    expect(await ids(other.session())).not.toContain('nos-priced');
    expect(await ids(seller.session())).toContain('nos-priced');
    // The seller's own copy of the list marks it, so My products can say so; a free product is never marked.
    const own = (await api('/catalog?limit=100', seller.session())).body.templates;
    expect(own.find((t) => t.templateId === 'nos-priced').notOnSale).toBe(true);
    expect(own.find((t) => t.templateId === 'nos-free').notOnSale).toBeUndefined();
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_nos', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
    expect(await ids()).toContain('nos-priced');
    const paid = (await api('/catalog?limit=100', seller.session())).body.templates;
    expect(paid.find((t) => t.templateId === 'nos-priced').notOnSale).toBeUndefined();
  });

  it('never hides an admin seller\'s product, and does nothing while the rule is off', async () => {
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'false';
    const admin = await signupAdmin('notonsaleadm');
    const unpaid = await signupSeller('notonsale3');
    await create(unpaid, 'nos-off', 300);
    const made = await create(admin, 'nos-admin', 300);
    expect(made.response.status).toBe(201);
    expect(await ids()).toContain('nos-off');
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'true';
    const seen = await ids();
    expect(seen).toContain('nos-admin');
    expect(seen).not.toContain('nos-off');
  });
  it('carries a not-on-sale product a builder has placed, flagged, in that builder\'s own list only, so Build can draw a ghost', async () => {
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'false';
    const admin = await signupAdmin('nosghostadmin');
    const seller = await signupSeller('nosghostseller');
    const builder = await signupBuilder('nosghostbuilder');
    const other = await signupBuilder('nosghostother');
    expect((await create(seller, 'nos-ghost', 900)).response.status).toBe(201);
    const made = await createGreenbeltLandletAs(admin.session, 'nos-ghost-landlet', { x: 90000, y: 90000 });
    expect(made.response.status).toBe(201);
    expect((await api('/landlets/nos-ghost-landlet/claim', builder.session({ method: 'POST' }))).response.status).toBe(200);
    const placed = await api('/instances', builder.session({
      method: 'POST', body: JSON.stringify({ instanceId: 'nos-ghost-i', landletId: 'nos-ghost-landlet', templateId: 'nos-ghost', x: 0, y: 0 }),
    }));
    expect(placed.response.status).toBe(201);
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'true';
    const mine = (await api('/catalog?limit=100', builder.session())).body;
    const ghost = mine.templates.find((t) => t.templateId === 'nos-ghost');
    expect(ghost?.notOnSale).toBe(true);
    expect(mine.templates.filter((t) => t.templateId === 'nos-ghost')).toHaveLength(1);
    expect(await ids(other.session())).not.toContain('nos-ghost');
    expect(await ids()).not.toContain('nos-ghost');
    // Back to a normal product once the seller's payouts are complete.
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ghost', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
    const after = (await api('/catalog?limit=100', builder.session())).body.templates.find((t) => t.templateId === 'nos-ghost');
    expect(after.notOnSale).toBeUndefined();
  });
  it('counts a product priced 0 whose shipping costs something as priced (#5829): not on sale for an unpaid seller, and a free one stays on sale', async () => {
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'false';
    const seller = await signupSeller('nosship1');
    for (const id of ['nos-ship-cost', 'nos-ship-region', 'nos-ship-zero', 'nos-ship-digital', 'nos-ship-plain']) {
      expect((await create(seller, id, 0)).response.status).toBe(201);
    }
    const setMetadata = (id, metadata) => env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?').bind(JSON.stringify(metadata), id).run();
    await setMetadata('nos-ship-cost', { shippingZones: ['us'], shippingZoneCosts: { us: 500 } });
    await setMetadata('nos-ship-region', { shippingZones: ['us'], shippingUsRegionCosts: { west: 900 } });
    await setMetadata('nos-ship-zero', { shippingZones: ['us'], shippingZoneCosts: { us: 0 } });
    await setMetadata('nos-ship-digital', { digitalGoodDisclaimer: 'x', shippingZoneCosts: { us: 500 } });
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'true';
    // Costs are not charged while the switch is off, so nothing changes for any of them.
    env.SHIPPING_COSTS_ENABLED = 'false';
    expect(await ids()).toEqual(expect.arrayContaining(['nos-ship-cost', 'nos-ship-region', 'nos-ship-zero', 'nos-ship-digital', 'nos-ship-plain']));
    env.SHIPPING_COSTS_ENABLED = 'true';
    try {
      const anonymous = await ids();
      expect(anonymous).not.toContain('nos-ship-cost');
      expect(anonymous).not.toContain('nos-ship-region');
      expect(anonymous).toEqual(expect.arrayContaining(['nos-ship-zero', 'nos-ship-digital', 'nos-ship-plain']));
      // Its own seller still sees it, marked, and the same list marks only those.
      const own = (await api('/catalog?limit=100', seller.session())).body.templates;
      expect(own.find((t) => t.templateId === 'nos-ship-cost').notOnSale).toBe(true);
      expect(own.find((t) => t.templateId === 'nos-ship-region').notOnSale).toBe(true);
      for (const id of ['nos-ship-zero', 'nos-ship-digital', 'nos-ship-plain']) expect(own.find((t) => t.templateId === id).notOnSale).toBeUndefined();
      // On sale again once payouts are complete.
      await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_nosship', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
      expect(await ids()).toContain('nos-ship-cost');
    } finally {
      env.SHIPPING_COSTS_ENABLED = 'false';
    }
  });
});
