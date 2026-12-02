import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupSeller, signupAdmin } from './test-helpers.js';

// #4823 slice 2: "Refund open orders" on a suspended seller. Stripe is not configured in this suite, so these purchases
// carry no payment intent (the reversal is the local row plus the commission clawback, as for a no-card refund).
let admin;
let viewer;
let host;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('sro-admin');
  viewer = await signupBuilder('sro-viewer');
  await env.DB.prepare('UPDATE users SET is_admin_viewer = 1 WHERE email = ?').bind(viewer.email).run();
  host = await signupBuilder('sro-host');
});

const userIdOf = async (email) => (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(email).first()).user_id;
async function order(id, seller, buyer, { totalCents = 1000, shipped = false, digital = false, paidOut = false, refundedPart = 0 } = {}) {
  await env.DB.prepare(`
    INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_builder_id, unit_price_cents, quantity,
      total_cents, commission_cents, builder_share_cents, platform_share_cents, product_name, shipped_at, is_digital_good, paid_out_at, refunded_amount_cents)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 20, 10, 10, 'Thing', ?, ?, ?, ?)
  `).bind(id, `inst-${id}`, `tpl-${id}`, host.builderId, seller.sellerId, buyer.builderId, totalCents, totalCents,
    shipped ? '2026-11-01T00:00:00Z' : null, digital ? 1 : 0, paidOut ? '2026-11-02T00:00:00Z' : null, refundedPart).run();
}
const suspend = (seller) => api('/auth/suspend-account', admin.session({ method: 'POST', body: JSON.stringify({ email: seller.email, reason: 'r' }) }));
const look = async (userId, who = admin) => api(`/suspensions/${userId}/refund-open-orders`, who.session());
const post = (userId, body, who = admin) => api(`/suspensions/${userId}/refund-open-orders`, who.session({ method: 'POST', body: JSON.stringify(body) }));

