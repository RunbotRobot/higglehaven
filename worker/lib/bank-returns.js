// #5141 (part of #5126): what happens to the seller's money when a buyer's bank returns a payment that had arrived.
//
// Stripe's test mode (#5393) showed a bank return is a dispute lost at once: the platform is debited the whole payment and a
// fee, and Stripe takes nothing back from the seller. The existing reversal (worker/lib/stripe.js) already cancels the order
// in our records. This takes the seller's share back at Stripe, so that a returned payment costs the platform the fee and
// nothing more, and records what happened for each order in `bank_returns` (migration 0283).
//
// What Stripe refuses to give back is recorded as not recovered. That amount is the platform's exposure: it is shown to the
// owner and nothing further is done by a rule (owner decision, #4422, "where the platform itself would pay").
// The walk of 2026-12-18 (e2e/bank-payment-real-stripe.test.mjs) showed when that is: not when the seller's balance is short.
// Our sellers' accounts have the platform bearing their losses (`controller.losses.payments: application`), and for those
// Stripe's test mode reverses a transfer the balance does not cover and leaves the seller's balance below zero. So a
// reversal nearly always lands, the row says `recovered`, and what the platform is then exposed to is that seller's
// negative Stripe balance, which their later sales make up (their bank is not debited: `debit_negative_balances` is false).
//
// One product was a destination charge: Stripe sent the seller the whole charge and took the platform's share back out of
// it as an application fee. So the transfer is reversed for the price part still standing and the fee refunded for the
// commission's share of it, the same two calls a refund makes (refundTaxedSinglePurchase), which leaves any sales tax where
// it is. A cart's line was a transfer of the seller's share itself, so that is reversed and there is no fee to refund.
// The reversal itself is worker/lib/seller-share-recovery.js, shared with a card dispute (#5921).
//
// Safe to run again: a row that is already written is returned as it is, each Stripe call has its own idempotency key, and
// the reversal carries the order's id so a rerun can see it landed. A failure to reach Stripe throws, so the webhook is
// redelivered and nothing has been marked; a refusal by Stripe is an answer, and is recorded.
import { HttpError, json } from './http.js';
import { requireAdmin } from './auth.js';
import { stripeRequest, stripeConfigured } from '../index.js';
import { purchaseSellerShareCents } from './seller-payouts-tax.js';
import { recoverSellerShare, isStripeRefusal as isRefusal } from './seller-share-recovery.js';
import { readJson } from './validation.js';
import { fireNotification } from './notifications.js';
import { BANK_BACK_ON_NOTICE } from '../../shared/payment-copy.js';

// The reversal and its marks, as they have been since #5395 (a rerun finds a reversal that landed by `bankReturnFor`).
const bankReturnMarks = (purchase) => ({
  markKey: 'bankReturnFor', markValue: purchase.purchase_id,
  reversalKey: `bank-return-reversal:${purchase.purchase_id}`, feeKey: `bank-return-fee:${purchase.purchase_id}`,
  label: 'bank return',
});

export async function bankReturnFor(db, purchaseId) {
  return db.prepare('SELECT * FROM bank_returns WHERE purchase_id = ?').bind(purchaseId).first();
}

