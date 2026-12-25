// #5741, second part (the owner: "As I slowly release my touch to position something very precisely, it's like it reads my
// touch as a quarter inch to the side"): as a finger lifts, the patch of skin on the glass shrinks and its centre moves, so
// the last one or two move events before the lift can sit several pixels from where the finger had rested. A drag that
// places something (an axis, a ring, a free drag of a product) used to take that last sample as the place. Now, when the
// pointer had been at rest and only the final moments move away from the rest point, the rest point is the place.
// A finger still moving at speed when it lifted (a flick, a slow steady slide) has no rest point and is left alone.
// Touch and pen only: a mouse does not change its contact patch as the button is let go.
export const LIFT_TRAIL_KEEP_MS = 500; // how much of the pointer's past is kept
export const LIFT_FINAL_MS = 60; // the last moments before the lift, in which a drift counts
export const LIFT_REST_WINDOW_MS = 120; // the stretch before those, in which the pointer must have been still
export const LIFT_REST_SPREAD_PX = 2; // "still": every sample of the stretch within this of its last one
export const LIFT_DRIFT_MIN_PX = 3; // a final sample this far from the rest point is a drift, not jitter

export function noteLiftSample(trail, x, y, t) {
  trail.push({ x, y, t });
  const keepFrom = t - LIFT_TRAIL_KEEP_MS;
  while (trail.length > 1 && trail[1].t < keepFrom) trail.shift();
}

// -> { x, y, sample } where the pointer rested before it drifted (`sample` is the trail's own entry, which carries whatever the caller
// stored on it, such as the dragged thing's state at that moment), or null when there is nothing to put back.
// `trail` holds the pointer's samples in time order, including the lift's own position at `liftAt`.
export function restPointAtLift(trail, liftAt) {
  if (trail.length < 2) return null;
  const finalFrom = liftAt - LIFT_FINAL_MS;
  const restFrom = liftAt - LIFT_REST_WINDOW_MS;
  const final = trail.filter((s) => s.t >= finalFrom);
  const before = trail.filter((s) => s.t < finalFrom);
  if (final.length === 0 || before.length === 0) return null;
  const rest = before[before.length - 1]; // no events while a finger rests, so the last sample before the final moments is where it was
  // Still, before the final moments: every sample of the rest window within the spread of the rest point.
  for (const s of before) {
    if (s.t < restFrom) continue;
    if (Math.hypot(s.x - rest.x, s.y - rest.y) > LIFT_REST_SPREAD_PX) return null;
  }
  // ...and it was not still for the whole of that window only because nothing was sampled: the rest point must be settled,
  // not the start of a slide. A sample before the window that is far away is fine (the finger came here and stopped).
  const drift = Math.max(...final.map((s) => Math.hypot(s.x - rest.x, s.y - rest.y)));
  if (drift < LIFT_DRIFT_MIN_PX) return null;
  return { x: rest.x, y: rest.y, sample: rest };
}
