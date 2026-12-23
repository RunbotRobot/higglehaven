// #5135: the cron's tab work: resume a tab left charging, write off a tab owed for thirty days, and fail a tab whose order the cart sweep closed.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { chargeTab } from './lib/tab-charge.js';
import { sweepTabs } from './lib/tab-sweeps.js';
import { sweepBaskets } from './lib/basket-sweeps.js';
import { tabLinesAsOrderLines } from './lib/tab-settle.js';
import { finalizeBasketPaymentIntent } from './lib/basket-checkout.js';

let seller;
let host;
let landletId;
let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('ts-admin')).session;
  seller = await signupSeller('ts-seller');
  host = await signupAdmin('ts-host');
  landletId = 'ts-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_tb', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

afterEach(() => { env.TAB_PURCHASES_ENABLED = undefined; });

async function product(tag, priceCents, category = 'avatar') {
  const templateId = `ts-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `ts-instance-${tag}`;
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


// Stripe stand-in: counts and records every call; what confirming answers is whatever `mode` says (succeed | decline | action | conflict).
function stripeStandIn(mode = 'succeed') {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const calls = [];
  const intents = new Map();
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const stand = { calls, intents, mode, cancelMode: 'ok', restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; } };
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const form = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, form, method: init?.method });
    if (path === 'payment_intents') {
      // As Stripe does: off_session is taken only together with confirm=true (found against its test mode; the stand-in used to take it).
      if (form.get('off_session') && form.get('confirm') !== 'true') return reply({ error: { type: 'invalid_request_error', message: 'off_session can only be used with confirm=true (stand-in)' } }, 400);
      const intent = { id: `pi_tc_${crypto.randomUUID()}`, status: 'requires_confirmation', amount: Number(form.get('amount')), latest_charge: 'ch_tc', metadata: { basketOrderId: form.get('metadata[basketOrderId]'), tabId: form.get('metadata[tabId]') } };
      intents.set(intent.id, intent);
      return reply(intent);
    }
    const m = path.match(/^payment_intents\/([^/]+)(?:\/(confirm|cancel))?$/);
    if (m) {
      const intent = intents.get(m[1]);
      if (!intent) return reply({ error: { message: 'No such payment' } }, 404);
      if (m[2] === 'cancel') {
        if (stand.cancelMode === 'already_succeeded') { intent.status = 'succeeded'; return reply({ error: { message: 'This PaymentIntent has already succeeded.' } }, 400); }
        if (stand.cancelMode === 'processing') { intent.status = 'processing'; return reply({ error: { message: 'This PaymentIntent is processing.' } }, 400); }
        intent.status = 'canceled'; return reply(intent);
      }
      if (m[2] === 'confirm') {
        if (stand.mode === 'decline') return reply({ error: { message: 'Your card was declined.' } }, 402);
        if (stand.mode === 'conflict') return reply({ error: { message: 'in use' } }, 409);
        intent.status = stand.mode === 'action' ? 'requires_action' : 'succeeded';
      }
      return reply(intent);
    }
    return reply({ id: `tr_${calls.length}` });
  };
  return stand;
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


describe('Tab sweeps (#5135)', () => {
  it('does nothing while tabs are off', async () => {
    env.TAB_PURCHASES_ENABLED = undefined;
    expect(await sweepTabs(env)).toEqual({ resumed: 0, writtenOff: 0 });
  });

  it('resumes a tab left charging after a lost answer, and the payment is made once', async () => {
    const who = await buyer('ts-resume');
    const { tabId, first, extra } = await tabbedAndExtra('resume', who);
    const stripe = stripeStandIn('conflict');
    try {
      await expect(chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra })).rejects.toThrow();
      stripe.mode = 'succeed';
      const early = await sweepTabs(env); // the order is minutes old: not yet
      expect(early.resumed).toBe(0);
      const out = await sweepTabs(env, Date.now() + 20 * 60 * 1000);
      expect(out.resumed).toBe(1);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('settled');
      expect(await count('SELECT COUNT(*) n FROM purchases WHERE template_id = ?', first.templateId)).toBe(1);
      expect(stripe.calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST')).toHaveLength(1);
    } finally { stripe.restore(); }
  });

  it('writes off a tab owed for thirty days and logs it; a young tab is left, and nobody is paid', async () => {
    const who = await buyer('ts-old');
    const { tabId } = await tabbedAndExtra('old', who);
    const young = await buyer('ts-young');
    const youngTab = (await tabbedAndExtra('young', young)).tabId;
    const stripe = stripeStandIn();
    try {
      await env.DB.prepare("UPDATE purchase_tabs SET first_line_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-31 days') WHERE tab_id = ?").bind(tabId).run();
      const out = await sweepTabs(env);
      expect(out.writtenOff).toBe(1);
      expect((await env.DB.prepare('SELECT state, written_off_at FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first())).toMatchObject({ state: 'written_off' });
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(youngTab).first()).state).toBe('open');
      expect(await count("SELECT COUNT(*) n FROM admin_action_log WHERE action_type = 'tab_written_off' AND target_id = ?", tabId)).toBe(1);
      expect(await count('SELECT COUNT(*) n FROM purchase_tab_lines WHERE tab_id = ?', tabId)).toBe(1); // the record stays
      expect(stripe.calls).toHaveLength(0);
    } finally { stripe.restore(); }
  });

  it('a tab whose order the cart sweep closes goes back to owed, not charging for good', async () => {
    const who = await buyer('ts-closed');
    const { tabId, extra } = await tabbedAndExtra('closed', who);
    const stripe = stripeStandIn('conflict');
    try {
      await expect(chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra })).rejects.toThrow();
      const [intent] = [...stripe.intents.values()];
      intent.status = 'canceled'; // cancelled elsewhere
      await env.DB.prepare("UPDATE basket_orders SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour') WHERE user_id = ?").bind(who.userId).run();
      await sweepBaskets(env);
      expect((await env.DB.prepare('SELECT state, basket_order_id FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first())).toMatchObject({ state: 'failed', basket_order_id: null });
    } finally { stripe.restore(); }
  });

  it('still writes off an old tab while sales tax is on (a tab already owed is never stranded)', async () => {
    const who = await buyer('ts-tax');
    const { tabId } = await tabbedAndExtra('tax', who);
    await env.DB.prepare("UPDATE purchase_tabs SET first_line_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-31 days') WHERE tab_id = ?").bind(tabId).run();
    env.SALES_TAX_ENABLED = 'true';
    try {
      expect((await sweepTabs(env)).writtenOff).toBeGreaterThanOrEqual(1);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('written_off');
    } finally { env.SALES_TAX_ENABLED = undefined; }
  });
});
