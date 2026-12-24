import { describe, it, expect } from 'vitest';
import { plainPayoutMessage, firstBlankFieldMessage, bankNumbersMessage, requirementLabels, ownRequirementsSentence, businessDetailsMessage } from './payoutFormText.js';

describe('payout form text (#4339)', () => {
  it('names the form label, not the API field', () => {
    expect(plainPayoutMessage('individual.ssnLast4 must be exactly 4 digits')).toBe('SSN (last 4 digits) must be exactly 4 digits');
    expect(plainPayoutMessage('individual.dobDay must be between 1 and 30')).toBe('Birth day must be between 1 and 30');
    expect(plainPayoutMessage('externalAccount.routingNumber is required')).toBe('Bank routing number is required');
    expect(plainPayoutMessage('taxIdNumber must be 9 digits (an SSN or EIN), optionally dash-formatted')).toBe('SSN or EIN must be 9 digits (an SSN or EIN), optionally dash-formatted');
  });
  it('does not read individual.addressLine1 as the bare name, and leaves other text alone', () => {
    expect(plainPayoutMessage('individual.addressLine1 is required')).toBe('Street address is required');
    expect(plainPayoutMessage('Something else went wrong')).toBe('Something else went wrong');
  });
  it('asks for the first blank field in order', () => {
    const specs = [['a', 'First name'], ['b', 'Last name']];
    expect(firstBlankFieldMessage(specs, { a: 'x', b: ' ' })).toBe('Last name is required.');
    expect(firstBlankFieldMessage(specs, { a: 'x', b: 'y' })).toBeNull();
  });
});

describe('Change bank account (#5228)', () => {
  it('asks for a nine-digit routing number and a 4 to 17 digit account number, spaces and dashes aside', () => {
    expect(bankNumbersMessage('', '')).toBe('The routing number is nine digits.');
    expect(bankNumbersMessage('11000000', '000123456789')).toBe('The routing number is nine digits.');
    expect(bankNumbersMessage('110000000', '12')).toBe('The account number is 4 to 17 digits.');
    expect(bankNumbersMessage('110000000', '12345678901234567890')).toBe('The account number is 4 to 17 digits.');
    expect(bankNumbersMessage('110 000 000', '0001-2345-6789')).toBeNull();
    expect(bankNumbersMessage('110000000', '000123456789')).toBeNull();
  });
});

describe('what Stripe still needs, in the form\'s own labels (#5228)', () => {
  it('says each label once and never a requirement name', () => {
    expect(requirementLabels(['individual.dob.day', 'individual.dob.month', 'individual.first_name', 'company.tax_id', 'company.address.line1', 'company.address.city']))
      .toEqual(['Date of birth', 'First name', 'EIN (tax number)', 'Business address']);
    expect(ownRequirementsSentence(['company.tax_id', 'company.name'])).toBe('Stripe needs more information: EIN (tax number), Legal name.');
  });
  it('leaves out what the form sends by itself, and says a general line when nothing is left', () => {
    expect(requirementLabels(['tos_acceptance.date', 'business_profile.mcc', 'capabilities', null, 7])).toEqual([]);
    expect(ownRequirementsSentence(['tos_acceptance.date'])).toBe('Stripe needs a little more information to finish setting up your account.');
    expect(ownRequirementsSentence(['tos_acceptance.date'])).not.toMatch(/[a-z]_[a-z]|\w\.\w/);
  });
});

describe('the two fields of Correct business name or EIN (#5228)', () => {
  it('uses the server\'s own sentences and drops spaces and dashes from the EIN', () => {
    expect(businessDetailsMessage('', '123456789')).toBe('The legal name is needed.');
    expect(businessDetailsMessage('x'.repeat(201), '123456789')).toBe('The legal name is at most 200 characters.');
    expect(businessDetailsMessage('Example Works LLC', '12345')).toBe('The EIN is nine digits.');
    expect(businessDetailsMessage('Example Works LLC', '12-3456789')).toBeNull();
  });
});
