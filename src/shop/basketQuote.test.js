import { describe, expect, it } from 'vitest';
import { statusSentence, quoteLinesByInstance, expectedPrices, sellerTotals, basketPriceView, basketModelRows, linePriceText, basketTabView, basketTabResult, testLineNote, rememberSeenPrice, SEEN_PRICES_LIMIT } from './basketQuote.js';

// #4666
const money = (cents) => `$${(cents / 100).toFixed(2)}`;

describe('statusSentence', () => {
  it('says nothing for an ok line and a plain sentence for each refusal', () => {
    expect(statusSentence({ status: 'ok' }, money)).toBeNull();
    expect(statusSentence({ status: 'sold_out' }, money)).toBe('Sold out.');
    expect(statusSentence({ status: 'seller_not_selling' }, money)).toBe('This seller is not selling right now.');
    expect(statusSentence({ status: 'already_owned' }, money)).toBe('You already own this.');
    expect(statusSentence({ status: 'item_gone' }, money)).toBe('No longer on a lándlet.');
  });

  it('names the new price on a price change', () => {
    expect(statusSentence({ status: 'price_changed', unitPriceCents: 1250 }, money)).toBe('The price changed: now $12.50.');
  });

  it("uses the server's message for a status it does not know, never nothing", () => {
    expect(statusSentence({ status: 'future_status', message: 'Because.' }, money)).toBe('Because.');
    expect(statusSentence({ status: 'cannot_buy' }, money)).toBe("This can't be bought right now.");
  });
});

describe('expectedPrices', () => {
  const quote = { lines: [
    { instanceId: 'a', status: 'ok', unitPriceCents: 500 },
    { instanceId: 'b', status: 'price_changed', unitPriceCents: 900 },
    { instanceId: 'c', status: 'sold_out' },
  ] };

  it('remembers ok lines only, so a changed price stays flagged until accepted', () => {
    expect(expectedPrices(quote)).toEqual([['a', 500]]);
  });

  it('adds what the person accepted, and stops at the twenty the route takes', () => {
    expect(expectedPrices(quote, new Map([['b', 900]]))).toEqual([['b', 900], ['a', 500]]);
    const many = { lines: Array.from({ length: 30 }, (_, i) => ({ instanceId: `i${i}`, status: 'ok', unitPriceCents: 100 })) };
    expect(expectedPrices(many)).toHaveLength(20);
  });
});

describe('quote lookups', () => {
  it('finds a line and a seller by their ids', () => {
    const quote = { lines: [{ instanceId: 'a' }], sellers: [{ sellerId: 's1', goodsCents: 500 }] };
    expect(quoteLinesByInstance(quote).get('a')).toEqual({ instanceId: 'a' });
    expect(sellerTotals(quote, 's1').goodsCents).toBe(500);
    expect(sellerTotals(quote, 's2')).toBeNull();
    expect(sellerTotals(null, 's1')).toBeNull();
  });
});

// #4970: what the leaf says about the price. Shipping is inside the price (owner, 2026-11-30): with a saved address the Total is the
// one price the sheet carries, marked like the sheet; with something shipped and no address there is no final amount to state.
describe('basketPriceView', () => {
  const quote = (over = {}) => ({ payable: true, totals: { goodsCents: 9000, shippingCents: 0, totalCents: 9000 }, ...over });

  it('reads exactly as before without the server\'s two flags (the switch is off, or nothing was asked)', () => {
    expect(basketPriceView(quote(), money)).toEqual({ total: 'Total $90.00', pay: 'Pay $90.00', totalNote: null });
    expect(basketPriceView(quote({ payable: false }), money)).toEqual({ total: 'Total $90.00', pay: 'Pay', totalNote: null });
    expect(basketPriceView(quote({ payable: false, totals: { goodsCents: 0, shippingCents: 0, totalCents: 0 } }), money)).toEqual({ total: null, pay: 'Pay', totalNote: null });
    expect(basketPriceView(null, money)).toEqual({ total: null, pay: 'Pay', totalNote: null });
  });

  it('with a saved address, the Total and Pay are the one price and the Total says shipping is in it', () => {
    const priced = quote({ shippingIncluded: true, needsDestination: false, totals: { goodsCents: 9000, shippingCents: 2050, totalCents: 11050 } });
    expect(basketPriceView(priced, money)).toEqual({ total: 'Total $110.50 (shipping included)', pay: 'Pay $110.50', totalNote: null });
  });

  it('a cart whose total is 0 says it takes the products, not Pay $0.00 (#5769)', () => {
    const free = quote({ totals: { goodsCents: 0, shippingCents: 0, totalCents: 0 } });
    expect(basketPriceView(free, money)).toEqual({ total: 'Total $0.00', pay: 'Get for free', totalNote: null });
  });

  it('is not marked when shipping adds nothing (a free zone, a digital good)', () => {
    expect(basketPriceView(quote({ shippingIncluded: false, needsDestination: false }), money)).toEqual({ total: 'Total $90.00', pay: 'Pay $90.00', totalNote: null });
  });

  it('draws no Total and no amount on Pay when something is shipped and there is no address, so no price grows at the sheet', () => {
    expect(basketPriceView(quote({ needsDestination: true, shippingIncluded: false }), money)).toEqual({ total: null, pay: 'Pay', totalNote: 'Total shown once we know where it is going.' });
  });
});

