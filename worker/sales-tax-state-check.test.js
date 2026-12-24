// #5617 (part of #1402): "Ask the state now", the admin check of the state's rate lookup. The state is faked at the fetch
// boundary; what is held to is that the answer is read the way a sale reads it, that nothing is stored, that it works with
// the switch off, and who may ask. Own file (own D1 and worker isolate).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder } from './test-helpers.js';
import { runStateCheck, STATE_CHECK_ADDRESS, STATE_CHECK_RATE_LIMIT_MAX } from './lib/sales-tax-state-check.js';
import { lookupWashingtonRate } from './lib/sales-tax-rate.js';

let admin;
let viewer;
let person;
const originalFetch = globalThis.fetch;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('stsc-admin');
  person = await signupBuilder('stsc-person');
  viewer = await signupBuilder('stsc-viewer');
  await env.DB.prepare('UPDATE users SET is_admin_viewer = 1 WHERE email = ?').bind(viewer.email).run();
});
afterEach(() => { globalThis.fetch = originalFetch; });

// The state as the Worker reaches it: `reply(url)` answers each request to its host; every other request goes through.
function fakeState(reply) {
  const asked = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('webgis.dor.wa.gov')) return originalFetch(input, init);
    asked.push(url);
    return reply(url, asked.length);
  };
  return asked;
}
const check = (who = admin) => api('/auth/admin-sales-tax-state-check', who.session());

describe('runStateCheck', () => {
  it('reads the state\'s answer the way a sale does, and says how long it took', async () => {
    const seen = [];
    const result = await runStateCheck(async (url) => { seen.push(url); return new Response('LocationCode=3403 Rate=.1 ResultCode=2'); });
    expect(result).toMatchObject({ answered: true, tries: 1, rateBps: 1000, locationCode: 3403, resultCode: 2 });
    expect(result.ms).toBeGreaterThanOrEqual(0);
    const asked = new URL(seen[0]);
    expect(asked.origin + asked.pathname).toBe('https://webgis.dor.wa.gov/webapi/addressrates.aspx');
    expect(Object.fromEntries(asked.searchParams)).toEqual({ output: 'text', addr: STATE_CHECK_ADDRESS.line1, city: 'Olympia', zip: '98504' });
  });

  it('tries twice, as a sale does, and says why the last try got nothing', async () => {
    expect(await runStateCheck(async () => new Response('down', { status: 503 }))).toMatchObject({ answered: false, tries: 2, why: 'http_503' });
    expect(await runStateCheck(async () => new Response('<html>maintenance</html>'))).toMatchObject({ answered: false, tries: 2, why: 'unreadable' });
    expect(await runStateCheck(async () => { throw Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' }); })).toMatchObject({ answered: false, tries: 2, why: 'timeout' });
    expect(await runStateCheck(async () => { throw new Error('connection refused'); })).toMatchObject({ answered: false, tries: 2, why: 'error' });
    let n = 0;
    expect(await runStateCheck(async () => (++n === 1 ? new Response('x', { status: 500 }) : new Response('LocationCode=3403 Rate=.1 ResultCode=0')))).toMatchObject({ answered: true, tries: 2, rateBps: 1000 });
  });

  it('says so when the state no longer knows the fixed address', async () => {
    expect(await runStateCheck(async () => new Response('LocationCode=-1 Rate=-1 ResultCode=6'))).toMatchObject({ answered: false, why: 'unplaced' });
  });
});

describe('a sale is asked exactly as before (the trace is the check\'s alone)', () => {
  it('lookupWashingtonRate still answers from the state and falls to nothing when it is down', async () => {
    const address = { line1: '400 Broad St', city: 'Seattle', region: 'WA', postalCode: '98109', country: 'US' };
    expect(await lookupWashingtonRate(address, { fetchFn: async () => new Response('LocationCode=1726 Rate=.1055 ResultCode=2') })).toMatchObject({ rateBps: 1055, locationCode: 1726, tier: 'state' });
    expect(await lookupWashingtonRate(address, { fetchFn: async () => new Response('down', { status: 503 }) })).toEqual({ unavailable: true });
  });
});

describe('GET /api/auth/admin-sales-tax-state-check', () => {
  it('answers an admin with what the state said, with the switch off, and stores nothing', async () => {
    expect(env.SALES_TAX_ENABLED).not.toBe('true');
    const asked = fakeState(() => new Response('LocationCode=3403 Rate=.1 ResultCode=2'));
    const { response, body } = await check();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ answered: true, tries: 1, rateBps: 1000, locationCode: 3403, resultCode: 2, salesTaxOn: false, address: { line1: '416 Sid Snyder Ave SW', city: 'Olympia', postalCode: '98504' } });
    expect(asked).toHaveLength(1);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM wa_sales_tax_rate_answers').first()).n).toBe(0);
  });

  it('says the state did not answer, and why', async () => {
    fakeState(() => new Response('down', { status: 503 }));
    const { response, body } = await check();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ answered: false, tries: 2, why: 'http_503' });
  });

  it('a look-only admin may ask; anyone else is refused, signed in or not, and the state is not asked for them', async () => {
    const asked = fakeState(() => new Response('LocationCode=3403 Rate=.1 ResultCode=2'));
    expect((await check(viewer)).response.status).toBe(200);
    const before = asked.length;
    expect((await check(person)).response.status).toBe(403);
    expect((await api('/auth/admin-sales-tax-state-check')).response.status).toBe(401);
    expect(asked.length).toBe(before);
  });

  it('is limited for each admin, so it cannot be turned on the state\'s service', async () => {
    const limited = await signupAdmin('stsc-limited');
    const asked = fakeState(() => new Response('LocationCode=3403 Rate=.1 ResultCode=2'));
    for (let i = 0; i < STATE_CHECK_RATE_LIMIT_MAX; i += 1) expect((await check(limited)).response.status).toBe(200);
    const refused = await check(limited);
    expect(refused.response.status).toBe(429);
    expect(asked).toHaveLength(STATE_CHECK_RATE_LIMIT_MAX);
  });
});
