import { describe, expect, it } from 'vitest';
import { cardPriceText } from './cardPrice.js';

const money = (cents) => `$${(cents / 100).toFixed(2)}`;

describe('cardPriceText (#4958)', () => {
  it('says the one price, marked as including shipping, when the server gave a figure', () => {
    expect(cardPriceText('$20.00', { shippingIncluded: { totalCents: 2500 } }, money)).toBe('$25.00 (shipping included)');
  });
  it('leaves the card\'s own price alone with no figure: switch off, no saved address, a digital good, no cost', () => {
    for (const quote of [{}, null, undefined, { shippingIncluded: null }, { shippingIncluded: {} }, { shippingIncluded: { totalCents: 0 } }, { shippingIncluded: { totalCents: '2500' } }]) {
      expect(cardPriceText('$20.00', quote, money)).toBe('$20.00');
    }
  });
  it('adds nothing to a card that shows no price', () => {
    expect(cardPriceText(null, { shippingIncluded: { totalCents: 2500 } }, money)).toBeNull();
    expect(cardPriceText('', { shippingIncluded: { totalCents: 2500 } }, money)).toBe('');
  });
});
