// #5141 (part of #5126): a bank payment that arrived and is then returned by the buyer's bank (worker/lib/bank-returns.js,
// migration 0283). The return reaches the app as the dispute event a card chargeback sends; Stripe's test mode (#5393) showed
// it is lost at once, the platform is debited the payment and a fee, and Stripe takes nothing back from the seller. So the
// seller's share is taken back here, what could not be is recorded, and both sides read what happened. The dispute objects
// below have the shape Stripe sent in those runs. Stripe is faked at the fetch boundary. Own file (own D1).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { handleBankReturn } from './lib/bank-returns.js';
import { submitDueDisputeEvidence } from './lib/dispute-evidence.js';
import { bankReturnBuyerNotice, bankReturnSellerNotice } from '../shared/payment-copy.js';

let seller;
let host;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
  const adminSession = (await signupAdmin('bkr-admin')).session;
  seller = await signupSeller('bkr-seller');
  host = await signupAdmin('bkr-host');
  landletId = 'bkr-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_bkr', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});
afterEach(() => { delete env.PAYMENT_CHOICE_ENABLED; });
afterAll(() => { env.STRIPE_WEBHOOK_SECRET = undefined; });

// Stripe, faked. One transfer and one application fee stand behind every payment (a destination charge). `behaviour` says how
// a reversal is answered: made (the default), 'refuse' (Stripe says no: the seller's balance does not cover it) or 'down'.
// 'busy' is a rate limit: Stripe answered, but asking again will work.
function mockStripe(behaviour = { reversal: 'made', transferCents: 941 }) {
  const calls = [];
  const reversals = [];
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const method = init?.method || 'GET';
    const body = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, method, body, key: new Headers(init?.headers || {}).get('idempotency-key'), account: new Headers(init?.headers || {}).get('stripe-account') });
    if (method === 'GET' && path.startsWith('payment_intents/') && behaviour.intent === 'missing') return answer({ error: { message: 'No such payment_intent' } }, 404);
    if (method === 'GET' && path.startsWith('payment_intents/')) return answer({ id: path.split('/')[1].split('?')[0], latest_charge: { id: 'py_bkr', transfer: 'tr_bkr', application_fee: 'fee_bkr' } });
    if (method === 'GET' && /^transfers\/[^/]+\/reversals/.test(path)) return answer({ data: reversals });
    if (method === 'GET' && path.startsWith('transfers/')) return answer({ id: path.split('/')[1], amount: behaviour.transferCents, amount_reversed: reversals.reduce((sum, r) => sum + r.amount, 0) });
    if (method === 'POST' && /^transfers\/[^/]+\/reversals$/.test(path)) {
      if (behaviour.reversal === 'down') return answer({}, 500);
      if (behaviour.reversal === 'busy') return answer({ error: { message: 'Request rate limit exceeded.' } }, 429);
      if (behaviour.reversal === 'refuse') return answer({ error: { message: 'Insufficient funds in Stripe account.' } }, 400);
      const made = { id: `trr_${reversals.length + 1}`, amount: Number(body.get('amount')), metadata: { purchaseId: body.get('metadata[purchaseId]'), bankReturnFor: body.get('metadata[bankReturnFor]') } };
      reversals.push(made);
      return answer(made);
    }
    if (method === 'GET' && path === 'balance') {
      // #5454: a connected account's own balance (the stripe-account header names it).
      if (behaviour.balance === 'down') return answer({}, 500);
      return answer({ available: [{ amount: behaviour.balanceCents ?? 0, currency: 'usd' }, { amount: 99999, currency: 'eur' }], pending: [{ amount: 5000, currency: 'usd' }] });
    }
    if (method === 'POST' && path === 'payment_intents') return answer({ id: `pi_bkr_${crypto.randomUUID().slice(0, 8)}`, client_secret: 'cs_bkr' });
    return answer({ id: `obj_${calls.length}` });
  };
  return {
    calls, reversals, behaviour,
    made: (pattern) => calls.filter((c) => c.method === 'POST' && pattern.test(c.path)),
    restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; },
  };
}
const metadataOf = (sent) => Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));

