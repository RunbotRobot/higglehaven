// #4614 (Basket 4/7): paying a basket. Stripe is mocked (it is never configured in this suite). One PaymentIntent for
// the whole basket, one purchase per line, one Transfer per seller, nothing recorded twice, nothing charged when a line
// cannot be bought, and the whole route off unless BASKET_CHECKOUT_ENABLED is set.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { SELF } from 'cloudflare:test';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('bkco-admin')).session;
});
afterEach(() => { env.BASKET_CHECKOUT_ENABLED = undefined; });

async function world(tag, { digitalSecond = false } = {}) { // #4993: digitalSecond makes the second seller's product a digital good
  const host = await signupBuilder(`bkco-host-${tag}`);
  const buyer = await signupBuilder(`bkco-buyer-${tag}`);
  const sellers = [await signupSeller(`bkco-s1-${tag}`), await signupSeller(`bkco-s2-${tag}`)];
  const landletId = `bkco-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const instances = [];
  for (const [i, seller] of sellers.entries()) {
    const templateId = `bkco-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: i ? 2500 : 1000, sellerId: seller.sellerId,
    }) }));
    expect(made.response.status).toBe(201);
    if (digitalSecond && i === 1) await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?').bind(JSON.stringify({ digitalGoodDisclaimer: true }), templateId).run();
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    const instanceId = `bkco-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    instances.push(instanceId);
    expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId }) }))).response.status).toBe(201);
  }
  return { buyer, sellers, instances };
}

// #4993: the "ready to ship" notices the seller's own builder holds.
async function shipNotices(sellerId) {
  const owner = await env.DB.prepare('SELECT b.builder_id AS builder_id FROM sellers s JOIN builders b ON b.user_id = s.user_id WHERE s.seller_id = ?').bind(sellerId).first();
  const { results } = await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%ready to ship%'").bind(owner.builder_id).all();
  return results;
}

function mockStripe({ failTransferTo = null } = {}) {
  const calls = [];
  const refundsMade = []; // #5551: what the charge's refund list answers
  const intents = new Map(); // #4789: what was created, so a GET can read it back
  const behaviour = { intentStatus: 'requires_payment_method', failIntentRead: false, failReversal: false };
  const emails = []; // #4617: what the mail provider was asked to send
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.RESEND_API_KEY = 'test-resend-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('api.resend.com')) {
      emails.push(JSON.parse(String(init?.body || '{}')));
      return new Response('{}', { status: 200 });
    }
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    calls.push({ path, method: init?.method, body: new URLSearchParams(String(init?.body || '')) });
    if (init?.method === 'GET' && path.startsWith('payment_intents/')) {
      const intent = intents.get(path.split('/')[1]);
      if (behaviour.failIntentRead || !intent) return new Response('{}', { status: 500 });
      return new Response(JSON.stringify({ ...intent, status: behaviour.intentStatus }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (init?.method === 'GET' && path.startsWith('refunds?')) return new Response(JSON.stringify({ data: refundsMade }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (path === 'refunds') {
      const form = new URLSearchParams(String(init?.body || ''));
      refundsMade.push({ id: `re_${refundsMade.length + 1}`, status: 'succeeded', metadata: { purchaseId: form.get('metadata[purchaseId]') } });
    }
    if (behaviour.failReversal && path.includes('/reversals')) return new Response(JSON.stringify({ error: { message: 'reversal failed' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    if (path === 'transfers' && failTransferTo && new URLSearchParams(String(init?.body || '')).get('destination') === failTransferTo) {
      return new Response(JSON.stringify({ error: { message: 'This account cannot receive transfers.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    let body = { id: `tr_${calls.length}` };
    if (path === 'payment_intents') {
      const form = new URLSearchParams(String(init?.body || ''));
      body = { id: `pi_bk_${crypto.randomUUID()}`, client_secret: 'cs_bk', amount: Number(form.get('amount')), metadata: { basketOrderId: form.get('metadata[basketOrderId]'), shippingAddress: form.get('metadata[shippingAddress]') ?? '' } };
      intents.set(body.id, body);
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, emails, behaviour, restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; env.RESEND_API_KEY = undefined; } };
}

const checkout = (who, body = { shippingAddress: TEST_SHIPPING_ADDRESS }) =>
  api('/basket/checkout', who.session({ method: 'POST', body: JSON.stringify(body) }));

// #4951: a basket of several lines across one or two sellers, each product given stored shipping costs, so the quote and
// the charge can be compared line for line. `spec` is [{ seller: 0|1, priceCents, metadata, quantity }].
async function shippingWorld(tag, spec) {
  const host = await signupBuilder(`bkco-host-${tag}`);
  const buyer = await signupBuilder(`bkco-buyer-${tag}`);
  const sellers = [await signupSeller(`bkco-s1-${tag}`), await signupSeller(`bkco-s2-${tag}`)];
  const landletId = `bkco-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  for (const [i, seller] of sellers.entries()) {
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
  }
  const instances = [];
  for (const [n, line] of spec.entries()) {
    const seller = sellers[line.seller];
    const templateId = `bkco-ship-${n}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Ship ${n} ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: line.priceCents, sellerId: seller.sellerId, metadata: { shippingZones: ['us'], shippingZoneCosts: { us: 0 } }, // #5282: stated at creation (0 is free); the test then sets its own
    }) }));
    expect(made.response.status).toBe(201);
    await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?').bind(JSON.stringify(line.metadata), templateId).run();
    const instanceId = `bkco-ship-i${n}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: n, y: 0 }) }))).response.status).toBe(201);
    instances.push(instanceId);
    expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId, quantity: line.quantity ?? 1 }) }))).response.status).toBe(201);
  }
  return { buyer, instances };
}
const usCosts = (first, additional = null) => ({ shippingZones: ['us'], shippingZoneCosts: { us: first }, ...(additional === null ? {} : { shippingZoneAdditionalCosts: { us: additional } }) });

