// #5272 leaf 3: the late Transfer. A sale held for a seller without payouts is paid to them, one Transfer per sale from the platform's
// balance, when their payout account is complete; the order is read first (a refunded sale is voided, a part-refunded one pays its share of what
// stands), nothing is paid twice, and a failure for one sale does not stop the others. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { transferHeldShares, sweepHeldShares, releaseHeldSharesNowComplete, heldTransferTryDue, HELD_TRANSFER_FAST_TRIES } from './lib/held-sales-transfer.js';
import { unpaidSellerPurchases } from './lib/seller-payouts-tax.js';

let seller;
let host;
let landletId;
let counter = 0;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const adminSession = (await signupAdmin('hst-admin')).session;
  seller = await signupSeller('hst-seller');
  host = await signupAdmin('hst-host');
  landletId = 'hst-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
});

// A held sale made the way a buyer makes one: start the payment (Stripe faked), then finalize it. Returns the order's id.
async function heldSale(priceCents) {
  counter += 1;
  const tag = `n${counter}`;
  const templateId = `hst-template-${tag}`;
  expect((await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }))).response.status).toBe(201);
  const instanceId = `hst-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  const buyer = await signupBuilder(`hst-buyer-${tag}`);
  await incompleteAccount(); // a sale is held only while the seller's payout account is not complete
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.HELD_SALES_ENABLED = 'true';
  let sent = null;
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('stripe.com')) {
      if (url.endsWith('/payment_intents')) sent = new URLSearchParams(String(init?.body || ''));
      return new Response(JSON.stringify({ id: `pi_hst_${tag}`, client_secret: `cs_${tag}` }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  };
  try {
    const started = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({}) }));
    expect(started.response.status, JSON.stringify(started.body)).toBe(200);
  } finally {
    globalThis.fetch = originalFetch;
    env.STRIPE_SECRET_KEY = undefined;
    delete env.HELD_SALES_ENABLED;
  }
  const metadata = Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
  const finalized = await finalizeSucceededPaymentIntent(env, { id: `pi_hst_${tag}`, status: 'succeeded', amount: priceCents, metadata });
  return (await finalized.json()).purchase.purchaseId;
}

// Stripe faked for the Transfer calls: `existing` is what a lookup by transfer group finds (nothing by default), `failFor` makes a Transfer
// for that purchase fail. Returns what was asked.
async function withStripe(run, { existing = null, failFor = null } = {}) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const method = init?.method || 'GET';
    if (method === 'GET' && url.includes('/transfers?')) {
      calls.push({ method, url });
      return new Response(JSON.stringify({ data: existing ? [existing] : [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (method === 'POST' && url.endsWith('/transfers')) {
      const body = new URLSearchParams(String(init?.body || ''));
      const key = new Headers(init?.headers).get('Idempotency-Key');
      calls.push({ method, body, key });
      if (failFor && body.get('metadata[purchaseId]') === failFor) return new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ id: `tr_${body.get('transfer_group')}` }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
    env.STRIPE_SECRET_KEY = undefined;
  }
  return calls;
}

const heldRow = (purchaseId) => env.DB.prepare('SELECT state, transfer_id, amount_cents FROM held_seller_shares WHERE purchase_id = ?').bind(purchaseId).first();
const completeAccount = () => env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_hst', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
const incompleteAccount = () => env.DB.prepare("UPDATE sellers SET stripe_account_id = NULL, stripe_onboarding_status = 'not_started' WHERE seller_id = ?").bind(seller.sellerId).run();

describe('paying a held sale when payouts are complete (#5272)', () => {
  it('pays nothing while the seller is not complete, then one Transfer per held sale from the platform balance, once', async () => {
    const first = await heldSale(1000);
    const second = await heldSale(2000);
    await incompleteAccount();
    const before = await withStripe(async () => { await transferHeldShares(env, env.DB, seller.sellerId); });
    expect(before).toEqual([]);
    expect((await heldRow(first)).state).toBe('held');

    await completeAccount();
    const calls = await withStripe(async () => {
      const done = await transferHeldShares(env, env.DB, seller.sellerId);
      expect(done).toMatchObject({ transferred: 2, voided: 0, error: null });
    });
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(2);
    const byPurchase = Object.fromEntries(posts.map((c) => [c.body.get('metadata[purchaseId]'), c]));
    // Each Transfer is the seller's share (price less the 2% commission) to their account, with a key and group of its own sale,
    // and carries no source_transaction (it is paid from the available balance).
    expect(byPurchase[first].body.get('amount')).toBe('980');
    expect(byPurchase[second].body.get('amount')).toBe('1960');
    expect(byPurchase[first].body.get('destination')).toBe('acct_hst');
    expect(byPurchase[first].body.get('transfer_group')).toBe(`held-${first}`);
    expect(byPurchase[first].body.get('source_transaction')).toBeNull();
    expect(byPurchase[first].key).toBe(`held-transfer:${first}`);
    expect(await heldRow(first)).toMatchObject({ state: 'transferred', transfer_id: `tr_held-${first}` });
    const order = await env.DB.prepare('SELECT stripe_transfer_id FROM purchases WHERE purchase_id = ?').bind(first).first();
    expect(order.stripe_transfer_id).toBe(`tr_held-${first}`);

    // A second run finds nothing held.
    const again = await withStripe(async (c) => { const done = await transferHeldShares(env, env.DB, seller.sellerId); expect(done.transferred).toBe(0); expect(c).toEqual([]); });
    expect(again).toEqual([]);
  });

  it('voids a sale that was refunded while held and pays a part-refunded one its share of what stands', async () => {
    const refunded = await heldSale(1000);
    const part = await heldSale(1000);
    await incompleteAccount();
    await env.DB.prepare("UPDATE purchases SET refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), refunded_amount_cents = total_cents WHERE purchase_id = ?").bind(refunded).run();
    await env.DB.prepare('UPDATE purchases SET refunded_amount_cents = 500 WHERE purchase_id = ?').bind(part).run(); // half refunded
    await completeAccount();
    const calls = await withStripe(async () => {
      const done = await transferHeldShares(env, env.DB, seller.sellerId);
      expect(done).toMatchObject({ transferred: 1, voided: 1 });
    });
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0].body.get('metadata[purchaseId]')).toBe(part);
    expect(posts[0].body.get('amount')).toBe('490'); // half of the $9.80 share
    expect((await heldRow(refunded)).state).toBe('voided');
  });

  it('reuses a Transfer already made for the sale instead of paying twice (Stripe forgets a key after a day)', async () => {
    const id = await heldSale(1000);
    await completeAccount();
    const calls = await withStripe(async () => { await transferHeldShares(env, env.DB, seller.sellerId); }, { existing: { id: 'tr_made_earlier' } });
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
    expect(await heldRow(id)).toMatchObject({ state: 'transferred', transfer_id: 'tr_made_earlier' });
  });

  it('keeps going when one sale fails, reports the error, and tries the failed one again on the next run', async () => {
    const bad = await heldSale(1000);
    const good = await heldSale(1000);
    await completeAccount();
    await withStripe(async () => {
      const done = await transferHeldShares(env, env.DB, seller.sellerId);
      expect(done.transferred).toBe(1);
      expect(done.error).toBeTruthy();
    }, { failFor: bad });
    expect((await heldRow(bad)).state).toBe('held');
    expect((await heldRow(good)).state).toBe('transferred');
    await withStripe(async () => { expect((await transferHeldShares(env, env.DB, seller.sellerId)).transferred).toBe(1); });
    expect((await heldRow(bad)).state).toBe('transferred');
  });

  it('does not pay a seller who has been closed or suspended, and the cron and the status hook do the same work', async () => {
    const id = await heldSale(1000);
    await completeAccount();
    await env.DB.prepare('INSERT INTO closed_sellers (seller_id, user_id) VALUES (?, (SELECT user_id FROM sellers WHERE seller_id = ?))').bind(seller.sellerId, seller.sellerId).run();
    const closedCalls = await withStripe(async () => { await transferHeldShares(env, env.DB, seller.sellerId); });
    expect(closedCalls).toEqual([]);
    expect((await heldRow(id)).state).toBe('held');
    await env.DB.prepare('DELETE FROM closed_sellers WHERE seller_id = ?').bind(seller.sellerId).run();

    // The status hook pays when the status has just become complete, and ignores any other status.
    const owners = [{ table: 'sellers', row: { seller_id: seller.sellerId } }];
    await withStripe(async () => { await releaseHeldSharesNowComplete(env, env.DB, owners, 'action_needed'); });
    expect((await heldRow(id)).state).toBe('held');
    await withStripe(async () => { await releaseHeldSharesNowComplete(env, env.DB, owners, 'complete'); });
    expect((await heldRow(id)).state).toBe('transferred');

    const next = await heldSale(1000);
    await completeAccount();
    await withStripe(async () => { expect((await sweepHeldShares(env)).transferred).toBe(1); });
    expect((await heldRow(next)).state).toBe('transferred');
  });

  it('keeps a held sale out of what the seller can pay out until its Transfer is made', async () => {
    const id = await heldSale(1000);
    await incompleteAccount();
    expect((await unpaidSellerPurchases(env.DB, seller.sellerId)).map((p) => p.purchase_id)).not.toContain(id);
    await completeAccount();
    await withStripe(async () => { await transferHeldShares(env, env.DB, seller.sellerId); });
    expect((await unpaidSellerPurchases(env.DB, seller.sellerId)).map((p) => p.purchase_id)).toContain(id);
  });

  it('tells the seller once what a run paid, and the payouts summary shows what is waiting', async () => {
    const id = await heldSale(2500);
    await incompleteAccount();
    const waiting = await api('/sellers/me/payouts', seller.session());
    expect(waiting.response.status).toBe(200);
    expect(waiting.body.heldWaiting.count).toBeGreaterThanOrEqual(1);
    expect(waiting.body.heldWaiting.cents).toBeGreaterThanOrEqual(2450);
    await completeAccount();
    await withStripe(async () => { await transferHeldShares(env, env.DB, seller.sellerId); });
    expect((await heldRow(id)).state).toBe('transferred');
    const owner = await env.DB.prepare('SELECT builder_id FROM builders WHERE user_id = (SELECT user_id FROM sellers WHERE seller_id = ?)').bind(seller.sellerId).first();
    const notice = await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE 'Your payouts are set up, so %' ORDER BY rowid DESC LIMIT 1").bind(owner.builder_id).first();
    expect(notice?.message).toMatch(/is on its way to you\.$/);
    const after = await api('/sellers/me/payouts', seller.session());
    expect(after.body.heldWaiting).toEqual({ count: 0, cents: 0, stopped: false });
  });

  // Stripe saves the first answer under an idempotency key, a refusal included. This fake does the same, so the test fails if a refused
  // Transfer is asked for again under the key that already holds the refusal.
  it('tries a refused Transfer again under a new key, keeps the key when Stripe gave no answer, and pays once', async () => {
    const id = await heldSale(3000);
    await completeAccount();
    const saved = new Map(); // key -> { status, body }
    const posts = [];
    let mode = 'short'; // 'short': the balance does not cover it; 'down': Stripe answers 500 and saves nothing; 'ok'
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    globalThis.fetch = async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (!url.includes('stripe.com')) return originalFetch(input, init);
      const method = init?.method || 'GET';
      if (method === 'GET' && url.includes('/transfers?')) return json({ data: [] });
      if (method === 'POST' && url.endsWith('/transfers')) {
        const key = new Headers(init?.headers).get('Idempotency-Key');
        posts.push(key);
        if (saved.has(key)) return json(saved.get(key).body, saved.get(key).status);
        if (mode === 'down') return json({ error: { message: 'try later' } }, 500);
        const answer = mode === 'short'
          ? { status: 400, body: { error: { type: 'invalid_request_error', code: 'balance_insufficient', message: 'Insufficient funds' } } }
          : { status: 200, body: { id: `tr_retry_${saved.size}` } };
        saved.set(key, answer);
        return json(answer.body, answer.status);
      }
      return json({});
    };
    const attempts = async () => (await env.DB.prepare('SELECT transfer_attempts FROM held_seller_shares WHERE purchase_id = ?').bind(id).first()).transfer_attempts;
    try {
      // Refused: the row stays held, and the count moves so the next try has a key of its own. Two runs at once move it one step.
      const [a, b] = await Promise.all([transferHeldShares(env, env.DB, seller.sellerId), transferHeldShares(env, env.DB, seller.sellerId)]);
      expect(a.error).toBeTruthy();
      expect(b.error).toBeTruthy();
      expect((await heldRow(id)).state).toBe('held');
      expect(await attempts()).toBe(1);
      expect(posts).toEqual([`held-transfer:${id}`, `held-transfer:${id}`]);

      // No answer from Stripe (a 5xx): the request may yet have gone through, so the key is kept.
      mode = 'down';
      expect((await transferHeldShares(env, env.DB, seller.sellerId)).error).toBeTruthy();
      expect(await attempts()).toBe(1);
      expect(posts.at(-1)).toBe(`held-transfer:${id}:1`);

      // The balance covers it now: the same key as the try that got no answer, and the money goes once.
      mode = 'ok';
      const done = await transferHeldShares(env, env.DB, seller.sellerId);
      expect(done).toMatchObject({ transferred: 1, error: null });
      expect(posts.at(-1)).toBe(`held-transfer:${id}:1`);
      expect((await heldRow(id)).state).toBe('transferred');
      expect([...saved.values()].filter((answer) => answer.status === 200)).toHaveLength(1);
      const before = posts.length;
      await transferHeldShares(env, env.DB, seller.sellerId);
      expect(posts).toHaveLength(before);
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
  });

  // #5668: a refusal that does not clear is not asked for every ten minutes for ever.
  it('tries a sale refused six times once an hour, and still voids it at any time if it is refunded', async () => {
    expect(heldTransferTryDue(HELD_TRANSFER_FAST_TRIES - 1, Date.parse('2026-12-24T10:30:00Z'))).toBe(true);
    expect(heldTransferTryDue(HELD_TRANSFER_FAST_TRIES, Date.parse('2026-12-24T10:30:00Z'))).toBe(false);
    expect(heldTransferTryDue(HELD_TRANSFER_FAST_TRIES, Date.parse('2026-12-24T11:09:59Z'))).toBe(true);

    const id = await heldSale(1500);
    await completeAccount();
    await env.DB.prepare('UPDATE held_seller_shares SET transfer_attempts = ? WHERE purchase_id = ?').bind(HELD_TRANSFER_FAST_TRIES, id).run();
    // Half past the hour: Stripe is not asked at all, and the sale stays held.
    const quiet = await withStripe(async () => {
      expect(await transferHeldShares(env, env.DB, seller.sellerId, Date.parse('2026-12-24T10:30:00Z'))).toMatchObject({ transferred: 0, error: null });
    });
    expect(quiet).toEqual([]);
    expect((await heldRow(id)).state).toBe('held');
    // The first minutes of the hour: tried, under the key its count gives, and paid.
    const tried = await withStripe(async () => {
      expect(await transferHeldShares(env, env.DB, seller.sellerId, Date.parse('2026-12-24T11:05:00Z'))).toMatchObject({ transferred: 1, error: null });
    });
    expect(tried.filter((c) => c.method === 'POST').map((c) => c.key)).toEqual([`held-transfer:${id}:${HELD_TRANSFER_FAST_TRIES}`]);
    expect((await heldRow(id)).state).toBe('transferred');

    // A refunded sale is voided whatever the hour: the wait is only for asking Stripe.
    const refunded = await heldSale(1500);
    await completeAccount();
    await env.DB.prepare('UPDATE held_seller_shares SET transfer_attempts = ? WHERE purchase_id = ?').bind(HELD_TRANSFER_FAST_TRIES + 3, refunded).run();
    await env.DB.prepare("UPDATE purchases SET refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE purchase_id = ?").bind(refunded).run();
    await withStripe(async () => {
      expect(await transferHeldShares(env, env.DB, seller.sellerId, Date.parse('2026-12-24T10:30:00Z'))).toMatchObject({ voided: 1 });
    });
    expect((await heldRow(refunded)).state).toBe('voided');
  });
});
