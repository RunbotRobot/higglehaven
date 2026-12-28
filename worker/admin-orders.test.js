// #5905 (slice 1): the Orders read in the admin dashboard: a list of orders and one order's breakdown, from stored columns and the refund's own functions.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin } from './test-helpers.js';
import { orderBreakdown, orderStates, ADMIN_ORDERS_LIMIT } from './lib/admin-orders.js';
import { refundAmountCents } from './lib/purchase-record.js';

let admin;
let viewer;
let buyer;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('orders-admin');
  viewer = await signupBuilder('orders-viewer');
  await env.DB.prepare('UPDATE users SET is_admin_viewer = 1 WHERE email = ?').bind(viewer.email).run();
  buyer = await signupBuilder('orders-buyer');
});

const lineOf = (lines, key) => lines.find((l) => l.key === key);

describe('orderBreakdown', () => {
  // A card order of $14.00 made with the payment choice on (#5139): the price the shares are taken on is $13.29, a card added $0.71.
  const cardOrder = {
    purchase_id: 'p1', order_code: 'HH-AAAA', product_name: 'Lamp', quantity: 1, total_cents: 1329, commission_cents: 40, builder_share_cents: 13,
    platform_share_cents: 27, tax_cents: 0, card_charge_cents: 71, bank_discount_cents: 0, payment_method: 'card', payment_intent_id: 'pi_1',
  };

  it('lays a card order out so that what was paid and where the price went add up', () => {
    const out = orderBreakdown(cardOrder);
    expect(out.paid.chargedCents).toBe(1400);
    expect(out.paid.lines.map((l) => [l.key, l.cents])).toEqual([['price', 1329], ['card_charge', 71]]);
    expect(lineOf(out.shares.lines, 'seller').cents).toBe(1329 - 40);
    expect(lineOf(out.shares.lines, 'builder').cents).toBe(13);
    expect(lineOf(out.shares.lines, 'platform').cents).toBe(27);
    expect(out.shares.addUp).toBe(true);
    expect(out.method).toBe('card');
    expect(out.refund).toBeUndefined();
  });

  it('says what a refund sent back and what did not come back, from the refund\'s own functions', () => {
    const out = orderBreakdown({ ...cardOrder, refunded_at: '2026-12-23T00:00:00Z' });
    const sentBack = refundAmountCents(1329);
    expect(lineOf(out.refund.lines, 'sent_back')).toMatchObject({ cents: sentBack, source: 'worked_out' });
    expect(lineOf(out.refund.lines, 'not_back').cents).toBe(1400 - sentBack);
    expect(lineOf(out.refund.lines, 'card_companies_keep').cents).toBeGreaterThan(0);
    expect(out.states).toContain('refunded');
  });

  it('a price-model card order: the card companies keep the card charge and the part of the price not sent back, and the lines agree', () => {
    const out = orderBreakdown({ ...cardOrder, total_cents: 2000, card_charge_cents: 70, commission_cents: 60, builder_share_cents: 20, platform_share_cents: 40, seller_share_units: 1940, refunded_at: 'x' });
    const kept = lineOf(out.refund.lines, 'card_companies_keep').cents;
    expect(kept).toBe(90);
    expect(lineOf(out.refund.lines, 'not_back').cents).toBe(kept);
  });

  it('returns all the sales tax on a refund and starts from the gross the refund recorded', () => {
    const out = orderBreakdown({ ...cardOrder, tax_cents: 130, refunded_at: 'x', refund_gross_cents: 1000 });
    expect(lineOf(out.refund.lines, 'gross').cents).toBe(1000);
    expect(lineOf(out.refund.lines, 'sent_back').cents).toBe(refundAmountCents(1000) + 130);
  });

  it('a bank order, a free order and a tab order read as what they are, and a bank discount is not added to what was paid', () => {
    const bank = orderBreakdown({ ...cardOrder, payment_method: 'bank', card_charge_cents: 0, bank_discount_cents: 70, total_cents: 2000 });
    expect(bank.method).toBe('bank');
    expect(bank.paid.chargedCents).toBe(2000);
    expect(orderBreakdown({ purchase_id: 'p2', total_cents: 0, quantity: 1 }).method).toBeNull();
    expect(orderStates({ tab_id: 't1', total_cents: 30 })).toEqual(['on a tab', 'tab not yet collected']);
  });

  it('never carries an address, a token or an email', () => {
    const text = JSON.stringify(orderBreakdown({ ...cardOrder, shipping_address_json: '{"line1":"1 Main"}', tracking_number: 'T1', delivery_confirm_token_hash: 'h' }));
    expect(text).not.toMatch(/Main|T1|"h"|@/);
  });
});

