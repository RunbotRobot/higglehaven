// #5581: the south gate as geometry: size, inside the server's square, nothing in the opening, arch bricks along the curve.
import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import spec, { GATE, gatePlacements } from './gate-south.mjs';

const placements = gatePlacements();
const longAxis = (b) => new Vector3(0, 1, 0).applyQuaternion(new Quaternion().setFromEuler(new Euler(b.rotationX, b.rotationY, b.rotationZ, 'XYZ')));

describe('zone G1, the south gate', () => {
  it('is a few hundred bricks on the zone code gates', () => {
    expect(spec().zone).toBe('gates');
    expect(placements.length).toBeGreaterThan(300);
    expect(placements.length).toBeLessThan(600);
  });
  it('stays inside the ±15.7 m square and the height range', () => {
    for (const { x, y, z } of placements) {
      expect(Math.abs(x)).toBeLessThan(15.7);
      expect(Math.abs(y)).toBeLessThan(15.7);
      expect(z).toBeGreaterThan(0);
      expect(z).toBeLessThan(5);
    }
  });
  it('leaves the opening clear below the springing', () => {
    for (const b of placements) expect(Math.abs(b.x) < GATE.opening / 2 && b.z < GATE.springing - 0.06).toBe(false);
  });
  it('lies wall bricks along x and arch bricks along the curve', () => {
    for (const b of placements) {
      const axis = longAxis(b);
      const dx = b.x; const dz = b.z - GATE.springing;
      const onArch = b.z >= GATE.springing - 0.06 && Math.hypot(dx, dz) < GATE.innerRadius + 0.2;
      if (!onArch) { expect(Math.abs(axis.x)).toBeGreaterThan(0.99); continue; }
      const r = Math.hypot(dx, dz);
      expect(Math.abs(axis.x * dx + axis.z * dz) / r).toBeLessThan(0.02); // perpendicular to the radius: along the tangent
    }
  });
  it('places no brick twice', () => {
    expect(new Set(placements.map((b) => `${b.x}|${b.z}|${b.rotationY}`)).size).toBe(placements.length);
  });
});
