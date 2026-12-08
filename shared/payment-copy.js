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
