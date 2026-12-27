// #5142 (part of #5126): the words a shopper reads at checkout about how they pay, in one place so the product Buy dialog, the cart, the
// receipt and My purchases cannot drift apart. Every figure is passed in; nothing here works out a price or a discount, that is
// worker/lib's one function (#5139), and a second copy of the arithmetic is how a page ends up disagreeing with the charge.
//
// The shape is the legal one decided on #5126 (higglehaven1, 2026-12-08): the card line shows the price and nothing else, never a fee or a
// breakdown; the bank line shows its lower total and names the difference as what the card companies charge, in dollars, stated on the
// discount and never added to a card total. The difference is never a favour ("the difference isn't a favor from us", owner).
import { formatCents } from './money.js';

export function cardPayLine() {
  return 'Pay by card';
}

// bankTotalCents is what they pay by bank; discountCents is how much lower that is than the one price.
// `priceModel` (#5813, part of #5795): under the bank-price model the saving is less than the card companies' whole charge, because the
// processing share in every price already goes toward it, so the sentence says it is the part of that charge a card adds. The charge is
// still named in dollars and never as a favour. Without it (the model off) the words are what they have always been.
export function bankPayLine(bankTotalCents, discountCents, { priceModel = false } = {}) {
  return `Pay by bank: ${formatCents(bankTotalCents)}. ${bankSavingLine(discountCents, { priceModel })}`;
}

// The saving by itself, for under the price once the shopper has chosen to pay by bank (#5140). One sentence, used by both.
export function bankSavingLine(discountCents, { priceModel = false } = {}) {
  if (priceModel) return `You save ${formatCents(discountCents)}, the part of the card companies' charge that a card adds to this payment.`;
  return `You save ${formatCents(discountCents)}, which is what the card companies charge on this payment.`;
}

// The seller's line (97%, once #5126 is switched on); the three shares are told as who gets what, in equal parts.
export function commissionShareLine(commissionPercent) {
  return `Out of each sale, ${commissionPercent}% goes to three equal partners: the builder whose lándlet it came from, higglehaven, and the bank that moves the money.`;
}

// After the payment (#5142): what a receipt and My purchases say of an order that was paid by bank. The difference from the
// one price is still named as the card companies' charge, never as a favour, and in the past tense: nothing is being offered.
export const PAID_BY_BANK = 'Paid by bank.';
// `priceModel` (#5813): the order was priced by the bank-price model, where the saving is less than the card companies' whole charge
// (the processing share in every price already goes toward it), so it is named as the part of that charge a card would have added.
// It is a fact of the order, not of today's switch: an order keeps the words of how it was priced.
export function bankSavedLine(discountCents, { priceModel = false } = {}) {
  if (priceModel) return `You saved ${formatCents(discountCents)}, the part of the card companies' charge that a card would have added to this payment.`;
  return `You saved ${formatCents(discountCents)}, which is what the card companies would have charged on this payment.`;
}
// The short form for one row of My purchases, after the amount: "$9.41 paid by bank (you saved the card companies' charge, $0.59)",
// or for an order priced by the model "$20.00 paid by bank (you saved $0.70 of the card companies' charge)".
export function paidByBankAmountText(amountText, discountCents, { priceModel = false } = {}) {
  if (!(discountCents > 0)) return `${amountText} paid by bank`;
  return priceModel
    ? `${amountText} paid by bank (you saved ${formatCents(discountCents)} of the card companies' charge)`
    : `${amountText} paid by bank (you saved the card companies' charge, ${formatCents(discountCents)})`;
}

// What a seller receives from one sale at the price they are typing (#5142), from the figures of GET /api/seller-receives,
// which are the checkout's own. Said only while the three shares are in force. The card companies' charge is named as theirs
// and as something a shopper who pays by bank does not pay; the commission is told as who gets what, not as a rate alone.
export function sellerReceivesLine({ priceCents, cardChargeCents, netPriceCents, commissionPercent, receiveCents }) {
  return `You receive ${formatCents(receiveCents)} when this is bought on its own at ${formatCents(priceCents)}. The card companies' charge on that payment is ${formatCents(cardChargeCents)}, which a shopper who pays by bank does not pay. Of the other ${formatCents(netPriceCents)}, ${commissionPercent}% goes to three equal partners: the builder whose lándlet it came from, higglehaven, and the bank that moves the money.`;
}

