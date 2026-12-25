// #5741 (owner report with a recording): a press on a movement arrow is a tap, and takes one step, only when it was
// short and still. It used to be told apart from a drag by the net travel between where the finger went down and where
// it lifted, ignoring time, so a careful adjustment that came back within 8 px, or a press held for a second while
// the person lined a brick up, was thrown away and replaced by a step: the jump the owner saw on letting go. Now the
// finger must never have gone further than the limit from where it went down (the greatest travel, not the net)
// and must have lifted within the tap time (the same figure as a tap on the world, src/shop/worldGestures.js).
// Anything else is a drag: the product stays exactly where the drag left it. The way back is the two constants.
export const AXIS_TAP_MAX_TRAVEL_PX = 8;
export const AXIS_TAP_MAX_MS = 350;

// The press so far: where it started and the greatest distance from there any pointer sample has reached.
export function startAxisPress(x, y, at) {
  return { x, y, at, maxTravelPx: 0 };
}
export function noteAxisPress(press, x, y) {
  press.maxTravelPx = Math.max(press.maxTravelPx, Math.hypot(x - press.x, y - press.y));
}
export function isArrowTap(press, x, y, at) {
  noteAxisPress(press, x, y);
  return press.maxTravelPx <= AXIS_TAP_MAX_TRAVEL_PX && at - press.at <= AXIS_TAP_MAX_MS;
}
