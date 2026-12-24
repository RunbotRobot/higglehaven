// #5651 (stage 2 of #5572, option 2): a second row of arcades on the lot's wide part. Two short arcades, three bays and a closing pier
// each, run north-south at x = -9 and x = +9 from y = -5 to y = +4.9, beside the Long Arcade (x = 0, y -15 to 0) and clear of the court
// (centre (0, 8), radius 7.5; at y = 4 the ring is already 7.5 m from the court's centre, and these rows stand 9 m out). Same bay as the
// pilot, on the generator's one grid along y, so the bond joins like the south arcade's. Zone code `rows`, ids fb-rows-1...
// About 1,000 bricks, which keeps the whole build near 5,400 bricks: 367,000 of the far view's 400,000 triangles at 68 a brick (#5652).
// Undo: `node scripts/fleet-build.mjs --remove rows`.
import { arcadeBay, BAY, LIVE_BRICK_TEMPLATE } from './arcade-bay.mjs';
import { closingPier } from './south-arcade.mjs';

export const ROWS_X = Object.freeze([-9, 9]);
export const ROWS_Y0 = -5.0;
export const ROW_BAYS = 3;

export function rowPlacements() {
  const placements = [];
  for (const x of ROWS_X) {
    for (let bay = 0; bay < ROW_BAYS; bay += 1) placements.push(...arcadeBay({ y0: ROWS_Y0 + bay * BAY.pitch, x }));
    placements.push(...closingPier(ROWS_Y0 + ROW_BAYS * BAY.pitch).map((brick) => ({ ...brick, x })));
  }
  return placements;
}

export default function rowsSpec() {
  return {
    zone: 'rows',
    landletId: process.env.FLEET_LANDLET || 'central-mosaic-012',
    templateId: process.env.FLEET_BRICK_TEMPLATE || LIVE_BRICK_TEMPLATE,
    placements: rowPlacements(),
  };
}
