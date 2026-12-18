// #5251: the stretch of version fades for stills.
import { describe, expect, it } from 'vitest';
import { fadeStretchFromSearch, FADE_STRETCH_MAX } from './fadeStretch.js';

describe('fadeStretchFromSearch', () => {
  it('is 1 without the parameter, so a normal page changes nothing', () => {
    expect(fadeStretchFromSearch('')).toBe(1);
    expect(fadeStretchFromSearch('?other=5')).toBe(1);
    expect(fadeStretchFromSearch(undefined)).toBe(1);
  });
  it('reads a factor of 1 or more', () => {
    expect(fadeStretchFromSearch('?fadeSlow=10')).toBe(10);
    expect(fadeStretchFromSearch('?a=1&fadeSlow=2.5')).toBe(2.5);
  });
  it('ignores anything that is not a number of at least 1, and caps a large one', () => {
    for (const bad of ['?fadeSlow=', '?fadeSlow=abc', '?fadeSlow=0', '?fadeSlow=-3', '?fadeSlow=0.5', '?fadeSlow=NaN']) {
      expect(fadeStretchFromSearch(bad)).toBe(1);
    }
    expect(fadeStretchFromSearch('?fadeSlow=9999')).toBe(FADE_STRETCH_MAX);
  });
});
