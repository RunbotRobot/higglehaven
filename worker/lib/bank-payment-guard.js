// #5140 (part of #5126): nothing is paid for twice because a bank payment was left unfinished.
//
// A bank payment can sit for days before anything is known of it: a bank account being confirmed by two small deposits, a
// sheet left open, a failed debit waiting for another try. Each keeps a live client secret for as long as we keep it, so it
// can still be completed after the shopper has paid for the same thing another way. Before a checkout (a cart's or one
// product's) makes or hands back a payment, each earlier unfinished bank payment for the same thing is brought to one of
// these ends. Stripe is asked where it stands, because our own records can be behind it:
//   on its way (`processing`), and our records did not know: they are brought up to date (My purchases lists it, a cart's
//     products leave the cart) and this checkout is refused with `bank_payment_exists`, once. If our records already said
//     so, the shopper has been shown it and paying again is their choice: nothing is refused;
//   arrived (`succeeded`) with no order yet: the order is made now and this checkout is refused the same way;
//   already cancelled at Stripe: `onCancelled` closes our record of it;
//   anything else: it can still be completed. If `keep(paymentIntent)` says it is the very payment this checkout wants
//     (same way of paying, same amount), it is returned to be handed back. Otherwise it is cancelled at Stripe and
//     `onCancelled` closes our record. Cancelling one loses nothing: nobody has paid it. If Stripe refuses the cancel, the
//     payment has moved on since it was read, so it is read once more and judged again; a second refusal, or any failure to
//     reach Stripe, refuses the checkout with `payment_not_started` (never "already paid", which would not be known).
// A payment that cannot be read is treated as one that may be on its way: the checkout is refused rather than risk two.
// Not covered, and not new: an earlier unpaid CARD payment for the same thing is not looked at, so a card sheet left open
// elsewhere can still be paid beside a new payment, as it always could.
import { HttpError, ERROR_CODES } from './http.js';
import { recordBankPaymentStatus, startedBankPaymentsFor, bankPaymentOnItsWayFor, markBankPaymentCancelled } from './bank-payments.js';
import { pendingBankOrdersHolding, cancelPendingBasketOrder } from './basket-orders.js';
import { stripeRequest } from '../index.js';
import { BANK_OFF_AFTER_RETURN_REFUSAL } from '../../shared/payment-copy.js';

// #5141: paying by bank is off for an account whose bank returned an earlier payment (a row in `bank_returns`, written by
// worker/lib/bank-returns.js) until that return is settled. A return is a confirmed event, not a suspicion, and each one
// costs higglehaven Stripe's fee, so this is a hard stop; a card still works. One indexed read (idx_bank_returns_user), and
// never a row while the payment switch has never been on.
export async function hasUnsettledBankReturn(db, userId) {
  if (!userId) return false;
  return !!(await db.prepare('SELECT 1 FROM bank_returns WHERE user_id = ? AND settled_at IS NULL LIMIT 1').bind(userId).first());
}
// Refuses a bank payment for such an account, before any payment is made. The words say why and that a card works.
export async function assertNoUnsettledBankReturn(db, userId) {
  if (await hasUnsettledBankReturn(db, userId)) {
    throw new HttpError(BANK_OFF_AFTER_RETURN_REFUSAL, 400, { code: ERROR_CODES.BANK_OFF_AFTER_RETURN });
  }
}
// What the pay-ways answers say about the bank row: offered only above a bank payment's minimum and with no unsettled
// return; `notOfferedReason` is sent only for the return, so the sheet can say why the choice is not drawn.
export async function bankOfferFor(db, userId, aboveMinimum) {
  const returned = await hasUnsettledBankReturn(db, userId);
  return { offered: aboveMinimum && !returned, ...(returned ? { notOfferedReason: 'returned_payment' } : {}) };
}

const alreadyPaid = () => new HttpError('A bank payment for this already exists. You were not charged.', 409, { code: ERROR_CODES.BANK_PAYMENT_EXISTS });

