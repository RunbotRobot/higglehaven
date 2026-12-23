// #5579: the south arcade as numbers: five bays and a closing pier, every brick inside what the server allows, no brick placed twice.
import { describe, expect, it } from 'vitest';
import spec, { southArcadePlacements } from './south-arcade.mjs';

describe('zone C, the south arcade', () => {
  const placements = southArcadePlacements();
  it('is five bays and a closing pier on the zone code south', () => {
    expect(spec().zone).toBe('south');
    expect(placements.length).toBeGreaterThan(700);
    expect(placements.length).toBeLessThan(1000);
  });
  it('stays inside the ±15.7 m square and the height range', () => {
    for (const { x, y, z } of placements) {
      expect(Math.abs(x)).toBeLessThan(15.7);
      expect(Math.abs(y)).toBeLessThan(15.7);
      expect(z).toBeGreaterThan(0);
      expect(z).toBeLessThan(5);
    }
  });
  it('places no brick twice', () => {
    const seen = new Set(placements.map((b) => `${b.x}|${b.y}|${b.z}|${b.rotationX}`));
    expect(seen.size).toBe(placements.length);
  });
});
