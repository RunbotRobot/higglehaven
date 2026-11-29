// #4823: an unshipped physical order whose seller cannot ship says so in plain words on My purchases; shipped, refunded
// and digital orders keep their own wording.
import { describe, expect, it } from 'vitest';
import { purchaseStatusText } from './myPurchases.js';

describe('purchaseStatusText', () => {
  it('says the seller cannot ship an open order, never why', () => {
    const text = purchaseStatusText({ sellerCannotShip: true });
    expect(text).toBe('Order placed · The seller cannot ship it right now');
    expect(text).not.toMatch(/suspend/i);
  });
  it('leaves other orders as they were', () => {
    expect(purchaseStatusText({})).toBe('Order placed');
    expect(purchaseStatusText({ shippedAt: '2026-11-01T00:00:00Z', sellerCannotShip: false })).toBe('Shipped');
    expect(purchaseStatusText({ refundedAt: '2026-11-01T00:00:00Z' })).toBe('Refunded');
    expect(purchaseStatusText({ isDigitalGood: true })).toBe('Digital: ready');
  });
});
