// #4666 (Basket 8/8, slice 1, part of #4604): pure helpers for showing what the server quoted for a basket
// (GET /api/basket/quote, #4613), apart from the leaf so they test without a page. The server prices and judges
// every line; this only reads what it answered and says it plainly. Nothing here moves money.
import { testPurchaseSentence } from '../account/testPurchase.js'; // #5784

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

// #5969 (from the second read of #5784): the price a person saw on the product's card when they tapped Add to cart. The cart sends it as
// the expected price of that line, so a price that moved before the cart opened is marked "The price changed" like one that moves while it is
// open (the Buy button used to send the card's price for the same purpose). Kept for this page's life, newest last, and no more than the
// 20 the quote route reads; a price the person accepted in the cart replaces it, so a second opening does not mark it again.
export const SEEN_PRICES_LIMIT = 20;
export function rememberSeenPrice(seen, instanceId, cents) {
  if (!instanceId || !Number.isInteger(cents) || cents < 0) return seen;
  seen.delete(instanceId);
  seen.set(instanceId, cents);
  while (seen.size > SEEN_PRICES_LIMIT) seen.delete(seen.keys().next().value);
  return seen;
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
  // #5784: a cart of nothing but an admin's test purchases (and free products) charges nothing wherever it is sent, so its Total is
  // not waiting on a destination, and its button says it is a test: such a product is priced, so "Get for free" would not be true.
  const testOnly = quote.payable === true && totals.totalCents === 0 && hasTestLine(quote);
  const open = quote.needsDestination === true && !testOnly;
  const marked = quote.shippingIncluded === true && totals.shippingCents > 0;
  const showTotal = !open && (quote.payable || totals.totalCents > 0);
  return {
    total: showTotal ? `Total ${money(totals.totalCents)}${marked ? ' (shipping included)' : ''}` : null,
    // #5769: a cart whose total is 0 takes its products with nothing to pay, so the button says that, not "Pay $0.00".
    pay: quote.payable && !open ? (totals.totalCents === 0 ? (testOnly ? 'Buy as a test' : 'Get for free') : `Pay ${money(totals.totalCents)}`) : 'Pay',
    // #5138: where the Total would be, say why it is not there (a surface never looks unfinished without saying why).
    totalNote: open && quote.payable ? 'Total shown once we know where it is going.' : null,
  };
}

// #5784: an admin's test purchase in the cart (`testPurchase` on a quote line: a priced product from a seller whose payouts are not
// finished, which only an admin is ever offered). The line says so, with why, in the sentence Buy's confirmation used (#5120, #5493);
// such a line is in no total, and nothing is charged for it.
function hasTestLine(quote) {
  return (quote?.lines || []).some((line) => line.status === 'ok' && line.testPurchase === true);
}
export function testLineNote(quoteLine) {
  if (!quoteLine || quoteLine.status !== 'ok' || quoteLine.testPurchase !== true) return null;
  return testPurchaseSentence(quoteLine.payoutsState);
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

// #5784: what the cart's pay button and the line under it say when the server offers the tab for this cart (`quote.tabOffer`, sent only
// while tabs are on and the cart is too small for a card and made of products a tab takes), or null (then the cart pays as it always did).
// `add`: the cart goes on the tab and nothing is charged; the figure is what it adds to the tab (its prices without what a card adds, and
// their tax), left out while the tax is not known yet. `charge`: with the tab it reaches a payment a card can take, and the saved card is
// charged once for both, with no sheet in between, which is why the line says so before the tap. `capCents` (the price model's tabs) picks
// the model's words. A `refuse` (a tab being charged, or one whose card refused) draws nothing here: the cart's own refusal says it.
export function basketTabView(quote, money, minimumCents) {
  const offer = quote?.tabOffer;
  if (!offer || quote.payable !== true || (offer.action !== 'add' && offer.action !== 'charge')) return null;
  const model = Number.isInteger(offer.capCents);
  const taxNote = Number.isInteger(offer.taxCents) && offer.taxCents > 0 ? ` ${money(offer.taxCents)} of that is Washington sales tax.` : '';
  if (offer.action === 'add') {
    const adds = Number.isInteger(offer.newTabCents) && Number.isInteger(offer.tabCents) ? offer.newTabCents - offer.tabCents : null;
    const known = adds !== null && adds > 0 && offer.taxUnknown !== true;
    return {
      pay: known ? `Put ${money(adds)} on my tab` : 'Put on my tab',
      note: (model
        ? "This is too small to charge to a card on its own, so it goes on your tab at its price without the card companies' charge, and is yours at once. Nothing is charged yet."
        : 'This is too small to charge to a card on its own, so it goes on your tab and is yours at once. Nothing is charged yet.')
        + (known ? taxNote : ''),
    };
  }
  const known = Number.isInteger(offer.chargeCents) && offer.taxUnknown !== true;
  const card = offer.hasCard ? 'your saved card' : 'the card you save for your tab';
  const why = model ? `This takes your tab past ${money(offer.capCents)}` : `With what is on your tab this reaches ${money(minimumCents)}`;
  return {
    pay: known ? `Pay ${money(offer.chargeCents)}` : 'Pay',
    note: `${why}, so ${card} is charged once for what is on your tab and this cart.${known ? taxNote : ''}`,
  };
}

// #5784: what the shopper is told once a cart went on the tab or collected it (the server's `tab` answer). The products are theirs; the
// money is said in dollars where the result is read. `remaining`: a line that could not go on (another purchase reached the tab first).
export function basketTabResult(tab, money) {
  const taxCents = Number.isInteger(tab?.taxCents) && tab.taxCents > 0 ? tab.taxCents : 0;
  const tax = taxCents > 0 ? ` ${money(taxCents)} of that is Washington sales tax.` : '';
  if (tab?.charged) {
    return {
      title: 'Yours now',
      message: Number.isInteger(tab.chargedCents)
        ? `Your saved card was charged ${money(tab.chargedCents)} for this cart and what was on your tab.${tax}`
        : `Your saved card was charged for this cart and what was on your tab.${tax}`,
    };
  }
  const went = Number.isInteger(tab?.addedCents) ? `${money(tab.addedCents)} went on your tab` : 'It went on your tab';
  const owed = Number.isInteger(tab?.tabCents) ? ` Your tab is now ${money(tab.tabCents)}.` : '';
  const rest = Number.isInteger(tab?.remaining) && tab.remaining > 0 ? ' The rest of your cart could not go on your tab right now and is still in your cart.' : '';
  return { title: 'Yours now', message: `${went}; nothing is charged yet.${tax}${owed}${rest}` };
}
