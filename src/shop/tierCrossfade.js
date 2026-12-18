// #3494 (from #3443 item 3, under #3412): when a placed item changes between its
// full, middle and far versions, the incoming version dissolves in over the
// outgoing one (the dither from arrivalEffect.js) and the outgoing one is hidden
// when it finishes, instead of the two swapping in a single frame.
//
//   const fades = createTierCrossfades();
//   fades.start(object, outgoingChildren, incomingChildren);  // false: swap instantly
//   fades.retarget(object, targetChildren);                   // true: a fade in flight was turned round
//   fades.finish(object);                                     // settle one object now
//   fades.update();                                           // every frame
//
// Both versions draw while a fade runs, so the number in flight is capped (the
// nearest-first order in which the caller flips items decides who gets one; the
// rest swap instantly). A person who prefers reduced motion always swaps
// instantly.
//
// #5251: a fade turned round half way (walk in, then back out inside the 300 ms)
// runs backwards from the level it had reached, so what is on screen never steps:
// `level` is the share of the incoming version drawn over the outgoing one, and
// retarget() only changes which way it moves. It used to be settled first (the
// incoming version snapped to whole) and a new fade started from nothing. The incoming version's materials are cloned once per fade by
// createArrivalDissolve and given back at the end, so a landlet at rest costs
// nothing.
import { createArrivalDissolve } from './arrivalEffect.js';

export const TIER_CROSSFADE_MS = 300;
export const TIER_CROSSFADE_MAX_IN_FLIGHT = 16;

function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function createTierCrossfades({
  createDissolve = (root) => createArrivalDissolve(root, { uniformName: 'uTierFadeLevel' }),
  clock = () => performance.now(),
  durationMs = TIER_CROSSFADE_MS,
  maxInFlight = TIER_CROSSFADE_MAX_IN_FLIGHT,
  reducedMotion = prefersReducedMotion,
} = {}) {
  // object -> { lastMs, under, over, dissolves, level, dir }: `over` dissolves in on top of `under` (level 0 to 1);
  // dir +1 is the fade as started (under is hidden at 1), dir -1 a fade turned round (over is hidden at 0).
  const inFlight = new Map();

  function settle(object, fade) {
    inFlight.delete(object);
    for (const child of (fade.dir < 0 ? fade.over : fade.under)) child.visible = false;
    for (const dissolve of fade.dissolves) dissolve.restore();
  }

  const sameChildren = (a, b) => a.length === b.length && a.every((child) => b.includes(child));

  return {
    get inFlightCount() {
      return inFlight.size;
    },
    // Makes `incoming` visible dissolving in while `outgoing` stays drawn.
    // Returns false (nothing changed) when the caller should swap instantly.
    start(object, outgoing, incoming) {
      if (!outgoing.length || !incoming.length) return false;
      if (inFlight.size >= maxInFlight || reducedMotion()) return false;
      const dissolves = incoming.map((child) => createDissolve(child));
      for (const dissolve of dissolves) dissolve.setLevel(0);
      for (const child of incoming) child.visible = true;
      inFlight.set(object, { lastMs: clock(), under: outgoing, over: incoming, dissolves, level: 0, dir: 1 });
      return true;
    },
    // Turns a fade in flight round when the version now wanted is the one it was leaving (or, after one turn, the one it
    // was heading for): it keeps its level and moves the other way, so nothing jumps. Returns false when there is no
    // such fade (or reduced motion is on), and the caller settles and starts as before.
    retarget(object, targetChildren) {
      const fade = inFlight.get(object);
      if (!fade || reducedMotion()) return false;
      if (sameChildren(targetChildren, fade.under)) fade.dir = -1;
      else if (sameChildren(targetChildren, fade.over)) fade.dir = 1;
      else return false;
      return true;
    },
    // Ends an object's fade at once (a newer swap, or an unload).
    finish(object) {
      const fade = inFlight.get(object);
      if (fade) settle(object, fade);
    },
    update() {
      if (!inFlight.size) return;
      const nowMs = clock();
      for (const [object, fade] of [...inFlight]) {
        fade.level += (fade.dir * (nowMs - fade.lastMs)) / durationMs;
        fade.lastMs = nowMs;
        // An item unloaded mid-fade has nothing left to fade; give back its clones.
        if (fade.level >= 1 || fade.level <= 0 || !object.parent) {
          settle(object, fade);
        } else {
          for (const dissolve of fade.dissolves) dissolve.setLevel(fade.level);
        }
      }
    },
  };
}
