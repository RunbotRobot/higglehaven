import { describe, it, expect } from 'vitest';
import { EARNINGS_CONSENT_VERSION, earningsPayLine, earningsTakesLine, earningsConsentText, earningsPayLabel } from './spend-earnings-copy.js';
import { SPEND_EARNINGS_CONSENT_VERSION } from '../worker/lib/seller-spend-earnings.js';

describe('the words for paying from earnings (#5924)', () => {
  it('say the amounts in dollars', () => {
    expect(earningsPayLine(2000, 3000)).toBe('Pay from your earnings: $20.00. You have $30.00 to spend.');
    expect(earningsTakesLine(2211, 3000)).toBe('This takes $22.11 of the $30.00 of your earnings that you can spend now. No card or bank is charged.');
    expect(earningsPayLabel(2000)).toBe('Pay $20.00 from earnings');
    expect(earningsPayLabel(2000, { agreeing: true })).toBe('Agree and pay $20.00 from earnings');
  });

  it('the agreement is one plain sentence pair that names no provider and promises nothing is taken unasked', () => {
    const words = earningsConsentText();
    expect(words).toMatch(/^By paying this way you agree that higglehaven takes the amount of this purchase/);
    expect(words).toMatch(/Nothing is taken unless you press the button for it\.$/);
    expect(words).not.toMatch(/Stripe|account debit|connected account/i);
  });

  it('the server refuses any wording but the one the page shows: one number, defined beside the words', () => {
    expect(SPEND_EARNINGS_CONSENT_VERSION).toBe(EARNINGS_CONSENT_VERSION);
    // Change the sentence, change the number: this pins the pair, so an edit to one without the other fails here.
    expect([EARNINGS_CONSENT_VERSION, earningsConsentText().length]).toEqual([1, 257]);
  });
});
