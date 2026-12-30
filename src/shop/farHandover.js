// #5782: which way a person leaves the near ring. Pure: no scene and no network here, so it is tested on its own.
//
// The near ring is the area the viewer stands in (worker/lib/social.js, shared/presence-area.js): one lándlet, or on open ground
// the viewer's square of ground and the eight around it. Someone who stops being named by it has either walked out of it, and is now
// a person standing a little way off, or has gone (signed out, or taken off: a flying person is drawn to nobody). Only the first is
// handed over to the far ring, by a far figure stood where they were last seen. The page cannot ask which it was, so it reads it from
// where they were: someone last seen at the edge of the ring walked out of it; someone last seen well inside it went.
//
// A person who signs out or takes off within FAR_HANDOVER_EDGE_M of the edge is read as having walked out, and a far figure stands
// there until the far ring stops naming them (FAR_SEED_HOLD_MS at most). That is the price of having nobody vanish at a boundary.

// How near the edge counts as at it: what a person covers between the last time the near ring named them and their next report from
// the far side (a second or so at a run), with a little over.
export const FAR_HANDOVER_EDGE_M = 8;

const DIAGONAL = Math.SQRT1_2;
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [DIAGONAL, DIAGONAL], [DIAGONAL, -DIAGONAL], [-DIAGONAL, DIAGONAL], [-DIAGONAL, -DIAGONAL]];

// `last` is where the person was last seen, { x, y }. `inNearRing(x, y)` says whether a point is in the viewer's near ring as it is
// now, so a viewer who has themselves walked into another area hands over everyone they left behind.
export function walkedOutOfNearRing(last, inNearRing, edgeM = FAR_HANDOVER_EDGE_M) {
  if (!last || !Number.isFinite(last.x) || !Number.isFinite(last.y)) return false;
  if (!inNearRing(last.x, last.y)) return true;
  return AROUND.some(([dx, dy]) => !inNearRing(last.x + dx * edgeM, last.y + dy * edgeM));
}

// What the far figure of a person the near ring was drawing wears: the same word the server's far list would give them.
export function farLookOfNearPerson({ assistant = false, ownAvatar = false } = {}) {
  if (assistant) return 'assistant';
  return ownAvatar ? 'own' : null;
}

// #6024: how an avatar is drawn while it trades places with its far figure. No fog: fog is for a thing coming into the world, and this
// person was already in view. The avatar resolves in (or away) over the blend while the figure stands whole on the same spot, so
// the two are drawn together and at no moment is nobody there. `{ fog, item, done }`, as the fog timelines answer (assistantFog.js).
const smooth = (t) => { const c = t <= 0 ? 0 : t >= 1 ? 1 : t; return c * c * (3 - 2 * c); };
export function handoverArrivalLevels(ageS, blendS) {
  const age = Math.max(0, Number.isFinite(ageS) ? ageS : 0);
  return { fog: 0, item: smooth(age / blendS), done: age >= blendS };
}
export function handoverDepartureLevels(ageS, blendS) {
  const age = Math.max(0, Number.isFinite(ageS) ? ageS : 0);
  return { fog: 0, item: 1 - smooth(age / blendS), done: age >= blendS };
}
