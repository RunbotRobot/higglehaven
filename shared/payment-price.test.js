import { describe, expect, it } from 'vitest';
import { cardChargeCents, splitCardCharge, bankPaymentAvailable, paymentFigures, BANK_MINIMUM_CENTS } from './payment-price.js';

// #5139 (part of #5126): one price, with a discount for paying by bank that is exactly what the card companies charge.
describe('the card companies\' charge on a payment (#5139)', () => {
  it('is 2.9% rounded to the nearest cent plus 30 cents, matching the first real sale (31 cents on 50)', () => {
    expect(cardChargeCents(50)).toBe(31);
    expect(cardChargeCents(100)).toBe(33);
    expect(cardChargeCents(500)).toBe(45); // 14.5 rounds up
    expect(cardChargeCents(1000)).toBe(59);
    expect(cardChargeCents(5000)).toBe(175);
    expect(cardChargeCents(10000)).toBe(320);
  });

  it('is nothing on a free product and never more than the payment', () => {
    expect(cardChargeCents(0)).toBe(0);
    expect(cardChargeCents(1)).toBe(1);
    expect(cardChargeCents(30)).toBe(30);
    expect(cardChargeCents(31)).toBe(31);
    expect(cardChargeCents(32)).toBe(31);
    for (const bad of [-1, 1.5, NaN, null, undefined, '100']) expect(cardChargeCents(bad)).toBe(0);
  });

  it('agrees with the plain formula at every amount up to $300', () => {
    for (let cents = 31; cents <= 30000; cents += 1) {
      expect(cardChargeCents(cents)).toBe(Math.round((cents * 29) / 1000 + 1e-9) + 30);
    }
  });
});

describe('one line, by the way of paying (#5139)', () => {
  it('a card pays the price in the world; a bank pays it less the charge; both are priced on the same net figure', () => {
    const card = paymentFigures(1000, 'card');
    const bank = paymentFigures(1000, 'bank');
    expect(card).toEqual({ method: 'card', listedCents: 1000, priceCents: 941, cardChargeCents: 59, bankDiscountCents: 0, chargedCents: 1000 });
    expect(bank).toEqual({ method: 'bank', listedCents: 1000, priceCents: 941, cardChargeCents: 0, bankDiscountCents: 59, chargedCents: 941 });
    expect(card.priceCents + card.cardChargeCents).toBe(card.chargedCents);
    expect(bank.chargedCents + bank.bankDiscountCents).toBe(bank.listedCents);
  });

  it('takes a cart line\'s given share of the charge instead of working one out', () => {
    expect(paymentFigures(1000, 'bank', 44)).toMatchObject({ priceCents: 956, bankDiscountCents: 44, chargedCents: 956 });
    expect(paymentFigures(1000, 'card', 0)).toMatchObject({ priceCents: 1000, cardChargeCents: 0, chargedCents: 1000 });
  });

  it('refuses a way of paying it does not know, and a share that is not whole cents within the line', () => {
    expect(() => paymentFigures(1000, 'cash')).toThrow(RangeError);
    expect(() => paymentFigures(1000, undefined)).toThrow(RangeError);
    expect(() => paymentFigures(1000, 'card', 1001)).toThrow(RangeError);
    expect(() => paymentFigures(1000, 'card', -1)).toThrow(RangeError);
    expect(() => paymentFigures(1000, 'card', 1.5)).toThrow(RangeError);
    expect(() => paymentFigures(10.5, 'card')).toThrow(RangeError);
  });

  it('a free line is free either way', () => {
    expect(paymentFigures(0, 'bank')).toMatchObject({ priceCents: 0, bankDiscountCents: 0, chargedCents: 0 });
  });
});

