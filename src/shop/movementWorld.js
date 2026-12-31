// #3293 (leaf 2/6 of #3291, part of #3253): the world the Shop movement core
// moves through, behind one small adapter, so Sell mode's world view can later
// run the very same movement code against its own world (One model, not a
// hybrid: one movement system, one seam) instead of a second copy.
//
// This file is pure (no three.js, no DOM, no main.js) so the seam is
// unit-testable (src/shop/movementWorld.test.js). The movement core in
// src/shop/flightMovement.js registers Shop's world as the default at load and
// reads everything world-shaped through `movementWorld()`.
//
// The adapter is three small questions the core asks of a world:
//   forEachObstacle(visit)  calls visit(mesh, originX, originY, originZ) for
//                           every solid mesh the avatar can collide with or
//                           land on; originX/Y/Z is the world-space offset the
//                           mesh's own position is relative to (Shop: the
//                           loaded landlet group's position). Return true from
//                           visit to stop early. A visitor, not a generator,
//                           because the core asks this every frame and an
//                           allocation per obstacle per call would be GC churn
//                           on phones. Returns true if a visit stopped it.
//   groundHeightAt(x, y)    the real ground height at (x, y), regardless of
//                           claim status (Shop: shopTerrainHeightAtM).
//   worldRadiusM()          the boundary radius, or null when there is no
//                           boundary yet (every boundary clamp is then a no-op).
//   boundsCamera            OPTIONAL. false = the follow camera is not clamped to
//                           the boundary (only the avatar is). Default true.
//   clampToBoundary(position, clearanceM)   OPTIONAL. A world whose edge is not
//                           a circle (#3295: Sell's rectangular showcase ground)
//                           supplies this to pull (x, y) back inside its own
//                           edge, `clearanceM` in from it, in place. Without
//                           it the boundary is the circle worldRadiusM() names
//                           (Shop's).

import { createObstacleIndex } from './obstacleIndex.js';

let activeWorld = null;

export function setMovementWorld(world) {
  activeWorld = world;
}

export function movementWorld() {
  if (!activeWorld) throw new Error('movementWorld(): no world registered');
  return activeWorld;
}

// Shop's own world, built from the live Shop state the caller hands in as
// getters (so every read sees the current value, never a snapshot).
//
// #6063: with `footprintRadiusOf(mesh)` (how far a placement's footprint reaches from its centre: half the diagonal of
// the rectangle footprintCorners gives it) the world also answers forEachObstacleNear, from a grid of each lándlet's
// placements (src/shop/obstacleIndex.js), so a question about the avatar's footprint visits the placements around it
// and not every placement loaded.
export function createShopMovementWorld({ landlets, terrainHeightAt, worldRadiusM, footprintRadiusOf = null }) {
  const world = {
    forEachObstacle(visit) {
      for (const entry of landlets().values()) {
        if (!entry.loaded) continue;
        const { x, y, z } = entry.group.position;
        for (const mesh of entry.objects) {
          if (mesh.userData.pendingSolid) continue; // #4391: still arriving; not an obstacle yet
          if (visit(mesh, x, y, z) === true) return true;
        }
      }
      return false;
    },
    groundHeightAt: (x, y) => terrainHeightAt(x, y),
    worldRadiusM: () => worldRadiusM(),
  };
  if (typeof footprintRadiusOf === 'function') {
    const indexes = new WeakMap(); // one grid for each lándlet entry, dropped with it
    // The same visits forEachObstacle makes, for the obstacles whose footprint could come within reachM of (x, y).
    world.forEachObstacleNear = (x, y, reachM, visit) => {
      for (const entry of landlets().values()) {
        if (!entry.loaded) continue;
        const { x: originX, y: originY, z: originZ } = entry.group.position;
        let index = indexes.get(entry);
        if (!index) {
          index = createObstacleIndex({ radiusOf: footprintRadiusOf });
          indexes.set(entry, index);
        }
        const stopped = index.forEachNear(entry.objects, x - originX, y - originY, reachM, (mesh) => {
          if (mesh.userData.pendingSolid) return false; // read at the visit: it changes while a placement arrives
          return visit(mesh, originX, originY, originZ) === true;
        });
        if (stopped) return true;
      }
      return false;
    };
  }
  return world;
}

