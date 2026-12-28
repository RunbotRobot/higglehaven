// #5921 leaf 2 (design on the issue): a card dispute's money is the seller's cost, not the platform's.
//
// Sales are destination charges (or Transfers of the seller's share), so when a buyer's bank opens a dispute Stripe debits the
// PLATFORM for the disputed amount and takes nothing back from the seller. Until this, the order was only cancelled in our
// records and the seller kept the money. With DISPUTE_COST_TO_SELLER_ENABLED on:
//   - when the dispute opens (charge.dispute.funds_withdrawn), the seller's share of what was disputed is taken back at Stripe,
//     the way a returned bank payment's is (worker/lib/seller-share-recovery.js), and recorded in `dispute_recoveries`;
//   - when it is won (charge.dispute.funds_reinstated), Stripe has returned the money to the platform, and exactly what was
//     taken is sent to the seller again by a Transfer from the platform's balance.
// A dispute that is lost needs nothing more here: what was taken stays taken. The provider's fee is a later leaf.
//
// The put-back is the one step that sends the platform's money to a seller, so it is made at most once per order and dispute:
// the Transfer has its own group, which is looked for before any try (Stripe forgets an idempotency key after a day), and its
// own key. When Stripe refuses it (the platform's balance is short: #5926) or the seller cannot be paid now (stopped or
// suspended, as for a held sale), the row says `waiting` and the cron tries again. A row that exists is honoured however the
// switch stands: money taken from a seller for a dispute they won is owed to them.
//
// What the switch does not change: the order is still cancelled in our records in full when a dispute opens, even when the
// dispute is for part of the charge (worker/lib/stripe.js). Only the money follows the disputed part.
import { stripeConfigured, stripeRequest } from '../index.js';
import { isUserSuspended } from './account-moderation.js';
import { purchaseSellerShareCents } from './seller-payouts-tax.js';
import { recoverSellerShare, isStripeRefusal } from './seller-share-recovery.js';

