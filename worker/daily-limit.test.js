import { describe, expect, it } from 'vitest';
import { dailyLimitHttpError, dailyLimitResponse, isDailyLimitError } from './lib/daily-limit.js';

describe('daily limit answer (#5654)', () => {
  it('finds the provider error on the error or on its cause', () => {
    const spent = new Error("Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.");
    expect(isDailyLimitError(spent)).toBe(true);
    expect(isDailyLimitError(new Error('D1_ERROR: failed', { cause: spent }))).toBe(true);
    expect(isDailyLimitError(new Error('UNIQUE constraint failed'))).toBe(false);
  });

  it('answers 503 with our sentence, the code and when it opens, never the provider\'s words', async () => {
    const now = new Date('2026-12-27T20:00:00Z');
    const error = dailyLimitHttpError(now);
    expect(error.status).toBe(503);
    expect(error.extra).toMatchObject({ code: 'daily_limit', reopensAt: '2026-12-28T00:00:00.000Z', retryAfterSeconds: 14400 });
    const response = dailyLimitResponse(now);
    expect(response.status).toBe(503);
    expect(response.headers.get('x-daily-limit-reopens')).toBe('2026-12-28T00:00:00.000Z');
    expect(response.headers.get('retry-after')).toBe('14400');
    const body = await response.json();
    expect(JSON.stringify(body)).not.toMatch(/D1|upgrade|paid plan/i);
  });
});
