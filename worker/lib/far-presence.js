// #5782: other people drawn from far off. The near ring (worker/lib/social.js nearbyAvatarsFor) answers for the caller's own area and
// costs about 8 rows read a person a call; this is the far ring beyond it: position and heading only, no chat, voice, crowding or tap.
//
// One snapshot of every live, grounded position on the site is built from one indexed read and kept in the edge cache for a few
// seconds, shared by everyone, so the database is asked about once per TTL for the whole site rather than once per person. Each
// caller's own list is cut from it in memory: nearest first, capped, never the caller, anyone either side of a block, or anyone in
// the caller's own near ring. A far person is named by a short-lived hash (per UTC day), their position is rounded to a metre,
// and a person who is flying is not in the snapshot at all, as in the near ring (docs/SPEC.md: flying avatars are invisible).
// An assistant on shift is in the snapshot too, at the spot the server gives her (she reports none of her own).
// Each person also carries one word about how they are drawn from far off (`look`): 'assistant' for an assistant on shift, 'own' for
// someone wearing an avatar of their own, nothing for the default body. It is so the far figure wears what the near body wears and a
// person does not change colour as they come near; which avatar it is, is not said (the near ring says that, to those in reach).
import { userNotSuspendedSql } from './auth.js';
import { presenceReadAreaIds, PRESENCE_NEAR_REACH_M } from '../../shared/presence-area.js';
import { onShiftAssistantRows } from './assistant-shift.js';
import { avatarOrientationFromMetadataJson } from './avatar-orientation.js';

export const FAR_SNAPSHOT_TTL_S = 8;
export const FAR_SNAPSHOT_FRESH_MS = 12_000; // a row older than this is not a person standing there any more
// No index on updated_at: it would add a row written to every position report (#5674), and the table holds only the last five
// minutes of people (pruneStaleAvatarPresence), so the read is of whoever was recently on, not of every account.
export const FAR_SNAPSHOT_ROW_LIMIT = 2000; // today's site is a handful of people; says when it must change (a per-region snapshot)
export const FAR_RING_CAP = 40;
export const FAR_REACH_M = 600;
export const SNAPSHOT_KEY = 'https://far-presence.cache.invalid/snapshot'; // exported for tests, which turn the snapshot over by hand

// #5782: the near ring also draws whoever stands this near in another area (shared/presence-area.js says why 48 m).
export const NEAR_REACH_M = PRESENCE_NEAR_REACH_M;
export const NEAR_REACH_CAP = 12; // at most this many people from other areas join the near ring, nearest first; the rest stay far figures

export const FAR_LOOK_ASSISTANT = 'assistant';
export const FAR_LOOK_OWN = 'own';

