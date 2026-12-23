// #5579 (zone C of #5572, plan v2): the south arcade of the Short Arcade -- five bays from y = -15 to 0 and a closing pier at y = 0,
// placed by formula from the pilot's bay generator. Every brick sits on the generator's one grid along y, so neighbouring bays join
// exactly with no bundle. Zone code `south`, ids fb-south-1...
import { arcadeBay, BAY, LIVE_BRICK_TEMPLATE } from './arcade-bay.mjs';

export const SOUTH_Y0 = -15.0; // the south end of what the server lets anyone build (about 15.7 m from the centre)
export const BAYS = 5;

// The closing pier: the wall bricks (not arch bricks) of one more bay's pier, so the arcade ends in a pier like it starts with one.
export function closingPier(y0) {
  return arcadeBay({ y0 }).filter((brick) => brick.rotationX === 0 && brick.y < y0 + BAY.pier);
}

export function southArcadePlacements() {
  const placements = [];
  for (let bay = 0; bay < BAYS; bay += 1) placements.push(...arcadeBay({ y0: SOUTH_Y0 + bay * BAY.pitch }));
  placements.push(...closingPier(SOUTH_Y0 + BAYS * BAY.pitch));
  return placements;
}

export default function southArcadeSpec() {
  return {
    zone: 'south',
    landletId: process.env.FLEET_LANDLET || 'central-mosaic-012',
    templateId: process.env.FLEET_BRICK_TEMPLATE || LIVE_BRICK_TEMPLATE,
    placements: southArcadePlacements(),
  };
}
