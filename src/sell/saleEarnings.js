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
  const refunded = Number(purchase.refundedAmountCents || 0);
  return Math.max(0, Math.round((gross * (total - refunded)) / total));
}

// #4984: the summary line of a sale. When part of the total was shipping (the order's own record, kept since #4812), the
// seller is told how much, so quantity x price not equalling the total is explained; an order with no shipping reads as
// before. `formatPrice` is the app's price formatter, passed in so this stays pure.
export function saleSummaryText(purchase, formatPrice) {
  const base = `${purchase.buyerLabel || 'Anonymous'} — ${purchase.quantity}x, ${formatPrice(purchase.totalCents)} total`;
  const shippingCents = Number(purchase.shippingCents) || 0;
  return shippingCents > 0 ? `${base} (includes ${formatPrice(shippingCents)} shipping)` : base;
}
