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

// #5654, #5674: rows written have their own daily allowance (100,000), and a person alone polls and reports about twenty times a
// minute each. D1 counts an index entry as a row written whenever an indexed column is in the SET list, changed or not; both
// calls used to rewrite one on every call (2 rows a poll, 4 a report). This pins what one of each writes now.
describe('what a presence poll and a report write (#5654, #5674)', () => {
  const written = (response) => Number(/d1written;dur=0;desc="(\d+) rows written"/.exec(response.headers.get('server-timing') || '')?.[1]);
  const report = (landletId, x = 1) => api('/presence', person.session({ method: 'POST', headers: { 'x-server-timing': '1' }, body: JSON.stringify({ landletId, x, y: 1, z: 0, heading: 0 }) }));

  it('a poll writes one row, its rate-limit count; a report from the same lándlet writes that and the person\'s own row', async () => {
    const polled = await api('/presence', person.session({ headers: { 'x-server-timing': '1' } }));
    expect(polled.response.status).toBe(200);
    const reported = await report(LANDLET);
    expect(reported.response.status).toBe(200);
    expect(reported.body.presence).toMatchObject({ landletId: LANDLET, x: 1 });
    // At twenty of each a minute that is 60 rows a minute for one person alone (it was 120).
    expect([written(polled.response), written(reported.response)]).toEqual([1, 2]);
  });

  it('a report from somewhere new still lands, and costs the index entry once', async () => {
    const moved = await report('cell:3:4', 7);
    expect(moved.response.status).toBe(200);
    expect(moved.body.presence).toMatchObject({ landletId: 'cell:3:4', x: 7 });
    expect(written(moved.response)).toBe(3); // the count, the row, and the lándlet index entry
    const again = await report('cell:3:4', 8);
    expect(again.body.presence).toMatchObject({ landletId: 'cell:3:4', x: 8 });
    expect(written(again.response)).toBe(2);
    // A lándlet that does not exist is refused exactly as before, and the row is left where it was.
    const bogus = await report('no-such-landlet-5674');
    expect(bogus.response.status).toBe(404);
    const mine = await api('/presence/me', person.session());
    expect(mine.body.presence).toMatchObject({ landletId: 'cell:3:4', x: 8 });
    expect((await report(LANDLET)).response.status).toBe(200); // back on the lándlet for anything that follows
  });

  // #5676: a person alone asks who is near in the report itself, so the page sends one request where it sent two.
  it('a report that asks who is near answers with the poll\'s own list, and writes what a plain report writes', async () => {
    const ask = (landletId) => api('/presence', person.session({ method: 'POST', headers: { 'x-server-timing': '1' }, body: JSON.stringify({ landletId, x: 1, y: 1, z: 0, heading: 0, nearby: true }) }));
    const polled = await api('/presence', person.session());
    expect(polled.body.avatars.length).toBeGreaterThan(0); // the assistant on shift stands on this lándlet
    const asked = await ask(LANDLET);
    expect(asked.response.status).toBe(200);
    expect(asked.body.presence).toMatchObject({ landletId: LANDLET, x: 1 });
    expect(asked.body.avatars).toEqual(polled.body.avatars);
    expect(written(asked.response)).toBe(2); // the report's count and the person's row; the poll's own count is not spent
    // A plain report carries no list, and a report from nowhere that asks is told nobody.
    expect((await report(LANDLET)).body.avatars).toBeUndefined();
    const nowhere = await ask(null);
    expect(nowhere.body.avatars).toEqual([]);
    expect((await report(LANDLET)).response.status).toBe(200);
  });

  it('the nearby read still finds a person on the same lándlet, through the narrower index', async () => {
    const { results } = await env.DB.prepare(
      "EXPLAIN QUERY PLAN SELECT user_id FROM avatar_presence WHERE landlet_id IN (?1) AND user_id != ?2 AND updated_at >= ?3 ORDER BY updated_at DESC LIMIT 200",
    ).bind(LANDLET, 'x', '2026-01-01').all();
    expect(results.map((row) => row.detail).join(' ')).toContain('idx_avatar_presence_landlet');
    const indexes = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('avatar_presence', 'rate_limit_counters')").all();
    expect(indexes.results.map((row) => row.name).filter((name) => !name.startsWith('sqlite_')).sort()).toEqual(['idx_avatar_presence_landlet']);
  });
});
