// #5921 leaf 2: a card dispute takes the seller's share back at Stripe when it opens, and sends it back when it is won
// (worker/lib/dispute-recovery.js, migration 0319), behind DISPUTE_COST_TO_SELLER_ENABLED. With the switch off a card dispute
// is handled exactly as before. Stripe is faked at the fetch boundary, as in worker/bank-returns.test.js. Own file (own D1).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { splitFee, notifySellerOfDebt } from './lib/seller-debts.js';
import { sweepSellerDebts, collectSellerDebt, debtKey } from './lib/seller-debt-collector.js';
import {
  disputeCostToSellerEnabled, disputedFraction, standingChargeCents, recoverForDispute, putBackForDispute, sweepDisputePutBacks,
  putBackKey, putBackTryDue, PUT_BACK_FAST_TRIES,
} from './lib/dispute-recovery.js';

let seller;
let host;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
  const adminSession = (await signupAdmin('dpr-admin')).session;
  seller = await signupSeller('dpr-seller');
  host = await signupAdmin('dpr-host');
  landletId = 'dpr-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_dpr', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});
afterEach(() => { delete env.PAYMENT_CHOICE_ENABLED; delete env.DISPUTE_COST_TO_SELLER_ENABLED; });
afterAll(() => { env.STRIPE_WEBHOOK_SECRET = undefined; });

// Stripe, faked. One transfer and one application fee stand behind every payment (a destination charge). `behaviour.reversal`
// and `behaviour.transfer` say how a reversal and a new Transfer are answered: 'made' (the default), 'refuse' (Stripe says no)
// or 'down' (it cannot be reached).
function mockStripe(behaviour = {}) {
  const calls = [];
  const reversals = [];
  const transfers = [];
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const method = init?.method || 'GET';
    const body = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, method, body, key: new Headers(init?.headers || {}).get('idempotency-key') });
    if (method === 'GET' && path.startsWith('payment_intents/') && behaviour.intent === 'missing') return answer({ error: { message: 'No such payment_intent' } }, 404);
    if (method === 'GET' && path.startsWith('payment_intents/')) return answer({ id: path.split('/')[1].split('?')[0], latest_charge: { id: 'ch_dpr', transfer: 'tr_dpr', application_fee: 'fee_dpr' } });
    if (method === 'GET' && /^transfers\/[^/]+\/reversals/.test(path)) return answer({ data: reversals.filter((r) => r.transfer === path.split('/')[1]) });
    if (method === 'GET' && path.startsWith('transfers?')) {
      const group = new URLSearchParams(path.split('?')[1]).get('transfer_group');
      return answer({ data: transfers.filter((t) => t.transfer_group === group) });
    }
    if (method === 'GET' && path.startsWith('transfers/')) {
      const id = path.split('/')[1];
      if (behaviour.unknownTransfers?.includes(id)) return answer({ error: { message: `No such transfer: '${id}'` } }, 404);
      if (behaviour.transferRead === 'down') return answer({}, 500);
      return answer({ id, amount: behaviour.transferCents ?? 100000, amount_reversed: reversals.filter((r) => r.transfer === id).reduce((sum, r) => sum + r.amount, 0) });
    }
    if (method === 'POST' && /^transfers\/[^/]+\/reversals$/.test(path)) {
      if (behaviour.reversal === 'down') return answer({}, 500);
      if (behaviour.reversal === 'refuse') return answer({ error: { message: 'Insufficient funds in Stripe account.' } }, 400);
      const made = { id: `trr_${reversals.length + 1}`, transfer: path.split('/')[1], amount: Number(body.get('amount')), metadata: { purchaseId: body.get('metadata[purchaseId]'), disputeFor: body.get('metadata[disputeFor]'), debtFor: body.get('metadata[debtFor]'), debtEntry: body.get('metadata[debtEntry]') } };
      reversals.push(made);
      return answer(made);
    }
    if (method === 'POST' && path === 'transfers') {
      if (behaviour.transfer === 'down') return answer({}, 500);
      if (behaviour.transfer === 'refuse') return answer({ error: { message: 'You have insufficient available funds in your Stripe account.', code: 'balance_insufficient' } }, 400);
      const made = { id: `tr_back_${transfers.length + 1}`, amount: Number(body.get('amount')), destination: body.get('destination'), transfer_group: body.get('transfer_group') };
      transfers.push(made);
      return answer(made);
    }
    if (method === 'POST' && path === 'payment_intents') return answer({ id: `pi_dpr_${crypto.randomUUID().slice(0, 8)}`, client_secret: 'cs_dpr' });
    return answer({ id: `obj_${calls.length}` });
  };
  return {
    calls, reversals, transfers, behaviour,
    made: (pattern) => calls.filter((c) => c.method === 'POST' && pattern.test(c.path)),
    restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; },
  };
}
const metadataOf = (sent) => Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));

// A $10.00 avatar bought by card: the order exists, its seller was sent their share by the destination charge.
async function paidOrder(tag, stripe) {
  env.PAYMENT_CHOICE_ENABLED = 'true';
  const templateId = `dpr-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `dpr-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  const buyer = await signupBuilder(`dpr-buyer-${tag}`);
  const started = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod: 'card' }) }));
  expect(started.response.status, JSON.stringify(started.body)).toBe(200);
  const sent = stripe.calls.find((c) => c.path === 'payment_intents' && c.method === 'POST' && c.body.get('metadata[instanceId]') === instanceId).body;
  const paymentIntent = { id: started.body.paymentIntentId, status: 'succeeded', amount: Number(sent.get('amount')), metadata: metadataOf(sent) };
  await finalizeSucceededPaymentIntent(env, paymentIntent);
  const purchase = await env.DB.prepare('SELECT * FROM purchases WHERE payment_intent_id = ?').bind(paymentIntent.id).first();
  expect(purchase.payment_method).toBe('card');
  // What every test below reads: the price the shares were taken on, the commission, the seller's share, the whole charge.
  const share = purchase.total_cents - purchase.commission_cents;
  const charged = purchase.total_cents + (purchase.card_charge_cents || 0) + (purchase.tax_cents || 0);
  expect(charged).toBe(paymentIntent.amount);
  return { buyer, paymentIntent, purchase, share, charged };
}

