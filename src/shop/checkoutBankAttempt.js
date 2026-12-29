// #5140: the decisions behind the payment sheet when a shopper pays by bank, kept free of DOM, Stripe and network imports so they
// can be unit-tested (the same split as checkoutPayAttempt.js for a card).
//
// Paying by bank is two answers from Stripe.js. `collectBankAccountForPayment` opens Stripe's own window, where the shopper signs in
// to their bank or types the account by hand; `confirmUsBankAccountPayment` records their agreement and starts the debit. Each
// answers { paymentIntent } or { error }. What the sheet does next depends only on that answer, and is decided here.
import {
  BANK_NONE_CHOSEN, BANK_NOT_USABLE, BANK_WINDOW_FAILED, BANK_CONFIRM_UNKNOWN, BANK_OFF_AFTER_RETURN_NOTE, bankBelowMinimumNote, bankChosenLine,
} from '../../shared/payment-copy.js';

// #5141: what the pay-ways answer means for the sheet. `ways` is the answer to draw the two rows from, or null when no choice
// is drawn (the bank is not offered, or the question failed and the card sheet opens as it always has). `bankOffNote` is the
// one line the card sheet carries when the bank is off for this account because their bank returned an earlier payment; it is
// not sent for the ordinary reason (a total under a bank payment's minimum), which needs no sentence, except under the price model (#5813), where the server names it.
export function payWaysForSheet(answer) {
  const offered = !!answer?.bank?.offered;
  // #5924: paying from the buyer's own seller earnings is a way to pay too, so the choice is drawn when either is offered; each row is
  // drawn only for a way the server offers (the server sends `earnings` only while that switch is on).
  const earningsOffered = !!answer?.earnings?.offered;
  return {
    ways: offered || earningsOffered ? answer : null,
    bankOffNote: offered ? undefined
      : answer?.bank?.notOfferedReason === 'returned_payment' ? BANK_OFF_AFTER_RETURN_NOTE
      : answer?.bank?.notOfferedReason === 'below_bank_minimum' && Number.isInteger(answer.bank.bankMinimumCents) ? bankBelowMinimumNote(answer.bank.bankMinimumCents) // #5813: only sent while the price model is on
      : undefined,
  };
}

// #5994: the sales tax inside what paying from earnings costs, for the summary above that step. The earnings answer carries its own
// figure; the bank's is read only for an answer from before it did (the two are the same number: both are the cart priced by bank).
export function earningsTaxCents(ways) {
  const own = ways?.earnings?.taxCents;
  return Number.isInteger(own) && own >= 0 ? own : (ways?.bank?.taxCents || 0);
}

// After Stripe's window closes.
//   { step: 'agree', chosenLine }   a bank account is attached: show it with the authorization and the button that agrees.
//   { step: 'choose', message }     nothing usable came back: stay on the first step and say why. Nothing was charged.
export function afterBankCollected(result) {
  if (result?.error) return { step: 'choose', message: BANK_NOT_USABLE };
  const paymentIntent = result?.paymentIntent;
  if (paymentIntent?.status === 'requires_confirmation') {
    const account = typeof paymentIntent.payment_method === 'object' ? paymentIntent.payment_method?.us_bank_account : null;
    return { step: 'agree', chosenLine: bankChosenLine(account?.bank_name, account?.last4) };
  }
  // The shopper closed the window without choosing (Stripe hands the payment back as it was).
  if (paymentIntent?.status === 'requires_payment_method') return { step: 'choose', message: BANK_NONE_CHOSEN };
  return { step: 'choose', message: BANK_NOT_USABLE };
}

// After the shopper agrees and the payment is confirmed.
//   { outcome: 'on_its_way' }       the debit has started (`processing`): the order is placed when the money arrives.
//   { outcome: 'paid' }             the money has already arrived (`succeeded`; not how a bank payment normally answers).
//   { outcome: 'needs_deposits' }   the account was typed by hand and has to be confirmed with two small deposits first.
//   { outcome: 'refused', message } Stripe said no before anything started: back to choosing a bank. Nothing was charged.
export function afterBankConfirmed(result) {
  // Asking again after an answer that never arrived: Stripe refuses to confirm a payment that has already started, and its
  // refusal carries the payment as it now stands. That is the answer that was lost, so it is read like one.
  const paymentIntent = result?.error ? result.error.payment_intent : result?.paymentIntent;
  if (result?.error && !['processing', 'succeeded'].includes(paymentIntent?.status)) return { outcome: 'refused', message: BANK_NOT_USABLE };
  if (paymentIntent?.status === 'processing') return { outcome: 'on_its_way' };
  if (paymentIntent?.status === 'succeeded') return { outcome: 'paid' };
  if (paymentIntent?.status === 'requires_action' && paymentIntent.next_action?.type === 'verify_with_microdeposits') return { outcome: 'needs_deposits' };
  return { outcome: 'refused', message: BANK_NOT_USABLE };
}

// Where the bank step starts. A shopper who comes back to a bank payment they began earlier is handed that same payment (the
// server does not make a second one), and it may be past the first step already. `paymentIntent` is the payment as Stripe has it
// now, or nothing when it could not be read, which starts at the beginning like a new payment.
//   { step: 'choose' }                       nothing attached yet (a new payment, or one whose bank was never chosen).
//   { step: 'agree', chosenLine }            a bank account is attached and waits for the shopper to agree.
//   { step: 'done', outcome }                nothing left to do here: it waits on its two deposits, is on its way, or has arrived.
export function bankStepToStartAt(paymentIntent) {
  if (paymentIntent?.status === 'requires_confirmation') return afterBankCollected({ paymentIntent });
  if (['requires_action', 'processing', 'succeeded'].includes(paymentIntent?.status)) {
    const { outcome } = afterBankConfirmed({ paymentIntent });
    if (outcome !== 'refused') return { step: 'done', outcome };
  }
  return { step: 'choose' };
}

// A call to Stripe.js that threw (no answer at all, usually the connection). Before the shopper agreed, nothing can have started;
// after, it is not known, and the sentence says how to find out.
export function bankCallFailedMessage(step) {
  return step === 'agree' ? BANK_CONFIRM_UNKNOWN : BANK_WINDOW_FAILED;
}

// What Stripe is told about who is paying: the name typed on the sheet (the ACH rules need the account holder's name) and, when the
// page knows it, the account's email, which is where Stripe sends the copy of the authorization and any link to confirm deposits.
export function bankBillingDetails(name, email) {
  const details = { name: String(name || '').trim() };
  if (typeof email === 'string' && email.includes('@')) details.email = email.trim();
  return details;
}
