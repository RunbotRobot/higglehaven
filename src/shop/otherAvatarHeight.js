// #5754: the height another person's avatar is drawn at, frame by frame.
//
// Where a person stands arrives about once a second, and between two reports their avatar is drawn walking from the one
// spot to the other. Its height used to be a straight line between the two reports as well. On level ground that is
// right. But a person who steps up onto a path, or walks off the edge of a product and falls, was seen by everyone else
// gliding up or down a ramp for a second: rising before they reached the step, or sinking through the product they were
// still standing on. "One event in the world looks the same to everyone who sees it": the walker sees a climb at the
// edge of the step and a fall under gravity from the edge of the product, so the onlooker does too.
//
// So the drawn avatar stands on what is under the spot it is drawn at (the same question the walker's own avatar asks
// every frame), bounded by the two heights the person reported: it never climbs onto something they did not, and never
// goes lower than they did. It gets there the way the walker did (walkingAltitudeStep: a step at walking pace, a longer
// drop under gravity). Once it has arrived where the person reported, the reported height is the answer whatever is
// under it there.
//
// Pure: `standingZ(feetZ)` is asked only when the height is changing, so level ground costs nothing.

import { walkingAltitudeStep, STEP_HEIGHT_M } from './movementWorld.js';

// Two reports this close in height are level ground.
const LEVEL_M = 0.001;
// A rise between two reports of more than this is not a walk (several steps of stairs in one second are still under it):
// someone was put there. It is drawn as it always was, a straight line over the second.
export const WALKED_RISE_LIMIT_M = 1.5;

// drawnZ: the height drawn last frame (null on the first). fallSpeedM_S: carried from last frame. fromZ, toZ: the two
// reported heights. t: how far along from one report to the other the drawn spot is (0 to 1). dt: seconds since last
// frame. standingZ(feetZ): the height of what is under the drawn spot for feet at feetZ (a top within a step of them,
// or the ground). reportedStandingZ(feetZ): the same for the spot the person reported, asked only during a fall.
// Returns { z, fallSpeedM_S }.
export function otherAvatarHeightStep({ drawnZ, fallSpeedM_S = 0, fromZ, toZ, t, dt, standingZ, reportedStandingZ = null }) {
  const from = Number.isFinite(fromZ) ? fromZ : toZ;
  const current = Number.isFinite(drawnZ) ? drawnZ : from;
  if (Math.abs(toZ - from) <= LEVEL_M && Math.abs(current - toZ) <= LEVEL_M) return { z: toZ, fallSpeedM_S: 0 };
  if (toZ - from > WALKED_RISE_LIMIT_M) return { z: from + (toZ - from) * Math.min(1, Math.max(0, t)), fallSpeedM_S: 0 };
  // A report made in mid-fall: at the spot reported there is nothing under the feet at the height reported. The fall is
  // not over, so the avatar is not stopped at that height, and never brought back up to it: it goes on to whatever is
  // under it, as the person's own fall did. (Held at the reported height it hung in the air for a second or more: a
  // person reports every second and a half, so most falls are caught part way, some a hand's breadth below the edge;
  // and the same report read twice in a row pulled it back up.) Asked only when the answer is needed.
  // What this costs: someone standing on a product this viewer has not loaded yet, whose height changes, is drawn on the
  // ground under it until it loads, where before they stood in the air at its height. Standing still they are not moved.
  let midFall = null;
  const reportedInMidFall = () => {
    if (midFall === null) {
      const there = typeof reportedStandingZ === 'function' ? reportedStandingZ(toZ) : NaN;
      midFall = Number.isFinite(there) && there < toZ - LEVEL_M;
    }
    return midFall;
  };
  let target = toZ;
  let under = NaN;
  if (t < 1) {
    under = standingZ(current);
    const low = Math.min(from, toZ);
    const high = Math.max(from, toZ);
    if (Number.isFinite(under)) {
      target = Math.min(high, Math.max(low, under));
      if (under < low - LEVEL_M && reportedInMidFall()) target = under;
    }
  } else if (reportedInMidFall()) {
    under = standingZ(current); // arrived over the spot reported, still in the air there: on down to what is under it
    if (Number.isFinite(under)) target = Math.min(toZ, under);
  } else if (fallSpeedM_S > 0) {
    under = standingZ(current); // only to tell a landing from a wait in the air, below
  }
  const next = walkingAltitudeStep(current, target, fallSpeedM_S, dt, STEP_HEIGHT_M);
  // A fall that reaches the lower of the two reported heights before the drawn spot has got to where the person landed
  // (a gap between two products, say) waits at that height without losing its speed, so the fall carries on from the
  // pace it had and not from rest.
  if (fallSpeedM_S > 0 && next.fallSpeedM_S === 0 && Number.isFinite(under) && under < target - LEVEL_M) {
    return { z: next.altitudeM, fallSpeedM_S };
  }
  return { z: next.altitudeM, fallSpeedM_S: next.fallSpeedM_S };
}
