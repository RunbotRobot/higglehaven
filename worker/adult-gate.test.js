// #5150 (leaf 4): the adult gate on the server. A session whose account has not cleared the card-or-ID step (no age attestation,
// or trust_tier 'none') gets nothing of the world from the API: default deny, a short allow-list, one refusal shape, and a walk
// of every route the Worker dispatches, in the same shape as the look-only admin's route test (worker/admin-viewer.test.js).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, extractSessionCookie, signupBuilder, withSession } from './test-helpers.js';
import { ALLOWED_ROUTE_PREFIXES, adultGate } from './lib/adult-gate.js';
import { ADULT_GATE_MESSAGE } from '../src/errorCopy.js';

const sources = import.meta.glob('./index.js', { query: '?raw', import: 'default', eager: true });

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

// A fresh account that has done nothing but sign up (a test account normally gets its tier stamped; this one does not).
async function unverifiedAccount({ ageAttested = true } = {}) {
  const email = `adult-gate-${crypto.randomUUID()}@example.com`;
  const signedUp = await api('/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'a fine long password', username: `u-${crypto.randomUUID().slice(0, 8)}`, ageAttested }),
  });
  expect(signedUp.response.status).toBe(201);
  const token = extractSessionCookie(signedUp.response);
  return { email, token, session: (options) => withSession(token, options) };
}

const REFUSAL = { code: 'adult_gate', verificationRequired: true };

// Every first path segment the Worker dispatches on (`route[0] === '<name>'`), from the source, so a route added later is walked
// without anyone remembering to add it here.
const DISPATCHED = [...new Set([...sources['./index.js'].matchAll(/route\[0\] === '([a-z0-9-]+)'/g)].map((m) => m[1]))].sort();

describe('the walk: every route, as an unverified session (#5150)', () => {
  it('finds the routes the Worker dispatches on', () => {
    expect(DISPATCHED.length).toBeGreaterThan(40);
    for (const name of ['catalog', 'landlets', 'instances', 'presence', 'friendships', 'models', 'purchases', 'basket', 'nearby-chat']) {
      expect(DISPATCHED, name).toContain(name);
    }
  });

  it('refuses every route outside the allow-list, for every method, with the one refusal', async () => {
    const account = await unverifiedAccount();
    const closed = DISPATCHED.filter((name) => !ALLOWED_ROUTE_PREFIXES.has(name));
    expect(closed.length).toBeGreaterThan(40);
    const calls = closed.flatMap((name) => ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].flatMap((method) => (
      [`/${name}`, `/${name}/anything`, `/${name}/anything/else?landletId=x`].map((path) => ({ method, path }))
    )));
    for (let i = 0; i < calls.length; i += 40) {
      await Promise.all(calls.slice(i, i + 40).map(async ({ method, path }) => {
        const result = await api(path, account.session({ method, ...(method === 'GET' ? {} : { body: JSON.stringify({}) }) }));
        expect(result.response.status, `${method} ${path}`).toBe(403);
        expect(result.body, `${method} ${path}`).toMatchObject({ ...REFUSAL, ageAttested: true, trustTier: 'none' });
      }));
    }
  }, 120000);

  it('says the sentence the client recognises, so the step is the only message (#5180)', async () => {
    const account = await unverifiedAccount();
    const result = await api('/catalog', account.session());
    expect(result.body.error).toBe(ADULT_GATE_MESSAGE);
  });

  it('refuses a route nobody dispatches too: default deny, not a list of the closed ones', async () => {
    const account = await unverifiedAccount();
    const result = await api('/a-route-added-next-month', account.session());
    expect(result.response.status).toBe(403);
    expect(result.body).toMatchObject(REFUSAL);
  });

  it('keeps the allow-list to exactly the routes that are not the world', () => {
    expect([...ALLOWED_ROUTE_PREFIXES].sort()).toEqual(['auth', 'basket-config', 'csp-report', 'health', 'legal-config', 'shipping-config']);
  });
});

describe('uploaded files are the world too (#5150)', () => {
  const get = (token, path) => SELF.fetch(`https://higglehaven.test${path}`, { headers: token ? { cookie: `hh_session=${token}` } : {} });
  it('refuses /uploads/* to a signed-in unverified session, with the one refusal, and serves a verified one as before', async () => {
    const account = await unverifiedAccount();
    const refused = await get(account.token, '/uploads/anything.glb');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ ...REFUSAL, ageAttested: true, trustTier: 'none' });
    const person = await signupBuilder('gate-uploads');
    const served = await get(person.sessionToken, '/uploads/anything.glb');
    expect(served.status).not.toBe(403);
  });
  it('leaves files that ship with the build open', async () => {
    const account = await unverifiedAccount();
    const page = await get(account.token, '/');
    expect(page.status).not.toBe(403);
  });
});

