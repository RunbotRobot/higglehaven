// #2537: presence/friendships/direct-messages/notifications -- the
// "social" domain (docs/SPEC.md §6: friend requests, social map, presence).
// Extracted verbatim from worker/index.js, zero behavior change.
//
// handleNotifications lives here rather than in worker/lib/notifications.js:
// that module is a shared low-level helper layer (notificationStatement/
// fireNotification/fireNotifications) imported from well outside the social
// domain -- auctions, disputes, admin actions all fire notifications through
// it. Bolting the full /api/notifications route handler (with its own
// auth/rate-limit/validation imports) onto that file would couple a
// cross-cutting helper module to one caller's route-handling needs. Every
// other extracted route-handler domain (builder-profile.js, auth-routes.js)
// keeps its own handlers in its own module and imports the shared low-level
// helpers it needs, rather than growing them in place -- handleNotifications
// follows that same precedent, as a fourth "my own social stuff" endpoint
// alongside presence/friendships/direct-messages, all reachable only by the
// session's own builder.
import { avatarOrientationFromMetadataJson } from './avatar-orientation.js'; // #5841
import { farAvatarsFor, farIdFor, farSnapshot, reachUserIds, NEAR_REACH_M } from './far-presence.js';
import { json, HttpError } from './http.js';
import {
  readJson, stringValue, finiteNumber, queryLimit, decodeCursor, encodeCursor,
} from './validation.js';
import { checkRateLimit, checkPollRateLimit, pollRateLimitStatement, pollRateLimitRefusal } from './rate-limit.js';
import {
  requireCurrentUser, assertOwner, requireSessionBuilder, suspendedSellerTemplateIds,
  userIdForBuilder, builderIdForUser, builderIdsForUsers, RESOLVER_CHUNK_SIZE,
  notBlockedBySql, notBlockedByUserSql,
  notBlockedEitherWayByUserSql, userNotSuspendedSql, userBlockExistsBetween,
} from './auth.js';
import { fireNotification } from './notifications.js';
import { getOrCreateBuilderForUser } from './builder-profile.js';
import { assertNotFleetAccount } from './fleet.js';
import { isAssistantUsername } from './fleet-agents.js';
import { onShiftAssistantRows } from './assistant-shift.js';
import { isPresenceCellId, presenceReadAreaIds } from '../../shared/presence-area.js'; // #5500

// #3145: blocks key on user_id and friendships now do too, so the friendship
// paths check blocks directly on user ids.
async function userBlocks(db, blockerUserId, blockedUserId) {
  const row = await db.prepare('SELECT 1 AS hit FROM user_blocks WHERE blocker_user_id = ? AND blocked_user_id = ?')
    .bind(blockerUserId, blockedUserId).first();
  return !!row;
}
// requireLandlet/assertReferenceExists/labelsByBuilderId
// all stay in worker/index.js -- each is shared
// well outside the social domain, or, for labelsByBuilderId,
// is also needed by exportSocialSection
// (handleExportData), which itself stays in worker/index.js. See each
// symbol's own comment there for why it can't move here instead. This is
// the same intentional, safe circular import worker/lib/builder-profile.js
// and worker/lib/auth-routes.js already establish -- safe because every
// cross-reference below is read only inside an async handler function at
// request time, never at module evaluation time.
//
// requireSessionBuilder itself now lives in ./auth.js (moved there by
// #2543 after this module was first written -- see worker/lib/
// reputation.js's own comment for the same note) and is imported directly
// from there above, not re-imported back from index.js.
import {
  requireLandlet, assertReferenceExists,
  labelsByBuilderId,
} from '../index.js';

// Builder-facing notifications (see notifyBuildersOfDimensionChange) — a
// plain read-and-acknowledge list, not a full inbox: cursor-paginated
// (#320, see GET below); #3280 adds a per-notification DELETE at the owner's
// request (the earlier "no DELETE, a read notification is still useful
// history" call is superseded).
// #984: the mark-read (PATCH) and mark-all-read (POST) branches below had
// no checkRateLimit call at all, unlike this file's other authenticated
// mutation resources (BUNDLE_MUTATE_RATE_LIMIT_MAX #892,
// FRIENDSHIP_MUTATE_RATE_LIMIT_MAX #899) — each is a real, uncached D1
// write with no cap on how often a builder can fire it against their own
// account.
const NOTIFICATION_MUTATE_RATE_LIMIT_MAX = 20;

export async function handleNotifications(request, db, route, url) {
  // Ahead of the generic list GET below (same "specific path before generic
  // CRUD" ordering handleBuilders' own GET /me uses) — the list itself is
  // capped at 100 rows (no pagination, matching this file's other
  // uncapped-in-practice lists like bundles/purchases), so its own length
  // can't answer "how many are unread" once a builder has more than that —
  // found via backlog audit: a popular auction alone can generate 100+ bid
  // notifications for its seller, at which point the unread badge
  // (refreshNotificationsBadge in src/main.js) was silently undercounting
  // by reading the capped list's own .length. A dedicated COUNT query has
  // no such cap.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'unread-count') {
    const sessionBuilder = await requireSessionBuilder(request, db);
    const count = await db.prepare(`
      SELECT COUNT(*) AS count FROM notifications WHERE builder_id = ? AND read_at IS NULL
    `).bind(sessionBuilder.builder_id).first();
    return json({ count: count.count });
  }

  if (request.method === 'GET' && route.length === 1) {
    const sessionBuilder = await requireSessionBuilder(request, db);
    const builderIdParam = url.searchParams.get('builderId');
    const builderId = builderIdParam === null ? sessionBuilder.builder_id : stringValue(builderIdParam, 'builderId');
    assertOwner(builderId, sessionBuilder.builder_id, 'Not your notifications');
    const unreadOnlyParam = url.searchParams.get('unreadOnly');
    const limit = queryLimit(url.searchParams.get('limit'), 100);
    const cursor = decodeCursor(url.searchParams.get('cursor'));
    const conditions = ['builder_id = ?'];
    const bindings = [builderId];
    if (unreadOnlyParam === 'true') conditions.push('read_at IS NULL');
    // Newest-first (unlike this file's other cursor-paginated lists, all
    // ascending) — "older than the last row already seen" is the opposite
    // comparison, and DESC on both the primary and tiebreak columns keeps
    // one consistent page order across cursor pages, same as those.
    if (cursor) {
      conditions.push('(created_at < ? OR (created_at = ? AND notification_id < ?))');
      bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    const { results } = await db.prepare(`
      SELECT * FROM notifications WHERE ${conditions.join(' AND ')}
      ORDER BY created_at DESC, notification_id DESC LIMIT ?
    `).bind(...bindings, limit + 1).all();
    const hasMore = results.length > limit;
    const page = results.slice(0, limit);
    const last = page.at(-1);
    return json({
      notifications: page.map(notificationFromRow),
      nextCursor: hasMore ? encodeCursor(last.created_at, last.notification_id) : null,
    });
  }

  // #3280 (owner request: delete a notification, not only mark it read). A
  // notification is the user's own copy of a message and nothing else depends
  // on it, so the row is removed rather than flagged. Same owner check and
  // rate limit as the mark-read PATCH below. The DELETE itself is also scoped
  // to the owner's builder_id, so a concurrent profile reset can't delete
  // someone else's row.
  if (request.method === 'DELETE' && route.length === 2) {
    const existing = await db.prepare('SELECT builder_id FROM notifications WHERE notification_id = ?').bind(route[1]).first();
    if (!existing) return json({ error: 'Notification not found' }, 404);
    const sessionBuilder = await requireSessionBuilder(request, db);
    assertOwner(existing.builder_id, sessionBuilder.builder_id, 'Not your notification');
    await checkRateLimit(db, `notification-mutate:${sessionBuilder.builder_id}`, NOTIFICATION_MUTATE_RATE_LIMIT_MAX);
    await db.prepare('DELETE FROM notifications WHERE notification_id = ? AND builder_id = ?')
      .bind(route[1], sessionBuilder.builder_id).run();
    return json({ ok: true });
  }

  if ((request.method === 'PUT' || request.method === 'PATCH') && route.length === 2) {
    const existing = await db.prepare('SELECT * FROM notifications WHERE notification_id = ?').bind(route[1]).first();
    if (!existing) return json({ error: 'Notification not found' }, 404);
    const sessionBuilder = await requireSessionBuilder(request, db);
    assertOwner(existing.builder_id, sessionBuilder.builder_id, 'Not your notification');
    await checkRateLimit(db, `notification-mutate:${sessionBuilder.builder_id}`, NOTIFICATION_MUTATE_RATE_LIMIT_MAX);
    const input = await readJson(request);
    if (input.read === true) {
      // #2509: guarded on read_at IS NULL, matching every sibling mark-read
      // write (mark-all-read just below, direct-message mark-read, the
      // sold-out-marker dismiss) -- without it, a second PATCH (e.g. a fast
      // double-tap/Enter-plus-click before the first request's response
      // clears the click handler) re-stamps read_at to a later time than
      // when the user actually first read it.
      await db.prepare(`
        UPDATE notifications SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE notification_id = ? AND read_at IS NULL
      `).bind(route[1]).run();
    }
    const updated = await db.prepare('SELECT * FROM notifications WHERE notification_id = ?').bind(route[1]).first();
    // #2334: not found here means a concurrent self-delete cascade-deleted
    // this notification between the existence check above and here (three
    // awaits apart) -- a genuine 404, same shape handleFriendships' own
    // PATCH/accept branch already guards against, not a fabricated 200 or
    // an uncaught notificationFromRow(undefined) crash.
    if (!updated) return json({ error: 'Notification not found' }, 404);
    return json({ notification: notificationFromRow(updated) });
  }

  if (request.method === 'POST' && route.length === 2 && route[1] === 'mark-all-read') {
    // builderId always comes from the session now, never the request body —
    // marking someone else's notifications read isn't a feature.
    const sessionBuilder = await requireSessionBuilder(request, db);
    const builderId = sessionBuilder.builder_id;
    await checkRateLimit(db, `notification-mutate:${builderId}`, NOTIFICATION_MUTATE_RATE_LIMIT_MAX);
    await db.prepare(`
      UPDATE notifications SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE builder_id = ? AND read_at IS NULL
    `).bind(builderId).run();
    return json({ ok: true });
  }

  // #3280: "clear all read" -- removes every notification the caller has
  // already read (unread ones are never touched, so nothing the person has not
  // seen can disappear). builderId comes from the session, same as
  // mark-all-read above; one rate-limit hit however many rows go. Reports how
  // many were removed so the client can say so.
  if (request.method === 'POST' && route.length === 2 && route[1] === 'clear-read') {
    const sessionBuilder = await requireSessionBuilder(request, db);
    await checkRateLimit(db, `notification-mutate:${sessionBuilder.builder_id}`, NOTIFICATION_MUTATE_RATE_LIMIT_MAX);
    const result = await db.prepare('DELETE FROM notifications WHERE builder_id = ? AND read_at IS NOT NULL')
      .bind(sessionBuilder.builder_id).run();
    return json({ ok: true, deleted: result.meta?.changes ?? 0 });
  }

  return json({ error: 'Not found' }, 404);
}

