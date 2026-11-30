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
  // #4812: the shipping the buyer paid is the seller's whole (no commission on it) unless the order is refunded in full.
  const shipping = refunded >= total ? 0 : Number(purchase.shippingCents || 0);
  return Math.max(0, Math.round((gross * (total - refunded)) / total)) + shipping;
}

// #4812: the order's amount on the seller's sale row: goods, and the shipping beside it when the buyer paid some.
export function saleAmountText(purchase, money) {
  const shipping = Number(purchase.shippingCents || 0);
  if (!(shipping > 0)) return `${money(purchase.totalCents)} total`;
  return `${money(purchase.totalCents)} + ${money(shipping)} shipping`;
}

// #4812: what the seller's Refund confirmation says about the amount: a card order sends back 99% of the goods and all of
// the shipping, so the sentence names both (the server says the figure, `refundCents`).
export function refundAmountText(purchase, money) {
  const amount = money(purchase.refundCents ?? purchase.totalCents);
  if (purchase.refundCents == null) return amount;
  const shipping = Number(purchase.shippingCents || 0);
  if (shipping > 0) return `${amount} (99% of ${money(purchase.totalCents)}, plus ${money(shipping)} shipping in full)`;
  return purchase.refundCents !== purchase.totalCents ? `${amount} (99% of ${money(purchase.totalCents)})` : amount;
}