let eventCount = 0;
const disputeIdOf = (paymentIntentId) => `dp_dpr_${paymentIntentId}`;
// The events Stripe sends for a card dispute: funds_withdrawn when it opens, funds_reinstated when it is won.
async function postDispute(type, paymentIntentId, amountCents, created = Math.floor(Date.now() / 1000) + eventCount, status = null) {
  eventCount += 1;
  const dispute = {
    id: disputeIdOf(paymentIntentId), object: 'dispute', payment_intent: paymentIntentId, charge: 'ch_dpr', amount: amountCents,
    status: status || (type === 'charge.dispute.funds_reinstated' ? 'won' : 'needs_response'), reason: 'fraudulent',
    balance_transactions: [{ amount: -amountCents, fee: 1500, type: 'adjustment' }], evidence_details: { due_by: created + 9 * 86400 },
  };
  const rawBody = JSON.stringify({ id: `evt_dpr_${eventCount}`, type, created, data: { object: dispute } });
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody,
  });
}
const opened = (paymentIntentId, amountCents, created) => postDispute('charge.dispute.funds_withdrawn', paymentIntentId, amountCents, created);
const won = (paymentIntentId, amountCents, created) => postDispute('charge.dispute.funds_reinstated', paymentIntentId, amountCents, created);
const lost = (paymentIntentId, amountCents, created) => postDispute('charge.dispute.closed', paymentIntentId, amountCents, created, 'lost');
// What the seller has been told about disputes, oldest first (#5921 leaf 4; a tap on one opens Orders).
const sellerNotices = async () => (await env.DB.prepare(`
  SELECT n.message FROM notifications n JOIN builders b ON b.builder_id = n.builder_id JOIN sellers s ON s.user_id = b.user_id
  WHERE s.seller_id = ? AND n.kind = 'orders' AND n.message LIKE '%dispute%' ORDER BY n.rowid
`).bind(seller.sellerId).all()).results.map((row) => row.message);
const dollarsOf = (cents) => `$${(cents / 100).toFixed(2)}`;
const recoveryRow = (purchaseId) => env.DB.prepare('SELECT * FROM dispute_recoveries WHERE purchase_id = ?').bind(purchaseId).first();
const purchaseRow = (purchaseId) => env.DB.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();

describe('the switch (#5921)', () => {
  it('is on only for the exact string "true"', () => {
    expect(disputeCostToSellerEnabled({ DISPUTE_COST_TO_SELLER_ENABLED: 'true' })).toBe(true);
    for (const value of [undefined, '', 'false', 'TRUE', '1', true]) expect(disputeCostToSellerEnabled({ DISPUTE_COST_TO_SELLER_ENABLED: value })).toBe(false);
    expect(disputeCostToSellerEnabled(undefined)).toBe(false);
  });

  it('off: a card dispute moves nothing at the seller and writes no record, when it opens and when it is won', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, purchase, charged } = await paidOrder('off', stripe);
      expect((await opened(paymentIntent.id, charged)).status).toBe(200);
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      expect((await won(paymentIntent.id, charged)).status).toBe(200);
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeNull();
      expect(stripe.made(/reversals$/)).toHaveLength(0);
      expect(stripe.made(/^application_fees\//)).toHaveLength(0);
      expect(stripe.made(/^transfers$/)).toHaveLength(0);
      expect(await recoveryRow(purchase.purchase_id)).toBeNull();
    } finally { stripe.restore(); }
  });
});

