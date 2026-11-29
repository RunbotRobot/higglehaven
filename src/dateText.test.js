import { describe, it, expect } from 'vitest';
import { toDateOrNull, dateText, dateTimeText, untilText } from './dateText.js';
import adminDatesSource from '../public/admin-dates.js?raw';

describe('dateText / dateTimeText (#4754)', () => {
  it('shows a real moment and nothing for a bad or missing one', () => {
    for (const bad of [null, undefined, '', 'not a date', 'Invalid Date', NaN, {}, new Date('x')]) {
      expect(dateText(bad)).toBe('');
      expect(dateTimeText(bad)).toBe('');
      expect(toDateOrNull(bad)).toBeNull();
    }
    expect(dateText('2026-11-29T03:04:05Z')).toMatch(/2026/);
    expect(dateTimeText('2026-11-29T03:04:05Z')).toMatch(/2026/);
  });
  it('never turns null into 1970', () => {
    expect(dateText(null)).toBe('');
    expect(dateText(0)).toMatch(/1970|1969/); // a real zero is the epoch, only "no value" is blank
  });
  it('reads the end of a month and midnight as the same moment the server stored', () => {
    expect(toDateOrNull('2026-02-28T23:59:59Z').getTime()).toBe(Date.UTC(2026, 1, 28, 23, 59, 59));
    expect(toDateOrNull('2026-12-31T00:00:00Z').getTime()).toBe(Date.UTC(2026, 11, 31));
  });
  it('accepts a Date and a number of milliseconds', () => {
    const d = new Date(Date.UTC(2026, 10, 29, 12));
    expect(dateText(d)).toBe(d.toLocaleDateString());
    expect(dateTimeText(d.getTime())).toBe(d.toLocaleString());
  });
});

describe('untilText (#4754)', () => {
  const now = new Date('2026-11-29T00:00:00Z');
  const at = (ms) => new Date(now.getTime() + ms).toISOString();
  it('says now for a time already past or under a minute away', () => {
    expect(untilText(at(-5 * 60000), now)).toBe('now');
    expect(untilText(at(0), now)).toBe('now');
  });
  it('rounds up the last minute and uses singular and plural words', () => {
    expect(untilText(at(1000), now)).toBe('in about 1 minute');
    expect(untilText(at(7 * 60000 - 1000), now)).toBe('in about 7 minutes');
    expect(untilText(at(60 * 60000), now)).toBe('in about 1 hour');
    expect(untilText(at(3 * 3600000), now)).toBe('in about 3 hours');
    expect(untilText(at(48 * 3600000), now)).toBe('in about 2 days');
  });
  it('is the same across a daylight-saving change because it counts elapsed time, not clock times', () => {
    const before = new Date('2026-03-08T06:30:00Z');
    expect(untilText(new Date(before.getTime() + 24 * 3600000).toISOString(), before)).toBe('in about 24 hours');
  });
  it('is blank for a bad value', () => {
    expect(untilText(null, now)).toBe('');
    expect(untilText('nope', now)).toBe('');
  });
});

describe("the admin pages' copy (public/admin-dates.js, #4754)", () => {
  it('reads every value the same as dateTimeText', () => {
    const window = {};
    new Function('window', adminDatesSource)(window);
    expect(typeof window.hhDateTime).toBe('function');
    const values = [null, undefined, '', 'nope', NaN, {}, new Date('x'), 0, '2026-11-29T03:04:05Z', '2026-02-28T23:59:59.999Z', new Date(Date.UTC(2028, 1, 29, 12)), Date.UTC(2026, 11, 31)];
    for (const v of values) expect(window.hhDateTime(v), String(v)).toBe(dateTimeText(v));
  });
});