// Exported for worker/index.js's own exportSocialSection (handleExportData)
// -- see that function's own call site for why it stays there.
export function notificationFromRow(row) {
  return {
    notificationId: row.notification_id,
    builderId: row.builder_id,
    message: row.message,
    templateId: row.template_id,
    kind: row.kind ?? null, // #4498: where a tap on the notice goes; null opens nothing
    refId: row.ref_id ?? null, // #5601: which one a tap opens (an order thread's id for kind 'order-thread'); null when there is nothing to name
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

// #1099 (sub-issue of #1095, the multiplayer-presence tracking issue):
// returns other builders' last-reported avatar_presence rows, scoped to a
// single landlet/region at a time -- never the whole world's positions in
// one response, both for payload size and so a shopper elsewhere isn't
// visibly tracking someone's live position for no reason. Pairs with
// #1098's POST endpoint, which is the only writer of this table.
//
// A row older than this is treated as "not actually present" rather than
// a genuinely live position -- #1098's own POST endpoint rate-limits a
// given builder to roughly one write per 1-2s, so a few missed reports
// (a dropped request, brief network hiccup) shouldn't make them flicker
// out, but a builder who closed the tab or lost connectivity entirely
// should disappear within a handful of seconds, not linger indefinitely.
// The fuller version of this (actually deleting long-stale rows, not just
// filtering them at read time) is #1101's own scope.
const PRESENCE_STALE_AFTER_MS = 10_000;

// #1438: every other list-shaped GET in this file caps its row count (either
// real pagination, or a flat LIMIT 200 for a "snapshot, not something to
// paginate through" resource like sign_posts/calendar_events/seller_feedback
// above) -- this one was missed. A landlet with many concurrent visitors at
// once would otherwise return every one of them in a single response, and
// the client spawns a real avatar mesh group per entry on every poll tick.
const PRESENCE_NEARBY_LIMIT = 200;

// #1098 (sub-issue of #1095, multiplayer presence): a 15-minute window is
// this file's one shared RATE_LIMIT_WINDOW_MS (defined further below), so a
// literal cap here is picked to approximate the issue's own "~1 write per
// 1-2s" sustained target over that window, not a true per-second throttle —
// a burst can still spend the whole budget faster, same tradeoff every
// other checkRateLimit call in this file already accepts.
// #4542: was 600, below what the shop itself sends: the nearby read every
// 1000 ms is 900 a window and the voice poll every 1200 ms is 750, so a
// person who stayed in the world about ten minutes was refused by their own
// client (which swallows the 429 and shows nothing). 1500 leaves room over
// the busiest poll (900) for a reconnect or a second tab. Counted in one row
// (checkPollRateLimit), so the larger number costs nothing to check.
const PRESENCE_REPORT_RATE_LIMIT_MAX = 1500;

// #1767: the "who's nearby" GET below had no rate limit at all, unlike its
// own POST sibling above and every other poll-while-something-is-live GET
// in this file (DIDIT_STATUS_RATE_LIMIT_MAX, VIDEO_GENERATION_STATUS_RATE_LIMIT_MAX).
// The client polls this at the same ~1/s cadence as its own presence
// report (SHOP_PRESENCE_POLL_INTERVAL_MS in src/main.js), so it shares
// PRESENCE_REPORT_RATE_LIMIT_MAX's own budget rather than the slower
// ~120/window peers, which poll a much less frequent async job status.
const PRESENCE_NEARBY_RATE_LIMIT_MAX = PRESENCE_REPORT_RATE_LIMIT_MAX;

// #2779 (sub-issue of #2777): extracted out of the GET branch below so the
// new nearby-chat endpoint further down this file can reuse the exact same
// "what landlet is the caller actually in right now" derivation -- #2269's
// own anti-spoof reasoning (never trust a client-supplied landletId; always
// derive it from the caller's own last-reported, not-yet-stale
// avatar_presence row) applies just as much to scoping a chat message as it
// does to scoping a presence read. null means "nowhere recent enough" —
// no nearby anything, presence or chat alike.
// #3147: avatar_presence is keyed on the account, so this takes a user id (null
// when the caller named someone who does not resolve: nowhere, same as stale).
async function callersCurrentLandletId(db, userId) {
  if (!userId) return null;
  const ownPresence = await db.prepare('SELECT landlet_id, updated_at FROM avatar_presence WHERE user_id = ?')
    .bind(userId).first();
  return currentLandletIdFromRow(ownPresence);
}

// #3464: the staleness rule on its own, so a caller that already read the row
// (inside a batch) applies the same rule instead of copying it.
function currentLandletIdFromRow(ownPresence) {
  const staleBefore = new Date(Date.now() - PRESENCE_STALE_AFTER_MS).toISOString();
  return ownPresence && ownPresence.updated_at >= staleBefore ? ownPresence.landlet_id : null;
}

// Who is near the caller, as GET /api/presence answers it. #5676: its own function, because a report that asks
// (`"nearby": true` on the POST below) answers with the same list from the same code. `landletId` is always the caller's own
// last-reported area, never something a client names (#2269).
// #5782: `at` is where the caller last reported standing ({ x, y }, from their own row, never from the request). With it the answer
// also holds whoever stands within NEAR_REACH_M of the caller in another area: someone on the next lándlet a few metres away is a
// person to draw, not a far figure. Who that is comes from the far ring's shared snapshot (no row read; a person who has just come
// within reach is found when the snapshot next turns over, a few seconds at most), and only those the caller's own area did not
// already answer for are then read, fresh: nothing more is read while nobody stands near in another area.
async function nearbyAvatarsFor(db, sessionBuilder, landletId, at = null) {
  const staleBefore = new Date(Date.now() - PRESENCE_STALE_AFTER_MS).toISOString();
  const here = at && Number.isFinite(at.x) && Number.isFinite(at.y) ? at : null;
  const reachCandidates = async () => {
    if (!here) return [];
    try {
      return reachUserIds(await farSnapshot(db), { userId: sessionBuilder.user_id, areaId: landletId, x: here.x, y: here.y });
    } catch (error) {
      console.error('presence: the people within reach were not read', error?.message || error); // the caller's own area is still answered
      return [];
    }
  };
  // #5500: on open ground the read covers the cell and its eight neighbours, so two people either side of a cell edge see each other.
  const readAreaIds = presenceReadAreaIds(landletId);
  // #3147: presence is stored against the account; the wire still names
  // each person by their CURRENT builder profile, so the join supplies it
  // (and a person with no builder profile right now has nothing to render,
  // which is what the old ON DELETE CASCADE on a profile reset did too).
  // #3464: the on-shift assistants are read alongside this query, not after
  // it (their lookup never needed these rows, only the exclusion below does,
  // and that is applied here in memory), so the two D1 round trips overlap.
  const [{ results: ownAreaRows }, onShift, reachIds] = await Promise.all([
    db.prepare(`
      SELECT avatar_presence.*, builders.builder_id AS builder_id,
        users.is_fleet AS is_fleet, users.username AS fleet_username
      FROM avatar_presence
      JOIN builders ON builders.user_id = avatar_presence.user_id
      JOIN users ON users.user_id = avatar_presence.user_id
      WHERE avatar_presence.landlet_id IN (${readAreaIds.map(() => '?').join(',')}) AND avatar_presence.user_id != ? AND avatar_presence.updated_at >= ?
        AND ${notBlockedEitherWayByUserSql('?', 'avatar_presence.user_id')}
      ORDER BY avatar_presence.updated_at DESC LIMIT ${PRESENCE_NEARBY_LIMIT}
    `).bind(...readAreaIds, sessionBuilder.user_id, staleBefore, sessionBuilder.user_id).all(),
    onShiftAssistantRows(db, [sessionBuilder.user_id]),
    reachCandidates(),
  ]);
  // The caller's own area first; then anyone within reach whom that read did not hold: someone in another area, or someone who has
  // just stepped out of this one.
  const inOwnArea = new Set(ownAreaRows.map((row) => row.user_id));
  const elsewhere = reachIds.filter((userId) => !inOwnArea.has(userId));
  const inReach = elsewhere.length === 0 ? [] : (await db.prepare(`
    SELECT avatar_presence.*, builders.builder_id AS builder_id,
      users.is_fleet AS is_fleet, users.username AS fleet_username
    FROM avatar_presence
    JOIN builders ON builders.user_id = avatar_presence.user_id
    JOIN users ON users.user_id = avatar_presence.user_id
    WHERE avatar_presence.user_id IN (${elsewhere.map(() => '?').join(',')}) AND avatar_presence.user_id != ? AND avatar_presence.updated_at >= ?
      AND ${notBlockedEitherWayByUserSql('?', 'avatar_presence.user_id')}
  `).bind(...elsewhere, sessionBuilder.user_id, staleBefore, sessionBuilder.user_id).all()).results;
  // Who is within reach was cut from a snapshot a few seconds old, and the rows just read are fresh: someone the snapshot has
  // standing close by may have gone since (a teleport to a friend, Go to last location, a flight that landed far off). They are
  // named only if they are still within reach where they stand NOW. Without this a friend who had gone 10,000 m away was still
  // in the near list, at their new place, until the snapshot turned over, and the page drew their avatar sliding off across the world.
  const reachSq = NEAR_REACH_M * NEAR_REACH_M;
  const stillInReach = inReach.filter((row) => here && (row.x - here.x) ** 2 + (row.y - here.y) ** 2 <= reachSq);
  const results = [...ownAreaRows, ...stillInReach];
  // An assistant on shift is placed by the server: on the lándlet that is her spot, as before, and now also for a caller who stands
  // within reach of her in another area.
  const shiftCandidates = onShift.filter((row) => row.landlet_id === landletId
    || (here && (row.x - here.x) ** 2 + (row.y - here.y) ** 2 <= reachSq));
  // #2043: docs/SPEC.md's "Flying avatars are invisible to other users" --
  // the client is the one actually hiding the mesh, but a flying avatar's
  // position is still withheld here too, not just left to the renderer's
  // own discretion to respect. Never withhold the caller's own row from
  // themselves (irrelevant here, this query already excludes user_id =
  // self) or from GET .../me (that endpoint is "where was I," unaffected).
  // #3449: assistants on shift stand on public land and report no position of
  // their own; the server places them (assistant-shift.js).
  const reportedIds = new Set(results.map((row) => row.user_id));
  const shiftRows = shiftCandidates.filter((row) => !reportedIds.has(row.user_id));
  const visible = [...results, ...shiftRows].filter((row) => !row.flying);
  const visibleIds = visible.map((row) => row.builder_id);
  const [equipped, animations] = await Promise.all([
    equippedAvatarsByBuilder(db, visibleIds),
    equippedAnimationsByBuilder(db, visibleIds),
  ]);
  // #5782: each person also carries the id the far ring gives them, so the page hands a far figure over to the avatar that has come
  // into reach (and back) and never draws the same person twice.
  const farIds = await Promise.all(visible.map((row) => farIdFor(row.user_id)));
  return visible.map((row, index) => ({ ...avatarPresenceFromRow(row), farId: farIds[index], equippedAvatar: equipped.get(row.builder_id) ?? null, equippedAnimation: animations.get(row.builder_id) ?? null }));
}

// #3597 piece 3 (AGENTS.md, "The fleet has a lándlet of its own in the live world and may use it
// freely; it is never used to steer people"): "Go to Last Location" is the caller's own last position only; nothing here suggests anyone else's lándlet. Never add a branch that favours the
// fleet's lot here; scripts/fleet-lot-never-steers.test.mjs pins it.
export async function handlePresence(request, db, route, url) {
  // #1176 (sub-issue of #1174, spawn flow's "Go to Last Location" button):
  // the caller's own last-reported row, unfiltered by staleness or
  // landletId — unlike the GET below, this is "wherever I was last,"
  // however long ago, not "who's nearby right now." null when the caller
  // has never reported a position at all.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'me') {
    const sessionBuilder = await requireSessionBuilder(request, db);
    const row = await db.prepare('SELECT * FROM avatar_presence WHERE user_id = ?')
      .bind(sessionBuilder.user_id).first();
    return json({ presence: row ? avatarPresenceFromRow({ ...row, builder_id: sessionBuilder.builder_id }) : null });
  }

  if (request.method === 'GET' && route.length === 1) {
    const sessionBuilder = await requireSessionBuilder(request, db);
    // #3147: the quota belongs to the person, so it is keyed on the account.
    // #3464: the rate-limit insert and the caller's own presence read depend on
    // neither other, so they ride in one D1 round trip; the refusal is thrown
    // after, so a 429 still wins and every attempt is counted exactly as before.
    const nearbyBucket = `presence-nearby:${sessionBuilder.user_id}`;
    const [limitInsert, ownPresenceRead] = await db.batch([
      pollRateLimitStatement(db, nearbyBucket, PRESENCE_NEARBY_RATE_LIMIT_MAX),
      db.prepare('SELECT landlet_id, x, y, updated_at FROM avatar_presence WHERE user_id = ?').bind(sessionBuilder.user_id),
    ]);
    pollRateLimitRefusal(limitInsert, PRESENCE_NEARBY_RATE_LIMIT_MAX);
    // #2269: a client-supplied `landletId` query param used to be trusted
    // outright -- any verified account could enumerate landlet ids via the
    // public GET /api/landlets and then poll this endpoint for any of
    // them, continuously reading everyone else's live position there with
    // no proximity/consent requirement at all, defeating this function's
    // own stated "a shopper elsewhere isn't visibly tracking someone's
    // live position" intent above. Derive the landlet from the caller's
    // own last-reported avatar_presence row instead -- the same "don't
    // trust a client-supplied location claim" fix already applied to the
    // credit-orb collect endpoint (#2222) -- so a caller can only ever see
    // who's nearby wherever they themselves actually, recently were.
    const landletId = currentLandletIdFromRow(ownPresenceRead.results[0]);
    if (landletId === null) {
      return json({ avatars: [] });
    }
    return json({ avatars: await nearbyAvatarsFor(db, sessionBuilder, landletId, ownPresenceRead.results[0]) });
  }

  // #1098: upserts the caller's own live position into avatar_presence
  // (#1097/migrations/0100). Client-side movement throttling (only report
  // on meaningful movement) is the client-integration sub-issue's job
  // (#1100) — this endpoint stays safe to call as often as a client
  // likes, the rate limit above is the only thing actually bounding
  // write frequency.
  if (request.method === 'POST' && route.length === 1) {
    const sessionBuilder = await requireSessionBuilder(request, db);
    await checkPollRateLimit(db, `presence-report:${sessionBuilder.user_id}`, PRESENCE_REPORT_RATE_LIMIT_MAX);
    const input = await readJson(request);
    const x = finiteNumber(input.x, 'x');
    const y = finiteNumber(input.y, 'y');
    const z = finiteNumber(input.z, 'z');
    const heading = input.heading === undefined || input.heading === null ? null : finiteNumber(input.heading, 'heading');
    // #2043: whether the reporting builder is currently flying, so the
    // nearby-avatars GET above can withhold them per docs/SPEC.md's
    // "Flying avatars are invisible to other users" -- optional/defaults
    // to false so an older client (or a report with no flight state to
    // report) never accidentally marks someone permanently flying.
    const flying = input.flying === true;
    // #4390: whether the person has stepped away (their own avatar's AFK badge, shown to others).
    const afk = input.afk === true;
    // #4390: whether they have had a product's card open for a few seconds. One bit, never which product.
    const engaged = input.engaged === true;
    let landletId = null;
    if (input.landletId !== undefined && input.landletId !== null) {
      landletId = stringValue(input.landletId, 'landletId');
    }
    // #5500: where nobody stands on a lándlet (the edge of the world, a gap) the client reports a coarse cell of the ground instead,
    // `cell:<column>:<row>` (shared/presence-area.js). A well-formed one needs no lándlet to exist; anything else still must.
    // Cheap spoof guard: reject a report for a landlet that doesn't even
    // exist rather than trusting any client-supplied string verbatim —
    // #1099's own GET scopes its query by this column, so a bogus value
    // here would otherwise silently poison that lookup. This doesn't (and
    // can't cheaply) confirm the caller is actually near this landlet,
    // only that it's a real one.
    // #3464: the existence guard, the upsert and the re-read are one statement
    // (INSERT ... SELECT ... WHERE EXISTS ... RETURNING), one D1 round trip
    // instead of three. When it returns no row the guard refused it (or the
    // account vanished); the follow-up below only runs on that rare path and
    // raises the same "Lándlet not found" error requireLandlet always did.
    const reportBinds = [sessionBuilder.user_id, landletId, x, y, z, heading, flying ? 1 : 0, afk ? 1 : 0, engaged ? 1 : 0, isPresenceCellId(landletId) ? 1 : 0];
    // #5674: nearly every report comes from the lándlet the last one came from. D1 counts an index entry as a row written
    // whenever an indexed column is in the SET list, changed or not, so that common report is an UPDATE that does not name
    // landlet_id: one row written, where the upsert below costs two. The same existence guard rides on it. No row back means
    // a first report, a change of lándlet, or a refusal, and the upsert below settles which, exactly as it always did.
    let { results: written } = await db.prepare(`
      UPDATE avatar_presence SET x = ?3, y = ?4, z = ?5, heading = ?6, flying = ?7, afk = ?8, engaged = ?9,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_id = ?1 AND landlet_id IS ?2 AND (?2 IS NULL OR ?10 = 1 OR EXISTS (SELECT 1 FROM landlets WHERE landlet_id = ?2))
      RETURNING *
    `).bind(...reportBinds).all();
    if (written.length === 0) {
      ({ results: written } = await db.prepare(`
        INSERT INTO avatar_presence (user_id, landlet_id, x, y, z, heading, flying, afk, engaged, updated_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE ?2 IS NULL OR ?10 = 1 OR EXISTS (SELECT 1 FROM landlets WHERE landlet_id = ?2)
        ON CONFLICT(user_id) DO UPDATE SET
          landlet_id = excluded.landlet_id, x = excluded.x, y = excluded.y, z = excluded.z,
          heading = excluded.heading, flying = excluded.flying, afk = excluded.afk, engaged = excluded.engaged, updated_at = excluded.updated_at
        RETURNING *
      `).bind(...reportBinds).all());
    }
    const row = written[0];
    if (!row && landletId !== null) await requireLandlet(db, landletId);
    // #2492: not found here means a concurrent account deletion (which now
    // removes this row explicitly, #3147; it used to be migrations/0100's ON
    // DELETE CASCADE on builder_id) landed in the single await gap
    // between the upsert above and this re-SELECT -- a genuine 404, same
    // race shape #2334/#2354/#2391/#2428/#2429 already fixed elsewhere, not
    // an uncaught null-dereference crash.
    if (!row) return json({ error: 'Your account was deleted concurrently. Sign in again' }, 404);
    // #5676: a person alone asks who is near in the same request (`"nearby": true`), where the page used to send a GET
    // beside every report only to be told nobody was. The answer is the GET's, for the area this report just named.
    const nearby = input.nearby === true && row.landlet_id !== null
      ? { avatars: await nearbyAvatarsFor(db, sessionBuilder, row.landlet_id, row) }
      : (input.nearby === true ? { avatars: [] } : {});
    // #5782: the far ring, beyond the near one: position and heading only, from a snapshot shared by the whole site (far-presence.js).
    const far = input.far === true
      ? { far: await farAvatarsFor(db, { userId: sessionBuilder.user_id, areaId: row.landlet_id, x: row.x, y: row.y }) }
      : {};
    return json({
      ...nearby,
      ...far,
      presence: {
        userId: row.user_id,
        landletId: row.landlet_id,
        x: row.x,
        y: row.y,
        z: row.z,
        heading: row.heading,
        flying: Boolean(row.flying),
        afk: Boolean(row.afk), // #4390
        engaged: Boolean(row.engaged), // #4390
        updatedAt: row.updated_at,
      },
    });
  }

  return json({ error: 'Not found' }, 404);
}

// #2779 (sub-issue of #2777, proximity voice chat + general text chat):
// docs/SPEC.md §2's "Text chat available as an alternative [to voice]" --
// a nearby-avatars-only (not friend-only, not DM) text channel. Sized the
// same as DIRECT_MESSAGE_SEND_RATE_LIMIT_MAX's own window but higher, since
// an active nearby conversation between several people plausibly sends far
// more than DMs' own "occasional message to one specific friend" pattern.
const NEARBY_CHAT_SEND_RATE_LIMIT_MAX = 60;
// Same reasoning as PRESENCE_NEARBY_RATE_LIMIT_MAX above -- the client
// polls this at a comparable cadence while the chat panel is open (see
// src/shop/nearbyChat.js's own NEARBY_CHAT_POLL_INTERVAL_MS).
const NEARBY_CHAT_POLL_RATE_LIMIT_MAX = PRESENCE_REPORT_RATE_LIMIT_MAX;
const NEARBY_CHAT_POLL_LIMIT = 50;

// #3445: the one place that decides whether a row's author is shown as an
// assistant. Needs users.is_fleet AS is_fleet and users.username AS
// fleet_username on the row; derived on the server, never from anything a
// client sends. An empty object (no key at all) for everyone else.
function assistantFlagFromRow(row) {
  return row.is_fleet === 1 && isAssistantUsername(row.fleet_username)
    ? { assistant: { name: row.fleet_username } }
    : {};
}

function nearbyChatMessageFromRow(row) {
  return {
    messageId: row.message_id,
    // #3147: stored against the account; builderId is the author's CURRENT
    // builder profile (joined in by the caller), userId the stable id.
    userId: row.user_id,
    builderId: row.builder_id,
    text: row.text,
    createdAt: row.created_at,
    // #3445: an assistant's lines carry the same flag its avatar does, so the
    // log can say who is speaking; absent for every ordinary shopper, whose
    // lines stay unlabeled.
    ...assistantFlagFromRow(row),
  };
}

export async function handleNearbyChat(request, db, route, url) {
  // docs/SPEC.md §6: "Full social features (voice, messaging, direct
  // communication) require government-ID verification specifically" --
  // the same id_verified-specific bar direct messages enforce above, not
  // presence/avatar-visibility's own looser "any non-'none' tier" gate.
  if (request.method === 'GET' && route.length === 1) {
    const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db, 'ID verification is required to use nearby chat.');
    await checkPollRateLimit(db, `nearby-chat-poll:${sessionBuilder.user_id}`, NEARBY_CHAT_POLL_RATE_LIMIT_MAX);
    const landletId = await callersCurrentLandletId(db, sessionBuilder.user_id);
    if (landletId === null) {
      // #2802: landletId still reported (null here) so the client can tell
      // "no nearby landlet" apart from an actual landlet id change -- see
      // this function's own comment on the main branch's landletId below.
      return json({ messages: [], nextCursor: null, landletId: null });
    }
    const limit = queryLimit(url.searchParams.get('limit'), NEARBY_CHAT_POLL_LIMIT);
    const cursor = decodeCursor(url.searchParams.get('cursor'));
    // #3123: a suspended sender's messages are hidden from everyone else the
    // moment the suspension starts, not left for the 30-minute prune.
    // #3143: a block hides each side's messages from the other (sending is
    // unchanged, so the blocked person learns nothing).
    // #5500: on open ground the read covers the cell and its eight neighbours, as presence does, so people who see each other across a
    // cell edge also read each other. A message is still stored under its sender's own area; a lándlet reads only itself.
    const readAreaIds = presenceReadAreaIds(landletId);
    const conditions = [
      `nearby_chat_messages.landlet_id IN (${readAreaIds.map(() => '?').join(',')})`,
      userNotSuspendedSql('nearby_chat_messages.user_id'),
      notBlockedEitherWayByUserSql('?', 'nearby_chat_messages.user_id'),
    ];
    const bindings = [...readAreaIds, sessionBuilder.user_id];
    if (cursor) {
      // Ascending/"poll forward from here" ordering, unlike direct_messages'
      // own descending/"most recent page" cursor above -- this is a live feed
      // a client tails forward in time, not a history a client pages
      // backward through.
      conditions.push('(nearby_chat_messages.created_at > ? OR (nearby_chat_messages.created_at = ? AND nearby_chat_messages.message_id > ?))');
      bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    // #3147: the join supplies each author's current builder profile for the
    // wire; an author with none right now has no one to attribute the line to
    // (a profile reset used to delete their messages through the cascade).
    const { results } = await db.prepare(`
      SELECT nearby_chat_messages.*, builders.builder_id AS builder_id,
        users.is_fleet AS is_fleet, users.username AS fleet_username
      FROM nearby_chat_messages
      JOIN builders ON builders.user_id = nearby_chat_messages.user_id
      JOIN users ON users.user_id = nearby_chat_messages.user_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY nearby_chat_messages.created_at ASC, nearby_chat_messages.message_id ASC LIMIT ?
    `).bind(...bindings, limit).all();
    const last = results.at(-1);
    return json({
      messages: results.map(nearbyChatMessageFromRow),
      // No new rows this poll -- echo the caller's own cursor back rather
      // than null, so a quiet stretch doesn't make the client forget its
      // place and silently re-fetch the same history it already has.
      nextCursor: last ? encodeCursor(last.created_at, last.message_id) : url.searchParams.get('cursor'),
      // #2802: the cursor above is only ever meaningful scoped to this one
      // landlet (the WHERE clause binds to it directly) -- without this, a
      // shopper who crosses into a different landlet has no way to tell,
      // so the client kept polling with a cursor computed against the
      // landlet they just left, silently skipping that landlet's own
      // already-older messages and mixing both conversations into one log.
      landletId,
    });
  }

  if (request.method === 'POST' && route.length === 1) {
    const input = await readJson(request);
    const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db, 'ID verification is required to use nearby chat.');
    await checkRateLimit(db, `nearby-chat-send:${sessionBuilder.user_id}`, NEARBY_CHAT_SEND_RATE_LIMIT_MAX);
    const landletId = await callersCurrentLandletId(db, sessionBuilder.user_id);
    if (landletId === null) {
      throw new HttpError('A recent position report is required before sending a nearby chat message', 400);
    }
    const text = stringValue(input.text, 'text');
    if (text.length > 280) throw new HttpError('text must be 280 characters or fewer', 400);
    const messageId = `nearby-chat-${crypto.randomUUID()}`;
    await db.prepare(`
      INSERT INTO nearby_chat_messages (message_id, user_id, landlet_id, text)
      VALUES (?, ?, ?, ?)
    `).bind(messageId, sessionBuilder.user_id, landletId, text).run();
    const row = await db.prepare(`
      SELECT nearby_chat_messages.*, users.is_fleet AS is_fleet, users.username AS fleet_username
      FROM nearby_chat_messages
      JOIN users ON users.user_id = nearby_chat_messages.user_id
      WHERE nearby_chat_messages.message_id = ?
    `).bind(messageId).first();
    return json({ message: nearbyChatMessageFromRow({ ...row, builder_id: sessionBuilder.builder_id }) }, 201);
  }

  if (route.length === 2 && route[1] === 'report' && request.method === 'POST') {
    return handleNearbyChatReportCreate(request, db);
  }

  return json({ error: 'Not found' }, 404);
}

