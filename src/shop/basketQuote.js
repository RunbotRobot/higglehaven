// #4666 (Basket 8/8, slice 1, part of #4604): pure helpers for showing what the server quoted for a basket
// (GET /api/basket/quote, #4613), apart from the leaf so they test without a page. The server prices and judges
// every line; this only reads what it answered and says it plainly. Nothing here moves money.

// The sentence for a line whose status is not "ok", or null for an ok line. `money` formats cents (the leaf passes
// formatPriceCents). A status this build does not know says the server's own message, never nothing.
export function statusSentence(line, money) {
  switch (line.status) {
    case 'ok': return null;
    case 'price_changed': return `The price changed: now ${money(line.unitPriceCents)}.`;
    case 'sold_out': return 'Sold out.';
    case 'seller_not_selling': return 'This seller is not selling right now.';
    case 'not_for_sale': return 'Not for sale right now.';
    case 'seller_not_ready': return 'This seller cannot take payments yet.';
    case 'already_owned': return 'You already own this.';
    case 'item_gone': return 'No longer on a lándlet.';
    default: return line.message || "This can't be bought right now.";
  }
}

// The quote's lines by the item they belong to.
export function quoteLinesByInstance(quote) {
  const byInstance = new Map();
  for (const line of quote?.lines || []) byInstance.set(line.instanceId, line);
  return byInstance;
}

// What the person last saw, for `?expected=`: every ok line's unit price from the previous quote, up to the 20 the
// route accepts. A price_changed line is deliberately not remembered, so it stays flagged until the person accepts it.
export function expectedPrices(quote, accepted = new Map()) {
  const seen = new Map(accepted);
  for (const line of quote?.lines || []) {
    if (line.status === 'ok' && Number.isInteger(line.unitPriceCents)) seen.set(line.instanceId, line.unitPriceCents);
  }
  return [...seen].slice(0, 20);
}

// One seller's figures from the quote, or null when the quote has none for that seller (every line refused).
export function sellerTotals(quote, sellerId) {
  return (quote?.sellers || []).find((seller) => (seller.sellerId ?? '') === (sellerId ?? '')) || null;
}

// #4970 (part of #4603): what the leaf says about the price. The owner decided that shipping is inside the price, so with a saved
// address the Total is the one price the payment sheet will carry, marked the same way the sheet marks it ("(shipping included)").
// With something shipped and no address to price it for, the quote is the goods alone and not a final amount: the leaf draws no
// Total and Pay names no amount (as for a basket with nothing buyable, #4710) rather than showing a price that grows at the sheet.
// Without the server's two flags (the switch is off) the figures read exactly as before. `money` formats cents.
export function basketPriceView(quote, money) {
  const totals = quote?.totals;
  if (!totals) return { total: null, pay: 'Pay', totalNote: null };
  const open = quote.needsDestination === true;
  const marked = quote.shippingIncluded === true && totals.shippingCents > 0;
  const showTotal = !open && (quote.payable || totals.totalCents > 0);
  return {
    total: showTotal ? `Total ${money(totals.totalCents)}${marked ? ' (shipping included)' : ''}` : null,
    // #5769: a cart whose total is 0 takes its products with nothing to pay, so the button says that, not "Pay $0.00".
    pay: quote.payable && !open ? (totals.totalCents === 0 ? 'Get for free' : `Pay ${money(totals.totalCents)}`) : 'Pay',
    // #5138: where the Total would be, say why it is not there (a surface never looks unfinished without saying why).
    totalNote: open && quote.payable ? 'Total shown once we know where it is going.' : null,
  };
}

// #5813 (part of #5795, the price model): the two extra rows of a cart's totals, only while the quote carries the model's figures
// (`oneChargeDiscountCents`, `bankTotalCents`; the server sends them only while the model is on, so with it off both are null and the
// cart reads as it always did). A cart is one payment, so one flat card charge is shared by all its products: the discount row says how much
// less the cart costs by card than its lines read one by one; the bank row is the cart by bank, offered from 50 cents (a bank payment's
// least). Shown only while the Total is, so an unfinished cart never reads as priced.
export const LEAST_BANK_CART_CENTS = 50;
export function basketModelRows(quote, money) {
  const totals = quote?.totals;
  const none = { discount: null, bank: null };
  if (!totals || quote.needsDestination === true || !(quote.payable || totals.totalCents > 0)) return none;
  const off = totals.oneChargeDiscountCents;
  const bank = totals.bankTotalCents;
  return {
    discount: Number.isInteger(off) && off > 0 ? `One card charge per payment: \u2212${money(off)}` : null,
    bank: Number.isInteger(bank) && bank >= LEAST_BANK_CART_CENTS ? `By bank ${money(bank)}` : null,
  };
}

// #5138: a line's price text. With the address known, a shipped line shows its own price with its shipping in it, so the lines add up to the
// Total and no separate shipping line is needed ("Shipping is inside the price"). Before then it shows the product price as before.
export function linePriceText(quoteLine, quote, money) {
  const ship = quote && quote.shippingIncluded === true && quote.needsDestination !== true && Number.isInteger(quoteLine.lineShippingCents) ? quoteLine.lineShippingCents : 0;
  const total = quoteLine.lineTotalCents + ship;
  return `${money(quoteLine.unitPriceCents)} each · ${money(total)}${ship > 0 ? ' (shipping included)' : ''}`;
}
