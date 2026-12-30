// #1099 (sub-issue of #1095, the multiplayer-presence tracking issue):
// GET /presence, the read side of live avatar positions. #1098's own POST
// endpoint (the only writer of avatar_presence) isn't built yet, so these
// tests seed rows directly via env.DB, the same "insert the state a real
// write would have produced" shortcut worker/seller-feedback.test.js's own
// createPurchase helper already uses for a dependency that doesn't exist
// yet.
import {
  applyD1Migrations, env,
} from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from './index.js';
import {
  api, signupBuilder,
} from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

// #3147: rate-limit buckets and stored rows are keyed on the account.
async function userIdOf(builder) {
  return (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(builder.builderId).first()).user_id;
}

// Each lándlet these tests name stands a kilometre from the last, and a person given no place stands on their lándlet's own spot.
// Since #5782 the near ring also holds anyone within 48 m in another area, so people the tests mean to be elsewhere have to be elsewhere.
const landletSpots = new Map();
function spotOf(landletId) {
  if (!landletSpots.has(landletId)) landletSpots.set(landletId, 100000 + landletSpots.size * 1000);
  return landletSpots.get(landletId);
}
async function setPresence(builderId, {
  landletId, x = spotOf(landletId), y = 0, z = 0, heading = 0, flying = false, updatedAt = new Date().toISOString(),
} = {}) {
  await env.DB.prepare(`
    INSERT INTO avatar_presence (user_id, landlet_id, x, y, z, heading, flying, updated_at)
    VALUES ((SELECT user_id FROM builders WHERE builder_id = ?), ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET
      landlet_id = excluded.landlet_id, x = excluded.x, y = excluded.y, z = excluded.z,
      heading = excluded.heading, flying = excluded.flying, updated_at = excluded.updated_at
  `).bind(builderId, landletId, x, y, z, heading, flying ? 1 : 0, updatedAt).run();
}