describe('a card dispute with the switch on (#5921)', () => {
  it('takes the seller\'s share back when it opens and sends exactly that back when it is won, once', async () => {
    const stripe = mockStripe();
    try {
      const { buyer, paymentIntent, purchase, share, charged } = await paidOrder('whole', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      const disputeId = disputeIdOf(paymentIntent.id);

      expect((await opened(paymentIntent.id, charged)).status).toBe(200);
      // At Stripe: the transfer is reversed for the price the shares were taken on and the commission handed back to the
      // seller, so the seller is out exactly their share. The card charge and any tax stay where they were.
      const reversal = stripe.made(/^transfers\/tr_dpr\/reversals$/);
      expect(reversal).toHaveLength(1);
      expect(reversal[0].body.get('amount')).toBe(String(purchase.total_cents));
      expect(reversal[0].body.get('metadata[disputeFor]')).toBe(`${disputeId}:${purchase.purchase_id}`);
      expect(reversal[0].key).toBe(`dispute-reversal:${disputeId}:${purchase.purchase_id}`);
      const feeBack = stripe.made(/^application_fees\/fee_dpr\/refunds$/);
      expect(feeBack).toHaveLength(1);
      expect(feeBack[0].body.get('amount')).toBe(String(purchase.commission_cents));
      expect(feeBack[0].key).toBe(`dispute-fee-back:${disputeId}:${purchase.purchase_id}`);
      expect(stripe.made(/^refunds$/)).toHaveLength(0); // the buyer's bank already took the money
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({
        dispute_id: disputeId, payment_intent_id: paymentIntent.id, seller_id: seller.sellerId,
        disputed_cents: charged, seller_share_cents: share, recovered_cents: share, recovery_state: 'recovered', put_back_state: null, put_back_cents: 0,
      });
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      // #5921 leaf 4: the seller is told what was really taken from their balance (not that it is "held back"), and that it returns on a win.
      const noticesBefore = (await sellerNotices()).length;
      const openedNotice = (await sellerNotices()).at(-1);
      expect(openedNotice.startsWith(`A dispute was opened over a sale of "Thing whole". ${dollarsOf(share)} was taken back from your balance while it is decided, and is sent back to you if it is decided in your favor. Evidence is due `)).toBe(true);
      expect(openedNotice.endsWith(' Open Orders to see it.')).toBe(true);
      expect(openedNotice).not.toContain('held back');

      // Won: Stripe has returned the money to the platform, and the seller is sent what was taken.
      expect((await won(paymentIntent.id, charged)).status).toBe(200);
      const back = stripe.made(/^transfers$/);
      expect(back).toHaveLength(1);
      expect(back[0].body.get('amount')).toBe(String(share));
      expect(back[0].body.get('destination')).toBe('acct_dpr');
      expect(back[0].body.get('transfer_group')).toBe(`dispute-won-${disputeId}-${purchase.purchase_id}`);
      expect(back[0].key).toBe(`dispute-put-back:${disputeId}:${purchase.purchase_id}`);
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ put_back_state: 'sent', put_back_cents: share, put_back_transfer_id: 'tr_back_1' });
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeNull();

      expect((await sellerNotices()).at(-1)).toBe(`A dispute over a sale of "Thing whole" was decided in your favor. ${dollarsOf(share)} was sent back to you, and the sale counts toward your earnings again.`);

      // A redelivery of either event moves nothing more, and tells nobody twice.
      expect((await won(paymentIntent.id, charged)).status).toBe(200);
      expect(stripe.made(/^transfers$/)).toHaveLength(1);
      expect((await sellerNotices()).length).toBe(noticesBefore + 1);
      expect(stripe.reversals).toHaveLength(1);

      // The seller's own data export says what the dispute did to their money (and a buyer's says nothing of it).
      const mine = (await api('/auth/export-data', seller.session())).body.commerce.disputeRecoveries;
      expect(mine.find((r) => r.productName === 'Thing whole')).toMatchObject({ disputedCents: charged, takenBackCents: share, takenBackState: 'recovered', sentBackCents: share, sentBackState: 'sent' });
      expect((await api('/auth/export-data', buyer.session())).body.commerce.disputeRecoveries).toEqual([]);
    } finally { stripe.restore(); }
  });

  it('marks nothing while Stripe cannot be reached at the opening, so the redelivered event does the whole thing, once', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, purchase, share, charged } = await paidOrder('down', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      stripe.behaviour.reversal = 'down';
      expect((await opened(paymentIntent.id, charged, 1_900_000_000)).status).toBeGreaterThanOrEqual(500);
      expect(await recoveryRow(purchase.purchase_id)).toBeNull();
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeNull();
      stripe.behaviour.reversal = 'made';
      expect((await opened(paymentIntent.id, charged, 1_900_000_000)).status).toBe(200);
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ recovered_cents: share, recovery_state: 'recovered' });
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      expect((await opened(paymentIntent.id, charged, 1_900_000_000)).status).toBe(200);
      expect(stripe.reversals).toHaveLength(1);
      expect((await env.DB.prepare('SELECT count(*) AS n FROM dispute_recoveries WHERE purchase_id = ?').bind(purchase.purchase_id).first()).n).toBe(1);
    } finally { stripe.restore(); }
  });

  it('records what Stripe refused to give back, still cancels the order, and sends nothing on a win because nothing was taken', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, purchase, share, charged } = await paidOrder('refused', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      stripe.behaviour.reversal = 'refuse';
      expect((await opened(paymentIntent.id, charged)).status).toBe(200);
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ seller_share_cents: share, recovered_cents: 0, recovery_state: 'not_recovered' });
      expect(stripe.made(/^application_fees\//)).toHaveLength(0);
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      expect((await won(paymentIntent.id, charged)).status).toBe(200);
      expect(stripe.made(/^transfers$/)).toHaveLength(0);
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ put_back_state: 'none', put_back_cents: 0 });
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeNull();
    } finally { stripe.restore(); }
  });

  it('records the dispute as not recovered when the payment cannot be found at Stripe', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, purchase, share, charged } = await paidOrder('gone', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      stripe.behaviour.intent = 'missing';
      expect((await opened(paymentIntent.id, charged)).status).toBe(200);
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ seller_share_cents: share, recovered_cents: 0, recovery_state: 'not_recovered' });
    } finally { stripe.restore(); }
  });

  it('takes back only the disputed part when the buyer\'s bank disputes part of the payment, and sends that part back on a win', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, purchase, share, charged } = await paidOrder('half', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      const half = Math.floor(charged / 2);
      expect((await opened(paymentIntent.id, half)).status).toBe(200);
      const fraction = half / charged;
      const halfShare = Math.round(share * fraction);
      const priceAsked = Math.round((purchase.total_cents * halfShare) / share);
      const feeBack = Math.round((purchase.commission_cents * priceAsked) / purchase.total_cents);
      expect(stripe.made(/^transfers\/tr_dpr\/reversals$/)[0].body.get('amount')).toBe(String(priceAsked));
      expect(stripe.made(/^application_fees\/fee_dpr\/refunds$/)[0].body.get('amount')).toBe(String(feeBack));
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ disputed_cents: Math.round(charged * fraction), seller_share_cents: halfShare, recovered_cents: priceAsked - feeBack, recovery_state: 'recovered' });
      expect((await won(paymentIntent.id, half)).status).toBe(200);
      expect(stripe.made(/^transfers$/)[0].body.get('amount')).toBe(String(priceAsked - feeBack));
    } finally { stripe.restore(); }
  });

  it('restores nothing while Stripe cannot be reached at the win, so the redelivered event sends the money and restores the order', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, purchase, share, charged } = await paidOrder('windown', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      expect((await opened(paymentIntent.id, charged, 1_900_001_000)).status).toBe(200);
      stripe.behaviour.transfer = 'down';
      expect((await won(paymentIntent.id, charged, 1_900_001_100)).status).toBeGreaterThanOrEqual(500);
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ put_back_state: null, put_back_attempts: 0 });
      stripe.behaviour.transfer = 'made';
      expect((await won(paymentIntent.id, charged, 1_900_001_100)).status).toBe(200);
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ put_back_state: 'sent', put_back_cents: share });
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeNull();
      expect(stripe.transfers).toHaveLength(1);
    } finally { stripe.restore(); }
  });

  it('the admin list shows what each dispute took from its seller, and what card disputes have cost the platform', async () => {
    const stripe = mockStripe();
    try {
      const read = async () => (await api('/auth/admin-purchase-disputes', host.session())).body;
      const before = (await read()).exposure;
      const taken = await paidOrder('listtaken', stripe);
      const refused = await paidOrder('listrefused', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      expect((await opened(taken.paymentIntent.id, taken.charged)).status).toBe(200);
      stripe.behaviour.reversal = 'refuse';
      expect((await opened(refused.paymentIntent.id, refused.charged)).status).toBe(200);
      const body = await read();
      const rowFor = (order) => body.disputes.find((d) => d.purchaseId === order.purchase.purchase_id);
      expect(rowFor(taken).recovery).toEqual({ state: 'recovered', sellerShareCents: taken.share, takenBackCents: taken.share, putBackState: null, putBackCents: 0 });
      expect(rowFor(refused).recovery).toEqual({ state: 'not_recovered', sellerShareCents: refused.share, takenBackCents: 0, putBackState: null, putBackCents: 0 });
      // The two openings carry the provider's fee ($15 in these events), which the platform carries until the seller is charged for a loss.
      // An open dispute's fee is in neither "won" nor "lost" yet; the share that could not be taken back is the exposure.
      const after = body.exposure;
      expect(after.recordedCount - before.recordedCount).toBe(2);
      expect(after.takenBackCents - before.takenBackCents).toBe(taken.share);
      expect(after.notTakenBackCents - before.notTakenBackCents).toBe(refused.share);
      expect(after.waitingPutBackCents - before.waitingPutBackCents).toBe(0);
      expect(after.exposureCents - before.exposureCents).toBe(refused.share);
      // A win with the platform's balance short: the seller is owed their money back, and that is exposure until it is sent.
      stripe.behaviour.reversal = 'made';
      stripe.behaviour.transfer = 'refuse';
      expect((await won(taken.paymentIntent.id, taken.charged)).status).toBe(200);
      const won1 = await read();
      expect(won1.disputes.find((d) => d.purchaseId === taken.purchase.purchase_id).recovery).toMatchObject({ putBackState: 'waiting' });
      expect(won1.exposure.waitingPutBackCents - before.waitingPutBackCents).toBe(taken.share);
      expect(won1.exposure.feesWonCents - before.feesWonCents).toBe(1500);
      stripe.behaviour.transfer = 'made';
      expect(await sweepDisputePutBacks(env)).toMatchObject({ sent: 1 });
      expect((await read()).exposure.waitingPutBackCents - before.waitingPutBackCents).toBe(0);
      // Second read of #5951: a dispute that is won has returned the whole amount to the platform, so a share its opening could not
      // take back is no loss any more and leaves the figure.
      expect((await won(refused.paymentIntent.id, refused.charged)).status).toBe(200);
      const wonRefused = await read();
      expect(wonRefused.exposure.notTakenBackCents - before.notTakenBackCents).toBe(0);
      expect(wonRefused.disputes.find((d) => d.purchaseId === refused.purchase.purchase_id).recovery).toMatchObject({ state: 'not_recovered', putBackState: 'none' });
    } finally { stripe.restore(); }
  });

  it('emails the operator once when a card dispute opens (#5921 leaf 6), with its own switch and the daily cap of the other operator emails', async () => {
    const stripe = mockStripe();
    const wrapped = globalThis.fetch;
    const emails = [];
    globalThis.fetch = async (input, init, ...rest) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.resend.com/emails') { emails.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); }
      return wrapped(input, init, ...rest);
    };
    env.RESEND_API_KEY = 'test-resend-api-key';
    try {
      const sent = emails.length;
      const order = await paidOrder('alerted', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      expect((await opened(order.paymentIntent.id, order.charged, 1_900_000_100)).status).toBe(200);
      const mine = emails.slice(sent).filter((mail) => /card dispute was opened/.test(mail.subject));
      expect(mine.length).toBeGreaterThan(0); // one per full-admin account
      expect(mine[0].subject).toBe('higglehaven: a card dispute was opened over Thing alerted');
      expect(mine[0].html).toContain(dollarsOf(order.charged));
      expect(mine[0].html).not.toContain('@'); // never an address of the buyer
      const perDispute = mine.length;
      // A redelivery of the same event, and the dispute's later events, send nothing more.
      expect((await opened(order.paymentIntent.id, order.charged, 1_900_000_100)).status).toBe(200);
      expect((await won(order.paymentIntent.id, order.charged)).status).toBe(200);
      expect(emails.slice(sent).filter((mail) => /card dispute was opened/.test(mail.subject))).toHaveLength(perDispute);
      // Switched off, a new dispute sends nothing.
      await env.DB.prepare("INSERT INTO operator_alert_switches (kind, enabled) VALUES ('dispute_opened', 0)").run();
      const quiet = await paidOrder('quiet', stripe);
      const before = emails.length;
      expect((await opened(quiet.paymentIntent.id, quiet.charged)).status).toBe(200);
      expect(emails.length).toBe(before);
      await env.DB.prepare("DELETE FROM operator_alert_switches WHERE kind = 'dispute_opened'").run();
    } finally {
      globalThis.fetch = wrapped;
      env.RESEND_API_KEY = undefined;
      stripe.restore();
    }
  });

  it('tells the seller a lost dispute stays taken, once; and says when the money could not be taken at the opening', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, purchase, share, charged } = await paidOrder('lostone', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      expect((await opened(paymentIntent.id, charged)).status).toBe(200);
      const before = (await sellerNotices()).length;
      expect((await lost(paymentIntent.id, charged)).status).toBe(200);
      expect((await lost(paymentIntent.id, charged)).status).toBe(200); // a redelivery
      const notices = await sellerNotices();
      // Two notices, each once: that the money taken stays taken, and (slice 3) that the card companies' fee is now theirs to cover.
      expect(notices).toHaveLength(before + 2);
      expect(notices.slice(before)).toContain(`A dispute over a sale of "Thing lostone" was decided against you, so the ${dollarsOf(share)} taken from your balance stays taken.`);
      expect(notices.slice(before).filter((m) => m.includes('is yours to cover'))).toHaveLength(1);
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      expect(stripe.made(/^transfers$/)).toHaveLength(0);

      // Stripe refused the reversal at the opening: the seller is told it could not be taken yet, and a loss says only that the fee is theirs to cover.
      const refused = await paidOrder('lostrefused', stripe);
      stripe.behaviour.reversal = 'refuse';
      expect((await opened(refused.paymentIntent.id, refused.charged)).status).toBe(200);
      const refusedNotice = (await sellerNotices()).at(-1);
      expect(refusedNotice.startsWith('A dispute was opened over a sale of "Thing lostrefused". We could not take its money back from your balance yet. Evidence is due ')).toBe(true);
      const afterOpen = (await sellerNotices()).length;
      expect((await lost(refused.paymentIntent.id, refused.charged)).status).toBe(200);
      // A loss says nothing about money taken (none was), only (slice 3) that the fee is now theirs to cover.
      const afterLost = await sellerNotices();
      expect(afterLost).toHaveLength(afterOpen + 1);
      expect(afterLost.at(-1)).toContain('is yours to cover');
    } finally { stripe.restore(); }
  });

  it('records the provider\'s fee as the seller\'s debt when a dispute closes lost, once, never for a win or with the switch off (#5921 leaf 3, record only)', async () => {
    const stripe = mockStripe();
    try {
      const read = async () => (await api('/auth/admin-purchase-disputes', host.session())).body;
      const debtsFor = (order) => env.DB.prepare('SELECT * FROM seller_debts WHERE purchase_id = ?').bind(order.purchase.purchase_id).all().then((r) => r.results);
      const before = (await read()).exposure;
      // Lost with the dispute cost on the seller: the $15 fee in the event's balance transaction becomes a debt of that seller.
      const lostOne = await paidOrder('debtlost', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      expect((await opened(lostOne.paymentIntent.id, lostOne.charged)).status).toBe(200);
      expect(await debtsFor(lostOne)).toEqual([]); // nothing is owed while it is open
      expect((await lost(lostOne.paymentIntent.id, lostOne.charged)).status).toBe(200);
      expect((await lost(lostOne.paymentIntent.id, lostOne.charged)).status).toBe(200); // a redelivery
      const debts = await debtsFor(lostOne);
      expect(debts).toHaveLength(1);
      expect(debts[0]).toMatchObject({ dispute_id: disputeIdOf(lostOne.paymentIntent.id), seller_id: seller.sellerId, fee_cents: 1500, collected_cents: 0, state: 'open' });
      // The admin list and its exposure say what is owed; the seller's own export carries it.
      const body = await read();
      expect(body.disputes.find((d) => d.purchaseId === lostOne.purchase.purchase_id).sellerDebt).toEqual({ feeCents: 1500, owedCents: 1500 });
      expect(body.exposure.owedBySellersCents - before.owedBySellersCents).toBe(1500);
      expect((await api('/auth/export-data', seller.session())).body.commerce.sellerDebts.find((d) => d.productName === 'Thing debtlost'))
        .toMatchObject({ feeCents: 1500, collectedCents: 0, state: 'open' });
      // Slice 3 (No silent loss): the seller is told, once even though the event was delivered twice.
      const told = (await sellerNotices()).filter((m) => m.includes('Thing debtlost') && m.includes('decided against you') && m.includes('is yours to cover'));
      expect(told).toEqual([`A dispute over a sale of "Thing debtlost" was decided against you. The card companies charged higglehaven $15.00 for it, and that is yours to cover. It will be taken from what you were sent for your earlier sales, up to that amount and no more. Open Orders to see it.`]);
      // Won: nothing is owed.
      const wonOne = await paidOrder('debtwon', stripe);
      expect((await opened(wonOne.paymentIntent.id, wonOne.charged)).status).toBe(200);
      expect((await won(wonOne.paymentIntent.id, wonOne.charged)).status).toBe(200);
      expect(await debtsFor(wonOne)).toEqual([]);
      // The switch was off when it opened (so there is no recovery row), or is off when it closes: no debt.
      const offOne = await paidOrder('debtoff', stripe);
      delete env.DISPUTE_COST_TO_SELLER_ENABLED;
      expect((await opened(offOne.paymentIntent.id, offOne.charged)).status).toBe(200); // switch off: no recovery row
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      expect((await lost(offOne.paymentIntent.id, offOne.charged)).status).toBe(200); // on at the close: still no debt, nothing was taken
      expect(await debtsFor(offOne)).toEqual([]);
      delete env.DISPUTE_COST_TO_SELLER_ENABLED;
      const lateOne = await paidOrder('debtlate', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      expect((await opened(lateOne.paymentIntent.id, lateOne.charged)).status).toBe(200);
      delete env.DISPUTE_COST_TO_SELLER_ENABLED;
      expect((await lost(lateOne.paymentIntent.id, lateOne.charged)).status).toBe(200);
      expect(await debtsFor(lateOne)).toEqual([]);
    } finally { stripe.restore(); }
  });

  it('collects a lost dispute\'s fee from the seller\'s own Transfers: at most the debt, newest first, a plan stored before it is made, and only with the switch on (#5921 leaf 3, slice 2)', async () => {
    const stripe = mockStripe();
    try {
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      // A seller sale with a Transfer behind it, and its dispute lost with the provider's $15.00 fee: one open debt.
      // The seller has another sale that stands, with a Transfer behind it: that is where the fee is taken from (the disputed order's own
      // Transfer was already taken back when the dispute opened, and the order is cancelled, so it is never used).
      const standing = await paidOrder('collectstanding', stripe);
      await env.DB.prepare("UPDATE purchases SET stripe_transfer_id = 'tr_collect_a' WHERE purchase_id = ?").bind(standing.purchase.purchase_id).run();
      const order = await paidOrder('collect', stripe);
      await env.DB.prepare("UPDATE purchases SET stripe_transfer_id = 'tr_collect_own' WHERE purchase_id = ?").bind(order.purchase.purchase_id).run();
      expect((await opened(order.paymentIntent.id, order.charged)).status).toBe(200);
      expect((await lost(order.paymentIntent.id, order.charged)).status).toBe(200);
      const debtRow = () => env.DB.prepare('SELECT * FROM seller_debts WHERE purchase_id = ?').bind(order.purchase.purchase_id).first();
      expect(await debtRow()).toMatchObject({ fee_cents: 1500, collected_cents: 0, state: 'open', attempts: 0 });
      const key = debtKey(await debtRow());
      const reversalsBefore = stripe.reversals.length;
      // This file's seller has other open debts from the tests above: each step collects THIS debt directly, and only the switch check goes through the cron.
      const collect = async () => collectSellerDebt(env, env.DB, await debtRow());

      // Switch off: nothing is collected, whatever debt there is.
      delete env.DISPUTE_COST_TO_SELLER_ENABLED;
      expect(await sweepSellerDebts(env)).toEqual({ open: 0, collected: 0 });
      expect(stripe.reversals.length).toBe(reversalsBefore);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';

      // A refusal by Stripe: nothing taken, the reason kept for the owner, the try counted.
      stripe.behaviour.reversal = 'refuse';
      await collect();
      expect(await debtRow()).toMatchObject({ collected_cents: 0, state: 'open', last_error: 'a reversal was refused' });
      stripe.behaviour.reversal = 'made';

      // The Transfer has only $6.00 left in it: that is taken, no more, and the rest stays owed.
      stripe.behaviour.transferCents = 600;
      await collect();
      expect(await debtRow()).toMatchObject({ collected_cents: 600, state: 'open' });
      expect((await sellerNotices()).at(-1)).toBe(`$6.00 of the $15.00 dispute fee for a sale of "Thing collect" was taken from what you were sent for earlier sales. $9.00 is still owed and will be taken from your next sales. Open Orders to see it.`);
      const taken = stripe.reversals.filter((r) => r.metadata.debtFor === key);
      expect(taken).toEqual([expect.objectContaining({ transfer: 'tr_collect_a', amount: 600, metadata: expect.objectContaining({ debtEntry: '1' }) })]);
      // Nothing left in any Transfer: nothing new is taken, the try is counted, and the debt waits.
      await collect();
      expect(await debtRow()).toMatchObject({ collected_cents: 600, state: 'open', last_error: 'no Transfer to take it from' });
      // The seller sells again (the Transfer has room): exactly the $9.00 left is taken, the debt closes, and a later run takes nothing.
      stripe.behaviour.transferCents = 100000;
      await collect();
      expect(await debtRow()).toMatchObject({ collected_cents: 1500, state: 'collected' });
      expect(stripe.reversals.filter((r) => r.metadata.debtFor === key).map((r) => r.amount)).toEqual([600, 900]);
      expect((await sellerNotices()).at(-1)).toBe(`$9.00 was taken from what you were sent for earlier sales, which pays the $15.00 dispute fee for a sale of "Thing collect" in full. Nothing more is owed. Open Orders to see it.`);
      await sweepSellerDebts(env); // the cron skips a debt that is collected
      expect(stripe.reversals.filter((r) => r.metadata.debtFor === key)).toHaveLength(2);
    } finally { stripe.restore(); }
  });

  it('skips a Transfer the provider does not know and takes the fee from the next one: one bad id on an old row never stops a collection', async () => {
    const stripe = mockStripe();
    try {
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      // Two of the seller's sales stand. The newer one carries a Transfer id the provider has never heard of; the older one has room.
      const known = await paidOrder('collectknown', stripe);
      await env.DB.prepare("UPDATE purchases SET stripe_transfer_id = 'tr_known', created_at = '2030-01-01T00:00:00.000Z' WHERE purchase_id = ?").bind(known.purchase.purchase_id).run();
      const gone = await paidOrder('collectgone', stripe);
      await env.DB.prepare("UPDATE purchases SET stripe_transfer_id = 'tr_gone', created_at = '2030-01-02T00:00:00.000Z' WHERE purchase_id = ?").bind(gone.purchase.purchase_id).run();
      const order = await paidOrder('collectpastgone', stripe);
      expect((await opened(order.paymentIntent.id, order.charged)).status).toBe(200);
      expect((await lost(order.paymentIntent.id, order.charged)).status).toBe(200);
      const debtRow = () => env.DB.prepare('SELECT * FROM seller_debts WHERE purchase_id = ?').bind(order.purchase.purchase_id).first();
      const key = debtKey(await debtRow());
      stripe.behaviour.unknownTransfers = ['tr_gone'];
      const outcome = await collectSellerDebt(env, env.DB, await debtRow());
      expect(outcome).toEqual({ collectedCents: 1500, state: 'collected' });
      expect(stripe.calls.some((c) => c.method === 'GET' && c.path === 'transfers/tr_gone')).toBe(true); // it was asked about, and passed over
      expect(stripe.reversals.filter((r) => r.metadata.debtFor === key)).toEqual([expect.objectContaining({ transfer: 'tr_known', amount: 1500 })]);
      expect(stripe.made(/^transfers\/tr_gone\/reversals$/)).toHaveLength(0);
      // Anything but "not found" still stops the try, so the cron asks again and never guesses.
      const later = await paidOrder('collectdown', stripe);
      expect((await opened(later.paymentIntent.id, later.charged)).status).toBe(200);
      expect((await lost(later.paymentIntent.id, later.charged)).status).toBe(200);
      const laterDebt = await env.DB.prepare('SELECT * FROM seller_debts WHERE purchase_id = ?').bind(later.purchase.purchase_id).first();
      stripe.behaviour.transferRead = 'down';
      await expect(collectSellerDebt(env, env.DB, laterDebt)).rejects.toThrow();
      expect(await env.DB.prepare('SELECT collected_cents, state FROM seller_debts WHERE purchase_id = ?').bind(later.purchase.purchase_id).first()).toEqual({ collected_cents: 0, state: 'open' });
    } finally { stripe.restore(); }
  });

  it('finds a reversal that landed before the record was written, and does not make it again (#5921 leaf 3, slice 2)', async () => {
    const stripe = mockStripe();
    try {
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      const order = await paidOrder('collectlanded', stripe);
      await env.DB.prepare("UPDATE purchases SET stripe_transfer_id = 'tr_landed' WHERE purchase_id = ?").bind(order.purchase.purchase_id).run();
      expect((await opened(order.paymentIntent.id, order.charged)).status).toBe(200);
      expect((await lost(order.paymentIntent.id, order.charged)).status).toBe(200);
      const debt = await env.DB.prepare('SELECT * FROM seller_debts WHERE purchase_id = ?').bind(order.purchase.purchase_id).first();
      // A try that stored its plan and made the reversal at Stripe, then stopped before it wrote what it took.
      await env.DB.prepare('UPDATE seller_debts SET fee_plan_json = ? WHERE dispute_id = ? AND seller_id = ?')
        .bind(JSON.stringify([{ id: 'tr_landed', amount: 1500, n: 1 }]), debt.dispute_id, debt.seller_id).run();
      stripe.reversals.push({ id: 'trr_before', transfer: 'tr_landed', amount: 1500, metadata: { debtFor: debtKey(debt), debtEntry: '1' } });
      const outcome = await collectSellerDebt(env, env.DB, await env.DB.prepare('SELECT * FROM seller_debts WHERE dispute_id = ? AND seller_id = ?').bind(debt.dispute_id, debt.seller_id).first());
      expect(outcome).toEqual({ collectedCents: 1500, state: 'collected' });
      expect(stripe.made(/^transfers\/tr_landed\/reversals$/)).toHaveLength(0); // found, not made again
    } finally { stripe.restore(); }
  });

  it('says the money will be sent back as soon as it can when Stripe refuses the Transfer on a win', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, share, charged } = await paidOrder('waits', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      expect((await opened(paymentIntent.id, charged)).status).toBe(200);
      stripe.behaviour.transfer = 'refuse';
      expect((await won(paymentIntent.id, charged)).status).toBe(200);
      expect((await sellerNotices()).at(-1)).toBe(`A dispute over a sale of "Thing waits" was decided in your favor. ${dollarsOf(share)} will be sent back to you as soon as it can be, and the sale counts toward your earnings again.`);
      // Leave nothing waiting for the cron test below (this file shares one database).
      stripe.behaviour.transfer = 'made';
      expect(await sweepDisputePutBacks(env)).toMatchObject({ sent: 1 });
    } finally { stripe.restore(); }
  });

  it('when Stripe refuses the Transfer on a win the order is restored, the money waits, and the cron sends it under the next key, once', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, purchase, share, charged } = await paidOrder('short', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      const disputeId = disputeIdOf(paymentIntent.id);
      expect((await opened(paymentIntent.id, charged)).status).toBe(200);
      stripe.behaviour.transfer = 'refuse';
      expect((await won(paymentIntent.id, charged)).status).toBe(200);
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeNull();
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ put_back_state: 'waiting', put_back_attempts: 1, put_back_cents: 0 });
      // The switch can be off by now: money taken is still owed.
      delete env.DISPUTE_COST_TO_SELLER_ENABLED;
      expect(await sweepDisputePutBacks(env)).toMatchObject({ sent: 0 }); // still refused; the count moves on
      expect((await recoveryRow(purchase.purchase_id)).put_back_attempts).toBe(2);
      stripe.behaviour.transfer = 'made';
      expect(await sweepDisputePutBacks(env)).toMatchObject({ sent: 1 });
      const sent = stripe.made(/^transfers$/);
      expect(sent.map((c) => c.key)).toEqual([
        `dispute-put-back:${disputeId}:${purchase.purchase_id}`,
        `dispute-put-back:${disputeId}:${purchase.purchase_id}:1`,
        `dispute-put-back:${disputeId}:${purchase.purchase_id}:2`,
      ]);
      expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ put_back_state: 'sent', put_back_cents: share });
      expect(stripe.transfers).toHaveLength(1);
      expect(await sweepDisputePutBacks(env)).toMatchObject({ waiting: 0, sent: 0 });
      expect(stripe.transfers).toHaveLength(1);
    } finally { stripe.restore(); }
  });

  it('finds a Transfer that was made before the record was written, and does not make it again', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, purchase, share, charged } = await paidOrder('landed', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      const disputeId = disputeIdOf(paymentIntent.id);
      expect((await opened(paymentIntent.id, charged)).status).toBe(200);
      stripe.transfers.push({ id: 'tr_earlier', amount: share, destination: 'acct_dpr', transfer_group: `dispute-won-${disputeId}-${purchase.purchase_id}` });
      const row = await putBackForDispute(env, await purchaseRow(purchase.purchase_id), disputeId);
      expect(row).toMatchObject({ put_back_state: 'sent', put_back_transfer_id: 'tr_earlier', put_back_cents: share });
      expect(stripe.made(/^transfers$/)).toHaveLength(0);
    } finally { stripe.restore(); }
  });

  it('does not send a stopped seller their money by a rule: it waits for a person', async () => {
    const stripe = mockStripe();
    try {
      const { paymentIntent, purchase, charged } = await paidOrder('stopped', stripe);
      env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
      expect((await opened(paymentIntent.id, charged)).status).toBe(200);
      const owner = await env.DB.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(seller.sellerId).first();
      await env.DB.prepare('INSERT INTO closed_sellers (seller_id, user_id) VALUES (?, ?)').bind(seller.sellerId, owner.user_id).run();
      try {
        expect((await won(paymentIntent.id, charged)).status).toBe(200);
        expect(stripe.made(/^transfers$/)).toHaveLength(0);
        expect(await recoveryRow(purchase.purchase_id)).toMatchObject({ put_back_state: 'waiting', put_back_attempts: 0 });
        expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeNull();
      } finally {
        await env.DB.prepare('DELETE FROM closed_sellers WHERE seller_id = ?').bind(seller.sellerId).run();
      }
      // Once the seller is no longer stopped, the cron sends it.
      expect(await sweepDisputePutBacks(env)).toMatchObject({ sent: 1 });
    } finally { stripe.restore(); }
  });

  it('leaves an order that was already refunded in full alone: the refund took the seller\'s share', async () => {
    const stripe = mockStripe();
    try {
      const { purchase } = await paidOrder('refunded', stripe);
      const row = await recoverForDispute(env, { ...purchase, refunded_at: new Date().toISOString(), refunded_amount_cents: purchase.total_cents }, { id: 'dp_dpr_refunded' });
      expect(row).toMatchObject({ disputed_cents: 0, seller_share_cents: 0, recovered_cents: 0, recovery_state: 'nothing_to_recover' });
      expect(stripe.made(/reversals$/)).toHaveLength(0);
    } finally { stripe.restore(); }
  });

  it('for a cart line, and a sale on a tab, reverses the seller\'s own Transfer by their share, with no fee to hand back', async () => {
    const stripe = mockStripe();
    try {
      const first = await paidOrder('cart1', stripe);
      const second = await paidOrder('cart2', stripe);
      const asLine = (purchase, lineNo) => ({ ...purchase, payment_intent_id: 'pi_dpr_cart', basket_order_id: 'bko_dpr', basket_line_no: lineNo, stripe_transfer_id: `tr_line_${lineNo}` });
      const lines = [asLine(first.purchase, 1), asLine(second.purchase, 2)];
      const dispute = { id: 'dp_dpr_cart', amount: first.charged + second.charged };
      expect(disputedFraction(dispute, lines)).toBe(1);
      const rowOne = await recoverForDispute(env, lines[0], dispute, 1);
      const rowTwo = await recoverForDispute(env, lines[1], dispute, 1);
      expect(stripe.made(/^transfers\/tr_line_1\/reversals$/)[0].body.get('amount')).toBe(String(first.share));
      expect(stripe.made(/^transfers\/tr_line_2\/reversals$/)[0].body.get('amount')).toBe(String(second.share));
      expect(stripe.made(/^application_fees\//)).toHaveLength(0);
      expect(rowOne).toMatchObject({ recovered_cents: first.share, recovery_state: 'recovered', disputed_cents: first.charged });
      expect(rowTwo).toMatchObject({ recovered_cents: second.share, recovery_state: 'recovered' });
      // A line whose seller was never sent anything has nothing to take back.
      const third = await paidOrder('cart3', stripe);
      const unpaid = await recoverForDispute(env, { ...asLine(third.purchase, 3), stripe_transfer_id: null }, dispute, 1);
      expect(unpaid).toMatchObject({ seller_share_cents: 0, recovered_cents: 0, recovery_state: 'nothing_to_recover' });
    } finally { stripe.restore(); }
  });

  it('for a sale held before payouts, reverses the late Transfer if it was made and finds nothing at the seller if it was not', async () => {
    const stripe = mockStripe();
    try {
      const paid = await paidOrder('heldpaid', stripe);
      await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents, state, transfer_id) VALUES (?, ?, ?, 'transferred', 'tr_late')")
        .bind(paid.purchase.purchase_id, seller.sellerId, paid.share).run();
      const row = await recoverForDispute(env, { ...paid.purchase, stripe_transfer_id: 'tr_late' }, { id: 'dp_dpr_heldpaid' }, 1);
      expect(stripe.made(/^transfers\/tr_late\/reversals$/)[0].body.get('amount')).toBe(String(paid.share));
      expect(stripe.made(/^application_fees\//)).toHaveLength(0); // the charge was the platform's own
      expect(row).toMatchObject({ recovered_cents: paid.share, recovery_state: 'recovered' });

      const waiting = await paidOrder('heldwaiting', stripe);
      await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents, state) VALUES (?, ?, ?, 'held')")
        .bind(waiting.purchase.purchase_id, seller.sellerId, waiting.share).run();
      const none = await recoverForDispute(env, waiting.purchase, { id: 'dp_dpr_heldwaiting' }, 1);
      expect(none).toMatchObject({ seller_share_cents: 0, recovered_cents: 0, recovery_state: 'nothing_to_recover' });
      expect(stripe.reversals).toHaveLength(1);
    } finally { stripe.restore(); }
  });
});

