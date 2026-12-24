// #5582 (zone G2 of #5572, plan v2): the north gate. The plan's gatehouse (y 22 to 29) is outside the ±15.7 m square the server allows, so
// the spine is closed at its north end by the same cross-wall arch as the south gate (zone G1), standing just outside the court's north
// opening at y = 15.62 (the court's ring passes y = 15.5 on the axis and is at least 0.4 m south of the gate wall at its ends): a wall along x,
// 3.8 m long, 4.2 m high, with a 2.1 m arch on the axis. Zone code `gaten`, ids fb-gaten-1... Nothing here places anything: scripts/fleet-build.mjs does.
//   node scripts/fleet-build.mjs scripts/fleet-zones/gate-north.mjs --dry-run
import { LIVE_BRICK_TEMPLATE } from './arcade-bay.mjs';
import { gatePlacements } from './gate-south.mjs';

export const GATE_NORTH = Object.freeze({ y: 15.62, halfLength: 1.9 });

export default function gateNorthSpec() {
  return {
    zone: 'gaten',
    landletId: process.env.FLEET_LANDLET || 'central-mosaic-012',
    templateId: process.env.FLEET_BRICK_TEMPLATE || LIVE_BRICK_TEMPLATE,
    placements: gatePlacements(GATE_NORTH),
  };
}
