import { SALE_PAID_BY_BANK_NOTE } from '../../shared/payment-copy.js';
// #4585: what a sale row tells the seller about the money. A card sale pays the seller its total minus the
// commission (docs/SPEC.md section 5: $98 of $100), net of any partial refund, the same figure
// worker/lib/seller-payouts-tax.js pays out. The row used to print `builderShareCents`, the lándlet host's
// higgles commission (about 1% of the sale), under "You earned", so a seller read $0.24 on a $24.00 sale.
// Pure, so it is unit-tested without the page.
export function sellerKeepsCents(purchase) {
  if (purchase.refundCents == null) return null; // not a card payment: no money moved to the seller
  const total = Number(purchase.totalCents);
  if (!(total > 0)) return 0;
  const gross = total - Number(purchase.commissionCents || 0);
  // #5905: a whole refund keeps its figure in refundGrossCents / refundPriceBackCents (refundedAmountCents stays 0 for it).
  // A payment that carried the card charge is refunded in two steps and the seller's whole part is taken back (the platform
  // keeps the 1% a refund holds back), so the seller keeps nothing of a whole refund; any other card payment reverses its
  // transfer proportionally and the seller keeps what is left of the price after 99% went back: $14.00 refunded leaves $0.14,
  // not the $13.72 a sale that was never refunded keeps.
  const carriedCardCharge = Number(purchase.cardChargeCents) > 0;
  const refundedPart = carriedCardCharge ? purchase.refundGrossCents : purchase.refundPriceBackCents;
  const refunded = Number(refundedPart ?? purchase.refundedAmountCents ?? 0);
  return Math.max(0, Math.round((gross * (total - refunded)) / total));
}

// #4984: the summary line of a sale. When part of the total was shipping (the order's own record, kept since #4812), the
// seller is told how much, so quantity x price not equalling the total is explained; an order with no shipping reads as
// before. `formatPrice` is the app's price formatter, passed in so this stays pure.
// #5139: the total is what the buyer paid. With the payment switch on a card payment carries the card companies' charge on top
// of `totalCents` (the price the seller's 97% is taken on), so the row shows the amount paid and says how much of it was that
// charge, which is why "You keep" is worked out from less than the total. An order with no card charge reads as before.
// #5142: an order paid by bank says so (the seller keeps the same by card or bank; what differs is that a bank can return
// a payment after it arrived, and the row then says that instead).
export function saleSummaryText(purchase, formatPrice) {
  const cardChargeCents = Number(purchase.cardChargeCents) || 0;
  const paidCents = Number(purchase.totalCents) + cardChargeCents;
  const base = `${purchase.buyerLabel || 'Anonymous'} — ${purchase.quantity}x, ${formatPrice(paidCents)} total`;
  const shippingCents = Number(purchase.shippingCents) || 0;
  const notes = [
    purchase.paymentMethod === 'bank' ? SALE_PAID_BY_BANK_NOTE : '', // #5142
    shippingCents > 0 ? `includes ${formatPrice(shippingCents)} shipping` : '',
    cardChargeCents > 0 ? `${formatPrice(cardChargeCents)} of it was the card companies' charge` : '',
  ].filter(Boolean);
  return notes.length ? `${base} (${notes.join('; ')})` : base;
}

// #5814: what the Refund confirmation asks for an order sold on the buyer's tab and not yet collected (`onTab` on the row). The buyer has
// not been charged, so nothing is sent back to them: the order comes off their tab, and what the seller was sent for it at the sale is
// taken back.
export function tabRefundConfirmText(purchase) {
  return `Refund ${purchase.productName || 'this order'}? ${purchase.buyerLabel || 'The buyer'} has not been charged for it yet, so nothing is sent back to them: it comes off their tab, and what you were sent for it is taken back. This can't be undone.`;
}
