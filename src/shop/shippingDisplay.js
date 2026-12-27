// #4603 (part of #4394, shipping 6/8): what shipping costs is never a line of its own. The owner decided (2026-11-30) on the
// "included" reading: one price that already includes sending it to where the shopper is, so shipping always reads as free.
// The server's `totalCents` IS that one price (the commission, the shares, refunds and payouts all read it); `shippingCents`
// is the part of it that was shipping, used only to mark the checkout sheet. With no shipping (the cost is 0, which is every
// order while the server switch is off) all of this says exactly what it said before. `money` formats cents.

// The checkout sheet's summary: the name and the one price, marked as including shipping when some of it is.
// #5116: `totalCents` is what Pay charges. When the server added Washington sales tax (`taxCents`, 0 otherwise) the price line is the
// charge less that tax and one more line names the tax, so the sheet adds up to the Pay amount. With no tax it says what it always said.
import { paidByBankAmountText } from '../../shared/payment-copy.js'; // #5142

// #5135: a cart payment that carries the shopper's tab (`tabCents`, 0 otherwise) names it as its own line; the first line is the cart's price without it.
export function checkoutSummaryLines({ name, totalCents, shippingCents = 0, taxCents = 0, tabCents = 0 }, money) {
  const tax = Number.isInteger(taxCents) && taxCents > 0 ? taxCents : 0;
  const tab = Number.isInteger(tabCents) && tabCents > 0 ? tabCents : 0;
  const priceCents = totalCents - tax - tab;
  const lines = [shippingCents > 0 ? `${name} — ${money(priceCents)} (shipping included)` : `${name} — ${money(priceCents)}`];
  if (tab > 0) lines.push(`Your tab — ${money(tab)}`);
  if (tax > 0) lines.push(`Washington sales tax — ${money(tax)}`);
  return lines;
}

// One order's amount in My purchases: the one price.
// #5116: an order that carried Washington sales tax shows it beside the price (the price is still the one price; the tax is on top).
// #5142: the figure is what was paid for it. With the payment switch on `totalCents` is the price net of the card companies'
// charge, so a card payment's `chargedCents` (that price plus the charge, the price in the world) is what the buyer paid and
// what is shown; an order from a server that does not send it reads its total, as before. An order paid by bank says so and
// says what it did not cost, named as the card companies' charge.
export function orderAmountText({ totalCents, chargedCents, taxCents = 0, paymentMethod = 'card', bankDiscountCents = 0, priceModel = false }, money) {
  const paid = money(Number.isInteger(chargedCents) ? chargedCents : totalCents);
  // #5813: `priceModel` is the order's own (it was priced by the bank-price model), which changes how the saving is named.
  const amount = paymentMethod === 'bank' ? paidByBankAmountText(paid, Number.isInteger(bankDiscountCents) ? bankDiscountCents : 0, { priceModel: priceModel === true }) : paid;
  return Number.isInteger(taxCents) && taxCents > 0 ? `${amount} + ${money(taxCents)} Washington sales tax` : amount;
}
