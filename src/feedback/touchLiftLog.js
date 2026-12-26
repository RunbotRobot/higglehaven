// added for #5741 -- the owner placing a brick precisely: "as I slowly release my touch ... it's like it reads my touch as
// a quarter inch to the side". As a finger lifts, the patch of skin on the glass shrinks and its centre moves, and the
// fix (the lift-off rule) has to guess when the lift began. Some phones report how hard and how wide a touch is
// (PointerEvent.pressure, width, height) and those fall as the finger leaves; others report a constant. Which the owner's
// phone does cannot be known from here, so this keeps the last few samples before each of the last few lifts, and a bug
// report carries them: where the pointer sat relative to where it went down, and the pressure and contact size the
// browser gave. Numbers only, kept in memory, sent only inside a report the person chooses to submit.
// Remove only once #5741 is closed and a report from the owner's phone has been read (the question it answers is whether
// pressure or size can be relied on there); a jump at release is intermittent, so keep it a while after the fix ships.

export const TOUCH_LIFT_LOG_MAX_LIFTS = 6;
export const TOUCH_LIFT_LOG_MAX_SAMPLES = 10;
// Samples kept while a press is down; only the last TOUCH_LIFT_LOG_MAX_SAMPLES before the lift are reported.
const HELD_SAMPLES = 24;

const round = (value, places) => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};
const numberOr = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

// A recorder with no DOM in it, so it can be tested on plain event-shaped objects. `now` is in milliseconds.
export function createTouchLiftLog({ maxLifts = TOUCH_LIFT_LOG_MAX_LIFTS, maxSamples = TOUCH_LIFT_LOG_MAX_SAMPLES } = {}) {
  const presses = new Map(); // pointerId -> { type, downAt, x0, y0, samples, pressures, sizes }
  const lifts = [];

  const sampleOf = (event, now) => ({
    at: now,
    x: numberOr(event.clientX, 0),
    y: numberOr(event.clientY, 0),
    pressure: numberOr(event.pressure, 0),
    width: numberOr(event.width, 0),
    height: numberOr(event.height, 0),
  });
  const tracked = (event) => event && (event.pointerType === 'touch' || event.pointerType === 'pen');

  function note(press, sample) {
    press.samples.push(sample);
    if (press.samples.length > HELD_SAMPLES) press.samples.shift();
    press.pressures.add(round(sample.pressure, 3));
    press.sizes.add(`${round(sample.width, 1)}x${round(sample.height, 1)}`);
  }

  return {
    down(event, now) {
      if (!tracked(event)) return;
      const first = sampleOf(event, now);
      const press = { type: event.pointerType, downAt: now, x0: first.x, y0: first.y, samples: [], pressures: new Set(), sizes: new Set() };
      note(press, first);
      presses.set(event.pointerId, press);
    },
    move(event, now) {
      const press = presses.get(event?.pointerId);
      if (press) note(press, sampleOf(event, now));
    },
    // `cancelled` is a pointercancel (the browser took the touch for a scroll or a gesture): logged as such.
    up(event, now, cancelled = false) {
      const press = presses.get(event?.pointerId);
      if (!press) return;
      presses.delete(event.pointerId);
      lifts.push({
        type: press.type,
        cancelled,
        heldMs: Math.round(now - press.downAt),
        // Whether the phone reports these at all: one value for the whole press means it does not.
        pressureVaried: press.pressures.size > 1,
        sizeVaried: press.sizes.size > 1,
        samples: press.samples.slice(-maxSamples).map((sample) => ({
          msBeforeLift: Math.round(now - sample.at),
          dx: round(sample.x - press.x0, 1),
          dy: round(sample.y - press.y0, 1),
          pressure: round(sample.pressure, 3),
          width: round(sample.width, 1),
          height: round(sample.height, 1),
        })),
      });
      if (lifts.length > maxLifts) lifts.shift();
    },
    // Oldest first. A copy, so a caller cannot change the log.
    get() {
      return lifts.map((lift) => ({ ...lift, samples: lift.samples.map((sample) => ({ ...sample })) }));
    },
    clear() {
      lifts.length = 0;
      presses.clear();
    },
  };
}

const sharedLog = createTouchLiftLog();
let installed = false;

// Listens on the window in the capture phase, passively, so it sees a touch whatever handles it afterwards and can
// never delay or cancel one. Safe to call more than once.
export function installTouchLiftLog(target = typeof window !== 'undefined' ? window : null) {
  if (installed || !target?.addEventListener) return;
  installed = true;
  const options = { capture: true, passive: true };
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  target.addEventListener('pointerdown', (event) => sharedLog.down(event, clock()), options);
  target.addEventListener('pointermove', (event) => sharedLog.move(event, clock()), options);
  target.addEventListener('pointerup', (event) => sharedLog.up(event, clock()), options);
  target.addEventListener('pointercancel', (event) => sharedLog.up(event, clock(), true), options);
}

export function getRecentTouchLifts() {
  return sharedLog.get();
}

// e2e and tools: what a report would carry right now.
if (typeof window !== 'undefined') window.__testRecentTouchLifts = () => sharedLog.get();
