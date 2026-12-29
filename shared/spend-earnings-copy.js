// #5924 (leaf 4, #5993): the words a seller reads when they pay for a cart from their own earnings, and the number of the wording they
// agree to, in one place so the page and the server cannot disagree about which words a consent on record was given to.
//
// The provider's account debit needs consent from the account that is debited. The consent on record (seller_spend_consents) names
// EARNINGS_CONSENT_VERSION, the server refuses any other number, and the page sends the number of the words it showed. So when the
// sentence in earningsConsentText changes, the number goes up in the same change and everyone is asked again.
// The words are for counsel to read before the switch is proposed (the list on #5924); they are a session's plain draft until then.
import { formatCents } from './money.js';

export const EARNINGS_CONSENT_VERSION = 1;

// The row beside "Pay by card" and "Pay by bank". totalCents is what this cart costs paid this way (the bank price, with any sales
// tax); spendableCents is what the server says can be spent from earnings right now.
export function earningsPayLine(totalCents, spendableCents) {
  return `Pay from your earnings: ${formatCents(totalCents)}. You have ${formatCents(spendableCents)} to spend.`;
}

// Under the price, once that row is chosen: what pressing the button does, in dollars.
export function earningsTakesLine(totalCents, spendableCents) {
  return `This takes ${formatCents(totalCents)} of the ${formatCents(spendableCents)} of your earnings that you can spend now. No card or bank is charged.`;
}

// The consent, shown the first time and again whenever these words change.
export function earningsConsentText() {
  return 'By paying this way you agree that higglehaven takes the amount of this purchase, and of any later purchase you choose to pay for from your earnings, out of your earnings balance with our payment provider. Nothing is taken unless you press the button for it.';
}

export function earningsPayLabel(totalCents, { agreeing = false } = {}) {
  return agreeing ? `Agree and pay ${formatCents(totalCents)} from earnings` : `Pay ${formatCents(totalCents)} from earnings`;
}

export const EARNINGS_PAYING_STATUS = 'Paying from your earnings…';
export const EARNINGS_CONSENT_FAILED = "We couldn't record your agreement just now, so nothing was taken. Try again in a moment.";
