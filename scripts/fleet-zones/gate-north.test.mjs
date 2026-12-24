// #5582: the north gate: the same arch as the south gate at y = 15.62, inside the server's square and clear of the court ring.
import { describe, expect, it } from 'vitest';
import spec, { GATE_NORTH } from './gate-north.mjs';
import { courtPlacements, CENTRE, RADIUS } from './court.mjs';

const placements = spec().placements;

describe('zone G2, the north gate', () => {
  it('is a few hundred bricks on the zone code gaten', () => {
    expect(spec().zone).toBe('gaten');
    expect(placements.length).toBeGreaterThan(200);
    expect(placements.length).toBeLessThan(450);
  });
  it('stays inside the ±15.7 m square (centres), at the gate wall y', () => {
    for (const b of placements) {
      expect(b.y).toBe(GATE_NORTH.y);
      expect(Math.abs(b.y)).toBeLessThan(15.7);
      expect(Math.abs(b.x)).toBeLessThan(GATE_NORTH.halfLength + 0.2);
    }
  });
  it('stands clear of the court ring (no gate brick within 0.2 m of a ring brick centre)', () => {
    const ring = courtPlacements();
    let nearest = Infinity;
    for (const b of placements) for (const r of ring) nearest = Math.min(nearest, Math.hypot(b.x - r.x, b.y - r.y));
    expect(nearest).toBeGreaterThan(0.2);
    expect(CENTRE.y + RADIUS).toBeLessThan(GATE_NORTH.y);
  });
});
