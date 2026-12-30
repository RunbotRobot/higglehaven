// #5782: the near ring reaches a person who stands close by in ANOTHER area. An area is one lándlet (or, on open ground, a square and
// the eight around it), so someone on the next lándlet a few metres off used to be a far figure. Own file (own D1), and its people
// stand far from everyone else's.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin, createGreenbeltLandletAs } from './test-helpers.js';
import { reachUserIds, farRingFor, NEAR_REACH_M, NEAR_REACH_CAP, FAR_LOOK_ASSISTANT, SNAPSHOT_KEY } from './lib/far-presence.js';
import { PRESENCE_NEAR_REACH_M } from '../shared/presence-area.js';

const NOW = Date.parse('2026-12-30T12:00:00Z');

describe('who is within reach, cut from the snapshot', () => {
  const self = { userId: 'me', areaId: 'lot-a', x: 0, y: 0 };

  it('is everyone within 48 m whatever their area, nearest first, never the caller or an assistant', () => {
    const rows = [
      ['me', 'lot-a', 0, 0, 0, 0, null],
      ['next-door', 'lot-b', 20, 0, 0, 0, null],
      ['same-lot', 'lot-a', 5, 0, 0, 0, 'own'], // the snapshot is a few seconds old: they may have stepped out since
      ['at-the-edge', 'lot-c', 0, NEAR_REACH_M, 0, 0, null],
      ['just-past', 'lot-c', 0, NEAR_REACH_M + 0.5, 0, 0, null],
      ['juniper', 'lot-b', 10, 0, 0, 0, FAR_LOOK_ASSISTANT],
    ];
    expect(reachUserIds(rows, self)).toEqual(['same-lot', 'next-door', 'at-the-edge']);
    expect(NEAR_REACH_M).toBe(PRESENCE_NEAR_REACH_M); // one figure for the server and the page
  });

  it('is capped, and empty for a caller with no place', () => {
    const crowd = Array.from({ length: 30 }, (_, i) => [`u${i}`, 'lot-b', i, 0, 0, 0, null]);
    expect(reachUserIds(crowd, self)).toEqual(Array.from({ length: NEAR_REACH_CAP }, (_, i) => `u${i}`));
    expect(reachUserIds(crowd, { userId: 'me', areaId: 'lot-a', x: null, y: 0 })).toEqual([]);
    expect(reachUserIds(null, self)).toEqual([]);
  });

  it('the far ring leaves out whoever the near ring reaches, and an assistant standing that close, and nobody else', async () => {
    const rows = [
      ['me', 'lot-a', 0, 0, 0, 0, null],
      ['next-door', 'lot-b', 20, 0, 0, 0, null],
      ['juniper-close', 'lot-b', 30, 0, 0, 0, FAR_LOOK_ASSISTANT],
      ['across-the-road', 'lot-c', 80, 0, 0, 0, null],
      ['juniper-far', 'lot-d', 200, 0, 0, 0, FAR_LOOK_ASSISTANT],
    ];
    const ring = await farRingFor(rows, self, new Set(), { nowMs: NOW });
    expect(ring.map((p) => [p.x, p.look ?? null])).toEqual([[80, null], [200, 'assistant']]);
    // Past the cap of the near ring's reach, a person close by is still drawn, from far off.
    const crowd = [['me', 'lot-a', 0, 0, 0, 0, null], ...Array.from({ length: NEAR_REACH_CAP + 2 }, (_, i) => [`u${i}`, 'lot-b', i + 1, 0, 0, 0, null])];
    expect((await farRingFor(crowd, self, new Set(), { nowMs: NOW })).map((p) => p.x)).toEqual([NEAR_REACH_CAP + 1, NEAR_REACH_CAP + 2]);
  });
});

