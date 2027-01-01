// Pure logic behind #215's sustained view-attention tracking (docs/SPEC.md
// §2 — item-handling animations trigger "on sustained view-attention," not
// mere proximity). src/main.js's own per-frame loop supplies world
// positions/vectors (three.js math, which can't run in this pool — see
// settings.js/flight.js's own header comments for why this repo pulls
// side-effect-free logic out into small modules like this one); this file
// only does the plain-number selection/accumulation math, so it can be
// tested directly instead of only through a live three.js scene.

// True if a single candidate — already reduced to its distance from the
// observation point and the dot product of (observation point → candidate)
// with the viewer's own forward direction — is both close enough and
// roughly centered enough in view to count as a plausible attention target
// this frame.
export function isWithinAttentionRange(distanceM, dot, { radiusM, fovCos }) {
  return distanceM <= radiusM && dot >= fovCos;
}

// #1592: owner report — the "inspect product" animation played with the
// avatar facing AWAY from the product. Root cause: main.js's own per-frame
// loop used to measure distanceM/dot from `camera.position`, but Shop
// mode's camera is a chase camera trailing SHOP_CAMERA_FOLLOW_DISTANCE_M
// *behind* the shopper's own head anchor (positionShopCamera) — not
// colocated with it. That trailing offset means a product sitting just
// behind the shopper can still be further *ahead* of the camera's own,
// even-further-back position, and so register as "in view" from the
// camera even though it's behind the shopper who's supposedly reaching for
// it. Anchoring this math on the shopper's own head position (whatever
// main.js passes as `anchor` — the camera's trailing offset never enters
// into it) instead of the camera's own position avoids that: an item
// behind the shopper always reports a negative dot, full stop.
// #1814: owner decision -- sustained attention (and so item-handling) must
// gate on the avatar's own body facing (shopAvatarFacing), not the camera's
// look direction, so a camera-only glance (right-stick free-look without
// the avatar's body turning that way) never triggers the reach animation.
// shopAvatarFacing and the camera's own yaw (shopYaw) already share the
// same global Z-axis rotation convention in main.js -- confirmed by the
// atan2(sin(a-b), cos(a-b)) comparisons that mix the two directly -- but
// only the camera's horizontal forward vector is readily computed each
// frame (via camera.getWorldDirection()); there's no separate "avatar rig's
// own local-forward axis" constant available to rotate by instead. Since a
// fixed Z-axis rotation is linear, rotating the camera's already-correct
// horizontal forward by the angular difference between the two yaws
// produces the equally-correct body forward, without needing that local-
// forward convention at all.
export function yawRotatedForward(forward, fromYaw, toYaw) {
  const delta = toYaw - fromYaw;
  const cosDelta = Math.cos(delta);
  const sinDelta = Math.sin(delta);
  return {
    x: forward.x * cosDelta - forward.y * sinDelta,
    y: forward.x * sinDelta + forward.y * cosDelta,
    z: forward.z,
  };
}

// #6063: the cheap test that comes before attentionDistanceAndDot. A placement is a direct child of its lándlet's
// group, and that group is only ever moved (never turned or scaled), so the group's position plus the placement's own
// is where it stands. The loop this serves visits every placement of every loaded lándlet every frame, and asking each
// for its world position recomputed three matrices apiece (about 5 ms a frame at phone speed on a 7,500-placement
// lándlet); this is six additions. The margin keeps the exact test the one that decides at the edge of the radius.
export function couldBeWithinAttention(anchor, groupPosition, localPosition, radiusM, marginM = 1) {
  const dx = groupPosition.x + localPosition.x - anchor.x;
  const dy = groupPosition.y + localPosition.y - anchor.y;
  const dz = groupPosition.z + localPosition.z - anchor.z;
  const reach = radiusM + marginM;
  return dx * dx + dy * dy + dz * dz <= reach * reach;
}

