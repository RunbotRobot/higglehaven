import { describe, expect, it } from 'vitest';
import { regionRequired, postalCodeProblem } from './address-rules.js';

describe('address rules shared by checkout and Settings > Addresses (#4674)', () => {
  it('needs a region for the United States, Canada and Australia only', () => {
    expect(['US', 'CA', 'AU'].every(regionRequired)).toBe(true);
    expect(regionRequired('GB')).toBe(false);
  });

  it('checks a postal code by country and says what a good one looks like', () => {
    expect(postalCodeProblem('97201', 'US')).toBeNull();
    expect(postalCodeProblem('97201-1234', 'US')).toBeNull();
    expect(postalCodeProblem('abc', 'US')).toMatch(/5 digits/);
    expect(postalCodeProblem('V6B 1A1', 'CA')).toBeNull();
    expect(postalCodeProblem('12345', 'CA')).toMatch(/K1A 0B1/);
    expect(postalCodeProblem('SW1A 1AA', 'GB')).toBeNull();
    expect(postalCodeProblem('!', 'GB')).toMatch(/does not look right/);
  });
});
