import { describe, expect, it } from 'vitest';
import { sellerKeepsCents, tabRefundConfirmText } from './saleEarnings.js';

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

  // #5905: the owner's 12/21 order: $14.00, 2% commission, refunded 99%.
  it('keeps what is left of the price after a whole refund, not the full share', () => {
    const order = { refundCents: 1386, totalCents: 1400, commissionCents: 28, refundedAmountCents: 0 };
    expect(sellerKeepsCents(order)).toBe(1372);
    expect(sellerKeepsCents({ ...order, refundedAt: '2026-12-21T00:00:00Z', refundGrossCents: 1400, refundPriceBackCents: 1386 })).toBe(14);
  });

  it('keeps nothing of a whole refund of a payment that carried the card charge', () => {
    const order = { refundCents: 932, totalCents: 941, cardChargeCents: 59, commissionCents: 28, refundedAmountCents: 0 };
    expect(sellerKeepsCents({ ...order, refundedAt: 'x', refundGrossCents: 941, refundPriceBackCents: 932 })).toBe(0);
  });

  it('is null for a sale with no card payment', () => {
    expect(sellerKeepsCents({ ...card, refundCents: null })).toBeNull();
  });

  it('never goes below zero and handles a free sale', () => {
    expect(sellerKeepsCents({ ...card, totalCents: 0, commissionCents: 0, refundCents: 0 })).toBe(0);
    expect(sellerKeepsCents({ ...card, commissionCents: 9999 })).toBe(0);
  });
});

// #5814
describe('tabRefundConfirmText', () => {
  it('says nothing is sent back to a buyer who has not been charged, and what happens instead', () => {
    expect(tabRefundConfirmText({ productName: 'Moss Walker', buyerLabel: 'fern' })).toBe(
      'Refund Moss Walker? fern has not been charged for it yet, so nothing is sent back to them: it comes off their tab, and what you were sent for it is taken back. This can\'t be undone.',
    );
    expect(tabRefundConfirmText({})).toMatch(/^Refund this order\? The buyer has not been charged/);
    expect(tabRefundConfirmText({ productName: 'X', buyerLabel: 'y' })).not.toMatch(/\$/); // no amount is promised back
  });
});