// A $10.00 avatar bought by bank ($9.41, commission 28 cents, so the seller's share is $9.13) whose payment has arrived:
// the order exists, as it does when a bank payment clears.
async function arrivedOrder(tag, stripe, paymentMethod = 'bank') {
  env.PAYMENT_CHOICE_ENABLED = 'true';
  const templateId = `bkr-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `bkr-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  const buyer = await signupBuilder(`bkr-buyer-${tag}`);
  const started = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod }) }));
  expect(started.response.status, JSON.stringify(started.body)).toBe(200);
  const sent = stripe.calls.find((c) => c.path === 'payment_intents' && c.method === 'POST' && c.body.get('metadata[instanceId]') === instanceId).body;
  const paymentIntent = { id: started.body.paymentIntentId, status: 'succeeded', amount: Number(sent.get('amount')), metadata: metadataOf(sent) };
  await finalizeSucceededPaymentIntent(env, paymentIntent);
  const purchase = await env.DB.prepare('SELECT * FROM purchases WHERE payment_intent_id = ?').bind(paymentIntent.id).first();
  expect(purchase.payment_method).toBe(paymentMethod);
  return { buyer, paymentIntent, purchase };
}

let eventCount = 0;
// The event Stripe sends for a returned bank payment, as its test mode sent it (#5393).
async function postReturn(paymentIntentId, amountCents, created = Math.floor(Date.now() / 1000), type = 'charge.dispute.funds_withdrawn') {
  eventCount += 1;
  const dispute = { id: `dp_bkr_${paymentIntentId}`, object: 'dispute', payment_intent: paymentIntentId, charge: 'py_bkr', amount: amountCents, status: 'lost', reason: 'debit_not_authorized', balance_transactions: [{ amount: -amountCents, fee: 1500, reporting_category: 'dispute' }] };
  const rawBody = JSON.stringify({ id: `evt_bkr_${eventCount}`, type, created, data: { object: dispute } });
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody,
  });
}
const returnRow = (purchaseId) => env.DB.prepare('SELECT * FROM bank_returns WHERE purchase_id = ?').bind(purchaseId).first();
const purchaseRow = (purchaseId) => env.DB.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
const noticesFor = async (builderId, like) => (await env.DB.prepare('SELECT message FROM notifications WHERE builder_id = ? AND message LIKE ? ORDER BY created_at, notification_id').bind(builderId, like).all()).results.map((r) => r.message);
const sellerBuilderId = async () => (await env.DB.prepare('SELECT b.builder_id FROM sellers s JOIN builders b ON b.user_id = s.user_id WHERE s.seller_id = ?').bind(seller.sellerId).first()).builder_id;

