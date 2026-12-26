import { describe, it, expect } from 'vitest';
import { crowdAdjustedStep, barrierOffset, easeCrowdOffset, AVATAR_HARD_RADIUS_M, AVATAR_SOFT_ZONE_M } from './avatarCrowding.js';

describe('crowdAdjustedStep (#4389)', () => {
  const other = { x: 0, y: 0 };
  it('leaves a step alone when nobody is near', () => {
    expect(crowdAdjustedStep(5, 0, -0.1, 0, [other])).toEqual({ dx: -0.1, dy: 0 });
  });
  it('slows a step toward someone inside the soft zone, more the closer', () => {
    const far = crowdAdjustedStep(AVATAR_HARD_RADIUS_M + AVATAR_SOFT_ZONE_M * 0.8, 0, -0.1, 0, [other]);
    const near = crowdAdjustedStep(AVATAR_HARD_RADIUS_M + AVATAR_SOFT_ZONE_M * 0.2, 0, -0.1, 0, [other]);
    expect(far.dx).toBeLessThan(0);
    expect(Math.abs(near.dx)).toBeLessThan(Math.abs(far.dx));
    expect(Math.abs(far.dx)).toBeLessThan(0.1);
  });
  it('stops a step toward someone at the hard barrier but slides sideways', () => {
    const r = crowdAdjustedStep(AVATAR_HARD_RADIUS_M, 0, -0.1, 0.05, [other]);
    expect(r.dx).toBeCloseTo(0, 9);
    expect(r.dy).toBeCloseTo(0.05, 9);
  });
  it('never resists a step away, even from inside the barrier', () => {
    expect(crowdAdjustedStep(0.3, 0, 0.1, 0, [other])).toEqual({ dx: 0.1, dy: 0 });
  });
});

describe('the drawn spot of someone else stays outside the viewer (#5781)', () => {
  it('wants no offset outside the barrier', () => {
    expect(barrierOffset(1, 0, 0, 0)).toEqual({ x: 0, y: 0 });
    expect(barrierOffset(AVATAR_HARD_RADIUS_M, 0, 0, 0)).toEqual({ x: 0, y: 0 });
  });
  it('carries a spot inside to the edge, along the line from the viewer', () => {
    const o = barrierOffset(0.2, 0, 0, 0);
    expect(0.2 + o.x).toBeCloseTo(AVATAR_HARD_RADIUS_M, 6);
    expect(o.y).toBeCloseTo(0, 6);
    const d = barrierOffset(-0.3, -0.4, 0, 0); // distance 0.5, towards -x -y
    expect(Math.hypot(-0.3 + d.x, -0.4 + d.y)).toBeCloseTo(AVATAR_HARD_RADIUS_M, 6);
  });
  it('steps out somewhere sensible from the dead centre', () => {
    const o = barrierOffset(0, 0, 0, 0);
    expect(Math.hypot(o.x, o.y)).toBeCloseTo(AVATAR_HARD_RADIUS_M, 6);
  });
  it('eases toward the wanted offset, out faster than back, and never overshoots', () => {
    const crowd = { x: 0, y: 0 };
    easeCrowdOffset(crowd, { x: 0.4, y: 0 }, 1 / 60);
    expect(crowd.x).toBeGreaterThan(0);
    expect(crowd.x).toBeLessThan(0.4);
    for (let i = 0; i < 120; i += 1) easeCrowdOffset(crowd, { x: 0.4, y: 0 }, 1 / 60);
    expect(crowd.x).toBeCloseTo(0.4, 3);
    const outStep = (() => { const c = { x: 0, y: 0 }; easeCrowdOffset(c, { x: 0.4, y: 0 }, 1 / 60); return c.x; })();
    const backStep = (() => { const c = { x: 0.4, y: 0 }; easeCrowdOffset(c, { x: 0, y: 0 }, 1 / 60); return 0.4 - c.x; })();
    expect(outStep).toBeGreaterThan(backStep);
  });
  it('ignores a bad frame time', () => {
    const crowd = { x: 0.1, y: 0 };
    easeCrowdOffset(crowd, { x: 0.4, y: 0 }, NaN);
    expect(crowd.x).toBe(0.1);
  });
});
