import { describe, expect, it } from 'vitest';
import { payoutNowView, payoutRuleLine, owedView } from './payoutNowLine.js';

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
  it('never calls the part that can be paid out "your balance" when the server says some of it stays (#6011)', () => {
    const heldNote = 'Of your balance of $500.00, $380.00 can be taken now: the money from card sales is held for 14 days in case of a dispute.';
    const view = payoutNowView({ available: true, balanceCents: 38000, chargeCents: 320, sendCents: 37680, heldNote });
    expect(view.text).toBe(`${heldNote} You can take a payout now: the payment provider charges $3.20 to send it, so $376.80 is sent.`);
    expect(view.text).not.toContain('Your balance is $380.00');
    expect(view.confirmMessage).toBe('The payment provider charges $3.20 for this payout. $376.80 is sent to your bank, out of the $380.00 of your balance that can be paid out now.');
    expect(view.confirmLabel).toBe('Take $376.80 now');
    // An empty note is no note.
    expect(payoutNowView({ available: true, balanceCents: 5000, chargeCents: 238, sendCents: 4762, heldNote: '  ' }).text).toContain('Your balance is $50.00.');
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

describe('owedView: what the top of Payouts says a seller is owed (#5910)', () => {
  it('before the payout rule, says the figures worked out from the orders, as it always did', () => {
    expect(owedView({ availableCents: 1940, heldCents: 0 }, { hasAccount: true })).toEqual({ byRule: false, total: '$19.40 owed to you so far', parts: ['Available to cash out: $19.40'] });
    expect(owedView({ availableCents: 1940, heldCents: 970 }, { hasAccount: true, nextEligible: 'January 4, 2027' })).toEqual({
      byRule: false, total: '$29.10 owed to you so far', parts: ['Available to cash out: $19.40', 'Held: $9.70', 'Next eligible: January 4, 2027'],
    });
  });
  it('with the rule on, says the balance the provider holds, and no Cash out', () => {
    expect(owedView({ availableCents: 1940, heldCents: 0, payoutRule: { balance: { availableCents: 0, pendingCents: 0 } } }, { hasAccount: true }))
      .toEqual({ byRule: true, total: '$0.00 owed to you so far', parts: [] }); // the orders say $19.40 and it has already been paid out
    expect(owedView({ payoutRule: { balance: { availableCents: 1940, pendingCents: 0 } } }, { hasAccount: true })).toEqual({ byRule: true, total: '$19.40 owed to you so far', parts: [] });
  });
  it('says how much is still clearing when some is', () => {
    expect(owedView({ payoutRule: { balance: { availableCents: 1710, pendingCents: 230 } } }, { hasAccount: true })).toEqual({
      byRule: true, total: '$19.40 owed to you so far', parts: ['Ready to be paid out: $17.10', 'Still clearing: $2.30'],
    });
  });
  it('says so when the balance could not be read, and guesses no figure', () => {
    for (const balance of [null, undefined, { availableCents: 1.5, pendingCents: 0 }, {}]) {
      const view = owedView({ availableCents: 1940, heldCents: 0, payoutRule: { balance } }, { hasAccount: true });
      expect(view.byRule).toBe(true);
      expect(view.total).toBe('');
      expect(view.parts).toEqual(['We could not read your balance just now. Close Payouts and open it again in a moment.']);
    }
  });
  it('a seller with no payout account yet keeps the figures from the orders, rule or no rule', () => {
    expect(owedView({ availableCents: 0, heldCents: 0, payoutRule: { balance: null } }, { hasAccount: false })).toEqual({ byRule: false, total: '$0.00 owed to you so far', parts: ['Available to cash out: $0.00'] });
  });
  it('writes money the page\'s own way when given it', () => {
    const format = (cents) => `USD ${cents}`;
    expect(owedView({ payoutRule: { balance: { availableCents: 5, pendingCents: 1 } } }, { hasAccount: true, format }).total).toBe('USD 6 owed to you so far');
  });
});
