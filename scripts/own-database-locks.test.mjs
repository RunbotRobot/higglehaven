// The rule a checkout walk uses to tell a 500 its own database read caused from one the app caused (#6058).
import { describe, expect, it } from 'vitest';
import { pageErrorsApartFromOwnLocks } from '../e2e/own-database-locks.mjs';

const FIVE_HUNDRED = 'shopper: Failed to load resource: the server responded with a status of 500 (Internal Server Error)';
const LOCK_LINE = '✘ [ERROR] Error: D1_ERROR: Failed to get session commit token: internal error; reference = abc';
const OTHER_LOCK_LINE = 'Error: D1_ERROR: database is locked: SQLITE_BUSY';

describe('a walk\'s own lock on the local database (#6058)', () => {
  it('sets aside a 500 the server\'s output explains, and says so', () => {
    const { errors, note, setAside } = pageErrorsApartFromOwnLocks({
      pageErrors: [FIVE_HUNDRED],
      serverFailures: ['shopper: 500 POST /api/presence'],
      serverLog: `noise\n${LOCK_LINE}\n[wrangler:info] POST /api/presence 500 Internal Server Error (85ms)`,
    });
    expect(errors).toEqual([]);
    expect(setAside).toBe(1);
    expect(note).toMatch(/1 request\(s\) of a page were answered 5xx \(shopper: 500 POST \/api\/presence\).*locked 1 time\(s\).*so 1 were set aside/);
  });

  it('still counts a 500 the server\'s output does not explain', () => {
    const { errors, note } = pageErrorsApartFromOwnLocks({ pageErrors: [FIVE_HUNDRED], serverFailures: ['shopper: 500 POST /api/basket/checkout'], serverLog: 'all quiet' });
    expect(errors).toEqual([FIVE_HUNDRED]);
    expect(note).toMatch(/locked 0 time\(s\).*so 0 were set aside/);
  });

  it('sets none aside when more requests failed than the locks account for', () => {
    const { errors } = pageErrorsApartFromOwnLocks({
      pageErrors: [FIVE_HUNDRED, FIVE_HUNDRED],
      serverFailures: ['a: 500 POST /api/presence', 'a: 500 POST /api/basket/checkout'],
      serverLog: OTHER_LOCK_LINE,
    });
    expect(errors).toEqual([FIVE_HUNDRED, FIVE_HUNDRED]);
  });

  it('sets aside one for each lock, both ways the server says it', () => {
    const { errors, setAside } = pageErrorsApartFromOwnLocks({
      pageErrors: [FIVE_HUNDRED, 'shopper: pageerror: x is not defined', FIVE_HUNDRED],
      serverFailures: ['a: 500 POST /api/presence', 'a: 500 GET /api/credit-orbs'],
      serverLog: `${LOCK_LINE}\n${OTHER_LOCK_LINE}`,
    });
    expect(setAside).toBe(2);
    expect(errors).toEqual(['shopper: pageerror: x is not defined']); // a real page error is never set aside
  });

  it('leaves out the refusals a walk shows on purpose, and says nothing when no request failed', () => {
    const { errors, note } = pageErrorsApartFromOwnLocks({
      pageErrors: ['Failed to load resource: the server responded with a status of 402 (Payment Required)', 'Failed to load resource: the server responded with a status of 404 (Not Found)'],
    });
    expect(errors).toEqual([]);
    expect(note).toBeNull();
  });
});