// #2956: parity with proximity voice chat's own report path
// (handleVoiceReportCreate below) -- resolved directly by AGENTS.md's
// "Standing owner decisions" -> "Parity across sibling surfaces" default
// (2026-11-02) rather than left owner-gated. Mute itself is purely local/
// client-side (src/shop/nearbyChat.js) and never reaches this file at
// all; this is only the report path, which does need a durable,
// admin-reviewable record -- see migrations/0172's own comment for why
// this is its own table rather than reusing voice_conduct_reports.
const NEARBY_CHAT_REPORT_CREATE_RATE_LIMIT_MAX = 20;

// #2953: conduct-report triage context for the admin's Control Room card.
// "Hasn't been near the reported builder" is a probabilistic signal, not a
// confirmed violation, so per the standing "anti-abuse signals never degrade
// a legitimate user's visible experience" decision it is only ever recorded
// here, invisibly -- never a gate on filing and never shown to the reporter.
// Best-effort for the same reason: if the lookup fails, the report is still
// filed, just without the annotation. The records are short-lived (signaling
// and chat rows are pruned within minutes, presence is only fresh for
// seconds), so the card says outright that a "no" is weak evidence.
// #3147: the tables read here are keyed on the account, so this takes user ids
// (a reported builder with no account resolves to null and simply matches
// nothing, i.e. "no").
async function reportEvidenceLines(db, reporterUserId, reportedUserId, surfaceActivityLine) {
  try {
    const staleBefore = new Date(Date.now() - PRESENCE_STALE_AFTER_MS).toISOString();
    const coPresent = await db.prepare(`
      SELECT 1 AS present FROM avatar_presence reporter
      JOIN avatar_presence reported ON reported.landlet_id = reporter.landlet_id
      WHERE reporter.user_id = ? AND reported.user_id = ?
        AND reporter.updated_at >= ? AND reported.updated_at >= ?
    `).bind(reporterUserId, reportedUserId, staleBefore, staleBefore).first();
    return [
      'Interaction evidence (admin triage only; these records are short-lived, so "no" is weak evidence):',
      `- ${await surfaceActivityLine()}`,
      `- Both in the same lándlet right now: ${coPresent ? 'yes' : 'no'}`,
    ];
  } catch (error) {
    console.error('report interaction evidence lookup failed', error);
    return [];
  }
}

// #3122: shared by both conduct-report surfaces (voice, nearby chat) so
// they cannot drift apart (standing default: parity across sibling
// surfaces). One report row and one Control Room card per (reporter,
// reported) pair: a repeat collapses into the existing pair, appending a
// short line to the existing card instead of creating a new one, so a later
// report carrying new information still reaches the admin (no silent loss)
// without a single reporter flooding the board. All three writes run in one
// batch, so the collapse is atomic (UNIQUE index + INSERT OR IGNORE; the
// card insert only fires when this call's own report row won). A done card
// is re-queued by a repeat: a new report on a card nobody is looking at
// anymore is exactly the information that must not vanish. The reporter
// gets the same 201 shape either way and never learns it was a repeat.
// Bounded: once a card's note reaches CONDUCT_REPORT_NOTE_MAX_LENGTH, further
// repeats stop appending (the row is still ignored), so one pair cannot
// grow a note without limit -- but a repeat still re-queues a done card
// (#3137), because the cap limits text, not whether an admin sees a new report.
const CONDUCT_REPORT_NOTE_MAX_LENGTH = 4000;

export async function fileConductReport(db, {
  table, kind, reportId, reporterUserId, reportedUserId, reason, title, noteLines, now, repeatDetail = null,
}) {
  // #3429: a fleet account (a Claude Code session looking at the live site)
  // never files a report; one would only pollute the board real people use.
  assertNotFleetAccount(await db.prepare('SELECT is_fleet FROM users WHERE user_id = ?').bind(reporterUserId).first(), 'file a report');
  // #4722: a report that is about one piece of content (a sign-post) says which on a repeat too.
  const repeatLine = `[${now}] Repeat report from the same reporter against the same account${repeatDetail ? `. ${repeatDetail}` : ''}${reason ? `. Reason: ${reason}` : ''}`;
  await db.batch([
    db.prepare(`
      INSERT OR IGNORE INTO ${table} (report_id, reporter_user_id, reported_user_id, reason)
      VALUES (?, ?, ?, ?)
    `).bind(reportId, reporterUserId, reportedUserId, reason),
    db.prepare(`
      INSERT INTO control_room_tasks (
        task_id, kind, note_number, title, status, session, posted_by,
        note, note_updated_at, note_author, created_at, updated_at
      )
      SELECT ?, ?, (SELECT COALESCE(MAX(note_number), 0) + 1 FROM control_room_tasks), ?, 'queued', '', ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM ${table} WHERE report_id = ?)
    `).bind(reportId, kind, title, kind, noteLines.join('\n'), now, kind, now, now, reportId),
    // #3137: the cap bounds only the appended text. The done -> queued flip
    // must always apply on a repeat, or a genuinely new incident from a pair
    // whose note already hit the cap, on a card an admin since closed, would
    // never reach anyone. A capped card that is not done is left untouched.
    db.prepare(`
      UPDATE control_room_tasks
      SET note = CASE WHEN length(note) < ${CONDUCT_REPORT_NOTE_MAX_LENGTH} THEN note || char(10) || ? ELSE note END,
          note_updated_at = CASE WHEN length(note) < ${CONDUCT_REPORT_NOTE_MAX_LENGTH} THEN ? ELSE note_updated_at END,
          updated_at = CASE WHEN length(note) < ${CONDUCT_REPORT_NOTE_MAX_LENGTH} OR status = 'done' THEN ? ELSE updated_at END,
          status = CASE WHEN status = 'done' THEN 'queued' ELSE status END
      WHERE task_id = (SELECT report_id FROM ${table} WHERE reporter_user_id = ? AND reported_user_id = ?)
        AND NOT EXISTS (SELECT 1 FROM ${table} WHERE report_id = ?)
    `).bind(repeatLine, now, now, reporterUserId, reportedUserId, reportId),
  ]);
  const stored = await db.prepare(`
    SELECT report_id FROM ${table} WHERE reporter_user_id = ? AND reported_user_id = ?
  `).bind(reporterUserId, reportedUserId).first();
  return stored.report_id;
}

// #3121: suspension is by user_id, and the reported builder's row can be
// deleted by the reported party themselves (Reset your builder profile), so a
// report records the reported account's user_id at filing time -- on the
// report row and in the Control Room card -- rather than relying on a
// builder id that may stop resolving.
async function reportedUserIdOf(db, builderId) {
  const row = await db.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(builderId).first();
  return row?.user_id ?? null;
}