// #6063: the visits a question about a footprint needs. Every question below only ever acts on an obstacle whose own
// footprint overlaps the one it was asked about, and two rectangles can only overlap when their centres are no further
// apart than their corners reach. So a world that can answer by place (forEachObstacleNear) is asked for the obstacles
// around the footprint's centre; any other world is asked for all of them, as before.
function forEachObstacleUnder(world, corners, visit) {
  if (typeof world.forEachObstacleNear !== 'function') return world.forEachObstacle(visit);
  let cx = 0;
  let cy = 0;
  for (const corner of corners) {
    cx += corner[0];
    cy += corner[1];
  }
  cx /= corners.length;
  cy /= corners.length;
  let reachM = 0;
  for (const corner of corners) reachM = Math.max(reachM, Math.hypot(corner[0] - cx, corner[1] - cy));
  return world.forEachObstacleNear(cx, cy, reachM, visit);
}

// geometry = { meshDimensions, footprintCorners, footprintsOverlap,
// isFlooring } -- the collision primitives (they live in build/scene.js and
// world/models.js, which pull in three.js), injected so this stays pure.

// Is the avatar's footprint (avatarCorners, at height z, avatarHeightM tall)
// overlapping any solid obstacle of `world`? Flooring is a walkable surface,
// never an obstacle (#530). #1829: standing exactly on an obstacle's top
// (z >= itemZMax) is not overlap.
export function positionBlockedIn(world, geometry, avatarCorners, z, avatarHeightM) {
  const { meshDimensions, footprintCorners, footprintsOverlap, isFlooring } = geometry;
  return forEachObstacleUnder(world, avatarCorners, (mesh, originX, originY, originZ) => {
    if (isFlooring(mesh.userData.template)) return false;
    const { height } = meshDimensions(mesh);
    // #2852: the origin's z carries the landlet's real terrain elevation, the
    // same way its x/y shift the footprint.
    const itemZMin = originZ + mesh.position.z - height / 2;
    const itemZMax = originZ + mesh.position.z + height / 2;
    if (z + avatarHeightM < itemZMin || z >= itemZMax) return false;
    return footprintsOverlap(avatarCorners, footprintCorners(mesh, originX + mesh.position.x, originY + mesh.position.y));
  });
}

// #5020: the world-space centres (x, y) of the solid obstacles the avatar's footprint overlaps at this spot. Only used
// when the avatar already stands inside something, to let it walk out the way that gets it clear.
export function overlappedObstacleCentersIn(world, geometry, avatarCorners, z, avatarHeightM) {
  const { meshDimensions, footprintCorners, footprintsOverlap, isFlooring } = geometry;
  const centers = [];
  forEachObstacleUnder(world, avatarCorners, (mesh, originX, originY, originZ) => {
    if (isFlooring(mesh.userData.template)) return false;
    const { height } = meshDimensions(mesh);
    const itemZMin = originZ + mesh.position.z - height / 2;
    const itemZMax = originZ + mesh.position.z + height / 2;
    if (z + avatarHeightM < itemZMin || z >= itemZMax) return false;
    const cx = originX + mesh.position.x;
    const cy = originY + mesh.position.y;
    if (footprintsOverlap(avatarCorners, footprintCorners(mesh, cx, cy))) centers.push({ x: cx, y: cy });
    return false;
  });
  return centers;
}

// #5020: a step taken from inside an overlap is allowed when it takes the avatar away from every obstacle it overlaps
// (it never goes deeper in), so a person standing in something is never held in every direction. `centers` come from
// overlappedObstacleCentersIn; false for no centres.
export function stepLeavesOverlap(x, y, dx, dy, centers) {
  if (centers.length === 0) return false;
  return centers.every((c) => (x - c.x) * dx + (y - c.y) * dy > 0);
}