// #5138: with the address known each shipped line carries its own shipping, so the lines add up to the Total.
describe('linePriceText', () => {
  const priced = { shippingIncluded: true, needsDestination: false };
  it('adds a line\'s own shipping to its price, and the lines sum to the Total', () => {
    const lines = [{ unitPriceCents: 15900, lineTotalCents: 15900, lineShippingCents: 1000 }, { unitPriceCents: 2400, lineTotalCents: 2400 }];
    expect(linePriceText(lines[0], priced, money)).toBe('$159.00 each · $169.00 (shipping included)');
    expect(linePriceText(lines[1], priced, money)).toBe('$24.00 each · $24.00');
    const sum = lines.reduce((n, l) => n + l.lineTotalCents + (l.lineShippingCents || 0), 0);
    expect(sum).toBe(19300);
  });
  it('shows the product price alone before the address is known or with the switch off', () => {
    const line = { unitPriceCents: 15900, lineTotalCents: 15900, lineShippingCents: 1000 };
    expect(linePriceText(line, { shippingIncluded: true, needsDestination: true }, money)).toBe('$159.00 each · $159.00');
    expect(linePriceText(line, {}, money)).toBe('$159.00 each · $159.00');
  });
});

describe('basketModelRows (#5813)', () => {
  const m = (c) => `$${(c / 100).toFixed(2)}`;
  const priced = (totals, extra = {}) => ({ payable: true, totals: { goodsCents: 2050, shippingCents: 0, totalCents: 2020, ...totals }, ...extra });
  it('says the one card charge saved and the cart by bank, when the quote carries the model\'s figures', () => {
    expect(basketModelRows(priced({ oneChargeDiscountCents: 30, bankTotalCents: 1950 }), m)).toEqual({ discount: 'One card charge per payment: \u2212$0.30', bank: 'By bank $19.50' });
  });
  it('adds nothing with the model off (no figures), for a cart of one (no discount), or a bank total under 50 cents', () => {
    expect(basketModelRows(priced({}), m)).toEqual({ discount: null, bank: null });
    expect(basketModelRows(priced({ oneChargeDiscountCents: 0, bankTotalCents: 1950 }), m)).toEqual({ discount: null, bank: 'By bank $19.50' });
    expect(basketModelRows(priced({ oneChargeDiscountCents: 30, bankTotalCents: 49 }), m)).toEqual({ discount: 'One card charge per payment: \u2212$0.30', bank: null });
    expect(basketModelRows(null, m)).toEqual({ discount: null, bank: null });
  });
  it('is not drawn while the Total is not (the destination is still open)', () => {
    expect(basketModelRows(priced({ oneChargeDiscountCents: 30, bankTotalCents: 1950 }, { needsDestination: true }), m)).toEqual({ discount: null, bank: null });
  });
});

