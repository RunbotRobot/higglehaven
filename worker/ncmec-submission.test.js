// #5425 (leaf B of #3042): the admin's one confirmed send of a recorded report to NCMEC. What must hold: nothing is sent unless the
// switch is on, details are set and the admin confirmed; the preserved bytes go to NCMEC from storage and nowhere else; no file
// name, key or content appears in any response, row or log; a failure says the report has NOT been sent, retracts what was opened
// and loses nothing; a finished report cannot be sent twice.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin } from './test-helpers.js';
import { NCMEC_MAX_FILE_BYTES } from './lib/ncmec-submission.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const ok = (extra = '') => `<reportResponse><responseCode>0</responseCode>${extra}</reportResponse>`;
const NCMEC = /cybertip\.org\/ispws/;

// A faked NCMEC. `fail` names a path that answers an error code.
function fakeNcmec({ fail = null, drop = null, retractFails = false } = {}) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!NCMEC.test(url)) return originalFetch(input, init);
    const path = new URL(url).pathname.replace('/ispws', '');
    calls.push({ path, init });
    if (path === drop) throw new TypeError('connection lost'); // processed or not, the answer never arrives
    if (path === '/retract' && retractFails) return new Response('<reportResponse><responseCode>5102</responseCode></reportResponse>', { status: 200 });
    if (path === fail) return new Response('<reportResponse><responseCode>4200</responseCode></reportResponse>', { status: 200, headers: { 'Request-ID': 'req-bad' } });
    const bodies = {
      '/submit': ok('<reportId>900</reportId>'),
      '/upload': ok('<reportId>900</reportId><fileId>f-1</fileId>'),
    };
    return new Response(bodies[path] ?? ok(), { status: 200, headers: { 'Request-ID': 'req-1' } });
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

async function reportedWithFile(label) {
  const admin = await signupAdmin(`${label}-admin`);
  const target = await signupBuilder(`${label}-target`);
  const suspended = await api('/auth/suspend-account', admin.session({
    method: 'POST', body: JSON.stringify({ email: target.email, reason: 'test suspension for the submission checks' }),
  }));
  const productId = `product-${crypto.randomUUID()}`;
  const key = `models/${label}-secret-name-${crypto.randomUUID()}.glb`;
  await env.MODELS.put(key, new TextEncoder().encode(`bytes-${label}`));
  await env.DB.prepare(`INSERT INTO products (product_id, name, color, width_m, depth_m, height_m, model_url) VALUES (?, ?, 'red', 1, 1, 1, ?)`)
    .bind(productId, `Product ${label}`, `/uploads/${key}`).run();
  const created = await api('/ncmec-reports', admin.session({
    method: 'POST',
    body: JSON.stringify({ decisionType: 'account_suspension', suspensionId: suspended.body.suspension.suspensionId, contentRefs: [{ sourceTable: 'products', sourceId: productId }] }),
  }));
  expect(created.response.status).toBe(201);
  return { admin, reportId: created.body.report.reportId, key };
}

const submit = (admin, reportId, body = { confirm: true }) => api(`/ncmec-reports/${reportId}/submit`, admin.session({ method: 'POST', body: JSON.stringify(body) }));
function setUp() {
  env.NCMEC_SUBMISSION_ENABLED = 'true';
  env.NCMEC_API_USERNAME = 'u';
  env.NCMEC_API_PASSWORD = 'p';
  env.NCMEC_REPORTER_EMAIL = 'reports@example.com';
}
afterEach(() => {
  for (const name of ['NCMEC_SUBMISSION_ENABLED', 'NCMEC_API_USERNAME', 'NCMEC_API_PASSWORD', 'NCMEC_REPORTER_EMAIL']) delete env[name];
});

