// #5584: the pavilion's piers, ring beam and domed shell, checked as geometry without a server: the count, the height, that every brick sits
// where the formula says and faces the way it should (the dome's bricks lie on the sphere with their faces along its normal), that no two
// bricks of a pier or a ring overlap, and that the court's axis stays open between the piers.
import { describe, expect, it } from 'vitest';
import { Euler, Vector3 } from 'three';
import pavilion, { BRICK, CENTRE, PIERS, PIER_COURSES, PIER_RING_RADIUS, domeGeometry, pavilionPlacements } from './pavilion.mjs';

const placements = pavilionPlacements();
const pierBricks = placements.filter((p) => p.z < PIER_COURSES * BRICK.height);
const beamBricks = placements.filter((p) => p.z > PIER_COURSES * BRICK.height && p.z < (PIER_COURSES + 2) * BRICK.height && Math.abs(Math.hypot(p.x - CENTRE.x, p.y - CENTRE.y) - PIER_RING_RADIUS) < 1e-3);
const domeBricks = placements.filter((p) => !pierBricks.includes(p) && !beamBricks.includes(p));
const g = domeGeometry();
const sphereCentre = new Vector3(CENTRE.x, CENTRE.y, g.centreZ);
const axisOf = (p, axis) => new Vector3(...axis).applyEuler(new Euler(p.rotationX, p.rotationY, p.rotationZ, 'XYZ'));

function planCorners(p) {
  const c = Math.cos(p.rotationZ); const s = Math.sin(p.rotationZ);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const px = (a * BRICK.width) / 2; const py = (b * BRICK.depth) / 2;
    return [p.x + px * c - py * s, p.y + px * s + py * c];
  });
}
function overlap(a, b) {
  const edges = [a, b].flatMap((poly) => poly.map((pt, i) => { const q = poly[(i + 1) % 4]; return [-(q[1] - pt[1]), q[0] - pt[0]]; }));
  return edges.every(([nx, ny]) => {
    const proj = (poly) => poly.map(([px, py]) => px * nx + py * ny);
    const pa = proj(a); const pb = proj(b);
    return Math.max(...pa) > Math.min(...pb) + 1e-6 && Math.max(...pb) > Math.min(...pa) + 1e-6;
  });
}

describe('zone V, the pavilion', () => {
  it('is a spec for the zone with its own prefix and the brick', () => {
    const spec = pavilion();
    expect(spec.zone).toBe('pavilion');
    expect(spec.landletId).toBe('central-mosaic-012');
    expect(spec.placements.length).toBe(placements.length);
  });

  it('is within the budget (about 1,700 bricks)', () => {
    expect(placements.length).toBeGreaterThan(1000);
    expect(placements.length).toBeLessThanOrEqual(1700);
  });

  it('has eight piers of four bricks a course for 27 courses, 3 m on a ring about the court\'s centre', () => {
    expect(pierBricks.length).toBe(PIERS * PIER_COURSES * 4);
    expect(Math.max(...pierBricks.map((p) => p.z)) + BRICK.height / 2).toBeCloseTo(PIER_COURSES * BRICK.height, 4);
    expect(PIER_COURSES * BRICK.height).toBeGreaterThan(2.9);
    for (const p of pierBricks) expect(Math.hypot(p.x - CENTRE.x, p.y - CENTRE.y)).toBeLessThan(PIER_RING_RADIUS + 0.4);
  });

  it('keeps the court\'s axis open between the piers', () => {
    for (const p of pierBricks) expect(Math.abs(p.x - CENTRE.x)).toBeGreaterThan(0.8);
  });

  it('has no two bricks of a pier course overlapping', () => {
    const byKey = new Map();
    for (const p of pierBricks) {
      const key = `${p.z.toFixed(4)}:${Math.round(Math.atan2(p.y - CENTRE.y, p.x - CENTRE.x) * 8 / Math.PI)}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(p);
    }
    for (const group of byKey.values()) {
      expect(group.length).toBeLessThanOrEqual(4);
      for (let i = 0; i < group.length; i += 1) for (let j = i + 1; j < group.length; j += 1) expect(overlap(planCorners(group[i]), planCorners(group[j]))).toBe(false);
    }
  });

  it('has a continuous ring beam of two courses on top of the piers, its bricks not overlapping along the ring', () => {
    expect(beamBricks.length).toBeGreaterThan(80);
    const lower = beamBricks.filter((p) => Math.abs(p.z - (PIER_PIER(0))) < 1e-4);
    expect(lower.length).toBeGreaterThan(40);
    const sorted = [...lower].sort((a, b) => Math.atan2(a.y - CENTRE.y, a.x - CENTRE.x) - Math.atan2(b.y - CENTRE.y, b.x - CENTRE.x));
    for (let i = 0; i < sorted.length; i += 1) expect(overlap(planCorners(sorted[i]), planCorners(sorted[(i + 1) % sorted.length]))).toBe(false);
  });

  it('closes the dome at 4.6 m and starts it on the beam', () => {
    const top = Math.max(...domeBricks.map((p) => p.z)) + BRICK.height / 2;
    expect(top).toBeCloseTo(4.6, 3);
    expect(Math.min(...domeBricks.map((p) => p.z))).toBeGreaterThan((PIER_COURSES + 2) * BRICK.height);
  });

  it('lays every dome brick on the sphere, its face along the sphere\'s normal and its long side along the ring', () => {
    const shell = domeBricks.slice(0, -1); // the last one is the flat cap
    expect(shell.length).toBeGreaterThan(300);
    for (const p of shell) {
      const position = new Vector3(p.x, p.y, p.z);
      expect(position.distanceTo(sphereCentre)).toBeCloseTo(g.sphereRadius, 3);
      const normal = axisOf(p, [0, 0, 1]);
      expect(normal.dot(position.clone().sub(sphereCentre).normalize())).toBeGreaterThan(0.9999);
      const along = axisOf(p, [0, 1, 0]); // the long side: horizontal, tangent to the ring
      expect(Math.abs(along.z)).toBeLessThan(1e-4);
      expect(Math.abs(along.dot(new Vector3(p.x - CENTRE.x, p.y - CENTRE.y, 0).normalize()))).toBeLessThan(1e-3);
    }
  });

  it('does not overlap in a dome ring (centres at least a brick apart, measured on the chord)', () => {
    const rings = new Map();
    for (const p of domeBricks.slice(0, -1)) {
      const key = p.z.toFixed(4);
      if (!rings.has(key)) rings.set(key, []);
      rings.get(key).push(p);
    }
    for (const ring of rings.values()) {
      const rho = Math.hypot(ring[0].x - CENTRE.x, ring[0].y - CENTRE.y);
      const chord = 2 * rho * Math.sin(Math.PI / ring.length);
      expect(chord).toBeGreaterThanOrEqual(BRICK.depth);
    }
  });

  it('stays well inside the server\'s +-15.81 m square', () => {
    for (const p of placements) {
      expect(Math.abs(p.x - 0)).toBeLessThan(5);
      expect(Math.abs(p.y)).toBeLessThan(15.81 - 0.5);
    }
  });

  it('gives the same bricks every time', () => {
    expect(JSON.stringify(pavilionPlacements())).toBe(JSON.stringify(pavilionPlacements()));
  });
});

function PIER_PIER(course) { return PIER_COURSES * BRICK.height + BRICK.height / 2 + course * BRICK.height; }
