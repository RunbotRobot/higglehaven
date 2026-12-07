import { describe, it, expect } from 'vitest';
import { isTestPurchase, TEST_PURCHASE_NOTE, TEST_PURCHASE_SENTENCE } from './testPurchase.js';

describe('isTestPurchase (#5120)', () => {
  it('is an order with a price and no payment on record', () => {
    expect(isTestPurchase({ totalCents: 50, paymentIntentId: null })).toBe(true);
    expect(isTestPurchase({ totalCents: 50 })).toBe(true);
  });
  it('is not a card payment, a free product, or an order with no total', () => {
    expect(isTestPurchase({ totalCents: 50, paymentIntentId: 'pi_123' })).toBe(false);
    expect(isTestPurchase({ totalCents: 0, paymentIntentId: null })).toBe(false);
    expect(isTestPurchase({})).toBe(false);
    expect(isTestPurchase(null)).toBe(false);
  });
  it('says it plainly and without internals', () => {
    for (const text of [TEST_PURCHASE_NOTE, TEST_PURCHASE_SENTENCE]) {
      expect(text).toMatch(/nothing (was|is) charged/);
      expect(text).not.toMatch(/#\d|admin|stripe/i);
    }
  });
});