// The whole check, for a cart's checkout and for one product's purchase alike, so that neither can pay beside an unfinished
// bank payment the other made. `things` is what is about to be paid for: [{ instanceId, templateId, ownedOnce }], where
// `ownedOnce` is a product a buyer owns only once wherever it was placed (an avatar, an animation).
//   1. A product owned only once that this buyer already has a bank payment on its way for is refused. A second payment
//      would buy nothing, and the ownership check cannot see the first until it arrives. (For anything else a payment
//      recorded as on its way is listed in My purchases, and buying another is the shopper's choice.)
//   2. Each of this buyer's one-product bank payments made and never heard of again, for any of the placed products (or,
//      owned once, for the product), is brought to an end. `keepStarted(row, paymentIntent)` says whether it is the very
//      payment this checkout wants; the first kept is returned to be handed back.
//   3. Each of this buyer's unpaid cart orders paid by bank that holds any of them is brought to an end the same way;
//      `keepOrderId` is the cart order about to be handed back.
// Returns the one-product PaymentIntent to hand back, or null. With no bank payment of this buyer's (always, while the
// payment switch has never been on) it is two indexed reads, three for a product owned only once.
export async function settleEarlierBankPaymentsFor(env, { userId, things, keepStarted = () => false, keepOrderId = null, finalize }) {
  if (!userId || !things.length) return null;
  const instanceIds = things.map((thing) => thing.instanceId);
  const ownedOnceTemplateIds = [...new Set(things.filter((thing) => thing.ownedOnce && thing.templateId).map((thing) => thing.templateId))];
  if (await bankPaymentOnItsWayFor(env.DB, userId, ownedOnceTemplateIds)) throw alreadyPaid();
  let handedBack = null;
  for (const row of await startedBankPaymentsFor(env.DB, userId, { instanceIds, ownedOnceTemplateIds })) {
    const kept = await settleEarlierBankPayment(env, {
      paymentIntentId: row.payment_intent_id,
      label: row.payment_intent_id,
      keep: (paymentIntent) => !handedBack && keepStarted(row, paymentIntent),
      finalize,
      onCancelled: () => markBankPaymentCancelled(env.DB, row.payment_intent_id),
    });
    if (kept) handedBack = kept;
  }
  for (const order of await pendingBankOrdersHolding(env, { userId, instanceIds, ownedOnceTemplateIds })) {
    await settleEarlierBankPayment(env, {
      paymentIntentId: order.payment_intent_id,
      label: order.basket_order_id,
      keep: () => order.basket_order_id === keepOrderId,
      finalize,
      onCancelled: () => cancelPendingBasketOrder(env, order.basket_order_id),
    });
  }
  return handedBack;
}

// One earlier payment, by the rules at the top of this file. `finalize(paymentIntent)` makes the order for a payment that
// has arrived (the callers pass the one finalize every payment goes through; it is a parameter only so this file does not
// import the checkout that imports it). Returns the PaymentIntent to hand back, or null.
async function settleEarlierBankPayment(env, { paymentIntentId, label, keep = () => false, finalize, onCancelled = async () => {} }, readAgain = true) {
  const notStarted = (what, err) => {
    console.error(`an earlier bank payment could not be ${what}`, label, err?.message || err);
    return new HttpError('Could not start the payment.', 503, { code: ERROR_CODES.PAYMENT_NOT_STARTED });
  };
  const intentPath = `payment_intents/${encodeURIComponent(paymentIntentId)}`;
  const paymentIntent = await stripeRequest(env, 'GET', intentPath).catch((err) => { throw notStarted('read', err); });
  if (paymentIntent.status === 'processing') {
    const written = await recordBankPaymentStatus(env.DB, paymentIntent, 'processing');
    if (!written || written.changed) throw alreadyPaid(); // news to our records, so news to the shopper
    return null;
  }
  if (paymentIntent.status === 'succeeded') {
    await finalize(paymentIntent);
    throw alreadyPaid();
  }
  if (paymentIntent.status === 'canceled') {
    await onCancelled();
    return null;
  }
  if (keep(paymentIntent)) return paymentIntent;
  try {
    await stripeRequest(env, 'POST', `${intentPath}/cancel`, {}, `replaced:${paymentIntentId}`);
  } catch (err) {
    // Stripe answers a cancel it will not do with a 4xx (our HttpError 400): the payment is no longer what was read.
    if (readAgain && err instanceof HttpError && err.status === 400) {
      return settleEarlierBankPayment(env, { paymentIntentId, label, keep, finalize, onCancelled }, false);
    }
    throw notStarted('cancelled', err);
  }
  await onCancelled();
  return null;
}
