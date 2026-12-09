import { describe, expect, it } from 'vitest';
import { parseDobPaste, shouldAdvance } from './dobField.js';

describe('shouldAdvance (#5164 B)', () => {
  it('moves on from the month once it cannot grow: two digits, or a first digit of 2 to 9', () => {
    expect(shouldAdvance('month', '')).toBe(false);
    expect(shouldAdvance('month', '0')).toBe(false);
    expect(shouldAdvance('month', '1')).toBe(false); // could be 10, 11 or 12
    expect(shouldAdvance('month', '01')).toBe(true);
    expect(shouldAdvance('month', '12')).toBe(true);
    expect(shouldAdvance('month', '3')).toBe(true);
    expect(shouldAdvance('month', '9')).toBe(true);
  });
  it('moves on from the day once it cannot grow: two digits, or a first digit of 4 to 9', () => {
    expect(shouldAdvance('day', '1')).toBe(false);
    expect(shouldAdvance('day', '3')).toBe(false); // could be 30 or 31
    expect(shouldAdvance('day', '31')).toBe(true);
    expect(shouldAdvance('day', '4')).toBe(true);
    expect(shouldAdvance('day', '09')).toBe(true);
  });
  it('never moves on from the year, the last box', () => {
    expect(shouldAdvance('year', '1988')).toBe(false);
  });
});

describe('parseDobPaste (#5164 B)', () => {
  it('reads a whole date in the ways people paste or autofill one', () => {
    for (const text of ['01/31/1988', '1-31-1988', '1 31 1988', '01.31.1988', ' 01311988 ', '1988-01-31']) {
      const parsed = parseDobPaste(text);
      expect(Number(parsed.month)).toBe(1);
      expect(Number(parsed.day)).toBe(31);
      expect(parsed.year).toBe('1988');
    }
  });
  it('leaves anything that is not a whole date to the box as an ordinary paste', () => {
    for (const text of ['', '1988', '01/31', 'January 31 1988', '1/31/88', '12345', null, undefined]) {
      expect(parseDobPaste(text)).toBeNull();
    }
  });
});