describe('the Orders routes', () => {
  const addOrder = (id, { code, name = 'Lamp', total = 500, commission = 15, seller = 'orders-seller-name', buyerId = null, refunded = null } = {}) => env.DB.prepare(`
    INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, buyer_user_id, buyer_label, unit_price_cents, quantity, total_cents,
      commission_cents, builder_share_cents, platform_share_cents, product_name, seller_name, order_code, payment_intent_id, payment_method, refunded_at)
    VALUES (?, 'i', 't', NULL, ?, 'someone', ?, 1, ?, ?, 5, ?, ?, ?, ?, ?, 'card', ?)
  `).bind(id, buyerId, total, total, commission, commission - 5, name, seller, code ?? null, `pi_${id}`, refunded).run();

  it('refuses a signed-out caller and an ordinary person', async () => {
    expect((await api('/auth/admin-orders')).response.status).toBe(401);
    expect((await api('/auth/admin-orders', buyer.session())).response.status).toBe(403);
    expect((await api('/auth/admin-order?id=x', buyer.session())).response.status).toBe(403);
  });

  it('lists the newest orders, finds one by code, product, seller or buyer, and a look-only admin reads it', async () => {
    const me = await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(buyer.email).first();
    await addOrder('ord-1', { code: 'HH-ONE1', name: 'Zebra lamp', buyerId: me.user_id });
    await addOrder('ord-2', { code: 'HH-TWO2', name: 'Plain chair', refunded: '2026-12-23T00:00:00Z' });
    const all = await api('/auth/admin-orders', admin.session());
    expect(all.response.status).toBe(200);
    expect(all.body.limit).toBe(ADMIN_ORDERS_LIMIT);
    expect(all.body.totalCount).toBe(all.body.orders.length);
    const byCode = await api('/auth/admin-orders?q=HH-ONE1', admin.session());
    expect(byCode.body.orders.map((o) => o.purchaseId)).toEqual(['ord-1']);
    expect((await api('/auth/admin-orders?q=zebra', admin.session())).body.orders.map((o) => o.purchaseId)).toEqual(['ord-1']);
    expect((await api('/auth/admin-orders?q=orders-buyer', admin.session())).body.orders.map((o) => o.purchaseId)).toContain('ord-1');
    expect((await api('/auth/admin-orders?q=%25', admin.session())).body.orders).toEqual([]); // a percent sign is a character, not a wildcard
    const asViewer = await api('/auth/admin-orders?q=HH-TWO2', viewer.session());
    expect(asViewer.response.status).toBe(200);
    expect(asViewer.body.orders[0].states).toContain('refunded');
  });

  it('opens one order by id or code with its breakdown, and answers 404 for none', async () => {
    const byId = await api('/auth/admin-order?id=ord-2', admin.session());
    expect(byId.response.status).toBe(200);
    expect(byId.body).toMatchObject({ purchaseId: 'ord-2', orderCode: 'HH-TWO2', product: 'Plain chair' });
    expect(byId.body.refund.lines.find((l) => l.key === 'sent_back').cents).toBe(refundAmountCents(500));
    expect((await api('/auth/admin-order?id=HH-ONE1', viewer.session())).body.purchaseId).toBe('ord-1');
    expect((await api('/auth/admin-order?id=nope', admin.session())).response.status).toBe(404);
    expect((await api('/auth/admin-order', admin.session())).response.status).toBe(400);
  });

  it('marks the orders whose seller deleted their account, offers only the actions that apply, and can list just those', async () => {
    await addOrder('ord-gone', { code: 'HH-GONE', name: 'Orphan lamp' });
    await env.DB.prepare("UPDATE purchases SET seller_id = 'deleted-seller' WHERE purchase_id = 'ord-gone'").run();
    await addOrder('ord-live', { code: 'HH-LIVE', name: 'Live lamp' });
    const gone = await api('/auth/admin-order?id=ord-gone', admin.session());
    expect(gone.body.sellerGone).toBe(true);
    expect(gone.body.actions).toEqual({ refund: true, markShipped: true });
    expect(gone.body.states).toContain('seller account deleted');
    expect((await api('/auth/admin-order?id=ord-live', admin.session())).body.actions).toBeUndefined();
    const only = await api('/auth/admin-orders?sellerGone=1', admin.session());
    expect(only.body.orders.map((o) => o.purchaseId)).toEqual(['ord-gone']);
    expect(only.body.totalCount).toBe(1);
    await env.DB.prepare("UPDATE purchases SET refunded_at = '2026-12-28T00:00:00Z' WHERE purchase_id = 'ord-gone'").run();
    expect((await api('/auth/admin-order?id=ord-gone', admin.session())).body.actions).toEqual({ refund: false, markShipped: false });
    await env.DB.prepare("UPDATE purchases SET refunded_at = NULL, is_digital_good = 1 WHERE purchase_id = 'ord-gone'").run();
    expect((await api('/auth/admin-order?id=ord-gone', admin.session())).body.actions.markShipped).toBe(false);
  });
});
