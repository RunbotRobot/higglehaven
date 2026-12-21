// #5135: the purchase quote says whether a small digital product can go on the shopper's tab. Read only; off unless TAB_PURCHASES_ENABLED.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { tabOfferFor } from './lib/tab-offer.js';

let seller;
let host;
let landletId;
let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('to-admin')).session;
  seller = await signupSeller('to-seller');
  host = await signupAdmin('to-host');
  landletId = 'to-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_to', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

afterEach(() => { env.TAB_PURCHASES_ENABLED = undefined; });

async function product(tag, priceCents, category = 'avatar') {
  const templateId = `to-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `to-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return { instanceId, templateId };
}

async function buyerWith(label, { tab = null, card = false } = {}) {
  const buyer = await signupAdmin(label);
  const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(buyer.builderId).first();
  if (tab) await env.DB.prepare('INSERT INTO purchase_tabs (tab_id, user_id, state, amount_cents) VALUES (?, ?, ?, ?)').bind(`tab-${crypto.randomUUID()}`, userId, tab.state, tab.cents).run();
  if (card) {
    await env.DB.prepare("INSERT INTO tab_cards (user_id, stripe_customer_id, payment_method_id, card_brand, card_last4, agreed_at, confirmed_at) VALUES (?, ?, 'pm_x', 'visa', '4242', ?, ?)")
      .bind(userId, `cus_${crypto.randomUUID()}`, new Date().toISOString(), new Date().toISOString()).run();
  }
  return buyer;
}

async function quote(instanceId, buyer) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  try {
    const out = await api(`/instances/${instanceId}/purchase-quote`, buyer.session());
    expect(out.response.status).toBe(200);
    return out.body;
  } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}

describe('the tab offer in the quote (#5135)', () => {
  it('says nothing while tabs are off, so the quote is what it always was', async () => {
    const { instanceId } = await product('off', 30);
    const body = await quote(instanceId, await buyerWith('to-buyer-off'));
    expect(body.belowCardMinimum).toBe(true);
    expect('tabOffer' in body).toBe(false);
  });

  it('offers the tab for a small digital product, with whether a card is saved yet', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const { instanceId } = await product('add', 30);
    expect((await quote(instanceId, await buyerWith('to-buyer-nocard'))).tabOffer).toEqual({ action: 'add', hasCard: false, tabCents: 0, newTabCents: 30 });
    expect((await quote(instanceId, await buyerWith('to-buyer-card', { card: true }))).tabOffer).toEqual({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 30 });
  });

  it('adds to an open tab while it stays under the minimum, and says it is one card payment when it would reach it', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const { instanceId } = await product('room', 9);
    expect((await quote(instanceId, await buyerWith('to-buyer-room', { tab: { state: 'open', cents: 40 }, card: true }))).tabOffer)
      .toEqual({ action: 'add', hasCard: true, tabCents: 40, newTabCents: 49 });
    const { instanceId: other } = await product('reach', 10);
    expect((await quote(other, await buyerWith('to-buyer-reach', { tab: { state: 'open', cents: 40 }, card: true }))).tabOffer)
      .toEqual({ action: 'charge', hasCard: true, tabCents: 40, chargeCents: 50 });
  });

  it('refuses while the account\'s tab is failed or charging, and says which', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const { instanceId } = await product('busy', 10);
    expect((await quote(instanceId, await buyerWith('to-buyer-failed', { tab: { state: 'failed', cents: 30 }, card: true }))).tabOffer)
      .toEqual({ action: 'refuse', hasCard: true, reason: 'tab_failed' });
    expect((await quote(instanceId, await buyerWith('to-buyer-charging', { tab: { state: 'charging', cents: 30 }, card: true }))).tabOffer)
      .toEqual({ action: 'refuse', hasCard: true, reason: 'tab_charging' });
  });

  it('offers a failed tab a collection again when the product reaches the minimum', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const { instanceId } = await product('failed-reach', 20);
    expect((await quote(instanceId, await buyerWith('to-buyer-failed-reach', { tab: { state: 'failed', cents: 30 }, card: true }))).tabOffer)
      .toEqual({ action: 'charge', hasCard: true, tabCents: 30, chargeCents: 50 });
  });

  it('does not offer it for a seller who turned tabs off, or a price at or over the minimum', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const { instanceId } = await product('seller-off', 20);
    await env.DB.prepare('UPDATE sellers SET accepts_tab = 0 WHERE seller_id = ?').bind(seller.sellerId).run();
    try {
      expect('tabOffer' in (await quote(instanceId, await buyerWith('to-buyer-selleroff')))).toBe(false);
    } finally { await env.DB.prepare('UPDATE sellers SET accepts_tab = 1 WHERE seller_id = ?').bind(seller.sellerId).run(); }
    const { instanceId: big } = await product('big', 50);
    expect('tabOffer' in (await quote(big, await buyerWith('to-buyer-big')))).toBe(false);
  });

  it('answers null for products that are not tabbable at all', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const buyer = await buyerWith('to-buyer-null');
    const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(buyer.builderId).first();
    for (const template of [{ price_cents: 0, seller_id: seller.sellerId }, { price_cents: 20, seller_id: null }, { price_cents: 20, seller_id: 'no-such-seller' }]) {
      expect(await tabOfferFor(env, env.DB, { userId, template: { ...template, category: 'avatar', metadata_json: '{}' } })).toBeNull();
    }
    // A digital good that is not an avatar or an animation has nothing to grant at once, so it is not offered; a stocked one is not either.
    expect(await tabOfferFor(env, env.DB, { userId, template: { price_cents: 20, seller_id: seller.sellerId, category: 'decor', metadata_json: '{"digitalGoodDisclaimer":true}' } })).toBeNull();
    expect(await tabOfferFor(env, env.DB, { userId, template: { price_cents: 20, seller_id: seller.sellerId, category: 'avatar', stock_quantity: 5, metadata_json: '{}' } })).toBeNull();
    expect(await tabOfferFor(env, env.DB, { userId, template: { price_cents: 20, seller_id: seller.sellerId, category: 'animation', metadata_json: '{}' } })).toMatchObject({ action: 'add' });
  });
});
