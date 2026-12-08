// #5160: charging needs payouts, giving away does not. A seller without a complete payout account cannot save a product with
// a price above 0 (new, or changed from free), by any of the three write paths; a free product, an unchanged price and an
// admin are never refused. The refusal carries a code the client turns into one sentence. The vitest bindings pin the rule off
// for the many fixtures that price products for unpaid sellers, so this file turns it on.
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

describe('charging needs payouts (#5160)', () => {
  it('refuses a priced product from a seller without a complete payout account, with the code, and saves nothing', async () => {
    const seller = await signupSeller('payoutsunpaid1');
    const refused = await create(seller, 'payouts-priced-new', 500);
    expect(refused.response.status).toBe(403);
    expect(refused.body.code).toBe('payouts_required_to_charge');
    const row = await env.DB.prepare('SELECT 1 FROM catalog_templates WHERE template_id = ?').bind('payouts-priced-new').first();
    expect(row).toBeNull();
  });

  it('lets the same seller add a free product, and then refuses changing it to a price', async () => {
    const seller = await signupSeller('payoutsunpaid2');
    expect((await create(seller, 'payouts-free', 0)).response.status).toBe(201);
    const refused = await patch(seller, 'payouts-free', { priceCents: 300 });
    expect(refused.response.status).toBe(403);
    expect(refused.body.code).toBe('payouts_required_to_charge');
    const stored = await env.DB.prepare('SELECT price_cents FROM catalog_templates WHERE template_id = ?').bind('payouts-free').first();
    expect(stored.price_cents).toBe(0);
  });

  it('refuses a priced listing of another seller\'s product from a seller without payouts, and lets a free one through', async () => {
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
    const refused = await attach(100);
    expect(refused.response.status).toBe(403);
    expect(refused.body.code).toBe('payouts_required_to_charge');
    expect((await attach(0)).response.status).toBe(201);
  });

  it('refuses a priced template in a seller\'s batch the same way', async () => {
    const seller = await signupSeller('payoutsbatch1');
    const body = (priceCents) => JSON.stringify({ templates: [{ templateId: 'payouts-batch-one', sellerId: seller.sellerId, name: 'Batch one', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents }] });
    const refused = await api('/catalog/batch', seller.session({ method: 'POST', body: body(400) }));
    expect(refused.response.status).toBe(403);
    expect(refused.body.code).toBe('payouts_required_to_charge');
    expect((await api('/catalog/batch', seller.session({ method: 'POST', body: body(0) }))).response.status).toBe(201);
  });

  it('allows a priced product once payouts are complete, and changing its other fields never needs them again', async () => {
    const seller = await signupSeller('payoutspaid1');
    await completePayouts(seller);
    expect((await create(seller, 'payouts-paid-priced', 800)).response.status).toBe(201);
    expect((await patch(seller, 'payouts-paid-priced', { priceCents: 900 })).response.status).toBe(200);
  });

  it('does not block an edit that leaves an existing price alone (a seller whose account later stopped being complete)', async () => {
    const seller = await signupSeller('payoutslapsed1');
    await completePayouts(seller);
    await create(seller, 'payouts-lapsed', 700);
    await env.DB.prepare("UPDATE sellers SET stripe_onboarding_status = 'restricted' WHERE seller_id = ?").bind(seller.sellerId).run();
    const renamed = await patch(seller, 'payouts-lapsed', { name: 'Renamed while restricted' });
    expect(renamed.response.status).toBe(200);
    const same = await patch(seller, 'payouts-lapsed', { priceCents: 700 });
    expect(same.response.status).toBe(200);
    const changed = await patch(seller, 'payouts-lapsed', { priceCents: 750 });
    expect(changed.body.code).toBe('payouts_required_to_charge');
  });

  it('exempts an admin seller, as the purchase path does', async () => {
    const admin = await signupAdmin('payoutsadmin1');
    const me = await api('/sellers/me', admin.session());
    const seller = { sellerId: me.body.seller.sellerId, session: admin.session };
    expect((await create(seller, 'payouts-admin-priced', 500)).response.status).toBe(201);
  });

  it('is off when PAYOUTS_REQUIRED_TO_CHARGE is the string false (the fixtures of the other suites)', async () => {
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'false';
    const seller = await signupSeller('payoutsunpaid4');
    expect((await create(seller, 'payouts-switch-off', 500)).response.status).toBe(201);
  });

  it('tells the price step whether payouts are needed to charge, by the same rule', async () => {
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
