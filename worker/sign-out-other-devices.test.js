// #4830: POST /api/auth/sign-out-other-devices ends every OTHER session of the account and keeps the caller's, without
// changing the password. Same bar as change-password (a session and the current password); a fleet account is refused.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, extractSessionCookie, signup, signupBuilder, withSession } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const PASSWORD = 'a fine long original password';
const post = (session, body) => api('/auth/sign-out-other-devices', withSession(session, { method: 'POST', body: JSON.stringify(body) }));

async function twoDevices(label) {
  const email = `${label}-${crypto.randomUUID()}@example.com`;
  const username = `${label.slice(0, 12)}-${crypto.randomUUID().slice(0, 6)}`;
  const first = await signup(email, PASSWORD, { username });
  const phone = extractSessionCookie(first.response);
  const login = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email, password: PASSWORD }) });
  const laptop = extractSessionCookie(login.response);
  const login2 = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email, password: PASSWORD }) });
  const tablet = extractSessionCookie(login2.response);
  return { email, phone, laptop, tablet };
}

const signedIn = async (session) => (await api('/auth/me', withSession(session))).body.user !== null;

describe('POST /auth/sign-out-other-devices (#4830)', () => {
  it('requires a session', async () => {
    const anon = await api('/auth/sign-out-other-devices', { method: 'POST', body: JSON.stringify({ password: PASSWORD }) });
    expect(anon.response.status).toBe(401);
  });

  it('ends the other sessions, keeps this one, counts them, and leaves the password alone', async () => {
    const { email, phone, laptop, tablet } = await twoDevices('sign-out-others');
    expect([await signedIn(phone), await signedIn(laptop), await signedIn(tablet)]).toEqual([true, true, true]);

    const done = await post(laptop, { password: PASSWORD });
    expect(done.response.status).toBe(200);
    expect(done.body.signedOut).toBe(2);

    expect(await signedIn(laptop)).toBe(true); // the device that asked stays in
    expect(await signedIn(phone)).toBe(false);
    expect(await signedIn(tablet)).toBe(false);

    // The password is unchanged: the same one still signs in.
    const again = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email, password: PASSWORD }) });
    expect(again.response.status).toBe(200);
  });

  it('says 0 when there is no other session, and changes nothing', async () => {
    const email = `sign-out-alone-${crypto.randomUUID()}@example.com`;
    const first = await signup(email, PASSWORD, { username: `alone-${crypto.randomUUID().slice(0, 8)}` });
    const only = extractSessionCookie(first.response);
    const done = await post(only, { password: PASSWORD });
    expect(done.response.status).toBe(200);
    expect(done.body.signedOut).toBe(0);
    expect(await signedIn(only)).toBe(true);
  });

  it('refuses a wrong password and ends nothing', async () => {
    const { phone, laptop } = await twoDevices('sign-out-wrong');
    const refused = await post(laptop, { password: 'definitely not it' });
    expect(refused.response.status).toBe(401);
    expect(refused.body.error).toBe('Incorrect password');
    expect(await signedIn(phone)).toBe(true);
    expect(await signedIn(laptop)).toBe(true);
  });

  it('refuses a missing password the same way', async () => {
    const { phone, laptop } = await twoDevices('sign-out-missing');
    const refused = await post(laptop, {});
    expect(refused.response.status).toBe(401);
    expect(await signedIn(phone)).toBe(true);
  });

  it('only ever touches the caller\'s own account', async () => {
    const mine = await twoDevices('sign-out-mine');
    const theirs = await twoDevices('sign-out-theirs');
    await post(mine.laptop, { password: PASSWORD });
    expect(await signedIn(theirs.phone)).toBe(true);
    expect(await signedIn(theirs.laptop)).toBe(true);
  });

  it('is rate-limited per account', async () => {
    const account = await signupBuilder('sign-out-others-rate');
    let last;
    for (let i = 0; i < 6; i++) last = await api('/auth/sign-out-other-devices', account.session({ method: 'POST', body: JSON.stringify({ password: 'wrong wrong wrong' }) }));
    expect(last.response.status).toBe(429);
  });

  it('refuses a fleet account, whose shared sessions must not be ended from underneath it', async () => {
    const { email, phone, laptop } = await twoDevices('sign-out-fleet');
    await env.DB.prepare('UPDATE users SET is_fleet = 1 WHERE email = ?').bind(email).run();
    const refused = await post(laptop, { password: PASSWORD });
    expect(refused.response.status).toBe(403);
    expect(refused.body.error).toBe('A fleet account cannot sign out its other devices.');
    expect(await signedIn(phone)).toBe(true);
  });
});
