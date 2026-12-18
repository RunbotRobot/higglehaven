// #5140 (part of #5126): the sweep that keeps a bank payment from being left "on its way" for good, on the existing cron
// (worker/index.js scheduled()).
//
// A bank payment ends days after the shopper has left, and the only thing that says how is a Stripe webhook. A card payment
// has the buyer's own finalize call as well; a bank payment does not. So a waiting row that has heard nothing for a while is
// looked up at Stripe, and whatever Stripe says is applied through the same functions the webhooks use:
//   succeeded: the order is made now (one product or a cart), the row is closed and the buyer told;
//   still processing: left alone;
//   anything else (the debit did not go through, or the payment was cancelled): the row is closed as failed, a cart's
//     products go back in the cart, and the buyer is told they were not charged.
// Every step is idempotent, so a webhook arriving at the same moment, or a rerun, changes nothing twice.
import { recordBankPaymentStatus, markBankPaymentCancelled, releaseStockHolds, expireStockHolds } from './bank-payments.js';
import { endEarlyUse } from './bank-early-use.js';
import { adminActionLogStatement } from './admin-log.js';
import { BANK_ORDER_WINDOW_MS } from './basket-orders.js';
import { finalizeSucceededPaymentIntent } from './purchase-creation.js';
import { stripeConfigured, stripeRequest } from '../index.js';

// How long a waiting row is left before Stripe is asked. A bank payment normally takes days and its webhooks normally
// arrive, so this is a backstop and not a poll.
export const BANK_PAYMENT_RECHECK_AFTER_MS = 6 * 60 * 60 * 1000;
// #5140 (migration 0280): a `started` row is a one-product bank payment that was made and never heard of again. Most are a
// sheet somebody closed, so they are asked about less often: once they have been quiet for a day.
export const BANK_PAYMENT_STARTED_RECHECK_AFTER_MS = 24 * 60 * 60 * 1000;
const SWEEP_BATCH = 25;
// #5141: how long a stock hold is kept for a payment that has not ended. A bank debit ends within four business days; two
// weeks is past any run of holidays, so a hold this old is a payment that cannot be read, not one still on its way.
export const BANK_STOCK_HOLD_EXPIRES_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

export async function sweepWaitingBankPayments(env, nowMs = Date.now()) {
  if (!stripeConfigured(env)) return { arrived: 0, failed: 0, waiting: 0, cancelled: 0 };
  const db = env.DB;
  const { results } = await db.prepare(`
    SELECT payment_intent_id FROM bank_payments WHERE status = 'processing' AND updated_at < ? ORDER BY updated_at LIMIT ?
  `).bind(new Date(nowMs - BANK_PAYMENT_RECHECK_AFTER_MS).toISOString(), SWEEP_BATCH).all();
  const counts = { arrived: 0, failed: 0, waiting: 0, cancelled: 0 };
  // A failure found here is dated one second before this run began, which is before any of its reads of Stripe. A retry of
  // the debit that starts after a read sends an "on its way" event with a later time, which therefore still applies; dated
  // with the time of writing, the failure could be the newer of the two and the retry would be dropped (and on a tie in the
  // same second the ending wins, hence the second taken off). The row has been quiet for hours, so this is still newer than
  // the event that put it on its way.
  const failedAtS = Math.floor(nowMs / 1000) - 1;
  for (const { payment_intent_id: paymentIntentId } of results) {
    try {
      const paymentIntent = await stripeRequest(env, 'GET', `payment_intents/${encodeURIComponent(paymentIntentId)}`);
      if (paymentIntent.status === 'succeeded') {
        await finalizeSucceededPaymentIntent(env, paymentIntent); // makes the order and closes the row
        counts.arrived += 1;
      } else if (paymentIntent.status === 'processing') {
        // Looked at: moved to the back of the queue, so a long list of waiting payments is worked through in turn.
        await db.prepare(`UPDATE bank_payments SET updated_at = ? WHERE payment_intent_id = ? AND status = 'processing'`)
          .bind(new Date(nowMs).toISOString(), paymentIntentId).run();
        counts.waiting += 1;
      } else {
        const written = await recordBankPaymentStatus(db, paymentIntent, 'failed', failedAtS);
        if (written?.changed) {
          counts.failed += 1;
        } else {
          // Not applied: the row has heard something newer than this run (or is no longer waiting). It goes to the back of
          // the queue like one still on its way, and is judged again when it has been quiet as long again.
          await db.prepare(`UPDATE bank_payments SET updated_at = ? WHERE payment_intent_id = ? AND status = 'processing'`)
            .bind(new Date(nowMs).toISOString(), paymentIntentId).run();
          counts.waiting += 1;
        }
      }
    } catch (error) {
      // One payment's failure never stops the rest. It stays waiting and goes to the back of the queue, so a payment that
      // keeps failing to be read cannot hold up the others; it is tried again after the same wait.
      console.error('sweepWaitingBankPayments: left waiting', paymentIntentId, error?.message || error);
      await db.prepare(`UPDATE bank_payments SET updated_at = ? WHERE payment_intent_id = ? AND status = 'processing'`)
        .bind(new Date(nowMs).toISOString(), paymentIntentId).run().catch(() => {});
    }
  }
  await sweepStartedBankPayments(env, nowMs, counts);
  return counts;
}

