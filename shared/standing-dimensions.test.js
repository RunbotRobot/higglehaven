import { describe, it, expect } from 'vitest';
import { standingDimensions, isQuarterTurn } from './standing-dimensions.js';

const box = { width: 2, depth: 0.5, height: 1 };

describe('standingDimensions (#5027)', () => {
  it('leaves an untouched or yaw-only product alone', () => {
    expect(standingDimensions(box)).toEqual(box);
    expect(standingDimensions(box, 0, 0)).toEqual(box);
  });
  it('swaps depth and height for a quarter turn about X, either way round', () => {
    expect(standingDimensions(box, Math.PI / 2)).toEqual({ width: 2, depth: 1, height: 0.5 });
    expect(standingDimensions(box, 3 * Math.PI / 2)).toEqual({ width: 2, depth: 1, height: 0.5 });
    expect(standingDimensions(box, -Math.PI / 2)).toEqual({ width: 2, depth: 1, height: 0.5 });
  });
  it('swaps width and height for a quarter turn about Y', () => {
    expect(standingDimensions(box, 0, Math.PI / 2)).toEqual({ width: 1, depth: 0.5, height: 2 });
  });
  it('keeps the authored box for a half turn or a small tilt', () => {
    expect(standingDimensions(box, Math.PI)).toEqual(box);
    expect(standingDimensions(box, 0.2)).toEqual(box);
    expect(isQuarterTurn(NaN)).toBe(false);
  });
});
