// #5320: the owner's controls for the emails sent when a real person arrives: a switch for each kind and a tick that leaves one account out.
// Full admin only (a look-only admin and a person are refused), and every change is in the admin log.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin } from './test-helpers.js';

let admin;
const post = (who, body) => api('/auth/admin-set-operator-alerts', who.session({ method: 'POST', body: JSON.stringify(body) }));
const idOf = async (account) => (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(account.email).first()).user_id;
const logRows = async (action, id) => (await env.DB.prepare('SELECT * FROM admin_action_log WHERE action_type = ? AND target_id = ?').bind(action, id).all()).results;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('operator-alert-settings-admin');
});

describe('the switches for the arrival emails (#5320)', () => {
  it('both kinds read as on until one is turned off, then it reads off, and each change is logged', async () => {
    expect((await api('/auth/admin-operator-alerts', admin.session())).body).toEqual({ switches: { new_account: true, arrival: true, state_threshold: true, dispute_opened: true } });
    const off = await post(admin, { kind: 'arrival', enabled: false });
    expect(off.response.status).toBe(200);
    expect((await api('/auth/admin-operator-alerts', admin.session())).body.switches).toEqual({ new_account: true, arrival: false, state_threshold: true, dispute_opened: true });
    expect(await logRows('operator_alerts_off', 'arrival')).toHaveLength(1);
    await post(admin, { kind: 'arrival', enabled: true });
    expect((await api('/auth/admin-operator-alerts', admin.session())).body.switches.arrival).toBe(true);
    expect(await logRows('operator_alerts_on', 'arrival')).toHaveLength(1);
  });

  it('refuses an unknown kind and a non-boolean', async () => {
    expect((await post(admin, { kind: 'everything', enabled: true })).response.status).toBe(400);
    expect((await post(admin, { kind: 'arrival', enabled: 'yes' })).response.status).toBe(400);
    expect((await post(admin, {})).response.status).toBe(400);
  });

  it('is for a full admin only', async () => {
    const person = await signupBuilder('operator-alert-settings-person');
    expect((await post(person, { kind: 'arrival', enabled: false })).response.status).toBe(403);
    expect((await api('/auth/admin-operator-alerts', person.session())).response.status).toBe(403);
    // a look-only admin may read the switches (the page draws them locked) and cannot change them
    const fleet = await signupBuilder('operator-alert-settings-viewer');
    await env.DB.prepare('UPDATE users SET is_fleet = 1, is_admin_viewer = 1 WHERE email = ?').bind(fleet.email).run();
    expect((await api('/auth/admin-operator-alerts', fleet.session())).response.status).toBe(200);
    expect((await post(fleet, { kind: 'arrival', enabled: false })).response.status).toBe(403);
    expect((await api('/auth/admin-operator-alerts')).response.status).toBe(401);
  });
});

describe('leaving one account out of the emails (#5320)', () => {
  it('ticks and unticks, reports no change when nothing changed, logs each change, and shows in the account detail', async () => {
    const person = await signupBuilder('operator-alert-settings-excluded');
    const id = await idOf(person);
    expect((await api(`/auth/admin-user-detail?userId=${id}`, admin.session())).body.user.operatorAlertsExcluded).toBe(false);
    const left = await post(admin, { userId: id, excluded: true });
    expect(left.body).toMatchObject({ excluded: true, changed: true });
    expect((await post(admin, { userId: id, excluded: true })).body.changed).toBe(false);
    expect((await api(`/auth/admin-user-detail?userId=${id}`, admin.session())).body.user.operatorAlertsExcluded).toBe(true);
    expect(await logRows('operator_alerts_excluded', id)).toHaveLength(1);
    await post(admin, { userId: id, excluded: false });
    expect(await logRows('operator_alerts_included', id)).toHaveLength(1);
    expect((await post(admin, { userId: 'user-nobody', excluded: true })).response.status).toBe(404);
  });
});
