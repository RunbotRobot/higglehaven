// #5782: the far ring of other people (worker/lib/far-presence.js), as the page keeps it. Pure: no scene here, so the motion and the
// blend are tested on their own. A person the server names is eased from where they were to where they now stand over the gap
// between answers, grows in from nothing when they first appear and shrinks away when they leave the ring (a blend, never a pop,
// as for a change of model version, #5251), and the list is capped at what the server caps it at.
import { farLookOf, farFigureOf } from './farPeopleLook.js'; // #5782 leaf d: farFigureOf

export const FAR_ASK_INTERVAL_MS = 5000; // how often a report also asks for the far ring
export const FAR_BLEND_MS = 700; // how long a person takes to grow in or shrink out
export const FAR_PEOPLE_CAP = 40; // the server's cap; the page never draws more
// A far figure the page itself stood where someone walked out of reach (seedFarPerson) is kept this long without the server naming
// them: the far list is cut from a snapshot a few seconds old and asked for every few seconds, so the first lists after someone
// leaves reach still have them where they were, in reach, and leave them out. Longer than both together, with a little over.
export const FAR_SEED_HOLD_MS = 15000;

// A person the far list stops naming is kept whole this long before their figure shrinks away (#6024). Someone who walks into
// reach is left out of the far list from then on, and the near ring names them in an answer of its own, up to four seconds later
// (the heartbeat of a quiet place) and sometimes after the far list has already dropped them. A figure that began to shrink at
// once was gone, or going, by the time the avatar came to trade places with it, which is the shrink and the fog of the owner's
// recording. Someone who really left the ring (signed out, flew off) is drawn a few seconds longer from far off: nothing is lost.
export const FAR_DROP_HOLD_MS = 6000;

export function createFarPeopleState() {
  return { people: new Map() };
}

export function farAskDue(lastAskAt, nowMs) {
  return lastAskAt === null || nowMs - lastAskAt >= FAR_ASK_INTERVAL_MS;
}

