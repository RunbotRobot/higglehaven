import { describe, expect, it } from 'vitest';
import { defaultViewTimes, timeAtFraction, meanAbsDiff, repeatedViews, viewsProblem, VIDEO_VIEWS, MIN_VIDEO_SECONDS } from './videoViews.js';

const flat = (value, n = 16) => Array.from({ length: n }, () => value);

describe('the four views of a video (#5269 leaf 5)', () => {
  it('has the provider\'s four slots in order, each with a label', () => {
    expect(VIDEO_VIEWS.map((v) => v.field)).toEqual(['front', 'left', 'back', 'right']);
    expect(VIDEO_VIEWS.every((v) => v.label && v.hint)).toBe(true);
  });

  it('defaults to the midpoint of four equal slices, as before', () => {
    expect(defaultViewTimes(8)).toEqual([1, 3, 5, 7]);
    expect(defaultViewTimes(0)).toEqual([]);
    expect(defaultViewTimes(NaN)).toEqual([]);
  });

  it('maps a scrubber to a moment, never the very last frame', () => {
    expect(timeAtFraction(0.5, 10)).toBe(5);
    expect(timeAtFraction(0, 10)).toBe(0);
    expect(timeAtFraction(1, 10)).toBeCloseTo(9.95);
    expect(timeAtFraction(-3, 10)).toBe(0);
    expect(timeAtFraction('x', 10)).toBe(0);
  });

  it('measures how different two thumbnails are', () => {
    expect(meanAbsDiff(flat(10), flat(10))).toBe(0);
    expect(meanAbsDiff(flat(0), flat(100))).toBe(100);
    expect(meanAbsDiff([], [])).toBe(0);
  });

  it('names the views that repeat an earlier one', () => {
    expect(repeatedViews([flat(0), flat(100), flat(200), flat(50)])).toEqual([]);
    expect(repeatedViews([flat(0), flat(100), flat(0), flat(50)])).toEqual(['Back']);
    expect(repeatedViews([flat(0), flat(1), flat(2), flat(1)])).toEqual(['Left', 'Back', 'Right']);
  });

  it('refuses a short video and a camera that did not move, and says what to do', () => {
    const fine = [flat(0), flat(100), flat(200), flat(50)];
    expect(viewsProblem({ durationSeconds: 20, thumbs: fine })).toBeNull();
    expect(viewsProblem({ durationSeconds: MIN_VIDEO_SECONDS - 0.5, thumbs: fine })).toMatch(/too short/);
    expect(viewsProblem({ durationSeconds: 20, thumbs: [flat(5), flat(5), flat(5), flat(5)] })).toMatch(/camera did not move/);
    expect(viewsProblem({ durationSeconds: 20, thumbs: [flat(0), flat(100), flat(0), flat(50)] })).toMatch(/Back view looks the same/);
    expect(viewsProblem({ durationSeconds: 20, thumbs: [flat(0), flat(0), flat(100), flat(100)] })).toMatch(/Left and Right views look the same/);
  });
});
