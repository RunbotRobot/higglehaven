// #5921 leaf 5 (design on the issue by higglehaven10): what a payout may send, so that a card dispute cannot find the platform holding money a seller already took out.
//
// With the manual schedule on (#5910) a seller's share sits in their own connected balance until a payout sends it, so the platform's exposure on a
// disputed card sale is whatever has already LEFT that balance. Two rules on how much one payout may send, both behind DISPUTE_COST_TO_SELLER_ENABLED (off):
//
//   1. The delay. A payout never sends the seller's share of their card sales younger than DISPUTE_PAYOUT_DELAY_DAYS: card disputes are raised within days of a
//      sale and the seller is paid at the sale, so those days are held in the balance, where a reversal always lands and nothing is lost but the processing fee.
//      A sale paid by bank is not held (a returned bank payment is recovered by its own path, #5141); a sale already refunded is not held (its money went back).
//   2. The new-seller cap. A seller whose first sale is younger than NEW_SELLER_DAYS is sent at most NEW_SELLER_PAYOUT_CAP_CENTS in one payout, the rest waits
//      for the next run: the most a brand-new seller can have drawn out before a first dispute lands is bounded in dollars.
//
// Pure arithmetic in `sendableAfterGuards`, one read per seller in `payoutSendable`, no new table. Built for today's size: the held figure reads the seller's
// card sales of the last DISPUTE_PAYOUT_DELAY_DAYS days (at most HELD_SALES_LOOKED_AT of them, newest first, past that the whole balance is held, so over-holding is the error).
import { disputeCostToSellerEnabled } from './dispute-recovery.js';
import { purchaseSellerShareCents, PHYSICAL_GOOD_HOLD_DAYS } from './seller-payouts-tax.js';

export const DISPUTE_PAYOUT_DELAY_DAYS = 14;
export const NEW_SELLER_DAYS = 30;
export const NEW_SELLER_PAYOUT_CAP_CENTS = 20000;
const HELD_SALES_LOOKED_AT = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

// Pure. `availableCents` is the seller's balance, `heldCents` what the delay keeps back, `newSeller` whether the cap applies.
export function sendableAfterGuards({ availableCents, heldCents = 0, newSeller = false }) {
  const held = Math.max(Number(heldCents) || 0, 0);
  const afterDelay = Math.max(Math.floor(availableCents) - held, 0);
  const capped = newSeller && afterDelay > NEW_SELLER_PAYOUT_CAP_CENTS;
  return {
    sendableCents: capped ? NEW_SELLER_PAYOUT_CAP_CENTS : afterDelay,
    heldCents: Math.min(held, Math.max(Math.floor(availableCents), 0)),
    cappedCents: capped ? afterDelay - NEW_SELLER_PAYOUT_CAP_CENTS : 0,
    newSeller,
  };
}

// What this seller's payout may send out of `availableCents` right now. Two holds read the seller's orders in ONE query, so an order that both holds claim is counted once:
//   - delivery (#6006, the owner-confirmed #454 rule; always, since every caller runs behind the payout rule's own switch): the share of a physical order not yet delivery-confirmed
//     and not shipped PHYSICAL_GOOD_HOLD_DAYS ago stays in the balance, whatever the method. With the payout rule off nobody reads this.
//   - dispute (#5921, only with DISPUTE_COST_TO_SELLER_ENABLED): card sales younger than the delay, and the new-seller cap.
// With both off the balance is unchanged.
export async function payoutSendable(env, db, sellerId, availableCents, now = Date.now()) {
  const disputeOn = disputeCostToSellerEnabled(env);
  const sinceDispute = new Date(now - DISPUTE_PAYOUT_DELAY_DAYS * DAY_MS).toISOString();
  const shippedCut = new Date(now - PHYSICAL_GOOD_HOLD_DAYS * DAY_MS).toISOString();
  // by_delivery: the delivery hold claims the order (it wins when both do, so the dollars are named once).
  const { results } = await db.prepare(`
    SELECT total_cents, commission_cents, refunded_amount_cents, by_delivery FROM (
      SELECT total_cents, commission_cents, refunded_amount_cents, created_at,
        (is_digital_good = 0 AND (payment_intent_id IS NOT NULL OR tab_id IS NOT NULL) AND paid_out_at IS NULL AND delivery_confirmed_at IS NULL
          AND (shipped_at IS NULL OR shipped_at > ?)) AS by_delivery,
        (? = 1 AND payment_method = 'card' AND created_at >= ?) AS by_dispute
      FROM purchases WHERE seller_id = ? AND refunded_at IS NULL
        -- #6006: a sale still held for payout set-up (#5272) has put nothing in the seller's balance, so there is nothing of it to hold back.
        AND NOT EXISTS (SELECT 1 FROM held_seller_shares h WHERE h.purchase_id = purchases.purchase_id AND h.state = 'held')
    ) WHERE by_delivery = 1 OR by_dispute = 1
    ORDER BY created_at DESC LIMIT ${HELD_SALES_LOOKED_AT}
  `).bind(shippedCut, disputeOn ? 1 : 0, sinceDispute, sellerId).all();
  // Past the look-at limit the rest cannot be counted, so the whole balance is held: over-holding is the safe error.
  const overLimit = results.length >= HELD_SALES_LOOKED_AT;
  let deliveryHeldCents = 0;
  let disputeHeldCents = 0;
  for (const row of results) {
    const share = Math.max(purchaseSellerShareCents(row), 0);
    if (row.by_delivery) deliveryHeldCents += share; else disputeHeldCents += share;
  }
  const heldCents = overLimit ? Math.max(Math.floor(availableCents), 0) : deliveryHeldCents + disputeHeldCents;
  let newSeller = false;
  if (disputeOn) {
    // The first sale that carried money: a free order (total 0) does not start the clock, or a seller could age out of the cap by taking their own free product.
    const first = await db.prepare('SELECT MIN(created_at) AS first_at FROM purchases WHERE seller_id = ? AND total_cents > 0').bind(sellerId).first();
    // A seller with no paid sale on record at all is new: whatever is in their balance did not come from a sale a dispute could reach, but the cap costs nothing there.
    newSeller = !first?.first_at || Date.parse(first.first_at) > now - NEW_SELLER_DAYS * DAY_MS;
  }
  // `guarded` means the DISPUTE rule applied; the figure can be lower for the delivery hold alone, so do not read it as "nothing was held".
  return { ...sendableAfterGuards({ availableCents, heldCents, newSeller }), deliveryHeldCents, disputeHeldCents, guarded: disputeOn };
}
