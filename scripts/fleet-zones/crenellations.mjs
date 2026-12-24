// #5651 (second stage of #5572, option 1): a crenellated parapet. Every second brick of the top course of the arcade, the two gates and the
// court wall gets a short stack on top (a merlon), so the long plain lines read from far off and from flight as a castle line instead of a
// flat edge. Nothing here is new geometry: each merlon stands exactly over a brick that is already placed (same x, y and turn), so it cannot
// overlap anything, and it is derived from the other zones' own placements, so a change to one of them moves its merlons with it.
// The arcade and the gates stand at 4.2 m and the lot's ceiling is 5 m (a brick centre at most z = 5), so the stack is five courses: 4.8 m.
// Zone code `crenel`, ids fb-crenel-1...; nothing here places anything, scripts/fleet-build.mjs does:
//   node scripts/fleet-build.mjs scripts/fleet-zones/crenellations.mjs --dry-run
import { BRICK, LIVE_BRICK_TEMPLATE } from './arcade-bay.mjs';
import gateSouth from './gate-south.mjs';
import gateNorth from './gate-north.mjs';
import southArcade from './south-arcade.mjs';
import { CENTRE as COURT_CENTRE, courtPlacements } from './court.mjs';

export const MERLON_COURSES = 5; // 0.553 m; the stack's top face is 4.2 + 0.553 = 4.75 m on the 4.2 m walls
export const CEILING_Z = 5; // the highest a brick centre may sit on this lot (shared/level-range.js)

// The bricks of a placement list that lie in its top course, in a fixed order along the wall, so "every second one" is the same every run.
// A straight wall is ordered by position; a ring (the court) by its angle round its centre, so alternate bricks alternate round it.
export function topCourse(placements, { around = null } = {}) {
  const max = Math.max(...placements.map((p) => p.z));
  const top = placements.filter((p) => p.z > max - BRICK.height / 2);
  if (around) return top.sort((a, b) => Math.atan2(a.y - around.y, a.x - around.x) - Math.atan2(b.y - around.y, b.x - around.x));
  return top.sort((a, b) => (a.x - b.x) || (a.y - b.y));
}

// One stack over each second brick of a wall's top course. `phase` picks which of the two alternate bricks gets the stack.
export function merlonsOver(placements, { courses = MERLON_COURSES, phase = 0, around = null } = {}) {
  const out = [];
  topCourse(placements, { around }).forEach((brick, index) => {
    if (index % 2 !== phase) return;
    for (let k = 1; k <= courses; k += 1) {
      out.push({ x: brick.x, y: brick.y, z: Number((brick.z + k * BRICK.height).toFixed(4)), rotationX: brick.rotationX ?? 0, rotationY: brick.rotationY ?? 0, rotationZ: brick.rotationZ ?? 0 });
    }
  });
  return out;
}

export function crenellationPlacements() {
  return [
    ...merlonsOver(southArcade().placements),
    ...merlonsOver(gateSouth().placements),
    ...merlonsOver(gateNorth().placements),
    ...merlonsOver(courtPlacements(), { courses: 3, around: COURT_CENTRE }), // the court wall is only 0.9 m: three courses read as a battlement there
  ];
}

export default function crenellationsSpec() {
  return {
    zone: 'crenel',
    landletId: process.env.FLEET_LANDLET || 'central-mosaic-012',
    templateId: process.env.FLEET_BRICK_TEMPLATE || LIVE_BRICK_TEMPLATE,
    placements: crenellationPlacements(),
  };
}
