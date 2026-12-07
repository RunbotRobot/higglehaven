import { describe, it, expect } from 'vitest';
import { standingDimensions, isQuarterTurn, instanceFootprintSize } from './standing-dimensions.js';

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

describe('instanceFootprintSize (#5027 leaf 5)', () => {
  const tmpl = { dimensions: { width: 2, depth: 4, height: 0.5 }, metadata: {} };
  it('is the plain crop-and-scale footprint for an unturned item', () => {
    expect(instanceFootprintSize({ scale: 1, rotationX: 0 }, tmpl)).toEqual({ width: 2, depth: 4 });
    expect(instanceFootprintSize({ scale: 2, crop: { x: 1 } }, tmpl)).toEqual({ width: 2, depth: 8 });
  });
  it('reads a stood-up item through its quarter turn, as the client does', () => {
    expect(instanceFootprintSize({ scale: 1, rotationX: Math.PI / 2 }, tmpl)).toEqual({ width: 2, depth: 0.5 });
    expect(instanceFootprintSize({ scale: 1, rotationY: Math.PI / 2 }, tmpl)).toEqual({ width: 0.5, depth: 4 });
  });
  it('leaves flooring and a missing template alone', () => {
    expect(instanceFootprintSize({ scale: 3, rotationX: Math.PI / 2 }, { dimensions: { width: 2, depth: 4, height: 0.1 }, metadata: { flooring: true } })).toEqual({ width: 2, depth: 4 });
    expect(instanceFootprintSize({ scale: 1 }, null)).toEqual({ width: 0, depth: 0 });
  });
});
