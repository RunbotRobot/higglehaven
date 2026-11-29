import { describe, it, expect } from 'vitest';
import { utcDayText } from './date-text.js';

describe('utcDayText (#4754)', () => {
  it('spells the month and uses the UTC day, whatever zone the machine is in', () => {
    expect(utcDayText('2026-12-03T00:00:00Z')).toBe('Dec 3, 2026');
    expect(utcDayText('2026-12-03T23:59:59Z')).toBe('Dec 3, 2026');
    expect(utcDayText('2026-02-28T23:59:59Z')).toBe('Feb 28, 2026');
    expect(utcDayText('2026-12-31T00:00:00Z')).toBe('Dec 31, 2026');
    expect(utcDayText(new Date(Date.UTC(2028, 1, 29, 12)))).toBe('Feb 29, 2028');
  });
  it('is blank for no real moment', () => {
    for (const bad of [null, undefined, '', 'nope', NaN, new Date('x')]) expect(utcDayText(bad)).toBe('');
  });
});
