// #4958 (part of #4603): the product card's price for a shopper whose saved address the product is sent to. The owner decided
// (2026-11-30) that shipping is inside the price, so the card says the one price the payment sheet and the order will carry,
// marked the same way the sheet marks it ("(shipping included)"). With no figure from the server (the switch is off, no saved
// address, a digital good, a destination with no cost) the card's own price text is returned unchanged. `money` formats cents.
export function cardPriceText(priceText, quote, money) {
  const total = quote?.shippingIncluded?.totalCents;
  if (!priceText || !Number.isInteger(total) || total <= 0) return priceText;
  return `${money(total)} (shipping included)`;
}

// #4958: which answer may paint the card. Every ask (a card opening, the shopper's saved addresses changing) takes a new ticket, and an
// answer paints only with the latest ticket and only while the card it was asked for is still the open one, so a late answer for a card
// that has since closed or been replaced, or one overtaken by a newer ask, never paints.
export function createCardPriceGate() {
  let latest = 0;
  return {
    begin() { latest += 1; return latest; },
    accepts(ticket, review, openReview) { return ticket === latest && review != null && review === openReview; },
  };
}
