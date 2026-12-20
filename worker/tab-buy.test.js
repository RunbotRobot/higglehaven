// #5135: Buy on a tab: the product is theirs at once, a tab line is written, and nothing else is: no purchase row, no charge, no payment.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';

let seller;
let host;
let landletId;
let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('tb-admin')).session;
  seller = await signupSeller('tb-seller');
  host = await signupAdmin('tb-host');
  landletId = 'tb-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_tb', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

afterEach(() => { env.TAB_PURCHASES_ENABLED = undefined; });

async function product(tag, priceCents, category = 'avatar') {
  const templateId = `tb-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `tb-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return { instanceId, templateId };
}

async function buyer(label, { tab = null, card = true, agreed = true } = {}) {
  const account = await signupAdmin(label);
  const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(account.builderId).first();
  if (tab) await env.DB.prepare('INSERT INTO purchase_tabs (tab_id, user_id, state, amount_cents) VALUES (?, ?, ?, ?)').bind(`tab-${crypto.randomUUID()}`, userId, tab.state, tab.cents).run();
  if (card) {
    const now = new Date().toISOString();
    await env.DB.prepare('INSERT INTO tab_cards (user_id, stripe_customer_id, payment_method_id, card_brand, card_last4, agreed_at, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(userId, `cus_${crypto.randomUUID()}`, 'pm_x', 'visa', '4242', agreed ? now : null, now).run();
  }
  return { ...account, userId };
}

// The seller takes cards, so a normal buy would call Stripe; a buy on a tab must not, and this counts the calls.
async function buy(instanceId, who, body = {}) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const state = { stripeCalls: 0 };
  globalThis.fetch = async (input, init) => {
    if (String(typeof input === 'string' ? input : input.url).includes('stripe.com')) state.stripeCalls += 1;
    return originalFetch(input, init);
  };
  try {
    const out = await api(`/instances/${instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true, ...body }) }));
    return { ...out, state };
  } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}

const count = (sql, ...binds) => env.DB.prepare(sql).bind(...binds).first().then((r) => r.n);

describe('Buy on a tab (#5135)', () => {
  it('answers 404 while tabs are off, and writes nothing', async () => {
    const { instanceId, templateId } = await product('off', 30);
    const who = await buyer('tb-off');
    const out = await buy(instanceId, who);
    expect(out.response.status).toBe(404);
    expect(await count('SELECT COUNT(*) AS n FROM purchase_tab_lines WHERE template_id = ?', templateId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM owned_avatars WHERE template_id = ?', templateId)).toBe(0);
  });

  it('puts a small avatar on the tab, makes it theirs at once, and writes no purchase, no charge and no earnings', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const { instanceId, templateId } = await product('avatar', 30);
    const who = await buyer('tb-avatar');
    const out = await buy(instanceId, who, { idempotencyKey: 'key-1' });
    expect(out.response.status, JSON.stringify(out.body)).toBe(201);
    expect(out.body.tab).toMatchObject({ onTab: true, tabCents: 30, productName: 'Thing avatar' });
    expect(out.state.stripeCalls).toBe(0);
    const line = await env.DB.prepare('SELECT * FROM purchase_tab_lines WHERE tab_id = ?').bind(out.body.tab.tabId).first();
    expect(line).toMatchObject({ amount_cents: 30, template_id: templateId, instance_id: instanceId, buyer_builder_id: who.builderId, seller_id: seller.sellerId, is_avatar_category: 1 });
    const owned = await env.DB.prepare('SELECT * FROM owned_avatars WHERE template_id = ? AND builder_id = ?').bind(templateId, who.builderId).first();
    expect(owned).toBeTruthy();
    expect(owned.purchase_id).toBeNull();
    expect(await count('SELECT COUNT(*) AS n FROM purchases WHERE template_id = ?', templateId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM owned_avatar_purchases WHERE template_id = ?', templateId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM purchase_tabs WHERE user_id = ? AND state = 'open' AND amount_cents = 30", who.userId)).toBe(1);
  });

  it('adds a second product to the same tab while it stays under the minimum', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const first = await product('two-a', 20, 'animation');
    const second = await product('two-b', 25);
    const who = await buyer('tb-two');
    const a = await buy(first.instanceId, who);
    const b = await buy(second.instanceId, who);
    expect(a.response.status).toBe(201);
    expect(b.response.status).toBe(201);
    expect(b.body.tab).toMatchObject({ tabCents: 45, tabId: a.body.tab.tabId });
    expect(await count('SELECT COUNT(*) AS n FROM owned_animations WHERE template_id = ? AND builder_id = ?', first.templateId, who.builderId)).toBe(1);
  });

  it('refuses, granting nothing, with no saved card, a card never agreed to, a tab that would reach the minimum, and a failed tab', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const cases = [
      ['nocard', { card: false }, 30, 'tab_needs_card'],
      ['noagree', { agreed: false }, 30, 'tab_needs_card'],
      ['reach', { tab: { state: 'open', cents: 40 } }, 20, 'tab_busy'],
      ['failed', { tab: { state: 'failed', cents: 30 } }, 10, 'tab_busy'],
      ['charging', { tab: { state: 'charging', cents: 30 } }, 10, 'tab_busy'],
    ];
    for (const [tag, options, price, code] of cases) {
      const { instanceId, templateId } = await product(`refuse-${tag}`, price);
      const who = await buyer(`tb-refuse-${tag}`, options);
      const out = await buy(instanceId, who);
      expect(out.response.status, tag).toBe(409);
      expect(out.body.code, tag).toBe(code);
      expect(await count('SELECT COUNT(*) AS n FROM purchase_tab_lines WHERE template_id = ?', templateId), tag).toBe(0);
      expect(await count('SELECT COUNT(*) AS n FROM owned_avatars WHERE template_id = ?', templateId), tag).toBe(0);
      expect(out.state.stripeCalls, tag).toBe(0);
    }
  });

  it('refuses a product that cannot go on a tab (the minimum or more, or a seller who turned tabs off)', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const big = await product('big', 50);
    const outBig = await buy(big.instanceId, await buyer('tb-big'));
    expect(outBig.response.status).toBe(400);
    expect(outBig.body.code).toBe('tab_not_available');
    const small = await product('seller-off', 20);
    await env.DB.prepare('UPDATE sellers SET accepts_tab = 0 WHERE seller_id = ?').bind(seller.sellerId).run();
    try {
      const out = await buy(small.instanceId, await buyer('tb-selleroff'));
      expect(out.response.status).toBe(400);
      expect(out.body.code).toBe('tab_not_available');
    } finally { await env.DB.prepare('UPDATE sellers SET accepts_tab = 1 WHERE seller_id = ?').bind(seller.sellerId).run(); }
  });

  it('does not sell the same avatar twice: the second Buy is told they already own it', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const { instanceId } = await product('twice', 15);
    const who = await buyer('tb-twice');
    expect((await buy(instanceId, who, { idempotencyKey: 'same' })).response.status).toBe(201);
    const again = await buy(instanceId, who, { idempotencyKey: 'same' });
    expect(again.response.status).toBe(409);
    expect(again.body.code).toBe('already_owned');
    expect((await env.DB.prepare("SELECT amount_cents FROM purchase_tabs WHERE user_id = ? AND state = 'open'").bind(who.userId).first()).amount_cents).toBe(15);
  });

  it('puts one line on the tab when two Buys of the same avatar arrive at once, with no client key', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const { instanceId, templateId } = await product('race', 20);
    const who = await buyer('tb-race');
    const outs = await Promise.all([buy(instanceId, who), buy(instanceId, who), buy(instanceId, who)]);
    expect(outs.filter((o) => o.response.status === 201)).toHaveLength(1);
    expect(outs.every((o) => [200, 201, 409].includes(o.response.status))).toBe(true);
    expect(await count('SELECT COUNT(*) AS n FROM purchase_tab_lines WHERE template_id = ? AND buyer_builder_id = ?', templateId, who.builderId)).toBe(1);
    expect((await env.DB.prepare("SELECT amount_cents FROM purchase_tabs WHERE user_id = ? AND state = 'open'").bind(who.userId).first()).amount_cents).toBe(20);
  });
});
