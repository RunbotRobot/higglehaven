// #5638 (part of #5135): a product removed after a confirmed counterfeit flag comes off shoppers' tabs before anybody is charged for it.
// Through the real routes: a shopper buys on a tab (POST /instances/:id/purchase { payOnTab }), a second account flags the listing, an admin
// approves the flag. Own file (own D1 and worker isolate).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller } from './test-helpers.js';
import { dropTemplatesFromTabs, tabLineRemovedMessage } from './lib/tab-remove.js';

let seller;
let host;
let admin;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('trm-admin');
  seller = await signupSeller('trm-seller');
  host = await signupAdmin('trm-host');
  landletId = 'trm-landlet';
  expect((await api('/landlets', admin.session({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_trm', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

afterEach(() => { env.TAB_PURCHASES_ENABLED = undefined; env.STRIPE_SECRET_KEY = undefined; });

// Each test has its own seller: an approved flag is a strike, and a seller struck twice is suspended.
async function newSeller(label) {
  const made = await signupSeller(label);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(`acct_${label}`, new Date().toISOString(), made.sellerId).run();
  return made;
}
async function product(tag, priceCents, category = 'avatar') {
  const templateId = `trm-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `trm-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return { instanceId, templateId };
}
// A shopper with a card saved and agreed for a tab (the rows the card step leaves).
async function shopper(label) {
  const account = await signupAdmin(label);
  const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(account.builderId).first();
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT INTO tab_cards (user_id, stripe_customer_id, payment_method_id, card_brand, card_last4, agreed_at, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(userId, `cus_${crypto.randomUUID()}`, 'pm_x', 'visa', '4242', now, now).run();
  return { ...account, userId };
}
async function putOnTab(who, item) {
  env.TAB_PURCHASES_ENABLED = 'true';
  env.STRIPE_SECRET_KEY = 'test-stripe-key'; // the seller takes cards, so a tabbed buy is recognised as one
  const bought = await api(`/instances/${item.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
  env.STRIPE_SECRET_KEY = undefined;
  expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
  return bought.body.tab.tabId;
}
async function approveFlag(templateId) {
  const flagger = await signupBuilder(`trm-flagger-${templateId.slice(-8)}`);
  await api(`/catalog/${templateId}/flags`, flagger.session({ method: 'POST', body: JSON.stringify({}) }));
  const resolved = await api(`/catalog/${templateId}/flags/resolve`, admin.session({ method: 'POST', body: JSON.stringify({ action: 'approve' }) }));
  expect(resolved.response.status, JSON.stringify(resolved.body)).toBe(200);
}
const tabOf = (tabId) => env.DB.prepare('SELECT state, amount_cents, written_off_at FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first();
const linesOf = (tabId) => env.DB.prepare('SELECT product_name FROM purchase_tab_lines WHERE tab_id = ? ORDER BY created_at').bind(tabId).all().then((r) => r.results.map((l) => l.product_name));
const owns = (who, templateId) => env.DB.prepare('SELECT COUNT(*) AS n FROM owned_avatars WHERE builder_id = ? AND template_id = ?').bind(who.builderId, templateId).first().then((r) => r.n);
const notices = (who) => env.DB.prepare('SELECT message FROM notifications WHERE builder_id = ? ORDER BY created_at').bind(who.builderId).all().then((r) => r.results.map((n) => n.message));

describe('A removed product comes off shoppers\' tabs (#5638)', () => {
  it('approving a counterfeit flag takes the product off an open tab: less is owed, the product is no longer theirs, and they are told', async () => {
    seller = await newSeller('trm-s1');
    const fake = await product('fake', 30);
    const kept = await product('kept', 15);
    const who = await shopper('trm-open');
    const tabId = await putOnTab(who, fake);
    await putOnTab(who, kept);
    expect(await tabOf(tabId)).toMatchObject({ state: 'open', amount_cents: 45 });
    expect(await owns(who, fake.templateId)).toBe(1);

    await approveFlag(fake.templateId);

    expect(await tabOf(tabId)).toMatchObject({ state: 'open', amount_cents: 15 });
    expect(await linesOf(tabId)).toEqual(['Thing kept']);
    expect(await owns(who, fake.templateId)).toBe(0);
    expect(await owns(who, kept.templateId)).toBe(1);
    expect(await notices(who)).toContain(tabLineRemovedMessage('Thing fake', 30));
    const log = await env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'tab_lines_removed' AND target_id = ?").bind(fake.templateId).first();
    expect(JSON.parse(log.detail_json)).toMatchObject({ lines: 1, cents: 30, tabsClosed: 0 });
  });

  it('a tab left owing nothing is closed, and the shopper can open a tab again', async () => {
    seller = await newSeller('trm-s2');
    const fake = await product('only', 30);
    const who = await shopper('trm-only');
    const tabId = await putOnTab(who, fake);
    await approveFlag(fake.templateId);
    const closed = await tabOf(tabId);
    expect(closed).toMatchObject({ state: 'written_off', amount_cents: 0 });
    expect(closed.written_off_at).toBeTruthy();
    const next = await product('next', 20);
    const nextTab = await putOnTab(who, next);
    expect(nextTab).not.toBe(tabId);
    expect(await tabOf(nextTab)).toMatchObject({ state: 'open', amount_cents: 20 });
  });

  it('counts the tax a line carried, wears nothing that is gone, and leaves a failed tab failed while it still owes', async () => {
    seller = await newSeller('trm-s3');
    const fake = await product('taxed', 30);
    const kept = await product('taxed-kept', 10);
    const who = await shopper('trm-taxed');
    const tabId = await putOnTab(who, fake);
    await putOnTab(who, kept);
    // The line was sold with 3 cents of tax, the tab's card has since failed, and the shopper is wearing the product.
    await env.DB.batch([
      env.DB.prepare('UPDATE purchase_tab_lines SET tax_cents = 3 WHERE tab_id = ? AND template_id = ?').bind(tabId, fake.templateId),
      env.DB.prepare("UPDATE purchase_tabs SET amount_cents = 43, state = 'failed' WHERE tab_id = ?").bind(tabId),
      env.DB.prepare('UPDATE builders SET equipped_avatar_template_id = ? WHERE builder_id = ?').bind(fake.templateId, who.builderId),
    ]);
    const out = await dropTemplatesFromTabs(env.DB, [fake.templateId, fake.templateId, null]);
    expect(out).toEqual({ lines: 1, cents: 33, tabsClosed: 0 });
    expect(await tabOf(tabId)).toMatchObject({ state: 'failed', amount_cents: 10 });
    expect((await env.DB.prepare('SELECT equipped_avatar_template_id AS worn FROM builders WHERE builder_id = ?').bind(who.builderId).first()).worn).toBeNull();
    expect(await notices(who)).toContain(tabLineRemovedMessage('Thing taxed', 33));
    // Asked again, there is nothing left to take off.
    expect(await dropTemplatesFromTabs(env.DB, [fake.templateId])).toEqual({ lines: 0, cents: 0, tabsClosed: 0 });
  });

  it('leaves a tab that is being collected alone (its lines are becoming an order), and a product they also bought outright stays theirs', async () => {
    seller = await newSeller('trm-s4');
    const fake = await product('charging', 30);
    const who = await shopper('trm-charging');
    const tabId = await putOnTab(who, fake);
    await env.DB.prepare("UPDATE purchase_tabs SET state = 'charging' WHERE tab_id = ?").bind(tabId).run();
    expect(await dropTemplatesFromTabs(env.DB, [fake.templateId])).toEqual({ lines: 0, cents: 0, tabsClosed: 0 });
    expect(await tabOf(tabId)).toMatchObject({ state: 'charging', amount_cents: 30 });
    expect(await owns(who, fake.templateId)).toBe(1);

    // Back to open, and a real purchase of the same product now stands behind the grant: the line goes, the product stays.
    await env.DB.prepare("UPDATE purchase_tabs SET state = 'open' WHERE tab_id = ?").bind(tabId).run();
    await env.DB.prepare('INSERT INTO owned_avatar_purchases (builder_id, template_id, purchase_id) VALUES (?, ?, ?)').bind(who.builderId, fake.templateId, 'purchase-trm-real').run()
      .catch(async () => {
        // The table ties a purchase id to a real purchase: write the smallest one that stands for "bought outright".
        await env.DB.prepare(`INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, buyer_builder_id, unit_price_cents, quantity, total_cents,
          commission_cents, builder_share_cents, platform_share_cents) VALUES ('purchase-trm-real', ?, ?, NULL, ?, 500, 1, 500, 10, 5, 5)`).bind(fake.instanceId, fake.templateId, who.builderId).run();
        await env.DB.prepare('INSERT INTO owned_avatar_purchases (builder_id, template_id, purchase_id) VALUES (?, ?, ?)').bind(who.builderId, fake.templateId, 'purchase-trm-real').run();
      });
    expect(await dropTemplatesFromTabs(env.DB, [fake.templateId])).toEqual({ lines: 1, cents: 30, tabsClosed: 1 });
    expect(await owns(who, fake.templateId)).toBe(1);
  });
});
