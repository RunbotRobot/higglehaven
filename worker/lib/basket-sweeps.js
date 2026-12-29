// #4615 (Basket 5/7, part of #4604, under #4394): the two sweeps that keep a paid basket from being lost, on the
// existing cron (worker/index.js scheduled()). Both only ever finish or close what Stripe already says, and both are
// idempotent, so a rerun, or a webhook arriving at the same moment, changes nothing twice.
//
//  1. Pending baskets. A basket order is `pending` from the moment its payment is created until a succeeded payment
//     has been recorded and every seller transferred. One left pending for a quarter of an hour is looked up at Stripe:
//     a payment that succeeded is finalized now (a lost webhook, or a Transfer that failed and was never retried); one
//     that is cancelled is closed; one nobody paid within a day is cancelled at Stripe and closed, so a stale payment
//     cannot be paid long after the prices it was made at. Money that moved is never cancelled: Stripe refuses to
//     cancel a succeeded payment, and that refusal leaves the order pending for the next run to finish.
//  2. Missing transfers. A paid basket's line whose seller's share has not been transferred (the seller had no payout
//     account when it was paid) is retried once the seller has one, the money having waited on the platform's balance;
//     the seller is told when it is finally sent. Until a Transfer exists the line is not eligible for payout and a
//     refund of it is a plain refund (#4614).
import { fireNotification } from './notifications.js';
import { finalizeBasketPaymentIntent, transferSellerShares } from './basket-checkout.js';
import { getBasketOrder, BANK_ORDER_WINDOW_MS } from './basket-orders.js';
import { recordBankPaymentStatus } from './bank-payments.js'; // #5140
import { failTabOfClosedOrder } from './tab-sweeps.js'; // #5135
import { settleEarningsOrder, paymentFromDebit } from './earnings-checkout.js'; // #5924
import { stripeConfigured, stripeRequest } from '../index.js';

export const BASKET_HEAL_AFTER_MS = 15 * 60 * 1000;
export const BASKET_CANCEL_AFTER_MS = 24 * 60 * 60 * 1000;
// #5140: a cart paid by bank whose bank account could not be verified at once waits on two small deposits. Cancelling it
// after a day would cancel every such payment before it could be finished, so a bank order is left until Stripe's own
// window has closed (the one figure, kept with the orders).
export const BASKET_BANK_CANCEL_AFTER_MS = BANK_ORDER_WINDOW_MS;
const BASKET_TRANSFER_RETRY_AFTER_MS = 10 * 60 * 1000;
const SWEEP_BATCH = 25;

// Payment states Stripe lets us cancel (a payment that is processing or has succeeded cannot be).
const CANCELLABLE = new Set(['requires_payment_method', 'requires_confirmation', 'requires_action']);

const iso = (ms) => new Date(ms).toISOString();

async function closeOrder(db, basketOrderId) {
  await db.prepare(`UPDATE basket_orders SET status = 'cancelled' WHERE basket_order_id = ? AND status = 'pending'`)
    .bind(basketOrderId).run();
  await failTabOfClosedOrder(db, basketOrderId); // #5135: an order made for a tab that is closed leaves the tab owed again, not charging for good
}

export async function sweepPendingBasketOrders(env, nowMs = Date.now()) {
  if (!stripeConfigured(env)) return { healed: 0, cancelled: 0 };
  const db = env.DB;
  const { results } = await db.prepare(`
    SELECT basket_order_id, payment_intent_id, created_at, payment_method, earnings_account_id, total_cents FROM basket_orders
    WHERE status = 'pending' AND created_at < ? ORDER BY created_at LIMIT ?
  `).bind(iso(nowMs - BASKET_HEAL_AFTER_MS), SWEEP_BATCH).all();
  let healed = 0;
  let cancelled = 0;
  for (const order of results) {
    const stale = Date.parse(order.created_at) < nowMs - (order.payment_method === 'bank' ? BASKET_BANK_CANCEL_AFTER_MS : BASKET_CANCEL_AFTER_MS);
    try {
      if (order.earnings_account_id) {
        // #5924: an order paid from earnings has no PaymentIntent. Its debit is looked up (never asked for again): found, the order is
        // finished; not found at this age, it is closed. Whatever the switch says now: an open order is always settled.
        const outcome = await settleEarningsOrder(env, order, nowMs);
        if (outcome === 'paid') healed += 1;
        if (outcome === 'closed') cancelled += 1;
        continue;
      }
      if (!order.payment_intent_id) {
        // The payment was never created (it failed before its id was attached): nothing to cancel anywhere.
        if (stale) { await closeOrder(db, order.basket_order_id); cancelled += 1; }
        continue;
      }
      const paymentIntent = await stripeRequest(env, 'GET', `payment_intents/${order.payment_intent_id}`);
      if (paymentIntent.status === 'succeeded') {
        await finalizeBasketPaymentIntent(env, paymentIntent);
        // #5140: a bank payment that was listed as on its way is closed and its buyer told, as the webhook would have (nothing for a card).
        await recordBankPaymentStatus(db, paymentIntent, 'succeeded').catch((err) => console.error('bank payment not recorded as arrived', paymentIntent.id, err));
        healed += 1;
      } else if (paymentIntent.status === 'canceled') {
        await closeOrder(db, order.basket_order_id);
        cancelled += 1;
      } else if (stale && CANCELLABLE.has(paymentIntent.status)) {
        await stripeRequest(env, 'POST', `payment_intents/${order.payment_intent_id}/cancel`, {}, `basket-cancel:${order.basket_order_id}`);
        await closeOrder(db, order.basket_order_id);
        cancelled += 1;
      }
    } catch (error) {
      // One basket's failure never stops the rest; it stays pending and the next run tries again.
      console.error('sweepPendingBasketOrders: basket left pending', order.basket_order_id, error?.message || error);
    }
  }
  return { healed, cancelled };
}

