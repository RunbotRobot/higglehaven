// #4830 follow-up (found by the #4816 walk): changing the account's email tells the address it had until now, and changing the password
// tells the account's address, so a change the owner did not make is seen by the owner. Best-effort, never blocks the change.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, extractSessionCookie, signup, signupBuilder, withSession } from './test-helpers.js';
import { maskEmailForNotice } from './lib/email-layout.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const PASSWORD = 'a fine long original password';

// Runs `fn` with Resend "configured" and every email it would send captured instead.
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

describe('maskEmailForNotice', () => {
  it('keeps the first letter and the domain, hides the rest of the name', () => {
    expect(maskEmailForNotice('jane.doe@example.com')).toBe('j***@example.com');
    expect(maskEmailForNotice('a@b.co')).toBe('a***@b.co');
    expect(maskEmailForNotice('not an email')).toBe('a new address');
  });
});

describe('the notice when the email changes (#4830 follow-up)', () => {
  it('goes to the address the account had, names the new one with its name hidden, and the verification goes to the new one', async () => {
    const { email: oldEmail, session } = await accountWithSession('notice-email');
    const newEmail = `fresh-address-${crypto.randomUUID()}@example.org`;
    let status;
    const sent = await capturingEmails(async () => {
      const res = await api('/auth/change-email', withSession(session, { method: 'POST', body: JSON.stringify({ password: PASSWORD, email: newEmail }) }));
      status = res.response.status;
    });
    expect(status).toBe(200);
    const toOld = sent.filter((m) => m.to[0] === oldEmail);
    const toNew = sent.filter((m) => m.to[0] === newEmail);
    expect(toOld).toHaveLength(1);
    expect(toOld[0].subject).toBe('The email on your higglehaven account was changed');
    expect(toOld[0].text).toContain('f***@example.org');
    expect(toOld[0].text).not.toContain(newEmail); // the whole new address is not given away
    expect(toNew).toHaveLength(1); // the verification, as before
    expect(toNew[0].subject).toBe('Confirm your higglehaven email');
  });

  it('sends nothing when the password is wrong or the address is already taken', async () => {
    const { session } = await accountWithSession('notice-email-refused');
    const taken = await accountWithSession('notice-email-taken');
    const sent = await capturingEmails(async () => {
      const wrong = await api('/auth/change-email', withSession(session, { method: 'POST', body: JSON.stringify({ password: 'not the password', email: `x-${crypto.randomUUID()}@example.org` }) }));
      expect(wrong.response.status).toBe(401);
      const duplicate = await api('/auth/change-email', withSession(session, { method: 'POST', body: JSON.stringify({ password: PASSWORD, email: taken.email }) }));
      expect(duplicate.response.status).toBe(409);
    });
    expect(sent).toHaveLength(0);
  });

  it('never blocks the change when the send fails', async () => {
    const { session } = await accountWithSession('notice-email-fail');
    let status;
    await capturingEmails(async () => {
      const res = await api('/auth/change-email', withSession(session, { method: 'POST', body: JSON.stringify({ password: PASSWORD, email: `still-changes-${crypto.randomUUID()}@example.org` }) }));
      status = res.response.status;
    }, { failSends: true });
    expect(status).toBe(200);
  });

  it('sends nothing for a fleet account (its address is not a mailbox)', async () => {
    const { email, session } = await accountWithSession('notice-email-fleet');
    await env.DB.prepare('UPDATE users SET is_fleet = 1 WHERE email = ?').bind(email).run();
    const sent = await capturingEmails(async () => {
      await api('/auth/change-email', withSession(session, { method: 'POST', body: JSON.stringify({ password: PASSWORD, email: `fleet-new-${crypto.randomUUID()}@example.org` }) }));
    });
    expect(sent.filter((m) => m.to[0] === email)).toHaveLength(0);
  });
});

