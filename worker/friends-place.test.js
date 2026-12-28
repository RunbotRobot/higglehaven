// #5957: the friends map locates a friend's AVATAR, not their lándlet. GET /api/friendships carries `otherPlace` ({x, y}) for an accepted
// friend who is in the world right now and not flying, and nothing about any lándlet; no other read (a request's own answer, the data
// export) carries a position at all.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

async function becomeFriends(a, b) {
  const sent = await api('/friendships', a.session({
    method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }),
  }));
  const accepted = await api(`/friendships/${sent.body.friendship.friendshipId}`, b.session({
    method: 'PATCH', body: JSON.stringify({ status: 'accepted' }),
  }));
  return { sent, accepted };
}

async function setPresence(builder, { x, y, flying = 0, ageMs = 0, landletId = null }) {
  await env.DB.prepare(`
    INSERT INTO avatar_presence (user_id, landlet_id, x, y, z, heading, flying, updated_at)
    VALUES ((SELECT user_id FROM builders WHERE builder_id = ?), ?, ?, ?, 0, 0, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET landlet_id = excluded.landlet_id, x = excluded.x, y = excluded.y, flying = excluded.flying, updated_at = excluded.updated_at
  `).bind(builder.builderId, landletId, x, y, flying, new Date(Date.now() - ageMs).toISOString()).run();
}

const friendRow = async (viewer) => (await api('/friendships', viewer.session())).body.friendships[0];

describe('the friends list says where a friend\'s avatar stands (#5957)', () => {
  it('gives an accepted friend\'s place, in metres, and never a lándlet', async () => {
    const alice = await signupBuilder('fp-alice');
    const bob = await signupBuilder('fp-bob');
    // Bob owns a lándlet; it must not show up in any form.
    await env.DB.prepare("INSERT INTO landlets (landlet_id, name, owner_builder_id, status) VALUES ('fp-bob-landlet', 'Bob Landlet', ?, 'claimed')")
      .bind(bob.builderId).run();
    const { accepted } = await becomeFriends(alice, bob);
    expect(accepted.body.friendship.otherPlace).toBeNull(); // a request's own answer carries no position
    expect(await friendRow(alice)).toMatchObject({ status: 'accepted', otherPlace: null }); // Bob is not in the world

    await setPresence(bob, { x: 120.5, y: -40.25 });
    const row = await friendRow(alice);
    expect(row.otherPlace).toEqual({ x: 120.5, y: -40.25 });
    expect(row).not.toHaveProperty('otherLandlet');
    expect(JSON.stringify(row)).not.toContain('fp-bob-landlet');

    // Bob sees Alice as not in the world (she reported nothing); the read is relative to each viewer.
    expect((await friendRow(bob)).otherPlace).toBeNull();
  });

  it('is empty for a stale row, a flying friend, and a friend who has blocked or is blocked', async () => {
    const alice = await signupBuilder('fp2-alice');
    const bob = await signupBuilder('fp2-bob');
    await becomeFriends(alice, bob);

    await setPresence(bob, { x: 1, y: 2, ageMs: 60_000 });
    expect((await friendRow(alice)).otherPlace).toBeNull(); // last report a minute ago: not in the world now

    await setPresence(bob, { x: 1, y: 2, flying: 1 });
    expect((await friendRow(alice)).otherPlace).toBeNull(); // a flying avatar is shown to nobody

    await setPresence(bob, { x: 1, y: 2 });
    expect((await friendRow(alice)).otherPlace).toEqual({ x: 1, y: 2 });

    const blocked = await api('/blocks', alice.session({ method: 'POST', body: JSON.stringify({ builderId: bob.builderId }) }));
    expect([200, 201]).toContain(blocked.response.status);
    const afterBlock = (await api('/friendships', alice.session())).body.friendships;
    const bobAfter = (await api('/friendships', bob.session())).body.friendships;
    // However the friendship itself is kept, nobody learns a position across a block, from either side.
    for (const rows of [afterBlock, bobAfter]) {
      for (const r of rows) expect(r.otherPlace ?? null).toBeNull();
    }
  });

  it('never shows a position for a pending request or in the data export', async () => {
    const alice = await signupBuilder('fp3-alice');
    const bob = await signupBuilder('fp3-bob');
    await setPresence(bob, { x: 7, y: 8 });
    const sent = await api('/friendships', alice.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: bob.builderId }),
    }));
    expect(sent.body.friendship.otherPlace).toBeNull();
    expect((await friendRow(alice)).otherPlace).toBeNull(); // still pending

    await api(`/friendships/${sent.body.friendship.friendshipId}`, bob.session({
      method: 'PATCH', body: JSON.stringify({ status: 'accepted' }),
    }));
    expect((await friendRow(alice)).otherPlace).toEqual({ x: 7, y: 8 });
    const exported = await api('/auth/export-data', alice.session());
    expect(exported.body.social.friendships[0].otherPlace).toBeNull(); // a live position is never part of an export
  });
});
