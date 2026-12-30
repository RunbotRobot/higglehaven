import { describe, expect, it } from 'vitest';
import { SIGN_REFRESH_MS, postsKey, refreshDue, shouldApplyRefresh } from './signRefresh.js';

const note = (postId, text) => ({ postId, text, userId: 'u' });

describe('refreshing the notes of the sign someone stands at (#6047)', () => {
  it('reads again only after the interval, never while hidden or while a read is out', () => {
    expect(refreshDue({ nowMs: 1000, lastAtMs: null, inFlight: false, hidden: false })).toBe(true);
    expect(refreshDue({ nowMs: 1000 + SIGN_REFRESH_MS - 1, lastAtMs: 1000, inFlight: false, hidden: false })).toBe(false);
    expect(refreshDue({ nowMs: 1000 + SIGN_REFRESH_MS, lastAtMs: 1000, inFlight: false, hidden: false })).toBe(true);
    expect(refreshDue({ nowMs: 99999, lastAtMs: null, inFlight: true, hidden: false })).toBe(false);
    expect(refreshDue({ nowMs: 99999, lastAtMs: null, inFlight: false, hidden: true })).toBe(false);
  });

  it('applies new notes, and leaves an identical list alone', () => {
    const held = [note('a', 'one')];
    const key = postsKey(held);
    expect(shouldApplyRefresh(key, held, [note('b', 'two'), note('a', 'one')])).toBe(true);
    expect(shouldApplyRefresh(key, held, [note('a', 'one')])).toBe(false);
    expect(shouldApplyRefresh(key, held, [note('a', 'one edited')])).toBe(true); // an edit is a change too
    expect(shouldApplyRefresh(key, held, [])).toBe(true); // a note removed by someone else
  });

  it("drops an answer that is older than the person's own change", () => {
    const key = postsKey([note('a', 'one')]);
    // the person wrote a note after the read began: the answer does not have it, and must not take it away
    expect(shouldApplyRefresh(key, [note('a', 'one'), note('mine', 'hi')], [note('a', 'one'), note('b', 'x')])).toBe(false);
  });
});
