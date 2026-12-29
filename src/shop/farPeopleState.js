// #5782: the far ring of other people (worker/lib/far-presence.js), as the page keeps it. Pure: no scene here, so the motion and the
// blend are tested on their own. A person the server names is eased from where they were to where they now stand over the gap
// between answers, grows in from nothing when they first appear and shrinks away when they leave the ring (a blend, never a pop,
// as for a change of model version, #5251), and the list is capped at what the server caps it at.
import { farLookOf } from './farPeopleLook.js';

export const FAR_ASK_INTERVAL_MS = 5000; // how often a report also asks for the far ring
export const FAR_BLEND_MS = 700; // how long a person takes to grow in or shrink out
export const FAR_PEOPLE_CAP = 40; // the server's cap; the page never draws more

export function createFarPeopleState() {
  return { people: new Map() };
}

export function farAskDue(lastAskAt, nowMs) {
  return lastAskAt === null || nowMs - lastAskAt >= FAR_ASK_INTERVAL_MS;
}

// `list` is the server's `far` array. Someone already known is eased on from where they are drawn now; someone new starts at their
// place with no size; someone missing starts to leave.
export function applyFarList(state, list, nowMs) {
  const seen = new Set();
  for (const p of list.slice(0, FAR_PEOPLE_CAP)) {
    if (!p || typeof p.id !== 'string' || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    seen.add(p.id);
    const z = Number.isFinite(p.z) ? p.z : 0;
    const heading = Number.isFinite(p.heading) ? p.heading : 0;
    const known = state.people.get(p.id);
    if (!known) {
      state.people.set(p.id, { id: p.id, fromX: p.x, fromY: p.y, fromZ: z, toX: p.x, toY: p.y, toZ: z, heading, look: farLookOf(p.look), toAt: nowMs, fromAt: nowMs, appearedAt: nowMs, leftAt: null });
    } else {
      const here = positionOf(known, nowMs);
      known.fromX = here.x; known.fromY = here.y; known.fromZ = here.z;
      known.toX = p.x; known.toY = p.y; known.toZ = z;
      known.fromAt = nowMs;
      known.toAt = nowMs + FAR_ASK_INTERVAL_MS;
      known.heading = heading;
      known.look = farLookOf(p.look); // what they wear can change while they are in the ring
      if (known.leftAt !== null) { const was = sizeOf(known, nowMs); known.leftAt = null; known.appearedAt = nowMs - was * FAR_BLEND_MS; }
    }
  }
  for (const person of state.people.values()) {
    if (!seen.has(person.id) && person.leftAt === null) person.leftAt = nowMs;
  }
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
