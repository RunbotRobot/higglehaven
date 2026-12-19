// #5427 (leaf D of #3042), first slice: the admin's connection check against NCMEC's test service. What must hold: it never calls the
// live CyberTipline, never answers a credential or a body, says ok / not ok with the code and Request-ID, is admin-only and rate
// limited, and writes one admin log row without any detail beyond those.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const NCMEC = /cybertip\.org\/ispws/;
function fakeNcmec(body, { status = 200, requestId = 'req-chk' } = {}) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!NCMEC.test(url)) return originalFetch(input, init);
    calls.push({ url, init });
    return new Response(body, { status, headers: { 'Request-ID': requestId } });
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}
const okXml = '<reportResponse><responseCode>0</responseCode></reportResponse>';
const check = (admin) => api('/ncmec-reports/connection-check', admin.session({ method: 'POST' }));
afterEach(() => {
  for (const name of ['NCMEC_API_USERNAME', 'NCMEC_API_PASSWORD', 'NCMEC_API_MODE']) delete env[name];
});

describe('NCMEC connection check (#5427)', () => {
  it('is admin-only and calls nothing for anyone else', async () => {
    env.NCMEC_API_USERNAME = 'secret-user';
    env.NCMEC_API_PASSWORD = 'secret-pass';
    const net = fakeNcmec(okXml);
    try {
      const builder = await signupBuilder('chk-builder');
      expect((await check(builder)).response.status).toBe(403);
      expect(net.calls).toHaveLength(0);
    } finally { net.restore(); }
  });

  it('says nothing was sent when the details are not set up, and refuses the live service', async () => {
    const admin = await signupAdmin('chk-guards');
    const net = fakeNcmec(okXml);
    try {
      expect((await check(admin)).response.status).toBe(409);
      env.NCMEC_API_USERNAME = 'secret-user';
      env.NCMEC_API_PASSWORD = 'secret-pass';
      env.NCMEC_API_MODE = 'production';
      const live = await check(admin);
      expect(live.response.status).toBe(409);
      expect(net.calls).toHaveLength(0);
    } finally { net.restore(); }
  });

  it('answers ok with the Request-ID against the test service, and shows no credential', async () => {
    const admin = await signupAdmin('chk-ok');
    env.NCMEC_API_USERNAME = 'secret-user';
    env.NCMEC_API_PASSWORD = 'secret-pass';
    const net = fakeNcmec(okXml);
    try {
      const out = await check(admin);
      expect(out.response.status).toBe(200);
      expect(out.body.check).toEqual({ ok: true, code: 0, httpStatus: 200, requestId: 'req-chk', service: 'NCMEC test service' });
      expect(net.calls).toHaveLength(1);
      expect(net.calls[0].url).toBe('https://exttest.cybertip.org/ispws/status');
      expect(JSON.stringify(out.body)).not.toMatch(/secret-user|secret-pass/);
      const log = await env.DB.prepare(`SELECT detail_json FROM admin_action_log WHERE action_type = 'ncmec_connection_check' ORDER BY created_at DESC LIMIT 1`).first();
      expect(JSON.parse(log.detail_json)).toEqual({ ok: true, code: 0, httpStatus: 200, requestId: 'req-chk' });
    } finally { net.restore(); }
  });

  it('answers not ok with NCMEC\'s code when the details are refused, without the response body', async () => {
    const admin = await signupAdmin('chk-refused');
    env.NCMEC_API_USERNAME = 'secret-user';
    env.NCMEC_API_PASSWORD = 'secret-pass';
    const net = fakeNcmec('<reportResponse><responseCode>2000</responseCode><responseDescription>echo-me</responseDescription></reportResponse>', { status: 401, requestId: 'req-401' });
    try {
      const out = await check(admin);
      expect(out.response.status).toBe(200);
      expect(out.body.check).toMatchObject({ ok: false, code: 2000, httpStatus: 401, requestId: 'req-401' });
      expect(out.body.check.message).toMatch(/authentication required/);
      expect(JSON.stringify(out.body)).not.toMatch(/echo-me|secret-/);
    } finally { net.restore(); }
  });

  it('is rate limited', async () => {
    const admin = await signupAdmin('chk-rate');
    env.NCMEC_API_USERNAME = 'u';
    env.NCMEC_API_PASSWORD = 'p';
    const net = fakeNcmec(okXml);
    try {
      const seen = [];
      for (let i = 0; i < 7; i += 1) seen.push((await check(admin)).response.status);
      expect(seen.at(-1)).toBe(429);
      expect(net.calls.length).toBeLessThanOrEqual(6);
    } finally { net.restore(); }
  });
});