// #1090: the highest top surface of any non-flooring obstacle under the
// avatar's footprint, ignoring the avatar's own z (a straight-down landing's
// floor); null when there is none.
export function landingObstructionTopZIn(world, geometry, avatarCorners) {
  const { meshDimensions, footprintCorners, footprintsOverlap, isFlooring } = geometry;
  let topZ = null;
  forEachObstacleUnder(world, avatarCorners, (mesh, originX, originY, originZ) => {
    if (isFlooring(mesh.userData.template)) return false;
    if (!footprintsOverlap(avatarCorners, footprintCorners(mesh, originX + mesh.position.x, originY + mesh.position.y))) return false;
    const { height } = meshDimensions(mesh);
    const itemZMax = originZ + mesh.position.z + height / 2;
    if (topZ === null || itemZMax > topZ) topZ = itemZMax;
    return false;
  });
  return topZ;
}

// #5754: how high a rise the avatar climbs by walking into it (about knee height: a stair of ordinary height works), the
// pace it climbs or steps down at, and the pull of gravity on a fall. One place, so a stair, the footpath and a drop all
// read the same numbers.
export const STEP_HEIGHT_M = 0.35;
export const STEP_RATE_M_S = 3;
export const FALL_GRAVITY_M_S2 = 9.81;
// #5766: half the side of the small square at the middle of the feet that must be over a top for it to be footing.
const FOOTING_HALF_M = 0.02;

// #5754: the top surface a walking avatar stands on at this spot: the highest top of any non-flooring obstacle under the
// footprint that is no more than `maxRiseM` above `feetZ` (a taller one is a wall, not a step, and is blocked by
// positionBlockedIn). Null when there is none, so the ground is the support. Unlike landingObstructionTopZIn this respects
// the avatar's own height, so walking off a product onto lower ground finds the ground, and a tall product beside it does not.
//
// #5766: with `avatarHeightM` a top counts only if there is somewhere to stand on it: (1) the whole body fits there (no
// other obstacle at that height overlaps the footprint, so a brick with more bricks standing on it is never a support, and
// a stack of short bricks is a wall, not stairs) and (2) the middle of the feet is over the top, not just a sliver of the
// footprint (the toothed end of a wall, a corner). The same bricks laid out as stairs, each further along than the last,
// still pass both, so they are still climbed. Without `avatarHeightM` the old rule stands (any overlap counts).
export function supportTopZIn(world, geometry, avatarCorners, feetZ, maxRiseM = STEP_HEIGHT_M, avatarHeightM = null) {
  const { meshDimensions, footprintCorners, footprintsOverlap, isFlooring } = geometry;
  const limit = feetZ + maxRiseM + 1e-6;
  const checkBody = Number.isFinite(avatarHeightM) && avatarHeightM > 0;
  let centreCorners = null;
  if (checkBody) {
    const cx = avatarCorners.reduce((sum, c) => sum + c[0], 0) / avatarCorners.length;
    const cy = avatarCorners.reduce((sum, c) => sum + c[1], 0) / avatarCorners.length;
    const h = FOOTING_HALF_M;
    centreCorners = [[cx + h, cy + h], [cx + h, cy - h], [cx - h, cy - h], [cx - h, cy + h]];
  }
  const tops = [];
  forEachObstacleUnder(world, avatarCorners, (mesh, originX, originY, originZ) => {
    if (isFlooring(mesh.userData.template)) return false;
    const { height } = meshDimensions(mesh);
    const itemZMax = originZ + mesh.position.z + height / 2;
    if (itemZMax > limit) return false;
    const corners = footprintCorners(mesh, originX + mesh.position.x, originY + mesh.position.y);
    if (!footprintsOverlap(avatarCorners, corners)) return false;
    if (checkBody && !footprintsOverlap(centreCorners, corners)) return false;
    tops.push(itemZMax);
    return false;
  });
  if (tops.length === 0) return null;
  tops.sort((a, b) => b - a);
  if (!checkBody) return tops[0];
  for (const top of tops) {
    if (!positionBlockedIn(world, geometry, avatarCorners, top + 1e-6, avatarHeightM)) return top;
  }
  return null;
}

