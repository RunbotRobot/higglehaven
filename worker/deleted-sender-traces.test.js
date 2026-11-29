// #4836, #4837 (found walking #4818): what a deleted account leaves in another person's message badge and Notices.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

const TEST_PASSWORD = 'a fine long password here'; // every signup*() helper in test-helpers.js uses this one

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

async function signupIdVerifiedBuilder(label) {
  const builder = await signupBuilder(label);
  await env.DB.prepare("UPDATE users SET trust_tier = 'id_verified' WHERE user_id = (SELECT user_id FROM builders WHERE builder_id = ?)")
    .bind(builder.builderId).run();
  return builder;
}

async function becomeFriends(a, b) {
  const sent = await api('/friendships', a.session({ method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }) }));
  await api(`/friendships/${sent.body.friendship.friendshipId}`, b.session({ method: 'PATCH', body: JSON.stringify({ status: 'accepted' }) }));
}

const send = (from, to, text) => api('/direct-messages', from.session({
  method: 'POST', body: JSON.stringify({ recipientBuilderId: to.builderId, text }),
}));
const unread = async (person) => (await api('/direct-messages/unread-count', person.session())).body.count;
const noticeTexts = async (person) => (await api('/notifications', person.session())).body.notifications.map((n) => n.message);
const deleteAccount = (person) => api('/auth/delete-account', person.session({ method: 'POST', body: JSON.stringify({ password: TEST_PASSWORD }) }));

describe('a deleted sender leaves nothing the recipient cannot clear (#4836)', () => {
  it('stops counting the deleted sender\'s unread message, and keeps counting a live sender\'s', async () => {
    const leaver = await signupIdVerifiedBuilder('trace-badge-leaver');
    const stayer = await signupIdVerifiedBuilder('trace-badge-stayer');
    const reader = await signupIdVerifiedBuilder('trace-badge-reader');
    await becomeFriends(leaver, reader);
    await becomeFriends(stayer, reader);
    expect((await send(leaver, reader, 'bye soon')).response.status).toBe(201);
    expect((await send(stayer, reader, 'still here')).response.status).toBe(201);
    expect(await unread(reader)).toBe(2);

    expect((await deleteAccount(leaver)).response.status).toBe(200);

    expect(await unread(reader)).toBe(1); // only the message from someone who can still be answered
    // The message itself is kept (docs/API.md: the other person's history survives).
    const kept = await env.DB.prepare("SELECT COUNT(*) AS n FROM direct_messages WHERE text = 'bye soon'").first();
    expect(kept.n).toBe(1);
  });
});

describe('Notices no longer name a deleted person (#4837)', () => {
  it('rewrites "<name> sent you a message." and "... a friend request." for the account that left, and leaves other people\'s alone', async () => {
    const leaver = await signupIdVerifiedBuilder('trace-notice-leaver');
    const stayer = await signupIdVerifiedBuilder('trace-notice-stayer');
    const reader = await signupIdVerifiedBuilder('trace-notice-reader');
    await becomeFriends(leaver, reader);
    await becomeFriends(stayer, reader);
    expect((await send(leaver, reader, 'hello')).response.status).toBe(201);
    expect((await send(stayer, reader, 'hello too')).response.status).toBe(201);
    const before = await noticeTexts(reader);
    expect(before.some((t) => t.startsWith('trace-notice-leaver '))).toBe(true);

    expect((await deleteAccount(leaver)).response.status).toBe(200);

    const after = await noticeTexts(reader);
    expect(after.some((t) => t.includes('trace-notice-leaver'))).toBe(false);
    expect(after).toContain('Someone who has left higglehaven sent you a message.');
    expect(after).toContain('Someone who has left higglehaven sent you a friend request.');
    // A person who stayed keeps their name on their notice.
    expect(after.some((t) => t.startsWith('trace-notice-stayer '))).toBe(true);
  });
});
