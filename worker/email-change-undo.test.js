// #4866: the "this was not me" link in the notice sent to the address an account had until now. One use, 72 hours, puts that
// address back, signs out every device, makes the password unusable until it is reset through a link sent to the restored address,
// and tells the address that was removed. While a link is live the address is not changed again.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, extractSessionCookie, signup, withSession } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const PASSWORD = 'a fine long original password';

async function capturingEmails(fn, { failSends = false } = {}) {
  const originalFetch = globalThis.fetch;
  const sent = [];
  env.RESEND_API_KEY = 'test-resend-api-key';
  globalThis.fetch = async (input, init, ...rest) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === 'https://api.resend.com/emails') {
      if (failSends) throw new TypeError('network error');
      sent.push(JSON.parse(init.body));
      return new Response('{}', { status: 200 });
    }
    return originalFetch(input, init, ...rest);
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
    env.RESEND_API_KEY = undefined;
  }
  return sent;
}

async function accountWithSession(label) {
  const email = `${label}-${crypto.randomUUID()}@example.com`;
  const signedUp = await signup(email, PASSWORD, { username: `${label.slice(0, 12)}-${crypto.randomUUID().slice(0, 6)}` });
  return { email, session: extractSessionCookie(signedUp.response) };
}

const changeEmail = (session, email) => api('/auth/change-email', withSession(session, { method: 'POST', body: JSON.stringify({ password: PASSWORD, email }) }));
const undo = (token) => api('/auth/undo-email-change', { method: 'POST', body: JSON.stringify({ token }) });
const signedIn = async (session) => (await api('/auth/me', withSession(session))).body.user !== null;
const tokenFrom = (message) => message.text.match(/undoEmailChange=([A-Za-z0-9_-]+)/)?.[1];

// Changes the address and returns the undo token read from the notice sent to the old address.
async function changeAndGetToken(account, newEmail = `moved-${crypto.randomUUID()}@example.org`) {
  let status;
  const sent = await capturingEmails(async () => { status = (await changeEmail(account.session, newEmail)).response.status; });
  expect(status).toBe(200);
  const notice = sent.find((m) => m.to[0] === account.email);
  return { newEmail, token: tokenFrom(notice), notice, sent };
}

describe('the link in the notice to the old address', () => {
  it('is in the notice, good once for 72 hours, and only its hash is kept', async () => {
    const account = await accountWithSession('undo-notice');
    const { token, notice } = await changeAndGetToken(account);
    expect(token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(notice.text).toContain('72 hours');
    const rows = await env.DB.prepare('SELECT * FROM email_change_undos WHERE previous_email = ?').bind(account.email).all();
    expect(rows.results).toHaveLength(1);
    expect(JSON.stringify(rows.results[0])).not.toContain(token);
    const hours = (new Date(rows.results[0].expires_at) - Date.now()) / 3600000;
    expect(hours).toBeGreaterThan(71);
    expect(hours).toBeLessThanOrEqual(72);
  });

  it('puts the old address back as verified, signs out every device, and the password stops working until it is reset by the emailed link', async () => {
    const account = await accountWithSession('undo-works');
    const second = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email: account.email, password: PASSWORD }) });
    const secondSession = extractSessionCookie(second.response);
    const { token, newEmail } = await changeAndGetToken(account);
    let result;
    const sent = await capturingEmails(async () => { result = await undo(token); });
    expect(result.response.status).toBe(200);
    expect(result.body.undone).toBe(true);
    expect(await signedIn(account.session)).toBe(false);
    expect(await signedIn(secondSession)).toBe(false);
    const user = await env.DB.prepare('SELECT email, email_verified_at FROM users WHERE email = ?').bind(account.email).first();
    expect(user.email).toBe(account.email);
    expect(user.email_verified_at).not.toBeNull();
    const oldPassword = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email: account.email, password: PASSWORD }) });
    expect(oldPassword.response.status).toBe(401);
    // The way back in: a reset link to the restored address, and the removed address is told, with no link.
    const toRestored = sent.filter((m) => m.to[0] === account.email);
    expect(toRestored).toHaveLength(1);
    expect(toRestored[0].subject).toBe('Choose a new higglehaven password');
    const resetToken = toRestored[0].text.match(/resetPassword=([A-Za-z0-9_-]+)/)[1];
    const toRemoved = sent.filter((m) => m.to[0] === newEmail);
    expect(toRemoved).toHaveLength(1);
    expect(toRemoved[0].text).toContain('this address is no longer on it');
    expect(toRemoved[0].text).not.toContain('undoEmailChange');
    const reset = await api('/auth/reset-password', { method: 'POST', body: JSON.stringify({ token: resetToken, newPassword: 'a brand new fine long password' }) });
    expect(reset.response.status).toBe(200);
    const login = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email: account.email, password: 'a brand new fine long password' }) });
    expect(login.response.status).toBe(200);
  });

  it('works once, and an expired one is refused in plain words', async () => {
    const account = await accountWithSession('undo-once');
    const { token } = await changeAndGetToken(account);
    expect((await undo(token)).response.status).toBe(200);
    const again = await undo(token);
    expect(again.response.status).toBe(400);
    expect(again.body.error).toBe('This link has already been used or has expired.');
    const late = await accountWithSession('undo-late');
    const lateChange = await changeAndGetToken(late);
    await env.DB.prepare("UPDATE email_change_undos SET expires_at = '2020-01-01T00:00:00.000Z' WHERE previous_email = ?").bind(late.email).run();
    expect((await undo(lateChange.token)).response.status).toBe(400);
    expect((await undo('not-a-token-at-all')).response.status).toBe(400);
  });

  it("touches only the account the link belongs to", async () => {
    const mine = await accountWithSession('undo-mine');
    const other = await accountWithSession('undo-other');
    const { token } = await changeAndGetToken(mine);
    await undo(token);
    expect(await signedIn(other.session)).toBe(true);
    const row = await env.DB.prepare('SELECT email FROM users WHERE email = ?').bind(other.email).first();
    expect(row.email).toBe(other.email);
  });

  it('refuses, and changes nothing, when someone registered the old address inside the window', async () => {
    const account = await accountWithSession('undo-taken');
    const { token, newEmail } = await changeAndGetToken(account);
    await signup(account.email, PASSWORD, { username: `squatter-${crypto.randomUUID().slice(0, 6)}` });
    const refused = await undo(token);
    expect(refused.response.status).toBe(409);
    expect(refused.body.error).toContain('now on another account');
    expect(await signedIn(account.session)).toBe(true); // still signed in
    const user = await env.DB.prepare('SELECT email FROM users WHERE email = ?').bind(newEmail).first();
    expect(user.email).toBe(newEmail);
    const row = await env.DB.prepare('SELECT used_at FROM email_change_undos WHERE previous_email = ?').bind(account.email).first();
    expect(row.used_at).toBeNull(); // the link is given back
  });

  it('is never made for a fleet account, and a failed send never blocks the change or the undo', async () => {
    const fleet = await accountWithSession('undo-fleet');
    await env.DB.prepare('UPDATE users SET is_fleet = 1 WHERE email = ?').bind(fleet.email).run();
    const sent = await capturingEmails(async () => { await changeEmail(fleet.session, `fleet-new-${crypto.randomUUID()}@example.org`); });
    expect(sent.filter((m) => m.to[0] === fleet.email)).toHaveLength(0);
    const rows = await env.DB.prepare('SELECT 1 FROM email_change_undos WHERE previous_email = ?').bind(fleet.email).all();
    expect(rows.results).toHaveLength(0);
    const quiet = await accountWithSession('undo-quiet');
    let status;
    await capturingEmails(async () => { status = (await changeEmail(quiet.session, `quiet-${crypto.randomUUID()}@example.org`)).response.status; }, { failSends: true });
    expect(status).toBe(200);
    const token = (await env.DB.prepare('SELECT token_hash FROM email_change_undos WHERE previous_email = ?').bind(quiet.email).first());
    expect(token).not.toBeNull();
  });
});