async function handleNearbyChatReportCreate(request, db) {
  const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db, 'ID verification is required to use nearby chat.');
  await checkRateLimit(db, `nearby-chat-report-create:${sessionBuilder.user_id}`, NEARBY_CHAT_REPORT_CREATE_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const reportedBuilderId = stringValue(input.reportedBuilderId, 'reportedBuilderId');
  if (reportedBuilderId === sessionBuilder.builder_id) {
    throw new HttpError('reportedBuilderId cannot be the caller themselves', 400);
  }
  const reason = input.reason === undefined || input.reason === null || input.reason === ''
    ? null
    : stringValue(input.reason, 'reason');
  if (reason && reason.length > 280) throw new HttpError('reason must be 280 characters or fewer', 400);
  const labelsById = await labelsByBuilderId(db, [reportedBuilderId]);
  const reportedLabel = labelsById.get(reportedBuilderId);
  if (reportedLabel === undefined) {
    throw new HttpError('reportedBuilderId does not name a real builder', 400);
  }
  const reportId = `nearby-chat-report-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const controlRoomTitle = `Nearby chat conduct report against "${reportedLabel}"`;
  const reportedUserId = await reportedUserIdOf(db, reportedBuilderId);
  // #3148: the one-per-reporter rule keys on accounts, so a builder with no
  // account cannot be reported (refused like an unknown builder; chat and
  // voice participants are always id-verified accounts, so none is reachable
  // through these surfaces in practice).
  if (!reportedUserId) throw new HttpError('reportedBuilderId does not name a real builder', 400);
  if (reportedUserId === sessionBuilder.user_id) throw new HttpError('reportedBuilderId cannot be the caller themselves', 400);
  const controlRoomNoteLines = [`Reported account: ${reportedUserId} — current builder "${reportedLabel}" (${reportedBuilderId})`];
  if (reason) controlRoomNoteLines.push(`Reason: ${reason}`);
  controlRoomNoteLines.push(...await reportEvidenceLines(db, sessionBuilder.user_id, reportedUserId, async () => {
    const message = await db.prepare(`
      SELECT 1 AS present FROM nearby_chat_messages
      WHERE user_id = ? AND landlet_id = (SELECT landlet_id FROM avatar_presence WHERE user_id = ?)
      LIMIT 1
    `).bind(reportedUserId, sessionBuilder.user_id).first();
    return `Reported builder has a chat message still on record in the reporter's lándlet: ${message ? 'yes' : 'no'}`;
  }));
  const storedReportId = await fileConductReport(db, {
    table: 'nearby_chat_reports', kind: 'nearby-chat-report', reportId,
    reporterUserId: sessionBuilder.user_id, reportedUserId, reason,
    title: controlRoomTitle, noteLines: controlRoomNoteLines, now,
  });
  return json({ reportId: storedReportId }, 201);
}

// #2817 (sub-issue of #2780, itself sub-issue of #2777, proximity voice
// chat): point-to-point WebRTC signaling relay (SDP offer/answer, ICE
// candidates) between two nearby avatars. Mirrors handleNearbyChat's own
// id_verified gate and callersCurrentLandletId anti-spoof landlet
// derivation (#2269), but unlike that landlet-wide broadcast, each row
// here is addressed to one specific `toBuilderId` -- the GET poll below
// only ever returns messages where the caller is the recipient, never a
// landlet's whole traffic.
// #2824: this used to just reuse NEARBY_CHAT_SEND_RATE_LIMIT_MAX (60 per
// RATE_LIMIT_WINDOW_MS) -- sized for occasional, keystroke-driven chat
// sends, not real WebRTC negotiation. One peer connection alone needs an
// offer + an answer + several trickle-ICE candidates (commonly 5-10+), and
// walking into a landlet with several nearby avatars at once (an ordinary
// scenario here, not an edge case) negotiates multiple connections
// concurrently -- the old limit could be burned through in seconds.
// Same "needs a much higher ceiling than those endpoints'" reasoning
// worker/lib/world-objects.js's own INSTANCE_WRITE_RATE_LIMIT_MAX comment
// (#827) already documents for syncUpdate's own burst-of-many-sends-per-
// active-session shape.
const VOICE_SIGNAL_SEND_RATE_LIMIT_MAX = 300;
const VOICE_SIGNAL_POLL_RATE_LIMIT_MAX = PRESENCE_REPORT_RATE_LIMIT_MAX;
const VOICE_SIGNAL_POLL_LIMIT = 50;
const VOICE_SIGNAL_KINDS = new Set(['offer', 'answer', 'ice-candidate']);
// SDP offers/answers run a few KB with many codecs listed; ICE candidates
// are tiny. This is a generous cap against abuse (an oversized payload
// spamming the table), not a tight validation of real SDP/ICE shape --
// the client-side WebRTC stack is the actual producer/consumer here.
const VOICE_SIGNAL_PAYLOAD_MAX_CHARS = 20000;

// #3147: stored against the accounts. fromBuilderId / channelOwnerBuilderId are
// each person's CURRENT builder profile (the callers join or supply them: a
// client still names peers by builder id); the *UserId fields are the stable ids.
function voiceSignalMessageFromRow(row) {
  return {
    messageId: row.message_id,
    fromUserId: row.from_user_id,
    fromBuilderId: row.from_builder_id,
    kind: row.kind,
    payload: JSON.parse(row.payload),
    createdAt: row.created_at,
    // #2781: set only for a signal relayed under a friend voice channel's
    // membership (see handleFriendVoiceChannels below) rather than #2817's
    // own landlet-proximity match -- src/shop/voiceChat.js uses this to
    // skip the distance-based gain ramp for that connection, per SPEC's
    // "regardless of proximity" (no distance-based volume ramp here).
    channelOwnerBuilderId: row.channel_owner_builder_id || null,
    channelOwnerUserId: row.channel_owner_user_id || null,
  };
}

// #2781 (sub-issue of #2777, part of the proximity voice chat work):
// "Group voice channels for friends regardless of proximity" -- docs/
// SPEC.md §2. A channel is keyed by its owner's own builder_id (no
// separate id -- see migrations/0159_friend_voice_channel_members.sql's
// own comment for why), and a channel counts as "active" once the
// owner's own row (member_builder_id === owner_builder_id) exists --
// handleFriendVoiceChannels' join branch always inserts it, so there's
// no separate "start" step. Two builders are cleared to signal each
// other under a given channel once both have a row under that same
// owner_builder_id and the owner's own row is present; they don't need
// to be mutual friends with EACH OTHER, only (per the join-time check)
// with the owner -- same "anyone the host added, talks to everyone else
// the host added" shape an ordinary group call uses.
// #3147: keyed on the accounts; a null id (a builder that does not resolve to
// an account) is never a member of anything.
async function sharedActiveFriendVoiceChannelExists(db, userIdA, userIdB, ownerUserId) {
  if (!userIdA || !userIdB || !ownerUserId) return false;
  const row = await db.prepare(`
    SELECT 1 FROM friend_voice_channel_members a
    JOIN friend_voice_channel_members b ON b.owner_user_id = a.owner_user_id
    JOIN friend_voice_channel_members o
      ON o.owner_user_id = a.owner_user_id AND o.member_user_id = o.owner_user_id
    WHERE a.owner_user_id = ? AND a.member_user_id = ? AND b.member_user_id = ?
  `).bind(ownerUserId, userIdA, userIdB).first();
  return !!row;
}

// Sized like FRIENDSHIP_MUTATE_RATE_LIMIT_MAX below -- join/leave is an
// ordinary low-frequency user click, nothing like VOICE_SIGNAL_SEND_RATE_LIMIT_MAX's
// own WebRTC-negotiation-burst budget.
const FRIEND_VOICE_CHANNEL_MUTATE_RATE_LIMIT_MAX = 40;
// src/shop/voiceChat.js polls GET /voice/friend-channels on its own
// independent interval (not gated on the Shop-mode render tick, since a
// friend group call should keep working even while not actively moving
// around Shop mode) at the same cadence as its signal poll -- same
// polling budget as VOICE_SIGNAL_POLL_RATE_LIMIT_MAX/
// PRESENCE_REPORT_RATE_LIMIT_MAX above.
const FRIEND_VOICE_CHANNEL_POLL_RATE_LIMIT_MAX = PRESENCE_REPORT_RATE_LIMIT_MAX;
// #3120: minimum gap between last_seen_at writes for one member.
const FRIEND_VOICE_CHANNEL_LAST_SEEN_REFRESH_MS = 60 * 1000;

// GET lists the channels the caller is currently a member of (including
// one they themselves own); POST .../join and .../leave are the only
// mutations -- see each branch's own comment.
async function handleFriendVoiceChannels(request, db, route) {
  const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db, 'ID verification is required to use voice chat.');

  if (request.method === 'GET' && route.length === 2) {
    await checkPollRateLimit(db, `friend-voice-channel-poll:${sessionBuilder.user_id}`, FRIEND_VOICE_CHANNEL_POLL_RATE_LIMIT_MAX);
    // #3120: this poll is the member's liveness signal (see migration
    // 0186); pruneStaleFriendVoiceChannelMembers drops a member that stops
    // polling. Conditional so a member polling every ~1.2s writes about once
    // a minute, not on every poll (an UPDATE that matches no row is free).
    const nowMs = Date.now();
    await db.prepare(`
      UPDATE friend_voice_channel_members SET last_seen_at = ?
      WHERE member_user_id = ? AND COALESCE(last_seen_at, joined_at) < ?
    `).bind(new Date(nowMs).toISOString(), sessionBuilder.user_id, new Date(nowMs - FRIEND_VOICE_CHANNEL_LAST_SEEN_REFRESH_MS).toISOString()).run();
    // #3123: a suspended member drops out of the listing, and a suspended
    // owner takes their whole channel with them (the owner's own row is
    // what marks a channel active); neither is deleted, so a lifted
    // suspension simply reappears.
    const { results } = await db.prepare(`
      SELECT owner_user_id, member_user_id FROM friend_voice_channel_members
      WHERE owner_user_id IN (
        SELECT owner_user_id FROM friend_voice_channel_members WHERE member_user_id = ?
      )
      AND ${userNotSuspendedSql('friend_voice_channel_members.owner_user_id')}
      AND ${userNotSuspendedSql('friend_voice_channel_members.member_user_id')}
      AND ${notBlockedEitherWayByUserSql('?', 'friend_voice_channel_members.owner_user_id')}
      AND ${notBlockedEitherWayByUserSql('?', 'friend_voice_channel_members.member_user_id')}
    `).bind(sessionBuilder.user_id, sessionBuilder.user_id, sessionBuilder.user_id).all();
    // #3147: stored against the accounts; the wire still names people by their
    // CURRENT builder profile (and adds the user ids). A person with no builder
    // profile right now cannot be shown, so they (or, for the owner, the whole
    // channel) drop out of the listing, as a profile reset's cascade used to do.
    const builderByUser = await builderIdsForUsers(db, results.flatMap((row) => [row.owner_user_id, row.member_user_id]));
    const membersByOwner = new Map();
    for (const row of results) {
      if (!builderByUser.has(row.owner_user_id) || !builderByUser.has(row.member_user_id)) continue;
      if (!membersByOwner.has(row.owner_user_id)) membersByOwner.set(row.owner_user_id, []);
      membersByOwner.get(row.owner_user_id).push(row.member_user_id);
    }
    return json({
      channels: [...membersByOwner.entries()].map(([ownerUserId, memberUserIds]) => ({
        ownerBuilderId: builderByUser.get(ownerUserId),
        ownerUserId,
        members: memberUserIds.map((userId) => builderByUser.get(userId)),
        memberUserIds,
      })),
    });
  }

  if (request.method === 'POST' && route.length === 4 && route[3] === 'join') {
    const ownerBuilderId = route[2];
    await checkRateLimit(db, `friend-voice-channel-mutate:${sessionBuilder.user_id}`, FRIEND_VOICE_CHANNEL_MUTATE_RATE_LIMIT_MAX);
    // Joining your own channel (starting it) needs no friendship check --
    // everyone else does, the same bar the owner's own friend list already
    // gates adding a member through in the first place.
    if (ownerBuilderId !== sessionBuilder.builder_id) {
      await assertAcceptedFriendship(db, sessionBuilder.builder_id, ownerBuilderId,
        'You can only join the voice channel of a friend.');
    }
    // #3147: the channel is keyed by its owner's account. An accepted
    // friendship (above) already implies the owner has one; the 403 mirrors
    // the friendship message for an id that resolves to no account at all.
    const ownerUserId = ownerBuilderId === sessionBuilder.builder_id
      ? sessionBuilder.user_id
      : await userIdForBuilder(db, ownerBuilderId);
    if (!ownerUserId) {
      throw new HttpError('You can only join the voice channel of a friend.', 403);
    }
    // Always ensures the owner's own row exists too, even when the owner
    // isn't the one calling this -- that row is what marks the channel
    // "active" (sharedActiveFriendVoiceChannelExists above), so the very
    // first join by ANY accepted friend is what opens the owner's channel,
    // with no separate explicit "start" action required of the owner.
    //
    // #2833 (split out of #2781): the owner has no way to know their
    // channel just went active unless they happen to have their Friends
    // panel open -- the "notification-only, not permission-gating" default
    // that issue's own text suggests, since any accepted friend opening it
    // is already the intended, unchanged join model.
    const results = await db.batch([
      db.prepare('INSERT INTO friend_voice_channel_members (owner_user_id, member_user_id) VALUES (?, ?) ON CONFLICT (owner_user_id, member_user_id) DO NOTHING')
        .bind(ownerUserId, ownerUserId),
      db.prepare('INSERT INTO friend_voice_channel_members (owner_user_id, member_user_id) VALUES (?, ?) ON CONFLICT (owner_user_id, member_user_id) DO NOTHING')
        .bind(ownerUserId, sessionBuilder.user_id),
    ]);
    // #2930: a separate pre-check SELECT (the previous shape here) lets two
    // concurrent joins from different friends both observe "not yet active"
    // before either's INSERT commits, double-firing this notification --
    // the same race the friendships PATCH/DELETE branches already guard
    // against via an atomic UPDATE...WHERE (#353/#1006). Reading
    // results[0].meta.changes instead is the atomic equivalent here: it's
    // 1 only for whichever concurrent request's own INSERT actually created
    // the owner's row (SQLite serializes the conflicting INSERTs), so
    // exactly one request -- never zero, never both -- ever sees this true.
    const activatedByThisJoin = ownerBuilderId !== sessionBuilder.builder_id && results[0].meta.changes === 1;
    // Only the activation itself notifies the owner -- a later friend
    // joining an already-active channel doesn't re-notify them, same as a
    // group call's other guests arriving doesn't re-ring the host's phone.
    // Outside the batch above, same reasoning notificationStatement's own
    // comment gives for every other fireNotification call site (a
    // best-effort FYI, never allowed to roll back the real mutation).
    if (activatedByThisJoin) {
      await fireNotification(db, ownerBuilderId, `${sessionBuilder.label} is waiting in your voice channel.`, null, 'friends');
    }
    return json({ ok: true }, 201);
  }

  if (request.method === 'POST' && route.length === 4 && route[3] === 'leave') {
    const ownerBuilderId = route[2];
    await checkRateLimit(db, `friend-voice-channel-mutate:${sessionBuilder.user_id}`, FRIEND_VOICE_CHANNEL_MUTATE_RATE_LIMIT_MAX);
    if (ownerBuilderId === sessionBuilder.builder_id) {
      // The owner leaving ends the channel for everyone, not just
      // themselves -- "hanging up" a group call closes it, rather than
      // silently leaving every other member still trying to reach a host
      // who's no longer there.
      await db.prepare('DELETE FROM friend_voice_channel_members WHERE owner_user_id = ?').bind(sessionBuilder.user_id).run();
    } else {
      // #3147: an owner id that resolves to no account has no channel to leave.
      const ownerUserId = await userIdForBuilder(db, ownerBuilderId);
      if (ownerUserId) {
        await db.prepare('DELETE FROM friend_voice_channel_members WHERE owner_user_id = ? AND member_user_id = ?')
          .bind(ownerUserId, sessionBuilder.user_id).run();
      }
    }
    return json({ ok: true });
  }

  return json({ error: 'Not found' }, 404);
}

