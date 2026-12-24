// #5581 (zone G1 of #5572, plan v2): the south gate. The plan's gatehouse (y -24 to -21) lies outside the ±15.7 m square the server allows,
// and the south arcade starts at y = -15, so the gate is one cross-wall of brick across the spine's south end at y = -15.45: a wall along x,
// one brick thick, 4.8 m long, 4.2 m high, with a semicircular arch (opening 2.1 m, springing 2.2 m, two rings of bricks) on the axis, so a
// person enters the arcade through it. Zone code `gates`, ids fb-gates-1... Nothing here places anything: scripts/fleet-build.mjs does.
//   node scripts/fleet-build.mjs scripts/fleet-zones/gate-south.mjs --dry-run
//
// The wall runs along x, so its bricks lie turned a quarter about z (long side along x) and the arch bricks are then tilted about the world y
// axis (the wall's normal) by 90 degrees minus the angle round the ring, composed as a quaternion and turned into three.js's default XYZ Euler.
import { Euler, Quaternion, Vector3 } from 'three';
import { BAY, BRICK, LIVE_BRICK_TEMPLATE } from './arcade-bay.mjs';

export const GATE = Object.freeze({ y: -15.45, halfLength: 2.4, opening: BAY.opening, springing: BAY.springing, innerRadius: BAY.innerRadius, ringCourses: BAY.ringCourses, top: BAY.parapet });
const round = (value) => Math.round(value * 1e4) / 1e4;
const turn = (about, radians) => new Quaternion().setFromAxisAngle(about, radians);
function angles(tiltAboutY) {
  const q = turn(new Vector3(0, 1, 0), tiltAboutY).multiply(turn(new Vector3(0, 0, 1), Math.PI / 2));
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  return { rotationX: round(e.x), rotationY: round(e.y), rotationZ: round(e.z) };
}

export function gatePlacements(overrides = {}) { // #5582: the north gate is the same arch at another y and length
  const { y, halfLength, opening, springing, innerRadius, ringCourses, top } = { ...GATE, ...overrides };
  const { depth: length, height } = BRICK; // along the wall (after the quarter turn) and per course
  const outer = innerRadius + ringCourses * height;
  const courses = Math.round(top / height);
  const bricks = [];
  for (let course = 0; course < courses; course += 1) {
    const z = height / 2 + course * height;
    const shift = course % 2 === 1 ? length / 2 : 0;
    for (let k = Math.floor((-halfLength - shift) / length) - 1; ; k += 1) {
      const x = shift + length / 2 + k * length;
      if (x + length / 2 <= -halfLength - 1e-9) continue;
      if (x - length / 2 >= halfLength - 1e-9) break;
      const inOpeningBelowSpring = Math.abs(x) < opening / 2 && z < springing + height / 2;
      const nearArch = z >= springing - height / 2 && Math.hypot(x, z - springing) < outer + height / 2;
      if (inOpeningBelowSpring || nearArch) continue;
      bricks.push({ x: round(x), y, z: round(z), ...angles(0) });
    }
  }
  for (let ring = 0; ring < ringCourses; ring += 1) {
    const radius = innerRadius + height * (ring + 0.5);
    const count = Math.ceil((Math.PI * radius) / length);
    for (let m = 0; m < count; m += 1) {
      const theta = ((m + 0.5) * Math.PI) / count; // 0 at the east springing, pi at the west
      bricks.push({ x: round(radius * Math.cos(theta)), y, z: round(springing + radius * Math.sin(theta)), ...angles(Math.PI / 2 - theta) });
    }
  }
  return bricks;
}

export default function gateSouthSpec() {
  return {
    zone: 'gates',
    landletId: process.env.FLEET_LANDLET || 'central-mosaic-012',
    templateId: process.env.FLEET_BRICK_TEMPLATE || LIVE_BRICK_TEMPLATE,
    placements: gatePlacements(),
  };
}