describe('the figures behind it (#5921)', () => {
  const order = (over = {}) => ({ total_cents: 1000, card_charge_cents: 60, tax_cents: 40, refunded_amount_cents: 0, refunded_at: null, pre_dispute_refunded_amount_cents: null, ...over });

  it('reads what a charge still held for an order, before this dispute, in the charge\'s own terms', () => {
    expect(standingChargeCents(order())).toBe(1100);
    expect(standingChargeCents(order({ refunded_amount_cents: 500 }))).toBe(550); // half the price refunded: half the charge stands
    // Already marked by this dispute (the withdrawal sets the order refunded in full and keeps what stood before): read as before.
    expect(standingChargeCents(order({ refunded_at: 'x', refunded_amount_cents: 1000, pre_dispute_refunded_amount_cents: 0 }))).toBe(1100);
    expect(standingChargeCents(order({ refunded_at: 'x', refunded_amount_cents: 1000, pre_dispute_refunded_amount_cents: 500 }))).toBe(550);
    // Refunded in full by a real refund: nothing stands.
    expect(standingChargeCents(order({ refunded_at: 'x', refunded_amount_cents: 1000 }))).toBe(0);
  });

  it('works out the disputed part over every order on the payment, the same on a redelivery', () => {
    const lines = [order(), order({ total_cents: 3000, card_charge_cents: 0, tax_cents: 0 })]; // 1100 + 3000
    expect(disputedFraction({ amount: 4100 }, lines)).toBe(1);
    expect(disputedFraction({ amount: 2050 }, lines)).toBe(0.5);
    expect(disputedFraction({ amount: 9999 }, lines)).toBe(1); // never more than the whole
    const marked = [{ ...lines[0], refunded_at: 'x', refunded_amount_cents: 1000, pre_dispute_refunded_amount_cents: 0 }, lines[1]];
    expect(disputedFraction({ amount: 2050 }, marked)).toBe(0.5);
    // No usable amount on the event: the whole.
    expect(disputedFraction({}, lines)).toBe(1);
    expect(disputedFraction({ amount: 100 }, [])).toBe(1);
  });

  it('uses a new key for a put-back only after a refusal, and tries a much-refused one once an hour', () => {
    expect(putBackKey({ dispute_id: 'dp_1', purchase_id: 'p_1', put_back_attempts: 0 })).toBe('dispute-put-back:dp_1:p_1');
    expect(putBackKey({ dispute_id: 'dp_1', purchase_id: 'p_1', put_back_attempts: 3 })).toBe('dispute-put-back:dp_1:p_1:3');
    expect(putBackTryDue(PUT_BACK_FAST_TRIES - 1, Date.UTC(2027, 0, 1, 10, 30))).toBe(true);
    expect(putBackTryDue(PUT_BACK_FAST_TRIES, Date.UTC(2027, 0, 1, 10, 30))).toBe(false);
    expect(putBackTryDue(PUT_BACK_FAST_TRIES, Date.UTC(2027, 0, 1, 10, 5))).toBe(true);
  });
});

