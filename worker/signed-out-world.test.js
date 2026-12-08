// #5150 (the rest of leaf 4): a request with no session gets nothing of the world either. The vitest bindings pin the closure off for
// the many suites that read the public routes signed out; this file turns it on and walks every route the Worker dispatches.
import { SELF, applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, signupBuilder, withSession } from './test-helpers.js';
import { ALLOWED_ROUTE_PREFIXES, SIGNED_OUT_EXTRA_ROUTE_PREFIXES } from './lib/adult-gate.js';

const sources = import.meta.glob('./index.js', { query: '?raw', import: 'default', eager: true });
const DISPATCHED = [...new Set([...sources['./index.js'].matchAll(/route\[0\] === '([a-z0-9-]+)'/g)].map((m) => m[1]))].sort();

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(() => { env.SIGNED_OUT_WORLD_CLOSED = 'true'; });
afterEach(() => { env.SIGNED_OUT_WORLD_CLOSED = 'false'; });

const REFUSAL = { code: 'sign_in_required' };

describe('a request with no session gets nothing of the world (#5150)', () => {
  it('refuses every dispatched route outside the allow-list, for every method, with the one refusal', async () => {
    const closed = DISPATCHED.filter((name) => !ALLOWED_ROUTE_PREFIXES.has(name) && !SIGNED_OUT_EXTRA_ROUTE_PREFIXES.has(name));
    expect(closed.length).toBeGreaterThan(40);
    for (const name of ['catalog', 'landlets', 'instances', 'world', 'auctions', 'builders', 'sellers', 'credit-orbs', 'far-placements', 'models', 'presence']) {
      expect(closed, name).toContain(name);
    }
    const calls = closed.flatMap((name) => ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].flatMap((method) => (
      [`/${name}`, `/${name}/anything`].map((path) => ({ method, path }))
    )));
    for (let i = 0; i < calls.length; i += 40) {
      await Promise.all(calls.slice(i, i + 40).map(async ({ method, path }) => {
        const result = await api(path, { method, ...(method === 'GET' ? {} : { body: JSON.stringify({}) }) });
        expect(result.response.status, `${method} ${path}`).toBe(401);
        expect(result.body, `${method} ${path}`).toMatchObject(REFUSAL);
      }));
    }
  }, 120000);

  it('refuses a route nobody dispatches too: default deny', async () => {
    const result = await api('/a-route-added-next-month');
    expect(result.response.status).toBe(401);
    expect(result.body).toMatchObject(REFUSAL);
  });

  it('refuses an expired or unknown cookie the same way', async () => {
    const result = await api('/catalog', withSession('not-a-real-session-token'));
    expect(result.response.status).toBe(401);
    expect(result.body).toMatchObject(REFUSAL);
  });

  it('keeps open exactly what a signed-out visitor needs to sign up and in: the allow-list, and the Control Room, which carries its own key', async () => {
    expect([...ALLOWED_ROUTE_PREFIXES].sort()).toEqual(['auth', 'basket-config', 'csp-report', 'health', 'legal-config', 'shipping-config']);
    expect([...SIGNED_OUT_EXTRA_ROUTE_PREFIXES]).toEqual(['control-room']);
    for (const path of ['/health', '/legal-config', '/shipping-config', '/basket-config']) {
      const result = await api(path);
      expect(result.response.status, path).toBe(200);
    }
    const signedOutMe = await api('/auth/me');
    expect(signedOutMe.response.status).toBe(200);
    expect(signedOutMe.body.user).toBeNull();
    // The Control Room answers for itself (its own key or an admin session), not with the sign-in refusal.
    const controlRoom = await api('/control-room/tasks');
    expect(controlRoom.body.code).not.toBe('sign_in_required');
  });

  it('serves a person who has signed in as before, and refuses uploaded files signed out', async () => {
    const person = await signupBuilder('signed-out-world-ok');
    expect((await api('/catalog', person.session())).response.status).toBe(200);
    const signedOutFile = await SELF.fetch('https://higglehaven.test/uploads/anything.glb');
    expect(signedOutFile.status).toBe(401);
    expect((await signedOutFile.json()).code).toBe('sign_in_required');
  });

  it('is off when the switch says so (the other suites rely on it)', async () => {
    env.SIGNED_OUT_WORLD_CLOSED = 'false';
    expect((await api('/catalog')).response.status).toBe(200);
  });
});
