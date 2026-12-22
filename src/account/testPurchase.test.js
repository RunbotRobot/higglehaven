import { describe, it, expect } from 'vitest';
import { isTestPurchase, TEST_PURCHASE_NOTE, TEST_PURCHASE_SENTENCE, testPurchaseSentence } from './testPurchase.js';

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
