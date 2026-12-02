// #4982 (under #4394): refunding one of two items bought together. After a refund the buyer has paid what the items they
// kept would have cost on their own, whichever line carried the first-item amount and whatever order they went into the
// basket; refunds taken one after another add up to exactly what was charged. Both switches are on, Stripe is mocked.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { refundDetailsForBatch, refundCentsEach } from './lib/refund-amounts.js';
import { transferSellerShares } from './lib/basket-checkout.js';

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
    const transferPath = path.match(/^transfers\/([^/]+)(\/reversals)?$/);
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
    if (path === 'payment_intents') body = { id: `pi_rf_${crypto.randomUUID()}`, client_secret: 'cs', amount: Number(form.get('amount')), metadata: {} };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, transfers, restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; } };
}

const usCosts = (first, additional) => ({ shippingZones: ['us'], shippingZoneCosts: { us: first }, shippingZoneAdditionalCosts: { us: additional } });

// One seller, one buyer, the given products (in this basket order), paid in full. `spec`: [{ priceCents, first, additional, quantity }].
async function paidOrder(tag, spec) {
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
      templateId, name: `Item ${n} ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: line.priceCents, sellerId: seller.sellerId,
    }) }));
    expect(made.response.status).toBe(201);
    await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?').bind(JSON.stringify(usCosts(line.first, line.additional)), templateId).run();
    const instanceId = line.instanceId ?? `rfsp-i${n}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: n, y: 0 }) }))).response.status).toBe(201);
    expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId, quantity: line.quantity ?? 1 }) }))).response.status).toBe(201);
  }
  const stripe = mockStripe();
  const started = await api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify({ shippingAddress: TEST_SHIPPING_ADDRESS }) }));
  expect(started.response.status, JSON.stringify(started.body)).toBe(200);
  const pi = { id: started.body.paymentIntentId, status: 'succeeded', amount: started.body.totalCents, latest_charge: 'ch_rf', metadata: {
    basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) } };
  await finalizeSucceededPaymentIntent(env, pi);
  const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
  return { seller, rows, stripe, charged: started.body.totalCents, orderId: started.body.basketOrderId };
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
      expect(results.map((r) => r.message).join(' ')).toContain('the part of the shipping your other items do not need');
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
});