export function disputeCostToSellerEnabled(env) {
  return env?.DISPUTE_COST_TO_SELLER_ENABLED === 'true';
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

// What a charge still held for one order before this dispute, in the charge's own terms: its price, the card charge and the
// tax, less what earlier refunds had sent back. An order this dispute has already marked refunded is read as it stood before
// (`pre_dispute_refunded_amount_cents`, which the withdrawal writes, 0 included), so a redelivered event works out the same.
export function standingChargeCents(purchase) {
  const heldCents = purchase.total_cents + (purchase.card_charge_cents || 0) + (purchase.tax_cents || 0);
  const refundedBefore = purchase.refunded_at && purchase.pre_dispute_refunded_amount_cents != null
    ? purchase.pre_dispute_refunded_amount_cents
    : (purchase.refunded_amount_cents || 0);
  if (purchase.total_cents <= 0) return Math.max(0, heldCents);
  return Math.max(0, heldCents - Math.round((refundedBefore * heldCents) / purchase.total_cents));
}

// The part of what the charge still held that the dispute took: 1 for the usual dispute of the whole payment, less when the
// buyer's bank disputed part of it. `purchases` is every order on the payment (a cart is one charge for several).
export function disputedFraction(dispute, purchases) {
  const standing = purchases.reduce((sum, p) => sum + standingChargeCents(p), 0);
  if (!Number.isInteger(dispute?.amount) || dispute.amount <= 0 || standing <= 0) return 1;
  return Math.min(1, dispute.amount / standing);
}

export async function disputeRecoveryFor(db, purchaseId, disputeId) {
  return db.prepare('SELECT * FROM dispute_recoveries WHERE purchase_id = ? AND dispute_id = ?').bind(purchaseId, disputeId).first();
}

// The opening: take the seller's share of the disputed part back, write the record, return it. Called BEFORE the order is
// marked, so a failure to reach Stripe throws, the webhook is redelivered and the redelivery does the whole thing. `fraction`
// is disputedFraction() of the payment. `dispute` is Stripe's Dispute object; only its id is read.
export async function recoverForDispute(env, purchase, dispute, fraction = 1) {
  const db = env.DB;
  const disputeId = typeof dispute?.id === 'string' && dispute.id ? dispute.id : null;
  if (!disputeId) return null;
  const existing = await disputeRecoveryFor(db, purchase.purchase_id, disputeId);
  if (existing) return existing;
  let outcome;
  if (purchase.refunded_at) {
    // An order already refunded in full when the dispute came has had the seller's share taken back by that refund.
    outcome = { recoveredCents: 0, sellerShareCents: 0, state: 'nothing_to_recover' };
  } else {
    const marks = {
      markKey: 'disputeFor', markValue: `${disputeId}:${purchase.purchase_id}`,
      reversalKey: `dispute-reversal:${disputeId}:${purchase.purchase_id}`, feeKey: `dispute-fee-back:${disputeId}:${purchase.purchase_id}`,
      label: 'dispute', fraction,
    };
    try {
      outcome = await recoverSellerShare(env, purchase, marks);
    } catch (err) {
      // A refusal while only reading (the payment or the transfer cannot be found at Stripe) must not leave the dispute
      // unrecorded for as long as Stripe redelivers: nothing was recovered, and the record says so.
      if (!isStripeRefusal(err)) throw err;
      console.error('dispute: the seller\'s share could not be looked up at Stripe', purchase.purchase_id, err.message);
      outcome = { recoveredCents: 0, sellerShareCents: Math.max(0, Math.round(purchaseSellerShareCents(purchase) * fraction)), state: 'not_recovered' };
    }
  }
  const disputedCents = purchase.refunded_at ? 0 : Math.round(standingChargeCents(purchase) * fraction);
  await db.prepare(`
    INSERT INTO dispute_recoveries (purchase_id, dispute_id, payment_intent_id, seller_id, disputed_cents, seller_share_cents, recovered_cents, recovery_state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (purchase_id, dispute_id) DO NOTHING
  `).bind(purchase.purchase_id, disputeId, purchase.payment_intent_id ?? null, purchase.seller_id ?? null, disputedCents, outcome.sellerShareCents, outcome.recoveredCents, outcome.state).run();
  return disputeRecoveryFor(db, purchase.purchase_id, disputeId);
}

// The idempotency key of one try at a put-back. The first try keeps the plain key; a later one carries how many tries Stripe has
// refused, because Stripe saves a refusal under a key for about a day (the rule of heldTransferKey, worker/lib/held-sales-transfer.js).
export function putBackKey(row) {
  const base = `dispute-put-back:${row.dispute_id}:${row.purchase_id}`;
  return row.put_back_attempts > 0 ? `${base}:${row.put_back_attempts}` : base;
}
const putBackGroup = (row) => `dispute-won-${row.dispute_id}-${row.purchase_id}`;

// After this many refusals a put-back is tried once an hour, on the cron runs in the first ten minutes of the hour (#5668's rule).
export const PUT_BACK_FAST_TRIES = 6;
export function putBackTryDue(attempts, now = Date.now()) {
  return attempts < PUT_BACK_FAST_TRIES || new Date(now).getUTCMinutes() < 10;
}

// Sends one row's money back. Returns the row's put_back_state afterwards. Throws only when Stripe could not be reached
// (or answered with something asking again can change): the caller decides whether that fails a webhook or waits for the cron.
async function sendPutBack(env, db, row) {
  if (row.put_back_state === 'sent' || row.put_back_state === 'none') return row.put_back_state;
  if (!(row.recovered_cents > 0)) {
    await db.prepare(`UPDATE dispute_recoveries SET put_back_state = 'none', updated_at = ${NOW} WHERE purchase_id = ? AND dispute_id = ? AND put_back_state IS NULL`).bind(row.purchase_id, row.dispute_id).run();
    return 'none';
  }
  const wait = async () => {
    await db.prepare(`UPDATE dispute_recoveries SET put_back_state = 'waiting', updated_at = ${NOW} WHERE purchase_id = ? AND dispute_id = ? AND (put_back_state IS NULL OR put_back_state = 'waiting')`).bind(row.purchase_id, row.dispute_id).run();
    return 'waiting';
  };
  const seller = row.seller_id
    ? await db.prepare('SELECT seller_id, user_id, stripe_account_id FROM sellers WHERE seller_id = ?').bind(row.seller_id).first()
    : null;
  // A seller with no account to pay, or one the platform has stopped, is not sent money by a rule: the row waits for a person
  // (the admin list of a later leaf shows it), as a held sale does.
  if (!seller?.stripe_account_id) return wait();
  const closed = await db.prepare('SELECT 1 AS closed FROM closed_sellers WHERE seller_id = ?').bind(seller.seller_id).first();
  if (closed || await isUserSuspended(db, seller.user_id)) return wait();

  const group = putBackGroup(row);
  const existing = await stripeRequest(env, 'GET', `transfers?transfer_group=${encodeURIComponent(group)}&limit=1`);
  let transfer = Array.isArray(existing?.data) ? existing.data[0] : null;
  if (!transfer) {
    try {
      transfer = await stripeRequest(env, 'POST', 'transfers', {
        amount: row.recovered_cents,
        currency: 'usd',
        destination: seller.stripe_account_id,
        transfer_group: group,
        metadata: { purchaseId: row.purchase_id, sellerId: seller.seller_id, disputeWon: row.dispute_id },
      }, putBackKey(row));
    } catch (err) {
      if (!isStripeRefusal(err)) throw err;
      // Stripe said no (the usual one: the platform's available balance is short). The next try uses the next key; the count
      // moves only from the value this try was made under, so two runs at once move it one step.
      console.error('dispute won: the seller could not be sent their money back yet; it is tried again', row.purchase_id, err.message);
      await db.prepare(
        `UPDATE dispute_recoveries SET put_back_state = 'waiting', put_back_attempts = put_back_attempts + 1, updated_at = ${NOW}
         WHERE purchase_id = ? AND dispute_id = ? AND put_back_attempts = ? AND (put_back_state IS NULL OR put_back_state = 'waiting')`,
      ).bind(row.purchase_id, row.dispute_id, row.put_back_attempts).run();
      return 'waiting';
    }
  }
  await db.prepare(
    `UPDATE dispute_recoveries SET put_back_state = 'sent', put_back_cents = ?, put_back_transfer_id = ?, updated_at = ${NOW}
     WHERE purchase_id = ? AND dispute_id = ? AND (put_back_state IS NULL OR put_back_state = 'waiting')`,
  ).bind(Number(transfer.amount) || row.recovered_cents, transfer.id, row.purchase_id, row.dispute_id).run();
  return 'sent';
}

// The win, for one order: what this dispute took from the seller goes back to them. Called BEFORE the order is restored in our
// records, so when Stripe cannot be reached this throws and the redelivered webhook does both. Returns the row, or null when
// nothing was ever taken for this dispute (the switch was off when it opened, or it never opened here).
export async function putBackForDispute(env, purchase, disputeId) {
  const db = env.DB;
  if (typeof disputeId !== 'string' || !disputeId) return null;
  const row = await disputeRecoveryFor(db, purchase.purchase_id, disputeId);
  if (!row) return null;
  await sendPutBack(env, db, row);
  return disputeRecoveryFor(db, purchase.purchase_id, disputeId);
}

// The cron: put-backs still waiting. One indexed read when there are none. Never throws for one row's sake.
export async function sweepDisputePutBacks(env, now = Date.now()) {
  const total = { waiting: 0, sent: 0 };
  if (!stripeConfigured(env)) return total;
  const db = env.DB;
  const { results } = await db.prepare("SELECT * FROM dispute_recoveries WHERE put_back_state = 'waiting' ORDER BY updated_at, purchase_id LIMIT 20").all();
  total.waiting = results.length;
  for (const row of results) {
    if (!putBackTryDue(Number(row.put_back_attempts) || 0, now)) continue;
    try {
      if (await sendPutBack(env, db, row) === 'sent') total.sent += 1;
    } catch (err) {
      console.error('dispute won: a put-back was not sent; it is tried again', row.purchase_id, err);
    }
  }
  return total;
}
