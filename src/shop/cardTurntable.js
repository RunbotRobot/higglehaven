// #5495 (leaf 1): how the product card's own view of the product turns, as pure arithmetic with no DOM and no three.js, so every
// case the issue names is a unit test. The owner: "the popup should show the product's 3D model in isolation, slowly rotating, with
// the ability to turn it with swipes."
//
//   - it turns slowly by itself (AUTO_TURN_RAD_PER_S), a full turn in about fifteen seconds;
//   - a horizontal swipe on the view turns it by hand, one card width of drag being about a half turn (a swipe and nothing else:
//     the caller keeps the drag from reaching the world's camera, "a gesture means the same thing every time");
//   - when the finger lifts, the slow turn resumes after RESUME_DELAY_MS, easing back up to speed over EASE_BACK_MS so it never jerks;
//   - under reduced motion nothing turns by itself, and a swipe still works ("Nothing explains itself unasked" is not the rule here:
//     this is the platform's own reduced-motion setting);
//   - the angle is only ever a number of radians about the product's vertical axis, and wraps so it never grows without bound.
export const AUTO_TURN_RAD_PER_S = (2 * Math.PI) / 15;
export const SWIPE_RAD_PER_PX = Math.PI / 200; // 200 px of drag is half a turn
export const RESUME_DELAY_MS = 1500;
export const EASE_BACK_MS = 600;
const TWO_PI = 2 * Math.PI;

const wrap = (angle) => ((angle % TWO_PI) + TWO_PI) % TWO_PI;

export function createTurntable({ reducedMotion = false, startAngle = 0 } = {}) {
  let angle = wrap(startAngle);
  let held = false; // a finger is on the view
  let sinceReleaseMs = Infinity; // time since the finger lifted (Infinity: it never was down, so the turn is at full speed)
  let reduced = !!reducedMotion;

  // 0 while a hand is on it or has just left it, rising to 1 as the slow turn comes back.
  function speedShare() {
    if (reduced || held) return 0;
    if (sinceReleaseMs <= RESUME_DELAY_MS) return 0;
    const eased = Math.min((sinceReleaseMs - RESUME_DELAY_MS) / EASE_BACK_MS, 1);
    return eased * eased * (3 - 2 * eased); // smoothstep
  }

  return {
    // Advances by `dtMs` of real time; returns the angle to draw.
    step(dtMs) {
      const dt = Math.max(0, Math.min(Number(dtMs) || 0, 250)); // a stalled frame is not a leap
      if (!held && sinceReleaseMs !== Infinity) sinceReleaseMs += dt;
      angle = wrap(angle + AUTO_TURN_RAD_PER_S * speedShare() * (dt / 1000));
      return angle;
    },
    // A finger went down on the view.
    grab() { held = true; },
    // The finger moved `dxPx` sideways (right is positive and turns the product to follow the finger).
    drag(dxPx) {
      if (!held || !Number.isFinite(dxPx)) return angle;
      angle = wrap(angle + dxPx * SWIPE_RAD_PER_PX);
      return angle;
    },
    // The finger lifted.
    release() { held = false; sinceReleaseMs = 0; },
    setReducedMotion(value) { reduced = !!value; },
    get angle() { return angle; },
    get autoTurning() { return speedShare() > 0; },
  };
}