// #6083: the cheapest test of all, and the one that turns most away. Left and right is judged on the bearing (the angle
// on the ground between the way the avatar faces and the placement, #6090), and that needs only the two level
// differences: not the product's height, not the point looked at on it, not a distance. So it is asked first, and what
// stands more than the cone's half-angle to the left or right goes no further. Beside the fleet's wall 1,300 to 1,600
// placements were within reach each frame and went through the full test; the cone takes in a ninth of a circle.
// It is the same judgement attentionBearingAndDistance makes, so it never turns away what that would pick: a placement
// straight above or below the anchor has no bearing, and a facing of no length gives none, and both are let through.
export function couldBeWithinAttentionBearing(anchor, forward, groupPosition, localPosition, fovCos) {
  const dx = groupPosition.x + localPosition.x - anchor.x;
  const dy = groupPosition.y + localPosition.y - anchor.y;
  const level2 = dx * dx + dy * dy;
  const forward2 = forward.x * forward.x + forward.y * forward.y;
  if (level2 < 1e-12 || forward2 < 1e-12) return true;
  const along = dx * forward.x + dy * forward.y;
  // A hair's allowance, so rounding at the very edge of the cone can only let one more through to the full test.
  return along >= 0 && along * along >= fovCos * fovCos * level2 * forward2 * (1 - 1e-9);
}

// #6083: the short list the every-frame test visits. #6063 made each visit to a placement cheap, but there were still
// 7,500 of them a frame on the fleet's lándlet to find the handful within reach: 3.7 ms a frame at phone speed, the
// largest single item in a frame there. The list holds every placement within the radius (and the cheap test's margin)
// plus `slackM` of where the anchor stood when the list was made. While the anchor is within `slackM` of that spot,
// whatever is within reach of it now is in the list (the triangle inequality), so testing the list is the same as testing
// everything. It is made again when the anchor has moved further than the slack (a teleport is covered in the frame it
// happens) or when it is `maxAgeMs` old, which is how a placement that has just arrived gets in: attention needs a
// second and a half of looking before it counts (SHOP_ATTENTION_DWELL_S), so half a second late is well inside it.
// `eachPlacement(visit)` calls visit(groupPosition, mesh) for every placement there is; `near()` answers the list,
// entries of { groupPosition, mesh }, which the caller must not keep or change.
export const ATTENTION_NEARBY_SLACK_M = 3;
export const ATTENTION_NEARBY_MAX_AGE_MS = 500;
export function createAttentionNearby({ radiusM, marginM = 1, slackM = ATTENTION_NEARBY_SLACK_M, maxAgeMs = ATTENTION_NEARBY_MAX_AGE_MS }) {
  const list = [];
  const reach = radiusM + marginM + slackM;
  let madeAt = null; // where the anchor stood and when
  let made = 0;
  return {
    near(anchor, nowMs, eachPlacement) {
      const fresh = madeAt !== null && nowMs >= madeAt.ms && nowMs - madeAt.ms < maxAgeMs
        && Math.hypot(anchor.x - madeAt.x, anchor.y - madeAt.y, anchor.z - madeAt.z) <= slackM;
      if (!fresh) {
        list.length = 0;
        eachPlacement((groupPosition, mesh) => {
          if (couldBeWithinAttention(anchor, groupPosition, mesh.position, reach, 0)) list.push({ groupPosition, mesh });
        });
        madeAt = { x: anchor.x, y: anchor.y, z: anchor.z, ms: nowMs };
        made += 1;
      }
      return list;
    },
    // How many times the list has been made (tests).
    get made() { return made; },
  };
}

