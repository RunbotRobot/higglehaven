// #5427 slice 3: the admin's test run against NCMEC's test service. What must hold: admin-only; refused with no call on the live
// service or without details; the four steps run in order and end in a retract; the report is never finished; the file sent is the
// fixed harmless picture; the answer carries codes and Request-IDs only (no credential, no body, no NCMEC report id); a refused
// step still ends in a retract; one admin log row; rate limited.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const NCMEC = /cybertip\.org\/ispws/;
const ok = (extra = '') => `<reportResponse><responseCode>0</responseCode>${extra}</reportResponse>`;
function fakeNcmec({ fail = null } = {}) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!NCMEC.test(url)) return originalFetch(input, init);
    const path = new URL(url).pathname.replace('/ispws', '');
    calls.push({ url, path, init });
    if (path === fail) return new Response('<reportResponse><responseCode>4200</responseCode><responseDescription>echo-me</responseDescription></reportResponse>', { status: 200, headers: { 'Request-ID': 'req-bad' } });
    const bodies = { '/submit': ok('<reportId>NCMEC-REPORT-77</reportId>'), '/upload': ok('<reportId>NCMEC-REPORT-77</reportId><fileId>f-1</fileId>') };
    return new Response(bodies[path] ?? ok(), { status: 200, headers: { 'Request-ID': `req-${path.slice(1)}` } });
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}
const run = (admin) => api('/ncmec-reports/test-run', admin.session({ method: 'POST' }));
function setUp() {
  env.NCMEC_API_USERNAME = 'secret-user';
  env.NCMEC_API_PASSWORD = 'secret-pass';
  env.NCMEC_REPORTER_EMAIL = 'reports@example.com';
}
afterEach(() => {
  for (const name of ['NCMEC_API_USERNAME', 'NCMEC_API_PASSWORD', 'NCMEC_API_MODE', 'NCMEC_REPORTER_EMAIL']) delete env[name];
});

describe('NCMEC test run (#5427)', () => {
  it('is admin-only, and sends nothing without details or against the live service', async () => {
    const net = fakeNcmec();
    try {
      const builder = await signupBuilder('tr-builder');
      expect((await run(builder)).response.status).toBe(403);
      const admin = await signupAdmin('tr-guards');
      expect((await run(admin)).response.status).toBe(409); // no details
      setUp();
      env.NCMEC_API_MODE = 'production';
      expect((await run(admin)).response.status).toBe(409);
      expect(net.calls).toHaveLength(0);
    } finally { net.restore(); }
  });

  it('opens, uploads the harmless picture, sends its details, retracts, and never finishes', async () => {
    const admin = await signupAdmin('tr-happy');
    setUp();
    const net = fakeNcmec();
    try {
      const out = await run(admin);
      expect(out.response.status).toBe(200);
      expect(net.calls.map((c) => c.path)).toEqual(['/submit', '/upload', '/fileinfo', '/retract']);
      expect(net.calls.every((c) => c.url.startsWith('https://exttest.cybertip.org/ispws/'))).toBe(true);
      const form = net.calls[1].init.body;
      expect(form.get('file').type).toBe('image/png');
      expect(form.get('file').size).toBeLessThan(200);
      expect(net.calls[2].init.body).toContain('<fileViewedByEsp>false</fileViewedByEsp>');
      expect(out.body.run.ok).toBe(true);
      expect(out.body.run.steps.map((s) => s.step)).toEqual(['open', 'upload', 'fileinfo', 'retract']);
      expect(JSON.stringify(out.body)).not.toMatch(/secret-|NCMEC-REPORT-77|f-1/);
      const log = await env.DB.prepare(`SELECT detail_json FROM admin_action_log WHERE action_type = 'ncmec_test_run' ORDER BY created_at DESC LIMIT 1`).first();
      expect(JSON.parse(log.detail_json).ok).toBe(true);
    } finally { net.restore(); }
  });

  it('a refused middle step is said, shows no body, and the report is still retracted', async () => {
    const admin = await signupAdmin('tr-refused');
    setUp();
    const net = fakeNcmec({ fail: '/upload' });
    try {
      const out = await run(admin);
      expect(out.response.status).toBe(200);
      expect(out.body.run.ok).toBe(false);
      expect(out.body.run.steps.find((s) => s.step === 'upload')).toMatchObject({ ok: false, code: 4200, requestId: 'req-bad' });
      expect(net.calls.map((c) => c.path)).toEqual(['/submit', '/upload', '/retract']);
      expect(JSON.stringify(out.body)).not.toMatch(/echo-me|secret-/);
    } finally { net.restore(); }
  });

  it('a refused open stops there with nothing left open to retract, and the run is rate limited', async () => {
    const admin = await signupAdmin('tr-rate');
    setUp();
    const net = fakeNcmec({ fail: '/submit' });
    try {
      const first = await run(admin);
      expect(first.body.run.steps.map((s) => s.step)).toEqual(['open']);
      expect(net.calls.map((c) => c.path)).toEqual(['/submit']);
      await run(admin);
      await run(admin);
      expect((await run(admin)).response.status).toBe(429);
    } finally { net.restore(); }
  });
  it('retracts even when a middle step fails in some way that is not a refusal', async () => {
    const admin = await signupAdmin('tr-throws');
    setUp();
    await env.DB.prepare("DELETE FROM rate_limit_events WHERE bucket_key = 'ncmec-test-run'").run(); // earlier tests used the window
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!NCMEC.test(url)) return originalFetch(input, init);
      const path = new URL(url).pathname.replace('/ispws', '');
      calls.push(path);
      // A response whose headers cannot be read: it fails inside the client in a way that is not a refusal, so it is not turned into one.
      if (path === '/upload') return { ok: true, status: 200, get headers() { throw new TypeError('not a refusal'); }, text: async () => '' };
      return new Response(path === '/submit' ? ok('<reportId>77</reportId>') : ok(), { status: 200, headers: { 'Request-ID': 'r' } });
    };
    try {
      const out = await run(admin);
      expect(out.response.status).toBe(500); // the run itself fails, but nothing is left open
      expect(calls).toEqual(['/submit', '/upload', '/retract']);
    } finally { globalThis.fetch = originalFetch; }
  });
});