describe('paying a basket (#4614)', () => {
  it('is off unless the flag is set', async () => {
    const { buyer } = await world('off');
    expect((await checkout(buyer)).response.status).toBe(404);
  });

  it('starts one payment for the whole basket and writes nothing it was not paid for', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer } = await world('start');
    const stripe = mockStripe();
    try {
      const started = await checkout(buyer);
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body.totalCents).toBe(3500);
      const created = stripe.calls.filter((c) => c.path === 'payment_intents');
      expect(created).toHaveLength(1);
      expect(created[0].body.get('amount')).toBe('3500');
      expect(created[0].body.get('transfer_data[destination]')).toBeNull(); // no single destination: it pays two sellers
      expect(created[0].body.get('metadata[basketOrderId]')).toBe(started.body.basketOrderId);
      const order = await env.DB.prepare('SELECT * FROM basket_orders WHERE basket_order_id = ?').bind(started.body.basketOrderId).first();
      expect(order).toMatchObject({ status: 'pending', total_cents: 3500 });
      expect(order.payment_intent_id).toBe(started.body.paymentIntentId);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM purchases WHERE basket_order_id = ?').bind(order.basket_order_id).first()).n).toBe(0);
    } finally { stripe.restore(); }
  });

  it('hands a double tap or a retry the payment it already started, not a second one (#4789)', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer } = await world('retry');
    const stripe = mockStripe();
    try {
      const first = await checkout(buyer);
      const second = await checkout(buyer);
      expect(first.response.status, JSON.stringify(first.body)).toBe(200);
      expect(second.body.basketOrderId).toBe(first.body.basketOrderId);
      expect(second.body.paymentIntentId).toBe(first.body.paymentIntentId);
      expect(second.body.clientSecret).toBe('cs_bk');
      expect(stripe.calls.filter((c) => c.path === 'payment_intents')).toHaveLength(1);
      expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM basket_orders WHERE user_id = (SELECT user_id FROM basket_orders WHERE basket_order_id = ?)").bind(first.body.basketOrderId).first()).n).toBe(1);
    } finally { stripe.restore(); }
  });

  it('starts a new payment when the first can no longer be paid, was for another address, or cannot be read (#4789)', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer } = await world('norepeat');
    const stripe = mockStripe();
    try {
      const first = await checkout(buyer);
      // Already paid or cancelled on Stripe's side: a fresh order, never the dead intent.
      stripe.behaviour.intentStatus = 'succeeded';
      const afterPaid = await checkout(buyer);
      expect(afterPaid.body.basketOrderId).not.toBe(first.body.basketOrderId);
      // Another address is another order.
      stripe.behaviour.intentStatus = 'requires_payment_method';
      const elsewhere = await checkout(buyer, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, line1: '9 Another Road' } });
      expect(elsewhere.body.basketOrderId).not.toBe(afterPaid.body.basketOrderId);
      // Stripe unreachable when reading it back: start a new one as before.
      stripe.behaviour.failIntentRead = true;
      const unreadable = await checkout(buyer, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, line1: '9 Another Road' } });
      expect(unreadable.response.status).toBe(200);
      expect(unreadable.body.basketOrderId).not.toBe(elsewhere.body.basketOrderId);
    } finally { stripe.restore(); }
  });

  it('charges nothing and says why when a line cannot be bought', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer } = await world('refuse');
    await env.DB.prepare("UPDATE catalog_templates SET stock_quantity = 0 WHERE template_id = 'bkco-t1-refuse'").run();
    const stripe = mockStripe();
    try {
      const refused = await checkout(buyer);
      expect(refused.response.status).toBe(409);
      expect(refused.body.lines.map((l) => l.status)).toEqual(['ok', 'sold_out']);
      expect(stripe.calls).toHaveLength(0);
    } finally { stripe.restore(); }
  });

  it('records every line and one transfer per seller, once, however often finalize runs', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer, sellers } = await world('final');
    const stripe = mockStripe();
    try {
      const started = await checkout(buyer);
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      const pi = { id: started.body.paymentIntentId, status: 'succeeded', amount: 3500, latest_charge: 'ch_bk', metadata: {
        basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) } };
      const first = await finalizeSucceededPaymentIntent(env, pi);
      expect(first.status).toBe(200);
      const firstBody = await first.json();
      // Both products are physical, so each line's one-time delivery link comes back once, and only from the call that recorded it.
      expect(firstBody.deliveryConfirmUrls).toHaveLength(2);
      expect(firstBody.deliveryConfirmUrls.every((d) => d.url.includes('confirmDelivery='))).toBe(true);
      await finalizeSucceededPaymentIntent(env, pi); // the webhook arriving after the buyer's own call
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
      expect(rows.map((r) => r.basket_line_no)).toEqual([1, 2]);
      expect(rows.every((r) => r.payment_intent_id === started.body.paymentIntentId && r.stripe_transfer_id && r.shipping_address_json)).toBe(true);
      const transfers = stripe.calls.filter((c) => c.path === 'transfers');
      expect(transfers).toHaveLength(2);
      for (const row of rows) {
        const t = transfers.find((c) => c.body.get('metadata[sellerId]') === row.seller_id);
        expect(t.body.get('amount')).toBe(String(row.total_cents - row.commission_cents));
        expect(t.body.get('source_transaction')).toBe('ch_bk');
      }
      expect(new Set(rows.map((r) => r.seller_id))).toEqual(new Set(sellers.map((s) => s.sellerId)));
      // #4980: each seller is told, once, that an order is waiting to ship (the finalize ran twice), by the order's own name,
      // with a tap that opens Orders, and with no amount and no address in it.
      for (const row of rows) {
        const { results: notices } = await env.DB.prepare(`
          SELECT n.message, n.kind FROM notifications n JOIN builders b ON b.builder_id = n.builder_id
          JOIN sellers s ON s.user_id = b.user_id WHERE s.seller_id = ? AND n.message LIKE '%ready to ship%'
        `).bind(row.seller_id).all();
        expect(notices).toHaveLength(1);
        expect(notices[0].kind).toBe('orders');
        expect(notices[0].message).toBe(`"${row.product_name}" (${row.quantity}x) was bought and is ready to ship. Open Orders to see where it goes.`);
        expect(notices[0].message).not.toMatch(/\$|\d{5}/);
      }
      expect((await env.DB.prepare('SELECT status FROM basket_orders WHERE basket_order_id = ?').bind(started.body.basketOrderId).first()).status).toBe('paid');
      expect((await api('/basket', buyer.session())).body.lines).toHaveLength(0);
      // #4617: one receipt for the whole basket, sent once however often finalize runs, naming each seller and the total.
      expect(stripe.emails).toHaveLength(1);
      expect(stripe.emails[0].subject).toBe('Your higglehaven order');
      expect(stripe.emails[0].text).toContain('Total paid: $35.00.');
      expect(stripe.emails[0].text.match(/From /g)).toHaveLength(2);
    } finally { stripe.restore(); }
  });

  it('prices each line with its shipping included, takes the 2% on all of it, pays the seller the rest, and the receipt adds up (#4812, #4603)', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer } = await world('ship');
    // $5 to send the first product and $12.50 the second, to the United States (the test address's country).
    const costs = [500, 1250];
    for (const [i, cents] of costs.entries()) {
      await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?')
        .bind(JSON.stringify({ shippingZones: ['us'], shippingZoneCosts: { us: cents } }), `bkco-t${i}-ship`).run();
    }
    const stripe = mockStripe();
    let pi;
    try {
      // Off (the default): exactly the goods, as before.
      const off = await checkout(buyer);
      expect(off.body.totalCents).toBe(3500);
      env.SHIPPING_COSTS_ENABLED = 'true';
      const started = await checkout(buyer);
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body.totalCents).toBe(3500 + 500 + 1250);
      expect(stripe.calls.filter((c) => c.path === 'payment_intents').pop().body.get('amount')).toBe('5250');
      pi = { id: started.body.paymentIntentId, status: 'succeeded', amount: 5250, latest_charge: 'ch_bk_ship', metadata: {
        basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) } };
      await finalizeSucceededPaymentIntent(env, pi);
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
      expect(rows.map((r) => [r.total_cents, r.shipping_cents])).toEqual([[1500, 500], [3750, 1250]]); // the one price, and the part of it that was shipping
      expect(rows.map((r) => r.commission_cents)).toEqual([30, 75]); // 2% of the full amount
      const transfers = stripe.calls.filter((c) => c.path === 'transfers');
      for (const row of rows) {
        const t = transfers.find((c) => c.body.get('metadata[sellerId]') === row.seller_id);
        expect(t.body.get('amount')).toBe(String(row.total_cents - row.commission_cents));
      }
      expect(stripe.emails[0].text).not.toContain('Shipping');
      expect(stripe.emails[0].text).toContain('Total paid: $52.50.');
    } finally { delete env.SHIPPING_COSTS_ENABLED; stripe.restore(); }
  });

  it('charges nothing and says why when the address is somewhere one line\'s seller does not send to (#4672)', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer } = await world('excl');
    // The second product is sent to the United States only; the first goes everywhere.
    await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?')
      .bind(JSON.stringify({ shippingZones: ['us'] }), 'bkco-t1-excl').run();
    const stripe = mockStripe();
    try {
      const canada = { ...TEST_SHIPPING_ADDRESS, country: 'CA', region: 'BC', postalCode: 'V6B 1A1' };
      const refused = await checkout(buyer, { shippingAddress: canada });
      expect(refused.response.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body.code).toBe('not_shippable_there');
      // Names the product it is about (the basket holds two), says where it does go, and that nothing was charged.
      expect(refused.body.error).toBe('"Thing 1 excl" ships to United States only, so it cannot be sent to that country. You were not charged.');
      expect(stripe.calls.filter((c) => c.path === 'payment_intents')).toHaveLength(0);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM basket_orders WHERE user_id = (SELECT user_id FROM users WHERE username = ?)').bind('bkco-buyer-excl').first()).n).toBe(0);
      // The same basket to an address inside the zones is accepted.
      const accepted = await checkout(buyer, { shippingAddress: TEST_SHIPPING_ADDRESS });
      expect(accepted.response.status, JSON.stringify(accepted.body)).toBe(200);
    } finally { stripe.restore(); }
  });

  it('pays the other sellers, finishes the order and then reports it when one seller\'s Transfer fails (#4703)', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer, sellers } = await world('stuck');
    const stripe = mockStripe({ failTransferTo: 'acct_0_stuck' });
    try {
      const started = await checkout(buyer);
      const pi = { id: started.body.paymentIntentId, status: 'succeeded', amount: 3500, latest_charge: 'ch_bk', metadata: {
        basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) } };
      // The failure still reaches the caller (so the webhook is redelivered) ...
      await expect(finalizeSucceededPaymentIntent(env, pi)).rejects.toBeTruthy();
      // ... but the second seller was paid, the order is paid, the basket is empty and the receipt went out.
      const rows = (await env.DB.prepare('SELECT seller_id, stripe_transfer_id FROM purchases WHERE basket_order_id = ?').bind(started.body.basketOrderId).all()).results;
      expect(rows.find((r) => r.seller_id === sellers[1].sellerId).stripe_transfer_id).toBeTruthy();
      expect(rows.find((r) => r.seller_id === sellers[0].sellerId).stripe_transfer_id).toBeNull();
      expect((await env.DB.prepare('SELECT status FROM basket_orders WHERE basket_order_id = ?').bind(started.body.basketOrderId).first()).status).toBe('paid');
      expect((await api('/basket', buyer.session())).body.lines).toHaveLength(0);
      expect(stripe.emails).toHaveLength(1);
    } finally { stripe.restore(); }
  });

  // #5140: found against Stripe's test mode. The buyer's own finalize call used to fail with the provider's sentence when a
  // seller's Transfer could not be made, although the order was paid and recorded. The buyer gets their order; the failure
  // stays ours (the line has no transfer yet, which is what the retry on the cron looks for).
  it('answers the buyer with their order when a seller\'s Transfer fails, and leaves that seller to be paid later', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer, sellers } = await world('stuckbuyer');
    const stripe = mockStripe({ failTransferTo: 'acct_0_stuckbuyer' });
    try {
      const started = await checkout(buyer);
      stripe.behaviour.intentStatus = 'succeeded'; // what the buyer's finalize call reads back from Stripe
      const answered = await api('/purchases/finalize', buyer.session({ method: 'POST', body: JSON.stringify({ paymentIntentId: started.body.paymentIntentId }) }));
      expect(answered.response.status, JSON.stringify(answered.body)).toBeLessThan(300);
      expect(answered.body.purchases).toHaveLength(2);
      expect(JSON.stringify(answered.body)).not.toMatch(/stripe|insufficient|acct_/i);
      const rows = (await env.DB.prepare('SELECT seller_id, stripe_transfer_id FROM purchases WHERE basket_order_id = ?').bind(started.body.basketOrderId).all()).results;
      expect(rows.find((r) => r.seller_id === sellers[1].sellerId).stripe_transfer_id).toBeTruthy();
      expect(rows.find((r) => r.seller_id === sellers[0].sellerId).stripe_transfer_id).toBeNull(); // still owed, for the retry
      expect((await env.DB.prepare('SELECT status FROM basket_orders WHERE basket_order_id = ?').bind(started.body.basketOrderId).first()).status).toBe('paid');
    } finally { stripe.restore(); }
  });

  it('refuses a payment whose amount is not the order total', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer } = await world('amount');
    const stripe = mockStripe();
    try {
      const started = await checkout(buyer);
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      await expect(finalizeSucceededPaymentIntent(env, { id: started.body.paymentIntentId, status: 'succeeded', amount: 100, metadata: { basketOrderId: started.body.basketOrderId } })).rejects.toThrow();
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM purchases WHERE basket_order_id = ?').bind(started.body.basketOrderId).first()).n).toBe(0);
    } finally { stripe.restore(); }
  });
});

