import { describe, expect, it } from 'vitest';
import { stretchFactors, keepsProportions } from './sizeStretch.js';

const original = { width: 1, depth: 0.5, height: 2 };

describe('stretching a model to the sizes a seller typed (#5278)', () => {
  it('is one number when every side was scaled the same (the uniform resize)', () => {
    expect(stretchFactors(original, { width: 2, depth: 1, height: 4 })).toBe(2);
    expect(stretchFactors(original, { width: 1, depth: 0.5, height: 2 })).toBe(1);
    expect(keepsProportions(original, { width: 1.5, depth: 0.75, height: 3 })).toBe(true);
  });

  it('is a stretch per side when the sides differ, in the FILE\'s axes (x width, y height, z depth)', () => {
    expect(stretchFactors(original, { width: 2, depth: 0.5, height: 1 })).toEqual({ x: 2, y: 0.5, z: 1 });
    expect(keepsProportions(original, { width: 2, depth: 0.5, height: 1 })).toBe(false);
  });

  it('treats factors within half a percent as the same, so rounding in the boxes does not make a stretch', () => {
    expect(stretchFactors(original, { width: 1.3, depth: 0.6502, height: 2.6 })).toBeCloseTo(1.3, 3);
  });

  it('refuses a size that is not a positive number', () => {
    expect(stretchFactors(original, { width: 0, depth: 1, height: 1 })).toBeNull();
    expect(stretchFactors(original, { width: NaN, depth: 1, height: 1 })).toBeNull();
    expect(stretchFactors(original, { width: 1, depth: -1, height: 1 })).toBeNull();
  });
});