// The whole step for one returned order: take the seller's share back, write the record, return it. `dispute` is the Stripe
// Dispute object from the event (its fee and reason are kept; nothing about a person is read from it).
export async function handleBankReturn(env, purchase, dispute) {
  const db = env.DB;
  const existing = await bankReturnFor(db, purchase.purchase_id);
  if (existing) return existing;
  // An order already refunded in full when the return came has had the seller's share taken back by that refund.
  let outcome;
  if (purchase.refunded_at) {
    outcome = { recoveredCents: 0, sellerShareCents: 0, state: 'nothing_to_recover' };
  } else {
    try {
      outcome = await recoverSellerShare(env, purchase, bankReturnMarks(purchase));
    } catch (err) {
      // A refusal while only reading (the payment or the transfer cannot be found at Stripe) must not leave the return
      // unrecorded and the order standing for as long as Stripe redelivers: nothing was recovered, and the record says so.
      if (!isRefusal(err)) throw err;
      console.error('bank return: the seller\'s share could not be looked up at Stripe', purchase.purchase_id, err.message);
      outcome = { recoveredCents: 0, sellerShareCents: Math.max(0, purchaseSellerShareCents(purchase)), state: 'not_recovered' };
    }
  }
  const { recoveredCents, sellerShareCents, state } = outcome;
  const buyer = purchase.buyer_builder_id
    ? await db.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(purchase.buyer_builder_id).first()
    : null;
  const feeCents = Math.max(0, ...((dispute?.balance_transactions || []).map((b) => Number(b?.fee) || 0)), 0);
  const nowIso = new Date().toISOString();
  // What the bank took for this order: its price and tax, less what an earlier refund had already sent back.
  const returnedCents = Math.max(0, purchase.total_cents + (purchase.tax_cents || 0) - (purchase.refunded_amount_cents || 0));
  await db.prepare(`
    INSERT INTO bank_returns
      (purchase_id, payment_intent_id, user_id, seller_id, returned_cents, seller_share_cents, recovered_cents, recovery_state,
       dispute_fee_cents, dispute_reason, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?,
           CASE WHEN EXISTS (SELECT 1 FROM bank_returns WHERE payment_intent_id = ?) THEN 0 ELSE ? END, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM bank_returns WHERE purchase_id = ?)
  `).bind(
    purchase.purchase_id, purchase.payment_intent_id, buyer?.user_id ?? null, purchase.seller_id ?? null, returnedCents, sellerShareCents, recoveredCents, state,
    purchase.payment_intent_id, feeCents, typeof dispute?.reason === 'string' ? dispute.reason.slice(0, 80) : null, nowIso, nowIso,
    purchase.purchase_id,
  ).run();
  return bankReturnFor(db, purchase.purchase_id);
}

// The owner's view of returned bank payments (admin dashboard, Disputes panel). Full admin only: it is orders and money, closed
// to a look-only admin like the disputes list and the sales tax report (worker/admin-viewer.test.js). The buyer is named by
// username and nothing else, because the owner acts on a row for a person (Turn back on, below). What it answers:
//   returns     each returned order, those with something not recovered first, then newest first
//   totals      over every row, not only those shown: what the banks took, what was taken back from sellers, what was not
//               (the platform's loss, #4422), and Stripe's fees
//   unrecorded  a bank-paid order whose payment has a dispute on record and which has neither been cancelled nor recorded
//               here: its webhook has not got through yet (Stripe replays a saved failure for a day), so the buyer still
//               has the order and the seller the money. Shown so that it is seen before a person asks.
// `fundsCameBack`: Stripe said the disputed money was returned to the platform. Stripe treats a returned bank debit as final,
// so this should never be true; nothing is done by a rule if it is (worker/lib/stripe.js), and the row says so for a person.
// Built for today's size, as the owner's tools are: the newest 200 rows and three small queries; past a few thousand
// returns this needs paging (and the business has a larger problem).
export const ADMIN_BANK_RETURNS_LIMIT = 200;
// #5454: how many sellers' Stripe balances one look reads. Built for today's size: one read of a connected account's balance per
// seller who has a returned payment taken back from them, in parallel; past a few dozen such sellers this should be read on a
// schedule and stored, not on every open of the page.
export const ADMIN_BANK_RETURNS_BALANCE_SELLERS = 25;