// #2818 (sub-issue of #2780): the owner is self-hosting a TURN relay (a GCP
// VM running coturn, per #2778's resolution and #3010's confirmation) --
// its address/credentials are Worker secrets, never committed. STUN is
// always included so this works today, before any TURN secret is ever set,
// and picks up the real TURN relay the moment it's configured with no
// client-side code change. A public STUN server (no account/credentials
// needed) -- Cloudflare's own free tier doesn't run one, same reasoning
// #2778 gave for why TURN needs its own answer.
//
// #3039 (resolving #3010): TURN_SHARED_SECRET (coturn's `use-auth-secret` /
// the TURN REST API convention) mints a short-lived credential per request
// instead of handing out one static pair to every caller. #3134: the relay
// has been switched over, so that is now the only mode (the owner's *One
// model, not a hybrid* decision) -- the old static
// TURN_SERVER_USERNAME/TURN_SERVER_CREDENTIAL fallback is gone and nothing
// reads those two secrets any more. A TURN_SERVER_URL with no
// TURN_SHARED_SECRET gets STUN only (never a static pair), with one log line
// per isolate so the misconfiguration is findable without spamming.
const VOICE_ICE_CONFIG_RATE_LIMIT_MAX = PRESENCE_NEARBY_RATE_LIMIT_MAX;
export const TURN_CREDENTIAL_TTL_SECONDS = 3600;

export async function mintTurnCredential(sharedSecret, builderId, nowMs = Date.now()) {
  const username = `${Math.floor(nowMs / 1000) + TURN_CREDENTIAL_TTL_SECONDS}:${builderId}`;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(sharedSecret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(username)));
  let binary = '';
  for (const byte of signature) binary += String.fromCharCode(byte);
  return { username, credential: btoa(binary) };
}

let warnedTurnMissingSecret = false;

async function handleVoiceIceConfig(request, db, env) {
  const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db, 'ID verification is required to use voice chat.');
  await checkPollRateLimit(db, `voice-ice-config:${sessionBuilder.user_id}`, VOICE_ICE_CONFIG_RATE_LIMIT_MAX);
  const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (env?.TURN_SERVER_URL) {
    if (env.TURN_SHARED_SECRET) {
      const { username, credential } = await mintTurnCredential(env.TURN_SHARED_SECRET, sessionBuilder.builder_id);
      iceServers.push({ urls: env.TURN_SERVER_URL, username, credential });
    } else if (!warnedTurnMissingSecret) {
      warnedTurnMissingSecret = true;
      console.error('TURN_SERVER_URL is set but TURN_SHARED_SECRET is not; serving STUN only');
    }
  }
  return json({ iceServers });
}

// #2819 (sub-issue of #2780): the report half of the per-shopper mute +
// report mechanism #2778's resolution required ("Moderation beyond the
// trust-tier gate: report mechanism + per-shopper mute both required").
// Mute itself is purely local/client-side (src/shop/voiceChat.js) and
// never reaches this file at all; this is only the report path, which
// does need a durable, admin-reviewable record. See migrations/0159's own
// comment for why this is its own table rather than reusing
// worker/lib/reputation.js's product-flag/strike-ladder pipeline (wrong
// unit -- a product, not a builder -- and wrong consequence model for a
// single voice-chat conduct report). "Zero-cost/consequence-free for the
// flagger by design" -- same reasoning reputation.js's own product-flag
// comment states -- so this never affects the reporter's own account
// regardless of outcome: an ordinary anti-spam rate limit, no other
// penalty or visible result.
const VOICE_REPORT_CREATE_RATE_LIMIT_MAX = 20;

async function handleVoiceReportCreate(request, db) {
  const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db, 'ID verification is required to use voice chat.');
  await checkRateLimit(db, `voice-report-create:${sessionBuilder.user_id}`, VOICE_REPORT_CREATE_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const reportedBuilderId = stringValue(input.reportedBuilderId, 'reportedBuilderId');
  if (reportedBuilderId === sessionBuilder.builder_id) {
    throw new HttpError('reportedBuilderId cannot be the caller themselves', 400);
  }
  // Same optional-free-text-with-a-cap shape handleProductFlags' own POST
  // (worker/lib/reputation.js) already uses for its own report reason.
  const reason = input.reason === undefined || input.reason === null || input.reason === ''
    ? null
    : stringValue(input.reason, 'reason');
  if (reason && reason.length > 280) throw new HttpError('reason must be 280 characters or fewer', 400);
  // Resolves the reported builder's own label for the admin-facing Control
  // Room card below, and doubles as the existence check -- an absent entry
  // means reportedBuilderId doesn't name a real builder.
  const labelsById = await labelsByBuilderId(db, [reportedBuilderId]);
  const reportedLabel = labelsById.get(reportedBuilderId);
  if (reportedLabel === undefined) {
    throw new HttpError('reportedBuilderId does not name a real builder', 400);
  }
  const reportId = `voice-report-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  // #2720's own direct `control_room_tasks` write (worker/lib/feedback.js's
  // bug-report pattern) reused here (via fileConductReport): the card lands
  // the instant the report exists, written by this trusted same-process
  // caller rather than round-tripping through the validating
  // /api/control-room/tasks HTTP API. The card's task_id is the reportId.
  const controlRoomTitle = `Voice chat conduct report against "${reportedLabel}"`;
  const reportedUserId = await reportedUserIdOf(db, reportedBuilderId);
  // #3148: the one-per-reporter rule keys on accounts, so a builder with no
  // account cannot be reported (refused like an unknown builder; chat and
  // voice participants are always id-verified accounts, so none is reachable
  // through these surfaces in practice).
  if (!reportedUserId) throw new HttpError('reportedBuilderId does not name a real builder', 400);
  if (reportedUserId === sessionBuilder.user_id) throw new HttpError('reportedBuilderId cannot be the caller themselves', 400);
  const controlRoomNoteLines = [`Reported account: ${reportedUserId} — current builder "${reportedLabel}" (${reportedBuilderId})`];
  if (reason) controlRoomNoteLines.push(`Reason: ${reason}`);
  controlRoomNoteLines.push(...await reportEvidenceLines(db, sessionBuilder.user_id, reportedUserId, async () => {
    const signal = await db.prepare(`
      SELECT 1 AS present FROM voice_signaling_messages
      WHERE (from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)
      LIMIT 1
    `).bind(sessionBuilder.user_id, reportedUserId, reportedUserId, sessionBuilder.user_id).first();
    return `Shared voice signaling still on record: ${signal ? 'yes' : 'no'}`;
  }));
  const storedReportId = await fileConductReport(db, {
    table: 'voice_conduct_reports', kind: 'voice-report', reportId,
    reporterUserId: sessionBuilder.user_id, reportedUserId, reason,
    title: controlRoomTitle, noteLines: controlRoomNoteLines, now,
  });
  return json({ reportId: storedReportId }, 201);
}

export async function handleVoiceSignal(request, db, route, url, env) {
  if (route.length === 2 && route[1] === 'ice-config' && request.method === 'GET') {
    return handleVoiceIceConfig(request, db, env);
  }
  if (route.length === 2 && route[1] === 'report' && request.method === 'POST') {
    return handleVoiceReportCreate(request, db);
  }
  // #2781: friend group voice channels -- membership management lives in
  // its own handler (several sub-routes under here), separate from the
  // point-to-point signal relay below that it extends the authorization
  // of.
  if (route[1] === 'friend-channels') {
    return handleFriendVoiceChannels(request, db, route);
  }
  if (route.length !== 2 || route[1] !== 'signal') {
    return json({ error: 'Not found' }, 404);
  }
  if (request.method === 'GET') {
    const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db, 'ID verification is required to use voice chat.');
    await checkPollRateLimit(db, `voice-signal-poll:${sessionBuilder.user_id}`, VOICE_SIGNAL_POLL_RATE_LIMIT_MAX);
    const landletId = await callersCurrentLandletId(db, sessionBuilder.user_id);
    const limit = queryLimit(url.searchParams.get('limit'), VOICE_SIGNAL_POLL_LIMIT);
    const cursor = decodeCursor(url.searchParams.get('cursor'));
    // #2897: a friend-channel-tagged row (channel_owner_builder_id set) is
    // authorized by shared channel membership at send time, not by the
    // sender/recipient sharing a landlet -- "Group voice channels for
    // friends regardless of proximity" (docs/SPEC.md §2), and
    // src/shop/voiceChat.js's own friend-channel poll deliberately keeps
    // running outside Shop mode's render tick for exactly this reason. The
    // caller's own landletId can therefore legitimately be null here (they
    // left Shop mode mid-call, so avatar_presence went stale) without that
    // meaning they should stop receiving channel-tagged signals -- only
    // the *proximity* half of the query below actually needs a real
    // landletId to match against.
    // #3143: a signal queued before a block (or relayed around it) never
    // reaches the recipient.
    const blockedSignalGuard = notBlockedEitherWayByUserSql('voice_signaling_messages.to_user_id', 'voice_signaling_messages.from_user_id');
    // #2955: a proximity row is delivered to the addressee regardless of which
    // landlet they stand in *now*. It used to be matched against the caller's
    // current landlet, so two avatars walking across a landlet boundary
    // mid-negotiation had their already-sent signals silently dropped (the
    // row carries the sender's landlet at send time) and the handshake only
    // recovered through the 8 s watchdog retry. Nothing new becomes readable:
    // only rows addressed to the caller are ever returned, and creating one
    // already required the sender and recipient to be in the same landlet
    // (and, client-side, within range) when it was sent; the short prune
    // window bounds how stale a delivered row can be. A caller with no
    // current presence at all still receives friend-channel signals only.
    const conditions = landletId === null
      ? ['voice_signaling_messages.to_user_id = ?', 'voice_signaling_messages.channel_owner_user_id IS NOT NULL', blockedSignalGuard]
      : ['voice_signaling_messages.to_user_id = ?', blockedSignalGuard];
    const bindings = [sessionBuilder.user_id];
    if (cursor) {
      // Same ascending/"poll forward from here" ordering as
      // handleNearbyChat's own cursor above.
      conditions.push('(voice_signaling_messages.created_at > ? OR (voice_signaling_messages.created_at = ? AND voice_signaling_messages.message_id > ?))');
      bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    // #3147: the sender (and, for a channel-tagged signal, the channel owner)
    // are stored as accounts; the wire names them by their CURRENT builder
    // profile, so it is looked up here. A sender with no builder profile right
    // now has nothing for the client to key a peer connection on, so such a
    // signal is not delivered (a profile reset used to delete it by cascade).
    const { results } = await db.prepare(`
      SELECT voice_signaling_messages.*,
        (SELECT builders.builder_id FROM builders WHERE builders.user_id = voice_signaling_messages.from_user_id) AS from_builder_id,
        (SELECT builders.builder_id FROM builders WHERE builders.user_id = voice_signaling_messages.channel_owner_user_id) AS channel_owner_builder_id
      FROM voice_signaling_messages
      WHERE ${conditions.join(' AND ')}
        AND EXISTS (SELECT 1 FROM builders WHERE builders.user_id = voice_signaling_messages.from_user_id)
      ORDER BY voice_signaling_messages.created_at ASC, voice_signaling_messages.message_id ASC LIMIT ?
    `).bind(...bindings, limit).all();
    const last = results.at(-1);
    return json({
      messages: results.map(voiceSignalMessageFromRow),
      // Echo the caller's own cursor back on a quiet poll rather than
      // null, same reasoning as handleNearbyChat's own nextCursor above.
      nextCursor: last ? encodeCursor(last.created_at, last.message_id) : url.searchParams.get('cursor'),
      landletId,
    });
  }

  if (request.method === 'POST') {
    const input = await readJson(request);
    const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db, 'ID verification is required to use voice chat.');
    await checkRateLimit(db, `voice-signal-send:${sessionBuilder.user_id}`, VOICE_SIGNAL_SEND_RATE_LIMIT_MAX);
    const landletId = await callersCurrentLandletId(db, sessionBuilder.user_id);
    if (landletId === null) {
      throw new HttpError('A recent position report is required before sending a voice signal', 400);
    }
    const toBuilderId = stringValue(input.toBuilderId, 'toBuilderId');
    if (toBuilderId === sessionBuilder.builder_id) {
      throw new HttpError('toBuilderId cannot be the caller themselves', 400);
    }
    const kind = stringValue(input.kind, 'kind');
    if (!VOICE_SIGNAL_KINDS.has(kind)) {
      throw new HttpError(`kind must be one of: ${[...VOICE_SIGNAL_KINDS].join(', ')}`, 400);
    }
    if (input.payload === undefined || input.payload === null) {
      throw new HttpError('payload is required', 400);
    }
    const serializedPayload = JSON.stringify(input.payload);
    if (serializedPayload.length > VOICE_SIGNAL_PAYLOAD_MAX_CHARS) {
      throw new HttpError(`payload must be ${VOICE_SIGNAL_PAYLOAD_MAX_CHARS} characters or fewer once serialized`, 400);
    }
    // #2781: an optional channelOwnerBuilderId names a friend voice
    // channel instead of relying on the landlet-proximity match just
    // below -- "Group voice channels for friends regardless of
    // proximity" (docs/SPEC.md §2). The sender still needs a recent
    // presence row (landletId above, stored on this row the same as any
    // other signal) -- unchanged, since every other requirement of this
    // endpoint still assumes the sender exists in the world somewhere --
    // this only skips the *match* against the recipient's own current
    // landlet.
    const channelOwnerBuilderId = (input.channelOwnerBuilderId !== undefined && input.channelOwnerBuilderId !== null)
      ? stringValue(input.channelOwnerBuilderId, 'channelOwnerBuilderId')
      : null;
    // #3147: the wire names people by builder id; the stored rows and every
    // check below are on their accounts. An id that resolves to no account is
    // refused with the same message as one that is simply not in range.
    const toUserId = await userIdForBuilder(db, toBuilderId);
    const channelOwnerUserId = channelOwnerBuilderId ? await userIdForBuilder(db, channelOwnerBuilderId) : null;
    if (channelOwnerBuilderId) {
      const sharedChannel = await sharedActiveFriendVoiceChannelExists(db, sessionBuilder.user_id, toUserId, channelOwnerUserId);
      if (!sharedChannel) {
        throw new HttpError('toBuilderId is not a current member of that friend voice channel', 400);
      }
    } else {
      // #2269-shaped server-side enforcement: this is what makes the 100ft
      // voice range a real boundary on who a connection can be set up with,
      // not just a client-side rendering choice -- a caller can only signal
      // a recipient who is themselves, right now, reporting presence in the
      // caller's own current landlet.
      const recipientLandletId = await callersCurrentLandletId(db, toUserId);
      if (recipientLandletId === null || recipientLandletId !== landletId) {
        throw new HttpError('toBuilderId is not currently in your lándlet', 400);
      }
    }
    const messageId = `voice-signal-${crypto.randomUUID()}`;
    // #3143 (A block is silent): a signal between blocked people is accepted
    // with the usual 201 and simply never stored, so neither side can tell.
    if (await userBlockExistsBetween(db, sessionBuilder.user_id, toUserId)) {
      return json({
        message: voiceSignalMessageFromRow({
          message_id: messageId,
          from_user_id: sessionBuilder.user_id,
          from_builder_id: sessionBuilder.builder_id,
          kind,
          payload: serializedPayload,
          created_at: new Date().toISOString(),
          channel_owner_user_id: channelOwnerUserId,
          channel_owner_builder_id: channelOwnerBuilderId,
        }),
      }, 201);
    }
    await db.prepare(`
      INSERT INTO voice_signaling_messages (message_id, from_user_id, to_user_id, landlet_id, kind, payload, channel_owner_user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(messageId, sessionBuilder.user_id, toUserId, landletId, kind, serializedPayload, channelOwnerUserId).run();
    const row = await db.prepare('SELECT * FROM voice_signaling_messages WHERE message_id = ?').bind(messageId).first();
    return json({
      message: voiceSignalMessageFromRow({
        ...row, from_builder_id: sessionBuilder.builder_id, channel_owner_builder_id: channelOwnerBuilderId,
      }),
    }, 201);
  }

  return json({ error: 'Not found' }, 404);
}

