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
import { recordBankPaymentStatus } from './bank-payments.js';
import { finalizeSucceededPaymentIntent } from './purchase-creation.js';
import { stripeConfigured, stripeRequest } from '../index.js';

// How long a waiting row is left before Stripe is asked. A bank payment normally takes days and its webhooks normally
// arrive, so this is a backstop and not a poll.
export const BANK_PAYMENT_RECHECK_AFTER_MS = 6 * 60 * 60 * 1000;
const SWEEP_BATCH = 25;

export async function sweepWaitingBankPayments(env, nowMs = Date.now()) {
  if (!stripeConfigured(env)) return { arrived: 0, failed: 0, waiting: 0 };
  const db = env.DB;
  const { results } = await db.prepare(`
    SELECT payment_intent_id FROM bank_payments WHERE status = 'processing' AND updated_at < ? ORDER BY updated_at LIMIT ?
  `).bind(new Date(nowMs - BANK_PAYMENT_RECHECK_AFTER_MS).toISOString(), SWEEP_BATCH).all();
  const counts = { arrived: 0, failed: 0, waiting: 0 };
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
  return counts;
}
