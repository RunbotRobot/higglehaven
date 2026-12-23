// #5135: a card payment of the cart carries the shopper's tab: the tab's lines join the order, one sheet pays both, and an abandoned sheet frees the tab.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { failTabOfClosedOrder, sweepTabs } from './lib/tab-sweeps.js';

let seller;
let host;
let landletId;
let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('tcy-admin')).session;
  seller = await signupSeller('tcy-seller');
  host = await signupAdmin('tcy-host');
  landletId = 'tcy-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_tcy', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

afterEach(() => { env.BASKET_CHECKOUT_ENABLED = undefined; env.TAB_PURCHASES_ENABLED = undefined; env.STRIPE_SECRET_KEY = undefined; });

async function product(tag, priceCents, category = 'avatar') {
  const templateId = `tcy-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `tcy-instance-${tag}`;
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
  env.TAB_PURCHASES_ENABLED = 'true'; env.BASKET_CHECKOUT_ENABLED = 'true';
  env.STRIPE_SECRET_KEY = 'test-stripe-key'; // the seller takes cards, so a tabbed buy is recognised as one
  const bought = await api(`/instances/${first.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
  env.STRIPE_SECRET_KEY = undefined;
  expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
  const tpl = await env.DB.prepare('SELECT * FROM catalog_templates WHERE template_id = ?').bind(second.templateId).first();
  const extra = tabLinesAsOrderLines(env, [{ amount_cents: b, instance_id: second.instanceId, template_id: second.templateId, seller_id: tpl.seller_id, landlet_owner_builder_id: host.builderId, product_name: tpl.name, is_avatar_category: 1, is_animation_category: 0 }]);
  return { tabId: bought.body.tab.tabId, first, second, extra };
}



async function tabbed(tag, who, cents = 30) {
  const first = await product(`${tag}-a`, cents);
  env.TAB_PURCHASES_ENABLED = 'true'; env.BASKET_CHECKOUT_ENABLED = 'true';
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const bought = await api(`/instances/${first.instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true }) }));
  expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
  return bought.body.tab.tabId;
}
const cartAdd = async (who, instanceId) => expect((await api('/basket', who.session({ method: 'POST', body: JSON.stringify({ instanceId }) }))).response.status).toBe(201);
const intents = new Map();
const checkout = async (who) => {
  const original = globalThis.fetch;
  if (!globalThis.__noStripeStand) globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return original(input, init);
    const known = url.split('/v1/payment_intents/')[1];
    if (known && intents.has(known)) return new Response(JSON.stringify(intents.get(known)), { status: 200 });
    const form = new URLSearchParams(String(init?.body || ''));
    const intent = { id: `pi_cy_${crypto.randomUUID()}`, client_secret: 'cs_cy', status: 'requires_payment_method', amount: Number(form.get('amount')), metadata: { basketOrderId: form.get('metadata[basketOrderId]') } };
    intents.set(intent.id, intent);
    return new Response(JSON.stringify(intent), { status: 200 });
  };
  try { return await api('/basket/checkout', who.session({ method: 'POST', body: '{}' })); } finally { globalThis.fetch = original; }
};
const checkoutOld = (who) => api('/basket/checkout', who.session({ method: 'POST', body: '{}' }));
const tabRow = (tabId) => env.DB.prepare('SELECT state, charge_mode, basket_order_id FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first();

describe('A cart payment carries the tab (#5135)', () => {
  it('a 20-cent product rides with a 30-cent tab on one sheet, and the tab is held for that order', async () => {
    const who = await buyer('carry-ride');
    const tabId = await tabbed('ride', who);
    const second = await product('ride-b', 20);
    await cartAdd(who, second.instanceId);
    const out = await checkout(who);
    expect(out.response.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.totalCents).toBe(50);
    expect(out.body.tabCents).toBe(30);
    const row = await tabRow(tabId);
    expect(row).toEqual({ state: 'charging', charge_mode: 'interactive', basket_order_id: out.body.basketOrderId });
    expect(await count('SELECT COUNT(*) n FROM basket_order_lines WHERE basket_order_id = ?', out.body.basketOrderId)).toBe(2);
  });

  it('a tab that holds sales tax is carried whole: the sheet names the tab with its tax in it, and the order line keeps the tax apart', async () => {
    const who = await buyer('carry-tax');
    const tabId = await tabbed('tax', who);
    // The 30-cent product was sold with 3 cents of Washington tax (written here as the Buy will write it once it passes a rate).
    await env.DB.prepare('UPDATE purchase_tab_lines SET tax_cents = 3, tax_rate_bps = 1035, tax_location_code = 1726 WHERE tab_id = ?').bind(tabId).run();
    await env.DB.prepare('UPDATE purchase_tabs SET amount_cents = 33 WHERE tab_id = ?').bind(tabId).run();
    const second = await product('tax-b', 20);
    await cartAdd(who, second.instanceId);
    const out = await checkout(who);
    expect(out.response.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.totalCents).toBe(53); // 20 for the cart, 33 for the tab
    expect(out.body.tabCents).toBe(33); // what the tab owes in all
    expect(out.body.taxCents).toBe(0); // the cart's own lines carry none here; the tab's tax is inside the tab's figure, never counted twice
    const { results } = await env.DB.prepare('SELECT total_cents, tax_cents, tax_rate_bps, tax_location_code FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no').bind(out.body.basketOrderId).all();
    expect(results).toEqual([
      { total_cents: 20, tax_cents: 0, tax_rate_bps: null, tax_location_code: null },
      { total_cents: 30, tax_cents: 3, tax_rate_bps: 1035, tax_location_code: 1726 },
    ]);
    expect((await env.DB.prepare('SELECT total_cents FROM basket_orders WHERE basket_order_id = ?').bind(out.body.basketOrderId).first()).total_cents).toBe(53);
    // Reopening the sheet is handed the same order, with the same figures.
    const again = await checkout(who);
    expect(again.body).toMatchObject({ basketOrderId: out.body.basketOrderId, totalCents: 53, tabCents: 33, taxCents: 0 });
  });

  it('reopening the same sheet matches it and does not carry the tab twice', async () => {
    const who = await buyer('carry-reuse');
    const tabId = await tabbed('reuse', who);
    const second = await product('reuse-b', 20);
    await cartAdd(who, second.instanceId);
    const one = await checkout(who);
    const two = await checkout(who);
    expect(two.response.status, JSON.stringify(two.body)).toBe(200);
    expect(two.body.basketOrderId).toBe(one.body.basketOrderId);
    expect(two.body.totalCents).toBe(50);
    expect((await tabRow(tabId)).basket_order_id).toBe(one.body.basketOrderId);
  });

  it('with no tab the order is exactly the cart', async () => {
    const who = await buyer('carry-none');
    env.TAB_PURCHASES_ENABLED = 'true'; env.BASKET_CHECKOUT_ENABLED = 'true';
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const only = await product('none-a', 60);
    await cartAdd(who, only.instanceId);
    const out = await checkout(who);
    expect(out.response.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.totalCents).toBe(60);
    expect(out.body.tabCents).toBeUndefined();
  });

  it('a cart too small to carry the tab alone is still refused as below the card minimum', async () => {
    const who = await buyer('carry-small');
    await tabbed('small', who, 10);
    const second = await product('small-b', 20);
    await cartAdd(who, second.instanceId);
    const out = await checkout(who);
    expect(out.response.status).toBe(400);
  });

  it('a closed sheet frees the tab: open again, not failed', async () => {
    const who = await buyer('carry-free');
    const tabId = await tabbed('free', who);
    const second = await product('free-b', 20);
    await cartAdd(who, second.instanceId);
    const out = await checkout(who);
    await env.DB.prepare("UPDATE basket_orders SET status = 'cancelled' WHERE basket_order_id = ?").bind(out.body.basketOrderId).run();
    await failTabOfClosedOrder(env.DB, out.body.basketOrderId);
    expect(await tabRow(tabId)).toEqual({ state: 'open', charge_mode: null, basket_order_id: null });
  });

  it('the cron never resumes a tab held by a sheet', async () => {
    const who = await buyer('carry-cron', { card: true });
    const tabId = await tabbed('cron', who);
    const second = await product('cron-b', 20);
    await cartAdd(who, second.instanceId);
    const out = await checkout(who);
    await env.DB.prepare("UPDATE basket_orders SET created_at = ? WHERE basket_order_id = ?").bind(new Date(Date.now() - 3600_000).toISOString(), out.body.basketOrderId).run();
    const stripe = stripeNone();
    try { await sweepTabs(env); expect(stripe.calls.filter((c) => c.endsWith('/confirm'))).toHaveLength(0); } finally { stripe.restore(); }
    expect((await tabRow(tabId)).state).toBe('charging');
  });

  it('a refused payment creation frees the tab and closes the order', async () => {
    const who = await buyer('carry-nopi');
    const tabId = await tabbed('nopi', who);
    const second = await product('nopi-b', 20);
    await cartAdd(who, second.instanceId);
    const original = globalThis.fetch;
    globalThis.__noStripeStand = true;
    globalThis.fetch = async (input, init) => (String(typeof input === 'string' ? input : input.url).includes('stripe.com')
      ? new Response(JSON.stringify({ error: { message: 'nope' } }), { status: 400 }) : original(input, init));
    try { expect((await checkout(who)).response.status).toBeGreaterThanOrEqual(400); } finally { globalThis.fetch = original; globalThis.__noStripeStand = false; }
    expect(await tabRow(tabId)).toEqual({ state: 'open', charge_mode: null, basket_order_id: null });
  });
});


describe('Closing the sheet of a cart payment that carries the tab (#5135)', () => {
  const cancelCall = (who, basketOrderId) => api('/basket/checkout/cancel', who.session({ method: 'POST', body: JSON.stringify({ basketOrderId }) }));
  async function sheet(tag) {
    const who = await buyer(`cancel-${tag}`);
    const tabId = await tabbed(tag, who);
    const second = await product(`${tag}-b`, 20);
    await cartAdd(who, second.instanceId);
    const out = await checkout(who);
    expect(out.response.status, JSON.stringify(out.body)).toBe(200);
    return { who, tabId, orderId: out.body.basketOrderId, piId: [...intents.keys()].pop() };
  }
  function stripeReplying(status, { cancelRefused = false } = {}) {
    const original = globalThis.fetch; const calls = [];
    globalThis.fetch = async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (!url.includes('stripe.com')) return original(input, init);
      calls.push(`${init?.method || 'GET'} ${url.split('/v1/')[1]}`);
      const cancelling = url.endsWith('/cancel');
      if (cancelling && cancelRefused) return new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 });
      return new Response(JSON.stringify({ id: 'pi_x', status: cancelling ? 'canceled' : status, amount: 50, metadata: {} }), { status: 200 });
    };
    return { calls, restore() { globalThis.fetch = original; } };
  }

  it('cancels the payment, closes the order and frees the tab at once', async () => {
    const { who, tabId, orderId } = await sheet('cancel-ok');
    const stripe = stripeReplying('requires_payment_method');
    try {
      const out = await cancelCall(who, orderId);
      expect(out.body).toEqual({ cancelled: true });
      expect(stripe.calls.some((c) => c.startsWith('POST') && c.endsWith('/cancel'))).toBe(true);
    } finally { stripe.restore(); }
    expect(await tabRow(tabId)).toEqual({ state: 'open', charge_mode: null, basket_order_id: null });
    expect((await env.DB.prepare('SELECT status FROM basket_orders WHERE basket_order_id = ?').bind(orderId).first()).status).toBe('cancelled');
  });

  it('leaves a payment that is processing alone', async () => {
    const { who, tabId, orderId } = await sheet('cancel-proc');
    const stripe = stripeReplying('processing');
    try { expect((await cancelCall(who, orderId)).body).toEqual({ cancelled: false }); } finally { stripe.restore(); }
    expect((await tabRow(tabId)).state).toBe('charging');
  });

  it('does not touch another shopper\'s order', async () => {
    const { tabId, orderId } = await sheet('cancel-other');
    const other = await buyer('cancel-other-b');
    const stripe = stripeReplying('requires_payment_method');
    try { expect((await cancelCall(other, orderId)).body).toEqual({ cancelled: false }); } finally { stripe.restore(); }
    expect((await tabRow(tabId)).state).toBe('charging');
  });

  it('a refused cancel on a payment that is still open closes nothing', async () => {
    const { who, tabId, orderId } = await sheet('cancel-refused');
    const stripe = stripeReplying('requires_payment_method', { cancelRefused: true });
    try { expect((await cancelCall(who, orderId)).response.status).toBeGreaterThanOrEqual(400); } finally { stripe.restore(); }
    expect((await tabRow(tabId)).state).toBe('charging');
  });
});

function stripeNone() {
  const original = globalThis.fetch; const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return original(input, init);
    calls.push(url);
    return new Response(JSON.stringify({ id: 'pi_none', status: 'requires_confirmation' }), { status: 200 });
  };
  return { calls, restore() { globalThis.fetch = original; } };
}
