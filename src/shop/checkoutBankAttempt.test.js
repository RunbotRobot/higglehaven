import { describe, it, expect } from 'vitest';
import { afterBankCollected, afterBankConfirmed, bankStepToStartAt, bankCallFailedMessage, bankBillingDetails, payWaysForSheet, earningsTaxCents } from './checkoutBankAttempt.js';
import {
  BANK_NONE_CHOSEN, BANK_NOT_USABLE, BANK_WINDOW_FAILED, BANK_CONFIRM_UNKNOWN, bankChosenLine, bankMandateText, bankAgreeLabel,
  bankOnItsWayMessage, BANK_NEEDS_DEPOSITS_MESSAGE, BANK_PAYMENT_WAITING_NOTE,
} from '../../shared/payment-copy.js';

describe('after the bank window closes (#5140)', () => {
  it('moves on to agreeing when a bank account is attached, naming the bank and its last four digits', () => {
    const answer = { paymentIntent: { status: 'requires_confirmation', payment_method: { us_bank_account: { bank_name: 'Example Bank', last4: '6789' } } } };
    expect(afterBankCollected(answer)).toEqual({ step: 'agree', chosenLine: 'Example Bank ending in 6789' });
  });
  it('still moves on when Stripe hands back only the payment method id', () => {
    expect(afterBankCollected({ paymentIntent: { status: 'requires_confirmation', payment_method: 'pm_123' } })).toEqual({ step: 'agree', chosenLine: 'Your bank account' });
  });
  it('stays on choosing, saying nothing was charged, when the window was closed without a bank', () => {
    expect(afterBankCollected({ paymentIntent: { status: 'requires_payment_method' } })).toEqual({ step: 'choose', message: BANK_NONE_CHOSEN });
  });
  it('never repeats the provider\'s own words when Stripe refuses the bank', () => {
    const answer = afterBankCollected({ error: { message: 'raw provider text', code: 'whatever' } });
    expect(answer).toEqual({ step: 'choose', message: BANK_NOT_USABLE });
    expect(afterBankCollected(undefined)).toEqual({ step: 'choose', message: BANK_NOT_USABLE });
    expect(afterBankCollected({ paymentIntent: { status: 'canceled' } })).toEqual({ step: 'choose', message: BANK_NOT_USABLE });
  });
});

describe('after the shopper agrees (#5140)', () => {
  it('is on its way when the debit has started', () => {
    expect(afterBankConfirmed({ paymentIntent: { status: 'processing' } })).toEqual({ outcome: 'on_its_way' });
  });
  it('is paid when the money has already arrived', () => {
    expect(afterBankConfirmed({ paymentIntent: { status: 'succeeded' } })).toEqual({ outcome: 'paid' });
  });
  it('reads a refusal to confirm twice as the answer that was lost: the payment had started', () => {
    const again = { error: { code: 'payment_intent_unexpected_state', message: 'raw provider text', payment_intent: { status: 'processing' } } };
    expect(afterBankConfirmed(again)).toEqual({ outcome: 'on_its_way' });
    expect(afterBankConfirmed({ error: { payment_intent: { status: 'succeeded' } } })).toEqual({ outcome: 'paid' });
    expect(afterBankConfirmed({ error: { payment_intent: { status: 'requires_payment_method' } } })).toEqual({ outcome: 'refused', message: BANK_NOT_USABLE });
  });
  it('needs deposits when the account has to be confirmed first', () => {
    expect(afterBankConfirmed({ paymentIntent: { status: 'requires_action', next_action: { type: 'verify_with_microdeposits' } } })).toEqual({ outcome: 'needs_deposits' });
  });
  it('is refused, in our words, for an error or any state that started nothing', () => {
    for (const answer of [{ error: { message: 'raw provider text' } }, { paymentIntent: { status: 'requires_payment_method' } }, { paymentIntent: { status: 'requires_action', next_action: { type: 'redirect_to_url' } } }, null]) {
      expect(afterBankConfirmed(answer)).toEqual({ outcome: 'refused', message: BANK_NOT_USABLE });
    }
  });
});

