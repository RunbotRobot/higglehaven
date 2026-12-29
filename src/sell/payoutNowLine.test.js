import { describe, expect, it } from 'vitest';
import { payoutNowView, payoutRuleLine } from './payoutNowLine.js';

describe('the line about taking a payout now (#5910)', () => {
  it('draws nothing while the switch is off, or without an answer', () => {
    for (const value of [undefined, null, 'x', { available: false, closed: true }]) expect(payoutNowView(value)).toBeNull();
  });
  it('names the provider\'s charge in dollars and what is sent, with the worked sum', () => {
    const view = payoutNowView({ available: true, balanceCents: 5000, chargeCents: 238, sendCents: 4762 });
    expect(view.text).toBe('Your balance is $50.00. You can take a payout now: the payment provider charges $2.38 to send it, so $47.62 is sent.');
    expect(view.confirmMessage).toContain('The payment provider charges $2.38');
    expect(view.confirmLabel).toBe('Take $47.62 now');
    expect(view.chargeCents).toBe(238);
  });
  it('says the server\'s own reason when it cannot be taken, and nothing when there is none', () => {
    expect(payoutNowView({ available: false, reason: ' Finish setting up payouts first. ' })).toEqual({ text: 'Finish setting up payouts first.', action: false });
    expect(payoutNowView({ available: false })).toBeNull();
  });
  it('is no line when the figures are not whole cents', () => {
    expect(payoutNowView({ available: true, balanceCents: 50.5, chargeCents: 238, sendCents: 4762 })).toBeNull();
  });
});

describe('payoutRuleLine (#5910)', () => {
  it('states the free payout and the provider\'s charge in dollars, from the server\'s floor', () => {
    expect(payoutRuleLine({ available: false, floorCents: 28906, reason: 'x' })).toBe(
      "Your balance is paid out once a month, free, when it reaches $289.06. To be paid sooner, or more than once a month, you pay the payment provider's charge for sending it, and you see it in dollars before you confirm.");
  });
  it('says nothing while the switch is off or when the server sent no floor', () => {
    expect(payoutRuleLine({ closed: true })).toBeNull();
    expect(payoutRuleLine({ available: true })).toBeNull();
    expect(payoutRuleLine(null)).toBeNull();
  });
});
