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

describe('the day\'s Worker requests spent (#5660)', () => {
  const answer = (status, type, url = 'https://higglehaven.com/api/instances') => ({ status, url, headers: new Headers(type ? { 'content-type': type } : {}) });
  it('reads Cloudflare\'s own 429 on an /api/ call as the same state, opening at the next midnight UTC', async () => {
    const { spentRequestsReopensAt } = await import('./daily-limit.js');
    const now = new Date('2026-12-27T20:00:00Z');
    expect(spentRequestsReopensAt(answer(429, 'text/html; charset=UTF-8'), now)).toBe('2026-12-28T00:00:00.000Z');
    expect(spentRequestsReopensAt(answer(429, ''), now)).toBe('2026-12-28T00:00:00.000Z');
  });
  it('leaves our own rate limits (JSON) and everything else alone', async () => {
    const { spentRequestsReopensAt } = await import('./daily-limit.js');
    expect(spentRequestsReopensAt(answer(429, 'application/json; charset=utf-8'))).toBeNull();
    expect(spentRequestsReopensAt(answer(500, 'text/html'))).toBeNull();
    expect(spentRequestsReopensAt(answer(429, 'text/html', 'https://higglehaven.com/assets/x.js'))).toBeNull();
  });
});