// #6084: which point of a product the avatar is looking at. A placement's origin is its middle (a new one rests on the
// ground at z = height / 2), and the head is about 1.44 m up, so the middle of a low product is too far below the head to
// be inside the 20 degree cone from most spots within 4 m (a 0.4 m box only from 3.4 to 4 m). The point taken is the one on
// the product's own height nearest the head: the head's height clamped between the product's bottom and top. A tall product
// is looked at at eye level; a low one by its top; a product whose middle was already near the head is unchanged.
export function attentionAimZ(anchorZ, centreZ, heightM) {
  const half = Math.max(0, heightM) / 2;
  return Math.min(Math.max(anchorZ, centreZ - half), centreZ + half);
}

export function attentionDistanceAndDot(anchor, forward, itemWorldPosition) {
  const dx = itemWorldPosition.x - anchor.x;
  const dy = itemWorldPosition.y - anchor.y;
  const dz = itemWorldPosition.z - anchor.z;
  const distanceM = Math.hypot(dx, dy, dz);
  const dot = distanceM > 0 ? (dx * forward.x + dy * forward.y + dz * forward.z) / distanceM : 1;
  return { distanceM, dot };
}

// #6090: the cone of #215 was three-dimensional, so with the facing level its 20 degrees also limited how far below the head
// a product could be: a low product (a table, the DVD player) was looked at only from a narrow band of distances and a person
// who walked up beside one got nothing. Left and right is now judged on the bearing alone (the angle on the ground between
// the facing and the product), and how far below the head a product may be is its own limit, `maxBelowRad` (the product a
// step or two ahead is picked; what lies at the avatar's feet is not). The distance stays the straight line. `dot` is
// the cosine of the bearing, or -1 when the product is outside the vertical limit, so the same pickNearestInRange applies.
export const ATTENTION_MAX_BELOW_RAD = (50 * Math.PI) / 180;
// What lies flat on the ground (a paved court of bricks) is a floor, not something to reach for: a product whose top is
// lower than this (above its lándlet's ground, metres) is left out. The DVD player in the live world is 0.23 m.
export const ATTENTION_FLOOR_TOP_M = 0.15;
export function attentionBearingAndDistance(anchor, forward, aimPosition, maxBelowRad = ATTENTION_MAX_BELOW_RAD) {
  const dx = aimPosition.x - anchor.x;
  const dy = aimPosition.y - anchor.y;
  const dz = aimPosition.z - anchor.z;
  const distanceM = Math.hypot(dx, dy, dz);
  const horizontalM = Math.hypot(dx, dy);
  const below = Math.atan2(-dz, horizontalM); // negative when the product is above the head
  if (below > maxBelowRad) return { distanceM, dot: -1 };
  const forwardLen = Math.hypot(forward.x, forward.y);
  if (horizontalM < 1e-6 || forwardLen < 1e-6) return { distanceM, dot: 1 };
  return { distanceM, dot: (dx * forward.x + dy * forward.y) / (horizontalM * forwardLen) };
}

// Picks the nearest in-range-and-in-view candidate, or null if none
// qualify. candidates: an array of { id, distanceM, dot }, in any order —
// ties (equal distanceM) keep whichever was seen first.
export function pickNearestInRange(candidates, { radiusM, fovCos }) {
  let best = null;
  for (const candidate of candidates) {
    if (!isWithinAttentionRange(candidate.distanceM, candidate.dot, { radiusM, fovCos })) continue;
    if (best === null || candidate.distanceM < best.distanceM) best = candidate;
  }
  return best ? best.id : null;
}

// How long the (possibly new) candidate has now held continuous attention:
// keeps accumulating only while the same target stays current frame to
// frame; any change — a different target, or none at all — resets to 0
// rather than carrying over a previous target's dwell time.
export function nextAttentionElapsedS(candidateId, previousTargetId, previousElapsedS, dt) {
  return candidateId !== null && candidateId === previousTargetId ? previousElapsedS + dt : 0;
}

// The actual trigger a consumer (e.g. #216's item-handling animations)
// should check, rather than comparing elapsedS to a threshold itself.
export function hasSustainedAttention(targetId, elapsedS, dwellS) {
  return targetId !== null && elapsedS >= dwellS;
}
