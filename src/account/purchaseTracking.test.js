import { describe, expect, it } from 'vitest';
import { purchaseTrackingText, basketHeadText } from './myPurchases.js';

describe('purchaseTrackingText (#4600)', () => {
  const shipped = { shippedAt: '2026-11-27T00:00:00.000Z', refundedAt: null };
  it('says the carrier and the tracking number a shipped order has', () => {
    expect(purchaseTrackingText({ ...shipped, shippingCarrier: 'Royal Mail', trackingNumber: 'RM1' })).toBe('Royal Mail · Tracking RM1');
    expect(purchaseTrackingText({ ...shipped, shippingCarrier: 'Royal Mail', trackingNumber: null })).toBe('Royal Mail');
    expect(purchaseTrackingText({ ...shipped, shippingCarrier: null, trackingNumber: 'RM1' })).toBe('Tracking RM1');
  });
  it('says nothing for an order not shipped, refunded, or shipped without details', () => {
    expect(purchaseTrackingText({ shippedAt: null, shippingCarrier: 'Post', trackingNumber: '1' })).toBe('');
    expect(purchaseTrackingText({ ...shipped, refundedAt: 'x', shippingCarrier: 'Post', trackingNumber: '1' })).toBe('');
    expect(purchaseTrackingText({ ...shipped, shippingCarrier: null, trackingNumber: null })).toBe('');
  });
});

describe('basketHeadText (#4617)', () => {
  it('counts the lines and adds up what was paid', () => {
    expect(basketHeadText([{ totalCents: 1250 }, { totalCents: 3000 }])).toBe('One order · 2 products · $42.50');
    expect(basketHeadText([{ totalCents: 500 }])).toBe('One order · 1 product · $5.00');
    // #5139: what was paid, when a card payment carried the card companies' charge on top of the price.
    expect(basketHeadText([{ totalCents: 962, chargedCents: 1000 }, { totalCents: 2406, chargedCents: 2500 }])).toBe('One order · 2 products · $35.00');
    // #5564: the sales tax the order carried is named beside the price, as each row names its own; with none the line is as before.
    expect(basketHeadText([{ totalCents: 1999, chargedCents: 1999, taxCents: 211 }, { totalCents: 500, chargedCents: 500, taxCents: 53 }])).toBe('One order · 2 products · $24.99 + $2.64 Washington sales tax');
    expect(basketHeadText([{ totalCents: 1999, chargedCents: 1999, taxCents: 0 }, { totalCents: 500, chargedCents: 500 }])).toBe('One order · 2 products · $24.99');
  });
});
