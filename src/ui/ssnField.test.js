import { describe, expect, it } from 'vitest';
import { digitsOnly4, SSN_LEAD } from './ssnField.js';

// #5164 C: the field keeps at most four digits; the grey lead is a fixed picture, never part of the value.
describe('ssn last four field (#5164 C)', () => {
  it('keeps four digits and drops everything else', () => {
    expect(digitsOnly4('12a3-45')).toBe('1234');
    expect(digitsOnly4(null)).toBe('');
    expect(digitsOnly4('xxx-xx-9876')).toBe('9876');
  });
  it('the lead is what the owner asked for', () => {
    expect(SSN_LEAD).toBe('xxx-xx-');
  });
});
