// #5577 (leaf P of #5572): one bay of the Long Arcade as a list of brick placements, by formula, for scripts/fleet-build.mjs.
//
// A bay is one pier (0.9 m) and one opening (2.1 m), 3.0 m from the start of one pier to the start of the next, one brick thick,
// running bond, a double ring of bricks round a semicircular arch (springing 2.2 m, inner radius 1.05 m), plain wall above it up to
// a parapet at 4.2 m. The wall runs north-south (along y), so a brick lies with its long side (0.354 m) along y and its thickness
// (0.185 m) across x; the arch bricks are turned about the x axis so their long side follows the curve.
//
// Coordinates are the lándlet's own: x east, y north, z up, metres, origin at its centre. `z` is where a brick's centre stands: the
// first course rests on the grass at z = height / 2.
//
// Bricks sit on one grid along y that does not depend on the bay (`gridY`), and a bay owns the bricks whose centres fall in its own
// 3.0 m, so two bays side by side never place a brick twice and never leave a gap. The pitch of 3.0 m is not a whole number of bricks
// (8.47), so the bond is not the same in every bay; a copy of this bay placed as a saved bundle at 3.0 m would not join up. That is a
// finding for the bundle zone (#5578), reported on #5577.
export const BRICK = { width: 0.18467, depth: 0.35417, height: 0.11053 }; // the live catalog's Brick, metres (x thickness, y length, z course)
export const BAY = {
  pitch: 3.0, pier: 0.9, opening: 2.1, springing: 2.2, innerRadius: 1.05, ringCourses: 2, parapet: 4.2,
};
const round = (value) => Math.round(value * 1e4) / 1e4;

// Every brick of one bay whose pier starts at `y0` (the south edge of the bay), centred on x.
export function arcadeBay({ y0, x = 0, gridY = 0 } = {}) {
  if (!Number.isFinite(y0)) throw new Error('arcadeBay needs y0, the south edge of the bay');
  const { pitch, pier, opening, springing, innerRadius, ringCourses, parapet } = BAY;
  const { depth: length, height } = BRICK;
  const openingCentre = y0 + pier + opening / 2;
  const outerRadius = innerRadius + ringCourses * height;
  const courses = Math.round(parapet / height); // 38: the top of the last course is at 4.2 m
  const bricks = [];

  // The wall: course by course, bricks on the shared grid, every other course shifted half a brick.
  for (let course = 0; course < courses; course += 1) {
    const z = height / 2 + course * height;
    const shift = course % 2 === 1 ? length / 2 : 0;
    const first = Math.ceil((y0 - gridY - shift - length / 2) / length);
    for (let k = first; ; k += 1) {
      const y = gridY + shift + length / 2 + k * length;
      if (y < y0) continue;
      if (y >= y0 + pitch) break;
      const fromCentre = Math.hypot(y - openingCentre, z - springing);
      const inOpeningBelowSpring = Math.abs(y - openingCentre) < opening / 2 && z < springing + height / 2;
      const nearArch = z >= springing - height / 2 && fromCentre < outerRadius + height / 2;
      if (inOpeningBelowSpring || nearArch) continue;
      bricks.push({ x, y: round(y), z: round(z), rotationX: 0 });
    }
  }

  // The arch: rings of bricks whose long sides follow the curve (turned about x by the angle round the ring plus a quarter turn).
  for (let ring = 0; ring < ringCourses; ring += 1) {
    const radius = innerRadius + height * (ring + 0.5);
    const count = Math.ceil((Math.PI * radius) / length);
    for (let m = 0; m < count; m += 1) {
      const angle = ((m + 0.5) * Math.PI) / count;
      bricks.push({
        x,
        y: round(openingCentre + radius * Math.cos(angle)),
        z: round(springing + radius * Math.sin(angle)),
        rotationX: round(angle + Math.PI / 2),
      });
    }
  }
  return bricks;
}

// The pilot of #5577: the bay at the south end of the arcade, zone code `pilot`, ids fb-pilot-1... The brick's template id is the live
// catalog's; FLEET_BRICK_TEMPLATE names another for a local world.
export const LIVE_BRICK_TEMPLATE = '9bcd82ce-95b9-4eca-9b81-7aae89776d37';
// The south end of what the server lets anyone build: it refuses a centre beyond about 15.7 m from the lándlet centre either way
// (the older square rule, worker/index.js assertInstanceXYWithinLandlet), whatever the outline allows. See the finding on #5572.
export const PILOT_Y0 = -15.0;
export default function pilotSpec() {
  return {
    zone: 'pilot',
    landletId: process.env.FLEET_LANDLET || 'central-mosaic-012',
    templateId: process.env.FLEET_BRICK_TEMPLATE || LIVE_BRICK_TEMPLATE,
    placements: arcadeBay({ y0: PILOT_Y0 }),
  };
}