describe('coming back to a bank payment begun earlier (#5140)', () => {
  it('starts at the beginning for a new payment, or one that could not be read', () => {
    expect(bankStepToStartAt({ status: 'requires_payment_method' })).toEqual({ step: 'choose' });
    expect(bankStepToStartAt(undefined)).toEqual({ step: 'choose' });
    expect(bankStepToStartAt({ status: 'canceled' })).toEqual({ step: 'choose' });
  });
  it('goes straight to agreeing when a bank account is already attached', () => {
    expect(bankStepToStartAt({ status: 'requires_confirmation', payment_method: 'pm_1' })).toEqual({ step: 'agree', chosenLine: 'Your bank account' });
  });
  it('asks for nothing when the payment waits on its deposits, is on its way, or has arrived', () => {
    expect(bankStepToStartAt({ status: 'requires_action', next_action: { type: 'verify_with_microdeposits' } })).toEqual({ step: 'done', outcome: 'needs_deposits' });
    expect(bankStepToStartAt({ status: 'processing' })).toEqual({ step: 'done', outcome: 'on_its_way' });
    expect(bankStepToStartAt({ status: 'succeeded' })).toEqual({ step: 'done', outcome: 'paid' });
    expect(bankStepToStartAt({ status: 'requires_action', next_action: { type: 'redirect_to_url' } })).toEqual({ step: 'choose' });
  });
});

describe('what the sheet says and sends (#5140)', () => {
  it('says nothing was charged when the bank window could not open, and how to find out when the confirmation was lost', () => {
    expect(bankCallFailedMessage('choose')).toBe(BANK_WINDOW_FAILED);
    expect(BANK_WINDOW_FAILED).toContain('You were not charged');
    expect(bankCallFailedMessage('agree')).toBe(BANK_CONFIRM_UNKNOWN);
    expect(BANK_CONFIRM_UNKNOWN).toContain('My purchases');
    expect(BANK_CONFIRM_UNKNOWN).not.toContain('You were not charged'); // not known, so not claimed
  });
  it('sends the typed name, and the email only when there is one', () => {
    expect(bankBillingDetails('  Pat Lee ', 'pat@example.com')).toEqual({ name: 'Pat Lee', email: 'pat@example.com' });
    expect(bankBillingDetails('Pat Lee', null)).toEqual({ name: 'Pat Lee' });
    expect(bankBillingDetails('Pat Lee', 'not an email')).toEqual({ name: 'Pat Lee' });
  });
  it('names the bank with what it knows', () => {
    expect(bankChosenLine('Example Bank', '6789')).toBe('Example Bank ending in 6789');
    expect(bankChosenLine('', '6789')).toBe('Your bank account ending in 6789');
    expect(bankChosenLine('Example Bank', 'abcd')).toBe('Example Bank');
  });
  it('shows the authorization in Stripe\'s recommended words, naming the company and the very button that agrees', () => {
    const label = bankAgreeLabel(941);
    expect(label).toBe('Agree and pay $9.41');
    const text = bankMandateText(label);
    expect(text).toContain('By clicking "Agree and pay $9.41", you authorize Runbot LLC (higglehaven) to debit the bank account specified above');
    expect(text).toContain('until this authorization is revoked');
    expect(text).toContain('with 30 (thirty) days notice');
    expect(text).not.toMatch(/\[|\]/); // no placeholder left in
  });
  it('closes on words that do not say the product is theirs yet', () => {
    const onItsWay = bankOnItsWayMessage(941);
    expect(onItsWay).toContain('$9.41');
    expect(onItsWay).toContain(BANK_PAYMENT_WAITING_NOTE);
    expect(onItsWay).toContain('My purchases');
    expect(BANK_NEEDS_DEPOSITS_MESSAGE).toContain('Nothing is taken from your account before then');
  });
});

