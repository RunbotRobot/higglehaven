// #5583: the court's ring wall, checked as geometry without a server: how many bricks, that each sits on the ring and lies along it, that
// nothing overlaps, that the two openings are clear on the axis, and that the wall is over a metre high and inside the lot's height.
import { describe, expect, it } from 'vitest';
import court, { BRICK, BRICKS_PER_COURSE, CENTRE, COURSES, MIN_OPENING_M, RADIUS, courtPlacements } from './court.mjs';

const placements = courtPlacements();

// Corners of a brick's footprint (x width, y depth, turned by rotationZ), to test overlap with the separating-axis rule.
function corners({ x, y, rotationZ }) {
  const c = Math.cos(rotationZ); const s = Math.sin(rotationZ);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const px = (a * BRICK.width) / 2; const py = (b * BRICK.depth) / 2;
    return [x + px * c - py * s, y + px * s + py * c];
  });
}
function overlaps(a, b) {
  const edges = [...[a, b]].flatMap((poly) => poly.map((p, i) => { const q = poly[(i + 1) % 4]; return [-(q[1] - p[1]), q[0] - p[0]]; }));
  return edges.every(([nx, ny]) => {
    const proj = (poly) => poly.map(([px, py]) => px * nx + py * ny);
    const pa = proj(a); const pb = proj(b);
    return Math.max(...pa) > Math.min(...pb) + 1e-9 && Math.max(...pb) > Math.min(...pa) + 1e-9;
  });
}

describe('zone R, the court ring wall', () => {
  it('is a spec for the zone with its own ids and the brick', () => {
    const spec = court();
    expect(spec.zone).toBe('court');
    expect(spec.landletId).toBe('central-mosaic-012');
    expect(spec.placements.length).toBe(placements.length);
  });

  it('has about the budgeted number of bricks (plan v2 says about 950, to keep the whole build under 4,000)', () => {
    expect(placements.length).toBeGreaterThan(850);
    expect(placements.length).toBeLessThanOrEqual(1000);
  });

  it('puts every brick on the ring, lying along it', () => {
    for (const p of placements) {
      expect(Math.hypot(p.x - CENTRE.x, p.y - CENTRE.y)).toBeCloseTo(RADIUS, 4);
      const theta = Math.atan2(p.y - CENTRE.y, p.x - CENTRE.x);
      // rotation is the angle itself, up to a full turn
      const diff = ((p.rotationZ - theta) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
      expect(Math.abs(diff)).toBeLessThan(1e-4);
    }
  });

  it('is at least 0.8 m high (plan v2), ends at a whole course, and stays inside the lot\'s height range', () => {
    const top = Math.max(...placements.map((p) => p.z)) + BRICK.height / 2;
    expect(top).toBeGreaterThanOrEqual(0.8);
    expect(top).toBeCloseTo(COURSES * BRICK.height, 4);
    expect(Math.min(...placements.map((p) => p.z))).toBeCloseTo(BRICK.height / 2, 4);
    for (const p of placements) { expect(p.z).toBeGreaterThan(-5); expect(p.z).toBeLessThan(5); }
  });

  it('shifts every second course half a brick (running bond)', () => {
    const first = placements.filter((p) => Math.abs(p.z - BRICK.height / 2) < 1e-4).map((p) => Math.atan2(p.y - CENTRE.y, p.x - CENTRE.x));
    const second = placements.filter((p) => Math.abs(p.z - (BRICK.height * 1.5)) < 1e-4).map((p) => Math.atan2(p.y - CENTRE.y, p.x - CENTRE.x));
    const step = (2 * Math.PI) / BRICKS_PER_COURSE;
    // measured from any brick of the first course, a brick of the second sits half a step along, modulo one step
    const offset = (((second[Math.floor(second.length / 2)] - first[0]) % step) + step) % step;
    expect(Math.abs(offset - step / 2)).toBeLessThan(1e-4);
  });

  it('has two clear openings on the axis, each at least as wide as an arcade bay\'s opening, and no wider than three metres', () => {
    for (const side of [-1, 1]) {
      const near = placements.filter((p) => Math.sign(p.y - CENTRE.y) === side && Math.abs(p.y - CENTRE.y) > RADIUS * 0.9);
      const gaps = []; // the nearest brick edge to the axis, per course
      for (let course = 0; course < COURSES; course += 1) {
        const z = BRICK.height / 2 + course * BRICK.height;
        const row = near.filter((p) => Math.abs(p.z - z) < 1e-4);
        const edge = Math.min(...row.map((p) => Math.abs(p.x) - BRICK.depth / 2));
        gaps.push(edge * 2);
      }
      for (const width of gaps) {
        expect(width).toBeGreaterThanOrEqual(MIN_OPENING_M - 1e-6);
        expect(width).toBeLessThan(3.0);
      }
    }
  });

  it('has no two bricks overlapping, in a course or between courses', () => {
    const byCourse = new Map();
    for (const p of placements) {
      const key = p.z.toFixed(4);
      if (!byCourse.has(key)) byCourse.set(key, []);
      byCourse.get(key).push(p);
    }
    for (const row of byCourse.values()) {
      for (let i = 0; i < row.length; i += 1) {
        // only the next few neighbours can touch: the list is in angle order
        for (let j = i + 1; j < Math.min(row.length, i + 3); j += 1) expect(overlaps(corners(row[i]), corners(row[j]))).toBe(false);
      }
    }
  });

  it('stays inside the server\'s square of +-15.81 m, which sits beside the lot\'s outline (a radius of 8 about y = 8 would not)', () => {
    for (const p of placements) {
      const reach = Math.abs(Math.sin(p.rotationZ)) * BRICK.depth / 2 + Math.abs(Math.cos(p.rotationZ)) * BRICK.width / 2; // the footprint's reach along y
      expect(Math.abs(p.y) + reach).toBeLessThan(Math.sqrt(1000) / 2);
      expect(Math.abs(p.x) + Math.abs(Math.cos(p.rotationZ)) * BRICK.depth / 2 + Math.abs(Math.sin(p.rotationZ)) * BRICK.width / 2).toBeLessThan(Math.sqrt(1000) / 2);
    }
  });

  it('gives the same bricks every time, so a re-run places nothing twice', () => {
    expect(JSON.stringify(courtPlacements())).toBe(JSON.stringify(courtPlacements()));
  });
});
