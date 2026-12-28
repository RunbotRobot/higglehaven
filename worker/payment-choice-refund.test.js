// #5139 (part of #5126), slice 5: refunding a one-product card payment that was priced with the payment switch on. Its charge
// holds the card companies' charge on top of the price, so Stripe's proportional `reverse_transfer` would take too little back
// from the seller; it is refunded in two explicit steps, like a cart line. A payment made with the switch off is refunded exactly
// as before. Stripe is faked at the fetch boundary. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';

let seller;
let host;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const adminSession = (await signupAdmin('pcr-admin')).session;
  seller = await signupSeller('pcr-seller');
  host = await signupAdmin('pcr-host');
  landletId = 'pcr-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_pcr', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

// Stripe, faked: every call is kept; a PaymentIntent read answers with the destination charge's transfer (or none).
function mockStripe({ transferId = 'tr_dest_pcr', failReversal = false } = {}) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const method = init?.method || 'GET';
    calls.push({ path, method, body: new URLSearchParams(String(init?.body || '')), key: new Headers(init?.headers || {}).get('idempotency-key') });
    let body = { id: `obj_${calls.length}` };
    if (method === 'GET' && path.startsWith('payment_intents/')) body = { id: path.split('/')[1].split('?')[0], latest_charge: { id: 'ch_pcr', transfer: transferId } };
    if (method === 'POST' && path === 'payment_intents') body = { id: `pi_pcr_${crypto.randomUUID()}`, client_secret: 'cs_pcr' };
    if (failReversal && path.endsWith('/reversals')) return new Response(JSON.stringify({ error: { message: 'Insufficient funds in the connected account.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; } };
}

// A $10.00 product bought with a card and finalized, with the payment switch on or off at checkout.
async function boughtProduct(tag, switchOn) {
  const templateId = `pcr-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `pcr-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  const buyer = await signupBuilder(`pcr-buyer-${tag}`);
  const stripe = mockStripe();
  let started;
  let sent;
  try {
    if (switchOn) env.PAYMENT_CHOICE_ENABLED = 'true';
    started = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({}) }));
    expect(started.response.status, JSON.stringify(started.body)).toBe(200);
    sent = stripe.calls.find((c) => c.path === 'payment_intents' && c.method === 'POST').body;
  } finally { delete env.PAYMENT_CHOICE_ENABLED; stripe.restore(); }
  const metadata = Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
  const paymentIntentId = started.body.paymentIntentId;
  await finalizeSucceededPaymentIntent(env, { id: paymentIntentId, status: 'succeeded', amount: 1000, metadata });
  const purchase = await env.DB.prepare('SELECT * FROM purchases WHERE payment_intent_id = ?').bind(paymentIntentId).first();
  return { purchase, buyer, paymentIntentId };
}
const buyerNotices = async (purchase) => (await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%was refunded%'").bind(purchase.buyer_builder_id).all()).results.map((r) => r.message);

describe('refunding a one-product card payment made with the payment switch off (what is live)', () => {
  it('sends one refund with the proportional reversal, as it always did, and reads no payment first', async () => {
    const { purchase, paymentIntentId } = await boughtProduct('off', false);
    expect(purchase).toMatchObject({ total_cents: 1000, commission_cents: 20, card_charge_cents: 0 });
    const stripe = mockStripe();
    try {
      const done = await api(`/purchases/${purchase.purchase_id}/refund`, seller.session({ method: 'POST' }));
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(stripe.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST refunds']);
      const refund = stripe.calls[0].body;
      expect(refund.get('payment_intent')).toBe(paymentIntentId);
      expect(refund.get('amount')).toBe('990');
      expect(refund.get('reverse_transfer')).toBe('true');
      expect(refund.get('refund_application_fee')).toBe('true');
    } finally { stripe.restore(); }
    const notices = await buyerNotices(purchase);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('$9.90');
    expect(notices[0]).not.toContain('card companies');
  });
});

describe('refunding a one-product card payment made with the payment switch on (#5139)', () => {
  // $10.00 by card: the price the shares were taken on is $9.41, the commission 28, the card charge 59; the seller was sent $9.13.
  it('gives the buyer 99% of the price, takes the seller\'s whole part back from the transfer, and uses no proportional reversal', async () => {
    const { purchase, paymentIntentId } = await boughtProduct('on', true);
    expect(purchase).toMatchObject({ total_cents: 941, commission_cents: 28, card_charge_cents: 59, payment_method: 'card' });
    const stripe = mockStripe();
    try {
      const done = await api(`/purchases/${purchase.purchase_id}/refund`, seller.session({ method: 'POST' }));
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(stripe.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
        `GET payment_intents/${paymentIntentId}?expand%5B%5D=latest_charge`,
        'POST refunds',
        'POST transfers/tr_dest_pcr/reversals',
      ]);
      const refund = stripe.calls[1].body;
      expect(refund.get('payment_intent')).toBe(paymentIntentId);
      expect(refund.get('amount')).toBe(String(Math.round(941 * 0.99))); // 932: 99% of the price; the card charge is not in it
      expect(refund.get('reverse_transfer')).toBeNull();
      expect(refund.get('refund_application_fee')).toBeNull();
      const reversal = stripe.calls[2].body;
      expect(reversal.get('amount')).toBe('913'); // everything the transfer left the seller: the price less the commission
      expect(reversal.get('metadata[purchaseId]')).toBe(purchase.purchase_id);
      // The platform took 87 at the sale (28 + 59), paid Stripe its 59, pays the buyer 932 and gets 913 back: it is left
      // with the 1% of the price a refund keeps, and is not out by the card charge.
      expect(87 - 59 - 932 + 913).toBe(Math.round(941 * 0.01));
      expect(done.body.purchase.refundedAt).toBeTruthy();
      // #5905: the seller's own row carries what the refund was worked out from, so it can say what the seller keeps.
      expect(done.body.purchase).toMatchObject({ refundGrossCents: 941, refundPriceBackCents: 932 });
    } finally { stripe.restore(); }
    const notices = await buyerNotices(purchase);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('$9.32 is on its way back');
    expect(notices[0]).toContain('The card companies keep their charge on a refund, so $0.59 of what you paid does not come back.');
  });

  it('refunds nothing when the payment\'s transfer cannot be read, and stays refundable', async () => {
    const { purchase } = await boughtProduct('unread', true);
    const stripe = mockStripe({ transferId: null });
    try {
      const done = await api(`/purchases/${purchase.purchase_id}/refund`, seller.session({ method: 'POST' }));
      expect(done.response.status).toBe(503);
      expect(done.body.error).toContain('nothing was refunded');
      expect(stripe.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    } finally { stripe.restore(); }
    expect((await env.DB.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(purchase.purchase_id).first()).refunded_at).toBeNull();
    expect(await buyerNotices(purchase)).toHaveLength(0);
  });

  it('can be pressed again after the reversal failed, and the retry sends the same refund key', async () => {
    const { purchase } = await boughtProduct('retry', true);
    const failing = mockStripe({ failReversal: true });
    let firstKey;
    try {
      const failed = await api(`/purchases/${purchase.purchase_id}/refund`, seller.session({ method: 'POST' }));
      expect(failed.response.status).toBe(400);
      firstKey = failing.calls.find((c) => c.path === 'refunds').key;
      expect(firstKey).toBeTruthy();
    } finally { failing.restore(); }
    expect((await env.DB.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(purchase.purchase_id).first()).refunded_at).toBeNull();
    const stripe = mockStripe();
    try {
      const done = await api(`/purchases/${purchase.purchase_id}/refund`, seller.session({ method: 'POST' }));
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(stripe.calls.find((c) => c.path === 'refunds').key).toBe(firstKey); // Stripe hands back the refund it already made
      expect(stripe.calls.find((c) => c.path.endsWith('/reversals')).body.get('amount')).toBe('913');
    } finally { stripe.restore(); }
    expect(await buyerNotices(purchase)).toHaveLength(1);
  });
});