describe('the notice when the password changes (#4830 follow-up)', () => {
  it('goes to the account address and says the other devices were signed out', async () => {
    const { email, session } = await accountWithSession('notice-password');
    let status;
    const sent = await capturingEmails(async () => {
      const res = await api('/auth/change-password', withSession(session, { method: 'POST', body: JSON.stringify({ currentPassword: PASSWORD, newPassword: 'a different fine long password' }) }));
      status = res.response.status;
    });
    expect(status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].to[0]).toBe(email);
    expect(sent[0].subject).toBe('Your higglehaven password was changed');
    expect(sent[0].text).toContain('every other device was signed out');
    expect(sent[0].text).not.toContain('different fine long password'); // never the password itself
  });

  it('sends nothing when the current password is wrong, and never blocks when the send fails', async () => {
    const { session } = await accountWithSession('notice-password-refused');
    const sent = await capturingEmails(async () => {
      const wrong = await api('/auth/change-password', withSession(session, { method: 'POST', body: JSON.stringify({ currentPassword: 'not it', newPassword: 'a different fine long password' }) }));
      expect(wrong.response.status).toBe(401);
    });
    expect(sent).toHaveLength(0);
    const { session: second } = await accountWithSession('notice-password-fail');
    let status;
    await capturingEmails(async () => {
      const res = await api('/auth/change-password', withSession(second, { method: 'POST', body: JSON.stringify({ currentPassword: PASSWORD, newPassword: 'a different fine long password' }) }));
      status = res.response.status;
    }, { failSends: true });
    expect(status).toBe(200);
  });

  it('sends nothing for a fleet account', async () => {
    const { email, session } = await accountWithSession('notice-password-fleet');
    await env.DB.prepare('UPDATE users SET is_fleet = 1 WHERE email = ?').bind(email).run();
    const sent = await capturingEmails(async () => {
      await api('/auth/change-password', withSession(session, { method: 'POST', body: JSON.stringify({ currentPassword: PASSWORD, newPassword: 'a different fine long password' }) }));
    });
    expect(sent).toHaveLength(0);
  });
});

describe('the notice when the password is reset by the emailed link (#4866)', () => {
  async function resetThroughTheLink(email, { failSends = false } = {}) {
    let token;
    let status;
    const sent = await capturingEmails(async () => {
      await api('/auth/request-password-reset', { method: 'POST', body: JSON.stringify({ email }) });
    });
    const resetEmail = sent.find((m) => m.to[0] === email);
    token = new URL(resetEmail.text.match(/https?:\/\/\S+resetPassword=[A-Za-z0-9_-]+/)[0]).searchParams.get('resetPassword');
    const after = await capturingEmails(async () => {
      const res = await api('/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, newPassword: 'a brand new fine long password' }) });
      status = res.response.status;
    }, { failSends });
    return { status, after };
  }

  it('goes to the account address and says every device was signed out', async () => {
    const { email } = await accountWithSession('notice-reset');
    const { status, after } = await resetThroughTheLink(email);
    expect(status).toBe(200);
    expect(after).toHaveLength(1);
    expect(after[0].to[0]).toBe(email);
    expect(after[0].subject).toBe('Your higglehaven password was reset');
    expect(after[0].text).toContain('every device was signed out');
    expect(after[0].text).not.toContain('brand new fine long password');
  });

  it('never blocks the reset when the send fails', async () => {
    const { email } = await accountWithSession('notice-reset-fail');
    const { status } = await resetThroughTheLink(email, { failSends: true });
    expect(status).toBe(200);
  });

  it('sends nothing for a fleet account', async () => {
    const { email } = await accountWithSession('notice-reset-fleet');
    await env.DB.prepare('UPDATE users SET is_fleet = 1 WHERE email = ?').bind(email).run();
    const { after } = await resetThroughTheLink(email).catch(() => ({ after: [] }));
    expect(after.filter((m) => m.to[0] === email)).toHaveLength(0);
  });
});
