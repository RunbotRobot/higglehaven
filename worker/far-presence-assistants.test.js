// #5782: an assistant on shift is in the far ring. She reports no position of her own (the server places her), so the far ring's
// snapshot, which read only reported positions, never held her, and the owner could see Juniper only from the lándlet she stands on.
// Own file: it sets env.FLEET_ACCESS_KEY to mint a fleet account through fleet-login, as worker/presence-read-cost.test.js does.
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { api, extractSessionCookie, withSession, signupAdmin, signupBuilder, createGreenbeltLandletAs } from './test-helpers.js';
import { buildFarSnapshot, farRingFor } from './lib/far-presence.js';
import { ASSISTANT_SHIFT_STALE_AFTER_MS } from './lib/assistant-shift.js';

const FLEET_KEY = 'test-fleet-access-key-far-presence-assistants';
const LANDLET = 'far-assistants-greenbelt';
const CENTER = { x: 300, y: 40 };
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
const heartbeat = () => api('/assistant-inbox/heartbeat', juniper.session({ method: 'POST', body: '{}' }));
const report = (who, body) => api('/presence', who.session({ method: 'POST', body: JSON.stringify({ z: 0, heading: 0, ...body }) }));

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.FLEET_ACCESS_KEY = FLEET_KEY;
  const admin = await signupAdmin('far-assistants-admin');
  expect((await createGreenbeltLandletAs(admin.session, LANDLET, CENTER)).response.status).toBe(201);
  person = await signupBuilder('far-assistants-person');
  juniper = await fleetLogin('assistant-juniper');
  expect((await heartbeat()).response.status).toBe(200);
});
afterAll(() => { env.FLEET_ACCESS_KEY = undefined; });

describe('an assistant on shift, seen from far off', () => {
  it('is in the far ring of a person standing 300 m away on open ground, at her spot, though she reported no position', async () => {
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM avatar_presence WHERE user_id = ?').bind(juniper.userId).first()).n).toBe(0);
    const asked = await report(person, { landletId: 'cell:0:0', x: 5, y: 40, far: true });
    expect(asked.response.status).toBe(200);
    expect(asked.body.far).toHaveLength(1);
    const [her] = asked.body.far;
    // Her spot is within a few metres of the lándlet's centre, to a whole metre; she is named by the day's hash, never by her account.
    expect(Math.hypot(her.x - CENTER.x, her.y - CENTER.y)).toBeLessThan(10);
    expect(Number.isInteger(her.x) && Number.isInteger(her.y)).toBe(true);
    expect(her.id).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(asked.body.far)).not.toContain(juniper.userId);
    // #5782: she is drawn in her shirt from far off, as she is near.
    expect(her.look).toBe('assistant');
  });

  it('is one row of the snapshot, on her lándlet, and is not doubled if a position of hers is ever on record', async () => {
    const rows = await buildFarSnapshot(env.DB);
    const hers = rows.filter((row) => row[0] === juniper.userId);
    expect(hers).toHaveLength(1);
    expect(hers[0][1]).toBe(LANDLET);
    await env.DB.prepare(`INSERT INTO avatar_presence (user_id, landlet_id, x, y, z, heading, flying, afk, engaged, updated_at) VALUES (?, ?, 301, 41, 0, 0, 0, 0, 0, ?)`)
      .bind(juniper.userId, LANDLET, new Date().toISOString()).run();
    const withPosition = (await buildFarSnapshot(env.DB)).filter((row) => row[0] === juniper.userId);
    expect(withPosition).toHaveLength(1);
    expect([hers[0][6], withPosition[0][6]]).toEqual(['assistant', 'assistant']); // her shirt, wherever her row came from (#5782)
    await env.DB.prepare('DELETE FROM avatar_presence WHERE user_id = ?').bind(juniper.userId).run();
  });

  it('is left to the near ring for a person on her own lándlet, and is hidden either side of a block', async () => {
    const rows = await buildFarSnapshot(env.DB);
    const personId = (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(person.builderId).first()).user_id;
    const onHerLandlet = await farRingFor(rows, { userId: personId, areaId: LANDLET, x: CENTER.x, y: CENTER.y }, new Set());
    expect(onHerLandlet).toEqual([]);
    const fromAfar = { userId: personId, areaId: 'cell:0:0', x: 5, y: 40 };
    expect(await farRingFor(rows, fromAfar, new Set())).toHaveLength(1);
    expect(await farRingFor(rows, fromAfar, new Set([juniper.userId]))).toEqual([]);
  });

  it('is gone from the snapshot once she is off shift', async () => {
    const longAgo = new Date(Date.now() - ASSISTANT_SHIFT_STALE_AFTER_MS - 60_000).toISOString();
    await env.DB.prepare('UPDATE assistant_shifts SET last_seen_at = ? WHERE user_id = ?').bind(longAgo, juniper.userId).run();
    await env.DB.prepare('UPDATE users SET assistant_seen_at = ? WHERE user_id = ?').bind(longAgo, juniper.userId).run();
    expect((await buildFarSnapshot(env.DB)).filter((row) => row[0] === juniper.userId)).toEqual([]);
    // And back when she is.
    expect((await heartbeat()).response.status).toBe(200);
    expect((await buildFarSnapshot(env.DB)).filter((row) => row[0] === juniper.userId)).toHaveLength(1);
  });
});