// Rows are [userId, areaId, x, y, z, heading, look, figure]; `look` is null for the default body; `figure` (#5782) is { url, orientation } for a worn avatar
// that has a stored far figure, else null (a snapshot cached before it existed has no eighth element, which reads as null). A snapshot cached before the look existed has
// six-element rows, which read as the default body until it expires a few seconds later.
export async function buildFarSnapshot(db, nowMs = Date.now()) {
  const freshAfter = new Date(nowMs - FAR_SNAPSHOT_FRESH_MS).toISOString();
  // `own_avatar`: the person has an avatar of their own equipped that can be drawn (the same test the near ring makes before it draws
  // one: a template that still exists and has a model). One indexed look at the person's builder row, and one more row only for someone
  // who wears one. A worn avatar whose seller has since been suspended is drawn as the default body by the near ring and as "their own"
  // here; that one mismatch is left, a third read for every person on every snapshot is not worth it.
  // #5782 (leaf c): and, for a worn avatar that has a stored far figure (model_far_url, made at its upload or by the backfill), that file's
  // address and the seller's turn, so the page can draw the figure of the avatar itself and not a neutral one. Two scalar reads on the
  // person's builder row beside `own_avatar`, no join, so a person is never counted twice.
  const wornAvatar = `FROM builders b JOIN catalog_templates t ON t.template_id = b.equipped_avatar_template_id
        WHERE b.user_id = avatar_presence.user_id AND t.model_url IS NOT NULL`;
  const { results } = await db.prepare(`
    SELECT user_id, landlet_id, x, y, z, heading,
      EXISTS (SELECT 1 ${wornAvatar}) AS own_avatar,
      (SELECT t.model_far_url ${wornAvatar} LIMIT 1) AS figure_url,
      (SELECT t.metadata_json ${wornAvatar} LIMIT 1) AS figure_metadata
    FROM avatar_presence
    WHERE updated_at >= ? AND flying = 0 AND ${userNotSuspendedSql('avatar_presence.user_id')}
    ORDER BY updated_at DESC LIMIT ${FAR_SNAPSHOT_ROW_LIMIT}
  `).bind(freshAfter).all();
  const rows = results.map((row) => [
    row.user_id, row.landlet_id, row.x, row.y, row.z, row.heading, row.own_avatar ? FAR_LOOK_OWN : null,
    row.own_avatar && row.figure_url ? { url: row.figure_url, orientation: avatarOrientationFromMetadataJson(row.figure_metadata) } : null,
  ]);
  // The assistants on shift stand where the server places them and report no position of their own (worker/lib/assistant-shift.js), so
  // the read above never holds them: the owner could see Juniper only from the lándlet she stands on. Each one on shift is added at her
  // spot, once per snapshot for the whole site (two small reads, and none while nobody is on shift). A failure here costs only the
  // assistants: the people are still drawn.
  let assistants = [];
  try {
    assistants = await onShiftAssistantRows(db);
  } catch (error) {
    console.error('far presence: the assistants on shift were not read', error?.message || error);
  }
  // An assistant wears her shirt whatever body is under it (src/shop/assistantAvatar.js), so that is her look from far off too, also if
  // her account ever reported a position of its own.
  const onShift = new Set(assistants.map((row) => row.user_id));
  for (const row of rows) { if (onShift.has(row[0])) row[6] = FAR_LOOK_ASSISTANT; }
  const reported = new Set(rows.map((row) => row[0]));
  for (const row of assistants) {
    if (!reported.has(row.user_id)) rows.push([row.user_id, row.landlet_id, row.x, row.y, row.z, row.heading, FAR_LOOK_ASSISTANT]);
  }
  return rows;
}

