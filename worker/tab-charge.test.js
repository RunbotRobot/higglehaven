// #5135: collecting a tab: an off-session card charge for the tab plus one more product, through the ordinary cart finalize.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { chargeTab } from './lib/tab-charge.js';
import { tabLinesAsOrderLines } from './lib/tab-settle.js';

let seller;
let host;
let landletId;
let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('tc-admin')).session;
  seller = await signupSeller('tc-seller');
  host = await signupAdmin('tc-host');
  landletId = 'tc-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_tb', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

afterEach(() => { env.TAB_PURCHASES_ENABLED = undefined; });

async function product(tag, priceCents, category = 'avatar') {
  const templateId = `tc-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `tc-instance-${tag}`;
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

const count = (sql, ...binds) => env.DB.prepare(sql).bind(...binds).first().then((r) => r.n);


// Stripe stand-in: counts and records every call; the PaymentIntent answer is whatever `mode` says.
function stripeStandIn(mode = 'succeed') {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const form = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, form });
    if (path === 'payment_intents') {
      if (mode === 'decline') return new Response(JSON.stringify({ error: { message: 'Your card was declined.' } }), { status: 402, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ id: `pi_tc_${crypto.randomUUID()}`, status: mode === 'action' ? 'requires_action' : 'succeeded', amount: Number(form.get('amount')), latest_charge: 'ch_tc', metadata: { basketOrderId: form.get('metadata[basketOrderId]'), tabId: form.get('metadata[tabId]') } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ id: `tr_${calls.length}` }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; } };
}

async function tabbedAndExtra(tag, who, a = 30, b = 25) {
  const first = await product(`${tag}-a`, a);
  const second = await product(`${tag}-b`, b);
  env.TAB_PURCHASES_ENABLED = 'true';
  env.STRIPE_SECRET_KEY = 'test-stripe-key'; // the seller takes cards, so a tabbed buy is recognised as one
  const bought = await api(`/instances/${first.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
  env.STRIPE_SECRET_KEY = undefined;
  expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
  const tpl = await env.DB.prepare('SELECT * FROM catalog_templates WHERE template_id = ?').bind(second.templateId).first();
  const extra = tabLinesAsOrderLines(env, [{ amount_cents: b, instance_id: second.instanceId, template_id: second.templateId, seller_id: tpl.seller_id, landlet_owner_builder_id: host.builderId, product_name: tpl.name, is_avatar_category: 1, is_animation_category: 0 }]);
  return { tabId: bought.body.tab.tabId, first, second, extra };
}


describe('Collect a tab (#5135)', () => {
  it('charges the saved card off-session for the tab plus the new product, and settles it through the cart finalize', async () => {
    const who = await buyer('tc-happy');
    const { tabId, first, second, extra } = await tabbedAndExtra('happy', who);
    const stripe = stripeStandIn();
    try {
      const out = await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra });
      expect(out.paid).toBe(true);
      const pi = stripe.calls.find((c) => c.path === 'payment_intents').form;
      expect(pi.get('amount')).toBe('55');
      expect(pi.get('off_session')).toBe('true');
      expect(pi.get('confirm')).toBe('true');
      expect(pi.get('payment_method')).toBe('pm_x');
      expect(await count('SELECT COUNT(*) n FROM purchases WHERE basket_order_id = ?', out.basketOrderId)).toBe(2);
      expect(await count('SELECT COUNT(*) n FROM purchase_tab_lines WHERE tab_id = ?', tabId)).toBe(0);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('settled');
      const grant = await env.DB.prepare('SELECT purchase_id FROM owned_avatars WHERE template_id = ? AND builder_id = ?').bind(first.templateId, who.builderId).first();
      expect(grant.purchase_id).toBeTruthy();
      expect(await count('SELECT COUNT(*) n FROM owned_avatars WHERE template_id = ? AND builder_id = ?', second.templateId, who.builderId)).toBe(1);
      expect(stripe.calls.filter((c) => c.path === 'transfers')).toHaveLength(1); // one seller, one transfer of both lines' shares
    } finally { stripe.restore(); }
  });

  it('a declined card leaves the tab failed, the order cancelled, and nobody paid', async () => {
    const who = await buyer('tc-decline');
    const { tabId, first, extra } = await tabbedAndExtra('decline', who);
    const stripe = stripeStandIn('decline');
    try {
      const out = await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra });
      expect(out).toEqual({ paid: false, reason: 'card_declined' });
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('failed');
      expect(await count('SELECT COUNT(*) n FROM purchases WHERE template_id = ?', first.templateId)).toBe(0);
      expect(await count("SELECT COUNT(*) n FROM basket_orders WHERE user_id = ? AND status = 'cancelled'", who.userId)).toBe(1);
      expect(stripe.calls.filter((c) => c.path === 'transfers')).toHaveLength(0);
      expect(await count('SELECT COUNT(*) n FROM purchase_tab_lines WHERE tab_id = ?', tabId)).toBe(1); // the debt is still recorded
    } finally { stripe.restore(); }
  });

  it('a payment that needs the shopper is not paid, and fails the tab the same way', async () => {
    const who = await buyer('tc-action');
    const { tabId, extra } = await tabbedAndExtra('action', who);
    const stripe = stripeStandIn('action');
    try {
      expect(await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra })).toEqual({ paid: false, reason: 'needs_action' });
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('failed');
    } finally { stripe.restore(); }
  });

  it('without a confirmed, agreed card it changes nothing and calls no one', async () => {
    const who = await buyer('tc-nocard');
    const { tabId, extra } = await tabbedAndExtra('nocard', who);
    await env.DB.prepare('UPDATE tab_cards SET confirmed_at = NULL WHERE user_id = ?').bind(who.userId).run();
    const stripe = stripeStandIn();
    try {
      expect(await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra })).toEqual({ paid: false, reason: 'no_card' });
      expect(stripe.calls).toHaveLength(0);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('open');
    } finally { stripe.restore(); }
  });
});
