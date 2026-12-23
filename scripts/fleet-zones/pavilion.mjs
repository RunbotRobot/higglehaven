// #5584 (zone V of #5572, the fleet's build on its own lándlet): the court's pavilion. Eight square brick piers on a ring of radius 3 m about
// the court's centre (0, 8), 27 courses (2.98 m), a ring beam of two courses across their tops, and a domed shell of bricks, one brick
// thick, closing at 4.6 m. Prefix `fb-pavilion-`. Nothing here places anything: scripts/fleet-build.mjs does, and nobody places on the live
// lot before leaf P (#5577) has reported what it can hold.
//   node scripts/fleet-build.mjs scripts/fleet-zones/pavilion.mjs --dry-run
//
// The brick (catalog "Brick"): 0.18467 m wide (x), 0.35417 m deep (y), 0.11053 m tall (z); an item's z is its centre; rotations are radians
// applied in three.js's default Euler order XYZ (placementHandle.js), so the tilt a dome brick needs (about its own long axis, after it is
// turned to lie along the ring) is composed as a quaternion here and turned into those three angles.
//
// Piers: four bricks to a course in a pinwheel around a small hole (0.539 m square), the pinwheel turned a quarter each course so the joints
// do not line up. The piers stand at 22.5 + 45k degrees, so the court's axis (the openings at x = 0) runs between two of them.
// Dome: a spherical cap on a base of radius 3 closing at 4.6 m (outer face), its bricks laid with the long side along the ring and the
// short side down the meridian, tilted to follow the surface, in rings as many as fit. The last ring is closed with one brick lying flat.
import { Euler, Quaternion, Vector3 } from 'three';

export const BRICK_TEMPLATE_ID = '9bcd82ce-95b9-4eca-9b81-7aae89776d37';
export const BRICK = Object.freeze({ width: 0.18467438966035843, depth: 0.35416981764137745, height: 0.1105343038216234 });
export const CENTRE = Object.freeze({ x: 0, y: 8 });
export const PIER_RING_RADIUS = 3;
export const PIERS = 8;
export const PIER_COURSES = 27; // 2.984 m
export const BEAM_COURSES = 2;
export const DOME_TOP_M = 4.6; // the outer face at the apex
export const PIER_SIZE = BRICK.depth + BRICK.width; // 0.539 m: a pinwheel of four bricks

const BEAM_BRICK_GAP = 1.0; // ring-beam bricks are spaced 1.0 x their length between centres at the beam's own radius
const CHORD = (radius, count) => 2 * radius * Math.sin(Math.PI / count);
const round = (value) => Math.round(value * 1e6) / 1e6;

// Euler XYZ angles that turn a brick: first tilt it about its own long axis (local y) by `tilt` radians (positive lowers its outer short end),
// then turn the whole thing about z by `yaw`.
function angles(yaw, tilt) {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), yaw).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), tilt));
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  return { rotationX: round(e.x), rotationY: round(e.y), rotationZ: round(e.z) };
}

function pier(index) {
  const out = [];
  const angle = (22.5 + 45 * index) * (Math.PI / 180);
  const px = CENTRE.x + PIER_RING_RADIUS * Math.cos(angle);
  const py = CENTRE.y + PIER_RING_RADIUS * Math.sin(angle);
  const half = PIER_SIZE / 2;
  const a = half - BRICK.width / 2; // the long axis of a brick runs along the pier's local v (offset a in u) or u (offset a in v)
  const b = half - BRICK.depth / 2;
  // The pinwheel in the pier's own frame (u along the ring's radial direction, v along its tangent): [u, v, long axis along v?].
  const wheel = [[-a, b, true], [b, a, false], [a, -b, true], [-b, -a, false]];
  for (let course = 0; course < PIER_COURSES; course += 1) {
    const z = BRICK.height / 2 + course * BRICK.height;
    const turn = (course % 2) * (Math.PI / 2); // a quarter turn about the pier's centre each second course
    for (const [u0, v0, alongV] of wheel) {
      const u = u0 * Math.cos(turn) - v0 * Math.sin(turn);
      const v = u0 * Math.sin(turn) + v0 * Math.cos(turn);
      const longAlongV = (turn === 0) ? alongV : !alongV;
      const yaw = angle + (longAlongV ? 0 : Math.PI / 2);
      out.push({ x: round(px + u * Math.cos(angle) - v * Math.sin(angle)), y: round(py + u * Math.sin(angle) + v * Math.cos(angle)), z: round(z), ...angles(yaw, 0) });
    }
  }
  return out;
}

function beam() {
  const out = [];
  const base = PIER_COURSES * BRICK.height;
  const radius = PIER_RING_RADIUS;
  const count = Math.floor((2 * Math.PI * (radius - BRICK.width / 2)) / (BRICK.depth * BEAM_BRICK_GAP) * 0.999);
  const step = (2 * Math.PI) / count;
  for (let course = 0; course < BEAM_COURSES; course += 1) {
    const z = base + BRICK.height / 2 + course * BRICK.height;
    const shift = (course % 2) * step / 2;
    for (let i = 0; i < count; i += 1) {
      const theta = i * step + shift;
      out.push({ x: round(CENTRE.x + radius * Math.cos(theta)), y: round(CENTRE.y + radius * Math.sin(theta)), z: round(z), ...angles(theta, 0) });
    }
  }
  return out;
}

export function domeGeometry() {
  const baseZ = (PIER_COURSES + BEAM_COURSES) * BRICK.height;
  const apexMid = DOME_TOP_M - BRICK.height / 2; // the mid-thickness surface of the shell at the apex
  const height = apexMid - baseZ;
  const a = PIER_RING_RADIUS;
  const sphereRadius = (a * a + height * height) / (2 * height);
  return { baseZ, apexMid, height, sphereRadius, centreZ: apexMid - sphereRadius, baseAngle: Math.asin(a / sphereRadius) };
}

function dome() {
  const out = [];
  const g = domeGeometry();
  const rings = Math.floor((g.sphereRadius * g.baseAngle) / BRICK.width);
  for (let k = 0; k < rings; k += 1) {
    const alpha = g.baseAngle - ((k + 0.5) * BRICK.width) / g.sphereRadius; // polar angle of this ring's middle, from the vertical
    const rho = g.sphereRadius * Math.sin(alpha);
    const z = g.centreZ + g.sphereRadius * Math.cos(alpha);
    const count = Math.floor((2 * Math.PI * rho) / (BRICK.depth * 1.02));
    if (count < 5) break; // too small to ring: the cap below closes it
    const step = (2 * Math.PI) / count;
    const shift = (k % 2) * step / 2;
    for (let i = 0; i < count; i += 1) {
      const theta = i * step + shift;
      out.push({ x: round(CENTRE.x + rho * Math.cos(theta)), y: round(CENTRE.y + rho * Math.sin(theta)), z: round(z), ...angles(theta, alpha) });
    }
  }
  out.push({ x: CENTRE.x, y: CENTRE.y, z: round(g.apexMid), rotationX: 0, rotationY: 0, rotationZ: 0 }); // the cap
  return out;
}

export function pavilionPlacements() {
  const placements = [];
  for (let i = 0; i < PIERS; i += 1) placements.push(...pier(i));
  placements.push(...beam(), ...dome());
  return placements;
}

export { CHORD };

export default function pavilion() {
  return { zone: 'pavilion', landletId: 'central-mosaic-012', templateId: BRICK_TEMPLATE_ID, placements: pavilionPlacements() };
}