// #5140: a bank payment while it settles. My purchases lists one that is on its way; the two notices are what the buyer is told
// when it lands and when it does not (they are not at the sheet any more by then).
export const BANK_PAYMENT_WAITING_NOTE = 'A bank payment takes up to four business days. Your order is placed when it arrives.';

// "Paying by bank · $9.41", under the product's name.
export function bankPaymentWaitingLine(amountCents) {
  return `Paying by bank · ${formatCents(amountCents)}`;
}

// `moreCount` is how many other products the same payment covered (a cart): "Blue Chair" and 2 more.
const paidFor = (productName, moreCount) => (moreCount > 0 ? `"${productName}" and ${moreCount} more` : `"${productName}"`);

export function bankPaymentArrivedNotice(productName, moreCount = 0) {
  return `Your bank payment for ${paidFor(productName, moreCount)} arrived and your order is placed. It is in My purchases.`;
}

// `inCart`: the payment was for a cart, whose products are in the cart again when the payment does not go through.
export function bankPaymentFailedNotice(productName, amountCents, { moreCount = 0, inCart = false } = {}) {
  const next = inCart ? (moreCount > 0 ? 'The products are in your cart.' : 'The product is in your cart.') : 'You can buy it again in Shop.';
  return `Your bank payment of ${formatCents(amountCents)} for ${paidFor(productName, moreCount)} did not go through, so you have not been charged and the order was not placed. ${next}`;
}

// #5140: the payment sheet when a shopper pays by bank. The bank account is collected in Stripe's own window, so the sheet asks for
// one thing only (the name on the account), then shows the authorization and one button that agrees to it and pays.
export const BANK_NAME_LABEL = 'Name on the bank account';
export const BANK_NAME_HELP = 'The person or business the account belongs to.';
export const BANK_NAME_MISSING = 'Enter the name on the bank account.';
export const BANK_CHOOSE_LABEL = 'Choose your bank';
export const BANK_OPENING_STATUS = 'Opening your bank…';
export const BANK_STARTING_STATUS = 'Starting your bank payment…';
export const PAYMENT_STARTING_STATUS = 'Starting your payment…';

export function bankAgreeLabel(amountCents) {
  return `Agree and pay ${formatCents(amountCents)}`;
}

// "Example Bank ending in 6789". Either part can be missing from what Stripe hands back; the line then says what it knows.
export function bankChosenLine(bankName, last4) {
  const name = typeof bankName === 'string' && bankName.trim() ? bankName.trim() : 'Your bank account';
  return typeof last4 === 'string' && /^\d{4}$/.test(last4) ? `${name} ending in ${last4}` : name;
}

// The authorization (the ACH "mandate"), shown before the button that agrees to it. The wording is the text Stripe recommends for a
// payment page of our own (docs.stripe.com/payments/ach-direct-debit, "Online and offline mandates"), with the company's name in it.
// The bank account is used for this one payment and is not kept, so the paragraph about periodic debits is left out.
export const BANK_MANDATE_BUSINESS = 'Runbot LLC';
export function bankMandateText(agreeLabel) {
  const b = BANK_MANDATE_BUSINESS;
  return `By clicking "${agreeLabel}", you authorize ${b} (higglehaven) to debit the bank account specified above for any amount owed for charges arising from your use of ${b}'s services and/or purchase of products from ${b}, pursuant to ${b}'s website and terms, until this authorization is revoked. You may amend or cancel this authorization at any time by providing notice to ${b} with 30 (thirty) days notice.`;
}

