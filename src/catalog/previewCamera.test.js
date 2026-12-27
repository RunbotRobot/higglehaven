import { describe, expect, it } from 'vitest';
import { clampPanOffset, readTap } from './previewCamera.js';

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

describe('readTap (#5785: a double tap with a finger brings the whole model back)', () => {
  const down = { x: 100, y: 100, t: 1000 };
  it('one still tap is remembered, not a double tap', () => {
    expect(readTap(down, { x: 100, y: 101, t: 1060 }, null)).toEqual({ double: false, lastTap: { x: 100, y: 101, t: 1060 } });
  });
  it('a second still tap soon after, close by, is a double tap and forgets the first', () => {
    const first = readTap(down, { x: 100, y: 100, t: 1060 }, null).lastTap;
    expect(readTap({ x: 102, y: 100, t: 1150 }, { x: 102, y: 100, t: 1200 }, first)).toEqual({ double: true, lastTap: null });
  });
  it('a second tap too late is only a new first tap', () => {
    const first = { x: 100, y: 100, t: 1060 };
    expect(readTap({ x: 100, y: 100, t: 1700 }, { x: 100, y: 100, t: 1760 }, first)).toEqual({ double: false, lastTap: { x: 100, y: 100, t: 1760 } });
  });
  it('a second tap far from the first is not a double tap', () => {
    const first = { x: 100, y: 100, t: 1060 };
    expect(readTap({ x: 200, y: 100, t: 1150 }, { x: 200, y: 100, t: 1200 }, first).double).toBe(false);
  });
  it('a touch that moved is a turn or a slide: not a tap, and it breaks a double tap in progress', () => {
    const first = { x: 100, y: 100, t: 1060 };
    expect(readTap({ x: 100, y: 100, t: 1150 }, { x: 160, y: 100, t: 1200 }, first)).toEqual({ double: false, lastTap: null });
  });
  it('a long press is not a tap', () => {
    expect(readTap({ x: 1, y: 1, t: 0 }, { x: 1, y: 1, t: 800 }, null)).toEqual({ double: false, lastTap: null });
  });
});
