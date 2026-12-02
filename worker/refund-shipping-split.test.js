// #4982 (under #4394): refunding one of two items bought together. After a refund the buyer has paid what the items they
// kept would have cost on their own, whichever line carried the first-item amount and whatever order they went into the
// basket; refunds taken one after another add up to exactly what was charged. Both switches are on, Stripe is mocked.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { refundDetailsForBatch, refundCentsEach } from './lib/refund-amounts.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('rfsp-admin')).session;
});
afterEach(() => { delete env.BASKET_CHECKOUT_ENABLED; delete env.SHIPPING_COSTS_ENABLED; });

function mockStripe() {
  const calls = [];
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const form = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, method: init?.method, body: form });
    let body = { id: `tr_${calls.length}` };
    if (path === 'payment_intents') body = { id: `pi_rf_${crypto.randomUUID()}`, client_secret: 'cs', amount: Number(form.get('amount')), metadata: {} };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; } };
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
      templateId, name: `Item ${n} ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: line.priceCents, sellerId: seller.sellerId,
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
