// #5135: collecting a tab: an off-session card charge for the tab plus one more product, through the ordinary cart finalize.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { chargeTab } from './lib/tab-charge.js';
import { tabLinesAsOrderLines } from './lib/tab-settle.js';
import { finalizeBasketPaymentIntent } from './lib/basket-checkout.js';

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

afterEach(() => { env.TAB_PURCHASES_ENABLED = undefined; delete env.PAYMENT_CHOICE_ENABLED; });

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
        if (stand.mode === 'declineTyped') return reply({ error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } }, 402);
        if (stand.mode === 'rejected') return reply({ error: { type: 'invalid_request_error', code: 'parameter_invalid_empty', message: 'Missing required param.' } }, 400);
        if (stand.mode === 'rejectedUntyped') return reply({ error: { message: 'Bad request.' } }, 400);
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
      // The payment is made unconfirmed, for a card only, and it is the confirm that says the shopper is away (Stripe refuses off_session on an unconfirmed create).
      expect(pi.get('off_session')).toBeNull();
      expect(pi.get('confirm')).toBe('false');
      expect(pi.get('payment_method_types[]')).toBe('card');
      const confirms = stripe.calls.filter((c) => c.path.endsWith('/confirm'));
      expect(confirms).toHaveLength(1);
      expect(confirms[0].form.get('off_session')).toBe('true');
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

  // #5126: with "one price" on, a tab collection is priced as every card payment is: the card companies' charge is worked out once on
  // what is collected, split over the lines, and the shares are taken on each price net of its part. The card is charged the same.
  it('with the payment switch on, the collection carries the card companies\' charge and the seller is sent the prices net of it', async () => {
    const who = await buyer('tc-oneprice');
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { tabId, extra } = await tabbedAndExtra('oneprice', who);
    const stripe = stripeStandIn();
    try {
      const out = await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra });
      expect(out.paid).toBe(true);
      expect(stripe.calls.find((c) => c.path === 'payment_intents').form.get('amount')).toBe('55'); // what the tab holds, unchanged
      // 2.9% of 55 is 2 cents (1.595 rounds up), plus 30: 32, split 17 and 15 over the 30- and 25-cent products.
      const { results: lines } = await env.DB.prepare('SELECT unit_price_cents, total_cents, card_charge_cents, commission_cents FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no').bind(out.basketOrderId).all();
      expect(lines.map((l) => [l.unit_price_cents, l.total_cents, l.card_charge_cents])).toEqual([[30, 13, 17], [25, 10, 15]]);
      const order = await env.DB.prepare('SELECT total_cents, card_charge_cents, payment_method FROM basket_orders WHERE basket_order_id = ?').bind(out.basketOrderId).first();
      expect(order).toMatchObject({ total_cents: 55, card_charge_cents: 32, payment_method: 'card' });
      const { results: bought } = await env.DB.prepare('SELECT total_cents, card_charge_cents, commission_cents FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(out.basketOrderId).all();
      expect(bought.map((p) => [p.total_cents, p.card_charge_cents])).toEqual([[13, 17], [10, 15]]);
      // One seller, one transfer: the two net prices less the commission taken on them. Nothing of the charge is higglehaven's to pay.
      const commission = bought.reduce((sum, p) => sum + p.commission_cents, 0);
      const transfers = stripe.calls.filter((c) => c.path === 'transfers');
      expect(transfers).toHaveLength(1);
      expect(transfers[0].form.get('amount')).toBe(String(23 - commission));
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('settled');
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
      expect(stripe.calls.filter((c) => c.path.endsWith('/cancel'))).toHaveLength(1); // the unpaid payment is closed at Stripe too
      expect(await count('SELECT COUNT(*) n FROM purchase_tab_lines WHERE tab_id = ?', tabId)).toBe(1); // the debt is still recorded
    } finally { stripe.restore(); }
  });

  it('a request of ours that Stripe rejects is not the card: the tab stays as it was, nothing is charged, and the owner can see it (#5608)', async () => {
    const who = await buyer('tc-rejected');
    const { tabId, first, extra } = await tabbedAndExtra('rejected', who);
    const stripe = stripeStandIn('rejected');
    try {
      const out = await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra });
      expect(out).toEqual({ paid: false, reason: 'provider_rejected' });
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('open'); // not failed: it blocks nothing
      expect(await count('SELECT COUNT(*) n FROM purchases WHERE template_id = ?', first.templateId)).toBe(0);
      expect(await count("SELECT COUNT(*) n FROM basket_orders WHERE user_id = ? AND status = 'cancelled'", who.userId)).toBe(1);
      expect(stripe.calls.filter((c) => c.path === 'transfers')).toHaveLength(0);
      const logged = await env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'tab_charge_rejected_by_provider' AND target_id = ?").bind(tabId).first();
      expect(JSON.parse(logged.detail_json)).toEqual({ status: 400, type: 'invalid_request_error', code: 'parameter_invalid_empty' });
    } finally { stripe.restore(); }
  });

  it('a rejection of ours on a failed tab keeps it failed and gives the retry slot back', async () => {
    const who = await buyer('tc-rejected-retry');
    const { tabId, extra } = await tabbedAndExtra('rejectedretry', who);
    await env.DB.prepare("UPDATE purchase_tabs SET state = 'failed' WHERE tab_id = ?").bind(tabId).run();
    const slots = () => count("SELECT COUNT(*) n FROM rate_limit_events WHERE bucket_key = ?", `tab-retry:${who.userId}`);
    const before = await slots();
    const stripe = stripeStandIn('rejected');
    try {
      const out = await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra });
      expect(out).toEqual({ paid: false, reason: 'provider_rejected' });
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('failed');
      expect(await slots()).toBe(before);
    } finally { stripe.restore(); }
  });

  it('a card_error and a 400 with no type are still read as the card, as before', async () => {
    for (const mode of ['declineTyped', 'rejectedUntyped']) {
      const who = await buyer(`tc-${mode}`);
      const { tabId, extra } = await tabbedAndExtra(mode, who);
      const stripe = stripeStandIn(mode);
      try {
        expect(await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra })).toEqual({ paid: false, reason: 'card_declined' });
        expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('failed');
      } finally { stripe.restore(); }
    }
  });

  it('on a Buy a rejection of ours answers 503 tab_payment_unavailable and buys nothing', async () => {
    const who = await buyer('tc-route-rejected');
    const { tabId, second } = await tabbedAndExtra('routerejected', who);
    const stripe = stripeStandIn('rejected');
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    try {
      const out = await api(`/instances/${second.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
      expect(out.response.status).toBe(503);
      expect(out.body.code).toBe('tab_payment_unavailable');
      expect(await count('SELECT COUNT(*) n FROM owned_avatars WHERE builder_id = ? AND template_id = ?', who.builderId, second.templateId)).toBe(0);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('open');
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

  it('a 409 from Stripe is not a decline: the tab stays charging with its order, and a second caller is refused as busy', async () => {
    const who = await buyer('tc-conflict');
    const { tabId, extra } = await tabbedAndExtra('conflict', who);
    const stripe = stripeStandIn('conflict');
    try {
      await expect(chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra })).rejects.toThrow();
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('charging');
      expect(await count("SELECT COUNT(*) n FROM basket_orders WHERE user_id = ? AND status = 'pending'", who.userId)).toBe(1);
      expect(await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra })).toEqual({ paid: false, reason: 'tab_busy' });
      // the sweep resumes it: the order's own PaymentIntent is read back, not made again, and confirming it now works
      stripe.mode = 'succeed';
      const before = stripe.calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST').length;
      const out = await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra, resume: true });
      expect(out.paid).toBe(true);
      expect(stripe.calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST').length).toBe(before);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('settled');
    } finally { stripe.restore(); }
  });

  it('a late success on a payment that was given up is refused, and pays nobody', async () => {
    const who = await buyer('tc-late');
    const { tabId, first, extra } = await tabbedAndExtra('late', who);
    const stripe = stripeStandIn('action');
    try {
      expect(await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra })).toEqual({ paid: false, reason: 'needs_action' });
      const [intent] = [...stripe.intents.values()];
      await expect(finalizeBasketPaymentIntent(env, { ...intent, status: 'succeeded' }, {})).rejects.toThrow(/cancelled/);
      expect(await count('SELECT COUNT(*) n FROM purchases WHERE template_id = ?', first.templateId)).toBe(0);
      expect(stripe.calls.filter((c) => c.path === 'transfers')).toHaveLength(0);
      expect(await count("SELECT COUNT(*) n FROM admin_action_log WHERE action_type = 'tab_payment_late_success' AND target_id = ?", intent.id)).toBe(1); // the owner can see it
      // Stripe redelivers a refused webhook: the same payment is not logged twice
      await expect(finalizeBasketPaymentIntent(env, { ...intent, status: 'succeeded' }, {})).rejects.toThrow(/cancelled/);
      expect(await count("SELECT COUNT(*) n FROM admin_action_log WHERE action_type = 'tab_payment_late_success' AND target_id = ?", intent.id)).toBe(1);
    } finally { stripe.restore(); }
  });

  it('when the cancel is refused because the payment had succeeded, it is finalized, not failed', async () => {
    const who = await buyer('tc-cancel-ok');
    const { tabId, first, extra } = await tabbedAndExtra('cancelok', who);
    const stripe = stripeStandIn('action');
    stripe.cancelMode = 'already_succeeded';
    try {
      const out = await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra });
      expect(out.paid).toBe(true);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('settled');
      expect(await count('SELECT COUNT(*) n FROM purchases WHERE template_id = ?', first.templateId)).toBe(1);
    } finally { stripe.restore(); }
  });

  it('when the cancel is refused because the payment is still processing, the tab stays charging for the sweep', async () => {
    const who = await buyer('tc-cancel-proc');
    const { tabId, first, extra } = await tabbedAndExtra('cancelproc', who);
    const stripe = stripeStandIn('action');
    stripe.cancelMode = 'processing';
    try {
      expect(await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra })).toEqual({ paid: false, reason: 'processing' });
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('charging');
      expect(await count("SELECT COUNT(*) n FROM basket_orders WHERE user_id = ? AND status = 'pending'", who.userId)).toBe(1);
      expect(await count('SELECT COUNT(*) n FROM purchases WHERE template_id = ?', first.templateId)).toBe(0);
    } finally { stripe.restore(); }
  });

  it('Buy of a product that takes the tab to the minimum collects the tab and the product in one card payment', async () => {
    const who = await buyer('tc-route');
    const { tabId, first, second } = await tabbedAndExtra('route', who);
    const stripe = stripeStandIn();
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    try {
      const out = await api(`/instances/${second.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
      expect(out.response.status, JSON.stringify(out.body)).toBe(201);
      expect(out.body.tab).toMatchObject({ charged: true, onTab: false });
      expect(stripe.calls.find((c) => c.path === 'payment_intents').form.get('amount')).toBe('55');
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('settled');
      expect(await count('SELECT COUNT(*) n FROM purchases WHERE template_id IN (?, ?)', first.templateId, second.templateId)).toBe(2);
      expect(await count('SELECT COUNT(*) n FROM owned_avatar_purchases WHERE builder_id = ? AND template_id = ?', who.builderId, second.templateId)).toBe(1);
    } finally { stripe.restore(); }
  });

  it('a declined card on that Buy answers 402 tab_card_declined, buys nothing, and leaves the debt', async () => {
    const who = await buyer('tc-route-decline');
    const { tabId, second } = await tabbedAndExtra('routedecline', who);
    const stripe = stripeStandIn('decline');
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    try {
      const out = await api(`/instances/${second.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
      expect(out.response.status).toBe(402);
      expect(out.body.code).toBe('tab_card_declined');
      expect(await count('SELECT COUNT(*) n FROM owned_avatars WHERE builder_id = ? AND template_id = ?', who.builderId, second.templateId)).toBe(0);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('failed');
    } finally { stripe.restore(); }
  });

  it('a failed tab is collected again by a purchase that reaches the minimum', async () => {
    const who = await buyer('tc-retry');
    const { tabId, second } = await tabbedAndExtra('retry', who);
    const third = await product('retry-c', 25);
    let stripe = stripeStandIn('decline');
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    try {
      const declined = await api(`/instances/${second.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
      expect(declined.response.status).toBe(402);
    } finally { stripe.restore(); }
    expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('failed');
    stripe = stripeStandIn('succeed');
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    try {
      const again = await api(`/instances/${third.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
      expect(again.response.status, JSON.stringify(again.body)).toBe(201);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('settled');
      expect(await count('SELECT COUNT(*) n FROM purchases WHERE basket_order_id IN (SELECT basket_order_id FROM basket_orders WHERE user_id = ? AND status = ?)', who.userId, 'paid')).toBe(2);
    } finally { stripe.restore(); }
  });

  it('a failed tab is retried only a few times a window, and the answer says when to try again', async () => {
    const who = await buyer('tc-limit');
    const { tabId, second } = await tabbedAndExtra('limit', who);
    const stripe = stripeStandIn('decline');
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    try {
      const statuses = [];
      for (let i = 0; i < 5; i += 1) {
        const out = await api(`/instances/${second.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
        statuses.push(out.response.status);
      }
      // the first charge is on an open tab (402, then failed); the next three retries are tried (402 each); the fifth is limited
      expect(statuses).toEqual([402, 402, 402, 402, 429]);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('failed');
      expect(stripe.calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST')).toHaveLength(4);
    } finally { stripe.restore(); }
  });

  it('a refusal that makes no charge (no saved card) does not spend a retry slot of a failed tab', async () => {
    const who = await buyer('tc-slot');
    const { tabId, second } = await tabbedAndExtra('slot', who);
    await env.DB.prepare("UPDATE purchase_tabs SET state = 'failed' WHERE tab_id = ?").bind(tabId).run();
    await env.DB.prepare('UPDATE tab_cards SET confirmed_at = NULL WHERE user_id = ?').bind(who.userId).run();
    const stripe = stripeStandIn();
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    try {
      for (let i = 0; i < 5; i += 1) {
        const out = await api(`/instances/${second.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
        expect(out.response.status).not.toBe(429);
      }
      expect(stripe.calls).toHaveLength(0);
    } finally { stripe.restore(); }
  });

  it('a payment still processing is looked at again, not confirmed or cancelled again', async () => {
    const who = await buyer('tc-proc');
    const { tabId, extra } = await tabbedAndExtra('proc', who);
    const stripe = stripeStandIn('conflict');
    try {
      await expect(chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra })).rejects.toThrow();
      const [intent] = [...stripe.intents.values()];
      intent.status = 'processing';
      const before = stripe.calls.length;
      expect(await chargeTab(env, { userId: who.userId, buyerBuilderId: who.builderId, tabId, extraLines: extra, resume: true })).toEqual({ paid: false, reason: 'processing' });
      expect(stripe.calls.slice(before).map((c) => c.path.split('/').pop())).toEqual([intent.id]); // one read, no confirm, no cancel
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('charging');
    } finally { stripe.restore(); }
  });
});
