// #5272 (the return action; design on the issue, 2026-12-24): the owner's own tap that returns buyers' money for sales held for a seller
// who never finished payout set-up. Offered only where a longest hold is set and that seller's oldest held sale has passed it; it names a
// count and a total, refunds each order from the platform's own charge, voids the held share so no Transfer ever goes, tells the buyers
// why, writes the admin log, and from then on nothing more is sold as held for that seller. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { notOnSaleTemplateIds } from './lib/payouts-to-charge.js';
import { heldReturnRefusal, HELD_RETURN_BUYER_REASON } from './lib/held-sales-return.js';

const DAY = 86400000;
let admin;
let host;
let landletId;
let counter = 0;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('hrt-admin');
  host = await signupAdmin('hrt-host');
  landletId = 'hrt-landlet';
  expect((await api('/landlets', admin.session({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
});

async function product(seller, priceCents) {
  counter += 1;
  const tag = `n${counter}`;
  const templateId = `hrt-template-${tag}`;
  expect((await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }))).response.status).toBe(201);
  const instanceId = `hrt-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return { tag, templateId, instanceId };
}

// Start a purchase with Stripe faked at the fetch boundary. Returns the response and the metadata sent with the payment (null when none).
async function startPurchase(instanceId, buyer, tag) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.HELD_SALES_ENABLED = 'true';
  let sent = null;
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('stripe.com')) {
      if (url.endsWith('/payment_intents')) sent = new URLSearchParams(String(init?.body || ''));
      return new Response(JSON.stringify({ id: `pi_hrt_${tag}`, client_secret: `cs_${tag}` }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  };
  try {
    const res = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({}) }));
    const metadata = sent ? Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value])) : null;
    return { res, metadata };
  } finally {
    globalThis.fetch = originalFetch;
    env.STRIPE_SECRET_KEY = undefined;
    delete env.HELD_SALES_ENABLED;
  }
}

// A held sale made the way a buyer makes one, then aged. Returns the order's id.
async function heldSale(seller, priceCents, ageDays) {
  const { tag, instanceId } = await product(seller, priceCents);
  const buyer = await signupBuilder(`hrt-buyer-${tag}`);
  const { res, metadata } = await startPurchase(instanceId, buyer, tag);
  expect(res.response.status, JSON.stringify(res.body)).toBe(200);
  const finalized = await finalizeSucceededPaymentIntent(env, { id: `pi_hrt_${tag}`, status: 'succeeded', amount: priceCents, metadata });
  const { purchaseId } = (await finalized.json()).purchase;
  await env.DB.prepare('UPDATE held_seller_shares SET created_at = ? WHERE purchase_id = ?').bind(new Date(Date.now() - ageDays * DAY).toISOString(), purchaseId).run();
  return purchaseId;
}

// Run with Stripe faked and the given variables set; returns what was asked of Stripe.
async function withStripe(vars, run) {
  const originalFetch = globalThis.fetch;
  Object.assign(env, { STRIPE_SECRET_KEY: 'test-stripe-key' }, vars);
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const method = init?.method || 'GET';
    calls.push({ method, url, body: new URLSearchParams(String(init?.body || '')) });
    if (method === 'GET') return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { await run(); } finally {
    globalThis.fetch = originalFetch;
    env.STRIPE_SECRET_KEY = undefined;
    for (const key of Object.keys(vars)) delete env[key];
  }
  return calls;
}
const plan = (who, sellerId) => api(`/auth/admin-held-sales-return?sellerId=${encodeURIComponent(sellerId)}`, who ? who.session() : {});
const press = (who, body) => api('/auth/admin-held-sales-return', (who ? who.session : (init) => init)({ method: 'POST', body: JSON.stringify(body) }));
const heldState = (id) => env.DB.prepare('SELECT state FROM held_seller_shares WHERE purchase_id = ?').bind(id).first().then((row) => row?.state);
const orderRow = (id) => env.DB.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(id).first();
const logRows = (sellerId) => env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'held_sales_returned' AND target_id = ? ORDER BY created_at").bind(sellerId).all().then((r) => r.results.map((row) => JSON.parse(row.detail_json)));

describe('when what is held may be returned (#5272)', () => {
  const totals = (ageDays, n = 1) => ({ heldCount: n, heldCents: 980 * n, oldestAt: new Date(Date.now() - ageDays * DAY).toISOString() });
  it('only past a longest hold that is set, never for a seller who has finished set-up, and always once a return has started', () => {
    expect(heldReturnRefusal({ maxDays: 30, totals: totals(31), payoutStatus: 'not_started', started: false })).toBeNull();
    expect(heldReturnRefusal({ maxDays: 30, totals: totals(29), payoutStatus: 'not_started', started: false })).toBe("This seller's oldest held sale has not passed the longest hold of 30 days.");
    expect(heldReturnRefusal({ maxDays: 1, totals: totals(0.5), payoutStatus: 'pending', started: false })).toBe("This seller's oldest held sale has not passed the longest hold of 1 day.");
    expect(heldReturnRefusal({ maxDays: null, totals: totals(5000), payoutStatus: 'not_started', started: false })).toBe('No longest hold is set, so nothing held is returned to buyers.');
    expect(heldReturnRefusal({ maxDays: 30, totals: totals(31), payoutStatus: 'complete', started: true })).toBe('This seller has finished payout set-up, so what is held is being sent to them.');
    expect(heldReturnRefusal({ maxDays: 30, totals: { heldCount: 0, heldCents: 0, oldestAt: null }, payoutStatus: 'not_started', started: true })).toBe('Nothing is held for this seller.');
    expect(heldReturnRefusal({ maxDays: 30, totals: totals(1), payoutStatus: 'not_started', started: true })).toBeNull(); // the rest of a batch
    expect(heldReturnRefusal({ maxDays: null, totals: totals(1), payoutStatus: 'not_started', started: true })).toBeNull();
  });
});

describe('the owner returns held sales to buyers (#5272)', () => {
  it('is for a full admin only, and a person is told nothing', async () => {
    const seller = await signupSeller('hrt-seller-auth');
    expect((await plan(null, seller.sellerId)).response.status).toBe(401);
    expect((await plan(seller, seller.sellerId)).response.status).toBe(403);
    expect((await press(null, { sellerId: seller.sellerId, expectedCount: 0, expectedRefundCents: 0 })).response.status).toBe(401);
    expect((await press(seller, { sellerId: seller.sellerId, expectedCount: 0, expectedRefundCents: 0 })).response.status).toBe(403);
  });

  it('returns nothing while no longest hold is set, or before it has passed, and asks Stripe for nothing', async () => {
    const seller = await signupSeller('hrt-seller-early');
    const id = await heldSale(seller, 1000, 200);
    const calls = await withStripe({}, async () => {
      const looked = await plan(admin, seller.sellerId);
      expect(looked.response.status).toBe(409);
      expect(looked.body.error).toBe('No longest hold is set, so nothing held is returned to buyers.');
      expect((await press(admin, { sellerId: seller.sellerId, expectedCount: 1, expectedRefundCents: 990 })).response.status).toBe(409);
    });
    const early = await withStripe({ HELD_MAX_DAYS: '365' }, async () => {
      const refused = await press(admin, { sellerId: seller.sellerId, expectedCount: 1, expectedRefundCents: 990 });
      expect(refused.response.status).toBe(409);
      expect(refused.body.error).toBe("This seller's oldest held sale has not passed the longest hold of 365 days.");
    });
    expect([...calls, ...early]).toEqual([]);
    expect(await heldState(id)).toBe('held');
    expect((await orderRow(id)).refunded_at).toBeNull();
    expect(await logRows(seller.sellerId)).toEqual([]);
  });

  it('names the count and the total, refuses a figure that has moved, then refunds each order from the platform charge and voids the share', async () => {
    const seller = await signupSeller('hrt-seller-main');
    const first = await heldSale(seller, 1000, 45);
    const second = await heldSale(seller, 2500, 2);
    let after;
    const calls = await withStripe({ HELD_MAX_DAYS: '30' }, async () => {
      const looked = await plan(admin, seller.sellerId);
      expect(looked.response.status).toBe(200);
      // 99% of each order's price (#651): $9.90 and $24.75.
      expect(looked.body.heldReturn).toMatchObject({ sellerId: seller.sellerId, maxDays: 30, refundCount: 2, refundCents: 990 + 2475, orderTotalCents: 3500, notRefundableCount: 0 });
      const missing = await press(admin, { sellerId: seller.sellerId });
      expect(missing.response.status).toBe(400);
      const moved = await press(admin, { sellerId: seller.sellerId, expectedCount: 1, expectedRefundCents: 990 });
      expect(moved.response.status).toBe(409);
      expect(moved.body.error).toMatch(/changed since you looked/);
      expect(await heldState(first)).toBe('held'); // nothing went on a figure nobody confirmed
      after = await press(admin, { sellerId: seller.sellerId, expectedCount: 2, expectedRefundCents: 990 + 2475 });
    });
    expect(after.response.status, JSON.stringify(after.body)).toBe(200);
    expect(after.body).toMatchObject({ refunded: 2, refundedCents: 990 + 2475, failed: 0, heldReturn: { refundCount: 0, refundCents: 0 } });
    // Stripe was asked for two refunds of the buyers' payments and nothing else: no transfer exists, so nothing is reversed.
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts.filter((c) => c.url.endsWith('/refunds')).map((c) => c.body.get('amount')).sort()).toEqual(['2475', '990']);
    expect(posts.every((c) => c.url.endsWith('/refunds') && c.body.get('reverse_transfer') === null && /^pi_hrt_/.test(c.body.get('payment_intent')))).toBe(true);
    expect(await heldState(first)).toBe('voided');
    expect(await heldState(second)).toBe('voided');
    expect((await orderRow(first)).refunded_at).toBeTruthy();
    expect((await orderRow(second)).refunded_at).toBeTruthy();
    // Each buyer is told, with the reason; the admin log has one row for the press.
    const told = await env.DB.prepare("SELECT message FROM notifications WHERE instr(message, ?) > 0").bind(HELD_RETURN_BUYER_REASON).all();
    expect(told.results.filter((row) => /Thing n\d+/.test(row.message) && row.message.endsWith(HELD_RETURN_BUYER_REASON))).toHaveLength(2);
    expect(HELD_RETURN_BUYER_REASON).not.toMatch(/Stripe|\bitem\b/i);
    // The seller is told what happened and why, once per order, with their part of each sale ($9.80 and $24.50).
    const sellerBuilder = await env.DB.prepare('SELECT b.builder_id FROM sellers s JOIN builders b ON b.user_id = s.user_id WHERE s.seller_id = ?').bind(seller.sellerId).first();
    const sellerTold = (await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND instr(message, 'payouts were not set up in time') > 0 ORDER BY rowid").bind(sellerBuilder.builder_id).all()).results.map((row) => row.message);
    expect(sellerTold).toHaveLength(2);
    expect(sellerTold.some((m) => /^Your sale of "Thing n\d+" was refunded to the buyer because payouts were not set up in time, so \$9\.80 is no longer waiting for you\.$/.test(m))).toBe(true);
    expect(sellerTold.some((m) => m.includes('$24.50 is no longer waiting for you.'))).toBe(true);
    const log = await logRows(seller.sellerId);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ maxDays: 30, refunded: 2, refundedCents: 990 + 2475, failed: 0, remaining: 0 });
    // Pressed again: nothing is held, so nothing happens and nothing is asked of Stripe.
    const again = await withStripe({ HELD_MAX_DAYS: '30' }, async () => {
      const refused = await press(admin, { sellerId: seller.sellerId, expectedCount: 0, expectedRefundCents: 0 });
      expect(refused.response.status).toBe(409);
      expect(refused.body.error).toBe('Nothing is held for this seller.');
    });
    expect(again).toEqual([]);

    // From here nothing more is sold as held for this seller: not on sale yet, and a purchase is refused as before held sales existed.
    const { templateId, instanceId, tag } = await product(seller, 700);
    const rows = [{ seller_id: seller.sellerId, price_cents: 700, template_id: templateId }];
    expect([...(await notOnSaleTemplateIds(env.DB, rows, { HELD_SALES_ENABLED: 'true' }))]).toEqual([templateId]);
    const buyer = await signupBuilder('hrt-buyer-after');
    const refusedSale = await startPurchase(instanceId, buyer, tag);
    expect(refusedSale.res.response.status).toBe(403);
    expect(refusedSale.res.body.code).toBe('seller_not_ready');
    expect(refusedSale.metadata).toBeNull();
    // Payout set-up complete: an ordinary seller again.
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_hrt', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
    expect([...(await notOnSaleTemplateIds(env.DB, rows, { HELD_SALES_ENABLED: 'true' }))]).toEqual([]);
  });

  it('leaves alone a seller who has finished set-up, and an order already refunded in part', async () => {
    const seller = await signupSeller('hrt-seller-edge');
    const partly = await heldSale(seller, 1000, 45);
    const whole = await heldSale(seller, 600, 44);
    await env.DB.prepare('UPDATE purchases SET refunded_amount_cents = 300 WHERE purchase_id = ?').bind(partly).run();
    const calls = await withStripe({ HELD_MAX_DAYS: '30' }, async () => {
      const looked = await plan(admin, seller.sellerId);
      expect(looked.body.heldReturn).toMatchObject({ refundCount: 1, refundCents: 594, notRefundableCount: 1, notRefundableCents: 1000 });
      const done = await press(admin, { sellerId: seller.sellerId, expectedCount: 1, expectedRefundCents: 594 });
      expect(done.body).toMatchObject({ refunded: 1, refundedCents: 594, heldReturn: { refundCount: 0, notRefundableCount: 1 } });
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(await heldState(whole)).toBe('voided');
    expect(await heldState(partly)).toBe('held'); // still on the owner's list, to be looked at by hand
    // Set-up finished: what is held is being sent to them, so nothing is returned.
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_hrt2', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
    const finished = await withStripe({ HELD_MAX_DAYS: '30' }, async () => {
      const refused = await plan(admin, seller.sellerId);
      expect(refused.response.status).toBe(409);
      expect(refused.body.error).toBe('This seller has finished payout set-up, so what is held is being sent to them.');
    });
    expect(finished).toEqual([]);
  });

  it('a seller with money held who asks to delete their account is told what lifts the refusal, and deleting works once they have refunded', async () => {
    const seller = await signupSeller('hrt-seller-delete');
    const id = await heldSale(seller, 1000, 3);
    const remove = () => api('/auth/delete-account', seller.session({ method: 'POST', body: JSON.stringify({ password: 'a fine long password here' }) }));
    const refused = await remove();
    expect(refused.response.status).toBe(409);
    expect(refused.body.error).toBe('Cannot delete your account while the money from a real-money sale is still unpaid. Money from sales made before payouts were set up is being held: set up payouts in Payouts to receive it, or refund those orders from Orders, then try again.');
    expect(refused.body.error).not.toMatch(/Cash out|confirms delivery|Stripe/);
    // The seller refunds the order themselves (their own Refund in Orders): the buyer is repaid from the platform's charge, the share voided.
    const calls = await withStripe({}, async () => {
      expect((await api(`/purchases/${id}/refund`, seller.session({ method: 'POST' }))).response.status).toBe(200);
    });
    expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/refunds'))).toHaveLength(1);
    expect(await heldState(id)).toBe('voided');
    expect((await remove()).response.status).toBe(200);
  });

  it('says on the owner\'s list which sellers can be returned, and why not', async () => {
    const seller = await signupSeller('hrt-seller-list');
    await heldSale(seller, 1000, 45);
    const list = async (vars) => {
      Object.assign(env, vars);
      try { return (await api('/auth/admin-held-sales', admin.session())).body.heldSales.sellers.find((s) => s.sellerId === seller.sellerId); } finally { for (const key of Object.keys(vars)) delete env[key]; }
    };
    expect(await list({})).toMatchObject({ canReturn: false, returnStarted: false });
    expect(await list({ HELD_MAX_DAYS: '60' })).toMatchObject({ canReturn: false, returnStarted: false });
    expect(await list({ HELD_MAX_DAYS: '30' })).toMatchObject({ canReturn: true, returnStarted: false, pastLongestHold: true });
    await env.DB.prepare('INSERT INTO held_returned_sellers (seller_id) VALUES (?)').bind(seller.sellerId).run();
    expect(await list({})).toMatchObject({ canReturn: true, returnStarted: true });
  });
});