describe('the address is not changed again while a link is live', () => {
  it('says how long, and changes freely again once the link is used or expired', async () => {
    const account = await accountWithSession('undo-lock');
    const { token } = await changeAndGetToken(account);
    const refused = await changeEmail(account.session, `again-${crypto.randomUUID()}@example.org`);
    expect(refused.response.status).toBe(409);
    expect(refused.body.error).toMatch(/about (7[12]) more hours/);
    expect(refused.body.retryAfterSeconds).toBeGreaterThan(70 * 3600);
    // The window ends: free again.
    await env.DB.prepare("UPDATE email_change_undos SET expires_at = '2020-01-01T00:00:00.000Z' WHERE previous_email = ?").bind(account.email).run();
    expect((await changeEmail(account.session, `later-${crypto.randomUUID()}@example.org`)).response.status).toBe(200);
    expect(token).toBeTruthy();
  });
});

describe('an account that was deleted', () => {
  it('loses its links, and a link clicked afterwards reads as used and changes nothing (#4866)', async () => {
    const account = await accountWithSession('undo-deleted');
    const { token, newEmail } = await changeAndGetToken(account);
    // The password is the one the lock does not matter for: deleting an account is not an address change.
    const deletion = await api('/auth/delete-account', withSession(account.session, { method: 'POST', body: JSON.stringify({ password: PASSWORD }) }));
    expect(deletion.response.status).toBe(200);
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM email_change_undos WHERE previous_email = ?').bind(account.email).first();
    expect(left.n).toBe(0);

    const late = await undo(token);
    expect(late.response.status).toBe(400);
    expect(late.body.error).toBe('This link has already been used or has expired.');
    // The old address was not put on the ghost row, so it can be registered again.
    const row = await env.DB.prepare('SELECT email FROM users WHERE email = ? OR email = ?').bind(account.email, newEmail).first();
    expect(row).toBeNull();
    const again = await signup(account.email, PASSWORD, { username: `undo-again-${crypto.randomUUID().slice(0, 6)}` });
    expect(again.response.status).toBe(201);
  });
});

describe('where the table is read', () => {
  it('is read only by the auth routes and the clean-up, so no admin route can show it (the look-only role sees none of it)', () => {
    const sources = import.meta.glob(['./**/*.js', '!./**/*.test.js'], { query: '?raw', import: 'default', eager: true });
    const readers = Object.keys(sources).filter((file) => sources[file].includes('email_change_undos')).sort();
    expect(readers).toEqual(['./index.js', './lib/auth-routes.js']);
  });
});