describe('basketTabView (#5784): the pay button of a cart the server offers the tab for', () => {
  const m = (c) => `$${(c / 100).toFixed(2)}`;
  const cart = (tabOffer, extra = {}) => ({ payable: true, totals: { totalCents: 46 }, ...(tabOffer ? { tabOffer } : {}), ...extra });
  it('is nothing without an offer, for a cart that cannot be paid, or for a refusal (the cart then pays, and is refused, as it always was)', () => {
    expect(basketTabView(cart(null), m, 50)).toBeNull();
    expect(basketTabView(cart({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 15 }, { payable: false }), m, 50)).toBeNull();
    expect(basketTabView(cart({ action: 'refuse', hasCard: true, reason: 'tab_failed' }), m, 50)).toBeNull();
    expect(basketTabView(null, m, 50)).toBeNull();
  });
  it('a cart that goes on the tab, under the price model: the button names what goes on, and the line says why and that nothing is charged', () => {
    const view = basketTabView(cart({ action: 'add', hasCard: true, tabCents: 3, newTabCents: 18, bankCents: 15, capCents: 18 }), m, 50);
    expect(view.pay).toBe('Put $0.15 on my tab');
    expect(view.note).toBe("This is too small to charge to a card on its own, so it goes on your tab at its price without the card companies' charge, and is yours at once. Nothing is charged yet.");
  });
  it('names the sales tax in it, and names no figure while the tax is not known yet', () => {
    expect(basketTabView(cart({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 20, bankCents: 18, capCents: 18, taxCents: 2 }), m, 50))
      .toMatchObject({ pay: 'Put $0.20 on my tab', note: expect.stringMatching(/ \$0\.02 of that is Washington sales tax\.$/) });
    const open = basketTabView(cart({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 18, bankCents: 18, capCents: 18, taxUnknown: true }), m, 50);
    expect(open.pay).toBe('Put on my tab');
    expect(open.note).not.toMatch(/sales tax/);
  });
  it('a cart that collects the tab: the button is the one charge, and the line says the saved card is charged for the tab and the cart', () => {
    expect(basketTabView(cart({ action: 'charge', hasCard: true, tabCents: 10, chargeCents: 50, bankCents: 9, capCents: 18 }), m, 50)).toEqual({
      pay: 'Pay $0.50',
      note: 'This takes your tab past $0.18, so your saved card is charged once for what is on your tab and this cart.',
    });
    expect(basketTabView(cart({ action: 'charge', hasCard: false, tabCents: 10, chargeCents: 50, bankCents: 9, capCents: 18, taxUnknown: true }), m, 50)).toEqual({
      pay: 'Pay',
      note: 'This takes your tab past $0.18, so the card you save for your tab is charged once for what is on your tab and this cart.',
    });
  });
  it('before the price model (no cap in the offer) the words are the tab as built: prices in the world, collected at the card minimum', () => {
    expect(basketTabView(cart({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 40 }), m, 50)).toEqual({
      pay: 'Put $0.40 on my tab',
      note: 'This is too small to charge to a card on its own, so it goes on your tab and is yours at once. Nothing is charged yet.',
    });
    expect(basketTabView(cart({ action: 'charge', hasCard: true, tabCents: 40, chargeCents: 55 }), m, 50).note)
      .toBe('With what is on your tab this reaches $0.50, so your saved card is charged once for what is on your tab and this cart.');
  });
});

describe('basketTabResult (#5784): what is said once the cart went on the tab or collected it', () => {
  const m = (c) => `$${(c / 100).toFixed(2)}`;
  it('on the tab: what went on, in dollars, that nothing is charged, and what the tab is now', () => {
    expect(basketTabResult({ onTab: true, tabCents: 18, addedCents: 15 }, m)).toEqual({ title: 'Yours now', message: '$0.15 went on your tab; nothing is charged yet. Your tab is now $0.18.' });
    expect(basketTabResult({ onTab: true, tabCents: 20, addedCents: 20, taxCents: 2 }, m).message).toBe('$0.20 went on your tab; nothing is charged yet. $0.02 of that is Washington sales tax. Your tab is now $0.20.');
    expect(basketTabResult({ onTab: true, tabCents: 40 }, m).message).toBe('It went on your tab; nothing is charged yet. Your tab is now $0.40.');
  });
  it('says so when part of the cart could not go on', () => {
    expect(basketTabResult({ onTab: true, tabCents: 14, addedCents: 9, remaining: 1 }, m).message)
      .toBe('$0.09 went on your tab; nothing is charged yet. Your tab is now $0.14. The rest of your cart could not go on your tab right now and is still in your cart.');
  });
  it('collected: what the saved card was charged for the cart and the tab together', () => {
    expect(basketTabResult({ onTab: false, charged: true, chargedCents: 50 }, m).message).toBe('Your saved card was charged $0.50 for this cart and what was on your tab.');
    expect(basketTabResult({ onTab: false, charged: true, chargedCents: 55, taxCents: 4 }, m).message).toBe('Your saved card was charged $0.55 for this cart and what was on your tab. $0.04 of that is Washington sales tax.');
    expect(basketTabResult({ onTab: false, charged: true }, m).message).toBe('Your saved card was charged for this cart and what was on your tab.');
  });
});

