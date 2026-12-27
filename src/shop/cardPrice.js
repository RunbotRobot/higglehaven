// #4958 (part of #4603): the product card's price for a shopper whose saved address the product is sent to. The owner decided
// (2026-11-30) that shipping is inside the price, so the card says the one price the payment sheet and the order will carry,
// marked the same way the sheet marks it ("(shipping included)"). With no figure from the server (the switch is off, no saved
// address, a digital good, a destination with no cost) the card's own price text is returned unchanged. `money` formats cents.
export function cardPriceText(priceText, quote, money) {
  const total = quote?.shippingIncluded?.totalCents;
  if (!priceText || !Number.isInteger(total) || total <= 0) return priceText;
  return `${money(total)} (shipping included)`;
}

// #5813 (part of #5795, the price model): where the bank can be offered, the card's price is followed by the bank price, "$20.70 · $20.00 by
// bank". The quote says it only while the model is on (`unitBankPriceCents`, or `shippingIncluded.bankCents` when shipping is in the price),
// so with the switch off nothing is added. A bank payment can be 50 cents or more; a product under that is card only and shows no bank price.
export const LEAST_BANK_PAYMENT_CENTS = 50;
export function bankPriceCentsOf(quote) {
  const bank = Number.isInteger(quote?.shippingIncluded?.bankCents) ? quote.shippingIncluded.bankCents : quote?.unitBankPriceCents;
  return Number.isInteger(bank) && bank >= LEAST_BANK_PAYMENT_CENTS ? bank : null;
}
export function withBankPrice(text, quote, money) {
  const bank = bankPriceCentsOf(quote);
  return text && bank !== null ? `${text} \u00b7 ${money(bank)} by bank` : text;
}

// #5813: a product small enough for a tab (the quote's tab offer says `add`, and `bankCents` while the model is on) goes on the tab at
// its price without what a card adds, so the card says that figure beside the price: "$0.41 · $0.10 on your tab". The offer is only
// made while tabs are on, to a shopper the product can be sold to that way, so with either switch off nothing is added.
export function withTabPrice(text, quote, money) {
  const offer = quote?.tabOffer;
  if (!text || offer?.action !== 'add' || !Number.isInteger(offer.bankCents) || offer.bankCents <= 0) return text;
  return `${text} \u00b7 ${money(offer.bankCents)} on your tab`;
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