describe('what the pay-ways answer means for the sheet (#5141)', () => {
  const both = { card: { totalCents: 1000 }, bank: { offered: true, totalCents: 941, savingCents: 59 } };
  it('draws the two rows when the bank is offered', () => {
    expect(payWaysForSheet(both)).toEqual({ ways: both, bankOffNote: undefined });
  });
  it('draws no choice and says nothing when the total is under a bank payment\'s minimum, or the question failed', () => {
    expect(payWaysForSheet({ card: { totalCents: 40 }, bank: { offered: false, totalCents: 37 } })).toEqual({ ways: null, bankOffNote: undefined });
    expect(payWaysForSheet({ none: true })).toEqual({ ways: null, bankOffNote: undefined });
    expect(payWaysForSheet(undefined)).toEqual({ ways: null, bankOffNote: undefined });
  });
  it('draws the choice when earnings are offered and the bank is not, and still says why the bank is off (#5924)', () => {
    const earnings = { offered: true, totalCents: 941, spendableCents: 3000, consentNeeded: true, consentVersion: 1 };
    const off = { card: { totalCents: 1000 }, bank: { offered: false, notOfferedReason: 'returned_payment', totalCents: 941 }, earnings };
    expect(payWaysForSheet(off).ways).toBe(off);
    expect(payWaysForSheet(off).bankOffNote).toMatch(/^Paying by bank is off for your account/);
    // Earnings named and not offered (the cart costs more than can be spent) draws nothing more than before.
    expect(payWaysForSheet({ card: { totalCents: 40 }, bank: { offered: false, totalCents: 37 }, earnings: { offered: false } }).ways).toBeNull();
    expect(payWaysForSheet({ ...both, earnings }).ways).toEqual({ ...both, earnings });
  });
  it('draws no choice and says why when the bank is off after a returned payment', () => {
    const off = { card: { totalCents: 1000 }, bank: { offered: false, notOfferedReason: 'returned_payment', totalCents: 941 } };
    expect(payWaysForSheet(off)).toEqual({ ways: null, bankOffNote: 'Paying by bank is off for your account because your bank returned an earlier payment. If your bank made a mistake, tell an assistant and it can be turned back on.' });
  });
  it('never says it while the bank is offered, whatever else the answer carries', () => {
    expect(payWaysForSheet({ ...both, bank: { ...both.bank, notOfferedReason: 'returned_payment' } }).bankOffNote).toBeUndefined();
  });
});

describe('why the bank is not offered (#5813)', () => {
  it('says a payment under the bank minimum is card only, with the figure from the server', () => {
    const answer = { bank: { offered: false, notOfferedReason: 'below_bank_minimum', bankMinimumCents: 50 } };
    expect(payWaysForSheet(answer)).toEqual({ ways: null, bankOffNote: 'Paying by bank starts at $0.50. A cart of several products can reach it.' });
  });
  it('says nothing when the server did not name the reason (the model off), and a returned payment keeps its own line', () => {
    expect(payWaysForSheet({ bank: { offered: false } })).toEqual({ ways: null, bankOffNote: undefined });
    expect(payWaysForSheet({ bank: { offered: false, notOfferedReason: 'below_bank_minimum' } }).bankOffNote).toBeUndefined();
    expect(payWaysForSheet({ bank: { offered: false, notOfferedReason: 'returned_payment' } }).bankOffNote).toMatch(/bank/i);
  });
});

describe('the sales tax shown above the earnings step (#5994)', () => {
  it('is the earnings answer\'s own figure, whatever the bank\'s answer says', () => {
    expect(earningsTaxCents({ earnings: { offered: true, totalCents: 2211, taxCents: 211 }, bank: { offered: false, taxCents: 0 } })).toBe(211);
    expect(earningsTaxCents({ earnings: { offered: true, totalCents: 2000, taxCents: 0 }, bank: { offered: true, taxCents: 211 } })).toBe(0);
  });
  it('falls back to the bank\'s for an answer that carries none, and to nothing', () => {
    expect(earningsTaxCents({ earnings: { offered: true, totalCents: 2211 }, bank: { taxCents: 211 } })).toBe(211);
    expect(earningsTaxCents({ earnings: { offered: true, taxCents: -1 }, bank: {} })).toBe(0);
    expect(earningsTaxCents(null)).toBe(0);
  });
});
