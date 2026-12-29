// #1954: player-facing copy for the server's stable error codes.
//
// The Worker attaches a `code` (worker/lib/http.js's ERROR_CODES) to errors
// whose English `message` is written for logs and developers ("Landlet changed
// concurrently — refetch and retry"). src/api.js shows this copy instead of
// that message, so a raw server string never reaches a player through the many
// `err.message || '...'` fallbacks in the UI. An error with no code keeps its
// own message, which is right for the validation and auth messages that are
// already written for players. These strings are customer-facing, so they use
// the accented spelling; a test requires an entry here for every server code.
import { CARD_MINIMUM_CENTS } from '../shared/card-minimum.js';
import { formatCents } from '../shared/money.js';
import { TAX_ZIP_REQUEST_MESSAGE, TAX_ZIP_INVALID_MESSAGE } from '../shared/sales-tax-zip.js';
import { BANK_OFF_AFTER_RETURN_REFUSAL } from '../shared/payment-copy.js';

export const PLAYER_ERROR_COPY = Object.freeze({
  internal_error: 'Something went wrong on our end. Try again in a moment.',
  // #5654: apiError (src/api.js) replaces this with the reader's own clock time for when it opens again; this is the line without one.
  daily_limit: 'higglehaven is full for today. Everything already saved is safe. It opens again tomorrow.',
  changed_concurrently: 'That changed while you were working on it. Try again.',
  landlet_not_found: "That lándlet couldn't be found. It may have been removed.",
  landlet_not_claimable: "That lándlet isn't available to claim any more. Pick another one.",
  landlet_ownership_lost: "You don't own this lándlet any more. Reload to see its current state.",
  auction_already_active: 'This lándlet already has an auction running.',
  auction_not_owner: 'Only the current owner of a claimed lándlet can start an auction on it.',
  service_unavailable: "That isn't available right now. Try again later.",
  // #5173: Stripe refused to create the account for a reason on higglehaven's side, not the seller's details.
  payout_setup_unavailable: "Payout set-up isn't available right now. The problem is on higglehaven's side and you've done nothing wrong. What you typed is still here, so try again in a little while.",
  upstream_failed: "That didn't go through on our side. Try again in a moment.",
  unreadable_request: "That didn't go through. Reload and try again.",
  stale_reference: 'Something you were working with was removed or changed. Reload and try again.',
  seller_suspended: "That product isn't available right now.",
  // #3372: the Build client stops a move at the top and bottom level, so this
  // only shows for stale level data or a second tab; the items are put back.
  out_of_level_range: "That's beyond the top or bottom level of this lándlet.",
  // #4198: Build stops a move at the lándlet's outline, so this only shows for stale lándlet data or a second tab.
  outside_landlet_outline: "That's past the edge of this lándlet.",
  // #3948: refused before any card is charged, so each says so and what to do next.
  sold_out: 'That sold out before you could buy it. You were not charged.',
  seller_not_ready: "That product can't be bought yet: its seller is still getting set up to take payments. You were not charged.",
  held_cap_reached: "This seller has sold as much as they can until they set up payouts. You were not charged. Try another product.",
  already_owned: 'You already own this, so it was not bought again. You were not charged.',
  not_for_sale: "That product isn't for sale right now. You were not charged. Try another product.",
  // #4289: finalising a purchase before the card payment succeeded; the wording says whether the card was charged.
  payment_incomplete: "Your payment didn't go through. You were not charged. Try again, or use another card.",
  // #4459: the provider's own sentence never reaches a buyer.
  payment_not_started: "We couldn't start your payment. You were not charged. Try again in a moment.",
  payment_unconfirmed: "We couldn't confirm your payment yet. If your card was charged, the order appears in My purchases shortly. Check there before paying again.",
  // #4456: refused before any card is touched: the price moved between the one the shopper saw and now.
  // #5135: refused before any card is touched; the figure is the one shared constant, never a second copy.
  // #5784: it is met in the cart now (the card's one way to buy), so it names the way past the limit, in the words the bank's
  // own minimum uses (bankBelowMinimumNote): several products in one cart are one payment, and that payment can reach it.
  below_card_minimum: `Card payments start at ${formatCents(CARD_MINIMUM_CENTS)}, and this comes to less. A cart of several products can reach it. You were not charged.`,
  // #5135: Buy on a tab refused; nothing was added to the tab and nothing was charged.
  tab_not_available: "This product can't go on a tab. You were not charged.",
  tab_needs_card: 'Save a card for your tab first. You were not charged.',
  tab_busy: "This can't go on your tab right now. You were not charged.",
  // #5135: met only when the card saved in its place refused too (the first refusal opens the window that takes another card), or
  // where no window can be offered. It names the other way a tab is collected, because a saved card cannot be looked at anywhere.
  tab_card_declined: "Your card didn't go through, so nothing was bought and you were not charged. Try again to save a different card, or pay what is on your tab with a cart paid by card.",
  // #5608: not the card: the payment could not be completed on our side. Nothing was bought and nothing was charged.
  tab_payment_unavailable: "We couldn't complete this purchase right now. Nothing was bought and you were not charged. Please try again in a little while.",
  // #5140: asked to pay by bank where that is not offered (the seller cannot take it yet, or the amount is under a bank payment's minimum).
  bank_not_offered: 'Paying by bank is not offered for this purchase. You were not charged. You can pay by card.',
  // #5141: asked to pay by bank on an account whose bank returned an earlier payment that is not settled yet.
  bank_off_after_return: BANK_OFF_AFTER_RETURN_REFUSAL,
  // #5140: a bank payment the shopper started earlier already covers this (one product, or products in the cart) and is on its way or has
  // just arrived, so a second payment is refused before any card or bank is touched. One sentence for both, so it names neither.
  bank_payment_exists: 'You have already paid for this by bank. That payment is on its way or has arrived, so check My purchases before paying again. You were not charged for this attempt.',
  // #5924: paying a cart from the buyer's own seller earnings (behind its own switch). Each says whether anything was taken.
  earnings_not_offered: 'This cart cannot be paid for from your earnings right now. You were not charged. You can pay by card or by bank.',
  earnings_consent_needed: 'Agree to paying from your earnings first. You were not charged.',
  earnings_short: 'Your earnings do not cover this cart right now. You were not charged. You can pay by card or by bank.',
  earnings_busy: 'An earlier payment from your earnings is still being checked. Try again in a few minutes. You were not charged.',
  earnings_already_paid: 'Your earlier payment from earnings went through, and your order is in My purchases. You were not charged again.',
  earnings_unconfirmed: "We couldn't confirm your payment from earnings yet. If it went through, the order appears in My purchases within a few minutes, and you will not be charged twice. Check there before paying again.",
  // #5113: sales tax is worked out before any card is touched; each says nothing was charged.
  tax_zip_needed: `${TAX_ZIP_REQUEST_MESSAGE} You were not charged.`,
  tax_zip_invalid: `${TAX_ZIP_INVALID_MESSAGE} You were not charged.`,
  tax_unavailable: "We couldn't work out sales tax for this order just now. You were not charged. Try again in a moment.",
  price_changed: 'The price changed. You were not charged. Review the new price and buy again.',
  // #4599: a shipped product needs an address; all three are refused before any card is touched.
  shipping_address_required: 'This product is shipped, so it needs an address to send it to. You were not charged.',
  shipping_address_invalid: "That address isn't complete. Check each line and try again. You were not charged.",
  not_shippable_there: 'The seller sends this product within the United States only, so it cannot be sent to that country. You were not charged.',
  // #4474 / #4475: an emailed link that no longer works says why and what to do next.
  reset_link_invalid: 'That reset link has expired or was already used. Reset links last an hour and work once. Request a new one below.',
  verify_link_invalid: "That link has expired or was already used. If you've already confirmed your email, just log in. Otherwise log in and choose Resend verification email.",
  // #4866: the "this was not me" link (the lock on a second email change has no code: its message states the hours left).
  undo_link_invalid: 'This link has already been used or has expired. These links work once, for 72 hours.',
  undo_address_taken: "That address is now on another account, so it can't be put back from here. An assistant in the app's Help can lend a hand.",
  payment_processing: 'Your payment is still being confirmed. This can take a moment. Check My purchases before paying again.',
  // #4458: raised while finishing a purchase, when the card may already have been charged, so it says to look before paying again.
  // #4478: the card check at sign-up. Nothing was charged (a card check never charges), and the ID route is always offered.
  card_check_mismatch: "That card check didn't work. You were not charged. Try again, or verify with an ID instead.",
  card_check_incomplete: "Your card wasn't confirmed. You were not charged. Try again, or verify with an ID instead.",
  account_not_found: 'This account is no longer available. Log out and sign in again.',
  // #4477: the ID-check provider refused or failed a request; its own wording is logged, never shown.
  verification_unavailable: "We couldn't reach the ID check just now. Try again in a moment.",
  // #5257: trying again cannot work, so it does not say to; nothing is wrong with the person's account.
  verification_provider_balance: "ID verification isn't available right now, and nothing is wrong with your account. You can verify with a card instead.",
  payments_unavailable: "We can't confirm your payment right now. If your card was charged, the order will appear in My purchases. Check there before paying again.",
});

// The player-facing text for a server error: the mapped copy for a known code,
// otherwise `fallback` (the server's own message, or a generic line).
// #5180: the server's adult-gate refusal sentence (worker/lib/adult-gate.js; worker/adult-gate.test.js pins that they match).
// When it is the whole message, the card-or-ID step is already the answer, so the notice that would repeat it is not drawn.
export const ADULT_GATE_MESSAGE = 'Age attestation and credit-card (or government-ID) verification are required to continue.';

export function playerErrorMessage(code, fallback) {
  return (code && Object.hasOwn(PLAYER_ERROR_COPY, code) && PLAYER_ERROR_COPY[code]) || fallback;
}