// #5754: one frame of the height of a walking avatar's feet (`altitudeM` is height above the local ground, as everywhere in
// the movement core). A higher support is climbed at STEP_RATE_M_S (the rise is at most a step, so this takes a few frames:
// the camera follows it, never a jump); a lower one is stepped down at the same pace when the drop is a step, and fallen
// to under gravity when it is more. Returns the new altitude and the fall speed to carry to the next frame.
export function walkingAltitudeStep(altitudeM, targetAltitudeM, fallSpeedM_S, dt, stepHeightM = STEP_HEIGHT_M) {
  if (targetAltitudeM >= altitudeM) {
    return { altitudeM: Math.min(targetAltitudeM, altitudeM + STEP_RATE_M_S * dt), fallSpeedM_S: 0 };
  }
  const dropM = altitudeM - targetAltitudeM;
  if (dropM <= stepHeightM && fallSpeedM_S === 0) {
    return { altitudeM: Math.max(targetAltitudeM, altitudeM - STEP_RATE_M_S * dt), fallSpeedM_S: 0 };
  }
  const speed = fallSpeedM_S + FALL_GRAVITY_M_S2 * dt;
  const next = altitudeM - speed * dt;
  if (next <= targetAltitudeM) return { altitudeM: targetAltitudeM, fallSpeedM_S: 0 };
  return { altitudeM: next, fallSpeedM_S: speed };
}

// Pulls `position` (x, y) radially back inside maxRadius, in place; a no-op
// while the world has no boundary yet.
export function clampRadiusIn(world, position, maxRadius, isCamera = false) {
  const worldRadiusM = world.worldRadiusM();
  if (worldRadiusM === null) return;
  // #3295: a world can leave the follow camera unbounded (`boundsCamera:
  // false`): the camera trails the avatar by several metres and may sit
  // outside the walkable ground, which only the avatar must stay inside.
  if (isCamera && world.boundsCamera === false) return;
  // #3295: callers pass the radius they want, already net of their own
  // clearance from the edge (worldRadius - clearance), so the clearance a
  // non-circular world needs is the difference.
  if (world.clampToBoundary) {
    world.clampToBoundary(position, Math.max(0, worldRadiusM - maxRadius));
    return;
  }
  const distance = Math.hypot(position.x, position.y);
  if (distance > maxRadius) {
    const scale = maxRadius / distance;
    position.x *= scale;
    position.y *= scale;
  }
}

// #3295 (leaf 4/6 of #3291, part of #3253): Sell mode's world for the same
// movement core. The walkable area is the showcase page's own rectangular
// ground, the obstacles are the page's product meshes (at the scene origin,
// not inside a landlet group), and the ground is flat. `showcaseMeshes()` and
// `groundBounds()` are getters so every read sees the current page:
// groundBounds() is { minX, maxX, minY, maxY } or null before a page exists.
export function createSellMovementWorld({ showcaseMeshes, groundBounds }) {
  return {
    forEachObstacle(visit) {
      for (const mesh of showcaseMeshes()) {
        if (visit(mesh, 0, 0, 0) === true) return true;
      }
      return false;
    },
    groundHeightAt: () => 0,
    boundsCamera: false,
    // The circle through the ground's corners: only used where the core needs
    // *a* radius (it is never the actual edge, clampToBoundary is).
    worldRadiusM() {
      const b = groundBounds();
      if (!b) return null;
      return Math.hypot(b.maxX - b.minX, b.maxY - b.minY) / 2;
    },
    clampToBoundary(position, clearanceM) {
      const b = groundBounds();
      if (!b) return;
      // A ground narrower than twice the clearance still keeps the avatar on
      // it: the clamp range collapses to the ground's centre line.
      const clampAxis = (value, min, max) => {
        const lo = min + clearanceM;
        const hi = max - clearanceM;
        if (lo > hi) return (min + max) / 2;
        return Math.min(hi, Math.max(lo, value));
      };
      position.x = clampAxis(position.x, b.minX, b.maxX);
      position.y = clampAxis(position.y, b.minY, b.maxY);
    },
  };
}
