// The catalogue and its model files are closed to a signed-out visitor (#5150), so the read-only catalogue scripts
// (scan-model-tiers.mjs, render-model-tiers.mjs) sign in first, the way scripts/live-site.mjs does: on the live site as the
// fleet account --name names (your own session's; the session's proxy adds the fleet key, so run node with
// NODE_USE_ENV_PROXY=1), on a local server (--login local) as a throwaway account cleared through the dev-mode card step.
// The session cookie is held in memory for the run only. It is never printed and never written anywhere.
export function createCatalogueSession({ base, name, login = 'fleet', label, fetchFn = fetch }) {
  let cookie = '';
  const withSession = (init = {}) => ({ ...init, headers: { ...(init.headers || {}), ...(cookie ? { cookie } : {}) } });
  const sessionFetch = (path, init) => fetchFn(base + path, withSession(init));
  async function postJson(path, body) {
    const response = await sessionFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    const set = response.headers.getSetCookie?.() ?? [];
    if (set.length > 0) cookie = set.map((line) => line.split(';')[0]).join('; ');
    return response;
  }
  // Resolves when signed in; throws an Error whose message says what to do otherwise.
  async function signIn() {
    if (!name) throw new Error(`${label}: the catalogue is closed to a signed-out visitor: pass --name <your fleet account> (and --login local against a local server).`);
    if (login === 'fleet') {
      const response = await postJson('/api/auth/fleet-login', { name });
      if (response.status === 401) throw new Error(`${label}: the live site answered 401: the fleet key is not configured for this environment. Say so on your PR or issue and stop.`);
      if (response.status === 404) throw new Error(`${label}: fleet login answered 404: the fleet key is not accepted here (is NODE_USE_ENV_PROXY=1 set, so that node uses the session's proxy?).`);
      if (!response.ok) throw new Error(`${label}: fleet login failed with HTTP ${response.status}.`);
      return;
    }
    const email = `${name}@e2e.test`;
    const password = 'live-site-local-password-123';
    const signup = await postJson('/api/auth/signup', { email, password, username: name, ageAttested: true });
    if (!signup.ok) {
      const again = await postJson('/api/auth/login', { email, password });
      if (!again.ok) throw new Error(`${label}: could not sign in locally (signup ${signup.status}, login ${again.status}).`);
    }
    await postJson('/api/auth/confirm-card');
  }
  return { signIn, fetch: sessionFetch };
}
