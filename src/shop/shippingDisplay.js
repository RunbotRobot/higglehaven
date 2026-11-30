// #4603 (part of #4394, shipping 6/8): what shipping costs is never a line of its own. The owner decided (2026-11-30) on the
// "included" reading: one price that already includes sending it to where the shopper is, so shipping always reads as free.
// The server's `totalCents` IS that one price (the commission, the shares, refunds and payouts all read it); `shippingCents`
// is the part of it that was shipping, used only to mark the checkout sheet. With no shipping (the cost is 0, which is every
// order while the server switch is off) all of this says exactly what it said before. `money` formats cents.

// The checkout sheet's summary: the name and the one price, marked as including shipping when some of it is.
export function checkoutSummaryLines({ name, totalCents, shippingCents = 0 }, money) {
  if (!(shippingCents > 0)) return [`${name} — ${money(totalCents)}`];
  return [`${name} — ${money(totalCents)} (shipping included)`];
}

// One order's amount in My purchases: the one price.
export function orderAmountText({ totalCents }, money) {
  return money(totalCents);
}
