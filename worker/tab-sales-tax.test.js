// #5135 (tab, sales tax): a small product sold to a Washington buyer goes on the tab with its tax. The tax is worked out at the Buy, kept on the
// line, counted in what the tab owes and in the cap, and carried onto the order when the tab is collected. Own file so the tab files stay small.
// Both switches are on here together.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';

let seller;
let host;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const adminSession = (await signupAdmin('tst-admin')).session;
  seller = await signupSeller('tst-seller');
  host = await signupAdmin('tst-host');
  landletId = 'tst-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_tst', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

afterEach(() => { env.TAB_PURCHASES_ENABLED = undefined; env.SALES_TAX_ENABLED = undefined; });
const bothOn = () => { env.TAB_PURCHASES_ENABLED = 'true'; env.SALES_TAX_ENABLED = 'true'; };

async function product(tag, priceCents) {
  const templateId = `tst-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `tst-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return { instanceId, templateId };
}

async function buyer(label, { home = null } = {}) {
  const account = await signupAdmin(label);
  const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(account.builderId).first();
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT INTO tab_cards (user_id, stripe_customer_id, payment_method_id, card_brand, card_last4, agreed_at, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(userId, `cus_${crypto.randomUUID()}`, 'pm_x', 'visa', '4242', now, now).run();
  if (home) expect((await api('/addresses', account.session({ method: 'POST', body: JSON.stringify(home) }))).response.status).toBe(201);
  return { ...account, userId };
}
const SEATTLE = { recipientName: 'Sam Rivera', line1: '12 Pine Street', city: 'Seattle', region: 'WA', postalCode: '98101', country: 'US' };

// The state's rate service and Stripe, both stood in for. `rateAnswer` is the state's reply text, or null for "the service is down".
// Stripe answers a tab's off-session payment as succeeded and counts every call, so a Buy that only writes a tab line can be seen to call no one.
async function withMocks(rateAnswer, fn) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const state = { stripe: [], rateAsks: 0 };
  const intents = new Map();
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('webgis.dor.wa.gov')) {
      state.rateAsks += 1;
      return rateAnswer ? new Response(rateAnswer, { status: 200 }) : new Response('down', { status: 503 });
    }
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const form = new URLSearchParams(String(init?.body || ''));
    state.stripe.push({ path, form });
    if (path === 'payment_intents') {
      if (form.get('off_session') && form.get('confirm') !== 'true') return reply({ error: { type: 'invalid_request_error', message: 'off_session can only be used with confirm=true (stand-in)' } }, 400); // as Stripe does
      const intent = { id: `pi_tst_${crypto.randomUUID()}`, status: 'requires_confirmation', amount: Number(form.get('amount')), latest_charge: 'ch_tst', metadata: { basketOrderId: form.get('metadata[basketOrderId]'), tabId: form.get('metadata[tabId]') } };
      intents.set(intent.id, intent);
      return reply(intent);
    }
    const m = path.match(/^payment_intents\/([^/]+)(?:\/(confirm))?$/);
    if (m && intents.has(m[1])) {
      if (m[2] === 'confirm') intents.get(m[1]).status = 'succeeded';
      return reply(intents.get(m[1]));
    }
    return reply({ id: `tr_${state.stripe.length}` });
  };
  try { return await fn(state); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}
// What the state answers for a ZIP alone (result code 5), and for a street address it placed (2; with a street, a 5 means it did not find it).
const RATE = 'LocationCode=1726 Rate=0.1055 ResultCode=5';
const RATE_STREET = 'LocationCode=1726 Rate=0.1055 ResultCode=2';