async function paid(tag) {
  env.BASKET_CHECKOUT_ENABLED = 'true';
  const w = await world(tag);
  const stripe = mockStripe();
  const started = await checkout(w.buyer);
  const pi = { id: started.body.paymentIntentId, status: 'succeeded', amount: 3500, latest_charge: 'ch_bk', metadata: {
    basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) } };
  await finalizeSucceededPaymentIntent(env, pi);
  return { ...w, stripe, pi, orderId: started.body.basketOrderId };
}

describe('refunds, disputes and a stopped seller for a basket line (#4616)', () => {
  it('refunds one line against the shared payment and pulls back only that seller part of the Transfer', async () => {
    const w = await paid('refund');
    try {
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(w.orderId).all();
      const done = await api(`/purchases/${rows[0].purchase_id}/refund`, w.sellers[0].session({ method: 'POST' }));
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      const refund = w.stripe.calls.filter((c) => c.path === 'refunds');
      expect(refund).toHaveLength(1);
      expect(refund[0].body.get('payment_intent')).toBe(w.pi.id);
      expect(refund[0].body.get('amount')).toBe(String(Math.floor(rows[0].total_cents * 0.99)));
      expect(refund[0].body.get('reverse_transfer')).toBeNull();
      const reversal = w.stripe.calls.find((c) => c.path === `transfers/${rows[0].stripe_transfer_id}/reversals`);
      expect(reversal.body.get('amount')).toBe(String(rows[0].total_cents - rows[0].commission_cents));
      const after = await env.DB.prepare('SELECT purchase_id, refunded_at FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(w.orderId).all();
      expect(after.results.map((r) => !!r.refunded_at)).toEqual([true, false]);
    } finally { w.stripe.restore(); }
  });

  it('a refund finished a day late is not sent twice: the refund already on the charge is found by its purchase id (#5551)', async () => {
    const w = await paid('refundtwice');
    try {
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(w.orderId).all();
      w.stripe.behaviour.failReversal = true; // the refund lands, the seller's reversal fails, the order is released for another try
      const first = await api(`/purchases/${rows[0].purchase_id}/refund`, w.sellers[0].session({ method: 'POST' }));
      expect(first.response.status).toBeGreaterThanOrEqual(400);
      expect(w.stripe.calls.filter((c) => c.method === 'POST' && c.path === 'refunds')).toHaveLength(1);
      expect((await env.DB.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(rows[0].purchase_id).first()).refunded_at).toBeNull();
      // More than a day later Stripe no longer honours the first call's idempotency key: the stand-in has no key, so a second POST would be a second refund.
      w.stripe.behaviour.failReversal = false;
      const second = await api(`/purchases/${rows[0].purchase_id}/refund`, w.sellers[0].session({ method: 'POST' }));
      expect(second.response.status, JSON.stringify(second.body)).toBe(200);
      expect(w.stripe.calls.filter((c) => c.method === 'POST' && c.path === 'refunds')).toHaveLength(1); // still the one refund
      expect(w.stripe.calls.some((c) => c.path === `transfers/${rows[0].stripe_transfer_id}/reversals` && c.method === 'POST')).toBe(true);
    } finally { w.stripe.restore(); }
  });

  it('refunds 99% of a line\'s whole price, shipping included, and pulls the seller\'s part back out of its Transfer (#4812, #4603)', async () => {
    const w = await paid('refundship');
    try {
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(w.orderId).all();
      await env.DB.prepare('UPDATE purchases SET shipping_cents = 500 WHERE purchase_id = ?').bind(rows[0].purchase_id).run();
      const done = await api(`/purchases/${rows[0].purchase_id}/refund`, w.sellers[0].session({ method: 'POST' }));
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      const refund = w.stripe.calls.filter((c) => c.path === 'refunds');
      expect(refund[0].body.get('amount')).toBe(String(Math.round(rows[0].total_cents * 0.99)));
      const reversal = w.stripe.calls.find((c) => c.path === `transfers/${rows[0].stripe_transfer_id}/reversals`);
      expect(reversal.body.get('amount')).toBe(String(rows[0].total_cents - rows[0].commission_cents));
    } finally { w.stripe.restore(); }
  });

  it('does not let a refund event for the shared charge touch an arbitrary line', async () => {
    const w = await paid('refundevent');
    try {
      env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
      const body = JSON.stringify({ id: 'evt_bk', type: 'charge.refunded', created: 1, data: { object: { payment_intent: w.pi.id, refunded: true } } });
      const ts = Math.floor(Date.now() / 1000);
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const sig = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${body}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
      const res = await SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${sig}` }, body });
      expect(res.status).toBe(200);
      const { results } = await env.DB.prepare('SELECT refunded_at FROM purchases WHERE basket_order_id = ?').bind(w.orderId).all();
      expect(results.every((r) => r.refunded_at === null)).toBe(true);
    } finally { w.stripe.restore(); env.STRIPE_WEBHOOK_SECRET = undefined; }
  });

  it('applies a dispute on the shared charge to every line of the order', async () => {
    const w = await paid('dispute');
    try {
      env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
      const body = JSON.stringify({ id: 'evt_bkd', type: 'charge.dispute.funds_withdrawn', created: 5, data: { object: { payment_intent: w.pi.id } } });
      const ts = Math.floor(Date.now() / 1000);
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const sig = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${body}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
      const res = await SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${sig}` }, body });
      expect(res.status).toBe(200);
      const { results } = await env.DB.prepare('SELECT refunded_at FROM purchases WHERE basket_order_id = ?').bind(w.orderId).all();
      expect(results).toHaveLength(2);
      expect(results.every((r) => r.refunded_at !== null)).toBe(true);
    } finally { w.stripe.restore(); env.STRIPE_WEBHOOK_SECRET = undefined; }
  });

  it('refunds a line whole, and pays no Transfer, when its seller was stopped before the payment was recorded', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const w = await world('stopped');
    const stripe = mockStripe();
    try {
      const started = await checkout(w.buyer);
      const sellerUser = (await env.DB.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(w.sellers[0].sellerId).first()).user_id;
      await env.DB.prepare("INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at) VALUES ('sus-bk', ?, ?, 'x', '2099-01-01T00:00:00Z')").bind(sellerUser, sellerUser).run();
      await finalizeSucceededPaymentIntent(env, { id: started.body.paymentIntentId, status: 'succeeded', amount: 3500, latest_charge: 'ch_bk', metadata: { basketOrderId: started.body.basketOrderId, shippingAddress: '' } });
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
      expect(rows[0].refunded_at).not.toBeNull();
      expect(rows[0].stripe_transfer_id).toBeNull();
      expect(rows[1].stripe_transfer_id).not.toBeNull();
      const refund = stripe.calls.find((c) => c.path === 'refunds');
      expect(refund.body.get('amount')).toBe(String(rows[0].total_cents));
      expect(stripe.calls.filter((c) => c.path === 'transfers')).toHaveLength(1);
      // #4993: the seller who was stopped is not told "ready to ship" for a line that was refunded; the other seller is.
      expect(await shipNotices(w.sellers[0].sellerId)).toHaveLength(0);
      expect(await shipNotices(w.sellers[1].sellerId)).toHaveLength(1);
    } finally { stripe.restore(); }
  });

  it('still tells each seller of a standing line, and still tells one whose line is recorded as an orphan (#4980, #4993)', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const w = await world('orphan');
    const stripe = mockStripe();
    try {
      const started = await checkout(w.buyer);
      // The second seller's product leaves its place after the payment, so its line is written by the orphan path.
      await env.DB.prepare('DELETE FROM placed_instances WHERE instance_id = ?').bind(w.instances[1]).run();
      await finalizeSucceededPaymentIntent(env, { id: started.body.paymentIntentId, status: 'succeeded', amount: 3500, latest_charge: 'ch_bk2', metadata: { basketOrderId: started.body.basketOrderId, shippingAddress: '' } });
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
      expect(rows).toHaveLength(2);
      expect(await shipNotices(w.sellers[0].sellerId)).toHaveLength(1);
      expect(await shipNotices(w.sellers[1].sellerId)).toHaveLength(1);
    } finally { stripe.restore(); }
  });
});