describe('a bank payment returned after it arrived (#5141)', () => {
  it('takes the seller\'s share back, cancels the order, records it and tells both sides what happened, on day 59 as on day 1', async () => {
    const stripe = mockStripe();
    try {
      const { buyer, paymentIntent, purchase } = await arrivedOrder('whole', stripe);
      expect(purchase).toMatchObject({ total_cents: 941, commission_cents: 28 });
      // The order was placed 59 days ago: a consumer's bank may return a debit for up to 60 days.
      const longAgo = new Date(Date.now() - 59 * 24 * 60 * 60 * 1000).toISOString();
      await env.DB.prepare('UPDATE purchases SET created_at = ? WHERE purchase_id = ?').bind(longAgo, purchase.purchase_id).run();

      expect((await postReturn(paymentIntent.id, 941)).status).toBe(200);

      // At Stripe: the transfer is reversed for the whole price (it was the whole charge) and the commission handed back to
      // the seller, so the seller is out exactly their share, $9.13.
      const reversal = stripe.made(/^transfers\/tr_bkr\/reversals$/);
      expect(reversal).toHaveLength(1);
      expect(reversal[0].body.get('amount')).toBe('941');
      expect(reversal[0].key).toBe(`bank-return-reversal:${purchase.purchase_id}`);
      const feeBack = stripe.made(/^application_fees\/fee_bkr\/refunds$/);
      expect(feeBack).toHaveLength(1);
      expect(feeBack[0].body.get('amount')).toBe('28');
      // No refund is sent to the buyer: the bank already took the money back.
      expect(stripe.made(/^refunds$/)).toHaveLength(0);

      const account = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(buyer.builderId).first();
      expect(await returnRow(purchase.purchase_id)).toMatchObject({
        payment_intent_id: paymentIntent.id, user_id: account.user_id, seller_id: seller.sellerId,
        returned_cents: 941, seller_share_cents: 913, recovered_cents: 913, recovery_state: 'recovered',
        dispute_fee_cents: 1500, dispute_reason: 'debit_not_authorized', settled_at: null,
      });
      // The order no longer stands, and the avatar it gave is withdrawn (the existing reversal).
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      expect((await env.DB.prepare('SELECT count(*) AS n FROM owned_avatar_purchases WHERE purchase_id = ?').bind(purchase.purchase_id).first()).n).toBe(0);

      // Each side reads what happened: not a refund on its way, not a dispute waiting on evidence.
      const toBuyer = await noticesFor(buyer.builderId, 'Your bank returned%');
      expect(toBuyer).toEqual([bankReturnBuyerNotice('Thing whole', 941)]);
      expect(toBuyer[0]).toBe('Your bank returned your payment of $9.41 for "Thing whole", so that order is cancelled.');
      expect(await noticesFor(buyer.builderId, '%was refunded%')).toHaveLength(0);
      const toSeller = await noticesFor(await sellerBuilderId(), '%Thing whole%');
      expect(toSeller).toContain(bankReturnSellerNotice('Thing whole', 913));
      expect(toSeller.join(' ')).toContain('$9.13 was taken back from your Stripe balance');
      expect(toSeller.join(' ')).not.toMatch(/Evidence is due|while it is decided/);
    } finally { stripe.restore(); }
  });

  it('records what could not be taken back when Stripe refuses the reversal, and still cancels the order', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { paymentIntent, purchase } = await arrivedOrder('refused', stripe);
      stripe.behaviour.reversal = 'refuse';
      expect((await postReturn(paymentIntent.id, 941)).status).toBe(200);
      expect(await returnRow(purchase.purchase_id)).toMatchObject({ seller_share_cents: 913, recovered_cents: 0, recovery_state: 'not_recovered', dispute_fee_cents: 1500 });
      expect(stripe.made(/^application_fees\//)).toHaveLength(0); // nothing came back, so no commission is handed back
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      const toSeller = await noticesFor(await sellerBuilderId(), '%Thing refused%');
      expect(toSeller).toContain(bankReturnSellerNotice('Thing refused', 0));
      expect(toSeller.join(' ')).not.toContain('taken back from your Stripe balance');
      expect(toSeller.join(' ')).not.toMatch(/Insufficient funds|Stripe account\./); // the provider's words are logged, never sent
    } finally { stripe.restore(); }
  });

  it('marks nothing while Stripe cannot be reached, so the redelivered event does the whole thing, once', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { buyer, paymentIntent, purchase } = await arrivedOrder('down', stripe);
      stripe.behaviour.reversal = 'down';
      const failed = await postReturn(paymentIntent.id, 941, 1_800_000_000);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await returnRow(purchase.purchase_id)).toBeNull();
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeNull();
      expect(await noticesFor(buyer.builderId, 'Your bank returned%')).toHaveLength(0);
      // Stripe redelivers the same event; this time it can be reached.
      stripe.behaviour.reversal = 'made';
      expect((await postReturn(paymentIntent.id, 941, 1_800_000_000)).status).toBe(200);
      expect(await returnRow(purchase.purchase_id)).toMatchObject({ recovered_cents: 913, recovery_state: 'recovered' });
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      // And once more, as redeliveries do: nothing is reversed or told twice.
      expect((await postReturn(paymentIntent.id, 941, 1_800_000_000)).status).toBe(200);
      expect(stripe.reversals).toHaveLength(1);
      expect(await noticesFor(buyer.builderId, 'Your bank returned%')).toHaveLength(1);
      expect((await env.DB.prepare('SELECT count(*) AS n FROM bank_returns WHERE payment_intent_id = ?').bind(paymentIntent.id).first()).n).toBe(1);
    } finally { stripe.restore(); }
  });

  it('treats a rate limit as "ask again", not as a refusal', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { paymentIntent, purchase } = await arrivedOrder('busy', stripe);
      stripe.behaviour.reversal = 'busy';
      expect((await postReturn(paymentIntent.id, 941, 1_800_000_100)).status).toBeGreaterThanOrEqual(400);
      expect(await returnRow(purchase.purchase_id)).toBeNull(); // not written off as not recovered
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeNull();
      stripe.behaviour.reversal = 'made';
      expect((await postReturn(paymentIntent.id, 941, 1_800_000_100)).status).toBe(200);
      expect(await returnRow(purchase.purchase_id)).toMatchObject({ recovered_cents: 913, recovery_state: 'recovered' });
    } finally { stripe.restore(); }
  });

  it('records the return as not recovered when the payment cannot be found at Stripe, so the order does not stand', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { paymentIntent, purchase } = await arrivedOrder('gone', stripe);
      stripe.behaviour.intent = 'missing';
      expect((await postReturn(paymentIntent.id, 941)).status).toBe(200);
      expect(await returnRow(purchase.purchase_id)).toMatchObject({ seller_share_cents: 913, recovered_cents: 0, recovery_state: 'not_recovered' });
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
    } finally { stripe.restore(); }
  });

  it('sees a reversal that landed before the record was written, and does not make it again', async () => {
    const stripe = mockStripe();
    try {
      const { purchase } = await arrivedOrder('landed', stripe);
      // The reversal reached Stripe on an earlier delivery that died before writing anything here.
      stripe.reversals.push({ id: 'trr_earlier', amount: 941, metadata: { purchaseId: purchase.purchase_id, bankReturnFor: purchase.purchase_id } });
      const row = await handleBankReturn(env, purchase, { reason: 'debit_not_authorized', balance_transactions: [{ fee: 1500 }] });
      expect(row).toMatchObject({ recovered_cents: 913, recovery_state: 'recovered' });
      expect(stripe.made(/^transfers\/tr_bkr\/reversals$/)).toHaveLength(0);
    } finally { stripe.restore(); }
  });

  it('takes back only what an earlier refund left standing', async () => {
    const stripe = mockStripe();
    try {
      const { purchase } = await arrivedOrder('part', stripe);
      // An earlier partial refund sent the buyer $4.00 of the $9.41 and reversed its own part of the transfer.
      const partly = { ...purchase, refunded_amount_cents: 400 };
      stripe.reversals.push({ id: 'trr_refund', amount: 400, metadata: { purchaseId: purchase.purchase_id } });
      const row = await handleBankReturn(env, partly, { reason: 'debit_not_authorized', balance_transactions: [{ fee: 1500 }] });
      // The share still standing is 913 x 541 / 941 = 525; the price part behind it is 941 x 525 / 913 = 541.
      expect(stripe.made(/^transfers\/tr_bkr\/reversals$/)[0].body.get('amount')).toBe('541');
      expect(stripe.made(/^application_fees\/fee_bkr\/refunds$/)[0].body.get('amount')).toBe('16'); // 28 x 541 / 941
      expect(row).toMatchObject({ returned_cents: 541, seller_share_cents: 525, recovered_cents: 525, recovery_state: 'recovered' });
    } finally { stripe.restore(); }
  });

  it('for a cart line reverses the seller\'s own transfer by their share, with no fee to hand back, and counts Stripe\'s fee once for the payment', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 5000 });
    try {
      const first = await arrivedOrder('cart1', stripe);
      const second = await arrivedOrder('cart2', stripe);
      // Two lines of one cart paid by one bank payment: each has the transfer that was made for its seller's share.
      const asLine = (purchase, lineNo) => ({ ...purchase, payment_intent_id: 'pi_bkr_cart', basket_order_id: 'bko_bkr', basket_line_no: lineNo, stripe_transfer_id: 'tr_cart' });
      const dispute = { reason: 'debit_not_authorized', balance_transactions: [{ fee: 1500 }] };
      const rowOne = await handleBankReturn(env, asLine(first.purchase, 1), dispute);
      const rowTwo = await handleBankReturn(env, asLine(second.purchase, 2), dispute);
      const reversals = stripe.made(/^transfers\/tr_cart\/reversals$/);
      expect(reversals.map((r) => r.body.get('amount'))).toEqual(['913', '913']);
      expect(stripe.made(/^application_fees\//)).toHaveLength(0);
      expect(stripe.calls.some((c) => c.method === 'GET' && c.path.startsWith('payment_intents/pi_bkr_cart'))).toBe(false); // the line knows its transfer
      expect(rowOne).toMatchObject({ recovered_cents: 913, recovery_state: 'recovered', dispute_fee_cents: 1500 });
      expect(rowTwo).toMatchObject({ recovered_cents: 913, recovery_state: 'recovered', dispute_fee_cents: 0 });
      // A line whose seller was never sent anything has nothing to take back.
      const third = await arrivedOrder('cart3', stripe);
      const unpaid = await handleBankReturn(env, { ...asLine(third.purchase, 3), stripe_transfer_id: null }, dispute);
      expect(unpaid).toMatchObject({ seller_share_cents: 0, recovered_cents: 0, recovery_state: 'nothing_to_recover' });
    } finally { stripe.restore(); }
  });

  it('leaves a card chargeback exactly as it was: nothing reversed at the seller, no record here, the dispute notice', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 1000 });
    try {
      const { buyer, paymentIntent, purchase } = await arrivedOrder('card', stripe, 'card');
      expect((await postReturn(paymentIntent.id, 1000)).status).toBe(200);
      expect(stripe.made(/reversals$/)).toHaveLength(0);
      expect(await returnRow(purchase.purchase_id)).toBeNull();
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      expect(await noticesFor(buyer.builderId, 'Your bank returned%')).toHaveLength(0);
      expect((await noticesFor(await sellerBuilderId(), '%Thing card%')).join(' ')).toMatch(/dispute was opened/);
    } finally { stripe.restore(); }
  });
});

