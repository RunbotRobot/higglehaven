// #5659 (leaf of #5654): what one presence poll reads must not grow with the number of accounts. Every poll looks up the assistants
// on shift, and that lookup read every fleet account (walking every user to find them). Own file: it sets env.FLEET_ACCESS_KEY to
// mint fleet accounts through fleet-login, as worker/assistant-chat.test.js does.
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { api, extractSessionCookie, withSession, signupAdmin, signupBuilder, createGreenbeltLandletAs } from './test-helpers.js';

const FLEET_KEY = 'test-fleet-access-key-presence-read-cost';
const LANDLET = 'presence-read-cost-greenbelt';
let person;
let juniper;

async function fleetLogin(name) {
  const response = await SELF.fetch('https://higglehaven.test/api/auth/fleet-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-fleet-key': FLEET_KEY, 'cf-connecting-ip': `test-${crypto.randomUUID()}` },
    body: JSON.stringify({ name }),
  });
  expect(response.status).toBe(200);
  const body = await response.json();
  return { userId: body.user.userId, session: (options) => withSession(extractSessionCookie(response), options) };
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.FLEET_ACCESS_KEY = FLEET_KEY;
  const admin = await signupAdmin('presence-cost-admin');
  await createGreenbeltLandletAs(admin.session, LANDLET);
  person = await signupBuilder('presence-cost-person');
  juniper = await fleetLogin('assistant-juniper');
  expect((await api('/assistant-inbox/heartbeat', juniper.session({ method: 'POST', body: '{}' }))).response.status).toBe(200);
  // The person stands on the only greenbelt lándlet, which is therefore the assistant's spot.
  const stood = await api('/presence', person.session({ method: 'POST', body: JSON.stringify({ landletId: LANDLET, x: 0, y: 0, z: 0, heading: 0 }) }));
  expect(stood.response.status).toBe(200);
});
afterAll(() => { env.FLEET_ACCESS_KEY = undefined; });

// One poll as the page makes it, with the rows the whole request read (the `x-server-timing` answer, #4542).
async function poll() {
  const { response, body } = await api('/presence', person.session({ headers: { 'x-server-timing': '1' } }));
  expect(response.status).toBe(200);
  const rows = /d1rows;dur=0;desc="(\d+) rows read"/.exec(response.headers.get('server-timing') || '');
  expect(rows).not.toBeNull();
  return { avatars: body.avatars, rowsRead: Number(rows[1]) };
}

describe('what a presence poll reads (#5659)', () => {
  it('shows the assistant on shift, and reads no more when there are more accounts', async () => {
    const before = await poll();
    expect(before.avatars.map((avatar) => avatar.assistant?.name ?? null)).toContain('Juniper');

    // Twelve coding sessions' accounts and twenty ordinary people join the site. None of them is near.
    for (let i = 2; i < 14; i += 1) await fleetLogin(`higglehaven${i}`);
    for (let i = 0; i < 20; i += 1) await signupBuilder(`presence-cost-other-${i}`);

    const after = await poll();
    expect(after.avatars.map((avatar) => avatar.assistant?.name ?? null)).toContain('Juniper');
    // Measured: 25 before and 26 after with the names asked for by index; 18 before and 83 after when every fleet account was read.
    expect(after.rowsRead).toBeLessThanOrEqual(before.rowsRead + 3);
    expect(after.rowsRead).toBeLessThan(40);
  });

  it('asks for the assistants on shift through the username index', async () => {
    const { results } = await env.DB.prepare(
      "EXPLAIN QUERY PLAN SELECT users.user_id FROM users JOIN builders ON builders.user_id = users.user_id LEFT JOIN assistant_shifts ON assistant_shifts.user_id = users.user_id WHERE users.is_fleet = 1 AND users.username COLLATE NOCASE IN ('Juniper', 'Clover') AND (assistant_shifts.last_seen_at >= 'x' OR users.assistant_seen_at >= 'x')",
    ).all();
    expect(results.map((row) => row.detail).join(' ')).toContain('idx_users_username_nocase');
  });
});

// #5654: rows written have their own daily allowance (100,000), and a person alone polls and reports about twenty times a minute
// each. This pins what one of each writes, so a change that adds a write to either is seen.
describe('what a presence poll and a report write (#5654)', () => {
  const written = (response) => Number(/d1written;dur=0;desc="(\d+) rows written"/.exec(response.headers.get('server-timing') || '')?.[1]);

  it('a poll writes its rate-limit counter and nothing else; a report writes that and the person\'s own row', async () => {
    const polled = await api('/presence', person.session({ headers: { 'x-server-timing': '1' } }));
    expect(polled.response.status).toBe(200);
    const reported = await api('/presence', person.session({ method: 'POST', headers: { 'x-server-timing': '1' }, body: JSON.stringify({ landletId: LANDLET, x: 1, y: 1, z: 0, heading: 0 }) }));
    expect(reported.response.status).toBe(200);
    // Measured: 2 for a poll (the counter and its index entry), 4 for a report (that and the presence row with its index entry).
    // At twenty of each a minute that is 120 rows a minute for one person alone, so about fourteen person-hours a day of presence
    // by itself use the day's 100,000.
    expect([written(polled.response), written(reported.response)]).toEqual([2, 4]);
  });
});