// `list` is the server's `far` array. Someone already known is eased on from where they are drawn now; someone new starts at their
// place with no size; someone missing starts to leave. `nearIds` are the people the near ring is drawing now: a list cut from a
// snapshot a few seconds old can still hold someone who has since come into reach, and they are not drawn a second time.
export function applyFarList(state, list, nowMs, nearIds = null) {
  const seen = new Set();
  for (const p of list.slice(0, FAR_PEOPLE_CAP)) {
    if (!p || typeof p.id !== 'string' || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (nearIds && nearIds.has(p.id)) continue;
    seen.add(p.id);
    const z = Number.isFinite(p.z) ? p.z : 0;
    const heading = Number.isFinite(p.heading) ? p.heading : 0;
    const known = state.people.get(p.id);
    if (known && known.goneAt !== undefined) continue; // trading places with their avatar: a list that still names them changes nothing
    if (!known) {
      state.people.set(p.id, { id: p.id, fromX: p.x, fromY: p.y, fromZ: z, toX: p.x, toY: p.y, toZ: z, heading, look: farLookOf(p.look), figure: farFigureOf(p.figure), toAt: nowMs, fromAt: nowMs, appearedAt: nowMs, leftAt: null, heldUntil: 0 });
    } else {
      const here = positionOf(known, nowMs);
      known.fromX = here.x; known.fromY = here.y; known.fromZ = here.z;
      known.toX = p.x; known.toY = p.y; known.toZ = z;
      known.fromAt = nowMs;
      known.toAt = nowMs + FAR_ASK_INTERVAL_MS;
      known.heading = heading;
      known.look = farLookOf(p.look); // what they wear can change while they are in the ring
      known.figure = farFigureOf(p.figure); // #5782: and the file their far figure is drawn from
      known.heldUntil = 0; // the server names them now: from here its lists decide
      if (known.leftAt !== null) { const was = sizeOf(known, nowMs); known.leftAt = null; known.appearedAt = nowMs - was * FAR_BLEND_MS; }
    }
  }
  for (const person of state.people.values()) {
    if (seen.has(person.id) || person.goneAt !== undefined) continue;
    const drawnNear = Boolean(nearIds && nearIds.has(person.id));
    if (person.leftAt !== null) {
      if (drawnNear && person.leftAt > nowMs) person.leftAt = nowMs; // kept whole for the near ring, which draws them now: go
      continue;
    }
    if (person.heldUntil > nowMs && !drawnNear) continue; // stood here by the page a moment ago; the server has not caught up
    // The near ring draws them: the figure goes now. Otherwise it stays whole a while (`leftAt` in the time to come), for the near
    // ring to take over from by a trade of places (FAR_DROP_HOLD_MS).
    // A figure the page stood here itself and the server never named has had its wait already (FAR_SEED_HOLD_MS): it goes now too.
    person.leftAt = drawnNear || person.heldUntil > 0 ? nowMs : nowMs + FAR_DROP_HOLD_MS;
  }
}

// The handover into reach (#5782, #6024): the near ring now draws this person at `at`. Nothing is asked of a person who is not drawn
// from far off, or whose figure is already going: null. A figure the far list has dropped but that is still kept whole
// (FAR_DROP_HOLD_MS) is handed over like any other: it was kept for this.
//
// Where the figure stands close to the avatar (the far ring's place for someone is a few seconds old), the two trade places on one
// spot: the figure stays whole, walks to where the avatar stands over FAR_BLEND_MS, and is gone when it gets there; the caller starts
// the avatar at the figure's place, walking the same way, and lets it resolve in meanwhile. So at no moment is nobody there, and the
// person does not vanish in one place to arrive in another. Answers { x, y, z, together: true }: where the figure stands now.
//
// From farther off the figure shrinks away where it stands, as before (a figure crossing a long way in under a second would be the jump
// this is here to prevent), and the avatar arrives where it is through fog. Answers { x, y, z, together: false }.
export const FAR_HANDOVER_WALK_M = 12;
export function handFarPersonOver(state, id, at, nowMs) {
  const person = state.people.get(id);
  if (!person || person.goneAt !== undefined) return null;
  if (person.leftAt !== null) {
    if (person.leftAt <= nowMs) return null;
    person.leftAt = null;
  }
  const here = positionOf(person, nowMs);
  const together = Number.isFinite(at?.x) && Number.isFinite(at?.y) && Math.hypot(at.x - here.x, at.y - here.y) <= FAR_HANDOVER_WALK_M;
  person.fromX = here.x; person.fromY = here.y; person.fromZ = here.z;
  person.toX = together ? at.x : here.x; person.toY = together ? at.y : here.y; person.toZ = together && Number.isFinite(at.z) ? at.z : here.z;
  person.fromAt = nowMs;
  person.toAt = nowMs + FAR_BLEND_MS;
  person.heldUntil = 0;
  if (together) person.goneAt = nowMs + FAR_BLEND_MS;
  else person.leftAt = nowMs;
  return { x: here.x, y: here.y, z: here.z, together };
}

// The handover out of reach (#5782): someone the near ring drew has walked out of it. A far figure stands where they were last seen,
// as their avatar resolves away, and is kept until the server's far list names them (or FAR_SEED_HOLD_MS has passed without it).
// Someone already drawn from far off is left as they are. `person` is { id, x, y, z, heading, look }.
export function seedFarPerson(state, person, nowMs) {
  if (!person || typeof person.id !== 'string' || !Number.isFinite(person.x) || !Number.isFinite(person.y)) return false;
  const known = state.people.get(person.id);
  if (known && known.goneAt === undefined && (known.leftAt === null || known.leftAt > nowMs)) {
    known.leftAt = null; // drawn from far off already (kept whole after the far list dropped them, perhaps): they stay
    return false;
  }
  if (!known && state.people.size >= FAR_PEOPLE_CAP) return false;
  const z = Number.isFinite(person.z) ? person.z : 0;
  // #6024: the figure stands whole from the first frame, inside the avatar that is still drawn there and now resolves away around it:
  // the two trade places on one spot, and at no moment is nobody there. (It used to grow in from nothing beside a patch of fog.)
  state.people.set(person.id, {
    id: person.id, fromX: person.x, fromY: person.y, fromZ: z, toX: person.x, toY: person.y, toZ: z,
    heading: Number.isFinite(person.heading) ? person.heading : 0, look: farLookOf(person.look), figure: farFigureOf(person.figure),
    toAt: nowMs, fromAt: nowMs, appearedAt: nowMs - FAR_BLEND_MS, leftAt: null, heldUntil: nowMs + FAR_SEED_HOLD_MS,
  });
  return true;
}

function positionOf(person, nowMs) {
  const span = person.toAt - person.fromAt;
  const t = span <= 0 ? 1 : Math.min(1, Math.max(0, (nowMs - person.fromAt) / span));
  return {
    x: person.fromX + (person.toX - person.fromX) * t,
    y: person.fromY + (person.toY - person.fromY) * t,
    z: person.fromZ + (person.toZ - person.fromZ) * t,
  };
}

// 0 to 1: how much of the person is drawn.
function sizeOf(person, nowMs) {
  if (person.goneAt !== undefined) return 1; // whole until the avatar has taken its place (handFarPersonOver)
  const grown = Math.min(1, Math.max(0, (nowMs - person.appearedAt) / FAR_BLEND_MS));
  if (person.leftAt === null) return grown;
  const shrunk = Math.min(1, Math.max(0, (nowMs - person.leftAt) / FAR_BLEND_MS)); // nothing yet while `leftAt` is still to come
  return Math.min(grown, 1 - shrunk);
}

// What to draw now: [{ id, x, y, z, heading, size, look, figure }] (`look`: 'assistant', 'own', or null for the default body; `figure`: { url, orientation } of their avatar's far figure, or null). A person who has finished leaving is forgotten.
export function farPeopleToDraw(state, nowMs) {
  const out = [];
  for (const [id, person] of state.people) {
    if (person.leftAt !== null && nowMs - person.leftAt >= FAR_BLEND_MS) { state.people.delete(id); continue; }
    if (person.goneAt !== undefined && nowMs >= person.goneAt) { state.people.delete(id); continue; }
    const where = positionOf(person, nowMs);
    out.push({ id, x: where.x, y: where.y, z: where.z, heading: person.heading, size: sizeOf(person, nowMs), look: person.look, figure: person.figure ?? null });
  }
  return out;
}