describe('Refund open orders on a suspended seller (#4823)', () => {
  it('is refused unless the seller is suspended, and for anyone who is not a full admin', async () => {
    const seller = await signupSeller('sro-seller-a');
    const userId = await userIdOf(seller.email);
    expect((await look(userId)).response.status).toBe(409); // not suspended
    expect((await look('user-none')).response.status).toBe(404);
    await suspend(seller);
    const person = await signupBuilder('sro-person-a');
    expect((await look(userId, person)).response.status).toBe(403);
    expect((await post(userId, { expectedCount: 0, expectedRefundCents: 0 }, person)).response.status).toBe(403);
    expect((await look(userId, viewer)).response.status).toBe(200);
    expect((await post(userId, { expectedCount: 0, expectedRefundCents: 0 }, viewer)).response.status).toBe(403);
  });

  it('names the count and total over open physical orders only, and refuses a stale confirmation', async () => {
    const seller = await signupSeller('sro-seller-b');
    const userId = await userIdOf(seller.email);
    const buyer = await signupBuilder('sro-buyer-b');
    await order('sro-b-open1', seller, buyer, { totalCents: 1000 });
    await order('sro-b-open2', seller, buyer, { totalCents: 500 });
    await order('sro-b-shipped', seller, buyer, { shipped: true });
    await order('sro-b-digital', seller, buyer, { digital: true });
    await order('sro-b-paidout', seller, buyer, { totalCents: 700, paidOut: true });
    await order('sro-b-part', seller, buyer, { totalCents: 800, refundedPart: 100 });
    await suspend(seller);

    const looked = await look(userId);
    expect(looked.body.refundOpenOrders).toMatchObject({
      refundCount: 2, orderTotalCents: 1500, refundCents: 990 + 495,
      platformCount: 1, platformOrderTotalCents: 700, platformRefundCents: 693, notRefundableCount: 1, notRefundableCents: 800,
    });
    expect((await post(userId, {})).response.status).toBe(400);
    expect((await post(userId, { expectedCount: 3, expectedRefundCents: 1485 })).response.status).toBe(409);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM purchases WHERE seller_id = ? AND refunded_at IS NOT NULL").bind(seller.sellerId).first()).n).toBe(0);
  });

  it('refunds the listed orders once, tells each buyer why, logs it, and leaves the paid-out line for its own confirmation', async () => {
    const seller = await signupSeller('sro-seller-c');
    const userId = await userIdOf(seller.email);
    const buyer = await signupBuilder('sro-buyer-c');
    await order('sro-c-1', seller, buyer, { totalCents: 1000 });
    await order('sro-c-2', seller, buyer, { totalCents: 600, paidOut: true });
    await suspend(seller);

    const done = await post(userId, { expectedCount: 1, expectedRefundCents: 990 });
    expect(done.response.status).toBe(200);
    expect(done.body).toMatchObject({ refunded: 1, refundedCents: 990, failed: 0 });
    expect(done.body.refundOpenOrders).toMatchObject({ refundCount: 0, platformCount: 1, platformRefundCents: 594 });
    const rows = await env.DB.prepare('SELECT purchase_id, refunded_at FROM purchases WHERE seller_id = ?').bind(seller.sellerId).all();
    expect(rows.results.find((r) => r.purchase_id === 'sro-c-1').refunded_at).toBeTruthy();
    expect(rows.results.find((r) => r.purchase_id === 'sro-c-2').refunded_at).toBeNull();
    const notes = (await api('/notifications?limit=20', buyer.session())).body.notifications.map((n) => n.message);
    expect(notes.some((m) => m.includes('was refunded') && m.includes('the seller could not ship it'))).toBe(true);
    const log = await env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'suspended_seller_refund_orders' AND target_id = ?").bind(userId).first();
    expect(JSON.parse(log.detail_json)).toMatchObject({ refunded: 1, refundedCents: 990, remaining: 0 });

    // Again: nothing left on this line, nobody is refunded twice.
    const again = await post(userId, { expectedCount: 0, expectedRefundCents: 0 });
    expect(again.body).toMatchObject({ refunded: 0, failed: 0 });

    // The second line is its own confirmation and is logged as the platform's money.
    const platform = await post(userId, { line: 'platform', expectedCount: 1, expectedRefundCents: 594 });
    expect(platform.response.status).toBe(200);
    expect(platform.body).toMatchObject({ refunded: 1, refundedCents: 594, failed: 0 });
    const platformLog = await env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'suspended_seller_refund_platform' AND target_id = ?").bind(userId).first();
    expect(JSON.parse(platformLog.detail_json)).toMatchObject({ platformFundedCents: 594 });
  });

  it('refuses once the suspension is lifted', async () => {
    const seller = await signupSeller('sro-seller-d');
    const userId = await userIdOf(seller.email);
    const buyer = await signupBuilder('sro-buyer-d');
    await order('sro-d-1', seller, buyer);
    await suspend(seller);
    expect((await look(userId)).response.status).toBe(200);
    await api('/auth/unsuspend-account', admin.session({ method: 'POST', body: JSON.stringify({ email: seller.email }) }));
    expect((await post(userId, { expectedCount: 1, expectedRefundCents: 990 })).response.status).toBe(409);
  });

  it('lists the suspended sellers that have open orders, to a full or look-only admin only', async () => {
    const seller = await signupSeller('sro-seller-e');
    const quiet = await signupSeller('sro-seller-e-quiet');
    const buyer = await signupBuilder('sro-buyer-e');
    await order('sro-e-1', seller, buyer);
    await order('sro-e-2', seller, buyer);
    await order('sro-e-shipped', quiet, buyer, { shipped: true });
    await order('sro-e-notsusp', await signupSeller('sro-seller-e-free'), buyer);
    await suspend(seller);
    await suspend(quiet);
    const list = await api('/suspensions/refund-open-orders', admin.session());
    expect(list.response.status).toBe(200);
    const mine = list.body.sellers.filter((x) => x.sellerName.startsWith('sro-seller-e'));
    expect(mine).toHaveLength(1); // not the one with nothing open, not the one who is not suspended
    expect(mine[0]).toMatchObject({ sellerName: 'sro-seller-e', openOrders: 2, userId: await userIdOf(seller.email) });
    expect((await api('/suspensions/refund-open-orders', viewer.session())).response.status).toBe(200);
    expect((await api('/suspensions/refund-open-orders', (await signupBuilder('sro-person-e')).session())).response.status).toBe(403);
  });

  // #5005: the button end to end through Stripe's mock. A card order whose price included shipping goes back as one amount, 99%
  // of the whole price, and the figure the confirmation showed first is the figure Stripe was asked for; a second press asks Stripe for nothing.
  it('asks Stripe for 99% of the whole price, shipping included, once', async () => {
    const seller = await signupSeller('sro-seller-z');
    const userId = await userIdOf(seller.email);
    const buyer = await signupBuilder('sro-buyer-z');
    await order('sro-z-1', seller, buyer, { totalCents: 1500 });
    await env.DB.prepare("UPDATE purchases SET payment_intent_id = 'pi_sro_d1', shipping_cents = 500 WHERE purchase_id = 'sro-z-1'").run();
    await suspend(seller);
    const originalFetch = globalThis.fetch;
    const calls = [];
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    globalThis.fetch = async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (!url.includes('stripe.com')) return originalFetch(input, init);
      calls.push({ url, body: String(init?.body || '') });
      return new Response(JSON.stringify({ id: 're_sro_d' }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    try {
      expect((await look(userId)).body.refundOpenOrders).toMatchObject({ refundCount: 1, orderTotalCents: 1500, refundCents: 1485 });
      const done = await post(userId, { expectedCount: 1, expectedRefundCents: 1485 });
      expect(done.body).toMatchObject({ refunded: 1, refundedCents: 1485, failed: 0 });
      const refunds = calls.filter((c) => c.url.endsWith('/refunds'));
      expect(refunds).toHaveLength(1);
      expect(refunds[0].body).toContain('amount=1485');
      expect(refunds[0].body).toContain('payment_intent=pi_sro_d1');
      await post(userId, { expectedCount: 0, expectedRefundCents: 0 });
      expect(calls.filter((c) => c.url.endsWith('/refunds'))).toHaveLength(1);
    } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
  });
});