// What the sheet closes on. The order is placed when the money arrives, so neither says the product is theirs yet.
// #5141: `usableNow` is an avatar or animation the buyer may use while the payment is on its way; the sentence says so and
// what happens to it if the payment does not go through. The same sentence stands on the waiting row in My purchases.
export const BANK_ON_ITS_WAY_TITLE = 'Your bank payment is on its way';
export const BANK_EARLY_USE_NOTE = 'You can use it now. If the payment does not go through, it leaves what you own.';
export function bankOnItsWayMessage(amountCents, { usableNow = false } = {}) {
  return `Your bank payment of ${formatCents(amountCents)} has started. ${BANK_PAYMENT_WAITING_NOTE} Until then it is listed in My purchases.${usableNow ? ` ${BANK_EARLY_USE_NOTE}` : ''}`;
}
// Added to the failure notice when the failure took that early use back.
export const BANK_FAILED_EARLY_USE_ENDED = 'What you could use while it was on its way has left what you own.';
export const BANK_NEEDS_DEPOSITS_TITLE = 'One more step with your bank';
// Read both right after agreeing and by a shopper who comes back before confirming, so it is in the present tense.
export const BANK_NEEDS_DEPOSITS_MESSAGE = 'Your bank account has to be confirmed before it can be paid from. Two small deposits arrive in it within one to two business days, and an email brings you a link to confirm them. Your payment starts when you do. Nothing is taken from your account before then.';

// What the sheet says when a step with the bank does not work. Each says whether anything was charged; none repeats the provider's text.
export const BANK_NONE_CHOSEN = 'No bank account was chosen. You were not charged.';
export const BANK_NOT_USABLE = "That bank account can't be used for this payment. You were not charged. Choose another, or close this and pay by card.";
export const BANK_WINDOW_FAILED = "We couldn't open your bank's sign-in. You were not charged. Try again in a moment.";
export const BANK_CONFIRM_UNKNOWN = "We couldn't confirm your bank payment because the connection dropped. Check My purchases before trying again: if it isn't listed there, nothing was started.";
export const BANK_PAYMENTS_CANT_LOAD = "Bank payments can't load right now. You were not charged. Try again in a moment.";

// #5141: a bank payment that had arrived and was then returned by the buyer's bank. It is not a refund (nothing "is on its way
// back": the bank already took it) and not a dispute to be decided (it is final at once), so each side gets words for what it is.
export function bankReturnBuyerNotice(productName, amountCents) {
  return `Your bank returned your payment of ${formatCents(amountCents)} for "${productName}", so that order is cancelled.`;
}

// #5141: paying by bank is off for an account whose bank returned an earlier payment, until the owner turns it back on
// (the admin dashboard's bank returns list; there is no settle-by-card flow, decided on #5141, 2026-12-16). Each sentence says
// why and what lifts it ("A message that limits or refuses an action states the limit and when it lifts"): a person whose bank
// got it wrong tells an assistant, who passes it on; nothing here promises that it will be turned back on, only that it can be.
// Said on the card sheet (the choice of how to pay is not drawn for them), on the cancelled order in My purchases, and by the
// server if a bank payment is asked for anyway.
export const BANK_OFF_AFTER_RETURN_REASON = 'Paying by bank is off for your account because your bank returned an earlier payment.';
export const BANK_OFF_AFTER_RETURN_LIFT = 'If your bank made a mistake, tell an assistant and it can be turned back on.';
// #5813: a payment under a bank payment's minimum is card only, and says so on the card sheet. The figure comes from the server's answer,
// never a second copy here. The way up is named: a cart of several products can reach it.
export function bankBelowMinimumNote(minimumCents) {
  return `Paying by bank starts at ${formatCents(minimumCents)}. A cart of several products can reach it.`;
}
export const BANK_OFF_AFTER_RETURN_NOTE = `${BANK_OFF_AFTER_RETURN_REASON} ${BANK_OFF_AFTER_RETURN_LIFT}`;
export const BANK_OFF_AFTER_RETURN_REFUSAL = `${BANK_OFF_AFTER_RETURN_REASON} You were not charged. You can pay by card. ${BANK_OFF_AFTER_RETURN_LIFT}`;
// The cancelled order's own status in My purchases (it is not "Refunded": nothing came back to them from us), and the one
// notice a person gets when the owner turns the bank back on.
export const BANK_RETURNED_ORDER_STATUS = 'Cancelled: your bank returned the payment';
export const BANK_BACK_ON_NOTICE = 'Paying by bank is back on for your account.';

