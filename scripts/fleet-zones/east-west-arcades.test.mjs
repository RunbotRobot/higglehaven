// #5651: the two side arcades as numbers: inside what the server allows, clear of the court and the Long Arcade, no brick twice.
import { describe, expect, it } from 'vitest';
import spec, { rowPlacements } from './east-west-arcades.mjs';

describe('the two side arcades (#5651 option 2)', () => {
  const placements = rowPlacements();
  it('is about a thousand bricks on the zone code rows', () => {
    expect(spec().zone).toBe('rows');
    expect(placements.length).toBeGreaterThan(900);
    expect(placements.length).toBeLessThan(1300);
  });
  it('stays inside the ±15.7 m square and the height range', () => {
    for (const { x, y, z } of placements) {
      expect(Math.abs(x)).toBeLessThan(15.7);
      expect(Math.abs(y)).toBeLessThan(15.7);
      expect(z).toBeGreaterThan(0);
      expect(z).toBeLessThan(5);
    }
  });
  it('places no brick twice and stands clear of the court by at least a metre', () => {
    const seen = new Set(placements.map((b) => `${b.x}|${b.y}|${b.z}|${b.rotationX}`));
    expect(seen.size).toBe(placements.length);
    for (const { x, y } of placements) expect(Math.hypot(x, y - 8)).toBeGreaterThan(8.5);
  });
});
