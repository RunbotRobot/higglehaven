// #5583 (zone R of #5572, the fleet's build on its own lándlet): the court's round wall. A ring of bricks, running bond, one brick thick,
// centre (0, 8), radius 7.5 m, eight courses (0.884 m: plan v2 trimmed the court's height first to hold the build under 4,000 bricks), with an opening on the axis at the south (y = 0.5, where
// the south arcade's last bay meets it) and one at the north (y = 15.5), each clear of at least 2.1 m, the width of an arcade bay's opening.
// Radius 8 (the plan's) does not fit: the server also holds every placement inside a square of +-15.81 m (worker/index.js
// assertInstanceXYWithinLandlet, beside the outline), and a ring of radius 8 about y = 8 reaches y = 16.1. See the finding on #5572.
//
// This file only computes where each brick goes (a formula, so a re-run gives the same ids and places nothing twice). It places nothing:
// scripts/fleet-build.mjs does that, and nobody places on the live lot before leaf P (#5577) has reported what the lot can hold.
//   node scripts/fleet-build.mjs scripts/fleet-zones/court.mjs --dry-run
// Ids are `fb-court-<n>`, the prefix this zone owns; `--remove court` takes exactly these away.
//
// The brick (catalog "Brick", 2026-12-23): 0.18467 m wide (x), 0.35417 m deep (y), 0.11053 m tall (z), the z of an item being its centre,
// so a course on the grass is centred at half a brick height. Rotation is in radians about z; at 0 the brick's long side runs along y,
// so rotating by the angle theta of a point on the ring lays it along the tangent there (a stretcher, its long side on the wall).
export const BRICK_TEMPLATE_ID = '9bcd82ce-95b9-4eca-9b81-7aae89776d37';
export const BRICK = Object.freeze({ width: 0.18467438966035843, depth: 0.35416981764137745, height: 0.1105343038216234 });
export const CENTRE = Object.freeze({ x: 0, y: 8 });
export const RADIUS = 7.5; // to the middle of the wall's thickness
export const COURSES = 8; // 0.884 m (ten, 1.105 m, was the first version: 1,170 bricks; eight is 936, the plan's "about 950")
export const BRICKS_PER_COURSE = 131; // 2*pi*7.5 / 131 = 0.360 m between centres, and 0.354 m on the inner face (r = 7.41): no two bricks overlap
export const MIN_OPENING_M = 2.1;
// The two openings are at the ring's south and north points; a brick whose centre is nearer the axis than this is left out, so the clear
// gap is at least MIN_OPENING_M whichever way a course's half-brick shift falls.
const HALF_GAP = MIN_OPENING_M / 2 + BRICK.depth / 2;

export function courtPlacements() {
  const placements = [];
  const step = (2 * Math.PI) / BRICKS_PER_COURSE;
  for (let course = 0; course < COURSES; course += 1) {
    const shift = course % 2 === 1 ? step / 2 : 0; // running bond: every second course is shifted half a brick along the wall
    const z = BRICK.height / 2 + course * BRICK.height;
    for (let i = 0; i < BRICKS_PER_COURSE; i += 1) {
      const theta = i * step + shift;
      const x = CENTRE.x + RADIUS * Math.cos(theta);
      const y = CENTRE.y + RADIUS * Math.sin(theta);
      if (Math.abs(x - CENTRE.x) < HALF_GAP && Math.abs(Math.sin(theta)) > 0.5) continue; // the openings, on the axis x = 0
      placements.push({ x: round(x), y: round(y), z: round(z), rotationZ: round(theta) });
    }
  }
  return placements;
}

const round = (value) => Math.round(value * 1e6) / 1e6;

export default function court() {
  return { zone: 'court', landletId: 'central-mosaic-012', templateId: BRICK_TEMPLATE_ID, placements: courtPlacements() };
}
