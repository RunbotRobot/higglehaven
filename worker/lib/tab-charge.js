// #5135 (tab, settlement 2/3): collect a tab from the saved card, off-session, together with the one product that brings it to the card minimum.
// The order is the ordinary cart order made by startTabSettlement; this makes its one PaymentIntent on the shopper's own tab Customer and saved
// card and, when Stripe says it succeeded, runs the ordinary cart finalize, which writes the purchases, pays the sellers and credits the builders
// (money moves only from collected funds), and settles the tab. A refusal by the card (or a payment that needs the shopper) leaves the tab `failed`
// and the order cancelled: nothing is owned from the tab's lines that was not already granted, and no seller or builder is paid. Not wired to a
// route yet; its callers sit behind TAB_PURCHASES_ENABLED (off).
import { stripeRequest } from '../index.js';
import { HttpError } from './http.js';
import { startTabSettlement } from './tab-settle.js';
import { attachBasketPaymentIntent, cancelPendingBasketOrder } from './basket-orders.js';
import { finalizeBasketPaymentIntent } from './basket-checkout.js';

// Only these answers from Stripe mean "no, and asking again will not change it" (a declined card, a missing object). A 409 (the same idempotency key
// still in flight), a 429, a 5xx or anything else may mean the charge goes through, so it is re-thrown and the tab and its order are left as they are.
const isRefusal = (err) => err instanceof HttpError && [400, 402, 404].includes(err.providerStatus);

// Returns { paid: true, basketOrderId } | { paid: false, reason } . `reason`: no_card | no_tab | no_lines | below_minimum | tab_busy | card_declined | needs_action | processing (still being made by the card network: the tab stays charging for the sweep).
// `resume` is for the sweep that retries a tab left `charging` (a lost answer): without it a second caller on a tab already charging is `tab_busy`, so a double
// tap cannot make two attempts at one order.
// The PaymentIntent is made first, unconfirmed, and its id is attached to the order BEFORE it is confirmed, so a webhook that arrives early matches its order,
// and a retry (even after Stripe's idempotency window) reads the order's own PaymentIntent instead of making a second one.
export async function chargeTab(env, { userId, buyerBuilderId = null, tabId, extraLines = [], resume = false }) {
  const db = env.DB;
  // The card is checked BEFORE anything changes, so a refusal here leaves the tab exactly as it was.
  const card = await db.prepare('SELECT stripe_customer_id, payment_method_id FROM tab_cards WHERE user_id = ? AND agreed_at IS NOT NULL AND confirmed_at IS NOT NULL AND payment_method_id IS NOT NULL').bind(userId).first();
  if (!card) return { paid: false, reason: 'no_card' };
  const started = await startTabSettlement(env, { userId, buyerBuilderId, tabId, extraLines, resume });
  if (started.refused) return { paid: false, reason: started.refused };
  const { basketOrderId, totalCents } = started;
  let paymentIntent = null;
  const fail = async (reason) => {
    // A payment that did not succeed is cancelled at Stripe too, so it cannot complete later against an order that is no longer pending.
    // If Stripe refuses the cancel, the payment may have gone through after all: read it again before giving up on it. A payment that
    // succeeded is finalized (nothing is lost, nothing is charged twice); one still processing is left alone, the tab staying `charging`
    // with its order for the sweep to resume.
    if (paymentIntent?.id && paymentIntent.status !== 'succeeded') {
      try {
        await stripeRequest(env, 'POST', `payment_intents/${encodeURIComponent(paymentIntent.id)}/cancel`, {}, `tab-cancel:${basketOrderId}`);
      } catch (cancelError) {
        console.error('tab: could not cancel the payment, reading it again', basketOrderId, cancelError);
        const reread = await stripeRequest(env, 'GET', `payment_intents/${encodeURIComponent(paymentIntent.id)}`);
        if (reread.status === 'succeeded') {
          await finalizeBasketPaymentIntent(env, reread, { answeringBuyer: true });
          return { paid: true, basketOrderId };
        }
        if (reread.status === 'processing') return { paid: false, reason: 'processing' };
        if (reread.status !== 'canceled') throw cancelError;
      }
    }
    await cancelPendingBasketOrder(env, basketOrderId);
    await db.prepare("UPDATE purchase_tabs SET state = 'failed', basket_order_id = NULL WHERE tab_id = ? AND state = 'charging'").bind(tabId).run();
    return { paid: false, reason };
  };
  try {
    const attached = await db.prepare('SELECT payment_intent_id FROM basket_orders WHERE basket_order_id = ?').bind(basketOrderId).first();
    if (attached?.payment_intent_id) {
      paymentIntent = await stripeRequest(env, 'GET', `payment_intents/${encodeURIComponent(attached.payment_intent_id)}`);
    } else {
      paymentIntent = await stripeRequest(env, 'POST', 'payment_intents', {
        amount: totalCents,
        currency: 'usd',
        customer: card.stripe_customer_id,
        payment_method: card.payment_method_id,
        off_session: true,
        confirm: false,
        transfer_group: basketOrderId,
        metadata: { basketOrderId, tabId },
      }, `tab-create:${basketOrderId}`);
      await attachBasketPaymentIntent(env, basketOrderId, paymentIntent.id);
    }
    if (paymentIntent.status === 'canceled') return fail('needs_action');
    if (paymentIntent.status !== 'succeeded') {
      paymentIntent = await stripeRequest(env, 'POST', `payment_intents/${encodeURIComponent(paymentIntent.id)}/confirm`, {
        payment_method: card.payment_method_id,
        off_session: true,
      }, `tab-confirm:${basketOrderId}`);
    }
  } catch (error) {
    if (isRefusal(error)) return fail('card_declined');
    throw error;
  }
  if (paymentIntent.status !== 'succeeded') return fail('needs_action');
  await finalizeBasketPaymentIntent(env, paymentIntent, { answeringBuyer: true });
  return { paid: true, basketOrderId };
}
