import { describe, expect, it } from 'vitest';
import { payoutDestinationText } from './payoutDestinationLine.js';

describe('the line that says where payouts go (#5913)', () => {
  it('names the bank and the last four digits', () => {
    expect(payoutDestinationText({ state: 'set', kind: 'bank_account', bankName: 'Chase', last4: '1234' })).toBe('Payouts go to Chase ending 1234');
  });
  it('says a bank account when the provider gave no name, and a debit card for a card', () => {
    expect(payoutDestinationText({ state: 'set', kind: 'bank_account', bankName: null, last4: '1234' })).toBe('Payouts go to your bank account ending 1234');
    expect(payoutDestinationText({ state: 'set', kind: 'card', bankName: null, last4: '4242' })).toBe('Payouts go to your debit card ending 4242');
  });
  it('says there is none on file', () => {
    expect(payoutDestinationText({ state: 'none' })).toMatch(/No bank account is on file/);
  });
  it('is no line at all when the provider could not say, or the value is not four digits', () => {
    for (const value of [undefined, null, {}, 'x', { state: 'set', last4: '12' }, { state: 'set', last4: '12345' }, { state: 'set', last4: 1234 }, { state: 'weird' }]) {
      expect(payoutDestinationText(value)).toBeNull();
    }
  });
  it('never carries anything but the name and four digits it was given', () => {
    const text = payoutDestinationText({ state: 'set', kind: 'bank_account', bankName: 'Chase', last4: '1234', routingNumber: '110000000', accountNumber: '000123456789' });
    expect(text).not.toMatch(/110000000|000123456789/);
  });
});
