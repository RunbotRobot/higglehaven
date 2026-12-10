// #5160 (owner revised, 2026-12-08): a seller may add and price products at any time. No save route refuses a price; a priced
// product whose seller has no complete payout account is saved and "not on sale yet" (hidden from what others read, listed for its
// own seller flagged notOnSale), and it is on sale by itself the moment payouts are complete. The vitest bindings pin the rule off
// for the many fixtures that price products for unpaid sellers, so this file turns it on. worker/not-on-sale-yet.test.js owns the
// reads; this one owns that saving is never refused.
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, glbFile, signupSeller, signupAdmin } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(() => { env.PAYOUTS_REQUIRED_TO_CHARGE = 'true'; });
afterEach(() => { env.PAYOUTS_REQUIRED_TO_CHARGE = 'false'; });

async function completePayouts(seller) {
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(`acct_${seller.sellerId}`, new Date().toISOString(), seller.sellerId).run();
}

function create(seller, templateId, priceCents) {
  return api('/catalog', seller.session({
    method: 'POST',
    body: JSON.stringify({
      templateId, sellerId: seller.sellerId, name: `Payouts ${templateId}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents,
    }),
  }));
}
const patch = (seller, templateId, body) => api(`/catalog/${templateId}`, seller.session({ method: 'PATCH', body: JSON.stringify(body) }));
async function listed(init) {
  const { body } = await api('/catalog?limit=100', init);
  return body.templates.map((t) => t.templateId);
}

describe('saving a price is never refused for want of payouts (#5160)', () => {
  it('saves a priced product from a seller without payouts; it is not on sale yet, and on sale by itself once payouts are complete', async () => {
    const seller = await signupSeller('payoutsunpaid1');
    const other = await signupSeller('payoutsother1');
    const made = await create(seller, 'payouts-priced-new', 500);
    expect(made.response.status).toBe(201);
    const row = await env.DB.prepare('SELECT price_cents FROM catalog_templates WHERE template_id = ?').bind('payouts-priced-new').first();
    expect(row.price_cents).toBe(500);
    expect(await listed(other.session())).not.toContain('payouts-priced-new');
    expect(await listed(seller.session())).toContain('payouts-priced-new');
    // the single read by id is hidden the same way: a stranger (with or without a session) gets the 404 of a product that does not exist
    expect((await api('/catalog/payouts-priced-new')).response.status).toBe(404);
    expect((await api('/catalog/payouts-priced-new', other.session())).response.status).toBe(404);
    expect((await api('/catalog/payouts-priced-new', seller.session())).response.status).toBe(200);
    await completePayouts(seller);
    expect(await listed(other.session())).toContain('payouts-priced-new');
    expect((await api('/catalog/payouts-priced-new', other.session())).response.status).toBe(200);
  });

  it('lets a seller change a free product to a price and back, with no refusal', async () => {
    const seller = await signupSeller('payoutsunpaid2');
    expect((await create(seller, 'payouts-free', 0)).response.status).toBe(201);
    expect((await patch(seller, 'payouts-free', { priceCents: 300 })).response.status).toBe(200);
    expect((await patch(seller, 'payouts-free', { priceCents: 0 })).response.status).toBe(200);
  });

  it('saves a priced listing of another seller\'s product from a seller without payouts', async () => {
    const maker = await signupSeller('payoutsmaker1');
    await completePayouts(maker);
    const form = new FormData();
    form.set('file', glbFile({ json: '{"payoutsToCharge":"listing"}' }));
    const uploaded = await (await SELF.fetch('https://higglehaven.test/api/models', { method: 'POST', body: form })).json();
    const made = await api('/catalog', maker.session({
      method: 'POST',
      body: JSON.stringify({
        templateId: 'payouts-listing-product', sellerId: maker.sellerId, name: 'Payouts listing', category: 'furniture', color: '#123456',
        dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 500, modelUrl: uploaded.modelUrl,
      }),
    }));
    expect(made.response.status).toBe(201);
    const other = await signupSeller('payoutsunpaid3');
    const attach = (priceCents) => api('/catalog/listings', other.session({ method: 'POST', body: JSON.stringify({ productId: 'payouts-listing-product', priceCents }) }));
    expect((await attach(100)).response.status).toBe(201);
  });

  it('saves a priced template in a seller\'s batch', async () => {
    const seller = await signupSeller('payoutsbatch1');
    const body = JSON.stringify({ templates: [{ templateId: 'payouts-batch-one', sellerId: seller.sellerId, name: 'Batch one', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 400 }] });
    expect((await api('/catalog/batch', seller.session({ method: 'POST', body }))).response.status).toBe(201);
  });

  it('never hides an admin seller\'s product, as the purchase path exempts an admin', async () => {
    const admin = await signupAdmin('payoutsadmin1');
    const me = await api('/sellers/me', admin.session());
    const seller = { sellerId: me.body.seller.sellerId, session: admin.session };
    expect((await create(seller, 'payouts-admin-priced', 500)).response.status).toBe(201);
    expect(await listed()).toContain('payouts-admin-priced');
  });

  it('tells the price step whether the product will be not on sale yet, by the same rule', async () => {
    const seller = await signupSeller('payoutsunpaid5');
    const unpaid = await api('/sellers/me/payouts', seller.session());
    expect(unpaid.body.payoutsNeededToCharge).toBe(true);
    await completePayouts(seller);
    expect((await api('/sellers/me/payouts', seller.session())).body.payoutsNeededToCharge).toBe(false);
    const admin = await signupAdmin('payoutsadmin2');
    expect((await api('/sellers/me/payouts', admin.session())).body.payoutsNeededToCharge).toBe(false);
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'false';
    const other = await signupSeller('payoutsunpaid6');
    expect((await api('/sellers/me/payouts', other.session())).body.payoutsNeededToCharge).toBe(false);
  });
});
