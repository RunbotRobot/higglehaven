// #5782: the far ring of other people (worker/lib/far-presence.js), as the page keeps it. Pure: no scene here, so the motion and the
// blend are tested on their own. A person the server names is eased from where they were to where they now stand over the gap
// between answers, grows in from nothing when they first appear and shrinks away when they leave the ring (a blend, never a pop,
// as for a change of model version, #5251), and the list is capped at what the server caps it at.
import { farLookOf } from './farPeopleLook.js';

export const FAR_ASK_INTERVAL_MS = 5000; // how often a report also asks for the far ring
export const FAR_BLEND_MS = 700; // how long a person takes to grow in or shrink out
export const FAR_PEOPLE_CAP = 40; // the server's cap; the page never draws more
// A far figure the page itself stood where someone walked out of reach (seedFarPerson) is kept this long without the server naming
// them: the far list is cut from a snapshot a few seconds old and asked for every few seconds, so the first lists after someone
// leaves reach still have them where they were, in reach, and leave them out. Longer than both together, with a little over.
export const FAR_SEED_HOLD_MS = 15000;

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
    if (!known) {
      state.people.set(p.id, { id: p.id, fromX: p.x, fromY: p.y, fromZ: z, toX: p.x, toY: p.y, toZ: z, heading, look: farLookOf(p.look), toAt: nowMs, fromAt: nowMs, appearedAt: nowMs, leftAt: null, heldUntil: 0 });
    } else {
      const here = positionOf(known, nowMs);
      known.fromX = here.x; known.fromY = here.y; known.fromZ = here.z;
      known.toX = p.x; known.toY = p.y; known.toZ = z;
      known.fromAt = nowMs;
      known.toAt = nowMs + FAR_ASK_INTERVAL_MS;
      known.heading = heading;
      known.look = farLookOf(p.look); // what they wear can change while they are in the ring
      known.heldUntil = 0; // the server names them now: from here its lists decide
      if (known.leftAt !== null) { const was = sizeOf(known, nowMs); known.leftAt = null; known.appearedAt = nowMs - was * FAR_BLEND_MS; }
    }
  }
  for (const person of state.people.values()) {
    if (seen.has(person.id) || person.leftAt !== null) continue;
    if (person.heldUntil > nowMs && !(nearIds && nearIds.has(person.id))) continue; // stood here by the page a moment ago; the server has not caught up
    person.leftAt = nowMs;
  }
}

// The handover into reach (#5782): the near ring now draws this person at `at`. Their far figure, if one is drawn, shrinks away at once,
// under the fog the near avatar arrives through, so the person is never drawn twice. Where the figure stands close to the avatar
// (the far ring's place for someone is a few seconds old) it walks there as it goes; from farther off it shrinks where it stands,
// because a figure crossing a long way in under a second would be the jump this is here to prevent.
export const FAR_HANDOVER_WALK_M = 12;
export function handFarPersonOver(state, id, at, nowMs) {
  const person = state.people.get(id);
  if (!person || person.leftAt !== null) return false;
  const here = positionOf(person, nowMs);
  const close = Number.isFinite(at?.x) && Number.isFinite(at?.y) && Math.hypot(at.x - here.x, at.y - here.y) <= FAR_HANDOVER_WALK_M;
  person.fromX = here.x; person.fromY = here.y; person.fromZ = here.z;
  person.toX = close ? at.x : here.x; person.toY = close ? at.y : here.y; person.toZ = close && Number.isFinite(at.z) ? at.z : here.z;
  person.fromAt = nowMs;
  person.toAt = nowMs + FAR_BLEND_MS;
  person.heldUntil = 0;
  person.leftAt = nowMs;
  return true;
}

// The handover out of reach (#5782): someone the near ring drew has walked out of it. A far figure grows in where they were last seen,
// as their avatar goes into its fog, and is kept until the server's far list names them (or FAR_SEED_HOLD_MS has passed without it).
// Someone already drawn from far off is left as they are. `person` is { id, x, y, z, heading, look }.
export function seedFarPerson(state, person, nowMs) {
  if (!person || typeof person.id !== 'string' || !Number.isFinite(person.x) || !Number.isFinite(person.y)) return false;
  const known = state.people.get(person.id);
  if (known && known.leftAt === null) return false;
  if (!known && state.people.size >= FAR_PEOPLE_CAP) return false;
  const z = Number.isFinite(person.z) ? person.z : 0;
  const was = known ? sizeOf(known, nowMs) : 0; // one still shrinking away from an earlier handover grows back from the size it has
  state.people.set(person.id, {
    id: person.id, fromX: person.x, fromY: person.y, fromZ: z, toX: person.x, toY: person.y, toZ: z,
    heading: Number.isFinite(person.heading) ? person.heading : 0, look: farLookOf(person.look),
    toAt: nowMs, fromAt: nowMs, appearedAt: nowMs - was * FAR_BLEND_MS, leftAt: null, heldUntil: nowMs + FAR_SEED_HOLD_MS,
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
  const grown = Math.min(1, Math.max(0, (nowMs - person.appearedAt) / FAR_BLEND_MS));
  if (person.leftAt === null) return grown;
  const shrunk = Math.min(1, Math.max(0, (nowMs - person.leftAt) / FAR_BLEND_MS));
  return Math.min(grown, 1 - shrunk);
}

// What to draw now: [{ id, x, y, z, heading, size, look }] (`look`: 'assistant', 'own', or null for the default body). A person who has finished leaving is forgotten.
export function farPeopleToDraw(state, nowMs) {
  const out = [];
  for (const [id, person] of state.people) {
    if (person.leftAt !== null && nowMs - person.leftAt >= FAR_BLEND_MS) { state.people.delete(id); continue; }
    const where = positionOf(person, nowMs);
    out.push({ id, x: where.x, y: where.y, z: where.z, heading: person.heading, size: sizeOf(person, nowMs), look: person.look });
  }
  return out;
}
