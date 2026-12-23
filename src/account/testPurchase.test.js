import { describe, it, expect } from 'vitest';
import { isTestPurchase, TEST_PURCHASE_NOTE, TEST_PURCHASE_SENTENCE, testPurchaseSentence } from './testPurchase.js';

describe('isTestPurchase (#5120, #5534)', () => {
  it('is an order the server marks as one', () => {
    expect(isTestPurchase({ totalCents: 50, testPurchase: true })).toBe(true);
  });
  it('is not a paid order, a free product, or an order the server did not mark', () => {
    expect(isTestPurchase({ totalCents: 50, testPurchase: false })).toBe(false);
    expect(isTestPurchase({ totalCents: 0, testPurchase: false })).toBe(false);
    // #5534: the absence of a payment id is not the signal. GET /api/purchases/mine never sent one, so this used to be
    // true for every paid order.
    expect(isTestPurchase({ totalCents: 50 })).toBe(false);
    expect(isTestPurchase({ totalCents: 50, paymentIntentId: null })).toBe(false);
    expect(isTestPurchase({})).toBe(false);
    expect(isTestPurchase(null)).toBe(false);
  });
  it('says it plainly and without internals', () => {
    for (const text of [TEST_PURCHASE_NOTE, TEST_PURCHASE_SENTENCE, testPurchaseSentence('needs_step'), testPurchaseSentence('checking')]) {
      expect(text).toMatch(/nothing (was|is) charged/);
      expect(text).not.toMatch(/#\d|admin|stripe/i);
    }
  });
  it('says what is true for each payout state (#5493)', () => {
    expect(testPurchaseSentence('none')).toMatch(/has not set up payouts/);
    expect(testPurchaseSentence('needs_step')).toMatch(/not finished yet/);
    expect(testPurchaseSentence('needs_step')).not.toMatch(/not set up/);
    expect(testPurchaseSentence('checking')).toMatch(/still being checked/);
    expect(testPurchaseSentence(undefined)).toBe(TEST_PURCHASE_SENTENCE);
  });
});
