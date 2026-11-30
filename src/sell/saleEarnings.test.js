import { describe, expect, it } from 'vitest';
import { sellerKeepsCents, saleAmountText, refundAmountText } from './saleEarnings.js';

// #4585
describe('sellerKeepsCents', () => {
  const card = { refundCents: 2376, totalCents: 2400, commissionCents: 48, builderShareCents: 24, refundedAmountCents: 0 };

  it('is the total minus the commission for a card sale, not the host commission', () => {
    expect(sellerKeepsCents(card)).toBe(2352);
    expect(sellerKeepsCents(card)).not.toBe(card.builderShareCents);
  });

  it('shrinks with a partial refund, as the payout does', () => {
    expect(sellerKeepsCents({ ...card, refundedAmountCents: 1200 })).toBe(1176);
  });

  it('is null for a sale with no card payment', () => {
    expect(sellerKeepsCents({ ...card, refundCents: null })).toBeNull();
  });

  it('never goes below zero and handles a free sale', () => {
    expect(sellerKeepsCents({ ...card, totalCents: 0, commissionCents: 0, refundCents: 0 })).toBe(0);
    expect(sellerKeepsCents({ ...card, commissionCents: 9999 })).toBe(0);
  });
});

// #4812
describe('shipping on a sale row', () => {
  const money = (cents) => `$${(cents / 100).toFixed(2)}`;
  const shipped = { refundCents: 2376 + 500, totalCents: 2400, commissionCents: 48, shippingCents: 500, refundedAmountCents: 0 };

  it('adds the shipping whole to what the seller keeps, and drops it with a full refund', () => {
    expect(sellerKeepsCents(shipped)).toBe(2352 + 500);
    expect(sellerKeepsCents({ ...shipped, refundedAmountCents: 1200 })).toBe(1176 + 500);
    expect(sellerKeepsCents({ ...shipped, refundedAmountCents: 2400 })).toBe(0);
  });

  it('says the goods and the shipping apart, and is unchanged with none', () => {
    expect(saleAmountText(shipped, money)).toBe('$24.00 + $5.00 shipping');
    expect(saleAmountText({ totalCents: 2400 }, money)).toBe('$24.00 total');
    expect(saleAmountText({ totalCents: 2400, shippingCents: 0 }, money)).toBe('$24.00 total');
  });

  it('names both parts of the refund, and reads as before without shipping or without a card', () => {
    expect(refundAmountText(shipped, money)).toBe('$28.76 (99% of $24.00, plus $5.00 shipping in full)');
    expect(refundAmountText({ refundCents: 2376, totalCents: 2400 }, money)).toBe('$23.76 (99% of $24.00)');
    expect(refundAmountText({ refundCents: null, totalCents: 2400 }, money)).toBe('$24.00');
    expect(refundAmountText({ refundCents: 0, totalCents: 0 }, money)).toBe('$0.00');
  });
});
