// #5320: the operator is emailed when a real person arrives: a sign-up, the age step passed, and a sign-in at most once per half hour.
// Left out: fleet accounts (assistants among them), admins and accounts ticked "exclude". A failed send never breaks the sign-up or sign-in.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { SELF } from 'cloudflare:test';
import { api, extractSessionCookie, signup, withSession } from './test-helpers.js';
import { ARRIVAL_QUIET_MS, OPERATOR_ALERTS_PER_DAY, operatorAlert } from './lib/operator-alerts.js';
import { handleMe } from './lib/auth-routes.js';

const PASSWORD = 'a fine long password here';
let operatorEmail;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  operatorEmail = `operator-${crypto.randomUUID()}@example.com`;
  await signup(operatorEmail, PASSWORD, { username: `operator-${crypto.randomUUID().slice(0, 6)}` });
  await env.DB.prepare('UPDATE users SET is_admin = 1 WHERE email = ?').bind(operatorEmail).run();
});

// Runs `fn` with Resend "configured", every email captured, then waits for the off-request-path sends to land.
async function capturing(fn, { failSends = false } = {}) {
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
    await new Promise((resolve) => setTimeout(resolve, 400));
  } finally {
    globalThis.fetch = originalFetch;
    env.RESEND_API_KEY = undefined;
  }
  return sent;
}
const toOperator = (sent) => sent.filter((mail) => mail.to.includes(operatorEmail));
const alertsOnly = (sent) => toOperator(sent).filter((mail) => /^higglehaven: /.test(mail.subject));
const newName = (label) => `${label}${crypto.randomUUID().slice(0, 6)}`;
async function signUpPerson(label) {
  const email = `${label}-${crypto.randomUUID()}@example.com`;
  const username = newName(label);
  let session;
  const sent = await capturing(async () => {
    const res = await signup(email, PASSWORD, { username });
    session = extractSessionCookie(res.response);
  });
  return { email, username, session, sent };
}
const login = (email) => api('/auth/login', { method: 'POST', body: JSON.stringify({ email, password: PASSWORD }), headers: { 'cf-connecting-ip': `alerts-${crypto.randomUUID()}` } });