const buy = (who, instanceId, body = {}) => api(`/instances/${instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ payOnTab: true, ...body }) }));
const quote = (who, instanceId) => api(`/instances/${instanceId}/purchase-quote`, who.session());
const count = (sql, ...binds) => env.DB.prepare(sql).bind(...binds).first().then((r) => r.n);
const lineOf = (templateId) => env.DB.prepare('SELECT amount_cents, tax_cents, tax_rate_bps, tax_location_code FROM purchase_tab_lines WHERE template_id = ?').bind(templateId).first();

describe('sales tax on a tab purchase (#5135)', () => {
  it('a Washington buyer\'s small product goes on the tab with its tax: the tab owes both, the line keeps them apart, and nobody is charged', async () => {
    bothOn();
    const { instanceId, templateId } = await product('wa', 30);
    const who = await buyer('tst-wa');
    await withMocks(RATE, async (state) => {
      const out = await buy(who, instanceId, { taxZip: '98101' });
      expect(out.response.status, JSON.stringify(out.body)).toBe(201);
      expect(out.body.tab).toMatchObject({ onTab: true, tabCents: 33, taxCents: 3, productName: 'Thing wa' }); // 30 cents at 10.55% is 3 cents
      expect(await lineOf(templateId)).toEqual({ amount_cents: 30, tax_cents: 3, tax_rate_bps: 1055, tax_location_code: 1726 });
      expect(await count("SELECT COUNT(*) AS n FROM purchase_tabs WHERE user_id = ? AND state = 'open' AND amount_cents = 33", who.userId)).toBe(1);
      expect(state.stripe).toHaveLength(0);
      expect(await count('SELECT COUNT(*) AS n FROM purchases WHERE template_id = ?', templateId)).toBe(0);
      expect(await count('SELECT COUNT(*) AS n FROM owned_avatars WHERE template_id = ? AND builder_id = ?', templateId, who.builderId)).toBe(1);
    });
  });

  it('uses the saved default address with no ZIP typed, and the quote says the tax before the Buy', async () => {
    bothOn();
    const { instanceId, templateId } = await product('saved', 30);
    const who = await buyer('tst-saved', { home: SEATTLE });
    await withMocks(RATE_STREET, async () => {
      const q = await quote(who, instanceId);
      expect(q.response.status, JSON.stringify(q.body)).toBe(200);
      expect(q.body.tabOffer).toEqual({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 33, taxCents: 3 });
      const out = await buy(who, instanceId);
      expect(out.response.status, JSON.stringify(out.body)).toBe(201);
      expect(out.body.tab).toMatchObject({ tabCents: 33, taxCents: 3 });
      expect(await lineOf(templateId)).toMatchObject({ amount_cents: 30, tax_cents: 3 });
    });
  });

  it('a buyer outside Washington is not taxed, and the state is not asked', async () => {
    bothOn();
    const { instanceId, templateId } = await product('ny', 30);
    const who = await buyer('tst-ny');
    await withMocks(RATE, async (state) => {
      const out = await buy(who, instanceId, { taxZip: '10001' });
      expect(out.response.status, JSON.stringify(out.body)).toBe(201);
      expect(out.body.tab).toMatchObject({ onTab: true, tabCents: 30 });
      expect(out.body.tab.taxCents).toBeUndefined();
      expect(await lineOf(templateId)).toEqual({ amount_cents: 30, tax_cents: 0, tax_rate_bps: null, tax_location_code: null });
      expect(state.rateAsks).toBe(0);
    });
  });

  it('with no address on file it asks for a ZIP, a bad ZIP says so, and an unanswered rate refuses: nothing goes on the tab in any of them', async () => {
    bothOn();
    const { instanceId, templateId } = await product('ask', 30);
    const who = await buyer('tst-ask');
    await withMocks(RATE, async (state) => {
      const q = await quote(who, instanceId);
      expect(q.body.tabOffer).toEqual({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 30, taxUnknown: true }); // a look never refuses; it does not promise a figure
      const ask = await buy(who, instanceId);
      expect(ask.response.status).toBe(400);
      expect(ask.body.code).toBe('tax_zip_needed');
      const bad = await buy(who, instanceId, { taxZip: 'abc' });
      expect(bad.response.status).toBe(400);
      expect(bad.body.code).toBe('tax_zip_invalid');
      expect(state.stripe).toHaveLength(0);
    });
    await withMocks(null, async () => {
      const down = await buy(who, instanceId, { taxZip: '98199' }); // no stored answer for this ZIP either
      expect(down.response.status).toBe(503);
      expect(down.body.code).toBe('tax_unavailable');
    });
    expect(await count('SELECT COUNT(*) AS n FROM purchase_tab_lines WHERE template_id = ?', templateId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM purchase_tabs WHERE user_id = ?', who.userId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM owned_avatars WHERE template_id = ?', templateId)).toBe(0);
  });

  it('a product that cannot go on a tab is told so without being asked for a ZIP', async () => {
    bothOn();
    const { instanceId } = await product('big', 60);
    const who = await buyer('tst-big');
    await withMocks(RATE, async (state) => {
      const out = await buy(who, instanceId);
      expect(out.response.status).toBe(400);
      expect(out.body.code).toBe('tab_not_available');
      expect(state.rateAsks).toBe(0);
    });
  });

  it('the cap counts the tax: a product whose tax takes the tab to the card minimum is one card payment of the whole, each line with its own tax', async () => {
    bothOn();
    const first = await product('cap-a', 40);
    const second = await product('cap-b', 5);
    const who = await buyer('tst-cap', { home: SEATTLE });
    await withMocks(RATE_STREET, async (state) => {
      const a = await buy(who, first.instanceId);
      expect(a.body.tab, JSON.stringify(a.body)).toMatchObject({ onTab: true, tabCents: 44, taxCents: 4 }); // 40 cents carries 4
      // 5 more cents would fit under the cap (49); its cent of tax makes it 50, so the offer is a charge, and the Buy charges.
      const q = await quote(who, second.instanceId);
      expect(q.body.tabOffer).toEqual({ action: 'charge', hasCard: true, tabCents: 44, chargeCents: 50, taxCents: 1 });
      const b = await buy(who, second.instanceId);
      expect(b.response.status, JSON.stringify(b.body)).toBe(201);
      expect(b.body.tab).toMatchObject({ onTab: false, charged: true, taxCents: 1 });
      const made = state.stripe.find((c) => c.path === 'payment_intents');
      expect(made.form.get('amount')).toBe('50');
      expect(state.stripe.find((c) => c.path.endsWith('/confirm')).form.get('off_session')).toBe('true'); // said on the confirm, where Stripe takes it
      // The orders that came of it: each keeps its price and its tax apart, and the shares are on the price alone.
      const { results } = await env.DB.prepare('SELECT template_id, total_cents, tax_cents, tax_rate_bps, tax_location_code, commission_cents FROM purchases WHERE buyer_user_id = ? ORDER BY total_cents DESC').bind(who.userId).all();
      expect(results).toEqual([
        { template_id: first.templateId, total_cents: 40, tax_cents: 4, tax_rate_bps: 1055, tax_location_code: 1726, commission_cents: 1 },
        { template_id: second.templateId, total_cents: 5, tax_cents: 1, tax_rate_bps: 1055, tax_location_code: 1726, commission_cents: 0 },
      ]);
      expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE user_id = ?').bind(who.userId).first()).state).toBe('settled');
      // The seller is sent the prices less the commission, never the tax: 40 - 1 and 5 - 0.
      const transfers = state.stripe.filter((c) => c.path === 'transfers').map((c) => Number(c.form.get('amount')));
      expect(transfers.reduce((sum, n) => sum + n, 0)).toBe(44);
    });
  });

  it('a product that reaches the card minimum by itself once taxed is not a tab purchase: the quote does not call it too small, and the Buy says a card can take it', async () => {
    bothOn();
    const { instanceId, templateId } = await product('alone', 47);
    const who = await buyer('tst-alone', { home: SEATTLE });
    await withMocks(RATE_STREET, async () => {
      const q = await quote(who, instanceId);
      expect(q.body.tabOffer).toBeUndefined();
      expect(q.body.belowCardMinimum).toBe(false); // 47 cents and 5 of tax is 52: a card takes it
      const out = await buy(who, instanceId);
      expect(out.response.status).toBe(400);
      expect(out.body).toMatchObject({ code: 'tab_not_available', reason: 'card_can_take_it' });
      expect(await count('SELECT COUNT(*) AS n FROM purchase_tab_lines WHERE template_id = ?', templateId)).toBe(0);
    });
    // The same product for a buyer who is not taxed is under the minimum, and goes on a tab as before.
    const other = await buyer('tst-alone-ny');
    await withMocks(RATE, async () => {
      const out = await buy(other, instanceId, { taxZip: '10001' });
      expect(out.body.tab, JSON.stringify(out.body)).toMatchObject({ onTab: true, tabCents: 47 });
    });
  });

  it('each switch still stands alone: sales tax on with tabs off offers no tab and answers a tab Buy 404', async () => {
    env.SALES_TAX_ENABLED = 'true';
    const { instanceId } = await product('apart', 30);
    const who = await buyer('tst-apart', { home: SEATTLE });
    await withMocks(RATE_STREET, async () => {
      expect((await buy(who, instanceId)).response.status).toBe(404);
      const q = await quote(who, instanceId);
      expect(q.body.tabOffer).toBeUndefined();
      expect(q.body.belowCardMinimum).toBe(true); // 30 cents and 3 of tax is still too small for a card
    });
  });

  it('with sales tax off a tab Buy is what it was: no lookup, no tax on the line or in the answer', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const { instanceId, templateId } = await product('off', 30);
    const who = await buyer('tst-off', { home: SEATTLE });
    await withMocks(RATE_STREET, async (state) => {
      const q = await quote(who, instanceId);
      expect(q.body.tabOffer).toEqual({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 30 });
      const out = await buy(who, instanceId);
      expect(out.body.tab).toEqual({ onTab: true, tabId: out.body.tab.tabId, tabCents: 30, productName: 'Thing off' });
      expect(await lineOf(templateId)).toEqual({ amount_cents: 30, tax_cents: 0, tax_rate_bps: null, tax_location_code: null });
      expect(state.rateAsks).toBe(0);
    });
  });
});
