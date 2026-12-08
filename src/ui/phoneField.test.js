import { describe, expect, it } from 'vitest';
import { formatPhone, phoneToSend } from './phoneField.js';

// #5164: a ten-digit number is shown as (xxx) xxx-xxxx on leaving the field; anything else is left exactly as typed.
describe('phone number fields (#5164)', () => {
  it('shows a ten-digit number as (xxx) xxx-xxxx however it was typed', () => {
    for (const typed of ['5551234567', '555 123 4567', '555-123-4567', '(555)123-4567', ' 555.123.4567 ', '(555) 123-4567']) {
      expect(formatPhone(typed)).toBe('(555) 123-4567');
    }
  });

  it('leaves anything that is not a plain ten-digit number exactly as typed', () => {
    for (const typed of ['', '+1 555 123 4567', '+44 20 7946 0958', '15551234567', '555123456', '555 123 4567 ext 9', '555-CALL-NOW', '1234567']) {
      expect(formatPhone(typed)).toBe(typed);
    }
  });

  it('sends the digits of a ten-digit number and everything else as typed', () => {
    expect(phoneToSend('(555) 123-4567')).toBe('5551234567');
    expect(phoneToSend('555-123-4567')).toBe('5551234567');
    expect(phoneToSend('5551234567')).toBe('5551234567');
    expect(phoneToSend('+1 555 123 4567')).toBe('+1 555 123 4567');
    expect(phoneToSend('15551234567')).toBe('15551234567');
    expect(phoneToSend('')).toBe('');
  });

  it('is stable: formatting a formatted number changes nothing', () => {
    const once = formatPhone('5551234567');
    expect(formatPhone(once)).toBe(once);
    expect(phoneToSend(once)).toBe('5551234567');
  });
});