describe('operator emails for a new person (#5320)', () => {
  it('a sign-up emails the operator the username and the time, and nothing private', async () => {
    const person = await signUpPerson('arriver');
    const mails = alertsOnly(person.sent);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe(`higglehaven: ${person.username} just signed up`);
    expect(mails[0].text).toContain(person.username);
    expect(mails[0].text).toMatch(/Time: \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
    expect(mails[0].text).not.toContain(person.email);
    expect(mails[0].html).not.toContain(person.email);
  });

  it('the sign-in straight after a sign-up is not a second arrival', async () => {
    const person = await signUpPerson('quietafter');
    const sent = await capturing(async () => { await login(person.email); });
    expect(alertsOnly(sent)).toHaveLength(0);
  });

  it('passing the age step emails once, and never again for the same account', async () => {
    const person = await signUpPerson('agestep');
    // the test helpers stamp the card tier at sign-up; a real new account starts with none
    await env.DB.prepare("UPDATE users SET trust_tier = 'none' WHERE email = ?").bind(person.email).run();
    const first = await capturing(async () => { await api('/auth/confirm-card', withSession(person.session, { method: 'POST', body: JSON.stringify({}) })); });
    expect(alertsOnly(first).map((m) => m.subject)).toEqual([`higglehaven: ${person.username} passed the age step`]);
    const second = await capturing(async () => { await api('/auth/confirm-card', withSession(person.session, { method: 'POST', body: JSON.stringify({}) })); });
    expect(alertsOnly(second)).toHaveLength(0);
  });
});

describe('operator emails for an arrival (#5320)', () => {
  it('a sign-in emails once, then not again inside the quiet period, then again after it', async () => {
    const person = await signUpPerson('returner');
    await env.DB.prepare('UPDATE users SET operator_arrival_alert_at = NULL WHERE email = ?').bind(person.email).run();
    const first = await capturing(async () => { await login(person.email); });
    expect(alertsOnly(first).map((m) => m.subject)).toEqual([`higglehaven: ${person.username} is here`]);
    const second = await capturing(async () => { await login(person.email); });
    expect(alertsOnly(second)).toHaveLength(0);
    const longAgo = new Date(Date.now() - ARRIVAL_QUIET_MS - 60_000).toISOString();
    await env.DB.prepare('UPDATE users SET operator_arrival_alert_at = ? WHERE email = ?').bind(longAgo, person.email).run();
    const third = await capturing(async () => { await login(person.email); });
    expect(alertsOnly(third)).toHaveLength(1);
  });

  it.each([
    ['a fleet account', 'UPDATE users SET is_fleet = 1 WHERE email = ?'],
    ['an admin', 'UPDATE users SET is_admin = 1 WHERE email = ?'],
    ['an account ticked exclude', 'UPDATE users SET operator_alerts_excluded = 1 WHERE email = ?'],
  ])('%s is left out of both kinds', async (_name, sql) => {
    const person = await signUpPerson('leftout');
    await env.DB.prepare(sql).bind(person.email).run();
    await env.DB.prepare('UPDATE users SET operator_arrival_alert_at = NULL WHERE email = ?').bind(person.email).run();
    const sent = await capturing(async () => { await login(person.email); });
    expect(alertsOnly(sent)).toHaveLength(0);
  });

  it('a kind switched off sends nothing, the other kind still does', async () => {
    await env.DB.prepare("INSERT OR REPLACE INTO operator_alert_switches (kind, enabled) VALUES ('arrival', 0)").run();
    try {
      const person = await signUpPerson('switchedoff');
      expect(alertsOnly(person.sent)).toHaveLength(1);
      await env.DB.prepare('UPDATE users SET operator_arrival_alert_at = NULL WHERE email = ?').bind(person.email).run();
      const sent = await capturing(async () => { await login(person.email); });
      expect(alertsOnly(sent)).toHaveLength(0);
    } finally {
      await env.DB.prepare("DELETE FROM operator_alert_switches WHERE kind = 'arrival'").run();
    }
  });

  it('a send that fails never breaks the sign-up or the sign-in', async () => {
    const email = `failing-${crypto.randomUUID()}@example.com`;
    let signedUp;
    let loggedIn;
    await capturing(async () => {
      signedUp = await signup(email, PASSWORD, { username: newName('failing') });
      await env.DB.prepare('UPDATE users SET operator_arrival_alert_at = NULL WHERE email = ?').bind(email).run();
      loggedIn = await login(email);
    }, { failSends: true });
    expect(signedUp.response.status).toBe(201);
    expect(loggedIn.response.status).toBe(200);
  });
});

describe('the cap and the once-only age step (#5320, slice 3)', () => {
  it('the age step is mailed once per account however many paths report it', async () => {
    const person = await signUpPerson('onceonly');
    const sent = await capturing(async () => {
      const id = (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(person.email).first()).user_id;
      await operatorAlert(env, env.DB, 'age_step', id);
      await operatorAlert(env, env.DB, 'age_step', id);
    });
    expect(alertsOnly(sent).filter((m) => /passed the age step/.test(m.subject))).toHaveLength(1);
  });

  it('stops at the daily cap, and starts again when the slots age out', async () => {
    await env.DB.prepare('DELETE FROM operator_alert_sends').run();
    const now = Date.now();
    for (let i = 0; i < OPERATOR_ALERTS_PER_DAY; i += 1) await env.DB.prepare('INSERT INTO operator_alert_sends (sent_at) VALUES (?)').bind(now - 1000 - i).run();
    const capped = await signUpPerson('capped');
    // Past the cap the person is not emailed about; one notice says the emails stopped (#5320), and only one a day.
    expect(alertsOnly(capped.sent).map((m) => m.subject)).toEqual(['higglehaven: more people than I can email about today']);
    expect(JSON.stringify(capped.sent)).not.toContain(capped.username);
    const again = await signUpPerson('cappedtoo');
    expect(alertsOnly(again.sent)).toHaveLength(0);
    await env.DB.prepare('UPDATE operator_alert_sends SET sent_at = ?').bind(now - 25 * 60 * 60 * 1000).run();
    const open = await signUpPerson('uncapped');
    expect(alertsOnly(open.sent)).toHaveLength(1);
  });

  it('an ID check that approves a person who had passed neither step mails the operator once; a person who had a card does not', async () => {
    env.DIDIT_WEBHOOK_SECRET = 'test-didit-webhook-secret';
    try {
      const sign = async (payload) => {
        const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.DIDIT_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)))].map((b) => b.toString(16).padStart(2, '0')).join('');
      };
      const approve = async (tierBefore) => {
        const person = await signUpPerson('idcheck');
        await env.DB.prepare('UPDATE users SET trust_tier = ? WHERE email = ?').bind(tierBefore, person.email).run();
        const sessionId = `sess-${crypto.randomUUID()}`;
        await env.DB.prepare("INSERT INTO didit_verification_sessions (session_id, user_id, status) VALUES (?, (SELECT user_id FROM users WHERE email = ?), 'pending')").bind(sessionId, person.email).run();
        const body = JSON.stringify({ session_id: sessionId, status: 'Approved' });
        const sent = await capturing(async () => {
          const res = await SELF.fetch('https://higglehaven.test/api/auth/didit-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': await sign(body) }, body });
          expect(res.status).toBe(200);
        });
        return { person, sent };
      };
      const fresh = await approve('none');
      expect(alertsOnly(fresh.sent).map((m) => m.subject)).toEqual([`higglehaven: ${fresh.person.username} passed the age step`]);
      const carded = await approve('credit_card');
      expect(alertsOnly(carded.sent)).toHaveLength(0);
    } finally {
      env.DIDIT_WEBHOOK_SECRET = undefined;
    }
  });
});