describe('what an unverified session may still do: its own account (#5150)', () => {
  it('signs in, reads itself, can reach the steps that clear the gate, signs out, exports and deletes itself', async () => {
    const account = await unverifiedAccount();
    expect((await api('/auth/me', account.session())).response.status).toBe(200);
    expect((await api('/auth/export-data', account.session())).response.status).toBe(200);
    // The step itself: the card step answers its own way (Stripe is not configured here), but it is not the gate.
    const card = await api('/auth/card-setup-intent', account.session({ method: 'POST' }));
    expect(card.body.code).not.toBe('adult_gate');
    const attest = await api('/auth/age-attest', account.session({ method: 'POST', body: JSON.stringify({ ageAttested: true }) }));
    expect(attest.body.code).not.toBe('adult_gate');
    const didit = await api('/auth/didit-verification-session', account.session({ method: 'POST' }));
    expect(didit.body.code).not.toBe('adult_gate');
    expect((await api('/auth/logout', account.session({ method: 'POST' }))).response.status).toBe(200);
    const second = await unverifiedAccount();
    const deleted = await api('/auth/delete-account', second.session({ method: 'POST', body: JSON.stringify({ password: 'a fine long password' }) }));
    expect(deleted.body.code).not.toBe('adult_gate');
  });

  it('lets the three public switches through (booleans, no content)', async () => {
    const account = await unverifiedAccount();
    for (const path of ['/legal-config', '/shipping-config', '/basket-config', '/health']) {
      expect((await api(path, account.session())).response.status, path).toBe(200);
    }
  });
});

describe('who is let through (#5150)', () => {
  it('a verified account (card or ID) reads the world as before', async () => {
    const person = await signupBuilder('gate-verified');
    expect((await api('/catalog', person.session())).response.status).toBe(200);
    expect((await api('/builders/me', person.session())).response.status).toBe(200);
    await env.DB.prepare("UPDATE users SET trust_tier = 'id_verified' WHERE email = ?").bind(person.email).run();
    expect((await api('/catalog', person.session())).response.status).toBe(200);
  });

  it('clearing the step opens the world on the same session, with no new sign-in', async () => {
    const account = await unverifiedAccount();
    expect((await api('/catalog', account.session())).response.status).toBe(403);
    await env.DB.prepare("UPDATE users SET trust_tier = 'credit_card' WHERE email = ?").bind(account.email).run();
    expect((await api('/catalog', account.session())).response.status).toBe(200);
  });

  it('no grandfathering: an old open session is refused as soon as its account is found unverified, and an account with no age attestation is refused whatever its tier', async () => {
    const person = await signupBuilder('gate-old-session');
    expect((await api('/catalog', person.session())).response.status).toBe(200);
    await env.DB.prepare("UPDATE users SET trust_tier = 'none' WHERE email = ?").bind(person.email).run();
    const refused = await api('/catalog', person.session());
    expect(refused.response.status).toBe(403);
    expect(refused.body).toMatchObject({ ...REFUSAL, trustTier: 'none' });
    await env.DB.prepare("UPDATE users SET trust_tier = 'credit_card', age_attested_at = NULL WHERE email = ?").bind(person.email).run();
    const noAttestation = await api('/catalog', person.session());
    expect(noAttestation.response.status).toBe(403);
    expect(noAttestation.body).toMatchObject({ ...REFUSAL, ageAttested: false, trustTier: 'credit_card' });
  });

  it('a fleet account, which is set to credit_card when it signs in, is unaffected', async () => {
    const person = await signupBuilder('gate-fleet');
    await env.DB.prepare("UPDATE users SET is_fleet = 1, trust_tier = 'credit_card' WHERE email = ?").bind(person.email).run();
    expect((await api('/catalog', person.session())).response.status).toBe(200);
  });

  it('a request with no session, or with an expired or unknown one, is not this gate\'s (the handler answers as it always did)', async () => {
    expect((await api('/catalog')).response.status).not.toBe(403);
    const unknown = await api('/builders/me', withSession('not-a-real-session-token'));
    expect(unknown.body.code).not.toBe('adult_gate');
    expect(unknown.response.status).toBe(401);
  });
});

describe('it fails closed (#5150, 4b)', () => {
  it('refuses with 503, and serves nothing, when the account cannot be read', async () => {
    const brokenDb = { prepare: () => { throw new Error('D1 is down'); } };
    const request = new Request('https://higglehaven.test/api/catalog', { headers: { cookie: 'hh_session=anything' } });
    const refusal = await adultGate(request, brokenDb, ['catalog']);
    expect(refusal.status).toBe(503);
    expect((await refusal.json()).code).toBe('adult_gate_unavailable');
  });

  it('does not grant the tier when a provider cannot be reached: the card step with no Stripe configured leaves the account at none', async () => {
    const account = await unverifiedAccount();
    await api('/auth/card-setup-intent', account.session({ method: 'POST' }));
    const row = await env.DB.prepare('SELECT trust_tier FROM users WHERE email = ?').bind(account.email).first();
    expect(row.trust_tier).toBe('none');
    expect((await api('/catalog', account.session())).response.status).toBe(403);
  });
});
