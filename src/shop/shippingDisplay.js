// #4603 (part of #4394, shipping 6/8): what shipping costs is never a line of its own. The owner decided (2026-11-30) on the
// "included" reading: one price that already includes sending it to where the shopper is, so shipping always reads as free.
// The server still keeps the two figures apart, `totalCents` (the goods) and `shippingCents`, so the order, refunds and the
// seller's records stay exact; only what a shopper reads is one figure. With no shipping (the cost is 0, which is every order
// while the server switch is off) all of this says exactly what it said before. `money` formats cents.

// The checkout sheet's summary: the name and the one price, goods plus shipping, marked as including shipping.
export function checkoutSummaryLines({ name, goodsCents, shippingCents = 0 }, money) {
  if (!(shippingCents > 0)) return [`${name} — ${money(goodsCents)}`];
  return [`${name} — ${money(goodsCents + shippingCents)} (shipping included)`];
}

// One order's amount in My purchases: goods plus shipping as one figure.
export function orderAmountText({ totalCents, shippingCents = 0 }, money) {
  if (!(shippingCents > 0)) return money(totalCents);
  return money(totalCents + shippingCents);
}
