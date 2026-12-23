// #5272: a refund of a held sale. The charge was the platform's own, so the buyer is refunded from it with no reverse_transfer; a share still held is voided so the late Transfer never goes, and one already sent is pulled back by a reversal. Own file (own D1).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { transferHeldShares } from './lib/held-sales-transfer.js';
import { finalizeRefundReversal } from './lib/purchase-lifecycle.js';

let seller;
let host;
let landletId;
let counter = 0;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const adminSession = (await signupAdmin('hsr-admin')).session;
  seller = await signupSeller('hsr-seller');
  host = await signupAdmin('hsr-host');
  landletId = 'hsr-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
});

// A held sale made the way a buyer makes one: start the payment (Stripe faked), then finalize it. Returns the order's id.
async function heldSale(priceCents) {
  counter += 1;
  const tag = `n${counter}`;
  const templateId = `hsr-template-${tag}`;
  expect((await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }))).response.status).toBe(201);
  const instanceId = `hsr-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  const buyer = await signupBuilder(`hsr-buyer-${tag}`);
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

async function withStripe(run) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const method = init?.method || 'GET';
    const body = new URLSearchParams(String(init?.body || ''));
    calls.push({ method, url, body });
    if (method === 'GET' && url.includes('/transfers?')) return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (method === 'POST' && url.endsWith('/transfers')) return new Response(JSON.stringify({ id: `tr_${body.get('transfer_group')}` }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { await run(); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
  return calls;
}
const heldRow = (id) => env.DB.prepare('SELECT state FROM held_seller_shares WHERE purchase_id = ?').bind(id).first();
const orderRow = (id) => env.DB.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(id).first();
const completeAccount = () => env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_hsr', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
const incompleteAccount = () => env.DB.prepare("UPDATE sellers SET stripe_account_id = NULL, stripe_onboarding_status = 'not_started' WHERE seller_id = ?").bind(seller.sellerId).run();

async function postDispute(id, type, created) {
  const rawBody = JSON.stringify({ id: `evt_${type}_${created}`, type, created, data: { object: { id: 'dp_x', payment_intent: (await orderRow(id)).payment_intent_id } } });
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
  return SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody });
}

describe('refunding a held sale (#5272)', () => {
  it('refunds the buyer from the platform charge and voids a share still held, so no Transfer ever goes', async () => {
    const id = await heldSale(1000);
    const calls = await withStripe(async () => { expect(await finalizeRefundReversal(env, await orderRow(id))).not.toBe(false); });
    const refund = calls.find((c) => c.url.endsWith('/refunds'));
    expect(refund.body.get('payment_intent')).toMatch(/^pi_hst_/);
    expect(refund.body.get('reverse_transfer')).toBeNull();
    expect(calls.some((c) => c.url.includes('/reversals'))).toBe(false);
    expect((await heldRow(id)).state).toBe('voided');
    await completeAccount();
    const after = await withStripe(async () => { await transferHeldShares(env, env.DB, seller.sellerId); });
    expect(after.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('pulls back a late Transfer already sent: the seller part, price less commission', async () => {
    const id = await heldSale(1000);
    await completeAccount();
    await withStripe(async () => { await transferHeldShares(env, env.DB, seller.sellerId); });
    expect((await heldRow(id)).state).toBe('transferred');
    const calls = await withStripe(async () => { await finalizeRefundReversal(env, await orderRow(id)); });
    const reversal = calls.find((c) => c.url.includes('/reversals'));
    expect(reversal.url).toContain(`transfers/tr_held-${id}/reversals`);
    expect(reversal.body.get('amount')).toBe('980');
    expect(calls.find((c) => c.url.endsWith('/refunds')).body.get('reverse_transfer')).toBeNull();
  });

  it('reverses a Transfer the sweep sent for a sale that was refunded between its read and its Transfer', async () => {
    const id = await heldSale(1000);
    await completeAccount();
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    globalThis.fetch = async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (!url.includes('stripe.com')) return originalFetch(input, init);
      const method = init?.method || 'GET';
      const body = new URLSearchParams(String(init?.body || ''));
      calls.push({ method, url, body });
      if (method === 'GET') return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/transfers')) {
        // the refund lands now: it voids the row and finds no Transfer yet
        await env.DB.prepare("UPDATE held_seller_shares SET state = 'voided' WHERE purchase_id = ?").bind(id).run();
        return new Response(JSON.stringify({ id: `tr_late_${id}` }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    };
    try { await transferHeldShares(env, env.DB, seller.sellerId); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
    const reversal = calls.find((c) => c.url.includes('/reversals'));
    expect(reversal.url).toContain(`transfers/tr_late_${id}/reversals`);
    expect(reversal.body.get('amount')).toBe('980');
  });

  it('holds a share again when a dispute that voided it is won, so the seller is paid', async () => {
    env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
    const id = await heldSale(1000);
    const post = (type, created) => postDispute(id, type, created);
    try {
      expect((await post('charge.dispute.funds_withdrawn', 1000)).status).toBe(200);
      await completeAccount();
      await withStripe(async () => { await transferHeldShares(env, env.DB, seller.sellerId); });
      expect((await heldRow(id)).state).toBe('voided');
      expect((await post('charge.dispute.funds_reinstated', 2000)).status).toBe(200);
      expect((await heldRow(id)).state).toBe('held');
      const calls = await withStripe(async () => { await transferHeldShares(env, env.DB, seller.sellerId); });
      expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/transfers'))).toHaveLength(1);
      expect((await heldRow(id)).state).toBe('transferred');
    } finally { env.STRIPE_WEBHOOK_SECRET = undefined; }
  });

  it('keeps a share voided when a dispute is won on an order a real refund had already reversed', async () => {
    env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
    const id = await heldSale(1000);
    try {
      await withStripe(async () => { await finalizeRefundReversal(env, await orderRow(id)); });
      expect((await heldRow(id)).state).toBe('voided');
      expect((await postDispute(id, 'charge.dispute.funds_withdrawn', 1000)).status).toBe(200);
      expect((await postDispute(id, 'charge.dispute.funds_reinstated', 2000)).status).toBe(200);
      expect((await heldRow(id)).state).toBe('voided');
      await completeAccount();
      const calls = await withStripe(async () => { await transferHeldShares(env, env.DB, seller.sellerId); });
      expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/transfers'))).toEqual([]);
    } finally { env.STRIPE_WEBHOOK_SECRET = undefined; }
  });
});