describe('GET and POST /api/presence: a person close by in another area', () => {
  let me;
  let neighbour;
  let passerby;
  const LOT_A = 'reach-lot-a';
  const LOT_B = 'reach-lot-b';
  const BASE = 40000; // far from every other file's people
  const report = (who, body) => api('/presence', who.session({ method: 'POST', body: JSON.stringify({ z: 0, heading: 0, ...body }) }));
  const near = async (who) => (await api('/presence', who.session())).body.avatars.map((avatar) => avatar.builderId);
  // Who is within reach is cut from a snapshot kept for a few seconds. A test that has just moved someone turns it over by hand.
  const turnSnapshotOver = () => caches.default.delete(new Request(SNAPSHOT_KEY));

  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    const admin = await signupAdmin('reach-admin');
    await createGreenbeltLandletAs(admin.session, LOT_A);
    await createGreenbeltLandletAs(admin.session, LOT_B);
    me = await signupBuilder('reach-me');
    neighbour = await signupBuilder('reach-neighbour');
    passerby = await signupBuilder('reach-passerby');
  });

  it('someone 20 m away on the next lándlet is in the near ring, each way, with their fresh place; someone 60 m away is not', async () => {
    await report(me, { landletId: LOT_A, x: BASE, y: 0 });
    await report(neighbour, { landletId: LOT_B, x: BASE + 20, y: 0 });
    await report(passerby, { landletId: LOT_B, x: BASE + 60, y: 0 });
    await turnSnapshotOver();
    expect(await near(me)).toEqual([neighbour.builderId]);
    expect(await near(neighbour)).toEqual(expect.arrayContaining([me.builderId, passerby.builderId])); // one in reach, one on their own lándlet
    expect(await near(passerby)).toEqual([neighbour.builderId]);
    // The report that asks who is near answers the same, and the far ring does not draw the neighbour a second time.
    const asked = await report(me, { landletId: LOT_A, x: BASE, y: 0, nearby: true, far: true });
    expect(asked.body.avatars.map((avatar) => [avatar.builderId, avatar.x])).toEqual([[neighbour.builderId, BASE + 20]]);
    expect(asked.body.avatars[0].farId).toMatch(/^[0-9a-f]{12}$/);
    expect(asked.body.far.map((p) => p.x)).toEqual([BASE + 60]);
  });

  it('on open ground too: someone on a lándlet 10 m from a person standing on a square of ground', async () => {
    await report(me, { landletId: 'cell:700:0', x: 700 * 64 + 5, y: 5 });
    await report(neighbour, { landletId: LOT_B, x: 700 * 64 + 15, y: 5 });
    await report(passerby, { landletId: LOT_B, x: BASE + 60, y: 0 });
    // Until the snapshot turns over, the person who has just come close is not found: a few seconds at most, on the live site.
    expect(await near(me)).toEqual([]);
    await turnSnapshotOver();
    expect(await near(me)).toEqual([neighbour.builderId]);
  });

  it('someone who steps off the caller\'s own lándlet onto the next stays in the near ring, though the snapshot still has them where they were', async () => {
    await report(me, { landletId: LOT_A, x: BASE, y: 0 });
    await report(neighbour, { landletId: LOT_A, x: BASE + 6, y: 0 });
    await turnSnapshotOver();
    expect(await near(me)).toEqual([neighbour.builderId]); // by the lándlet they share; this read also fills the snapshot
    await report(neighbour, { landletId: LOT_B, x: BASE + 9, y: 0 });
    const after = await api('/presence', me.session());
    expect(after.body.avatars.map((avatar) => [avatar.builderId, avatar.x, avatar.landletId])).toEqual([[neighbour.builderId, BASE + 9, LOT_B]]);
  });

  it('someone the snapshot still has close by, who has since gone far away, is not named at their new place', async () => {
    await report(me, { landletId: LOT_A, x: BASE, y: 0 });
    await report(neighbour, { landletId: LOT_B, x: BASE + 20, y: 0 });
    await report(passerby, { landletId: LOT_B, x: BASE + 60, y: 0 });
    await turnSnapshotOver();
    expect(await near(me)).toEqual([neighbour.builderId]); // this read fills the snapshot, with the neighbour 20 m away
    // They go to a friend ten kilometres off. The snapshot is not turned over: it still has them 20 m away.
    await report(neighbour, { landletId: 'cell:900:0', x: BASE + 10000, y: 0 });
    expect((await api('/presence', me.session())).body.avatars).toEqual([]);
    // The same for the report that asks who is near.
    const asked = await report(me, { landletId: LOT_A, x: BASE, y: 0, nearby: true });
    expect(asked.body.avatars).toEqual([]);
    // And someone who has only stepped a little way, still within reach, is named where they stand now.
    await report(neighbour, { landletId: LOT_B, x: BASE + 30, y: 0 });
    expect((await api('/presence', me.session())).body.avatars.map((avatar) => [avatar.builderId, avatar.x])).toEqual([[neighbour.builderId, BASE + 30]]);
    // Just past the edge by their fresh place: not named, though the snapshot has them inside.
    await report(neighbour, { landletId: LOT_B, x: BASE + PRESENCE_NEAR_REACH_M + 1, y: 0 });
    expect(await near(me)).toEqual([]);
  });

  it('a block stays silent within reach, and a person who is flying is shown to nobody', async () => {
    await report(me, { landletId: LOT_A, x: BASE, y: 0 });
    await report(neighbour, { landletId: LOT_B, x: BASE + 20, y: 0 });
    await turnSnapshotOver();
    expect(await near(me)).toEqual([neighbour.builderId]);
    // They take off: the snapshot still has them standing there, and the fresh read of them says otherwise.
    await report(neighbour, { landletId: LOT_B, x: BASE + 20, y: 0, flying: true });
    expect(await near(me)).toEqual([]);
    await report(neighbour, { landletId: LOT_B, x: BASE + 20, y: 0 });
    expect(await near(me)).toEqual([neighbour.builderId]);
    const userId = async (who) => (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(who.builderId).first()).user_id;
    await env.DB.prepare('INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (?, ?)').bind(await userId(neighbour), await userId(me)).run();
    expect(await near(me)).toEqual([]);
    expect(await near(neighbour)).toEqual([passerby.builderId]); // who shares their lándlet; never the person they blocked
  });
});
