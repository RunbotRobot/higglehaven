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
import { checkRateLimit } from './rate-limit.js';
import { adminActionLogStatement } from './admin-log.js';

// How many times a window a failed tab's card is tried again (a first charge on an open tab is not counted: it is one try).
const TAB_RETRY_RATE_LIMIT_MAX = 3;

// Only these answers from Stripe mean "no, and asking again will not change it" (a declined card, a missing object). A 409 (the same idempotency key
// still in flight), a 429, a 5xx or anything else may mean the charge goes through, so it is re-thrown and the tab and its order are left as they are.
const isRefusal = (err) => err instanceof HttpError && [400, 402, 404].includes(err.providerStatus);

// #5608 ("A provider's words never reach a person, and our own shortfall is said as ours"): a 402 is the card. A 400 or 404 whose error Stripe types as
// anything but `card_error` (an invalid request, a missing object, an idempotency clash) is a request of ours it did not accept: no card refused, so the
// shopper is not told their card failed and the tab is not marked failed. An answer with no type at all stays what it was (a refusal read as the card's).
const isOurRejection = (err) => err.providerStatus !== 402 && typeof err.providerType === 'string' && err.providerType !== 'card_error';

// Returns { paid: true, basketOrderId } | { paid: false, reason } . `reason`: no_card | no_tab | no_lines | below_minimum | tab_busy | card_declined | needs_action | provider_rejected (a request of ours Stripe rejected: nothing charged, the tab as it was) | processing (still being made by the card network: the tab stays charging for the sweep).
// `resume` is for the sweep that retries a tab left `charging` (a lost answer): without it a second caller on a tab already charging is `tab_busy`, so a double
// tap cannot make two attempts at one order.
// The PaymentIntent is made first, unconfirmed, and its id is attached to the order BEFORE it is confirmed, so a webhook that arrives early matches its order,
// and a retry (even after Stripe's idempotency window) reads the order's own PaymentIntent instead of making a second one.
export async function chargeTab(env, { userId, buyerBuilderId = null, tabId, extraLines = [], resume = false }) {
  const db = env.DB;
  // The card is checked BEFORE anything changes, so a refusal here leaves the tab exactly as it was.
  const card = await db.prepare('SELECT stripe_customer_id, payment_method_id FROM tab_cards WHERE user_id = ? AND agreed_at IS NOT NULL AND confirmed_at IS NOT NULL AND payment_method_id IS NOT NULL').bind(userId).first();
  if (!card) return { paid: false, reason: 'no_card' };
  // A tab whose card already refused is tried again only a few times a window, so repeated declines do not pile up on one card. The slot is taken after the
  // card check (a refusal that makes no charge, no saved card, does not spend one) and not by the sweep, which resumes an attempt already counted.
  let priorState = 'open';
  let tookRetrySlot = false;
  if (!resume) {
    const row = await db.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ? AND user_id = ?').bind(tabId, userId).first();
    if (row?.state === 'failed') {
      await checkRateLimit(db, `tab-retry:${userId}`, TAB_RETRY_RATE_LIMIT_MAX);
      priorState = 'failed';
      tookRetrySlot = true;
    }
  }
  const started = await startTabSettlement(env, { userId, buyerBuilderId, tabId, extraLines, resume });
  if (started.refused) return { paid: false, reason: started.refused };
  const { basketOrderId, totalCents } = started;
  let paymentIntent = null;
  const fail = async (reason, restoreTo = 'failed') => {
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
    await db.prepare("UPDATE purchase_tabs SET state = ?, basket_order_id = NULL WHERE tab_id = ? AND state = 'charging'").bind(restoreTo, tabId).run();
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
        // A tab is collected from a card and nothing else, so no way of paying that would send the shopper somewhere is ever offered for it.
        'payment_method_types[]': 'card',
        // No `off_session` here: Stripe takes it only together with confirm=true and refuses the request otherwise, which the first run against
        // its test mode showed (every tab charge was refused before any payment existed, and read to the shopper as their card refusing). The
        // payment is made unconfirmed on purpose (its id is attached to the order before anything can succeed), and the confirm below says it.
        confirm: false,
        transfer_group: basketOrderId,
        metadata: { basketOrderId, tabId },
      }, `tab-create:${basketOrderId}`);
      await attachBasketPaymentIntent(env, basketOrderId, paymentIntent.id);
    }
    if (paymentIntent.status === 'canceled') return fail('needs_action');
    // Still being made by the card network: read it again next run, do not confirm (Stripe refuses it) or cancel it (nor that).
    if (paymentIntent.status === 'processing') return { paid: false, reason: 'processing' };
    if (paymentIntent.status !== 'succeeded') {
      paymentIntent = await stripeRequest(env, 'POST', `payment_intents/${encodeURIComponent(paymentIntent.id)}/confirm`, {
        payment_method: card.payment_method_id,
        off_session: true,
      }, `tab-confirm:${basketOrderId}`);
    }
  } catch (error) {
    if (isRefusal(error) && isOurRejection(error)) {
      // The tab goes back to the state it had, the order is closed, and the retry slot this attempt took (a failed tab's) is given back: the card
      // was never asked. The owner's admin log says what Stripe answered, so it is not first met by a customer.
      const out = await fail('provider_rejected', priorState);
      if (!out.paid && out.reason === 'provider_rejected') {
        if (tookRetrySlot) await db.prepare('DELETE FROM rate_limit_events WHERE rowid = (SELECT MAX(rowid) FROM rate_limit_events WHERE bucket_key = ?)').bind(`tab-retry:${userId}`).run().catch(() => {});
        await adminActionLogStatement(db, null, 'tab_charge_rejected_by_provider', 'purchase_tab', tabId, { status: error.providerStatus, type: error.providerType, code: error.providerCode ?? null }).run().catch((e) => console.error('tab: rejection not logged', tabId, e));
      }
      return out;
    }
    // What Stripe said about a card it refused stays in the server's log, never in what the shopper reads.
    if (isRefusal(error)) { console.error('tab: Stripe refused the tab payment', basketOrderId, error.providerStatus, error.message); return fail('card_declined'); }
    throw error;
  }
  if (paymentIntent.status !== 'succeeded') return fail('needs_action');
  await finalizeBasketPaymentIntent(env, paymentIntent, { answeringBuyer: true });
  return { paid: true, basketOrderId };
}