describe('Avatar presence (#1095)', () => {
  describe('GET /presence', () => {
    it('requires a session', async () => {
      const anon = await api('/presence');
      expect(anon.response.status).toBe(401);
    });

    it('returns an empty list when the caller has no presence row of their own', async () => {
      const builder = await signupBuilder('presence-no-own-presence');
      const got = await api('/presence', builder.session());
      expect(got.response.status).toBe(200);
      expect(got.body.avatars).toEqual([]);
    });

    it('returns an empty list when the caller\'s own presence is stale', async () => {
      const viewer = await signupBuilder('presence-stale-own-viewer');
      const other = await signupBuilder('presence-stale-own-other');
      await setPresence(viewer.builderId, {
        landletId: 'presence-landlet-stale-own', updatedAt: new Date(Date.now() - 60_000).toISOString(),
      });
      await setPresence(other.builderId, { landletId: 'presence-landlet-stale-own' });

      const got = await api('/presence', viewer.session());
      expect(got.response.status).toBe(200);
      expect(got.body.avatars).toEqual([]);
    });

    it('returns another builder\'s position in the caller\'s own landlet, excluding the caller\'s own row', async () => {
      const viewer = await signupBuilder('presence-viewer');
      const other = await signupBuilder('presence-other');
      const elsewhere = await signupBuilder('presence-elsewhere');
      await setPresence(viewer.builderId, { landletId: 'presence-landlet-1', x: 1, y: 2, z: 3 });
      await setPresence(other.builderId, {
        landletId: 'presence-landlet-1', x: 4, y: 5, z: 6, heading: 90,
      });
      await setPresence(elsewhere.builderId, { landletId: 'presence-landlet-2' });

      const got = await api('/presence', viewer.session());
      expect(got.response.status).toBe(200);
      expect(got.body.avatars).toEqual([{
        userId: await userIdOf(other),
        builderId: other.builderId,
        farId: expect.stringMatching(/^[0-9a-f]{12}$/), // #5782: the far ring's id for the same person
        landletId: 'presence-landlet-1',
        x: 4,
        y: 5,
        z: 6,
        heading: 90,
        flying: false,
        afk: false, // #4390
        engaged: false, // #4390
        updatedAt: expect.any(String),
        equippedAvatar: null, // #2045: default body when nothing custom is equipped
        equippedAnimation: null, // #2045: the avatar's own clips when no animation is equipped
      }]);
    });

    // #2269: the landlet to query comes from the caller's own last-reported
    // presence row, never a client-supplied parameter -- confirms a
    // `landletId` on the query string (the exploit this issue describes:
    // enumerate landlet ids via the public GET /api/landlets, then poll
    // this endpoint for any of them) is silently ignored rather than
    // trusted.
    it('ignores a client-supplied landletId query param and uses the caller\'s own presence instead', async () => {
      const viewer = await signupBuilder('presence-spoof-viewer');
      const inMyLandlet = await signupBuilder('presence-spoof-real-other');
      const inSpoofedLandlet = await signupBuilder('presence-spoof-target-other');
      await setPresence(viewer.builderId, { landletId: 'presence-landlet-real' });
      await setPresence(inMyLandlet.builderId, { landletId: 'presence-landlet-real' });
      await setPresence(inSpoofedLandlet.builderId, { landletId: 'presence-landlet-spoof-target' });

      const got = await api('/presence?landletId=presence-landlet-spoof-target', viewer.session());
      expect(got.response.status).toBe(200);
      expect(got.body.avatars).toHaveLength(1);
      expect(got.body.avatars[0].builderId).toBe(inMyLandlet.builderId);
    });

    // #2043: docs/SPEC.md's "Flying avatars are invisible to other users" --
    // withheld here, server-side, same as a stale report just below, rather
    // than left to the client's own rendering discretion.
    it('excludes a flying builder\'s position from the nearby list', async () => {
      const viewer = await signupBuilder('presence-flying-viewer');
      const flyer = await signupBuilder('presence-flying-other');
      const grounded = await signupBuilder('presence-flying-grounded');
      await setPresence(viewer.builderId, { landletId: 'presence-landlet-flying' });
      await setPresence(flyer.builderId, { landletId: 'presence-landlet-flying', flying: true });
      await setPresence(grounded.builderId, { landletId: 'presence-landlet-flying', flying: false });

      const got = await api('/presence', viewer.session());
      expect(got.response.status).toBe(200);
      expect(got.body.avatars).toHaveLength(1);
      expect(got.body.avatars[0].builderId).toBe(grounded.builderId);
    });

    it('excludes a stale position report from someone else', async () => {
      const viewer = await signupBuilder('presence-stale-viewer');
      const stale = await signupBuilder('presence-stale-other');
      await setPresence(viewer.builderId, { landletId: 'presence-landlet-stale' });
      await setPresence(stale.builderId, {
        landletId: 'presence-landlet-stale', updatedAt: new Date(Date.now() - 60_000).toISOString(),
      });

      const got = await api('/presence', viewer.session());
      expect(got.response.status).toBe(200);
      expect(got.body.avatars).toEqual([]);
    });

    // #1438: unlike every sibling list endpoint, this query had no LIMIT at
    // all — a landlet with many concurrent visitors would return every one
    // of them in a single response, and the client spawns a real avatar
    // mesh group per entry on every poll tick.
    it('caps the number of nearby avatars returned, favoring the most recently updated', async () => {
      const viewer = await signupBuilder('presence-cap-viewer');
      await setPresence(viewer.builderId, { landletId: 'presence-landlet-cap' });
      // Bulk-fabricating 205 other builders via real signup (password
      // hashing per account) is far too slow for a single test — insert
      // the `builders` rows directly instead, the same "produce the state
      // a real write would have, skip the expensive path" shortcut this
      // file's own setPresence already takes for avatar_presence itself.
      const otherBuilderIds = Array.from({ length: 205 }, () => `builder-presence-cap-${crypto.randomUUID()}`);
      // #3147: presence is keyed on the account, so each fabricated builder
      // needs a users row behind it (a builder with no account has no presence).
      for (const builderId of otherBuilderIds) {
        const fabricatedUserId = `user-${builderId}`;
        await env.DB.prepare('INSERT INTO users (user_id, email, username, password_hash) VALUES (?, ?, ?, ?)')
          .bind(fabricatedUserId, `${builderId}@example.test`, builderId, 'x').run();
        await env.DB.prepare('INSERT INTO builders (builder_id, label, user_id) VALUES (?, ?, ?)')
          .bind(builderId, builderId, fabricatedUserId).run();
      }
      const base = Date.now();
      for (const [i, builderId] of otherBuilderIds.entries()) {
        await setPresence(builderId, {
          landletId: 'presence-landlet-cap',
          updatedAt: new Date(base - i * 10).toISOString(),
        });
      }

      const got = await api('/presence', viewer.session());
      expect(got.response.status).toBe(200);
      expect(got.body.avatars).toHaveLength(200);
      const returnedIds = new Set(got.body.avatars.map((a) => a.builderId));
      // The 200 most recently updated reports (i.e. the smallest indices
      // above, since each subsequent one is 10ms older) should all be
      // present; the 5 stalest should have been dropped by the cap.
      for (let i = 0; i < 200; i += 1) expect(returnedIds.has(otherBuilderIds[i])).toBe(true);
      for (let i = 200; i < 205; i += 1) expect(returnedIds.has(otherBuilderIds[i])).toBe(false);
    });

    // #1767: this GET had no rate limit at all, unlike its own POST
    // sibling (worker/avatar-presence.test.js's own "rate-limits repeated
    // position reports" test) -- same direct-table-seeding shortcut that
    // test already uses, for the same reason (looping real HTTP calls to
    // exhaust the window would be needlessly slow).
    it('rate-limits repeated nearby-avatar polls from the same builder', async () => {
      const viewer = await signupBuilder('presence-nearby-rate-limit');
      const bucketKey = `presence-nearby:${await userIdOf(viewer)}`;
      const now = Date.now();
      await env.DB.prepare(
        'INSERT INTO rate_limit_counters (bucket_key, window_start, count) VALUES (?, ?, 1499)',
      ).bind(bucketKey, Math.floor(now / (15 * 60 * 1000)) * 15 * 60 * 1000).run();

      const atLimit = await api('/presence', viewer.session());
      expect(atLimit.response.status).toBe(200);

      const limited = await api('/presence', viewer.session());
      expect(limited.response.status).toBe(429);
    });
  });

  // #1176 (sub-issue of #1174, spawn flow's "Go to Last Location" button):
  // unlike GET /presence above, this is the caller's own row, with no
  // landletId required and no staleness filter — "wherever I was last,"
  // however long ago that was.
  describe('GET /presence/me', () => {
    it('requires a session', async () => {
      const anon = await api('/presence/me');
      expect(anon.response.status).toBe(401);
    });

    it('returns null when the caller has never reported a position', async () => {
      const builder = await signupBuilder('presence-me-none');
      const got = await api('/presence/me', builder.session());
      expect(got.response.status).toBe(200);
      expect(got.body.presence).toBeNull();
    });

    it('returns the caller\'s own last-reported row, even if long stale', async () => {
      const builder = await signupBuilder('presence-me-stale-ok');
      await setPresence(builder.builderId, {
        landletId: 'presence-me-landlet', x: 7, y: 8, z: 9, heading: 45,
        updatedAt: new Date(Date.now() - 86_400_000).toISOString(),
      });

      const got = await api('/presence/me', builder.session());
      expect(got.response.status).toBe(200);
      expect(got.body.presence).toEqual({
        userId: await userIdOf(builder),
        builderId: builder.builderId,
        landletId: 'presence-me-landlet',
        x: 7,
        y: 8,
        z: 9,
        heading: 45,
        flying: false,
        afk: false, // #4390
        engaged: false, // #4390
        updatedAt: expect.any(String),
      });
    });

    // Unlike GET /presence above, GET /presence/me never filters by flying
    // -- it's always the caller's own row, flying or not.
    it('returns the caller\'s own row even while flying', async () => {
      const builder = await signupBuilder('presence-me-flying');
      await setPresence(builder.builderId, { landletId: 'presence-me-flying-landlet', flying: true });

      const got = await api('/presence/me', builder.session());
      expect(got.response.status).toBe(200);
      expect(got.body.presence.flying).toBe(true);
    });

    it('never returns another builder\'s row', async () => {
      const builder = await signupBuilder('presence-me-isolation-self');
      const other = await signupBuilder('presence-me-isolation-other');
      await setPresence(other.builderId, { landletId: 'presence-me-landlet-2', x: 1, y: 1, z: 1 });

      const got = await api('/presence/me', builder.session());
      expect(got.response.status).toBe(200);
      expect(got.body.presence).toBeNull();
    });
  });
});