// Stripe's test mode (#5454) showed that taking a transfer back from a seller whose balance has been paid out is not refused: it
// leaves the seller's Stripe balance below zero, and a returned payment then reads "recovered" while what stands behind it is
// that negative balance (their bank is not debited). So for each seller with a taken-back return this reads the connected
// account's own balance and reports the part of it that is below zero, totals only, nothing about the seller's money beyond that.
// A seller whose balance cannot be read is counted, never guessed at.
async function sellersNegativeBalances(env, db) {
  const none = { sellers: [], standingCents: 0, checked: 0, unread: 0 };
  if (!stripeConfigured(env)) return none;
  const { results } = await db.prepare(`
    SELECT r.seller_id, s.stripe_account_id, MAX(p.seller_name) AS seller_name
    FROM bank_returns r
    JOIN sellers s ON s.seller_id = r.seller_id AND s.stripe_account_id IS NOT NULL
    LEFT JOIN purchases p ON p.purchase_id = r.purchase_id
    WHERE r.recovered_cents > 0
    GROUP BY r.seller_id, s.stripe_account_id
    ORDER BY MAX(r.created_at) DESC
    LIMIT ?
  `).bind(ADMIN_BANK_RETURNS_BALANCE_SELLERS).all();
  const read = await Promise.all(results.map(async (row) => {
    try {
      const balance = await stripeRequest(env, 'GET', 'balance', undefined, undefined, row.stripe_account_id);
      const availableCents = (balance?.available || []).filter((b) => b?.currency === 'usd').reduce((sum, b) => sum + (Number(b.amount) || 0), 0);
      return { sellerName: row.seller_name ?? null, owedCents: Math.max(0, -availableCents), ok: true };
    } catch (err) {
      console.error('bank returns: a seller\'s Stripe balance could not be read', row.seller_id, err.message);
      return { sellerName: row.seller_name ?? null, owedCents: 0, ok: false };
    }
  }));
  const negative = read.filter((r) => r.ok && r.owedCents > 0);
  return {
    sellers: negative.map(({ sellerName, owedCents }) => ({ sellerName, owedCents })),
    standingCents: negative.reduce((sum, r) => sum + r.owedCents, 0),
    checked: read.filter((r) => r.ok).length,
    unread: read.filter((r) => !r.ok).length,
  };
}

export async function handleAdminBankReturns(request, db, env) {
  await requireAdmin(request, db);
  const { results } = await db.prepare(`
    SELECT r.*, p.product_name, p.seller_name, p.basket_order_id, u.username AS buyer_username,
      EXISTS (SELECT 1 FROM purchase_disputes d JOIN purchases p2 ON p2.purchase_id = d.purchase_id
               WHERE p2.payment_intent_id = r.payment_intent_id AND d.outcome = 'won') AS funds_came_back
    FROM bank_returns r LEFT JOIN purchases p ON p.purchase_id = r.purchase_id LEFT JOIN users u ON u.user_id = r.user_id
    ORDER BY (r.recovery_state IN ('not_recovered', 'partly')) DESC, r.created_at DESC, r.purchase_id ASC
    LIMIT ?
  `).bind(ADMIN_BANK_RETURNS_LIMIT).all();
  const totals = await db.prepare(`
    SELECT COUNT(*) AS count,
      COALESCE(SUM(returned_cents), 0) AS returned_cents,
      COALESCE(SUM(seller_share_cents), 0) AS seller_share_cents,
      COALESCE(SUM(recovered_cents), 0) AS recovered_cents,
      COALESCE(SUM(MAX(seller_share_cents - recovered_cents, 0)), 0) AS not_recovered_cents,
      COALESCE(SUM(dispute_fee_cents), 0) AS dispute_fee_cents
    FROM bank_returns
  `).first();
  const { results: unrecorded } = await db.prepare(`
    SELECT p.purchase_id, p.product_name, p.seller_name, p.total_cents, p.tax_cents, d.dispute_id, d.opened_at
    FROM purchase_disputes d
    JOIN purchases p0 ON p0.purchase_id = d.purchase_id
    JOIN purchases p ON p.payment_intent_id = p0.payment_intent_id
    WHERE d.outcome = 'open' AND p.payment_method = 'bank' AND p.refunded_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM bank_returns r WHERE r.purchase_id = p.purchase_id)
    ORDER BY d.opened_at DESC, p.purchase_id ASC
    LIMIT 50
  `).all();
  const negative = await sellersNegativeBalances(env, db);
  return json({
    returns: results.map((row) => ({
      purchaseId: row.purchase_id,
      productName: row.product_name ?? null,
      sellerName: row.seller_name ?? null,
      inCart: !!row.basket_order_id,
      returnedCents: row.returned_cents,
      sellerShareCents: row.seller_share_cents,
      recoveredCents: row.recovered_cents,
      notRecoveredCents: Math.max(0, row.seller_share_cents - row.recovered_cents),
      recoveryState: row.recovery_state,
      disputeFeeCents: row.dispute_fee_cents,
      reason: row.dispute_reason ?? null,
      returnedAt: row.created_at,
      settledAt: row.settled_at ?? null,
      // Paying by bank is off for this buyer's account because of this row (worker/lib/bank-payment-guard.js) until the owner
      // turns it back on. False for an account that no longer exists: there is nothing to turn back on.
      buyerUsername: row.buyer_username ?? null,
      bankOff: !!row.buyer_username && !row.settled_at,
      fundsCameBack: !!row.funds_came_back,
    })),
    totals: {
      count: totals.count,
      returnedCents: totals.returned_cents,
      sellerShareCents: totals.seller_share_cents,
      recoveredCents: totals.recovered_cents,
      notRecoveredCents: totals.not_recovered_cents,
      disputeFeeCents: totals.dispute_fee_cents,
    },
    // #5454: "recovered" means the transfer was taken back at Stripe, not that the money is back for good: what stands behind it
    // is a seller's negative Stripe balance, which only their later sales make up. `standingCents` is the sum of those balances
    // for sellers with a returned payment taken back; `unread` is how many sellers' balances could not be read just now.
    sellerBalances: { standingCents: negative.standingCents, sellers: negative.sellers, checked: negative.checked, unread: negative.unread },
    unrecorded: unrecorded.map((row) => ({
      purchaseId: row.purchase_id,
      productName: row.product_name ?? null,
      sellerName: row.seller_name ?? null,
      amountCents: row.total_cents + (row.tax_cents || 0),
      disputeId: row.dispute_id,
      disputeOpenedAt: row.opened_at,
    })),
    limit: ADMIN_BANK_RETURNS_LIMIT,
  });
}