// `recoveredCents`: what was taken back from the seller's Stripe balance for it (0 when nothing could be).
export function bankReturnSellerNotice(productName, recoveredCents) {
  return recoveredCents > 0
    ? `The buyer's bank returned their payment for "${productName}", so that sale is cancelled and ${formatCents(recoveredCents)} was taken back from your Stripe balance.`
    : `The buyer's bank returned their payment for "${productName}", so that sale is cancelled and no longer counts toward your earnings.`;
}

// #5142: what the seller reads on the order itself in Orders. A returned bank payment is recorded as a dispute (that is how
// Stripe reports it), but it is final the moment it happens: no evidence is asked for and nothing can be answered, so the row
// must not read like a card dispute ("Evidence is due ..."). The order's own status says the same, in place of "Refunded"
// (nobody refunded it: the buyer's bank took the payment back). And a bank order that stands says how it was paid.
export const BANK_RETURNED_SALE_SENTENCE = "The buyer's bank returned this payment, so the sale is cancelled. A returned bank payment is final, so there is no evidence to send.";
export const BANK_RETURNED_SALE_STATUS = "Cancelled: the buyer's bank returned the payment";
export const SALE_PAID_BY_BANK_NOTE = 'paid by bank';

// #5142: the seller's stock line while a bank payment for the product is on its way. The held units are out of the count
// (they cannot be sold to anyone else) but not sold yet, so "Sold out" alone would be untrue and a lower number unexplained.
// `stockQuantity` is what can still be sold (never null here: a product with no limit holds nothing).
export function stockHeldForBankLine(stockQuantity, heldQuantity) {
  const held = heldQuantity === 1 ? '1 is held' : `${heldQuantity} are held`;
  const more = heldQuantity === 1 ? '1 more is held' : `${heldQuantity} more are held`;
  return stockQuantity > 0
    ? `${stockQuantity} in stock. ${more} for a bank payment on its way.`
    : `None in stock. ${held} for a bank payment on its way.`;
}
// Under the stock field while it is being edited: what the number does not include, and what happens to it.
export function stockHeldForBankHint(heldQuantity) {
  return `${heldQuantity === 1 ? '1 held for a bank payment is' : `${heldQuantity} held for bank payments are`} not counted in this number. ${heldQuantity === 1 ? 'It comes' : 'They come'} back if the payment does not arrive.`;
}

// #5143: what the payment sheet says a refund returns, under the price. While the payment switch is off there is one price
// and one way to pay, and the line is as it always was. Once it is on, the order's price is what the purchase costs by bank
// and a card payment carries the card companies' charge on top, which a refund does not return (they keep it whether or
// not the purchase is returned); "99% of the price" would then promise a card payer more than comes back. No dollar figure
// for the charge here: it is never shown beside a card total (the shape decided on #5126).
export const REFUND_NOTE = 'Refunds return 99% of the price.';
export const REFUND_NOTE_PAYMENT_CHOICE = 'A refund returns 99% of what this costs by bank. What the card companies charge on a card payment is not returned.';
// `paymentChoice` is true, false, or null when the page could not learn it: then nothing is said, because either sentence
// could be the wrong one, and the Refund policy window says why it cannot be shown.
export function refundNoteFor(paymentChoice) {
  if (paymentChoice === true) return REFUND_NOTE_PAYMENT_CHOICE;
  return paymentChoice === false ? REFUND_NOTE : '';
}
export const REFUND_POLICY_NOT_LOADED = "The refund policy can't be shown right now. Close this and try again in a moment.";