// The owner's view (admin dashboard, Disputes panel). Other tests in this file leave rows behind, so totals are read as a
// difference.
describe('the owner\'s view of returned bank payments (#5141)', () => {
  const view = async () => {
    const listed = await api('/auth/admin-bank-returns', host.session());
    expect(listed.response.status).toBe(200);
    return listed.body;
  };

  it('lists each return with what was and was not taken back, the losses first, and totals over all of them; full admin only', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const before = (await view()).totals;
      const taken = await arrivedOrder('view-taken', stripe);
      expect((await postReturn(taken.paymentIntent.id, 941)).status).toBe(200);
      stripe.behaviour.reversal = 'refuse';
      const kept = await arrivedOrder('view-kept', stripe);
      expect((await postReturn(kept.paymentIntent.id, 941)).status).toBe(200);

      const { returns, totals, unrecorded, limit } = await view();
      expect(limit).toBe(200);
      expect(unrecorded).toEqual([]);
      expect(totals).toEqual({
        count: before.count + 2, returnedCents: before.returnedCents + 1882, sellerShareCents: before.sellerShareCents + 1826,
        recoveredCents: before.recoveredCents + 913, notRecoveredCents: before.notRecoveredCents + 913, disputeFeeCents: before.disputeFeeCents + 3000,
      });
      const lost = returns.find((r) => r.purchaseId === kept.purchase.purchase_id);
      const whole = returns.find((r) => r.purchaseId === taken.purchase.purchase_id);
      expect(lost).toMatchObject({
        productName: 'Thing view-kept', inCart: false, returnedCents: 941, sellerShareCents: 913, recoveredCents: 0, notRecoveredCents: 913,
        recoveryState: 'not_recovered', disputeFeeCents: 1500, reason: 'debit_not_authorized', settledAt: null, fundsCameBack: false,
      });
      expect(whole).toMatchObject({ productName: 'Thing view-taken', recoveredCents: 913, notRecoveredCents: 0, recoveryState: 'recovered' });
      expect(lost.sellerName).toBeTruthy();
      // What higglehaven lost comes before what it got back.
      expect(returns.indexOf(lost)).toBeLessThan(returns.indexOf(whole));
      // The buyer is named by username only: no builder id, no email.
      expect(lost.buyerUsername).toBeTruthy();
      expect(lost.bankOff).toBe(true);
      expect(JSON.stringify(returns)).not.toContain(kept.buyer.builderId);
      expect(JSON.stringify(returns)).not.toMatch(/@/);

      // In the disputes list a bank return is marked as one, so the page does not count it as open or wait for evidence.
      const disputes = (await api('/auth/admin-purchase-disputes', host.session())).body.disputes;
      expect(disputes.find((d) => d.purchaseId === kept.purchase.purchase_id)).toMatchObject({ paidByBank: true });

      expect((await api('/auth/admin-bank-returns')).response.status).toBe(401);
      expect((await api('/auth/admin-bank-returns', kept.buyer.session())).response.status).toBe(403);
    } finally { stripe.restore(); }
  });

  it('shows what stands behind a "recovered" return: the seller\'s Stripe balance below zero, read per seller, and counts a balance it could not read (#5454)', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941, balanceCents: -1911 });
    try {
      const order = await arrivedOrder('view-negative', stripe);
      expect((await postReturn(order.paymentIntent.id, 941)).status).toBe(200);
      const read = await view();
      // The seller's own account is asked (not the platform's), only its USD available balance counts, and only the part below zero.
      const balanceReads = stripe.calls.filter((c) => c.method === 'GET' && c.path === 'balance');
      expect(balanceReads.length).toBeGreaterThan(0);
      expect(balanceReads.every((c) => c.account === 'acct_bkr')).toBe(true);
      expect(read.sellerBalances.checked).toBe(1);
      expect(read.sellerBalances.unread).toBe(0);
      expect(read.sellerBalances.standingCents).toBe(1911);
      expect(read.sellerBalances.sellers).toEqual([{ sellerName: expect.any(String), owedCents: 1911 }]);
      // A seller whose balance is not below zero adds nothing.
      stripe.behaviour.balanceCents = 2500;
      expect((await view()).sellerBalances).toMatchObject({ standingCents: 0, sellers: [], checked: 1, unread: 0 });
      // A balance that cannot be read is counted and never guessed at.
      stripe.behaviour.balance = 'down';
      expect((await view()).sellerBalances).toMatchObject({ standingCents: 0, sellers: [], checked: 0, unread: 1 });
      // Nothing is read, and nothing is claimed, while a seller has no taken-back return (a refused reversal leaves no recovered cents).
      expect(JSON.stringify(read)).not.toMatch(/acct_/);
    } finally { stripe.restore(); }
  });

  it('shows a return whose notice has not got through yet (the order stands, the seller has the money) until it has', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { paymentIntent, purchase } = await arrivedOrder('view-waiting', stripe);
      stripe.behaviour.reversal = 'down';
      expect((await postReturn(paymentIntent.id, 941, 1_800_000_500)).status).toBeGreaterThanOrEqual(500);
      const waiting = (await view()).unrecorded;
      expect(waiting).toEqual([expect.objectContaining({ purchaseId: purchase.purchase_id, productName: 'Thing view-waiting', amountCents: 941, disputeId: `dp_bkr_${paymentIntent.id}` })]);
      expect((await view()).returns.some((r) => r.purchaseId === purchase.purchase_id)).toBe(false);

      stripe.behaviour.reversal = 'made';
      expect((await postReturn(paymentIntent.id, 941, 1_800_000_500)).status).toBe(200);
      const after = await view();
      expect(after.unrecorded).toEqual([]);
      expect(after.returns.some((r) => r.purchaseId === purchase.purchase_id)).toBe(true);
    } finally { stripe.restore(); }
  });

  it('restores nothing if Stripe ever says a returned bank payment\'s money came back, and says so on the row', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { paymentIntent, purchase } = await arrivedOrder('view-back', stripe);
      expect((await postReturn(paymentIntent.id, 941, 1_800_001_000)).status).toBe(200);
      const hostBefore = await env.DB.prepare('SELECT higgles_balance_cents FROM builders WHERE builder_id = ?').bind(host.builderId).first();
      const posts = stripe.made(/./).length;

      expect((await postReturn(paymentIntent.id, 941, 1_800_001_100, 'charge.dispute.funds_reinstated')).status).toBe(200);

      // The order stays cancelled (the seller's share was taken back, so it must not count as a sale again), the builder's
      // higgles are not credited back, and nothing is sent to Stripe.
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      expect(await env.DB.prepare('SELECT higgles_balance_cents FROM builders WHERE builder_id = ?').bind(host.builderId).first()).toEqual(hostBefore);
      expect(stripe.made(/./)).toHaveLength(posts);
      expect(await returnRow(purchase.purchase_id)).toMatchObject({ recovered_cents: 913, recovery_state: 'recovered' });
      expect((await view()).returns.find((r) => r.purchaseId === purchase.purchase_id)).toMatchObject({ fundsCameBack: true });
    } finally { stripe.restore(); }
  });

  it('sends no dispute evidence for a returned bank payment (it is lost at once; Stripe takes none)', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { paymentIntent } = await arrivedOrder('view-evidence', stripe);
      expect((await postReturn(paymentIntent.id, 941)).status).toBe(200);
      const disputeId = `dp_bkr_${paymentIntent.id}`;
      // As if Stripe had given the lost dispute a due date still ahead.
      await env.DB.prepare('UPDATE purchase_disputes SET evidence_due_by = ? WHERE dispute_id = ?').bind(new Date(Date.now() + 86_400_000).toISOString(), disputeId).run();
      const asked = [];
      await submitDueDisputeEvidence(env, env.DB, { stripeRequest: async (_env, method, path) => { asked.push(`${method} ${path}`); return {}; } });
      expect(asked.filter((line) => line.includes(disputeId))).toEqual([]);
      expect(await env.DB.prepare('SELECT evidence_submitted_at, evidence_error FROM purchase_disputes WHERE dispute_id = ?').bind(disputeId).first())
        .toEqual({ evidence_submitted_at: null, evidence_error: null });
    } finally { stripe.restore(); }
  });
});

