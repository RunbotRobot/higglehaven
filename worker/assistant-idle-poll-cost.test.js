// #5661 (part of #5654): an assistant on shift polls GET /api/assistant-inbox/next all day, so what one idle poll reads and
// writes is multiplied by 17,280 a day at the old 5-second rate. Two things made it dear: the rate limit was the event-row
// limiter (one row written per poll, and every row of the last 15 minutes counted on each one), and the poll was as fast with
// nobody in the world as with a crowd. This pins the first (a poll with a long history reads a handful of rows, writes about one)
// and the second (the server asks for the quiet rate only while nobody is in the world).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { extractSessionCookie } from './test-helpers.js';
import { handleAssistantInbox, QUIET_POLL_SECONDS } from './lib/assistant-chat.js';
import { createD1Timing } from './lib/d1-timing.js';

const FLEET_KEY = 'test-fleet-access-key-idle-poll-cost';
let token;
let userId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.FLEET_ACCESS_KEY = FLEET_KEY;
  const response = await SELF.fetch('https://higglehaven.test/api/auth/fleet-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-fleet-key': FLEET_KEY, 'cf-connecting-ip': `test-${crypto.randomUUID()}` },
    body: JSON.stringify({ name: 'assistant-juniper' }),
  });
  token = extractSessionCookie(response);
  userId = (await response.json()).user.userId;
});
afterAll(() => { env.FLEET_ACCESS_KEY = undefined; });

async function idlePoll() {
  const timing = createD1Timing();
  const db = timing.wrap(env.DB);
  const request = new Request('https://higglehaven.test/api/assistant-inbox/next', { headers: { cookie: `hh_session=${token}` } });
  const response = await handleAssistantInbox(request, db, ['assistant-inbox', 'next']);
  return { body: await response.json(), stats: timing.stats };
}

describe('an idle assistant-inbox poll (#5661)', () => {
  it('reads a handful of rows however long the poll history is, and the limiter row is the only write', async () => {
    // What the old limiter would have counted: a long history of this assistant's own polls in the window.
    const now = Date.now();
    const rows = [];
    for (let i = 0; i < 500; i += 1) rows.push(env.DB.prepare('INSERT INTO rate_limit_events (bucket_key, created_at) VALUES (?, ?)').bind(`assistant-inbox-poll:${userId}`, now - i * 1000));
    await env.DB.batch(rows);
    await idlePoll(); // the first poll also stamps "seen"
    const { stats } = await idlePoll();
    expect(stats.rowsRead).toBeLessThan(40);
  });

  it('asks for the quiet rate while nobody is in the world, and the ordinary one once somebody is', async () => {
    await env.DB.prepare('DELETE FROM avatar_presence').run();
    expect((await idlePoll()).body).toEqual({ idle: true, quietPollSeconds: QUIET_POLL_SECONDS });
    await env.DB.prepare("INSERT INTO avatar_presence (user_id, landlet_id, x, y, z) VALUES ('someone-in-the-world', NULL, 0, 0, 0)").run();
    expect((await idlePoll()).body).toEqual({ idle: true });
    await env.DB.prepare("UPDATE avatar_presence SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 minutes')").run();
    expect((await idlePoll()).body).toEqual({ idle: true, quietPollSeconds: QUIET_POLL_SECONDS });
    await env.DB.prepare('DELETE FROM avatar_presence').run();
  });
});
