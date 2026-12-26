import { describe, expect, it } from 'vitest';
import { centsFromText, textFromCents, followTyped, priceFieldsForSave, youReceiveLine, BELOW_LEAST_MESSAGE } from './twoPrices.js';

describe('the two price fields (#5812)', () => {
  it('reads what was typed as cents, and nothing else', () => {
    expect(centsFromText('19.40')).toBe(1940);
    expect(centsFromText('$1,019.4')).toBe(101940);
    expect(centsFromText('20')).toBe(2000);
    expect(centsFromText('0')).toBe(0);
    for (const bad of ['', ' ', 'abc', '1.234', '-1', '1.2.3', null, undefined]) expect(centsFromText(bad), String(bad)).toBeNull();
    expect(textFromCents(1931)).toBe('19.31');
  });

  it('typing the price in the world fills the bank price, and typing the bank price fills the price in the world', () => {
    expect(followTyped('card', '20.00')).toEqual({ typedCents: 2000, otherText: '19.31', bankCents: 1931 });
    expect(followTyped('bank', '20.00')).toEqual({ typedCents: 2000, otherText: '20.70', bankCents: 2000 });
    expect(followTyped('card', '0')).toEqual({ typedCents: 0, otherText: '0.00', bankCents: 0 }); // free by either
    expect(followTyped('bank', '0.01')).toEqual({ typedCents: 1, otherText: '0.32', bankCents: 1 });
  });

  it('refuses a price in the world from 1 to 31 cents and points to the bank price; says nothing about a field that is not an amount', () => {
    for (const cents of [1, 10, 31]) expect(followTyped('card', textFromCents(cents)).problem).toBe(BELOW_LEAST_MESSAGE);
    expect(followTyped('card', '0.32').problem).toBeUndefined();
    expect(BELOW_LEAST_MESSAGE).toBe('A price in the world is free or at least $0.32. For a smaller price, type the bank price instead.');
    expect(followTyped('card', 'x')).toEqual({ typedCents: null, otherText: '', bankCents: null });
  });

  it('the two fields agree for every price: the bank price typed back gives a price in the world no more than what was typed, and at most a cent under', () => {
    for (let cents = 32; cents <= 30000; cents += 7) {
      const forward = followTyped('card', textFromCents(cents));
      const back = followTyped('bank', forward.otherText);
      const backCents = centsFromText(back.otherText);
      expect(backCents, String(cents)).toBeLessThanOrEqual(cents);
      expect(backCents, String(cents)).toBeGreaterThanOrEqual(cents - 1);
    }
  });

  it('sends exactly what the server reads', () => {
    expect(priceFieldsForSave('card', 2000)).toEqual({ priceTyped: 'card', priceCents: 2000 });
    expect(priceFieldsForSave('bank', 2000)).toEqual({ priceTyped: 'bank', bankPriceCents: 2000 });
  });

  it('says what the seller receives: 97% of the bank price, and the carried part of a cent when it is not whole', () => {
    expect(youReceiveLine(2000)).toBe('You receive $19.40, which is 97% of the bank price, however the shopper pays.');
    expect(youReceiveLine(1931)).toBe('You receive $18.73 and part of a cent that is carried to your next sale, which is 97% of the bank price, however the shopper pays.');
    expect(youReceiveLine(100)).toBe('You receive $0.97, which is 97% of the bank price, however the shopper pays.');
    expect(youReceiveLine(0)).toBe('');
  });
});