// #2045: which custom avatar and animation each nearby builder has equipped,
// resolved here from their own equipped_avatar_template_id (#680) and
// equipped_animation_template_id (#1164) rather than carried on the presence
// report, so a client can never claim someone else's model and the value is
// always current. A builder with the default body, a template that has since
// been deleted (same fall-back-to-default myAvatarJson uses), or a template
// whose seller is suspended or closed (**Nothing that isn't actively for sale
// is visible to shoppers or builders**) gets no entry, and the client draws
// the generic body / the avatar's own clips for them. skeletonSignature rides
// along so the client can apply the same animation-compatibility check
// (#1162) it applies to the shopper's own avatar, without another request.
// #3313: an avatar's entry also carries clipRoles (the seller's chosen
// idle/walk/fly clips, or null), so another player's body plays the same
// clips the owner's own does; an animation product cannot have one, so those
// entries stay as they were.
// `column` is a fixed identifier chosen below, never user input.
async function equippedTemplatesByBuilder(db, builderIds, column) {
  const withClipRoles = column === 'equipped_avatar_template_id';
  const found = new Map();
  const unique = [...new Set(builderIds)];
  for (let i = 0; i < unique.length; i += RESOLVER_CHUNK_SIZE) {
    const chunk = unique.slice(i, i + RESOLVER_CHUNK_SIZE);
    const { results } = await db.prepare(`
      SELECT builders.builder_id AS builder_id, catalog_templates.template_id AS template_id,
        catalog_templates.model_url AS model_url, catalog_templates.skeleton_signature AS skeleton_signature,
        catalog_templates.clip_roles AS clip_roles, catalog_templates.metadata_json AS metadata_json,
        catalog_templates.model_far_url AS model_far_url
      FROM builders JOIN catalog_templates ON catalog_templates.template_id = builders.${column}
      WHERE builders.builder_id IN (${chunk.map(() => '?').join(', ')})
        AND catalog_templates.model_url IS NOT NULL
    `).bind(...chunk).all();
    for (const row of results) {
      found.set(row.builder_id, {
        templateId: row.template_id, modelUrl: row.model_url, skeletonSignature: row.skeleton_signature || null,
        ...(withClipRoles ? { clipRoles: row.clip_roles ? JSON.parse(row.clip_roles) : null, orientation: avatarOrientationFromMetadataJson(row.metadata_json), ...(row.model_far_url ? { farModelUrl: row.model_far_url } : {}) } : {}), // #5841; #5782: the address of the avatar's still far figure, which the page stands in the far ring when the person walks out of reach: the seller's turn, so others see the worn model stand as it should
      });
    }
  }
  if (found.size === 0) return found;
  const hidden = await suspendedSellerTemplateIds(db, [...found.values()].map((template) => template.templateId));
  for (const [builderId, template] of found) {
    if (hidden.has(template.templateId)) found.delete(builderId);
  }
  return found;
}

const equippedAvatarsByBuilder = (db, builderIds) => equippedTemplatesByBuilder(db, builderIds, 'equipped_avatar_template_id');
const equippedAnimationsByBuilder = (db, builderIds) => equippedTemplatesByBuilder(db, builderIds, 'equipped_animation_template_id');

function avatarPresenceFromRow(row) {
  return {
    // #3147: stored against the account; builderId is that person's CURRENT
    // builder profile (the caller joins it in), userId the stable id.
    userId: row.user_id,
    builderId: row.builder_id,
    landletId: row.landlet_id,
    x: row.x,
    y: row.y,
    z: row.z,
    heading: row.heading,
    flying: Boolean(row.flying),
    afk: Boolean(row.afk), // #4390
    engaged: Boolean(row.engaged), // #4390: one bit; which product is never carried
    updatedAt: row.updated_at,
    // #3445: an assistant account is shown as a named assistant. Derived here
    // from users.is_fleet plus the username being one of the assistants' agent
    // names, never from anything a client sends; the key is absent for everyone
    // else, coding sessions' accounts included (owner decision 2026-11-11).
    // #3449: an avatar's flag also says whether the assistant is helping someone
    // right now (chat lines keep the bare flag).
    ...(() => {
      const flag = assistantFlagFromRow(row);
      return flag.assistant ? { assistant: { ...flag.assistant, busy: Boolean(row.assistant_busy) } } : {};
    })(),
  };
}

// Friend requests (docs/SPEC.md §6: "Friend/group systems: standard friend
// requests; social map shows an accepted friend's location."). One row per
// relationship, direction preserved (requester/recipient), status flips
// pending -> accepted in place. PATCH is gated to the recipient (only they
// can accept) and DELETE to either side (either can end/decline it) — both
// enforced below via requireSessionBuilder + assertOwner, not left to the
// frontend to police.
//
// "Social map" is deliberately simplified to each accepted friend's owned
// lándlet center — exact coordinates, not fuzzed (owner decision, #1195: a
// mutual accept is a real consent step, so there's no reason to withhold
// precision once it's happened). This predates #1095's own avatar_presence
// table (live position tracking) — upgrading to a friend's actual current
// position is #1044's own remit (friend "follow"/"stay with"), not a
// change made here. A builder's claimed lándlet is the one stable,
// already-known location the backend actually has for them.
// See the POST branch's own comment below (issue #369) — an authenticated
// builder id, not an IP, since this gates a real account's own request
// volume rather than an anonymous caller's.
const FRIEND_REQUEST_RATE_LIMIT_MAX = 20;
// #899: the accept (PATCH) and decline/cancel/unfriend (DELETE) branches
// below had no checkRateLimit call at all, unlike POST just above — each
// fires a real notification to the other party (same shape #369 already
// throttled for creation), same fix pattern as BUNDLE_MUTATE_RATE_LIMIT_MAX
// (#892).
const FRIENDSHIP_MUTATE_RATE_LIMIT_MAX = 20;

