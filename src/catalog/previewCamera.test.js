import { describe, expect, it } from 'vitest';
import { clampPanOffset } from './previewCamera.js';

describe('the preview camera never loses the model (#5785)', () => {
  it('leaves a view that is still within the model alone', () => {
    expect(clampPanOffset({ x: 0.2, y: 0, z: 0.3 }, 1)).toEqual({ x: 0, y: 0, z: 0 });
    expect(clampPanOffset({ x: 0, y: 0, z: 0 }, 1)).toEqual({ x: 0, y: 0, z: 0 });
  });
  it('pulls a view slid too far back to the model radius', () => {
    const move = clampPanOffset({ x: 0, y: 0, z: 3 }, 1);
    expect(move).toEqual({ x: 0, y: 0, z: -2 });
  });
  it('keeps the direction of the slide', () => {
    const target = { x: 3, y: 4, z: 0 }; // length 5, radius 1
    const move = clampPanOffset(target, 1);
    const after = { x: target.x + move.x, y: target.y + move.y, z: target.z + move.z };
    expect(Math.hypot(after.x, after.y, after.z)).toBeCloseTo(1);
    expect(after.x / after.y).toBeCloseTo(3 / 4);
  });
  it('does nothing for a model with no size', () => {
    expect(clampPanOffset({ x: 5, y: 0, z: 0 }, 0)).toEqual({ x: 0, y: 0, z: 0 });
  });
});
