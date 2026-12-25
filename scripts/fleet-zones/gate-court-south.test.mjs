// #5742 part 2: the court's south arch stands inside the square, clear of the court ring, the arcade's closing pier and the herringbone floor,
// and holds the far view's budget.
import { describe, expect, it } from 'vitest';
import spec, { GATE_COURT_SOUTH } from './gate-court-south.mjs';
import { courtPlacements } from './court.mjs';
import { southArcadePlacements } from './south-arcade.mjs';
import pathSpec from './path.mjs';

const placements = spec().placements;
const nearest = (set, only = () => true) => {
  let m = Infinity;
  for (const b of placements.filter(only)) for (const r of set) m = Math.min(m, Math.hypot(b.x - r.x, b.y - r.y));
  return m;
};

describe('the court south arch', () => {
  it('is on the zone code gatec and within the far view budget', () => {
    expect(spec().zone).toBe('gatec');
    expect(placements.length).toBeGreaterThan(150);
    expect(placements.length * 68).toBeLessThan(17000);
  });
  it('stands at one y inside the ±15.7 m square', () => {
    for (const b of placements) {
      expect(b.y).toBe(GATE_COURT_SOUTH.y);
      expect(Math.abs(b.x)).toBeLessThan(GATE_COURT_SOUTH.halfLength + 0.2);
    }
  });
  it('is clear of the court ring and of every arcade brick (centres at least 0.4 m apart)', () => {
    expect(nearest(courtPlacements())).toBeGreaterThan(0.4);
    expect(nearest(southArcadePlacements())).toBeGreaterThan(0.4);
  });
  it('does not touch the herringbone floor: its low bricks stand beside the opening, not on the path', () => {
    expect(nearest(pathSpec().placements, (b) => b.z < 0.3)).toBeGreaterThan(0.2);
  });
});
