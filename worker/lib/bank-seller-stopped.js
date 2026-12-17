// #5141 (part of #5126): one product paid by bank whose seller was stopped while the payment was on its way.
//
// A card payment is over in seconds, and the seller is checked when it starts (handleInstancePurchase), so the window in
// which a seller can be suspended or closed with a payment in flight is as good as nothing, and finalize does not look again
// (see the #2985 note in worker/lib/purchase-creation.js). A bank payment is on its way for up to four business days. When it
// arrives Stripe has already sent the seller the money (a destination charge transfers by itself), and without this the sale
// would simply complete: a digital product delivered and a stopped seller paid. "Nothing that isn't actively for sale" covers
// purchases already in flight, and a cart already refunds such a line whole when its payment arrives (#4616,
// transferSellerShares). This is the same rule for one product.
//
// So, once the order has been written by the usual finalize (it is the record that the payment arrived): if the seller is
// suspended, closed or gone, the whole charge goes back to the buyer with the seller's transfer reversed and the application
// fee handed back, so the seller is out exactly what they were sent, the platform keeps nothing, and any sales tax returns
// with the rest; the order is marked refunded and the usual reversal runs (the builder's share taken back, a digital
// product taken out of what the buyer owns, both sides told). A full refund is the one case where Stripe's own
// proportional `reverse_transfer` and `refund_application_fee` move exactly the right amounts, tax included.
//
// It runs once, right after the order is first written, and never on a later delivery of the same event: a seller stopped a
// month after a sale must not have that sale refunded by a late webhook. If Stripe will not make the refund the order is
// left standing exactly as it would have stood without this (the owner's Refund open orders covers a physical one), and the
// failure is logged for a person; nothing is half-done, because the mark is taken back.
import { stripeRequest } from '../index.js';
import { isUserSuspended } from './account-moderation.js';
import { clawBackPurchaseCommission } from './purchase-lifecycle.js';
import { adminActionLogStatement } from './admin-log.js';

// Never the word suspended, and no reason beyond what the buyer needs (#4823).
export const SELLER_STOPPED_BUYER_REASON = 'It was refunded because the seller could not complete the sale.';

async function sellerStopped(db, sellerId) {
  const seller = await db.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(sellerId).first();
  if (!seller) return true;
  if (await db.prepare('SELECT 1 AS closed FROM closed_sellers WHERE seller_id = ?').bind(sellerId).first()) return true;
  return isUserSuspended(db, seller.user_id);
}

// `paymentIntentId`: the one-product bank payment whose order was just written. Returns true when the order was refunded.
export async function refundBankOrderIfSellerStopped(env, paymentIntentId) {
  const db = env.DB;
  const purchase = await db.prepare('SELECT * FROM purchases WHERE payment_intent_id = ? AND basket_order_id IS NULL').bind(paymentIntentId).first();
  if (!purchase || purchase.payment_method !== 'bank' || !purchase.seller_id || purchase.refunded_at || purchase.paid_out_at) return false;
  if (!(await sellerStopped(db, purchase.seller_id))) return false;
  const guard = await db.prepare(
    `UPDATE purchases SET refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), refunded_amount_cents = ?
     WHERE purchase_id = ? AND refunded_at IS NULL AND paid_out_at IS NULL`,
  ).bind(purchase.total_cents, purchase.purchase_id).run();
  if (guard.meta.changes === 0) return false;
  const wholeCents = purchase.total_cents + (purchase.tax_cents || 0); // a bank payment carries no card charge
  try {
    await stripeRequest(env, 'POST', 'refunds', {
      payment_intent: purchase.payment_intent_id,
      amount: wholeCents,
      reverse_transfer: true,
      refund_application_fee: true,
    }, `refund-seller-stopped:${purchase.purchase_id}`);
  } catch (err) {
    await db.prepare('UPDATE purchases SET refunded_at = NULL, refunded_amount_cents = 0 WHERE purchase_id = ?').bind(purchase.purchase_id).run();
    throw err;
  }
  try {
    await clawBackPurchaseCommission(db, purchase, purchase.product_name || 'A product', { buyerRefundCents: wholeCents, buyerReason: SELLER_STOPPED_BUYER_REASON });
  } catch (err) {
    // The money has gone back and the order is marked refunded (so it can never be refunded twice), but the rest of the
    // reversal did not finish: the builder may still hold their share, the buyer may still own a digital product, and
    // neither may have been told. Nothing retries it (a later delivery finds the order and stops), so it is written where the
    // owner reads, not only in a log line (second read of #5431). A row no admin made, like the cron's own.
    console.error('bank payment refunded for a stopped seller, but the reversal after it did not finish; a person must look', purchase.purchase_id, err);
    await adminActionLogStatement(db, null, 'bank_seller_stopped_reversal_unfinished', 'purchase', purchase.purchase_id, {
      refundedCents: wholeCents, sellerId: purchase.seller_id, error: String(err?.message || err).slice(0, 200),
    }).run().catch((logErr) => console.error('could not log an unfinished reversal', purchase.purchase_id, logErr));
  }
  return true;
}