describe('splitting a lost dispute\'s fee among sellers (#5921 leaf 3)', () => {
  it('gives one seller the whole fee, and several sellers their share to the cent, the remainder to the largest', () => {
    expect(splitFee(1500, [{ sellerId: 'a', shareCents: 1940 }])).toEqual([{ sellerId: 'a', feeCents: 1500 }]);
    const parts = splitFee(1500, [{ sellerId: 'a', shareCents: 1000 }, { sellerId: 'b', shareCents: 2000 }, { sellerId: 'c', shareCents: 3000 }]);
    expect(parts).toEqual([{ sellerId: 'a', feeCents: 250 }, { sellerId: 'b', feeCents: 500 }, { sellerId: 'c', feeCents: 750 }]);
    const odd = splitFee(1000, [{ sellerId: 'a', shareCents: 1 }, { sellerId: 'b', shareCents: 1 }, { sellerId: 'c', shareCents: 1 }]);
    expect(odd.reduce((sum, p) => sum + p.feeCents, 0)).toBe(1000);
    expect(odd.map((p) => p.feeCents)).toEqual([334, 333, 333]);
  });
  it('charges nobody when there is no fee or nobody has anything at stake', () => {
    expect(splitFee(0, [{ sellerId: 'a', shareCents: 100 }])).toEqual([]);
    expect(splitFee(1500, [])).toEqual([]);
    expect(splitFee(1500, [{ sellerId: 'a', shareCents: 0 }])).toEqual([]);
    expect(splitFee(1500, [{ sellerId: 'a', shareCents: 0 }, { sellerId: 'b', shareCents: 500 }])).toEqual([{ sellerId: 'b', feeCents: 1500 }]);
  });
});

describe('the seller notice of a debt is best effort (#5921, from the second read of #5973)', () => {
  it('never throws when the order cannot be read, so the debt and the collector write that called it stand', async () => {
    const broken = { prepare: () => { throw new Error('database unavailable'); } };
    await expect(notifySellerOfDebt(broken, { purchase_id: 'p_x', seller_id: 's_x' }, () => 'text')).resolves.toBeUndefined();
    await expect(notifySellerOfDebt(env.DB, { purchase_id: 'no-such-order', seller_id: 's_x' }, () => 'text')).resolves.toBeUndefined();
  });
});
