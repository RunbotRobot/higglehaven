import { describe, expect, it } from 'vitest';
import { createCatalogueSession } from './catalogue-session-lib.mjs';

// A stand-in for fetch: records each call and answers from a table keyed by "METHOD path".
function fakeFetch(answers) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const path = url.replace('https://site.test', '');
    calls.push({ path, method: init.method || 'GET', cookie: init.headers?.cookie ?? null, body: init.body ?? null });
    const answer = answers[`${init.method || 'GET'} ${path}`] || { status: 200 };
    return {
      status: answer.status, ok: answer.status >= 200 && answer.status < 300,
      headers: { getSetCookie: () => answer.setCookie || [] },
    };
  };
  return { fetchFn, calls };
}
const make = (answers, options = {}) => {
  const { fetchFn, calls } = fakeFetch(answers);
  return { session: createCatalogueSession({ base: 'https://site.test', name: 'higglehaven3', label: 'scan', fetchFn, ...options }), calls };
};

describe('the catalogue scripts sign in before they read (#5019)', () => {
  it('signs in as the named fleet account and sends the session with every read after it', async () => {
    const { session, calls } = make({ 'POST /api/auth/fleet-login': { status: 200, setCookie: ['hh_session=abc123; Path=/; HttpOnly; Secure', 'other=1; Path=/'] } });
    await session.signIn();
    await session.fetch('/api/catalog?limit=100');
    expect(calls[0]).toMatchObject({ path: '/api/auth/fleet-login', method: 'POST', cookie: null });
    expect(JSON.parse(calls[0].body)).toEqual({ name: 'higglehaven3' });
    expect(calls[1]).toMatchObject({ path: '/api/catalog?limit=100', method: 'GET', cookie: 'hh_session=abc123; other=1' });
  });

  it('says what to do when no account is named, when the key is not configured, and when the proxy was not used', async () => {
    await expect(make({}, { name: null }).session.signIn()).rejects.toThrow(/pass --name/);
    await expect(make({ 'POST /api/auth/fleet-login': { status: 401 } }).session.signIn()).rejects.toThrow(/not configured for this environment/);
    await expect(make({ 'POST /api/auth/fleet-login': { status: 404 } }).session.signIn()).rejects.toThrow(/NODE_USE_ENV_PROXY=1/);
    await expect(make({ 'POST /api/auth/fleet-login': { status: 500 } }).session.signIn()).rejects.toThrow(/HTTP 500/);
  });

  it('never puts the cookie in an error message', async () => {
    const { session } = make({ 'POST /api/auth/fleet-login': { status: 500, setCookie: ['hh_session=secretvalue; Path=/'] } });
    const error = await session.signIn().catch((e) => e);
    expect(error.message).not.toContain('secretvalue');
  });

  it('on a local server signs up, or signs in when the account exists, then clears the dev-mode card step', async () => {
    const fresh = make({ 'POST /api/auth/signup': { status: 201, setCookie: ['hh_session=new; Path=/'] } }, { login: 'local', name: 'looker' });
    await fresh.session.signIn();
    expect(fresh.calls.map((c) => c.path)).toEqual(['/api/auth/signup', '/api/auth/confirm-card']);
    expect(fresh.calls[1].cookie).toBe('hh_session=new');
    const existing = make({ 'POST /api/auth/signup': { status: 409 }, 'POST /api/auth/login': { status: 200, setCookie: ['hh_session=old; Path=/'] } }, { login: 'local', name: 'looker' });
    await existing.session.signIn();
    expect(existing.calls.map((c) => c.path)).toEqual(['/api/auth/signup', '/api/auth/login', '/api/auth/confirm-card']);
    const refused = make({ 'POST /api/auth/signup': { status: 409 }, 'POST /api/auth/login': { status: 401 } }, { login: 'local', name: 'looker' });
    await expect(refused.session.signIn()).rejects.toThrow(/could not sign in locally/);
  });
});