describe('a cart is one payment: one charge, split over its lines (#5139)', () => {
  it('works the charge out once on the card total, so two $10.00 products save 88 cents and not 2 x 59', () => {
    const split = splitCardCharge([{ listedCents: 1000, key: 'a' }, { listedCents: 1000, key: 'b' }]);
    expect(split).toEqual({ cardTotalCents: 2000, cardChargeCents: 88, bankTotalCents: 1912, shares: [44, 44] });
  });

  it('splits in proportion, gives the odd cents to the largest remainders, and adds up exactly', () => {
    const lines = [{ listedCents: 333, key: 'x' }, { listedCents: 5000, key: 'y' }, { listedCents: 50, key: 'z' }, { listedCents: 0, key: 'free' }];
    const split = splitCardCharge(lines);
    expect(split.cardTotalCents).toBe(5383);
    expect(split.cardChargeCents).toBe(cardChargeCents(5383));
    expect(split.shares.reduce((sum, cents) => sum + cents, 0)).toBe(split.cardChargeCents);
    expect(split.shares[3]).toBe(0); // a free line carries none of it
    split.shares.forEach((share, i) => {
      expect(share).toBeLessThanOrEqual(lines[i].listedCents);
      expect(Math.abs(share - (lines[i].listedCents * split.cardChargeCents) / split.cardTotalCents)).toBeLessThan(1);
    });
  });

  it('breaks an exact tie by the line\'s key, never by the order of the cart', () => {
    // Three lines of $1.10: the charge is 40 cents, 13 each and one odd cent, which goes to the first key and not the first line.
    const c = splitCardCharge([{ listedCents: 110, key: 'b' }, { listedCents: 110, key: 'a' }, { listedCents: 110, key: 'c' }]);
    const d = splitCardCharge([{ listedCents: 110, key: 'c' }, { listedCents: 110, key: 'b' }, { listedCents: 110, key: 'a' }]);
    expect(c.cardChargeCents).toBe(40);
    expect(c.shares).toEqual([13, 14, 13]);
    expect(d.shares).toEqual([13, 13, 14]);
    const byKey = (split, keys) => Object.fromEntries(keys.map((key, i) => [key, split.shares[i]]));
    expect(byKey(c, ['b', 'a', 'c'])).toEqual(byKey(d, ['c', 'b', 'a']));
  });

  it('adds up for every small cart it is tried on, and no line carries more than itself', () => {
    for (let a = 0; a <= 120; a += 7) {
      for (let b = 1; b <= 400; b += 31) {
        for (let c = 0; c <= 2000; c += 499) {
          const lines = [{ listedCents: a, key: 'a' }, { listedCents: b, key: 'b' }, { listedCents: c, key: 'c' }];
          const split = splitCardCharge(lines);
          expect(split.shares.reduce((sum, cents) => sum + cents, 0)).toBe(split.cardChargeCents);
          split.shares.forEach((share, i) => expect(share).toBeLessThanOrEqual(lines[i].listedCents));
          expect(split.bankTotalCents).toBe(split.cardTotalCents - split.cardChargeCents);
        }
      }
    }
  });

  it('an empty or all-free cart has no charge, and a bad amount is refused', () => {
    expect(splitCardCharge([])).toEqual({ cardTotalCents: 0, cardChargeCents: 0, bankTotalCents: 0, shares: [] });
    expect(splitCardCharge([{ listedCents: 0, key: 'a' }]).shares).toEqual([0]);
    expect(() => splitCardCharge([{ listedCents: -5, key: 'a' }])).toThrow(RangeError);
  });
});

describe('when paying by bank is offered (#5139)', () => {
  it('needs a bank total of at least Stripe\'s 50-cent minimum for a bank debit', () => {
    expect(BANK_MINIMUM_CENTS).toBe(50);
    expect(bankPaymentAvailable(49)).toBe(false);
    expect(bankPaymentAvailable(50)).toBe(true);
    expect(bankPaymentAvailable(paymentFigures(50, 'bank').chargedCents)).toBe(false); // a 50-cent product: 19 cents by bank
    expect(bankPaymentAvailable(paymentFigures(100, 'bank').chargedCents)).toBe(true); // $1.00: 67 cents by bank
  });
});