describe('the seller order notice for a mixed basket (#4993)', () => {
  it('tells the seller of the physical line to ship and tells the seller of the digital line nothing', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer, sellers } = await world('mixed-notice', { digitalSecond: true });
    const stripe = mockStripe();
    try {
      const started = await checkout(buyer);
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      await finalizeSucceededPaymentIntent(env, { id: started.body.paymentIntentId, status: 'succeeded', amount: started.body.totalCents, latest_charge: 'ch_mixed', metadata: { basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) } });
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
      expect(rows).toHaveLength(2);
      expect(await shipNotices(sellers[0].sellerId)).toHaveLength(1);
      expect(await shipNotices(sellers[1].sellerId)).toHaveLength(0);
    } finally { stripe.restore(); }
  });
});

describe('what a basket charges is what its quote shows (#4951)', () => {
  // Each case: the lines, and the shipping in cents the quote and the charge must both come to.
  const CASES = [
    // The reported one: one seller, two $10 lines, each $5 first / $2 each additional: $5 + $2 = $7 (it charged $10).
    ['one seller, two lines, an each-additional amount', [{ seller: 0, priceCents: 1000, metadata: usCosts(500, 200) }, { seller: 0, priceCents: 1000, metadata: usCosts(500, 200) }], 700],
    ['one seller, two lines, no each-additional amount: both pay their own', [{ seller: 0, priceCents: 1000, metadata: usCosts(500) }, { seller: 0, priceCents: 1000, metadata: usCosts(800) }], 1300],
    ['one seller, one line of three, an each-additional amount', [{ seller: 0, priceCents: 1000, metadata: usCosts(500, 150), quantity: 3 }], 800],
    ['the larger first amount leads, whichever line it is', [{ seller: 0, priceCents: 1000, metadata: usCosts(500, 150) }, { seller: 0, priceCents: 1000, metadata: usCosts(800, 200) }], 950],
    ['two sellers are never combined', [{ seller: 0, priceCents: 1000, metadata: usCosts(500, 150) }, { seller: 1, priceCents: 2500, metadata: usCosts(800, 200) }, { seller: 0, priceCents: 700, metadata: usCosts(300, 100) }], 500 + 100 + 800],
    ['a digital good with stored costs is neither quoted nor charged shipping', [{ seller: 0, priceCents: 1000, metadata: usCosts(500, 200) }, { seller: 0, priceCents: 900, metadata: { ...usCosts(900, 900), digitalGoodDisclaimer: true } }], 500],
  ];
  for (const [name, spec, shipping] of CASES) {
    it(`${name}: quote and charge agree on ${shipping} cents, and the commission follows the same figure`, async () => {
      env.BASKET_CHECKOUT_ENABLED = 'true';
      env.SHIPPING_COSTS_ENABLED = 'true';
      const { buyer } = await shippingWorld(`m${CASES.findIndex((c) => c[0] === name)}`, spec);
      const stripe = mockStripe();
      try {
        const quoted = (await api('/basket/quote?country=US&zip=97201', buyer.session())).body;
        expect(quoted.totals.shippingCents).toBe(shipping);
        const goods = spec.reduce((sum, l) => sum + l.priceCents * (l.quantity ?? 1), 0);
        const started = await checkout(buyer);
        expect(started.response.status, JSON.stringify(started.body)).toBe(200);
        expect(started.body.shippingCents).toBe(shipping);
        expect(started.body.totalCents).toBe(goods + shipping);
        expect(quoted.totals.totalCents).toBe(started.body.totalCents);
        expect(stripe.calls.filter((c) => c.path === 'payment_intents').pop().body.get('amount')).toBe(String(goods + shipping));
        const pi = { id: started.body.paymentIntentId, status: 'succeeded', amount: goods + shipping, latest_charge: `ch_${started.body.basketOrderId}`, metadata: {
          basketOrderId: started.body.basketOrderId, shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) } };
        await finalizeSucceededPaymentIntent(env, pi);
        const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
        // The lines add up to the one amount; the commission is on each line's full amount (as the quote says) and sums to
        // the quote's own commissions; the seller is sent the line's total minus that commission.
        expect(rows.reduce((sum, r) => sum + r.shipping_cents, 0)).toBe(shipping);
        expect(rows.reduce((sum, r) => sum + r.total_cents, 0)).toBe(goods + shipping);
        expect(rows.reduce((sum, r) => sum + r.commission_cents, 0)).toBe(quoted.lines.reduce((sum, l) => sum + l.commissionCents, 0));
        expect(quoted.sellers.reduce((sum, s) => sum + s.commissionCents, 0)).toBe(rows.reduce((sum, r) => sum + r.commission_cents, 0));
        for (const row of rows) expect(row.commission_cents).toBe(Math.round(row.total_cents * 0.02));
        const transfers = stripe.calls.filter((c) => c.path === 'transfers');
        for (const row of rows) {
          const t = transfers.find((c) => c.body.get('metadata[sellerId]') === row.seller_id);
          expect(t).toBeTruthy();
        }
      } finally { delete env.SHIPPING_COSTS_ENABLED; stripe.restore(); }
    });
  }

  it('adds nothing, in the quote or the charge, while the switch is off, whatever the stored costs', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { buyer } = await shippingWorld('moff', [{ seller: 0, priceCents: 1000, metadata: usCosts(500, 200) }, { seller: 0, priceCents: 1000, metadata: usCosts(500, 200) }]);
    const stripe = mockStripe();
    try {
      const quoted = (await api('/basket/quote?country=US&zip=97201', buyer.session())).body;
      expect(quoted.totals).toEqual({ goodsCents: 2000, shippingCents: 0, totalCents: 2000 });
      const started = await checkout(buyer);
      expect(started.body.totalCents).toBe(2000);
      expect(started.body.shippingCents).toBe(0);
    } finally { stripe.restore(); }
  });
});