describe('sending a recorded report to NCMEC (#5425)', () => {
  it('sends nothing while the switch is off, the details are missing or the admin has not confirmed', async () => {
    const { admin, reportId } = await reportedWithFile('guards');
    const net = fakeNcmec();
    try {
      expect((await submit(admin, reportId)).response.status).toBe(409); // switch off
      env.NCMEC_SUBMISSION_ENABLED = 'true';
      expect((await submit(admin, reportId)).response.status).toBe(409); // no credentials
      setUp();
      expect((await submit(admin, reportId, {})).response.status).toBe(400); // no confirm
      expect((await submit(admin, reportId, { confirm: 'yes' })).response.status).toBe(400);
      expect((await api(`/ncmec-reports/${reportId}/submit`, { method: 'POST', body: '{"confirm":true}' })).response.status).toBe(401);
      expect(net.calls).toHaveLength(0);
      expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM ncmec_submissions WHERE report_id = ?').bind(reportId).first('n')).toBe(0);
    } finally { net.restore(); }
  });

  it('shows counts and ids only before it, then opens, uploads, describes and finishes, once', async () => {
    const { admin, reportId, key } = await reportedWithFile('happy');
    setUp();
    const net = fakeNcmec();
    try {
      const before = await api(`/ncmec-reports/${reportId}/submission`, admin.session());
      expect(before.body.submission).toMatchObject({ files: 1, notRetained: 0, switchedOn: true, configured: true, finished: false, service: 'NCMEC test service' });
      const sent = await submit(admin, reportId);
      expect(sent.response.status, JSON.stringify(sent.body)).toBe(201);
      expect(net.calls.map((c) => c.path)).toEqual(['/submit', '/upload', '/fileinfo', '/finish']);
      expect(net.calls[0].init.body).toContain('<email>reports@example.com</email>');
      expect(net.calls[2].init.body).toContain('<fileViewedByEsp>false</fileViewedByEsp>');
      // Nothing that names or holds a file is in any answer, row or log line.
      const row = await env.DB.prepare('SELECT * FROM ncmec_submissions WHERE report_id = ?').bind(reportId).first();
      expect(row).toMatchObject({ state: 'finished', ncmec_report_id: '900' });
      const log = await env.DB.prepare(`SELECT detail_json FROM admin_action_log WHERE action_type = 'ncmec_report_submit' AND target_id = ?`).bind(reportId).first();
      const leaked = JSON.stringify([sent.body, before.body, row, log]);
      expect(leaked).not.toContain('secret-name');
      expect(leaked).not.toContain(key);
      // A finished report is never sent twice, and the list says so.
      expect((await submit(admin, reportId)).response.status).toBe(409);
      expect(net.calls).toHaveLength(4);
      const list = await api('/ncmec-reports', admin.session());
      expect(list.body.reports.find((r) => r.reportId === reportId).submission).toMatchObject({ finished: true });
    } finally { net.restore(); }
  });

  it('says the report has NOT been sent when NCMEC refuses a step, retracts it, keeps everything preserved, and records it', async () => {
    const { admin, reportId } = await reportedWithFile('fails');
    setUp();
    const net = fakeNcmec({ fail: '/upload' });
    try {
      const refused = await submit(admin, reportId);
      expect(refused.response.status).toBe(502);
      expect(refused.body.error).toMatch(/NOT been sent/);
      expect(refused.body.error).toContain('malformed file');
      expect(net.calls.map((c) => c.path)).toEqual(['/submit', '/upload', '/retract']);
      const row = await env.DB.prepare('SELECT * FROM ncmec_submissions WHERE report_id = ?').bind(reportId).first();
      expect(row).toMatchObject({ state: 'failed', failed_step: 'upload', request_id: 'req-bad', ncmec_report_id: null, retract_result: 'retracted' });
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM ncmec_evidence WHERE report_id = ?').bind(reportId).first('n'))).toBe(1);
      const view = await api(`/ncmec-reports/${reportId}/submission`, admin.session());
      expect(view.body.submission).toMatchObject({ finished: false });
      expect(view.body.submission.attempts[0]).toMatchObject({ state: 'failed', failedStep: 'upload' });
    } finally { net.restore(); }
  });

  it('a failed attempt does not use up the report\'s slot, so the retry it invites is not refused (#5426)', async () => {
    const { admin, reportId } = await reportedWithFile('retry');
    setUp();
    const bad = fakeNcmec({ fail: '/upload' });
    try { expect((await submit(admin, reportId)).response.status).toBe(502); } finally { bad.restore(); }
    const good = fakeNcmec();
    try { expect((await submit(admin, reportId)).response.status).toBe(201); } finally { good.restore(); }
  });

  it('records that a retract failed and says the half-opened report expires by itself (#5426)', async () => {
    const { admin, reportId } = await reportedWithFile('noretract');
    setUp();
    const original = globalThis.fetch;
    const net = fakeNcmec({ fail: '/upload' });
    const wrapped = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.endsWith('/retract')) return new Response('<reportResponse><responseCode>5101</responseCode></reportResponse>', { status: 200 });
      return wrapped(input, init);
    };
    try {
      const refused = await submit(admin, reportId);
      expect(refused.response.status).toBe(502);
      expect(refused.body.error).toMatch(/could not be cancelled/);
      const row = await env.DB.prepare('SELECT retract_result FROM ncmec_submissions WHERE report_id = ?').bind(reportId).first();
      expect(row.retract_result).toBe('failed');
    } finally { globalThis.fetch = original; net.restore(); }
  });

  it('when finish gets no answer and the retract fails, says it may have been sent, keeps the slot and warns the next confirmation (#5426)', async () => {
    const { admin, reportId } = await reportedWithFile('maybe');
    setUp();
    const net = fakeNcmec({ drop: '/finish', retractFails: true });
    try {
      const refused = await submit(admin, reportId);
      expect(refused.response.status).toBe(502);
      expect(refused.body.code).toBe('ncmec_maybe_sent');
      expect(refused.body.error).toMatch(/may HAVE been sent/);
      expect(refused.body.error).not.toMatch(/NOT been sent/);
      const row = await env.DB.prepare('SELECT state, error FROM ncmec_submissions WHERE report_id = ?').bind(reportId).first();
      expect(row.error).toMatch(/may have been sent/);
      // The slot is kept: an immediate second tap is refused rather than filing another report.
      expect((await submit(admin, reportId)).response.status).toBe(429);
      const view = await api(`/ncmec-reports/${reportId}/submission`, admin.session());
      expect(view.body.submission.maybeSent).toBe(true);
    } finally { net.restore(); }
  });

  it('when finish gets no answer but the retract works, the report was not sent and the ordinary retry stands (#5426)', async () => {
    const { admin, reportId } = await reportedWithFile('notsent');
    setUp();
    const net = fakeNcmec({ drop: '/finish' });
    try {
      const refused = await submit(admin, reportId);
      expect(refused.response.status).toBe(502);
      expect(refused.body.code).toBe('ncmec_not_sent');
      expect(refused.body.error).toMatch(/NOT been sent/);
    } finally { net.restore(); }
    const good = fakeNcmec();
    try { expect((await submit(admin, reportId)).response.status).toBe(201); } finally { good.restore(); }
  });

  describe('when the attempt itself cannot be recorded (#5426)', () => {
    // A row that will not insert: the attempt table refuses it, the way a full or failing database would.
    const breakInserts = () => env.DB.exec("CREATE TRIGGER test_break_ncmec_insert BEFORE INSERT ON ncmec_submissions BEGIN SELECT RAISE(ABORT, 'boom'); END");
    const fixInserts = () => env.DB.exec('DROP TRIGGER IF EXISTS test_break_ncmec_insert');

    it('a report that may have been sent says so even then, and keeps the slot', async () => {
      const { admin, reportId } = await reportedWithFile('norecmaybe');
      setUp();
      const net = fakeNcmec({ drop: '/finish', retractFails: true });
      await breakInserts();
      try {
        const refused = await submit(admin, reportId);
        expect(refused.response.status).toBe(500);
        expect(refused.body.error).toMatch(/may HAVE been sent/);
        expect(refused.body.error).toMatch(/Do not send it again until you have checked/);
        expect(refused.body.error).not.toMatch(/NOT been sent|You can send it again/);
        expect((await submit(admin, reportId)).response.status).toBe(429); // the slot is kept
      } finally { net.restore(); await fixInserts(); }
    });

    it('a report that was not sent says it can be sent again, and the slot does not block that', async () => {
      const { admin, reportId } = await reportedWithFile('norecnot');
      setUp();
      const net = fakeNcmec({ fail: '/fileinfo' });
      await breakInserts();
      try {
        const refused = await submit(admin, reportId);
        expect(refused.response.status).toBe(500);
        expect(refused.body.error).toMatch(/NOT been sent/);
        expect(refused.body.error).toMatch(/You can send it again/);
      } finally { net.restore(); await fixInserts(); }
      const good = fakeNcmec();
      try { expect((await submit(admin, reportId)).response.status).toBe(201); } finally { good.restore(); }
    });
  });

  it('refuses before opening any report when a preserved file is too big or gone (#5426)', async () => {
    const { admin, reportId, key } = await reportedWithFile('toobig');
    setUp();
    const net = fakeNcmec();
    try {
      const evidence = await env.DB.prepare('SELECT content_json FROM ncmec_evidence WHERE report_id = ?').bind(reportId).first();
      const evidenceKey = JSON.parse(evidence.content_json)[0].r2Keys[0].evidenceKey;
      await env.MODELS.put(evidenceKey, new Uint8Array(NCMEC_MAX_FILE_BYTES + 1));
      const big = await submit(admin, reportId);
      expect(big.response.status).toBe(409);
      expect(big.body.error).toMatch(/Nothing was sent/);
      await env.MODELS.delete(evidenceKey);
      const gone = await submit(admin, reportId);
      expect(gone.response.status).toBe(409);
      expect(net.calls).toEqual([]);
      expect(key).toBeTruthy();
    } finally { net.restore(); }
  });

  it('a submission row can never be edited or removed', async () => {
    const { admin, reportId } = await reportedWithFile('immutable');
    setUp();
    const net = fakeNcmec();
    try {
      expect((await submit(admin, reportId)).response.status).toBe(201);
      await expect(env.DB.prepare('UPDATE ncmec_submissions SET state = ? WHERE report_id = ?').bind('failed', reportId).run()).rejects.toThrow();
      await expect(env.DB.prepare('DELETE FROM ncmec_submissions WHERE report_id = ?').bind(reportId).run()).rejects.toThrow();
    } finally { net.restore(); }
  });
});
