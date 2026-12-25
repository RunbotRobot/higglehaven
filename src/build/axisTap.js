// #5741 (owner report: a brick jumps when the finger lifts from a movement arrow). A press on an arrow is a tap, and nudges one
// step, only when it was short and still: the finger never went further than the travel limit from where it went down at any
// moment of the press (the greatest travel, not where it ended), and it lifted within TAP_MAX_MS (the same figure as a tap on
// the world, src/shop/worldGestures.js). Anything else is a drag: the product stays exactly where the drag left it, however little
// it moved, and no step is taken. The way back is these two constants.
export const AXIS_TAP_MAX_TRAVEL_PX = 8;
export const AXIS_TAP_MAX_MS = 350;

export function isArrowTap({ maxTravelPx, heldMs }) {
  return maxTravelPx <= AXIS_TAP_MAX_TRAVEL_PX && heldMs <= AXIS_TAP_MAX_MS;
}