describe('an admin\'s test purchase in the cart (#5784)', () => {
  const m = (c) => `$${(c / 100).toFixed(2)}`;
  const test = { instanceId: 'a', status: 'ok', unitPriceCents: 8900, paysWithCard: false, testPurchase: true, payoutsState: 'none' };
  it('the line says it is a test and why, in the words Buy\'s confirmation used', () => {
    expect(testLineNote(test)).toBe('This seller has not set up payouts, so this is a test purchase: no card is asked for and nothing is charged.');
    expect(testLineNote({ ...test, payoutsState: 'checking' })).toBe("This seller's payouts are still being checked, so this is a test purchase: no card is asked for and nothing is charged.");
    expect(testLineNote({ ...test, payoutsState: 'needs_step' })).toMatch(/one more step is waiting/);
  });
  it('says nothing for any other line', () => {
    expect(testLineNote({ instanceId: 'b', status: 'ok', unitPriceCents: 8900, paysWithCard: true })).toBeNull();
    expect(testLineNote({ ...test, status: 'sold_out' })).toBeNull();
    expect(testLineNote(null)).toBeNull();
  });
  it('a cart of only test lines is not "free": the button says it is a test; a free cart still says Get for free', () => {
    expect(basketPriceView({ payable: true, lines: [test], totals: { goodsCents: 0, shippingCents: 0, totalCents: 0 } }, m).pay).toBe('Buy as a test');
    expect(basketPriceView({ payable: true, lines: [{ instanceId: 'f', status: 'ok', unitPriceCents: 0, paysWithCard: false }], totals: { goodsCents: 0, shippingCents: 0, totalCents: 0 } }, m).pay).toBe('Get for free');
  });
  it('a shipped test product with no address yet still says so: nothing will be charged wherever it goes', () => {
    expect(basketPriceView({ payable: true, needsDestination: true, lines: [{ ...test, requiresShippingAddress: true }], totals: { goodsCents: 0, shippingCents: 0, totalCents: 0 } }, m))
      .toEqual({ total: 'Total $0.00', pay: 'Buy as a test', totalNote: null });
  });
  it('with a paid line beside it the button is the charge, which leaves the test line out', () => {
    expect(basketPriceView({ payable: true, lines: [test, { instanceId: 'p', status: 'ok', unitPriceCents: 2070, paysWithCard: true }], totals: { goodsCents: 2070, shippingCents: 0, totalCents: 2070 } }, m).pay).toBe('Pay $20.70');
  });
});

// #5969: the price seen on the card at Add to cart is what the cart's first quote expects.
describe('rememberSeenPrice', () => {
  it('keeps the price the card showed, and the cart sends it as that line expected price', () => {
    const seen = new Map();
    rememberSeenPrice(seen, 'a', 500);
    expect(expectedPrices(null, seen)).toEqual([['a', 500]]);
    // The first quote then finds the line at 900: it is flagged, and the flagged price is not forgotten.
    const quote = { lines: [{ instanceId: 'a', status: 'price_changed', unitPriceCents: 900 }] };
    expect(expectedPrices(quote, seen)).toEqual([['a', 500]]);
    // Accepting it replaces what was seen, so the next opening does not mark it again.
    rememberSeenPrice(seen, 'a', 900);
    expect(expectedPrices(quote, seen)).toEqual([['a', 900]]);
  });
  it('a free product is remembered at 0; a missing or invalid price is not', () => {
    const seen = new Map();
    rememberSeenPrice(seen, 'free', 0);
    rememberSeenPrice(seen, 'none', undefined);
    rememberSeenPrice(seen, 'bad', -1);
    rememberSeenPrice(seen, 'frac', 1.5);
    rememberSeenPrice(seen, '', 100);
    expect([...seen]).toEqual([['free', 0]]);
  });
  it('is bounded to the twenty the quote route reads, dropping the oldest, and adding again moves a product to the end', () => {
    const seen = new Map();
    for (let i = 0; i < SEEN_PRICES_LIMIT + 3; i += 1) rememberSeenPrice(seen, `p${i}`, i);
    expect(seen.size).toBe(SEEN_PRICES_LIMIT);
    expect(seen.has('p0')).toBe(false);
    expect(seen.has(`p${SEEN_PRICES_LIMIT + 2}`)).toBe(true);
    rememberSeenPrice(seen, 'p3', 77);
    expect([...seen].at(-1)).toEqual(['p3', 77]);
  });
});
