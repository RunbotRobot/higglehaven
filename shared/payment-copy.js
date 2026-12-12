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
export function bankPayLine(bankTotalCents, discountCents) {
  return `Pay by bank: ${formatCents(bankTotalCents)}. You save ${formatCents(discountCents)}, which is what the card companies charge on this payment.`;
}

// The seller's line (97%, once #5126 is switched on); the three shares are told as who gets what, in equal parts.
export function commissionShareLine(commissionPercent) {
  return `Out of each sale, ${commissionPercent}% goes to three equal partners: the builder whose lándlet it came from, higglehaven, and the bank that moves the money.`;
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

// `inCart`: the payment was for a cart, whose products stay in the cart when the payment does not go through.
export function bankPaymentFailedNotice(productName, amountCents, { moreCount = 0, inCart = false } = {}) {
  const next = inCart ? (moreCount > 0 ? 'The products are still in your cart.' : 'The product is still in your cart.') : 'You can buy it again in Shop.';
  return `Your bank payment of ${formatCents(amountCents)} for ${paidFor(productName, moreCount)} did not go through, so you have not been charged and the order was not placed. ${next}`;
}
