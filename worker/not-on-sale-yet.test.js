// #5160 (owner revised): a priced product whose seller has no complete payout account is "not on sale yet": saved, left out
// of the catalog list a builder or shopper reads, and back by itself when the payout account is complete. Its seller still
// sees it; a free product, and an admin seller's product, are never off sale. Products are made with the rule off (as the
// fixtures do), then it is turned on to read.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupSeller, signupAdmin } from './test-helpers.js';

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
});
