import { describe, it, expect } from 'vitest';
import { BAY, BRICK, arcadeBay } from './arcade-bay.mjs';
import pilotSpec from './arcade-bay.mjs';
import { readSpec, checkPlacements } from '../fleet-build-lib.mjs';

// #5577 (leaf P of #5572): the bay is made by formula, so its shape is checked, not looked at.
describe('one arcade bay', () => {
  const bay = arcadeBay({ y0: -21.45 });
  const arch = bay.filter((brick) => brick.rotationX !== 0);

  it('is a bay-sized number of bricks, deterministic, with an arch ring of two courses', () => {
    expect(bay.length).toBeGreaterThan(120);
    expect(bay.length).toBeLessThan(220);
    expect(arcadeBay({ y0: -21.45 })).toEqual(bay);
    expect(arch.length).toBeGreaterThanOrEqual(18);
  });

  it('stands on the grass, reaches the parapet and no higher', () => {
    const zs = bay.map((b) => b.z);
    expect(Math.min(...zs)).toBeCloseTo(BRICK.height / 2, 3);
    expect(Math.max(...zs) + BRICK.height / 2).toBeCloseTo(BAY.parapet, 1);
  });

  it('places no two bricks on top of each other, in the wall or in the ring', () => {
    let closest = Infinity;
    for (let i = 0; i < bay.length; i += 1) {
      for (let j = i + 1; j < bay.length; j += 1) closest = Math.min(closest, Math.hypot(bay[i].y - bay[j].y, bay[i].z - bay[j].z));
    }
    expect(closest).toBeGreaterThan(0.1);
  });

  it('leaves the opening clear below the springing', () => {
    const centre = -21.45 + BAY.pier + BAY.opening / 2;
    const inside = bay.filter((b) => Math.abs(b.y - centre) < BAY.opening / 2 && b.z < BAY.springing - 0.05);
    expect(inside).toEqual([]);
  });

  it('keeps every brick of the bay inside its own 3 m, and two bays side by side share no brick', () => {
    const next = arcadeBay({ y0: -21.45 + BAY.pitch });
    expect(bay.every((b) => b.y > -21.45 - 1.5 && b.y < -21.45 + BAY.pitch + 1.5)).toBe(true);
    const keys = new Set(bay.map((b) => `${b.y},${b.z}`));
    expect(next.some((b) => keys.has(`${b.y},${b.z}`))).toBe(false);
  });

  it('turns the ring bricks so their long side follows the curve', () => {
    const centre = -21.45 + BAY.pier + BAY.opening / 2;
    for (const brick of arch) {
      const angle = Math.atan2(brick.z - BAY.springing, brick.y - centre);
      expect(Math.cos(brick.rotationX - angle - Math.PI / 2)).toBeCloseTo(1, 2);
    }
  });
});

describe('the pilot spec', () => {
  it('is a valid zone spec whose ids all carry the pilot prefix, and fits the live lot\'s height range', () => {
    const spec = readSpec(pilotSpec());
    expect(spec.zone).toBe('pilot');
    expect(spec.placements.every((p) => p.instanceId.startsWith('fb-pilot-'))).toBe(true);
    const square = [{ x: -15, y: -30 }, { x: 15, y: -30 }, { x: 15, y: 30 }, { x: -15, y: 30 }];
    const template = { dimensions: { width: BRICK.width, depth: BRICK.depth, height: BRICK.height }, metadata: {} };
    expect(() => checkPlacements(spec.placements, { landlet: { polygon: square }, levels: [], template })).not.toThrow();
  });
});
