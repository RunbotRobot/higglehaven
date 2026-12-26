import { describe, expect, it } from 'vitest';
import { statusSentence, quoteLinesByInstance, expectedPrices, sellerTotals, basketPriceView, basketModelRows, linePriceText } from './basketQuote.js';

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
