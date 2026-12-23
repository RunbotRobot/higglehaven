// #5556 (owner report): with Snap off a brick could not be put overlapping another beside a wall of bricks, because the alignment
// assist (the pink guides: findAlignmentSnap / resolveAlignmentAxis in scene.js) ran whatever the switch said, and on a dense set of
// neighbours there is an edge or a centre every few centimetres, so the product was always held by one. Snap is one switch: off means
// nothing moves the product except the finger and the lándlet's own limits (its outline, its height range, flooring on the ground),
// so the assist is part of what Snap turns on. This is the one place that says so.
//
// `resolved` is the position after the lándlet clamp (and, with Snap on, the collision step); `alignAxis(axis, value)` is the assist for
// one axis (it may hold a snap and show a guide). Returns the x and y to apply and whether the assist ran, so the caller can drop a
// held snap and its guide lines the moment Snap is off.
export function alignedXY(snapOn, resolved, alignAxis) {
  if (!snapOn) return { x: resolved.x, y: resolved.y, aligned: false };
  return { x: alignAxis('x', resolved.x), y: alignAxis('y', resolved.y), aligned: true };
}
