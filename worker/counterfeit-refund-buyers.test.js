import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { clawBackPurchaseCommission } from './lib/purchase-lifecycle.js';
import { api, signupBuilder, signupSeller, signupAdmin } from './test-helpers.js';

// #4376: "Refund buyers" on an approved counterfeit flag. Stripe is never configured in this suite, so these purchases
// carry no payment intent: the reversal is the local row plus the commission clawback, the same as a no-card refund.
let admin;
let viewer;
let host;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('cfr-admin');
  viewer = await signupBuilder('cfr-viewer');
  await env.DB.prepare('UPDATE users SET is_admin_viewer = 1 WHERE email = ?').bind(viewer.email).run();
  host = await signupBuilder('cfr-host');
});

async function makeListing(id, seller) {
  const created = await api('/catalog', seller.session({
    method: 'POST',
    body: JSON.stringify({ templateId: id, name: `Fake ${id}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000, sellerId: seller.sellerId }),
  }));
  expect(created.response.status).toBe(201);
}
async function approveFlag(id) {
  const flagger = await signupBuilder(`cfr-flagger-${id}`);
  await api(`/catalog/${id}/flags`, flagger.session({ method: 'POST', body: JSON.stringify({}) }));
  const resolved = await api(`/catalog/${id}/flags/resolve`, admin.session({ method: 'POST', body: JSON.stringify({ action: 'approve' }) }));
  expect(resolved.response.status).toBe(200);
}
async function buy(id, n, { totalCents = 1000, buyer, paidOut = false, refundedPart = 0 } = {}) {
  await env.DB.prepare(`
    INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, buyer_builder_id, unit_price_cents, quantity,
      total_cents, commission_cents, builder_share_cents, platform_share_cents, paid_out_at, refunded_amount_cents)
    VALUES (?, 'cfr-instance', ?, ?, ?, ?, 1, ?, 20, 10, 10, ?, ?)
  `).bind(`${id}-p${n}`, id, host.builderId, buyer?.builderId ?? null, totalCents, totalCents, paidOut ? '2026-01-01T00:00:00Z' : null, refundedPart).run();
}
const post = (id, body, who = admin) => api(`/product-flags/${id}/refund-buyers`, who.session({ method: 'POST', body: JSON.stringify(body) }));

describe('Refund buyers on an approved counterfeit flag (#4376)', () => {
  it('is refused before the flag is approved, and for anyone who is not a full admin', async () => {
    const seller = await signupSeller('cfr-seller-a');
    await makeListing('cfr-a', seller);
    expect((await api('/product-flags/cfr-a/refund-buyers', admin.session())).response.status).toBe(409);
    await approveFlag('cfr-a');
    const person = await signupBuilder('cfr-person-a');
    expect((await api('/product-flags/cfr-a/refund-buyers', person.session())).response.status).toBe(403);
    expect((await post('cfr-a', { expectedCount: 0, expectedRefundCents: 0 }, person)).response.status).toBe(403);
    // A look-only admin sees what it would do, and the server refuses the action.
    expect((await api('/product-flags/cfr-a/refund-buyers', viewer.session())).response.status).toBe(200);
    expect((await post('cfr-a', { expectedCount: 0, expectedRefundCents: 0 }, viewer)).response.status).toBe(403);
    expect((await api('/product-flags/nope/refund-buyers', admin.session())).response.status).toBe(404);
  });

  it('names the count and total, keeps paid-out and part-refunded orders apart, and refuses a stale confirmation', async () => {
    const seller = await signupSeller('cfr-seller-b');
    await makeListing('cfr-b', seller);
    const b1 = await signupBuilder('cfr-buyer-b1');
    await buy('cfr-b', 1, { buyer: b1, totalCents: 1000 });
    await buy('cfr-b', 2, { totalCents: 500 });
    await buy('cfr-b', 3, { totalCents: 700, paidOut: true });
    await buy('cfr-b', 4, { totalCents: 800, refundedPart: 100 });
    await approveFlag('cfr-b');

    const looked = await api('/product-flags/cfr-b/refund-buyers', admin.session());
    expect(looked.body.refundBuyers).toMatchObject({
      refundCount: 2, orderTotalCents: 1500, refundCents: 990 + 495, productName: 'Fake cfr-b',
      // #4422: the paid-out order is the second line; only the part-refunded one is left to neither.
      platformCount: 1, platformOrderTotalCents: 700, platformRefundCents: 693, notRefundableCount: 1, notRefundableCents: 800,
    });

    const missing = await post('cfr-b', {});
    expect(missing.response.status).toBe(400);
    const stale = await post('cfr-b', { expectedCount: 3, expectedRefundCents: 1485 });
    expect(stale.response.status).toBe(409);
    const untouched = await env.DB.prepare("SELECT COUNT(*) AS n FROM purchases WHERE template_id = 'cfr-b' AND refunded_at IS NOT NULL").first();
    expect(untouched.n).toBe(0);
  });

  it('refunds the listed buyers once, claws back the commission, tells the buyer why, and logs it', async () => {
    const seller = await signupSeller('cfr-seller-c');
    await makeListing('cfr-c', seller);
    const buyer = await signupBuilder('cfr-buyer-c');
    await buy('cfr-c', 1, { buyer, totalCents: 1000 });
    await buy('cfr-c', 2, { totalCents: 600, paidOut: true });
    await approveFlag('cfr-c');
    const before = await env.DB.prepare('SELECT higgles_balance_cents AS b FROM builders WHERE builder_id = ?').bind(host.builderId).first();

    const done = await post('cfr-c', { expectedCount: 1, expectedRefundCents: 990 });
    expect(done.response.status).toBe(200);
    expect(done.body).toMatchObject({ refunded: 1, refundedCents: 990, failed: 0 });
    expect(done.body.refundBuyers).toMatchObject({ refundCount: 0, platformCount: 1, platformRefundCents: 594, notRefundableCount: 0 });

    const rows = await env.DB.prepare('SELECT purchase_id, refunded_at FROM purchases WHERE template_id = ?').bind('cfr-c').all();
    expect(rows.results.find((r) => r.purchase_id === 'cfr-c-p1').refunded_at).toBeTruthy();
    expect(rows.results.find((r) => r.purchase_id === 'cfr-c-p2').refunded_at).toBeNull();
    const after = await env.DB.prepare('SELECT higgles_balance_cents AS b FROM builders WHERE builder_id = ?').bind(host.builderId).first();
    expect(before.b - after.b).toBe(10);
    const note = await env.DB.prepare("SELECT message, kind FROM notifications WHERE builder_id = ? AND message LIKE '%was refunded%'").bind(buyer.builderId).first();
    expect(note.message).toContain('$10.00');
    expect(note.kind).toBe('purchases'); // #4498: a refund notice opens My purchases
    expect(note.message).toContain('confirmed counterfeit report');
    const log = await env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'counterfeit_refund_buyers' AND target_id = 'cfr-c'").first();
    expect(JSON.parse(log.detail_json)).toMatchObject({ refunded: 1, refundedCents: 990, remaining: 0, notRefundableCount: 0 });

    // Pressing it again changes nothing: nothing is left to refund and nobody is refunded twice.
    const again = await post('cfr-c', { expectedCount: 0, expectedRefundCents: 0 });
    expect(again.body).toMatchObject({ refunded: 0, failed: 0 });
    const clawback = await env.DB.prepare('SELECT higgles_balance_cents AS b FROM builders WHERE builder_id = ?').bind(host.builderId).first();
    expect(clawback.b).toBe(after.b);
  });

  it('does a bounded batch and says how many are left, so pressing again carries on', async () => {
    const seller = await signupSeller('cfr-seller-d');
    await makeListing('cfr-d', seller);
    for (let n = 1; n <= 10; n += 1) await buy('cfr-d', n, { totalCents: 1000 });
    await approveFlag('cfr-d');
    const first = await post('cfr-d', { expectedCount: 10, expectedRefundCents: 9900 });
    expect(first.body.refunded).toBe(8);
    expect(first.body.refundBuyers).toMatchObject({ refundCount: 2, refundCents: 1980 });
    const second = await post('cfr-d', { expectedCount: 2, expectedRefundCents: 1980 });
    expect(second.body).toMatchObject({ refunded: 2, failed: 0 });
    expect(second.body.refundBuyers.refundCount).toBe(0);
  });

  it('lists approved flags with orders still to refund, and drops a listing once none is left', async () => {
    const seller = await signupSeller('cfr-seller-f');
    await makeListing('cfr-f', seller);
    await makeListing('cfr-f-none', seller);
    await buy('cfr-f', 1, { totalCents: 1000 });
    await buy('cfr-f', 2, { totalCents: 400, paidOut: true });
    await approveFlag('cfr-f');
    await approveFlag('cfr-f-none');
    const listed = await api('/product-flags?status=approved', admin.session());
    const row = listed.body.listings.find((l) => l.templateId === 'cfr-f');
    expect(row).toMatchObject({ templateName: 'Fake cfr-f', flagCount: 1, openOrders: 2 });
    expect(listed.body.listings.find((l) => l.templateId === 'cfr-f-none')).toBeUndefined();
    expect((await api('/product-flags?status=approved', viewer.session())).response.status).toBe(403);
    await post('cfr-f', { expectedCount: 1, expectedRefundCents: 990 });
    // The paid-out order is still to cover on the second line, so the listing stays.
    const mid = await api('/product-flags?status=approved', admin.session());
    expect(mid.body.listings.find((l) => l.templateId === 'cfr-f').openOrders).toBe(1);
    await post('cfr-f', { line: 'platform', expectedCount: 1, expectedRefundCents: 396 });
    const after = await api('/product-flags?status=approved', admin.session());
    expect(after.body.listings.find((l) => l.templateId === 'cfr-f')).toBeUndefined();
  });

  it('a card buyer is told the 99% that actually goes back when the caller says so', async () => {
    const buyer = await signupBuilder('cfr-buyer-e');
    await clawBackPurchaseCommission(env.DB, {
      purchase_id: 'cfr-e-p1', builder_id: null, buyer_builder_id: buyer.builderId, seller_id: null, template_id: 'cfr-e',
      product_name: 'Card thing', total_cents: 1000, builder_share_cents: 0, refunded_amount_cents: 0, payment_intent_id: 'pi_test',
    }, 'Card thing', { buyerRefundCents: 990 });
    const note = await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%was refunded%'").bind(buyer.builderId).first();
    expect(note.message).toContain('$9.90');
  });
});

describe('higglehaven covers buyers whose seller was already paid (#4422, owner chose B)', () => {
  async function withStripe(fn) {
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    globalThis.fetch = async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (url.includes('stripe.com')) {
        calls.push({ url, body: String(init?.body || ''), key: new Headers(init?.headers).get('idempotency-key') });
        if (globalThis.__stripeRefuse) return new Response(JSON.stringify({ error: { message: 'Insufficient funds in your Stripe account.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
        return new Response(JSON.stringify({ id: 're_test' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return originalFetch(input, init);
    };
    try { return await fn(calls); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; delete globalThis.__stripeRefuse; }
  }
  async function paidOutCard(id, n, totalCents) {
    await buy(id, n, { totalCents, paidOut: true });
    await env.DB.prepare('UPDATE purchases SET payment_intent_id = ? WHERE purchase_id = ?').bind(`pi_${id}_${n}`, `${id}-p${n}`).run();
  }

  it('is its own confirmation: the first line never touches a paid-out order, and a stale count is refused', async () => {
    const seller = await signupSeller('cfr-seller-g');
    await makeListing('cfr-g', seller);
    await buy('cfr-g', 1, { totalCents: 1000 });
    await buy('cfr-g', 2, { totalCents: 700, paidOut: true });
    await approveFlag('cfr-g');
    await post('cfr-g', { expectedCount: 1, expectedRefundCents: 990 });
    const row = await env.DB.prepare("SELECT refunded_at, platform_refund_cents FROM purchases WHERE purchase_id = 'cfr-g-p2'").first();
    expect(row).toEqual({ refunded_at: null, platform_refund_cents: null });
    expect((await post('cfr-g', { line: 'platform', expectedCount: 2, expectedRefundCents: 693 })).response.status).toBe(409);
    expect((await post('cfr-g', { line: 'platform', expectedCount: 1, expectedRefundCents: 1 })).response.status).toBe(409);
    expect((await post('cfr-g', { line: 'nope', expectedCount: 1, expectedRefundCents: 693 })).response.status).toBe(400);
    const person = await signupBuilder('cfr-person-g');
    expect((await post('cfr-g', { line: 'platform', expectedCount: 1, expectedRefundCents: 693 }, person)).response.status).toBe(403);
    expect((await post('cfr-g', { line: 'platform', expectedCount: 1, expectedRefundCents: 693 }, viewer)).response.status).toBe(403);
  });

  it('refunds from the platform balance with no reverse_transfer, leaves the seller as paid, tells the buyer, and logs it as platform money', async () => {
    const seller = await signupSeller('cfr-seller-h');
    await makeListing('cfr-h', seller);
    const buyer = await signupBuilder('cfr-buyer-h');
    await buy('cfr-h', 1, { buyer, totalCents: 1000, paidOut: true });
    await env.DB.prepare("UPDATE purchases SET payment_intent_id = 'pi_h1', seller_id = ? WHERE purchase_id = 'cfr-h-p1'").bind(seller.sellerId).run();
    await approveFlag('cfr-h');
    const before = await env.DB.prepare('SELECT higgles_balance_cents AS b FROM builders WHERE builder_id = ?').bind(host.builderId).first();
    await withStripe(async (calls) => {
      const done = await post('cfr-h', { line: 'platform', expectedCount: 1, expectedRefundCents: 990 });
      expect(done.response.status).toBe(200);
      expect(done.body).toMatchObject({ refunded: 1, refundedCents: 990, failed: 0 });
      expect(done.body.refundBuyers).toMatchObject({ platformCount: 0, notRefundableCount: 0 });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain('/refunds');
      expect(calls[0].body).toContain('payment_intent=pi_h1');
      expect(calls[0].body).toContain('amount=990');
      expect(calls[0].body).not.toContain('reverse_transfer');
      expect(calls[0].body).not.toContain('refund_application_fee');
      // Again: nothing left, no second Stripe call.
      const again = await post('cfr-h', { line: 'platform', expectedCount: 0, expectedRefundCents: 0 });
      expect(again.body).toMatchObject({ refunded: 0, failed: 0 });
      expect(calls).toHaveLength(1);
    });
    const row = await env.DB.prepare("SELECT refunded_at, platform_refund_cents, paid_out_at FROM purchases WHERE purchase_id = 'cfr-h-p1'").first();
    expect(row.refunded_at).toBeTruthy();
    expect(row.platform_refund_cents).toBe(990);
    expect(row.paid_out_at).toBeTruthy();
    const after = await env.DB.prepare('SELECT higgles_balance_cents AS b FROM builders WHERE builder_id = ?').bind(host.builderId).first();
    expect(before.b - after.b).toBe(10);
    const note = await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%was refunded%'").bind(buyer.builderId).first();
    expect(note.message).toContain('$9.90');
    expect(note.message).toContain('confirmed counterfeit report');
    // The seller's earnings stay as paid, so the seller is not told they were reduced.
    const sellerNote = await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE message LIKE '%no longer be part of your earnings%' AND message LIKE '%Fake cfr-h%'").first();
    expect(sellerNote.n).toBe(0);
    const log = await env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'counterfeit_refund_platform' AND target_id = 'cfr-h'").first();
    expect(JSON.parse(log.detail_json)).toMatchObject({ refunded: 1, platformFundedCents: 990, remaining: 0 });
  });

  it('refunds 99% of the net price when the order carried a card charge, leaves the charge with the card companies, and tells the buyer (#5551)', async () => {
    const seller = await signupSeller('cfr-seller-cc');
    await makeListing('cfr-cc', seller);
    const buyer = await signupBuilder('cfr-buyer-cc');
    // With the payment switch on, total_cents is the price net of the card companies' charge (here 50 cents of a 1050 charge).
    await buy('cfr-cc', 1, { buyer, totalCents: 1000, paidOut: true });
    await env.DB.prepare("UPDATE purchases SET payment_intent_id = 'pi_cc1', seller_id = ?, card_charge_cents = 50 WHERE purchase_id = 'cfr-cc-p1'").bind(seller.sellerId).run();
    await approveFlag('cfr-cc');
    await withStripe(async (calls) => {
      const done = await post('cfr-cc', { line: 'platform', expectedCount: 1, expectedRefundCents: 990 });
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(done.body).toMatchObject({ refunded: 1, refundedCents: 990, failed: 0 });
      expect(calls).toHaveLength(1);
      expect(calls[0].body).toContain('payment_intent=pi_cc1');
      expect(calls[0].body).toContain('amount=990'); // 99% of the net price: never more than the charge, and the card charge is not returned
      expect(calls[0].key).toBe('refund-platform:cfr-cc-p1');
    });
    const note = await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%was refunded%'").bind(buyer.builderId).first();
    expect(note.message).toContain('$9.90');
    expect(note.message).toContain('$0.50'); // what the card companies kept
  });

  it('refunds 99% of the whole price when it included shipping, in the count shown first and in the Stripe amount (#4812, #4603)', async () => {
    const seller = await signupSeller('cfr-seller-ship');
    await makeListing('cfr-ship', seller);
    await paidOutCard('cfr-ship', 1, 1500); // $10.00 and $5.00 shipping: one $15.00 price
    await env.DB.prepare("UPDATE purchases SET shipping_cents = 500 WHERE purchase_id = 'cfr-ship-p1'").run();
    await approveFlag('cfr-ship');
    // The confirmation reads one price: 99% of $15.00.
    const looked = await api('/product-flags/cfr-ship/refund-buyers', admin.session());
    expect(looked.body.refundBuyers).toMatchObject({ platformCount: 1, platformOrderTotalCents: 1500, platformRefundCents: 1485 });
    await withStripe(async (calls) => {
      expect((await post('cfr-ship', { line: 'platform', expectedCount: 1, expectedRefundCents: 990 })).response.status).toBe(409);
      const done = await post('cfr-ship', { line: 'platform', expectedCount: 1, expectedRefundCents: 1485 });
      expect(done.body).toMatchObject({ refunded: 1, refundedCents: 1485, failed: 0 });
      expect(calls[0].body).toContain('amount=1485');
    });
  });

  it('stops at the first refusal, says why, refunds no one it could not, and can be pressed again', async () => {
    const seller = await signupSeller('cfr-seller-i');
    await makeListing('cfr-i', seller);
    await paidOutCard('cfr-i', 1, 1000);
    await paidOutCard('cfr-i', 2, 500);
    await approveFlag('cfr-i');
    await withStripe(async (calls) => {
      globalThis.__stripeRefuse = true;
      const failed = await post('cfr-i', { line: 'platform', expectedCount: 2, expectedRefundCents: 1485 });
      expect(failed.response.status).toBe(200);
      expect(failed.body).toMatchObject({ refunded: 0, failed: 1 });
      expect(failed.body.firstError).toContain("higglehaven's balance");
      expect(calls).toHaveLength(1); // stopped after the first refusal
      expect(failed.body.refundBuyers).toMatchObject({ platformCount: 2, platformRefundCents: 1485 });
      const rows = await env.DB.prepare("SELECT refunded_at, platform_refund_cents FROM purchases WHERE template_id = 'cfr-i'").all();
      expect(rows.results.every((r) => r.refunded_at === null && r.platform_refund_cents === null)).toBe(true);
      delete globalThis.__stripeRefuse;
      const ok = await post('cfr-i', { line: 'platform', expectedCount: 2, expectedRefundCents: 1485 });
      expect(ok.body).toMatchObject({ refunded: 2, refundedCents: 1485, failed: 0 });
      expect(calls.map((c) => c.key)).toEqual(expect.arrayContaining(['refund-platform:cfr-i-p1', 'refund-platform:cfr-i-p2']));
    });
  });

  it('leaves a part-refunded order alone on both lines and still counts it', async () => {
    const seller = await signupSeller('cfr-seller-j');
    await makeListing('cfr-j', seller);
    await buy('cfr-j', 1, { totalCents: 800, paidOut: true, refundedPart: 100 });
    await approveFlag('cfr-j');
    const looked = await api('/product-flags/cfr-j/refund-buyers', admin.session());
    expect(looked.body.refundBuyers).toMatchObject({ refundCount: 0, platformCount: 0, notRefundableCount: 1, notRefundableCents: 800 });
  });
});