export async function farSnapshot(db, { cache = globalThis.caches?.default, nowMs = Date.now() } = {}) {
  const key = new Request(SNAPSHOT_KEY);
  let cached = null;
  try { cached = cache ? await cache.match(key) : null; } catch { cached = null; }
  const rows = cached ? await cached.json().catch(() => null) : null;
  if (Array.isArray(rows)) return rows;
  const built = await buildFarSnapshot(db, nowMs);
  if (cache) {
    const response = new Response(JSON.stringify(built), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${FAR_SNAPSHOT_TTL_S}` } });
    try { await cache.put(key, response); } catch { /* an unavailable cache only costs the next caller a query */ }
  }
  return built;
}

// Every account either side of a block with the caller (the same either-way rule as the near ring: a block is silent).
export async function blockedWith(db, userId) {
  const { results } = await db.prepare(
    'SELECT blocker_user_id, blocked_user_id FROM user_blocks WHERE blocker_user_id = ?1 OR blocked_user_id = ?1',
  ).bind(userId).all();
  return new Set(results.map((row) => (row.blocker_user_id === userId ? row.blocked_user_id : row.blocker_user_id)));
}

async function dailyId(userId, day) {
  const bytes = new TextEncoder().encode(`far:${day}:${userId}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest.slice(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
}

// The same id for a person the near ring names (worker/lib/social.js), so the page can tell that the far figure it draws and the
// avatar that has just come into reach are one person, and hand one over to the other without drawing both or neither. It says
// nothing new to the caller: the near ring already names the account. Kept per isolate for the day, so a poll of the near ring does
// not hash the same few accounts every second.
const nearIds = new Map();
const NEAR_IDS_KEPT = 500;
export async function farIdFor(userId, nowMs = Date.now()) {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const key = `${day}:${userId}`;
  let id = nearIds.get(key);
  if (!id) {
    id = await dailyId(userId, day);
    if (nearIds.size >= NEAR_IDS_KEPT) nearIds.clear();
    nearIds.set(key, id);
  }
  return id;
}

// Who, in the snapshot, stands within reach of the caller: the people the near ring draws wherever they stand, their own area or
// another. Their account ids, nearest first, capped; cut from the same snapshot the far ring is cut from and by the one rule, so a
// person is named by one ring or the other. Someone the snapshot still has in the caller's own area is here too: the snapshot is a few
// seconds old, and a person who has just stepped onto the next lándlet must not drop out of the near ring until it turns over.
// Never an assistant (the near ring places her itself, from her shift) or the caller. Blocks are applied where the near ring reads the
// people themselves, so this needs no read of its own.
export function reachUserIds(rows, self, { reachM = NEAR_REACH_M, cap = NEAR_REACH_CAP } = {}) {
  if (!Array.isArray(rows) || !Number.isFinite(self?.x) || !Number.isFinite(self?.y)) return [];
  const reachSq = reachM * reachM;
  const inReach = [];
  for (const [userId, , x, y, , , look] of rows) {
    if (userId === self.userId || look === FAR_LOOK_ASSISTANT) continue;
    const distSq = (x - self.x) ** 2 + (y - self.y) ** 2;
    if (distSq <= reachSq) inReach.push({ userId, distSq });
  }
  inReach.sort((a, b) => a.distSq - b.distSq);
  return inReach.slice(0, cap).map((p) => p.userId);
}

// The caller's far ring: [{ id, x, y, z, heading[, look] }], nearest first. `self` is { userId, areaId, x, y }, from the caller's own report.
export async function farRingFor(rows, self, blocked, { nowMs = Date.now(), cap = FAR_RING_CAP, reachM = FAR_REACH_M } = {}) {
  const ownAreas = new Set(presenceReadAreaIds(self.areaId));
  const reachSq = reachM * reachM;
  // #5782: whoever the near ring draws from another area (reachUserIds), and an assistant standing that close (the near ring places
  // her), is not a far figure as well.
  const takenByNear = new Set(reachUserIds(rows, self));
  const nearReachSq = NEAR_REACH_M * NEAR_REACH_M;
  const near = [];
  for (const [userId, areaId, x, y, z, heading, look, figure] of rows) {
    if (userId === self.userId || blocked.has(userId) || ownAreas.has(areaId) || takenByNear.has(userId)) continue;
    const dx = x - self.x;
    const dy = y - self.y;
    const distSq = dx * dx + dy * dy;
    if (distSq > reachSq) continue;
    if (look === FAR_LOOK_ASSISTANT && distSq <= nearReachSq) continue;
    near.push({ userId, distSq, x, y, z, heading, look, figure });
  }
  near.sort((a, b) => a.distSq - b.distSq);
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return Promise.all(near.slice(0, cap).map(async (p) => ({
    id: await dailyId(p.userId, day),
    x: Math.round(p.x),
    y: Math.round(p.y),
    z: Math.round(p.z * 10) / 10,
    heading: p.heading === null || p.heading === undefined ? null : Math.round(p.heading * 100) / 100,
    ...(p.look === FAR_LOOK_ASSISTANT || p.look === FAR_LOOK_OWN ? { look: p.look } : {}),
    // #5782: the file of the figure of the avatar they wear, only when they wear one that has one; says which avatar, which the near ring says to anyone in reach.
    ...(p.look === FAR_LOOK_OWN && p.figure?.url ? { figure: { url: p.figure.url, ...(p.figure.orientation ? { orientation: p.figure.orientation } : {}) } } : {}),
  })));
}

export async function farAvatarsFor(db, self) {
  const [rows, blocked] = await Promise.all([farSnapshot(db), blockedWith(db, self.userId)]);
  return farRingFor(rows, self, blocked);
}