export async function retryMissingBasketTransfers(env, nowMs = Date.now()) {
  if (!stripeConfigured(env)) return { retried: 0 };
  const db = env.DB;
  const { results } = await db.prepare(`
    SELECT DISTINCT p.basket_order_id
    FROM purchases p
    JOIN basket_orders o ON o.basket_order_id = p.basket_order_id AND o.status = 'paid'
    JOIN sellers s ON s.seller_id = p.seller_id AND s.stripe_account_id IS NOT NULL
    WHERE p.basket_order_id IS NOT NULL AND p.stripe_transfer_id IS NULL AND p.refunded_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM held_seller_shares h WHERE h.purchase_id = p.purchase_id) -- #5272: a held line is paid by the late Transfer, never from here
      AND p.created_at < ?
    LIMIT ?
  `).bind(iso(nowMs - BASKET_TRANSFER_RETRY_AFTER_MS), SWEEP_BATCH).all();
  let retried = 0;
  for (const { basket_order_id: basketOrderId } of results) {
    try {
      const found = await getBasketOrder(env, basketOrderId);
      if (!found?.order.payment_intent_id) continue;
      const stuck = await db.prepare(`
        SELECT p.purchase_id, p.seller_id FROM purchases p JOIN sellers s ON s.seller_id = p.seller_id AND s.stripe_account_id IS NOT NULL
        WHERE p.basket_order_id = ? AND p.stripe_transfer_id IS NULL AND p.refunded_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM held_seller_shares h WHERE h.purchase_id = p.purchase_id)
      `).bind(basketOrderId).all();
      // #5924: an order paid from earnings is paid by a debit, not a PaymentIntent; its Transfers come from the platform's balance.
      const paymentIntent = found.order.earnings_account_id
        ? paymentFromDebit({ id: found.order.payment_intent_id, amount: found.order.total_cents, metadata: { basketOrderId } })
        : await stripeRequest(env, 'GET', `payment_intents/${found.order.payment_intent_id}`);
      const transferError = await transferSellerShares(env, found.order, paymentIntent); // #4703: returns the first failure after trying every seller
      // Tell each seller whose stuck line now has its Transfer, once: after this the line is no longer missing it. A
      // line that was refunded instead (its seller was suspended or closed in the meantime) is not "sent", so it
      // does not count.
      const stuckIds = stuck.results.map((r) => r.purchase_id);
      const sent = stuckIds.length
        ? await db.prepare(`SELECT DISTINCT seller_id FROM purchases WHERE purchase_id IN (${stuckIds.map(() => '?').join(',')}) AND stripe_transfer_id IS NOT NULL`).bind(...stuckIds).all()
        : { results: [] };
      for (const { seller_id: sellerId } of sent.results) {
        const target = await db.prepare(
          'SELECT b.builder_id FROM sellers s JOIN builders b ON b.user_id = s.user_id WHERE s.seller_id = ?',
        ).bind(sellerId).first();
        if (target?.builder_id) {
          await fireNotification(db, target.builder_id, 'The payment for one of your sales has now been sent to your payout account.', null, 'orders'); // #4498
        }
      }
      if (transferError) throw transferError; // left for the next run, after the sellers that were paid have been told
      retried += 1;
    } catch (error) {
      console.error('retryMissingBasketTransfers: left for the next run', basketOrderId, error?.message || error);
    }
  }
  return { retried };
}

export async function sweepBaskets(env, nowMs = Date.now()) {
  const pending = await sweepPendingBasketOrders(env, nowMs);
  const transfers = await retryMissingBasketTransfers(env, nowMs);
  return { ...pending, ...transfers };
}
