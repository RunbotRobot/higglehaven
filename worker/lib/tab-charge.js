// #5135 (tab, settlement 2/3): collect a tab from the saved card, off-session, together with the one product that brings it to the card minimum.
// The order is the ordinary cart order made by startTabSettlement; this makes its one PaymentIntent on the shopper's own tab Customer and saved
// card and, when Stripe says it succeeded, runs the ordinary cart finalize, which writes the purchases, pays the sellers and credits the builders
// (money moves only from collected funds), and settles the tab. A refusal by the card (or a payment that needs the shopper) leaves the tab `failed`
// and the order cancelled: nothing is owned from the tab's lines that was not already granted, and no seller or builder is paid. Not wired to a
// route yet; its callers sit behind TAB_PURCHASES_ENABLED (off).
import { stripeRequest } from '../index.js';
import { startTabSettlement } from './tab-settle.js';
import { attachBasketPaymentIntent, cancelPendingBasketOrder } from './basket-orders.js';
import { finalizeBasketPaymentIntent } from './basket-checkout.js';

// Returns { paid: true, basketOrderId } | { paid: false, reason } . `reason`: no_card | no_tab | no_lines | below_minimum | tab_busy | card_declined | needs_action.
export async function chargeTab(env, { userId, buyerBuilderId = null, tabId, extraLines = [] }) {
  const db = env.DB;
  // The card is checked BEFORE anything changes, so a refusal here leaves the tab exactly as it was.
  const card = await db.prepare('SELECT stripe_customer_id, payment_method_id FROM tab_cards WHERE user_id = ? AND agreed_at IS NOT NULL AND confirmed_at IS NOT NULL AND payment_method_id IS NOT NULL').bind(userId).first();
  if (!card) return { paid: false, reason: 'no_card' };
  const started = await startTabSettlement(env, { userId, buyerBuilderId, tabId, extraLines });
  if (started.refused) return { paid: false, reason: started.refused };
  const { basketOrderId, totalCents } = started;
  const fail = async (reason) => {
    await cancelPendingBasketOrder(env, basketOrderId);
    await db.prepare("UPDATE purchase_tabs SET state = 'failed', basket_order_id = NULL WHERE tab_id = ? AND state = 'charging'").bind(tabId).run();
    return { paid: false, reason };
  };
  let paymentIntent;
  try {
    paymentIntent = await stripeRequest(env, 'POST', 'payment_intents', {
      amount: totalCents,
      currency: 'usd',
      customer: card.stripe_customer_id,
      payment_method: card.payment_method_id,
      off_session: true,
      confirm: true,
      transfer_group: basketOrderId,
      metadata: { basketOrderId, tabId },
    }, `tab-charge:${basketOrderId}`);
  } catch (error) {
    // Stripe said no (a 400/402: declined, expired, authentication required) is final for this try; a 5xx or 429 may have worked, so the order and
    // the tab are left as they are for the retry (the idempotency key returns the same PaymentIntent), never reported as a decline.
    if (error?.providerStatus && error.providerStatus < 500 && error.providerStatus !== 429) return fail('card_declined');
    throw error;
  }
  await attachBasketPaymentIntent(env, basketOrderId, paymentIntent.id);
  if (paymentIntent.status !== 'succeeded') return fail('needs_action');
  await finalizeBasketPaymentIntent(env, paymentIntent, { answeringBuyer: true });
  return { paid: true, basketOrderId };
}
