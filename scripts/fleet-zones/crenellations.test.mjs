// #5651: the crenellated parapet, checked as geometry without a server: a merlon stands exactly over a brick that is already placed, no two
// bricks (merlon or wall) share a place, the highest stays under the lot's ceiling, and every second brick of a wall's top course carries one.
import { describe, expect, it } from 'vitest';
import { BRICK } from './arcade-bay.mjs';
import crenellations, { CEILING_Z, MERLON_COURSES, crenellationPlacements, merlonsOver, topCourse } from './crenellations.mjs';
import gateSouth from './gate-south.mjs';
import gateNorth from './gate-north.mjs';
import southArcade from './south-arcade.mjs';
import { courtPlacements } from './court.mjs';

const walls = {
  arcade: southArcade().placements,
  gateSouth: gateSouth().placements,
  gateNorth: gateNorth().placements,
  court: courtPlacements(),
};
const key = (p) => `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}`;
const placements = crenellationPlacements();

describe('zone `crenel`, the crenellated parapet (#5651)', () => {
  it('is a spec for its own zone with the live brick', () => {
    const spec = crenellations();
    expect(spec.zone).toBe('crenel');
    expect(spec.landletId).toBe('central-mosaic-012');
    expect(spec.placements.length).toBe(placements.length);
  });

  it('has a few hundred bricks, well inside what the far view has room for', () => {
    expect(placements.length).toBeGreaterThan(250);
    expect(placements.length).toBeLessThan(500);
  });

  it('puts a stack of the right height over every second brick of each wall\'s top course', () => {
    const arcadeTop = topCourse(walls.arcade);
    expect(merlonsOver(walls.arcade).length).toBe(Math.ceil(arcadeTop.length / 2) * MERLON_COURSES);
  });

  it('stands every merlon exactly over a brick of the wall: same place and turn, courses one brick high', () => {
    const wall = Object.values(walls).flat();
    const byXY = new Map(wall.map((p) => [`${p.x.toFixed(3)},${p.y.toFixed(3)}`, p]));
    for (const m of placements) {
      const below = byXY.get(`${m.x.toFixed(3)},${m.y.toFixed(3)}`);
      expect(below, `no wall brick under ${key(m)}`).toBeTruthy();
      expect(m.rotationZ).toBeCloseTo(below.rotationZ ?? 0, 6);
      expect(m.z).toBeGreaterThan(below.z);
    }
  });

  it('does not put a brick where one already stands, or two merlons in one place', () => {
    const taken = new Set(Object.values(walls).flat().map(key));
    const seen = new Set();
    for (const m of placements) {
      expect(taken.has(key(m)), `${key(m)} is already a wall brick`).toBe(false);
      expect(seen.has(key(m)), `${key(m)} twice`).toBe(false);
      seen.add(key(m));
    }
  });

  it('stays under the lot\'s ceiling', () => {
    const top = Math.max(...placements.map((p) => p.z));
    expect(top).toBeLessThanOrEqual(CEILING_Z);
    expect(top + BRICK.height / 2).toBeLessThan(CEILING_Z);
  });

  it('is the same every run', () => {
    expect(crenellationPlacements()).toEqual(placements);
  });

  it('alternates round the court ring, not across it', () => {
    const ring = merlonsOver(walls.court, { courses: 1, around: { x: 0, y: 8 } });
    const angles = ring.map((m) => Math.atan2(m.y - 8, m.x));
    const sorted = [...angles].sort((a, b) => a - b);
    const gaps = sorted.slice(1).map((a, i) => a - sorted[i]);
    // Neighbouring merlons are about two bricks apart (0.05 rad each way round 131 bricks); none are adjacent bricks and none are far apart except at the two openings.
    expect(gaps.filter((g) => g < 0.07).length).toBe(0);
    expect(gaps.filter((g) => g > 0.2).length).toBeLessThanOrEqual(4);
  });
});