describe('a person who comes back with their session still good (#5320, slice 4)', () => {
  it('the page asking who they are is an arrival once per half hour, and a fleet account or admin is not', async () => {
    const person = await signUpPerson('comesback');
    await env.DB.prepare('UPDATE users SET operator_arrival_alert_at = NULL WHERE email = ?').bind(person.email).run();
    const me = () => api('/auth/me', withSession(person.session));
    const first = await capturing(async () => { expect((await me()).response.status).toBe(200); });
    expect(alertsOnly(first).map((m) => m.subject)).toEqual([`higglehaven: ${person.username} is here`]);
    const again = await capturing(async () => { await me(); await me(); });
    expect(alertsOnly(again)).toHaveLength(0);
    const longAgo = new Date(Date.now() - ARRIVAL_QUIET_MS - 60_000).toISOString();
    await env.DB.prepare('UPDATE users SET operator_arrival_alert_at = ? WHERE email = ?').bind(longAgo, person.email).run();
    const later = await capturing(async () => { await me(); });
    expect(alertsOnly(later)).toHaveLength(1);

    const fleet = await signUpPerson('comesbackfleet');
    await env.DB.prepare('UPDATE users SET is_fleet = 1, operator_arrival_alert_at = NULL WHERE email = ?').bind(fleet.email).run();
    const none = await capturing(async () => { await api('/auth/me', withSession(fleet.session)); });
    expect(alertsOnly(none)).toHaveLength(0);
    expect((await api('/auth/me')).body.user).toBeNull(); // signed out: nothing, and nothing to mail
  });
});

describe('the arrival check is not even queued for an account that is left out (#5320, second read)', () => {
  it('GET /auth/me queues it for a plain account, and not for one ticked exclude, a fleet account or an admin', async () => {
    const asked = async (person) => {
      const queued = [];
      const response = await handleMe(new Request('http://localhost/api/auth/me', withSession(person.session)), env.DB, env, { waitUntil: (promise) => queued.push(promise) });
      await Promise.all(queued);
      expect(response.status).toBe(200);
      return queued.length;
    };
    const plain = await signUpPerson('queuedplain');
    await env.DB.prepare('UPDATE users SET operator_arrival_alert_at = NULL WHERE email = ?').bind(plain.email).run();
    expect(await asked(plain)).toBe(1);
    for (const [name, sql] of [
      ['queuedexcluded', 'UPDATE users SET operator_alerts_excluded = 1, operator_arrival_alert_at = NULL WHERE email = ?'],
      ['queuedfleet', 'UPDATE users SET is_fleet = 1, operator_arrival_alert_at = NULL WHERE email = ?'],
      ['queuedadmin', 'UPDATE users SET is_admin = 1, operator_arrival_alert_at = NULL WHERE email = ?'],
    ]) {
      const person = await signUpPerson(name);
      await env.DB.prepare(sql).bind(person.email).run();
      expect(await asked(person), name).toBe(0);
    }
  });
});
