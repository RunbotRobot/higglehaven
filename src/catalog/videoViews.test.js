import { describe, expect, it } from 'vitest';
import { defaultViewTimes, timeAtFraction, meanAbsDiff, repeatedViews, similarViewPairs, viewsProblem, viewsWarning, VIDEO_VIEWS, MIN_VIDEO_SECONDS, VIEW_THUMB_SIDE } from './videoViews.js';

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

  it('only a video too short for four views stops the seller', () => {
    expect(viewsProblem({ durationSeconds: 20 })).toBeNull();
    expect(viewsProblem({ durationSeconds: MIN_VIDEO_SECONDS - 0.5 })).toMatch(/too short/);
    expect(viewsProblem({ durationSeconds: NaN })).toMatch(/too short/);
  });

  it('warns, naming the views that look alike and what to do, and never blocks (#5413)', () => {
    const fine = [flat(0), flat(100), flat(200), flat(50)];
    expect(viewsWarning({ thumbs: fine })).toBeNull();
    const two = viewsWarning({ thumbs: [flat(0), flat(0), flat(100), flat(200)] });
    expect(two.views).toEqual([0, 1]);
    expect(two.text).toMatch(/Front and Left views look alike\. If they really are different sides, carry on\. If not, move a slider/);
    const all = viewsWarning({ thumbs: [flat(5), flat(5), flat(5), flat(5)] });
    expect(all.text).toMatch(/All four views look alike\. If you went all the way round, carry on/);
    expect(similarViewPairs([flat(0), flat(100), flat(0), flat(50)])).toEqual([[0, 2]]);
  });

  describe('what counts as alike, in colour and at a size where a seam counts (#5413)', () => {
    const N = VIEW_THUMB_SIDE * VIEW_THUMB_SIDE;
    // A square of one colour (red, green, blue per pixel), the way the page reads each view back.
    const plain = (r, g, b) => Array.from({ length: N * 3 }, (_, k) => [r, g, b][k % 3]);
    // The same square with a seam: one column of the given colour.
    const withSeam = (base, column, rgb) => {
      const out = base.slice();
      for (let y = 0; y < VIEW_THUMB_SIDE; y++) rgb.forEach((v, c) => { out[(y * VIEW_THUMB_SIDE + column) * 3 + c] = v; });
      return out;
    };

    it('sides that differ in colour but not in brightness are not alike (the red, green and blue box)', () => {
      const views = [plain(200, 50, 50), plain(50, 200, 50), plain(50, 50, 200), plain(120, 120, 120)];
      expect(similarViewPairs(views)).toEqual([]);
    });

    it('truly identical frames are alike', () => {
      const white = plain(240, 240, 240);
      expect(similarViewPairs([white, white.slice(), white.slice(), white.slice()])).toEqual([[0, 1], [0, 2], [0, 3]]);
    });

    it('a plain object whose seam or handle is in a different place is told apart', () => {
      const white = plain(240, 240, 240);
      const views = [white, withSeam(white, 6, [60, 60, 60]), withSeam(white, 20, [60, 60, 60]), withSeam(white, 28, [60, 60, 60])];
      expect(similarViewPairs(views)).toEqual([]);
    });
  });
});
