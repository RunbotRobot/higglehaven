// #4982 (under #4394): refunding one of two items bought together. After a refund the buyer has paid what the items they
// kept would have cost on their own, whichever line carried the first-item amount and whatever order they went into the
// basket; refunds taken one after another add up to exactly what was charged. Both switches are on, Stripe is mocked.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { refundDetailsForBatch, refundCentsEach } from './lib/refund-amounts.js';
import { transferSellerShares } from './lib/basket-checkout.js';
import { refundPurchaseBatch } from './lib/counterfeit-refunds.js';
import { sellerReversalNotice } from './lib/purchase-lifecycle.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('rfsp-admin')).session;
});
afterEach(() => { delete env.BASKET_CHECKOUT_ENABLED; delete env.SHIPPING_COSTS_ENABLED; });

function mockStripe(hooks = {}) {
  const calls = [];
  const transfers = new Map();
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const form = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, method: init?.method, body: form });
    let body = { id: `tr_${calls.length}` };
    // #5003: a transfer remembers what it was made for and what has been reversed out of it, like Stripe's own.
    const transferPath = path.match(/^transfers\/([^/?]+)(\/reversals)?(\?.*)?$/);
    if (path === 'transfers' && init?.method === 'POST') { body = { id: `tr_${calls.length}`, amount: Number(form.get('amount')), amount_reversed: 0 }; transfers.set(body.id, { amount: body.amount, reversals: [] }); }
    else if (transferPath && transfers.has(transferPath[1])) {
      const t = transfers.get(transferPath[1]);
      const reversed = () => t.reversals.reduce((a, r) => a + r.amount, 0);
      if (transferPath[2] && init?.method === 'POST') {
        if (Number(form.get('amount')) > t.amount - reversed()) return new Response(JSON.stringify({ error: { message: 'Reversal amount exceeds the transfer.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
        t.reversals.push({ id: `trr_${calls.length}`, amount: Number(form.get('amount')), metadata: { purchaseId: form.get('metadata[purchaseId]') } });
        body = t.reversals.at(-1);
      } else if (transferPath[2]) body = { data: t.reversals };
      else body = { id: transferPath[1], amount: t.amount, amount_reversed: reversed() };
    }
    if (hooks.onRefund && path === 'refunds') await hooks.onRefund();
    if (hooks.failReversals && path.endsWith('/reversals') && init?.method === 'POST') return new Response(JSON.stringify({ error: { message: 'Stripe is unavailable.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    if (path === 'payment_intents') body = { id: `pi_rf_${crypto.randomUUID()}`, client_secret: 'cs', amount: Number(form.get('amount')), metadata: {} };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, transfers, restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; } };
}

const usCosts = (first, additional) => ({ shippingZones: ['us'], shippingZoneCosts: { us: first }, shippingZoneAdditionalCosts: { us: additional } });

// One seller, one buyer, the given products (in this basket order), paid in full. `spec`: [{ priceCents, first, additional, quantity }].
async function paidOrder(tag, spec, { address = TEST_SHIPPING_ADDRESS } = {}) {
  env.BASKET_CHECKOUT_ENABLED = 'true';
  env.SHIPPING_COSTS_ENABLED = 'true';
  const host = await signupBuilder(`rfsp-host-${tag}`);
  const buyer = await signupBuilder(`rfsp-buyer-${tag}`);
  const seller = await signupSeller(`rfsp-seller-${tag}`);
  const landletId = `rfsp-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(`acct_${tag}`, new Date().toISOString(), seller.sellerId).run();
  for (const [n, line] of spec.entries()) {
    const templateId = `rfsp-t${n}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Item ${n} ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: line.priceCents, sellerId: seller.sellerId, metadata: { shippingZones: ['us'], shippingZoneCosts: { us: 0 } }, // #5282
    }) }));
    expect(made.response.status).toBe(201);
    await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?').bind(JSON.stringify({ ...usCosts(line.first, line.additional), ...(line.metadata || {}) }), templateId).run();
    const instanceId = line.instanceId ?? `rfsp-i${n}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: n, y: 0 }) }))).response.status).toBe(201);
    expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId, quantity: line.quantity ?? 1 }) }))).response.status).toBe(201);
  }
  const stripe = mockStripe();
  const started = await api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify({ shippingAddress: address }) }));
  expect(started.response.status, JSON.stringify(started.body)).toBe(200);
  const pi = { id: started.body.paymentIntentId, status: 'succeeded', amount: started.body.totalCents, latest_charge: 'ch_rf', metadata: {
    basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(address) } };
  await finalizeSucceededPaymentIntent(env, pi);
  const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
  return { seller, buyer, rows, stripe, charged: started.body.totalCents, orderId: started.body.basketOrderId };
}

const refundOf = (w, purchaseId) => api(`/purchases/${purchaseId}/refund`, w.seller.session({ method: 'POST' }));
const refundAmounts = (w) => w.stripe.calls.filter((c) => c.path === 'refunds').map((c) => Number(c.body.get('amount')));

describe('refunding one of two items bought together (#4982)', () => {
  it('returns the same figure for either lamp, whichever carries the first-item amount', async () => {
    const lamps = [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }];
    for (const which of [0, 1]) {
      const w = await paidOrder(`two-${which}`, lamps);
      try {
        expect(w.charged).toBe(4700);
        expect(w.rows.map((r) => r.shipping_cents).sort()).toEqual([200, 500]); // the split itself is unchanged
        const done = await refundOf(w, w.rows[which].purchase_id);
        expect(done.response.status, JSON.stringify(done.body)).toBe(200);
        // The kept lamp alone would cost $20 + $5.00 shipping: the refund is the lamp and $2.00 of shipping, at 99%.
        expect(refundAmounts(w)).toEqual([2178]);
      } finally { w.stripe.restore(); }
    }
  });

  it('refunds the second lamp later for what is left, and the two add up to what was charged (at 99%)', async () => {
    const w = await paidOrder('twice', [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }]);
    try {
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      expect((await refundOf(w, w.rows[1].purchase_id)).response.status).toBe(200);
      expect(refundAmounts(w)).toEqual([2178, 2475]); // $22.00 then $25.00
      expect(refundAmounts(w).reduce((a, b) => a + b, 0)).toBe(Math.round(2200 * 0.99) + Math.round(2500 * 0.99));
    } finally { w.stripe.restore(); }
  });

  it('works with unequal products, whichever order they are refunded in', async () => {
    // A $10 with $5 first / $2 additional, B $15 with $8 / $3: charged 2500 + 10.00 shipping (B is the lead, A adds $2).
    const spec = [{ priceCents: 1000, first: 500, additional: 200 }, { priceCents: 1500, first: 800, additional: 300 }];
    for (const order of [[0, 1], [1, 0]]) {
      const w = await paidOrder(`uneq-${order.join('')}`, spec);
      try {
        for (const i of order) expect((await refundOf(w, w.rows[i].purchase_id)).response.status).toBe(200);
        // Refunding the first-listed item first, then the other (or the reverse): each returns its price plus the shipping the
        // remaining item no longer needs. Both together are the whole $10.00 of shipping.
        const goods = [1000, 1500];
        const first = order[0];
        const back = first === 0 ? 10_00 - 8_00 : 10_00 - 5_00; // refund A: B alone costs $8; refund B: A alone costs $5
        expect(refundAmounts(w)).toEqual([Math.round((goods[first] + back) * 0.99), Math.round((goods[order[1]] + (first === 0 ? 800 : 500)) * 0.99)]);
      } finally { w.stripe.restore(); }
    }
  });

  it('gives the same figures whichever order the items went into the basket (a tie goes to the smaller placed item)', async () => {
    const figures = [];
    for (const [tag, ids] of [['ord-a', ['rfsp-ord-a1', 'rfsp-ord-a2']], ['ord-b', ['rfsp-ord-b2', 'rfsp-ord-b1']]]) {
      const w = await paidOrder(tag, ids.map((instanceId) => ({ priceCents: 2000, first: 500, additional: 200, instanceId })));
      try {
        expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
        figures.push(refundAmounts(w));
      } finally { w.stripe.restore(); }
    }
    expect(figures[0]).toEqual([2178]);
    expect(figures[1]).toEqual(figures[0]);
  });

  it('reverses only the refunded part of the seller\'s Transfer and the builder\'s share of it', async () => {
    const w = await paidOrder('rev', [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }]);
    try {
      const lead = w.rows.find((r) => r.shipping_cents === 500);
      const gross = 2200;
      const commissionPart = Math.round(lead.commission_cents * gross / lead.total_cents);
      expect((await refundOf(w, lead.purchase_id)).response.status).toBe(200);
      const reversal = w.stripe.calls.find((c) => c.path.endsWith('/reversals'));
      expect(Number(reversal.body.get('amount'))).toBe(gross - commissionPart);
      expect(Number(reversal.body.get('amount'))).toBeLessThan(lead.total_cents - lead.commission_cents);
    } finally { w.stripe.restore(); }
  });

  it('tells the buyer the figure and why', async () => {
    const w = await paidOrder('notice', [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }]);
    try {
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      const buyerBuilder = await env.DB.prepare('SELECT buyer_builder_id AS id FROM purchases WHERE purchase_id = ?').bind(w.rows[0].purchase_id).first();
      const { results } = await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%refunded%'").bind(buyerBuilder.id).all();
      expect(results.map((r) => r.message).join(' ')).toContain('$21.78');
      expect(results.map((r) => r.message).join(' ')).toContain('the part of the shipping your other products do not need');
    } finally { w.stripe.restore(); }
  });

  it('plans a batch in the order the refunds will be taken, and a list shows each line as if pressed alone', async () => {
    const w = await paidOrder('plan', [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }]);
    try {
      const batch = await refundDetailsForBatch(env.DB, w.rows);
      expect([...batch.values()].map((d) => d.refundCents)).toEqual([2178, 2475]); // sequential: the second is what is left
      const alone = await refundCentsEach(env.DB, w.rows);
      expect([...alone.values()]).toEqual([2178, 2178]);
    } finally { w.stripe.restore(); }
  });

  it('never plans a batch that refunds more than the order charged (#5004)', async () => {
    const w = await paidOrder('cap', [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }]);
    try {
      // An older row: the recorded first-item amount is below the each-additional amount, so the telescoped shipping
      // returned (first + additional) is more than the shipping the order actually charged for the two lines.
      await env.DB.prepare('UPDATE basket_order_lines SET shipping_first_cents = 100, shipping_additional_cents = 900 WHERE basket_order_id = ?').bind(w.orderId).run();
      const orderShipping = w.rows.reduce((sum, r) => sum + r.shipping_cents, 0);
      const batch = await refundDetailsForBatch(env.DB, w.rows);
      for (const row of w.rows) {
        // no line gets back more shipping than the order charged in all
        expect(batch.get(row.purchase_id).grossCents).toBeLessThanOrEqual(row.total_cents - row.shipping_cents + orderShipping);
      }
    } finally { w.stripe.restore(); }
  });

  it('leaves a single purchase and a line with no siblings at 99% of its own total', async () => {
    const w = await paidOrder('single', [{ priceCents: 2000, first: 500, additional: 200 }]);
    try {
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      expect(refundAmounts(w)).toEqual([Math.round(2500 * 0.99)]);
    } finally { w.stripe.restore(); }
  });

  it('falls back to 99% of the line\'s own total when an order has no stored shipping amounts', async () => {
    const w = await paidOrder('legacy', [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }]);
    try {
      await env.DB.prepare('UPDATE basket_order_lines SET shipping_first_cents = NULL, shipping_additional_cents = NULL WHERE basket_order_id = ?').bind(w.orderId).run();
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      expect(refundAmounts(w)).toEqual([Math.round(w.rows[0].total_cents * 0.99)]);
    } finally { w.stripe.restore(); }
  });

  // #5003: a line refunded before the seller's Transfer was made is not in it, yet its shipping now falls on the other line.
  it('refunds the second line when the first was refunded before the Transfer existed, taking back no more than the Transfer holds', async () => {
    const w = await paidOrder('pre', [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }]);
    try {
      const [a, b] = w.rows;
      await env.DB.prepare('UPDATE purchases SET stripe_transfer_id = NULL WHERE basket_order_id = ?').bind(w.orderId).run();
      expect((await refundOf(w, a.purchase_id)).response.status).toBe(200); // no Transfer yet: nothing to reverse
      expect(w.stripe.calls.filter((c) => c.path.endsWith('/reversals'))).toHaveLength(0);
      const order = await env.DB.prepare('SELECT * FROM basket_orders WHERE basket_order_id = ?').bind(w.orderId).first();
      expect(await transferSellerShares(env, order, { id: 'pi_x', latest_charge: 'ch_rf' })).toBeNull();
      const transfer = [...w.stripe.transfers.values()].at(-1);
      expect(transfer.amount).toBe(b.total_cents - b.commission_cents); // only the standing line is in it
      const done = await refundOf(w, b.purchase_id);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      const reversed = transfer.reversals.reduce((x, r) => x + r.amount, 0);
      expect(reversed).toBeLessThanOrEqual(transfer.amount);
      expect(reversed).toBe(transfer.amount); // the seller's whole share of the line is taken back, no more
      const rows = await env.DB.prepare('SELECT refunded_at FROM purchases WHERE basket_order_id = ?').bind(w.orderId).all();
      expect(rows.results.every((r) => r.refunded_at)).toBe(true);
      // the buyer is refunded the full 99% of each figure, as before; only the seller's part was clamped
      expect(refundAmounts(w)).toEqual([2178, Math.round(2500 * 0.99)]);
    } finally { w.stripe.restore(); }
  });

  it('does not reverse twice when the same refund is repeated, and a reversal that already landed is not repeated', async () => {
    const w = await paidOrder('twice-once', [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }]);
    try {
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(409);
      expect(refundAmounts(w)).toEqual([2178]);
      expect(w.stripe.calls.filter((c) => c.path.endsWith('/reversals') && c.method === 'POST')).toHaveLength(1);
    } finally { w.stripe.restore(); }
  });

  it('names to the buyer, and claws back, the figure that was sent even if a sibling is refunded in between', async () => {
    let w;
    let fired = false;
    w = await paidOrder('interleave', [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }]);
    w.stripe.restore();
    const stripe = mockStripe({ onRefund: async () => {
      if (fired) return;
      fired = true;
      await env.DB.prepare('UPDATE purchases SET refunded_at = ? WHERE purchase_id = ?').bind(new Date().toISOString(), w.rows[1].purchase_id).run();
    } });
    w.stripe = stripe;
    try {
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      expect(refundAmounts(w)).toEqual([2178]);
      const buyerBuilder = await env.DB.prepare('SELECT buyer_builder_id AS id FROM purchases WHERE purchase_id = ?').bind(w.rows[0].purchase_id).first();
      const { results } = await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%refunded%'").bind(buyerBuilder.id).all();
      const text = results.map((r) => r.message).join(' ');
      expect(text).toContain('$21.78'); // not the $24.75 a re-read after the sibling's refund would have named
      expect(text).not.toContain('$24.75');
    } finally { stripe.restore(); }
  });

  // Refund A before the Transfer exists, then make the Transfer (it holds the standing lines only).
  async function transferAfterRefundingFirst(w, firstIndex = 0) {
    await env.DB.prepare('UPDATE purchases SET stripe_transfer_id = NULL WHERE basket_order_id = ?').bind(w.orderId).run();
    expect((await refundOf(w, w.rows[firstIndex].purchase_id)).response.status).toBe(200);
    const order = await env.DB.prepare('SELECT * FROM basket_orders WHERE basket_order_id = ?').bind(w.orderId).first();
    expect(await transferSellerShares(env, order, { id: 'pi_x', latest_charge: 'ch_rf' })).toBeNull();
    return [...w.stripe.transfers.entries()].at(-1);
  }
  const lamps2 = [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }];
  const clampRows = (id) => env.DB.prepare("SELECT * FROM admin_action_log WHERE target_id = ? AND action_type = 'refund_reversal_clamped'").bind(id).all();

  it('writes one admin-log row for a clamped reversal, carrying the figures, and none for an ordinary refund', async () => {
    const w = await paidOrder('log', lamps2);
    try {
      const [, transfer] = await transferAfterRefundingFirst(w);
      const b = w.rows[1];
      expect((await refundOf(w, b.purchase_id)).response.status).toBe(200);
      expect((await refundOf(w, b.purchase_id)).response.status).toBe(409); // a repeat writes nothing more
      const { results } = await clampRows(b.purchase_id);
      expect(results).toHaveLength(1);
      const detail = JSON.parse(results[0].detail_json);
      expect(detail.buyerRefundedCents).toBe(Math.round(2500 * 0.99));
      expect(detail.reversedCents).toBe(transfer.amount);
      expect(detail.sellerPartCents - detail.reversedCents).toBe(detail.unreversedCents);
      expect(detail.unreversedCents).toBeGreaterThan(0);
      expect(detail.note).toContain("higglehaven's own balance");
      expect((await clampRows(w.rows[0].purchase_id)).results).toHaveLength(0);
    } finally { w.stripe.restore(); }
    const o = await paidOrder('log-ordinary', lamps2);
    try {
      expect((await refundOf(o, o.rows[0].purchase_id)).response.status).toBe(200);
      expect((await clampRows(o.rows[0].purchase_id)).results).toHaveLength(0);
    } finally { o.stripe.restore(); }
  });

  it('puts the order\'s purchase id on the reversal it sends', async () => {
    const w = await paidOrder('meta', lamps2);
    try {
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      const reversal = w.stripe.calls.find((c) => c.path.endsWith('/reversals') && c.method === 'POST');
      expect(reversal.body.get('metadata[purchaseId]')).toBe(w.rows[0].purchase_id);
    } finally { w.stripe.restore(); }
  });

  it('does not repeat a reversal that already landed (a lost response), and writes no log row for it', async () => {
    const w = await paidOrder('lost', lamps2);
    try {
      const [, transfer] = await transferAfterRefundingFirst(w);
      const b = w.rows[1];
      transfer.reversals.push({ id: 'trr_landed', amount: 1500, metadata: { purchaseId: b.purchase_id } });
      expect((await refundOf(w, b.purchase_id)).response.status).toBe(200);
      expect(transfer.reversals).toHaveLength(1);
      expect((await clampRows(b.purchase_id)).results).toHaveLength(0);
      // The lookup asks for up to 100 reversals: a basket can hold 20 lines, so a Transfer can carry more than Stripe's default 10.
      expect(w.stripe.calls.some((c) => c.method === 'GET' && /\/reversals\?limit=100$/.test(c.path))).toBe(true);
    } finally { w.stripe.restore(); }
  });

  it('keeps the status, says the buyer\'s refund was sent, and releases the guard when the clamped reversal fails', async () => {
    const w = await paidOrder('fail', lamps2);
    try {
      await transferAfterRefundingFirst(w);
      w.stripe.restore();
      const failing = mockStripe({ failReversals: true });
      failing.transfers.set([...w.stripe.transfers.keys()].at(-1), [...w.stripe.transfers.values()].at(-1));
      w.stripe = failing;
      const b = w.rows[1];
      const done = await refundOf(w, b.purchase_id);
      expect(done.response.status).toBe(400);
      expect(done.body.error).toContain("The buyer's refund was sent");
      expect(done.body.error).toContain('do not reverse the transfer by hand');
      expect(done.body.error).not.toContain('was not completed');
      const row = await env.DB.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(b.purchase_id).first();
      expect(row.refunded_at).toBeNull();
      expect((await clampRows(b.purchase_id)).results).toHaveLength(0);
    } finally { w.stripe.restore(); }
  });

  it('leaves an ordinary reversal failure with its own message', async () => {
    const w = await paidOrder('fail-plain', lamps2);
    try {
      w.stripe.restore();
      w.stripe = mockStripe({ failReversals: true });
      const done = await refundOf(w, w.rows[0].purchase_id);
      expect(done.response.status).toBe(400);
      expect(done.body.error).toContain('Stripe is unavailable.');
      expect(done.body.error).not.toContain('refund was sent');
    } finally { w.stripe.restore(); }
  });

  it('adds up the same when the second line is refunded first, both after the Transfer exists', async () => {
    const w = await paidOrder('reverse-order', lamps2);
    try {
      expect((await refundOf(w, w.rows[1].purchase_id)).response.status).toBe(200);
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      expect(refundAmounts(w)).toEqual([2178, 2475]);
      expect((await clampRows(w.rows[0].purchase_id)).results).toHaveLength(0);
      expect((await clampRows(w.rows[1].purchase_id)).results).toHaveLength(0);
    } finally { w.stripe.restore(); }
  });

  it('pins what three lines do when the first is refunded before the Transfer (a design question for rule (c), #4982)', async () => {
    const lamps3 = [0, 1, 2].map(() => ({ priceCents: 2000, first: 500, additional: 200 }));
    const w = await paidOrder('three', lamps3);
    try {
      const [, transfer] = await transferAfterRefundingFirst(w);
      const [, b, c] = w.rows;
      expect(transfer.amount).toBe(b.total_cents + c.total_cents - b.commission_cents - c.commission_cents);
      expect((await refundOf(w, b.purchase_id)).response.status).toBe(200);
      const reversedByB = transfer.reversals.reduce((x, r) => x + r.amount, 0);
      // Today B's whole seller part is taken back from the shared Transfer and nothing is clamped, since the Transfer
      // (B + C, 4312) still holds it; what that leaves is what C's own refund can then take. Pinned so a change is deliberate.
      expect({ reversedByB, remaining: transfer.amount - reversedByB }).toEqual({ reversedByB: 2156, remaining: 2156 });
      expect((await clampRows(b.purchase_id)).results).toHaveLength(0);
    } finally { w.stripe.restore(); }
  });

  it('returns the figures sent from a seller batch refund and from a platform-funded one', async () => {
    const w = await paidOrder('batch', lamps2);
    try {
      const seller = await refundPurchaseBatch(env, [w.rows[0]], { platformLine: false, fallbackName: 'Lamp', buyerReason: 'test' });
      expect(seller).toMatchObject({ refunded: 1, refundedCents: 2178, failed: 0 });
      const b = w.rows[1];
      await env.DB.prepare("UPDATE purchases SET paid_out_at = '2026-01-01T00:00:00.000Z' WHERE purchase_id = ?").bind(b.purchase_id).run();
      const platform = await refundPurchaseBatch(env, [{ ...b, paid_out_at: '2026-01-01T00:00:00.000Z' }], { platformLine: true, fallbackName: 'Lamp', buyerReason: 'test' });
      expect(platform).toMatchObject({ refunded: 1, refundedCents: 2475, failed: 0 });
    } finally { w.stripe.restore(); }
  });

  it('names the sent figure from the buyer\'s own dispute path', async () => {
    const w = await paidOrder('dispute', lamps2.map((l) => ({ ...l, priceCents: 1000 }))); // low value, so it auto-resolves
    try {
      const done = await api(`/purchases/${w.rows[0].purchase_id}/dispute`, w.buyer.session({ method: 'POST' }));
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(done.body.autoResolved).toBe(true);
      const [sent] = refundAmounts(w);
      expect(sent).toBe(1188);
      const { results } = await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%refunded%'").bind(w.rows[0].buyer_builder_id).all();
      expect(results.map((r) => r.message).join(' ')).toContain('$11.88');
    } finally { w.stripe.restore(); }
  });

  // #5005: more cases for rule (c). Three lines of one seller, refunded in each rotation: whichever goes first, the refunds
  // add up to 99% of what the order charged, to the cent within the rounding of three separate refunds.
  it('three lines of one seller, refunded in every rotation, add up to what was charged (at 99%)', async () => {
    const lamp = { priceCents: 2000, first: 500, additional: 200 };
    for (const order of [[0, 1, 2], [1, 2, 0], [2, 0, 1]]) {
      const w = await paidOrder(`three-${order.join('')}`, [lamp, lamp, lamp]);
      try {
        expect(w.charged).toBe(6900); // 3 x $20.00 + $5.00 for the first + $2.00 for each of the other two
        for (const i of order) expect((await refundOf(w, w.rows[i].purchase_id)).response.status).toBe(200);
        const amounts = refundAmounts(w);
        expect(amounts).toHaveLength(3);
        expect(Math.abs(amounts.reduce((a, b) => a + b, 0) - 6900 * 0.99)).toBeLessThanOrEqual(2);
      } finally { w.stripe.restore(); }
    }
  });

  it('a line with a quantity above one is refunded whole, its shipping the first item plus the additional ones', async () => {
    const w = await paidOrder('qty', [{ priceCents: 1000, first: 500, additional: 200, quantity: 3 }]);
    try {
      expect(w.charged).toBe(3000 + 500 + 2 * 200);
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      expect(refundAmounts(w)).toEqual([Math.round(3900 * 0.99)]);
    } finally { w.stripe.restore(); }
  });

  it('a second tap on a refunded line pays nothing more', async () => {
    const lamp = { priceCents: 2000, first: 500, additional: 200 };
    const w = await paidOrder('double', [lamp, lamp]);
    try {
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      const again = await refundOf(w, w.rows[0].purchase_id);
      expect(again.response.status).toBeGreaterThanOrEqual(400);
      expect(refundAmounts(w)).toEqual([2178]);
    } finally { w.stripe.restore(); }
  });

  // #5005: a destination whose stored amounts differ from the default. The refund reads what the order stored, so changing the
  // product's costs afterwards moves nothing.
  it('refunds from the amounts the order stored for a West address, not from the product as it stands now', async () => {
    const west = { ...TEST_SHIPPING_ADDRESS, region: 'CA', postalCode: '94103' };
    const lamp = { priceCents: 2000, first: 500, additional: 200, metadata: { shippingUsRegionCosts: { east: 300, west: 900 } } };
    const w = await paidOrder('west', [lamp, lamp], { address: west });
    try {
      expect(w.charged).toBe(4000 + 900 + 900); // a regional amount is the same for every item
      expect(w.rows.map((r) => r.shipping_cents)).toEqual([900, 900]);
      await env.DB.prepare("UPDATE catalog_templates SET metadata_json = ? WHERE template_id LIKE 'rfsp-t%-west'")
        .bind(JSON.stringify(usCosts(100, 50))).run();
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      expect(refundAmounts(w)).toEqual([Math.round(2900 * 0.99)]); // the other lamp alone would have cost $20 + $9.00 of the $58.00 charged
    } finally { w.stripe.restore(); }
  });
});

describe('what a refunded line leaves the seller (#4997)', () => {
  const grossOf = async (w) => (await api('/tax/summary', w.seller.session())).body.sellerPayoutCents;
  const lamps = [{ priceCents: 2000, first: 500, additional: 200 }, { priceCents: 2000, first: 500, additional: 200 }];

  it('the yearly gross keeps what the kept lamp needs, whichever lamp is refunded, and is nothing once both are', async () => {
    for (const which of [0, 1]) {
      const w = await paidOrder(`gross-${which}`, lamps);
      try {
        expect(await grossOf(w)).toBe(4700);
        expect((await refundOf(w, w.rows[which].purchase_id)).response.status).toBe(200);
        expect(await grossOf(w)).toBe(2500); // the other lamp alone would cost $20.00 + $5.00 shipping
        expect((await refundOf(w, w.rows[1 - which].purchase_id)).response.status).toBe(200);
        expect(await grossOf(w)).toBe(0);
      } finally { w.stripe.restore(); }
    }
  });

  it('a single purchase refunded whole still counts nothing, and a refund made before the column existed too', async () => {
    const w = await paidOrder('gross-old', lamps);
    try {
      expect((await refundOf(w, w.rows[0].purchase_id)).response.status).toBe(200);
      await env.DB.prepare('UPDATE purchases SET refund_gross_cents = NULL WHERE purchase_id = ?').bind(w.rows[0].purchase_id).run();
      expect(await grossOf(w)).toBe(w.rows[1].total_cents); // the old row reads as the whole total taken, as it always did
    } finally { w.stripe.restore(); }
  });
});

describe('the seller\'s refund notice (#4997)', () => {
  const row = { total_cents: 2500, commission_cents: 50, refunded_amount_cents: 0 };
  it('says the whole share is lost when the refund took the whole total, and the part taken when the seller keeps shipping', () => {
    expect(sellerReversalNotice(row)('Lamp')).toContain('$24.50'); // 2500 less 2%
    expect(sellerReversalNotice(row, 2500)('Lamp')).toContain('$24.50');
    expect(sellerReversalNotice(row, 2200)('Lamp')).toContain('$21.56'); // 88% of 2450
    expect(sellerReversalNotice(row, 0)).toBeNull();
  });

  // #5005: one line shipped, the other not. Shipping changes nothing about what the refund is worth: the figure is the line's price
  // plus the shipping the remaining item no longer needs, whichever line went out.
  it('refunds the same figure for the shipped line and the unshipped one', async () => {
    const lamp = { priceCents: 2000, first: 500, additional: 200 };
    for (const which of [0, 1]) {
      const w = await paidOrder(`shipmix-${which}`, [lamp, lamp]);
      try {
        await env.DB.prepare("UPDATE purchases SET shipped_at = '2026-11-30T00:00:00Z' WHERE purchase_id = ?").bind(w.rows[1 - which].purchase_id).run();
        const done = await refundOf(w, w.rows[which].purchase_id); // the unshipped line is refunded; the other has gone out
        expect(done.response.status, JSON.stringify(done.body)).toBe(200);
        expect(refundAmounts(w)).toEqual([2178]);
      } finally { w.stripe.restore(); }
    }
  });
});
