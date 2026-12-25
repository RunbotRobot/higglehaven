// #5651 option 3 (courses laid at angles), a part of #5572: the court's herringbone floor. A chevron of flat bricks, one course high (a brick's
// own height, so a person walks over a 0.11 m raised floor), running along the court's axis (x = 0) from just inside the south opening
// (y = 0.5) to just inside the north one (y = 15.5), and through the pavilion between its two middle piers, which stand at x = +-1.15 m
// (pier inner face at 0.88 m), so the floor is about 1.6 m wide and clear of them.
//
// Each row is a V pointing north: two arms of bricks laid end to end, each arm at 45 degrees to the axis, mirrored about x = 0. The next V is
// the same shape shifted along the axis by one brick width measured along the axis (a brick's short side over sin 45), so the rows nest.
// A brick lies flat (the catalog brick's long side runs along y at rotation 0), so rotationZ turns it into the arm's direction. This file only
// computes where each brick goes (a formula, so a re-run gives the same ids and places nothing twice); scripts/fleet-build.mjs places it:
//   node scripts/fleet-build.mjs scripts/fleet-zones/path.mjs --dry-run
// Ids are `fb-path-<n>`, the prefix this zone owns; `--remove path` takes exactly these away.
import { BRICK_TEMPLATE_ID, BRICK } from './court.mjs';

export const HALF_WIDTH = 0.65; // m, the most a brick centre may be from the axis; the corners reach about 0.19 m further, so the floor stays clear of the piers (inner face 0.88)
export const Y_FROM = 0.9; // just inside the south opening (the court ring's opening is at y = 0.5)
export const Y_TO = 15.1; // just inside the north one (y = 15.5)
export const ARM_ANGLE = Math.PI / 4; // each arm's angle to the axis
export const FIRST_BRICK_ALONG_ARM = 0.3; // m from the apex to the first brick's centre along the arm: the two first bricks just clear each other
const round = (value) => Math.round(value * 1e6) / 1e6;

export function pathPlacements() {
  const placements = [];
  const z = BRICK.height / 2;
  const rowStep = BRICK.width / Math.sin(ARM_ANGLE); // along the axis, between one V's apex and the next
  const sin = Math.sin(ARM_ANGLE); const cos = Math.cos(ARM_ANGLE);
  for (let row = 0; Y_FROM + row * rowStep <= Y_TO + HALF_WIDTH * (cos / sin) + BRICK.depth; row += 1) {
    const apexY = Y_FROM + row * rowStep;
    // Moving the apex along the axis by one rowStep moves a brick one width across the arm AND (by the width again) along it, so the next row's
    // first brick starts that much further along its arm, taken round the brick's own length: the rows then lie side by side, joints offset.
    const firstS = FIRST_BRICK_ALONG_ARM + ((row * BRICK.width) % BRICK.depth);
    for (const side of [-1, 1]) { // -1 the west arm, +1 the east arm
      for (let s = firstS; s * sin <= HALF_WIDTH + 1e-9; s += BRICK.depth) {
        const x = side * s * sin;
        const y = apexY - s * cos; // the arms run back towards the south, so a V points north (its apex is its northernmost point)
        placements.push({ x: round(x), y: round(y), z: round(z), rotationZ: round(side * ARM_ANGLE) });
      }
    }
  }
  return placements.filter((p) => p.y >= Y_FROM && p.y <= Y_TO);
}

export default function path() {
  return { zone: 'path', landletId: 'central-mosaic-012', templateId: BRICK_TEMPLATE_ID, placements: pathPlacements() };
}