export async function handleFriendships(request, db, route, url) {
  if (request.method === 'GET' && route.length === 1) {
    const sessionBuilder = await requireSessionBuilder(request, db);
    const builderIdParam = url.searchParams.get('builderId');
    const builderId = builderIdParam === null ? sessionBuilder.builder_id : stringValue(builderIdParam, 'builderId');
    assertOwner(builderId, sessionBuilder.builder_id, 'Not your friendships');
    // #728: cursor-paginated, same newest-first shape GET /api/notifications
    // already uses (DESC on both the primary and tiebreak columns) — this
    // endpoint had no LIMIT at all before, the one list handler in this file
    // that #711's own sibling-endpoint audit missed.
    const limit = queryLimit(url.searchParams.get('limit'), 100);
    const cursor = decodeCursor(url.searchParams.get('cursor'));
    // #3145: friendships key on the account, so match on the session's own
    // user id; the builderId query parameter above only has to be the
    // caller's own current builder profile (assertOwner), as before.
    const viewerUserId = sessionBuilder.user_id;
    const conditions = ['(requester_user_id = ? OR recipient_user_id = ?)'];
    const bindings = [viewerUserId, viewerUserId];
    // #3143: a request sent to someone who blocked the sender is stored (so
    // the sender sees nothing change) but never surfaces to the blocker.
    conditions.push(`(recipient_user_id != ? OR ${notBlockedByUserSql('friendships.recipient_user_id', 'friendships.requester_user_id')})`);
    bindings.push(viewerUserId);
    if (cursor) {
      conditions.push('(created_at < ? OR (created_at = ? AND friendship_id < ?))');
      bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    const { results } = await db.prepare(`
      SELECT * FROM friendships WHERE ${conditions.join(' AND ')}
      ORDER BY created_at DESC, friendship_id DESC LIMIT ?
    `).bind(...bindings, limit + 1).all();
    const hasMore = results.length > limit;
    const page = results.slice(0, limit);
    const context = await friendshipContext(db, page, viewerUserId, { withPlaces: true });
    const last = page.at(-1);
    return json({
      friendships: page.map((row) => friendshipFromRow(row, viewerUserId, context)),
      nextCursor: hasMore ? encodeCursor(last.created_at, last.friendship_id) : null,
    });
  }

  if (request.method === 'POST' && route.length === 1) {
    const input = await readJson(request);
    // requesterBuilderId always comes from the session now, never the
    // request body — sending a friend request "as" someone else isn't a
    // feature. recipientBuilderId stays client-supplied: it's a reference to
    // who the request targets, not a claim of identity.
    const sessionBuilder = await requireSessionBuilder(request, db);
    const requesterBuilderId = sessionBuilder.builder_id;
    // The existing-pair guard below only blocks a repeat against the *same*
    // recipient — cycling through fresh, previously-unrequested recipients
    // sidesteps it entirely, and each one fires a real notification (see
    // below), so this needs its own throttle (#369).
    await checkRateLimit(db, `friend-request:${sessionBuilder.user_id}`, FRIEND_REQUEST_RATE_LIMIT_MAX);
    const recipientBuilderId = stringValue(input.recipientBuilderId, 'recipientBuilderId');
    if (requesterBuilderId === recipientBuilderId) {
      throw new HttpError("You can't send a friend request to yourself.", 400);
    }
    await assertReferenceExists(db, 'builders', 'builder_id', requesterBuilderId, 'requesterBuilderId');
    await assertReferenceExists(db, 'builders', 'builder_id', recipientBuilderId, 'recipientBuilderId');
    // #3145: the request targets a builder profile (that is what a client can
    // see), but the friendship is stored against the person's account. A
    // builder with no account (a pre-auth profile) is not someone who can be
    // befriended; refuse it the way an unknown builder is refused.
    const requesterUserId = sessionBuilder.user_id;
    const recipientUserId = await userIdForBuilder(db, recipientBuilderId);
    if (!recipientUserId) {
      throw new HttpError(`recipientBuilderId "${recipientBuilderId}" does not exist`, 400);
    }
    if (requesterUserId === recipientUserId) {
      throw new HttpError("You can't send a friend request to yourself.", 400);
    }
    // #3143: the blocker themself can't request someone they blocked (they
    // would have to unblock first); a request *to* a blocker is stored like
    // any other but never notifies or surfaces to them (see the GET above).
    if (await userBlocks(db, requesterUserId, recipientUserId)) {
      throw new HttpError('Unblock this person before sending a friend request.', 400);
    }
    const recipientBlockedRequester = await userBlocks(db, recipientUserId, requesterUserId);
    // Folding the duplicate-pair check into the INSERT's own WHERE NOT
    // EXISTS makes the check-and-insert one atomic statement — a separate
    // SELECT-then-INSERT would let two concurrent requests for the same
    // pair (e.g. A and B both sending a request to each other at once)
    // both pass the check before either INSERT commits, same idiom
    // product_reviews/auction_bids already use for this exact race shape.
    const friendshipId = `friendship-${crypto.randomUUID()}`;
    const inserted = await db.prepare(`
      INSERT INTO friendships (friendship_id, requester_user_id, recipient_user_id)
      SELECT ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM friendships
        WHERE (requester_user_id = ? AND recipient_user_id = ?)
           OR (requester_user_id = ? AND recipient_user_id = ?)
      )
    `).bind(
      friendshipId, requesterUserId, recipientUserId,
      requesterUserId, recipientUserId, recipientUserId, requesterUserId,
    ).run();
    if (inserted.meta.changes === 0) {
      throw new HttpError('You already have a friend request or friendship with this person.', 409);
    }
    // Found via backlog audit (#319): a new request/an acceptance had no
    // passive way to reach the other side — they'd have to proactively
    // re-poll GET /api/friendships. Best-effort, same as every other
    // notification in this file (fired after the write it's about, not
    // batched atomically with it).
    if (!recipientBlockedRequester) {
      await fireNotification(db, recipientBuilderId,
        `${sessionBuilder.label} sent you a friend request.`, null, 'friends');
    }
    const row = await db.prepare('SELECT * FROM friendships WHERE friendship_id = ?').bind(friendshipId).first();
    // #2469: a concurrent DELETE (the recipient declining the request we
    // just notified them about, or either side's own self-delete cascade)
    // can remove this row in the await gap since the INSERT -- a genuine
    // 404, same race shape #2334/#2354/#2364/#2391/#2392/#2429/#2430
    // already fixed elsewhere, not an uncaught friendshipFromRow(undefined)
    // crash.
    if (!row) return json({ error: 'Friendship not found' }, 404);
    const context = await friendshipContext(db, [row], requesterUserId);
    return json({ friendship: friendshipFromRow(row, requesterUserId, context) }, 201);
  }

  if ((request.method === 'PUT' || request.method === 'PATCH') && route.length === 2) {
    const existing = await db.prepare('SELECT * FROM friendships WHERE friendship_id = ?').bind(route[1]).first();
    if (!existing) return json({ error: 'Friendship not found' }, 404);
    // Only the recipient can accept a request — the requester accepting
    // their own request would skip the other side's consent entirely.
    const sessionBuilder = await requireSessionBuilder(request, db);
    assertOwner(existing.recipient_user_id, sessionBuilder.user_id, 'Only the recipient can accept a friend request');
    // #3143: a request from someone the recipient blocked is invisible to the
    // recipient, so it cannot be accepted either (same 404 as a missing row).
    if (await userBlocks(db, existing.recipient_user_id, existing.requester_user_id)) {
      return json({ error: 'Friendship not found' }, 404);
    }
    await checkRateLimit(db, `friendship-mutate:${sessionBuilder.user_id}`, FRIENDSHIP_MUTATE_RATE_LIMIT_MAX);
    const input = await readJson(request);
    if (input.status !== 'accepted') throw new HttpError('status must be "accepted"', 400);
    // #353: gated on the row's *current* status (mirroring resolveAuction's
    // `WHERE status = 'active'` and the calendar-trigger's `WHERE
    // triggered_at IS NULL`) so a repeated accept of an already-accepted
    // friendship is a silent no-op instead of re-sending the notification
    // below on every single call — previously this UPDATE matched
    // regardless of the row's status, so the recipient could spam the
    // requester with unlimited duplicate notifications just by re-PATCHing.
    // meta.changes === 0 here is ambiguous on its own (already-accepted, or
    // a concurrent DELETE mid-race) — disambiguated below via the
    // follow-up SELECT instead of trusting this count alone.
    const result = await db.prepare(`UPDATE friendships SET status = 'accepted' WHERE friendship_id = ? AND status = 'pending'`).bind(route[1]).run();
    // Same "no passive way to find out" gap as the new-request notification
    // above (#319), for the requester's side of an acceptance — only fired
    // when this call is the one that actually made the transition.
    if (result.meta.changes === 1) {
      // Notifications are still addressed to a builder profile (3/6-4/6 of
      // #3141 move the rest); the requester's CURRENT one, if they have any.
      const requesterBuilderId = await builderIdForUser(db, existing.requester_user_id);
      if (requesterBuilderId) {
        await fireNotification(db, requesterBuilderId,
          `${sessionBuilder.label} accepted your friend request.`, null, 'friends');
      }
    }
    const updated = await db.prepare('SELECT * FROM friendships WHERE friendship_id = ?').bind(route[1]).first();
    // Not found here means a concurrent DELETE (the requester cancelling,
    // or either side unfriending) landed between the existence check above
    // and the UPDATE — a genuine 404, distinct from the already-accepted
    // no-op case above (where this SELECT still finds the row).
    if (!updated) return json({ error: 'Friendship not found' }, 404);
    const context = await friendshipContext(db, [updated], updated.recipient_user_id);
    return json({ friendship: friendshipFromRow(updated, updated.recipient_user_id, context) });
  }

  if (request.method === 'DELETE' && route.length === 2) {
    const existing = await db.prepare('SELECT * FROM friendships WHERE friendship_id = ?').bind(route[1]).first();
    if (!existing) return json({ error: 'Friendship not found' }, 404);
    // Either side of the friendship can end it (or decline/cancel a pending
    // request) — not just the one who happened to send it.
    const sessionBuilder = await requireSessionBuilder(request, db);
    if (sessionBuilder.user_id !== existing.requester_user_id
      && sessionBuilder.user_id !== existing.recipient_user_id) {
      throw new HttpError('Not your friendship', 403);
    }
    await checkRateLimit(db, `friendship-mutate:${sessionBuilder.user_id}`, FRIENDSHIP_MUTATE_RATE_LIMIT_MAX);
    // #857: same "no passive way to find out" gap #319 already fixed for
    // request/accept — a decline left the original requester with nothing
    // but re-polling GET /api/friendships to notice the row just vanished.
    // Scoped to an actual decline (still pending, recipient is the one
    // deleting it) — the requester cancelling their own pending request,
    // and unfriending an already-accepted friendship, are deliberately out
    // of scope here. #858: the owner confirmed unfriending an accepted
    // friendship should stay silent (no notification), matching the
    // mainstream silent-unfriend convention, so this isn't a gap to fix.
    const isDecline = existing.status === 'pending' && sessionBuilder.user_id === existing.recipient_user_id;
    // #1006: gated on the DELETE's own `WHERE status = 'pending'`, the same
    // shape #353 already established for the sibling PATCH/accept branch —
    // this used to decide whether to notify purely from the pre-fetch
    // `existing.status` above, never re-verified against whether this call
    // actually removed a row. Two concurrent DELETEs on the same pending
    // friendship both read `existing.status === 'pending'` and both fired
    // the notification, even though only one of them could actually delete
    // the row.
    const result = isDecline
      ? await db.prepare(`DELETE FROM friendships WHERE friendship_id = ? AND status = 'pending'`).bind(route[1]).run()
      : await db.prepare('DELETE FROM friendships WHERE friendship_id = ?').bind(route[1]).run();
    if (isDecline && result.meta.changes === 1) {
      const requesterBuilderId = await builderIdForUser(db, existing.requester_user_id);
      if (requesterBuilderId) {
        await fireNotification(db, requesterBuilderId,
          `${sessionBuilder.label} declined your friend request.`, null, 'friends'); // #4756: a tap opens Friends
      }
    } else if (isDecline && result.meta.changes === 0) {
      // #1197: the response below used to be unconditional, so a decline
      // that lost a race to a concurrent PATCH/accept (same recipient, two
      // tabs/devices) reported `deleted: true` even though the row
      // survived, now 'accepted' — this re-fetch disambiguates the same
      // `meta.changes === 0` ambiguity the PATCH/accept branch above
      // already comments on (already-gone vs. still there under a
      // different status), rather than trusting the count alone. A missing
      // row here means some concurrent delete/cancel/unfriend already
      // reached the same end state this call wanted — `deleted: true`
      // below is still accurate for that case, so only a row that's still
      // there (no longer pending) needs its own response.
      const stillThere = await db.prepare('SELECT friendship_id FROM friendships WHERE friendship_id = ?').bind(route[1]).first();
      if (stillThere) {
        throw new HttpError('Friendship was accepted before this decline could take effect', 409);
      }
    }
    // #2838: a friend-voice-channel membership (#2781) is only ever granted
    // on the strength of an accepted friendship (assertAcceptedFriendship,
    // handleFriendVoiceChannels' own join branch above) but was never
    // re-checked after that -- ending the friendship here left a stale
    // membership row behind, letting a since-unfriended builder keep
    // signaling into a channel indefinitely with no way for its owner to
    // remove them. A decline can never have reached an accepted state in
    // the first place, so this is a no-op for that branch; harmless to run
    // unconditionally rather than adding another isDecline-shaped special
    // case. requester/recipient are always two distinct builders, so this
    // can never touch a channel's own owner-anchor row (owner_builder_id
    // === member_builder_id).
    if (result.meta.changes === 1) {
      // #3147: friend_voice_channel_members is keyed on the same two accounts
      // as the friendship, so no builder-profile lookup is needed.
      await db.batch([
        db.prepare('DELETE FROM friend_voice_channel_members WHERE owner_user_id = ? AND member_user_id = ?')
          .bind(existing.requester_user_id, existing.recipient_user_id),
        db.prepare('DELETE FROM friend_voice_channel_members WHERE owner_user_id = ? AND member_user_id = ?')
          .bind(existing.recipient_user_id, existing.requester_user_id),
      ]);
    }
    return json({ deleted: true });
  }

  return json({ error: 'Not found' }, 404);
}

// #3145: everything friendshipFromRow needs beyond the row itself, resolved in
// bulk for a list of rows. The friendship is stored against accounts, but the
// rest of the app (direct messages, voice, presence, the landlet lookup) still
// speaks in builder profiles until the other #3141 sub-issues land, so each
// person is resolved to their CURRENT builder profile. A person without one
// right now still has a friendship; they just have no builder id to show.
// #5957: `withPlaces` (the friends list only, never the data export or a request's own answer) also reads where each ACCEPTED friend's
// avatar stands right now, from the presence rows already written for everyone (#5500): one indexed read of at most one row per friend, no
// second position store. A row is used only when it is fresh (the same cut-off as the nearby read), the friend is not flying (a flying
// avatar is shown to nobody, so the map does not reveal it either), and neither of them has blocked the other ("A block is silent").
export async function friendshipContext(db, rows, viewerUserId, { withPlaces = false } = {}) {
  const userIds = rows.flatMap((row) => [row.requester_user_id, row.recipient_user_id]).filter(Boolean);
  const builderByUser = await builderIdsForUsers(db, userIds);
  const otherUserIds = rows.map((row) => (row.requester_user_id === viewerUserId
    ? row.recipient_user_id : row.requester_user_id)).filter(Boolean);
  const otherBuilderIds = otherUserIds.map((userId) => builderByUser.get(userId)).filter(Boolean);
  const labelsById = await labelsByBuilderId(db, otherBuilderIds);
  // The one alias a person has is their account's username (#3142); a
  // friend with no builder profile at the moment still gets a name.
  const usernameByUser = new Map();
  const needName = [...new Set(otherUserIds.filter((userId) => !builderByUser.has(userId)))];
  for (let i = 0; i < needName.length; i += RESOLVER_CHUNK_SIZE) {
    const chunk = needName.slice(i, i + RESOLVER_CHUNK_SIZE);
    const { results } = await db.prepare(
      `SELECT user_id, username FROM users WHERE user_id IN (${chunk.map(() => '?').join(', ')})`,
    ).bind(...chunk).all();
    for (const row of results) usernameByUser.set(row.user_id, row.username);
  }
  const placeByUser = new Map();
  if (withPlaces) {
    const acceptedFriendIds = [...new Set(rows
      .filter((row) => row.status === 'accepted')
      .map((row) => (row.requester_user_id === viewerUserId ? row.recipient_user_id : row.requester_user_id))
      .filter((userId) => userId && builderByUser.has(userId)))];
    const staleBefore = new Date(Date.now() - PRESENCE_STALE_AFTER_MS).toISOString();
    for (let i = 0; i < acceptedFriendIds.length; i += RESOLVER_CHUNK_SIZE) {
      const chunk = acceptedFriendIds.slice(i, i + RESOLVER_CHUNK_SIZE);
      const { results } = await db.prepare(`
        SELECT user_id, x, y FROM avatar_presence
        WHERE user_id IN (${chunk.map(() => '?').join(', ')}) AND flying = 0 AND updated_at >= ?
          AND ${notBlockedEitherWayByUserSql('?', 'avatar_presence.user_id')}
      `).bind(...chunk, staleBefore, viewerUserId).all();
      for (const row of results) placeByUser.set(row.user_id, { x: row.x, y: row.y });
    }
  }
  return { builderByUser, labelsById, placeByUser, usernameByUser };
}

// Exported for worker/index.js's own exportSocialSection (handleExportData)
// -- see that function's own call site for why it stays there.
export function friendshipFromRow(row, viewerUserId, context) {
  const { builderByUser, labelsById, placeByUser, usernameByUser } = context;
  const viewerIsRequester = row.requester_user_id === viewerUserId;
  const otherUserId = viewerIsRequester ? row.recipient_user_id : row.requester_user_id;
  const otherBuilderId = builderByUser.get(otherUserId) ?? null;
  return {
    friendshipId: row.friendship_id,
    // Current builder profile of each side (null if that person has none right
    // now), for the surfaces that are still keyed by builder; the account ids
    // are the stable identity.
    requesterBuilderId: builderByUser.get(row.requester_user_id) ?? null,
    recipientBuilderId: builderByUser.get(row.recipient_user_id) ?? null,
    requesterUserId: row.requester_user_id,
    recipientUserId: row.recipient_user_id,
    status: row.status,
    createdAt: row.created_at,
    otherBuilderId,
    otherUserId,
    otherLabel: (otherBuilderId ? labelsById.get(otherBuilderId) : null) ?? usernameByUser.get(otherUserId) ?? null,
    direction: viewerIsRequester ? 'outgoing' : 'incoming',
    // #5957: where this friend's avatar stands right now ({x, y} in the world's metres), only on the friends list, only for an accepted
    // friend who is in the world and not flying; null otherwise. Nothing about their lándlet: the map locates people, not places.
    otherPlace: row.status === 'accepted' ? (placeByUser?.get(otherUserId) ?? null) : null,
  };
}

// #1637 (resolves #1002): direct messages between two id_verified builders
// who are already friends. A real notification fires on every send (same
// shape as the friend-request/accept notifications above), so this needs
// its own rate-limit bucket, same #369/#899 reasoning.
const DIRECT_MESSAGE_SEND_RATE_LIMIT_MAX = 20;
// #2260: mark-read fires no notification and isn't a deliberate, abuse-prone
// action the way a send is -- unlike notification mark-read (#984), which
// only ever fires on a human click (tapping one row, or "Mark all read"),
// this one is auto-fired by the client on every single render of an open DM
// thread (on open, and again after every message sent), so the same
// 20/15min budget sized for click frequency starved under ordinary chat
// activity alone. Sized well above anything that frequency can plausibly
// hit instead of removing the cap outright, since it's still a real,
// uncached D1 write per call.
const DIRECT_MESSAGE_MARK_READ_RATE_LIMIT_MAX = 200;

// DM is gated on a stronger bar than ordinary account verification
// (assertVerified's trust_tier !== 'none', used everywhere else) — #1002's
// own requirement is specifically trust_tier === 'id_verified' for BOTH
// sides, so this is its own assert rather than reusing assertVerified.
function assertIdVerified(user, message) {
  if (user.trust_tier !== 'id_verified') {
    throw new HttpError(message, 403, { idVerificationRequired: true });
  }
}

// #2954: message defaults to the direct-messages text since that's this
// function's original/most common caller, but every other feature that
// shares this same id_verified gate (nearby chat, voice) needs its own
// text -- assertIdVerified already takes one; this just needed to thread
// it through instead of hardcoding the DM-specific string for everyone.
async function requireIdVerifiedSessionBuilder(request, db, message = 'ID verification is required to use direct messages.') {
  const user = await requireCurrentUser(request, db);
  assertIdVerified(user, message);
  return getOrCreateBuilderForUser(db, user);
}

// #1719: same "client mints+persists a key across a retry of what it
// considers the same attempt" pattern as purchaseIdempotencyKey/#473 —
// a dropped response after the message already landed server-side looks,
// client-side, identical to the send never reaching us at all, and
// dmComposeInput's text isn't cleared on error, inviting an innocent
// resubmit of the exact same text. Namespaced with both user ids (#3146: the
// account, not the resettable builder profile) so a key can never collide
// across two different senders or threads. A
// missing or malformed key degrades to no idempotency protection for
// this one request, same defense-in-depth reasoning as the purchase path.
function directMessageIdempotencyKey(senderUserId, recipientUserId, rawKey) {
  if (typeof rawKey !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(rawKey)) return undefined;
  return `message:${senderUserId}:${recipientUserId}:${rawKey}`;
}

// No existing isFriendsWith-style helper covers a single pair×status
// check — every other friendship need in this file is answered by the
// generic list endpoint. Mirrors the exact unordered-pair shape
// POST /api/friendships' own duplicate-check WHERE NOT EXISTS already uses.
// #2781 (friend voice channel join, below) reuses this same unordered-pair
// shape, hence the optional `message` -- its own gate isn't about direct
// messages at all, so the hardcoded default below (unchanged, matches
// every pre-#2781 call site's expectation) doesn't apply there.
async function acceptedFriendshipExists(db, builderIdA, builderIdB) {
  // #3145: friendships key on the account, and callers here still hold builder
  // ids, so each is resolved to its owner's user id inside the query itself
  // (a builder with no account yields NULL, which never matches).
  const row = await db.prepare(`
    SELECT 1 FROM friendships
    WHERE status = 'accepted'
      AND ((requester_user_id = (SELECT user_id FROM builders WHERE builder_id = ?1)
            AND recipient_user_id = (SELECT user_id FROM builders WHERE builder_id = ?2))
        OR (requester_user_id = (SELECT user_id FROM builders WHERE builder_id = ?2)
            AND recipient_user_id = (SELECT user_id FROM builders WHERE builder_id = ?1)))
  `).bind(builderIdA, builderIdB).first();
  return !!row;
}

async function assertAcceptedFriendship(db, builderIdA, builderIdB, message = 'You can only message friends.') {
  if (!(await acceptedFriendshipExists(db, builderIdA, builderIdB))) {
    throw new HttpError(message, 403);
  }
}

// #4169: see the route above. The reporter must have a thread with the person (a message in either direction), so
// the report cannot be pointed at a stranger; the refusal is the same plain sentence an unknown id gets.
const DIRECT_MESSAGE_REPORT_CREATE_RATE_LIMIT_MAX = 20;

async function handleDirectMessageReportCreate(request, db) {
  const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db);
  await checkRateLimit(db, `direct-message-report-create:${sessionBuilder.user_id}`, DIRECT_MESSAGE_REPORT_CREATE_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const reportedBuilderId = stringValue(input.reportedBuilderId, 'reportedBuilderId');
  if (reportedBuilderId === sessionBuilder.builder_id) {
    throw new HttpError('reportedBuilderId cannot be the caller themselves', 400);
  }
  const reason = input.reason === undefined || input.reason === null || input.reason === ''
    ? null
    : stringValue(input.reason, 'reason');
  if (reason && reason.length > 280) throw new HttpError('reason must be 280 characters or fewer', 400);
  const labelsById = await labelsByBuilderId(db, [reportedBuilderId]);
  const reportedLabel = labelsById.get(reportedBuilderId);
  const reportedUserId = reportedLabel === undefined ? null : await reportedUserIdOf(db, reportedBuilderId);
  if (!reportedUserId) throw new HttpError('reportedBuilderId does not name a real builder', 400);
  if (reportedUserId === sessionBuilder.user_id) throw new HttpError('reportedBuilderId cannot be the caller themselves', 400);
  const thread = await db.prepare(`
    SELECT 1 AS present FROM direct_messages
    WHERE (sender_user_id = ? AND recipient_user_id = ?) OR (sender_user_id = ? AND recipient_user_id = ?)
    LIMIT 1
  `).bind(sessionBuilder.user_id, reportedUserId, reportedUserId, sessionBuilder.user_id).first();
  if (!thread) throw new HttpError('You can only report someone you have exchanged messages with', 403);
  const reportId = `direct-message-report-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const noteLines = [`Reported account: ${reportedUserId} — current builder "${reportedLabel}" (${reportedBuilderId})`];
  if (reason) noteLines.push(`Reason: ${reason}`);
  noteLines.push('Reported from a direct message thread. The report holds no message text; an admin does not read the thread.');
  const storedReportId = await fileConductReport(db, {
    table: 'direct_message_reports', kind: 'direct-message-report', reportId,
    reporterUserId: sessionBuilder.user_id, reportedUserId, reason,
    title: `Direct message conduct report against "${reportedLabel}"`, noteLines, now,
  });
  return json({ reportId: storedReportId }, 201);
}

export async function handleDirectMessages(request, db, route, url) {
  // Ahead of the generic list GET below, same "specific path before generic
  // CRUD" ordering GET /api/notifications/unread-count already uses for
  // its own sibling badge-count route.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'unread-count') {
    const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db);
    const count = await db.prepare(`
      SELECT COUNT(*) AS count FROM direct_messages
      WHERE recipient_user_id = ? AND read_at IS NULL
        AND ${notBlockedByUserSql('direct_messages.recipient_user_id', 'direct_messages.sender_user_id')}
        -- #4836: a deleted sender's message stays in the history but its thread cannot be opened (the friendship went with the
        -- account), so counting it left a message badge nobody could clear.
        AND NOT EXISTS (SELECT 1 FROM users su WHERE su.user_id = direct_messages.sender_user_id AND su.deleted_at IS NOT NULL)
    `).bind(sessionBuilder.user_id).first();
    return json({ count: count.count });
  }

  // #4169: a conduct report about someone the caller has exchanged messages with, like the nearby chat and voice
  // ones: invisible to the reported person, one row and one Control Room card per pair, never any message text.
  if (request.method === 'POST' && route.length === 2 && route[1] === 'reports') {
    return handleDirectMessageReportCreate(request, db);
  }

  if (request.method === 'GET' && route.length === 1) {
    const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db);
    const withBuilderId = stringValue(url.searchParams.get('withBuilderId'), 'withBuilderId');
    const limit = queryLimit(url.searchParams.get('limit'), 100);
    const cursor = decodeCursor(url.searchParams.get('cursor'));
    // #3146: a thread is between two accounts; the wire still names the other
    // person by their current builder id (the friends list hands that out),
    // resolved here. An id that no longer resolves (that person reset their
    // builder profile since the client loaded it, or deleted their account)
    // has no thread to show; the client's next friends refresh supplies the
    // current id.
    const withUserId = await userIdForBuilder(db, withBuilderId);
    if (!withUserId) return json({ messages: [], nextCursor: null });
    // No friendship check on read — once sent, a message stays visible in
    // history the same way email/chat history survives an unfriend; only a
    // NEW send (POST below) is gated on a currently-accepted friendship.
    const conditions = [`
      ((sender_user_id = ? AND recipient_user_id = ?)
        OR (sender_user_id = ? AND recipient_user_id = ?))
    `];
    const bindings = [sessionBuilder.user_id, withUserId, withUserId, sessionBuilder.user_id];
    if (cursor) {
      conditions.push('(created_at < ? OR (created_at = ? AND message_id < ?))');
      bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    const { results } = await db.prepare(`
      SELECT * FROM direct_messages WHERE ${conditions.join(' AND ')}
      ORDER BY created_at DESC, message_id DESC LIMIT ?
    `).bind(...bindings, limit + 1).all();
    const hasMore = results.length > limit;
    const page = results.slice(0, limit);
    const last = page.at(-1);
    const builderIdByUser = await builderIdsForUsers(db, [sessionBuilder.user_id, withUserId]);
    return json({
      messages: page.map((row) => directMessageFromRow(row, builderIdByUser)),
      nextCursor: hasMore ? encodeCursor(last.created_at, last.message_id) : null,
    });
  }

  if (request.method === 'POST' && route.length === 1) {
    // Same readJson-then-session-then-rate-limit-then-validate ordering
    // POST /api/friendships uses just above.
    const input = await readJson(request);
    const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db);
    const senderBuilderId = sessionBuilder.builder_id;
    // #3146: the quota belongs to the person, so it is keyed on the account;
    // keyed on the builder profile, resetting it would hand out a fresh one.
    const senderUserId = sessionBuilder.user_id;
    await checkRateLimit(db, `direct-message-send:${senderUserId}`, DIRECT_MESSAGE_SEND_RATE_LIMIT_MAX);
    const recipientBuilderId = stringValue(input.recipientBuilderId, 'recipientBuilderId');
    if (senderBuilderId === recipientBuilderId) {
      throw new HttpError('recipientBuilderId must be a different builder', 400);
    }
    const text = stringValue(input.text, 'text');
    if (text.length > 280) throw new HttpError('text must be 280 characters or fewer', 400);
    // assertReferenceExists alone isn't enough here — the recipient's own
    // trust_tier (on `users`, not `builders`) needs checking too, so this
    // is its own query rather than assertReferenceExists + a second lookup.
    const recipient = await db.prepare(`
      SELECT b.builder_id, b.user_id, u.trust_tier FROM builders b
      LEFT JOIN users u ON u.user_id = b.user_id
      WHERE b.builder_id = ?
    `).bind(recipientBuilderId).first();
    // A builder with no account (migrations/0054, created before accounts
    // existed) has no one to address a message to; refused like an unknown id.
    if (!recipient || !recipient.user_id) throw new HttpError(`recipientBuilderId "${recipientBuilderId}" does not exist`, 400);
    const recipientUserId = recipient.user_id;
    // #2415: friendship must be checked before the recipient's trust_tier --
    // trust_tier is never exposed through any public lookup (publicBuilderFromRow,
    // #807), but checking it first let any id_verified builder probe an
    // arbitrary stranger's verification status via the two 403s' distinct
    // messages, with no friendship or consent from the target.
    await assertAcceptedFriendship(db, senderBuilderId, recipientBuilderId);
    if (recipient.trust_tier !== 'id_verified') {
      // #2414: no idVerificationRequired flag here -- unlike assertIdVerified's
      // check of the caller's OWN tier above, there's nothing the caller's
      // account can do about someone else's verification (docs/API.md's
      // "Direct messages" section).
      throw new HttpError('The recipient must be ID-verified to receive direct messages', 403);
    }
    // #1719: a retry (network blip after this exact write already landed)
    // finds it here instead of delivering the same text twice — mirrors
    // writePurchaseRow's own idempotency check, keyed off message_id
    // itself the same way.
    const idempotencyKey = directMessageIdempotencyKey(senderUserId, recipientUserId, input.idempotencyKey);
    let existing = null;
    if (idempotencyKey) {
      existing = await db.prepare('SELECT * FROM direct_messages WHERE message_id = ?').bind(idempotencyKey).first();
      // #1750: the client only clears its cached key on a successful send
      // (src/main.js's compose handler), so a dropped response followed by
      // a genuinely different message to the same recipient within the
      // 5-minute TTL reuses this same key. Returning the stale row here
      // unconditionally would silently swallow that different message —
      // only treat this as the retry it's meant to catch when the text
      // actually matches.
      if (existing && existing.text === text) {
        return json({ message: directMessageFromRow(existing, await builderIdsForUsers(db, [existing.sender_user_id, existing.recipient_user_id])) });
      }
    }
    // A key that collided with someone else's differently-texted row (the
    // mismatch above) must not be reused as this row's own id — it already
    // belongs to that other row. Mint a genuine fresh id instead, same as
    // the "missing/malformed key" fallback below already does.
    const messageId = (idempotencyKey && !existing) ? idempotencyKey : `message-${crypto.randomUUID()}`;
    // #1802: assertAcceptedFriendship above is a point-in-time check — a
    // concurrent unfriend (the recipient's own DELETE /api/friendships/:id)
    // landing between that check and this write would otherwise still let
    // the message through, undermining the one guarantee this gate exists
    // for. Same atomic-fold idiom handleMyAvatar/handleInstances etc. already
    // use for this exact race shape (#801/#929/#1327/#960/#456/#1772/#1773):
    // the eager assert above stays for the common-case clean 403, and this
    // WHERE EXISTS on the INSERT itself is the real race guard.
    const insertResult = await db.prepare(`
      INSERT INTO direct_messages (message_id, sender_user_id, recipient_user_id, text)
      SELECT ?, ?, ?, ? WHERE EXISTS (
        SELECT 1 FROM friendships
        WHERE status = 'accepted'
          AND ((requester_user_id = (SELECT user_id FROM builders WHERE builder_id = ?)
                AND recipient_user_id = (SELECT user_id FROM builders WHERE builder_id = ?))
            OR (requester_user_id = (SELECT user_id FROM builders WHERE builder_id = ?)
                AND recipient_user_id = (SELECT user_id FROM builders WHERE builder_id = ?)))
      )
    `).bind(
      messageId, senderUserId, recipientUserId, text,
      senderBuilderId, recipientBuilderId, recipientBuilderId, senderBuilderId,
    ).run();
    if (insertResult.meta.changes === 0) {
      throw new HttpError('You can only message friends.', 403);
    }
    // Same "no passive way to find out" gap #319 already fixed for friend
    // requests — best-effort, after the write it's about, not batched
    // atomically with it.
    await fireNotification(db, recipientBuilderId, `${sessionBuilder.label} sent you a message.`, null, 'messages');
    const row = await db.prepare('SELECT * FROM direct_messages WHERE message_id = ?').bind(messageId).first();
    return json({ message: directMessageFromRow(row, await builderIdsForUsers(db, [senderUserId, recipientUserId])) }, 201);
  }

  if (request.method === 'POST' && route.length === 2 && route[1] === 'mark-read') {
    // withBuilderId always comes from the request body here (unlike a
    // single-row PATCH by id) since this marks a whole thread's worth of
    // received messages read in one call, mirroring POST
    // /api/notifications/mark-all-read's own bulk shape.
    const sessionBuilder = await requireIdVerifiedSessionBuilder(request, db);
    // #1889: session -> rate limit -> readJson -> validate, matching the
    // dominant order this file's other mutating endpoints use (e.g.
    // friendships' PATCH/DELETE, calendar events, sign posts).
    await checkRateLimit(db, `direct-message-mark-read:${sessionBuilder.user_id}`, DIRECT_MESSAGE_MARK_READ_RATE_LIMIT_MAX);
    const input = await readJson(request);
    const withBuilderId = stringValue(input.withBuilderId, 'withBuilderId');
    // #3146: see the GET above; an id that no longer resolves has nothing to mark.
    const withUserId = await userIdForBuilder(db, withBuilderId);
    if (withUserId) {
      await db.prepare(`
        UPDATE direct_messages SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE recipient_user_id = ? AND sender_user_id = ? AND read_at IS NULL
      `).bind(sessionBuilder.user_id, withUserId).run();
    }
    return json({ ok: true });
  }

  return json({ error: 'Not found' }, 404);
}

// Exported for worker/index.js's own exportSocialSection (handleExportData)
// -- see that function's own call site for why it stays there.
// #3146: stored against the two accounts. senderBuilderId/recipientBuilderId
// stay in the wire shape (the friends list, the thread query and the send
// body all still address people by builder id) and are each person's CURRENT
// builder profile, from `builderIdByUser` (Map<userId, builderId>, see
// builderIdsForUsers); null when that person has none (deleted, or reset
// and not yet recreated). senderUserId/recipientUserId are the stable ids.
export function directMessageFromRow(row, builderIdByUser = new Map()) {
  return {
    messageId: row.message_id,
    senderUserId: row.sender_user_id,
    recipientUserId: row.recipient_user_id,
    senderBuilderId: builderIdByUser.get(row.sender_user_id) ?? null,
    recipientBuilderId: builderIdByUser.get(row.recipient_user_id) ?? null,
    text: row.text,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}
