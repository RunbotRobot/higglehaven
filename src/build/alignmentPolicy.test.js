// #5556: with Snap off the alignment assist never touches the position, however many neighbours stand within its reach.
import { describe, expect, it } from 'vitest';
import { alignedXY } from './alignmentPolicy.js';

// A stand-in for the assist beside a dense wall: an edge every 4 cm, so any value is within 5 cm of one.
const wallAssist = (calls) => (axis, value) => {
  calls.push(axis);
  return Math.round(value / 0.04) * 0.04;
};

describe('alignment assist and the Snap switch (#5556)', () => {
  it('with Snap off leaves the position exactly as requested and does not run the assist', () => {
    const calls = [];
    const out = alignedXY(false, { x: 1.013, y: -2.027 }, wallAssist(calls));
    expect(out).toEqual({ x: 1.013, y: -2.027, aligned: false });
    expect(calls).toEqual([]);
  });

  it('with Snap on runs the assist on both axes, as before', () => {
    const calls = [];
    const out = alignedXY(true, { x: 1.013, y: -2.027 }, wallAssist(calls));
    expect(calls).toEqual(['x', 'y']);
    expect(out.aligned).toBe(true);
    expect(out.x).toBeCloseTo(1.0, 9);
    expect(out.y).toBeCloseTo(-2.04, 9);
  });
});