// The `started` rows: one-product bank payments made and never heard of again. Read at Stripe once quiet for a day:
//   succeeded or on its way (every event about it was lost): the order is made, or it is listed as on its way;
//   cancelled at Stripe: recorded as cancelled;
//   still unfinished and older than the eleven days a bank payment is kept (Stripe's own window for confirming a bank
//     account has closed): cancelled at Stripe and recorded as cancelled, so its client secret is dead;
//   still unfinished and younger: left, and asked about again after another quiet day.
// Nobody is told about a cancellation: nothing was on its way and nothing was paid.
async function sweepStartedBankPayments(env, nowMs, counts) {
  const db = env.DB;
  const { results } = await db.prepare(`
    SELECT payment_intent_id, created_at FROM bank_payments WHERE status = 'started' AND updated_at < ? ORDER BY updated_at LIMIT ?
  `).bind(new Date(nowMs - BANK_PAYMENT_STARTED_RECHECK_AFTER_MS).toISOString(), SWEEP_BATCH).all();
  const touch = (paymentIntentId) => db.prepare(`UPDATE bank_payments SET updated_at = ? WHERE payment_intent_id = ? AND status = 'started'`)
    .bind(new Date(nowMs).toISOString(), paymentIntentId).run();
  for (const { payment_intent_id: paymentIntentId, created_at: createdAt } of results) {
    try {
      const intentPath = `payment_intents/${encodeURIComponent(paymentIntentId)}`;
      const paymentIntent = await stripeRequest(env, 'GET', intentPath);
      if (paymentIntent.status === 'succeeded') {
        await finalizeSucceededPaymentIntent(env, paymentIntent);
        counts.arrived += 1;
      } else if (paymentIntent.status === 'processing') {
        await recordBankPaymentStatus(db, paymentIntent, 'processing'); // dated 0: any event that does arrive still applies
        counts.waiting += 1;
      } else if (paymentIntent.status === 'canceled') {
        await markBankPaymentCancelled(db, paymentIntentId);
        counts.cancelled += 1;
      } else if (Date.parse(createdAt) < nowMs - BANK_ORDER_WINDOW_MS) {
        await stripeRequest(env, 'POST', `${intentPath}/cancel`, {}, `unfinished:${paymentIntentId}`);
        await markBankPaymentCancelled(db, paymentIntentId);
        counts.cancelled += 1;
      } else {
        await touch(paymentIntentId);
      }
    } catch (error) {
      console.error('sweepStartedBankPayments: left as it was', paymentIntentId, error?.message || error);
      await touch(paymentIntentId).catch(() => {});
    }
  }
}

// #5141: what a bank payment left behind. Each ending of a payment gives back its stock hold and closes its early use
// (worker/lib/bank-payments.js), but the caller of an arrival logs a step that throws and carries on, and a payment that
// can never be read never ends at all. So, on the same cron and with no call to Stripe:
//   a payment that has ended and still has a hold, or an open early grant: the ending's own two steps are run again (they
//     keep their own records, so this gives nothing back twice and takes nothing an order backs);
//   a hold older than two weeks whose payment has not ended (or has no record left): what it holds goes back on sale and
//     one admin-log row says so. The payment itself is left as it is: if it does arrive, its order takes its quantity from
//     stock as a card payment's would. Early use is NOT expired this way: the payment has not failed, and taking a product
//     from someone whose money may yet arrive is the worse mistake.
export async function sweepBankPaymentLeftovers(env, nowMs = Date.now()) {
  const db = env.DB;
  const counts = { holdsReleased: 0, grantsEnded: 0, holdsExpired: 0 };
  const ended = "b.status IN ('succeeded', 'failed', 'cancelled')";
  const heldByEnded = await db.prepare(`
    SELECT DISTINCT h.payment_intent_id FROM bank_stock_holds h JOIN bank_payments b ON b.payment_intent_id = h.payment_intent_id WHERE ${ended} LIMIT ?
  `).bind(SWEEP_BATCH).all();
  for (const { payment_intent_id: paymentIntentId } of heldByEnded.results) {
    try {
      await releaseStockHolds(db, paymentIntentId, { onlyIfEnded: true });
      counts.holdsReleased += 1;
    } catch (error) {
      console.error('sweepBankPaymentLeftovers: hold left', paymentIntentId, error?.message || error);
    }
  }
  const openForEnded = await db.prepare(`
    SELECT DISTINCT g.payment_intent_id FROM bank_early_grants g JOIN bank_payments b ON b.payment_intent_id = g.payment_intent_id
    WHERE g.ended_at IS NULL AND g.applied = 1 AND ${ended} LIMIT ?
  `).bind(SWEEP_BATCH).all();
  for (const { payment_intent_id: paymentIntentId } of openForEnded.results) {
    try {
      await endEarlyUse(db, paymentIntentId);
      counts.grantsEnded += 1;
    } catch (error) {
      console.error('sweepBankPaymentLeftovers: early use left open', paymentIntentId, error?.message || error);
    }
  }
  const madeBefore = new Date(nowMs - BANK_STOCK_HOLD_EXPIRES_AFTER_MS).toISOString();
  const stale = await db.prepare(`
    SELECT DISTINCT payment_intent_id FROM bank_stock_holds WHERE applied = 1 AND quantity > 0 AND created_at < ? LIMIT ?
  `).bind(madeBefore, SWEEP_BATCH).all();
  for (const { payment_intent_id: paymentIntentId } of stale.results) {
    try {
      const units = await expireStockHolds(db, paymentIntentId, madeBefore);
      if (units > 0) {
        counts.holdsExpired += 1;
        // For a person: a bank payment has been unreadable for two weeks. Not fatal to the sweep if it cannot be written.
        await adminActionLogStatement(db, null, 'bank_stock_hold_expired', 'payment', paymentIntentId, { unitsBackOnSale: units }).run()
          .catch((error) => console.error('sweepBankPaymentLeftovers: expiry not logged', paymentIntentId, error?.message || error));
      }
    } catch (error) {
      console.error('sweepBankPaymentLeftovers: hold not expired', paymentIntentId, error?.message || error);
    }
  }
  return counts;
}
