import { describe, expect, it } from 'vitest';
import { dailyLimitMessage, isDailyLimitMessage, nextMidnightUtc, reopensAtText } from './daily-limit.js';

describe('daily limit (#5654)', () => {
  it('recognises both of D1\'s spent-allowance errors and nothing else', () => {
    expect(isDailyLimitMessage("Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.")).toBe(true);
    expect(isDailyLimitMessage("D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade")).toBe(true);
    expect(isDailyLimitMessage('D1_ERROR: no such table: foo')).toBe(false);
    expect(isDailyLimitMessage(undefined)).toBe(false);
  });

  it('opens again at the next midnight UTC', () => {
    expect(nextMidnightUtc(new Date('2026-12-27T23:59:59Z')).toISOString()).toBe('2026-12-28T00:00:00.000Z');
    expect(nextMidnightUtc(new Date('2026-12-31T05:00:00Z')).toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('says when it opens in the reader\'s own clock, in our words', () => {
    const text = dailyLimitMessage('2026-12-28T00:00:00.000Z', { now: new Date('2026-12-27T20:00:00Z'), locale: 'en-US' });
    expect(text).toMatch(/^higglehaven is full for today\./);
    expect(text).toContain(`at ${reopensAtText('2026-12-28T00:00:00.000Z', 'en-US')}`);
    expect(text).not.toMatch(/d1|cloudflare|upgrade|paid plan|midnight utc|error|#\d/i);
  });

  it('still reads true with no moment', () => {
    expect(dailyLimitMessage(undefined)).toBe('higglehaven is full for today. Everything already saved is safe. It opens again tomorrow.');
  });
});
