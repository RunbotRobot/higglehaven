// #5742 part 2 (of #5572): the court's south arch. The court's north mouth has a cross-wall arch (zone gaten, y = 15.62); the south mouth, where the
// arcade arrives, had only the low ring, so the court read as a second, smaller build. This is the same arch (4.2 m high, a 2.1 m opening, two rings of
// bricks) just inside the ring's south opening, at y = 1.4: north of the arcade's closing pier (its bricks end at y = 0.885, so the pier's far face is at
// about 1.06) and clear of the ring, which on that line is at |x| >= 3.37. It is 3.4 m long (the north gate's is 3.8) so the whole zone stays inside the
// far view's budget (238 bricks at 68 triangles each, about 16,200 of the 17,000 left). Zone code `gatec`, ids fb-gatec-1...
// Nothing here places anything: scripts/fleet-build.mjs does.
//   node scripts/fleet-build.mjs scripts/fleet-zones/gate-court-south.mjs --dry-run
import { LIVE_BRICK_TEMPLATE } from './arcade-bay.mjs';
import { gatePlacements } from './gate-south.mjs';

export const GATE_COURT_SOUTH = Object.freeze({ y: 1.4, halfLength: 1.7 });

export default function gateCourtSouthSpec() {
  return {
    zone: 'gatec',
    landletId: process.env.FLEET_LANDLET || 'central-mosaic-012',
    templateId: process.env.FLEET_BRICK_TEMPLATE || LIVE_BRICK_TEMPLATE,
    placements: gatePlacements(GATE_COURT_SOUTH),
  };
}
