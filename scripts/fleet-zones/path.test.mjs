// #5651 option 3: the court's herringbone floor, checked as geometry without a server: its own ids and brick, how many bricks (inside what is left of the
// far view's triangle budget), that no two of its bricks overlap, that none overlaps the first course of the pavilion's piers or the court's ring wall
// (the floor is one course high, so only first courses can meet it), and that it stays clear of the piers and inside the court's two openings.
import { describe, expect, it } from 'vitest';
import path, { HALF_WIDTH, Y_FROM, Y_TO, pathPlacements } from './path.mjs';
import { BRICK, courtPlacements } from './court.mjs';
import { pavilionPlacements } from './pavilion.mjs';

const placements = pathPlacements();

function corners({ x, y, rotationZ = 0 }) {
  const c = Math.cos(rotationZ); const s = Math.sin(rotationZ);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const px = (a * BRICK.width) / 2; const py = (b * BRICK.depth) / 2;
    return [x + px * c - py * s, y + px * s + py * c];
  });
}
// Separating axes; bricks that only touch (an edge shared, to the 6 decimals a placement is rounded to) are not overlapping.
function overlaps(a, b) {
  const edges = [a, b].flatMap((poly) => poly.map((p, i) => { const q = poly[(i + 1) % 4]; return [-(q[1] - p[1]), q[0] - p[0]]; }));
  return edges.every(([nx, ny]) => {
    const proj = (poly) => poly.map(([px, py]) => px * nx + py * ny);
    const pa = proj(a); const pb = proj(b);
    return Math.max(...pa) > Math.min(...pb) + 1e-4 && Math.max(...pb) > Math.min(...pa) + 1e-4;
  });
}

describe('the court floor (option 3 of #5651)', () => {
  it('is a spec for the zone with its own ids and the brick', () => {
    const spec = path();
    expect(spec.zone).toBe('path');
    expect(spec.landletId).toBe('central-mosaic-012');
    expect(spec.placements.length).toBe(placements.length);
  });

  it('is one flat course of a few hundred bricks, inside what the far view has left (about 29,000 triangles at 68 a brick)', () => {
    expect(placements.length).toBeGreaterThan(150);
    expect(placements.length * 68).toBeLessThan(29000);
    for (const p of placements) expect(p.z).toBeCloseTo(BRICK.height / 2, 5);
  });

  it('keeps every brick inside the strip between the two openings, clear of the piers (inner face 0.88 m from the axis)', () => {
    for (const p of placements) {
      expect(p.y).toBeGreaterThanOrEqual(Y_FROM - 1e-9);
      expect(p.y).toBeLessThanOrEqual(Y_TO + 1e-9);
      expect(Math.abs(p.x)).toBeLessThanOrEqual(HALF_WIDTH + 1e-6);
      for (const [cx] of corners(p)) expect(Math.abs(cx)).toBeLessThan(0.88);
    }
  });

  it('has no two bricks overlapping', () => {
    const polys = placements.map(corners);
    for (let i = 0; i < placements.length; i += 1) {
      for (let j = i + 1; j < placements.length; j += 1) {
        if (Math.abs(placements[i].y - placements[j].y) > 1) continue;
        if (overlaps(polys[i], polys[j])) throw new Error(`bricks ${i} and ${j} overlap`);
      }
    }
  });

  it('does not overlap the first course of the pavilion piers or the court wall', () => {
    const low = (p) => p.z < BRICK.height * 1.5;
    const others = [...pavilionPlacements().filter(low), ...courtPlacements().filter(low)].map((p) => ({ ...p, rotationZ: p.rotationZ ?? 0 }));
    const polys = placements.map(corners);
    for (let i = 0; i < placements.length; i += 1) {
      for (const o of others) {
        if (Math.abs(placements[i].y - o.y) > 1 || Math.abs(placements[i].x - o.x) > 1) continue;
        // a tilted brick has its own footprint; only an untilted one lies in the floor's course
        if (o.rotationX || o.rotationY) continue;
        if (overlaps(polys[i], corners(o))) throw new Error(`floor brick ${i} overlaps a pier or wall brick at (${o.x}, ${o.y})`);
      }
    }
  });
});
