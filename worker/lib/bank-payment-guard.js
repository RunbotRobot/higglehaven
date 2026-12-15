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
import { recordBankPaymentStatus } from './bank-payments.js';
import { stripeRequest } from '../index.js';

// `finalize(paymentIntent)` makes the order for a payment that has arrived (the callers pass the one finalize every payment
// goes through; it is a parameter only so this file does not import the checkout that imports it).
// Returns the PaymentIntent to hand back, or null.
export async function settleEarlierBankPayment(env, { paymentIntentId, label, keep = () => false, finalize, onCancelled = async () => {} }, readAgain = true) {
  const notStarted = (what, err) => {
    console.error(`an earlier bank payment could not be ${what}`, label, err?.message || err);
    return new HttpError('Could not start the payment.', 503, { code: ERROR_CODES.PAYMENT_NOT_STARTED });
  };
  const alreadyPaid = () => new HttpError('A bank payment for this already exists. You were not charged.', 409, { code: ERROR_CODES.BANK_PAYMENT_EXISTS });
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
