// #4389 (docs/SPEC.md §2 "Collision (crowding)"): two people cannot stand inside
// each other. A 0.6 m hard barrier (centre to centre) surrounded by a 0.3 m zone
// where the step toward the other person is progressively resisted: soft at the
// outer edge, nothing left at the barrier. Only the walker is slowed; the other
// avatar is never moved, and a step away from someone is never resisted, so a
// person who is walked into can always leave. Pure maths so it can be tested
// without a scene; flightMovement.js feeds it the avatars presence reports.
export const AVATAR_HARD_RADIUS_M = 0.6;
export const AVATAR_SOFT_ZONE_M = 0.3;

// others: [{ x, y }] in world metres. Returns the (dx, dy) to actually apply.
export function crowdAdjustedStep(x, y, dx, dy, others) {
  let ax = dx;
  let ay = dy;
  for (const other of others) {
    const ox = x - other.x; // from the other person to the walker
    const oy = y - other.y;
    const d = Math.hypot(ox, oy);
    if (d >= AVATAR_HARD_RADIUS_M + AVATAR_SOFT_ZONE_M || d < 1e-6) continue;
    const nx = ox / d;
    const ny = oy / d;
    const toward = -(ax * nx + ay * ny); // how much of the step heads at them
    if (toward <= 0) continue;
    const resistance = d <= AVATAR_HARD_RADIUS_M ? 1 : 1 - (d - AVATAR_HARD_RADIUS_M) / AVATAR_SOFT_ZONE_M;
    ax += nx * toward * resistance;
    ay += ny * toward * resistance;
  }
  return { dx: ax, dy: ay };
}

// #5781: the other half of crowding. Resisting the walker's own step (above) keeps a person from walking into someone, but
// not someone from walking into them: an assistant's wander is made on the viewer's screen with no crowding at all, and a
// person's reported spot can lag. The drawn spot of anyone else is therefore never inside the viewer's hard barrier: the
// offset that carries it to the nearest point on the barrier's edge, (0, 0) when it is already outside. Only the drawn
// spot moves, by centimetres; where the other person really is, is not changed.
export function barrierOffset(x, y, viewerX, viewerY) {
  const ox = x - viewerX;
  const oy = y - viewerY;
  const d = Math.hypot(ox, oy);
  if (d >= AVATAR_HARD_RADIUS_M) return { x: 0, y: 0 };
  // Dead centre has no nearest direction: step out along +x.
  const nx = d < 1e-6 ? 1 : ox / d;
  const ny = d < 1e-6 ? 0 : oy / d;
  const out = AVATAR_HARD_RADIUS_M - d;
  return { x: nx * out, y: ny * out };
}

// Eases the held offset toward the wanted one (never a snap): out quickly enough that it is not seen inside someone for
// long, and back more slowly so it settles when the viewer walks away. `crowd` is { x, y }, updated in place.
export const CROWD_EASE_OUT_PER_S = 12;
export const CROWD_EASE_BACK_PER_S = 5;
export function easeCrowdOffset(crowd, wanted, dtSeconds) {
  const dt = Number.isFinite(dtSeconds) ? Math.min(Math.max(dtSeconds, 0), 0.1) : 0;
  const growing = Math.hypot(wanted.x, wanted.y) > Math.hypot(crowd.x, crowd.y);
  const k = Math.min(1, (growing ? CROWD_EASE_OUT_PER_S : CROWD_EASE_BACK_PER_S) * dt);
  crowd.x += (wanted.x - crowd.x) * k;
  crowd.y += (wanted.y - crowd.y) * k;
  return crowd;
}