// #4970 (part of #4603): the Basket leaf asks for `?priceForMe=1`, and with shipping costs on the quote is priced for the buyer's own
// saved address (the one the address step starts on), so Total and Pay are the one price the sheet and the order carry. The example is
// the walk's: a lamp x3 from one seller ($20 each, $4 per item in the East, $5 in the West) and a vase x2 from another ($15 each, $6 then
// $2.50): East $110.50, West $113.50, nothing netted across sellers.
describe('the basket quote for the buyer, shipping included (#4970)', () => {
  const lamp = { seller: 0, priceCents: 2000, quantity: 3, metadata: { shippingZones: ['us'], shippingZoneCosts: { us: 400 }, shippingUsRegionCosts: { east: 400, west: 500 } } };
  const vase = { seller: 1, priceCents: 1500, quantity: 2, metadata: { shippingZones: ['us'], shippingZoneCosts: { us: 600 }, shippingZoneAdditionalCosts: { us: 250 } } };
  const HOME = (postalCode, extra = {}) => ({ recipientName: 'Sam Rivera', line1: '12 Pine Street', line2: '', city: 'Somewhere', region: 'NY', postalCode, country: 'US', phone: '', ...extra });
  const saveAddress = async (buyer, address) => expect((await api('/addresses', buyer.session({ method: 'POST', body: JSON.stringify(address) }))).response.status).toBe(201);
  const forMe = (buyer, query = '') => api(`/basket/quote?priceForMe=1${query}`, buyer.session());
  let stripe;
  beforeEach(() => { stripe = mockStripe(); }); // a line is a card payment only with Stripe configured, as the checkout tests above have it
  afterEach(() => { delete env.SHIPPING_COSTS_ENABLED; stripe.restore(); });

  it('quotes the East and the West address at the figures the checkout charges, nothing netted across sellers, and says shipping is included', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.SHIPPING_COSTS_ENABLED = 'true';
    const east = await shippingWorld('pfm-east', [lamp, vase]);
    await saveAddress(east.buyer, HOME('10001'));
    const west = await shippingWorld('pfm-west', [lamp, vase]);
    await saveAddress(west.buyer, HOME('94103', { region: 'CA' }));
    {
      const quotedEast = (await forMe(east.buyer)).body;
      expect(quotedEast).toMatchObject({ shippingIncluded: true, needsDestination: false });
      expect(quotedEast.totals).toEqual({ goodsCents: 9000, shippingCents: 2050, totalCents: 11050 }); // lamp 3 x 400 = 1200; vase 600 + 250 = 850
      const quotedWest = (await forMe(west.buyer)).body;
      expect(quotedWest.totals).toEqual({ goodsCents: 9000, shippingCents: 2350, totalCents: 11350 }); // lamp 3 x 500 = 1500; vase 850
      // What the checkout charges for the same basket at the same address is the quote's total.
      const eastAddress = { name: 'Sam Rivera', line1: '12 Pine Street', line2: '', city: 'Somewhere', region: 'NY', postalCode: '10001', country: 'US' };
      const startedEast = await checkout(east.buyer, { shippingAddress: eastAddress });
      expect(startedEast.response.status, JSON.stringify(startedEast.body)).toBe(200);
      expect(startedEast.body.totalCents).toBe(quotedEast.totals.totalCents);
      expect(stripe.calls.filter((c) => c.path === 'payment_intents').pop().body.get('amount')).toBe('11050');
      const westAddress = { ...eastAddress, region: 'CA', postalCode: '94103' };
      const startedWest = await checkout(west.buyer, { shippingAddress: westAddress });
      expect(startedWest.body.totalCents).toBe(quotedWest.totals.totalCents);
    }
  });

  it('prices for the address the step starts on: the default, else the first saved one', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const { buyer } = await shippingWorld('pfm-start', [lamp, vase]);
    await saveAddress(buyer, HOME('94103', { region: 'CA' })); // the first saved becomes the default
    await saveAddress(buyer, HOME('10001'));
    expect((await forMe(buyer)).body.totals.totalCents).toBe(11350);
    const list = (await api('/addresses', buyer.session())).body;
    const east = (list.addresses || list).find((a) => a.postalCode === '10001');
    expect((await api(`/addresses/${east.addressId}/default`, buyer.session({ method: 'POST' }))).response.status).toBe(200);
    expect((await forMe(buyer)).body.totals.totalCents).toBe(11050);
  });

  it('says it needs a destination, and draws no final amount, when something is shipped and no address is saved', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const { buyer } = await shippingWorld('pfm-none', [lamp, vase]);
    const quoted = (await forMe(buyer)).body;
    expect(quoted).toMatchObject({ needsDestination: true, shippingIncluded: false });
    expect(quoted.totals).toEqual({ goodsCents: 9000, shippingCents: 0, totalCents: 9000 }); // the goods alone: not a final amount
    // A basket of a digital good alone needs no address, so it is final.
    const digital = await shippingWorld('pfm-digital', [{ seller: 0, priceCents: 900, metadata: { ...lamp.metadata, digitalGoodDisclaimer: true } }]);
    expect((await forMe(digital.buyer)).body).toMatchObject({ needsDestination: false, shippingIncluded: false });
  });

  it('is exactly what it was with the switch off, or without priceForMe: no new field, no change to a figure', async () => {
    const off = await shippingWorld('pfm-off', [lamp, vase]);
    await saveAddress(off.buyer, HOME('10001'));
    const plainOff = (await api('/basket/quote', off.buyer.session())).body;
    const askedOff = (await forMe(off.buyer)).body;
    expect(askedOff).toEqual(plainOff);
    expect(askedOff).not.toHaveProperty('shippingIncluded');
    expect(askedOff).not.toHaveProperty('needsDestination');
    expect(askedOff.totals).toEqual({ goodsCents: 9000, shippingCents: 0, totalCents: 9000 });
    env.SHIPPING_COSTS_ENABLED = 'true';
    const plainOn = (await api('/basket/quote', off.buyer.session())).body; // asked the old way, with the switch on: still no destination
    expect(plainOn).not.toHaveProperty('shippingIncluded');
    expect(plainOn.totals.shippingCents).toBe(0);
  });

  // A shipped line the destination is not sent to: its shipping reads 0 (no cost is set for a country it does not go to), which is not a
  // price, and the checkout refuses it (409). The quote must not call that final.
  const CA = (extra = {}) => ({ recipientName: 'Sam Rivera', line1: '12 Pine Street', line2: '', city: 'Toronto', region: 'ON', postalCode: 'M5V 2T6', country: 'CA', phone: '', ...extra });
  const usOnly = { ...lamp, metadata: { shippingZones: ['us'], shippingZoneCosts: { us: 400 } } };

  it('is not final, and says it needs a destination, when a shipped line is not sent to the starting address (the checkout would refuse it)', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.SHIPPING_COSTS_ENABLED = 'true';
    const { buyer } = await shippingWorld('pfm-nosend', [usOnly, { ...vase, metadata: { ...vase.metadata } }]);
    await saveAddress(buyer, CA());
    const quoted = (await forMe(buyer)).body;
    expect(quoted).toMatchObject({ needsDestination: true, shippingIncluded: false });
    const refused = await checkout(buyer, { shippingAddress: { name: 'Sam Rivera', line1: '12 Pine Street', line2: '', city: 'Toronto', region: 'ON', postalCode: 'M5V 2T6', country: 'CA' } });
    expect(refused.response.status, JSON.stringify(refused.body)).toBe(409); // the reason the figure may not be drawn as final
    expect(JSON.stringify(quoted)).not.toContain('Toronto');
    expect(JSON.stringify(quoted)).not.toContain('M5V');
  });

  it('keeps a mixed basket sane: the unshippable line makes the others\' figures neither wrong nor netted, a digital line alone is final', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const digital = { seller: 1, priceCents: 900, metadata: { ...vase.metadata, digitalGoodDisclaimer: true } };
    const mixed = await shippingWorld('pfm-mixed', [usOnly, digital]);
    await saveAddress(mixed.buyer, CA());
    const quoted = (await forMe(mixed.buyer)).body;
    expect(quoted.needsDestination).toBe(true); // the physical line is not sent to CA
    expect(quoted.totals).toEqual({ goodsCents: 6900, shippingCents: 0, totalCents: 6900 }); // lamp 3 x 2000 + 900; no shipping invented, none netted
    // The same basket with a US address is final and carries only the physical line's shipping (lamp 3 x 400); the digital line adds none.
    const us = await shippingWorld('pfm-mixed-us', [usOnly, digital]);
    await saveAddress(us.buyer, HOME('10001'));
    const priced = (await forMe(us.buyer)).body;
    expect(priced).toMatchObject({ needsDestination: false, shippingIncluded: true });
    expect(priced.totals).toEqual({ goodsCents: 6900, shippingCents: 1200, totalCents: 8100 });
    // A digital good alone needs no destination whatever the saved address.
    const only = await shippingWorld('pfm-digital-ca', [digital]);
    await saveAddress(only.buyer, CA());
    expect((await forMe(only.buyer)).body).toMatchObject({ needsDestination: false, shippingIncluded: false });
  });

  it('a seller that sends there with no cost set (a free zone) gives a final figure with nothing added', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const free = { seller: 0, priceCents: 2000, quantity: 3, metadata: { shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 400 } } }; // sent to CA, no CA amount
    const { buyer } = await shippingWorld('pfm-free', [free]);
    await saveAddress(buyer, CA());
    const quoted = (await forMe(buyer)).body;
    expect(quoted).toMatchObject({ needsDestination: false, shippingIncluded: false });
    expect(quoted.totals).toEqual({ goodsCents: 6000, shippingCents: 0, totalCents: 6000 });
  });

  it('a sold-out or price-changed line does not hide or invent the other lines\' figures', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const { buyer, instances } = await shippingWorld('pfm-status', [lamp, vase, { ...vase, seller: 1, priceCents: 700 }]);
    await saveAddress(buyer, HOME('10001'));
    // A price the buyer last saw that is not the live one: that line is price_changed and counts toward no total.
    const changed = (await forMe(buyer, `&expected=${encodeURIComponent(`${instances[2]}:100`)}`)).body;
    expect(changed.lines.find((l) => l.instanceId === instances[2]).status).toBe('price_changed');
    expect(changed.payable).toBe(false);
    expect(changed).toMatchObject({ needsDestination: false, shippingIncluded: true });
    expect(changed.totals).toEqual({ goodsCents: 9000, shippingCents: 2050, totalCents: 11050 }); // the two ok lines at East, as before
    // A sold-out line is listed with its status and counts toward nothing; the rest is priced for the address.
    await env.DB.prepare('UPDATE catalog_templates SET stock_quantity = 0 WHERE template_id = ?').bind('bkco-ship-1-pfm-status').run();
    const gone = (await forMe(buyer)).body;
    expect(gone.lines.find((l) => l.instanceId === instances[1]).status).toBe('sold_out');
    expect(gone.payable).toBe(false);
    expect(gone.totals.shippingCents).toBe(1200 + 850); // lamp 3 x 400; the remaining vase line (x2) is now its seller's first line: 600 + 250
  });

  it('never carries the address, only the buyer reads their own, and an explicit country still wins', async () => {
    env.SHIPPING_COSTS_ENABLED = 'true';
    const a = await shippingWorld('pfm-priv-a', [lamp, vase]);
    await saveAddress(a.buyer, HOME('10001', { recipientName: 'Priya Ramanathan', line1: '77 Quince Lane', city: 'Zanesville' }));
    const body = JSON.stringify((await forMe(a.buyer)).body);
    for (const secret of ['Priya', 'Ramanathan', 'Quince', 'Zanesville', '10001']) expect(body).not.toContain(secret);
    // Another buyer with no saved address is not priced for this one's.
    const b = await shippingWorld('pfm-priv-b', [lamp, vase]);
    expect((await forMe(b.buyer)).body).toMatchObject({ needsDestination: true });
    // Anonymous is refused as before.
    expect((await api('/basket/quote?priceForMe=1')).response.status).toBe(401);
    // A country given in the query is the test seam the quote has always had; it is not overridden by the saved address.
    expect((await forMe(a.buyer, '&country=US&zip=94103')).body.totals.totalCents).toBe(11350);
  });
});