// Slice 3 of #5141: an account whose bank returned a payment is not offered the bank again until that return is settled.
describe('paying by bank after a returned payment (#5141)', () => {
  const payWays = (instanceId, who) => api(`/instances/${instanceId}/pay-ways`, who.session({ method: 'POST', body: '{}' }));
  const buy = (instanceId, who, paymentMethod) => api(`/instances/${instanceId}/purchase`, who.session({ method: 'POST', body: JSON.stringify({ paymentMethod }) }));
  // A second product on the lándlet for the same buyer to try to pay for.
  async function anotherProduct(tag) {
    const templateId = `bkr-next-${tag}`;
    expect((await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Next ${tag}`, category: 'avatar', color: '#654321', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000, sellerId: seller.sellerId,
    }) }))).response.status).toBe(201);
    const instanceId = `bkr-next-instance-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 2, y: 0 }) }))).response.status).toBe(201);
    return instanceId;
  }

  it('is not offered and is refused before any payment is made, while a card still works and other people are untouched', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { buyer, paymentIntent } = await arrivedOrder('off', stripe);
      const next = await anotherProduct('off');
      env.PAYMENT_CHOICE_ENABLED = 'true';
      // Before the return: offered, like anyone.
      expect((await payWays(next, buyer)).body.bank).toMatchObject({ offered: true });
      expect('notOfferedReason' in (await payWays(next, buyer)).body.bank).toBe(false);

      expect((await postReturn(paymentIntent.id, 941)).status).toBe(200);
      env.PAYMENT_CHOICE_ENABLED = 'true'; // (afterEach clears it; the webhook does not)

      const ways = await payWays(next, buyer);
      expect(ways.response.status).toBe(200);
      expect(ways.body.bank).toMatchObject({ offered: false, notOfferedReason: 'returned_payment', totalCents: 941 });
      expect(ways.body.card.totalCents).toBe(1000);

      const made = stripe.made(/^payment_intents$/).length;
      const refused = await buy(next, buyer, 'bank');
      expect(refused.response.status).toBe(400);
      expect(refused.body.code).toBe('bank_off_after_return');
      expect(refused.body.error).toBe('Paying by bank is off for your account because your bank returned an earlier payment. You were not charged. You can pay by card. If your bank made a mistake, tell an assistant and it can be turned back on.');
      expect(stripe.made(/^payment_intents$/)).toHaveLength(made); // nothing was started at Stripe

      // A card still works for them.
      const byCard = await buy(next, buyer, 'card');
      expect(byCard.response.status, JSON.stringify(byCard.body)).toBe(200);
      expect(byCard.body.requiresPayment).toBe(true);

      // Someone else is offered the bank as before.
      const other = await signupBuilder('bkr-other-off');
      expect((await payWays(next, other)).body.bank).toMatchObject({ offered: true });
    } finally { stripe.restore(); }
  });

  const allowBank = (who, body) => api('/auth/admin-bank-returns-allow-bank', (who ? who.session : (init) => init)({ method: 'POST', body: JSON.stringify(body) }));
  const adminLog = async (userId) => (await env.DB.prepare("SELECT admin_user_id, target_type, detail_json FROM admin_action_log WHERE action_type = 'admin_allow_bank_again' AND target_id = ?").bind(userId).all()).results;

  it('comes back when the owner turns it back on: every return of that account at once, logged, the buyer told, nothing else changed', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { buyer, paymentIntent, purchase } = await arrivedOrder('settled', stripe);
      const next = await anotherProduct('settled');
      expect((await postReturn(paymentIntent.id, 941)).status).toBe(200);
      env.PAYMENT_CHOICE_ENABLED = 'true';
      expect((await payWays(next, buyer)).body.bank.offered).toBe(false);
      const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(buyer.builderId).first();
      // A second return of the same account (as a second returned order would leave).
      const now = new Date().toISOString();
      await env.DB.prepare(`INSERT INTO bank_returns (purchase_id, payment_intent_id, user_id, returned_cents, seller_share_cents, recovery_state, created_at, updated_at)
        VALUES ('purchase-bkr-second', 'pi_bkr_second', ?, 500, 480, 'not_recovered', ?, ?)`).bind(userId, now, now).run();

      // The owner's list names the buyer and says the bank is off for them.
      const listed = (await api('/auth/admin-bank-returns', host.session())).body.returns.find((r) => r.purchaseId === purchase.purchase_id);
      expect(listed).toMatchObject({ bankOff: true, settledAt: null });
      expect(listed.buyerUsername).toBeTruthy();

      // Only a full admin may: signed out, the buyer themselves, a bad body, an unknown order.
      expect((await allowBank(null, { purchaseId: purchase.purchase_id })).response.status).toBe(401);
      expect((await allowBank(buyer, { purchaseId: purchase.purchase_id })).response.status).toBe(403);
      expect((await allowBank(host, {})).response.status).toBe(400);
      expect((await allowBank(host, { purchaseId: 'purchase-nobody' })).response.status).toBe(404);
      expect((await payWays(next, buyer)).body.bank.offered).toBe(false);
      expect(await adminLog(userId)).toEqual([]);

      const turned = await allowBank(host, { purchaseId: purchase.purchase_id });
      expect(turned.response.status, JSON.stringify(turned.body)).toBe(200);
      expect(turned.body).toEqual({ turnedOn: true, returnsSettled: 2 });
      const log = await adminLog(userId);
      expect(log).toHaveLength(1);
      expect(log[0].target_type).toBe('user');
      expect(JSON.parse(log[0].detail_json)).toEqual({ purchaseId: purchase.purchase_id, returnsSettled: 2 });
      expect(await noticesFor(buyer.builderId, 'Paying by bank is back on%')).toEqual(['Paying by bank is back on for your account.']);

      // Offered again and a bank purchase starts; the returned order stays cancelled and its money figures are untouched.
      expect((await payWays(next, buyer)).body.bank).toMatchObject({ offered: true });
      const byBank = await buy(next, buyer, 'bank');
      expect(byBank.response.status, JSON.stringify(byBank.body)).toBe(200);
      expect((await purchaseRow(purchase.purchase_id)).refunded_at).toBeTruthy();
      expect(await returnRow(purchase.purchase_id)).toMatchObject({ returned_cents: 941, recovered_cents: 913, recovery_state: 'recovered' });
      expect((await returnRow(purchase.purchase_id)).settled_at).toBeTruthy();
      const after = (await api('/auth/admin-bank-returns', host.session())).body.returns.find((r) => r.purchaseId === purchase.purchase_id);
      expect(after.bankOff).toBe(false);
      expect(after.settledAt).toBeTruthy();

      // A second press changes nothing, logs nothing and tells nobody again.
      expect((await allowBank(host, { purchaseId: purchase.purchase_id })).body).toEqual({ turnedOn: false, returnsSettled: 0 });
      expect(await adminLog(userId)).toHaveLength(1);
      expect(await noticesFor(buyer.builderId, 'Paying by bank is back on%')).toHaveLength(1);
    } finally { stripe.restore(); }
  });

  it('logs once and tells the buyer once when the owner\'s tap lands twice at the same moment', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { buyer, paymentIntent, purchase } = await arrivedOrder('twice', stripe);
      expect((await postReturn(paymentIntent.id, 941)).status).toBe(200);
      const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(buyer.builderId).first();
      const answers = await Promise.all([allowBank(host, { purchaseId: purchase.purchase_id }), allowBank(host, { purchaseId: purchase.purchase_id })]);
      expect(answers.map((a) => a.response.status)).toEqual([200, 200]);
      expect(answers.map((a) => a.body.turnedOn).sort()).toEqual([false, true]);
      expect(await adminLog(userId)).toHaveLength(1);
      expect(await noticesFor(buyer.builderId, 'Paying by bank is back on%')).toHaveLength(1);
      expect((await returnRow(purchase.purchase_id)).settled_at).toBeTruthy();
    } finally { stripe.restore(); }
  });

  it('refuses for an account that no longer exists, in words', async () => {
    const now = new Date().toISOString();
    await env.DB.prepare(`INSERT INTO bank_returns (purchase_id, payment_intent_id, user_id, returned_cents, seller_share_cents, recovery_state, created_at, updated_at)
      VALUES ('purchase-bkr-gone', 'pi_bkr_gone', NULL, 500, 480, 'recovered', ?, ?)`).bind(now, now).run();
    const refused = await allowBank(host, { purchaseId: 'purchase-bkr-gone' });
    expect(refused.response.status).toBe(409);
    expect(refused.body.error).toBe('The account that made this payment no longer exists, so there is nothing to turn back on.');
    const listed = (await api('/auth/admin-bank-returns', host.session())).body.returns.find((r) => r.purchaseId === 'purchase-bkr-gone');
    expect(listed).toMatchObject({ buyerUsername: null, bankOff: false });
  });

  it('shows the cancelled order in My purchases as returned by the bank, with the bank-off flag only while it holds', async () => {
    const stripe = mockStripe({ reversal: 'made', transferCents: 941 });
    try {
      const { buyer, paymentIntent, purchase } = await arrivedOrder('mine', stripe);
      const mine = async () => (await api('/purchases/mine', buyer.session())).body.purchases.find((p) => p.purchaseId === purchase.purchase_id);
      expect('bankReturn' in (await mine())).toBe(false); // an ordinary order carries nothing
      expect((await postReturn(paymentIntent.id, 941)).status).toBe(200);
      expect(await mine()).toMatchObject({ bankReturn: { bankOff: true } });
      expect((await mine()).refundedAt).toBeTruthy();
      expect((await allowBank(host, { purchaseId: purchase.purchase_id })).response.status).toBe(200);
      expect(await mine()).toMatchObject({ bankReturn: { bankOff: false } });
    } finally { stripe.restore(); }
  });
});