// POST /api/auth/admin-bank-returns-allow-bank { purchaseId } (#5141). The owner's tap that turns paying by bank back on for
// the buyer of that returned order: every return of theirs that still holds the bank off is marked settled (`settled_at`), in
// one batch with one admin-log row, and they are told once. Full admin only. It collects nothing and changes no order: the
// returned payment stays returned and the order stays cancelled. There is no settle-by-card flow (decided on #5141,
// 2026-12-16: a return after clearing is almost always the buyer's own dispute, so the flow would be a new way to charge a
// card for a case expected close to never); this tap is the way back for the person whose bank got it wrong, who tells an
// assistant, who passes it on as a card. Safe to press twice: the second finds nothing to change and logs nothing.
export async function handleAdminBankReturnsAllowBank(request, db) {
  const admin = await requireAdmin(request, db);
  const body = await readJson(request);
  const purchaseId = typeof body?.purchaseId === 'string' ? body.purchaseId : '';
  if (!purchaseId) throw new HttpError('Choose the returned payment.', 400);
  const row = await bankReturnFor(db, purchaseId);
  if (!row) throw new HttpError('That returned payment is not on record.', 404);
  if (!row.user_id) throw new HttpError('The account that made this payment no longer exists, so there is nothing to turn back on.', 409);
  const open = await db.prepare('SELECT COUNT(*) AS n FROM bank_returns WHERE user_id = ? AND settled_at IS NULL').bind(row.user_id).first();
  if (!open.n) return json({ turnedOn: false, returnsSettled: 0 });
  const nowIso = new Date().toISOString();
  // Two taps at the same moment both pass the count above. So the log row is written only while a return is still open (it
  // runs first, inside the same batch as the update that closes them), and the tap that finds nothing left to change tells
  // nobody: one press, one log row, one notice (second read of #5422).
  const [, updated] = await db.batch([
    db.prepare(`
      INSERT INTO admin_action_log (log_id, admin_user_id, action_type, target_type, target_id, detail_json)
      SELECT ?, ?, 'admin_allow_bank_again', 'user', ?, ?
      WHERE EXISTS (SELECT 1 FROM bank_returns WHERE user_id = ? AND settled_at IS NULL)
    `).bind(`admin-action-${crypto.randomUUID()}`, admin.user_id, row.user_id, JSON.stringify({ purchaseId, returnsSettled: open.n }), row.user_id),
    db.prepare('UPDATE bank_returns SET settled_at = ?, updated_at = ? WHERE user_id = ? AND settled_at IS NULL').bind(nowIso, nowIso, row.user_id),
  ]);
  const returnsSettled = updated.meta.changes;
  if (!returnsSettled) return json({ turnedOn: false, returnsSettled: 0 });
  const buyer = await db.prepare('SELECT builder_id FROM builders WHERE user_id = ?').bind(row.user_id).first();
  if (buyer?.builder_id) await fireNotification(db, buyer.builder_id, BANK_BACK_ON_NOTICE, null, 'purchases');
  return json({ turnedOn: true, returnsSettled });
}
