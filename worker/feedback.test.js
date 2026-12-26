// #2719 (sub-issue of #2715, "[Tracking] In-app 'Submit Feedback' bug
// reports with automatic rendering-state capture"): POST /api/feedback/bug-report
// and GET /api/feedback/bug-reports/:id/screenshot (worker/lib/feedback.js).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, extractSessionCookie, withSession, signup, signupAdmin } from './test-helpers.js';

let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('feedback-test-admin');
  adminSession = admin.session;
});

function screenshotFile(bytes = 16) {
  return new File([new Uint8Array(bytes)], 'feedback.png', { type: 'image/png' });
}

function metadataFor(overrides = {}) {
  return JSON.stringify({
    description: 'Something looked wrong',
    webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX)',
    webglVendor: 'Google Inc.',
    userAgent: 'test-agent/1.0',
    platform: 'TestOS',
    renderStateBuffer: [{ t: 0, x: 1 }, { t: 1, x: 2 }],
    submittedAt: new Date().toISOString(),
    userId: 'forged-user-id-should-be-ignored',
    ...overrides,
  });
}

async function postBugReport({ screenshot = screenshotFile(), metadata = metadataFor(), session, headers } = {}) {
  const form = new FormData();
  if (screenshot !== null) form.set('screenshot', screenshot);
  if (metadata !== null) form.set('metadata', metadata);
  return SELF.fetch('https://higglehaven.test/api/feedback/bug-report', {
    method: 'POST',
    body: form,
    headers: {
      'cf-connecting-ip': `test-${crypto.randomUUID()}`,
      ...(session ? { cookie: `hh_session=${session}` } : {}),
      ...headers,
    },
  });
}

describe('POST /api/feedback/bug-report', () => {
  it('stores an anonymous report with a screenshot and ignores the client-forged userId', async () => {
    const response = await postBugReport();
    const body = await response.json();
    expect(response.status).toBe(201);
    expect(body.reportId).toMatch(/^report-/);

    const row = await env.DB.prepare('SELECT * FROM bug_reports WHERE report_id = ?').bind(body.reportId).first();
    expect(row.user_id).toBeNull();
    expect(row.description).toBe('Something looked wrong');
    expect(row.webgl_renderer).toBe('ANGLE (NVIDIA, NVIDIA GeForce RTX)');
    expect(row.screenshot_url).toBe(`/api/feedback/bug-reports/${body.reportId}/screenshot`);
    expect(JSON.parse(row.render_state_buffer_json)).toEqual([{ t: 0, x: 1 }, { t: 1, x: 2 }]);
  });

  it('records the real session user_id, not a client-supplied one', async () => {
    const email = `feedback-${crypto.randomUUID()}@example.com`;
    const signedUp = await signup(email, 'a fine long password here');
    const sessionToken = extractSessionCookie(signedUp.response);
    const me = await api('/auth/me', withSession(sessionToken));

    const response = await postBugReport({ session: sessionToken });
    const body = await response.json();
    expect(response.status).toBe(201);

    const row = await env.DB.prepare('SELECT user_id FROM bug_reports WHERE report_id = ?').bind(body.reportId).first();
    expect(row.user_id).toBe(me.body.user.userId);
    expect(row.user_id).not.toBe('forged-user-id-should-be-ignored');
  });

  it('accepts a report with no screenshot at all', async () => {
    const response = await postBugReport({ screenshot: null });
    const body = await response.json();
    expect(response.status).toBe(201);
    const row = await env.DB.prepare('SELECT screenshot_url FROM bug_reports WHERE report_id = ?').bind(body.reportId).first();
    expect(row.screenshot_url).toBeNull();
  });

  it('defaults a missing/blank description to null rather than rejecting the report', async () => {
    const response = await postBugReport({ metadata: metadataFor({ description: undefined }) });
    const body = await response.json();
    expect(response.status).toBe(201);
    const row = await env.DB.prepare('SELECT description FROM bug_reports WHERE report_id = ?').bind(body.reportId).first();
    expect(row.description).toBeNull();
  });

  it('stores an empty render-state buffer when the client sends something other than an array', async () => {
    const response = await postBugReport({ metadata: metadataFor({ renderStateBuffer: 'not-an-array' }) });
    const body = await response.json();
    expect(response.status).toBe(201);
    const row = await env.DB.prepare('SELECT render_state_buffer_json FROM bug_reports WHERE report_id = ?').bind(body.reportId).first();
    expect(JSON.parse(row.render_state_buffer_json)).toEqual([]);
  });

  it('rejects a request with no metadata field', async () => {
    const response = await postBugReport({ metadata: null });
    expect(response.status).toBe(400);
  });

  it('rejects metadata that is not valid JSON', async () => {
    const response = await postBugReport({ metadata: 'not json at all' });
    expect(response.status).toBe(400);
  });

  it('rejects a description over the 280-character cap', async () => {
    const response = await postBugReport({ metadata: metadataFor({ description: 'x'.repeat(281) }) });
    expect(response.status).toBe(400);
  });

  it('rejects an oversized screenshot', async () => {
    const response = await postBugReport({ screenshot: screenshotFile(10 * 1024 * 1024 + 1) });
    expect(response.status).toBe(413);
  });

  it('rejects a non-multipart body', async () => {
    const response = await SELF.fetch('https://higglehaven.test/api/feedback/bug-report', {
      method: 'POST',
      body: JSON.stringify({ metadata: metadataFor() }),
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': `test-${crypto.randomUUID()}` },
    });
    expect(response.status).toBe(415);
  });

  it('rate-limits repeated submissions from the same IP', async () => {
    const ip = `test-feedback-rate-limit-${crypto.randomUUID()}`;
    for (let i = 0; i < 20; i++) {
      const response = await postBugReport({ headers: { 'cf-connecting-ip': ip } });
      expect(response.status).toBe(201);
    }
    const limited = await postBugReport({ headers: { 'cf-connecting-ip': ip } });
    expect(limited.status).toBe(429);
  });
});

describe('POST /api/feedback/bug-report surfaces a Control Room card (#2720)', () => {
  async function controlRoomTaskFor(reportId) {
    const uuid = reportId.slice('report-'.length);
    return env.DB.prepare('SELECT * FROM control_room_tasks WHERE task_id = ?').bind(`bug-report-${uuid}`).first();
  }

  it('writes a kind: bug-report control_room_tasks row in the same request', async () => {
    const response = await postBugReport();
    const body = await response.json();
    expect(response.status).toBe(201);

    const task = await controlRoomTaskFor(body.reportId);
    expect(task).toBeTruthy();
    expect(task.kind).toBe('bug-report');
    expect(task.title).toBe('Something looked wrong');
    expect(task.status).toBe('queued');
    expect(task.session).toBe('');
    expect(task.posted_by).toBe('bug-report');
    expect(task.image_url).toBe(`/api/feedback/bug-reports/${body.reportId}/screenshot`);
    expect(task.note).toContain('ANGLE (NVIDIA, NVIDIA GeForce RTX)');
    expect(task.note).toContain('Google Inc.');
    expect(task.note).toContain('test-agent/1.0');
    expect(task.note).toContain('TestOS');
    expect(task.note).toContain('"t": 0');
    expect(task.note_updated_at).toBeTruthy();
    expect(task.note_author).toBe('bug-report');
    expect(task.note_number).toBeGreaterThan(0);
  });

  // #3302: reports now come from Shop, Build and Sell; the card says which.
  it('names the mode the report came from on the card, and rejects a non-string mode', async () => {
    const response = await postBugReport({ metadata: metadataFor({ mode: 'build' }) });
    const task = await controlRoomTaskFor((await response.json()).reportId);
    expect(task.note).toContain('Mode: build');

    const none = await postBugReport({ metadata: metadataFor() });
    const noneTask = await controlRoomTaskFor((await none.json()).reportId);
    expect(noneTask.note).not.toContain('Mode:');

    const bad = await postBugReport({ metadata: metadataFor({ mode: { evil: true } }) });
    expect(bad.status).toBe(400);
  });

  it('puts the last messages the person was shown into the card (#3303)', async () => {
    const response = await postBugReport({
      metadata: metadataFor({
        recentUserVisibleMessages: [
          { text: "Couldn't bundle these products. Too many items at once.", shownAt: '2026-11-09T01:00:00.000Z' },
          { text: '   ', shownAt: 'x' },
          { notText: true },
        ],
      }),
    });
    const task = await controlRoomTaskFor((await response.json()).reportId);
    expect(task.note).toContain('Last messages shown to the person');
    expect(task.note).toContain("[2026-11-09T01:00:00.000Z] Couldn't bundle these products. Too many items at once.");
  });

  it('keeps only the last five messages, bounds each, and tolerates a malformed field (#3303)', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ text: `message-${i}-${'x'.repeat(600)}`, shownAt: '' }));
    const task = await controlRoomTaskFor((await (await postBugReport({ metadata: metadataFor({ recentUserVisibleMessages: many }) })).json()).reportId);
    expect(task.note).not.toContain('message-2-');
    expect(task.note).toContain('message-3-');
    expect(task.note).toContain('message-7-');
    expect(task.note).not.toContain('x'.repeat(520));

    const response = await postBugReport({ metadata: metadataFor({ recentUserVisibleMessages: 'not an array' }) });
    expect(response.status).toBe(201);
    const bare = await controlRoomTaskFor((await response.json()).reportId);
    expect(bare.note).not.toContain('Last messages shown to the person');
  });

  it('puts the startup timings into the card and bounds a malformed field (#3736)', async () => {
    const response = await postBugReport({
      metadata: metadataFor({ startupTimings: { 'bootstrap-start': 1200, 'catalog-loaded': 5300.4, bad: 'x', [`long-${'n'.repeat(80)}`]: 1 } }),
    });
    const task = await controlRoomTaskFor((await response.json()).reportId);
    expect(task.note).toContain('Startup timings (ms): bootstrap-start 1200, catalog-loaded 5300,');
    expect(task.note).not.toContain('bad ');
    expect(task.note).not.toContain('n'.repeat(41));

    const odd = await postBugReport({ metadata: metadataFor({ startupTimings: [1, 2] }) });
    expect(odd.status).toBe(201);
    const bare = await controlRoomTaskFor((await odd.json()).reportId);
    expect(bare.note).not.toContain('Startup timings');
  });

  it('puts how the last touches lifted into the card and bounds a malformed field (#5741)', async () => {
    const sample = (msBeforeLift, dx, pressure, width) => ({ msBeforeLift, dx, dy: 0.04, pressure, width, height: width + 1 });
    const response = await postBugReport({
      metadata: metadataFor({
        recentTouchLifts: [
          ...Array.from({ length: 4 }, () => ({ type: 'touch', heldMs: 5, samples: [] })),
          { type: 'touch', heldMs: 1200.4, pressureVaried: true, sizeVaried: true, samples: [sample(1200, 0, 0.5, 20), sample(20, 4.26, 0.31, 14), sample(5, 10, 0.1, 6)] },
          { type: 'laser', cancelled: true, heldMs: 'long', pressureVaried: 'yes', samples: [{ msBeforeLift: 1e12, dx: '<b>', dy: NaN, pressure: 99, width: -5e9 }, 'junk', ...Array.from({ length: 30 }, () => sample(1, 1, 1, 1))] },
          'not a lift',
          { type: 'touch', heldMs: 1 },
        ],
      }),
    });
    expect(response.status).toBe(201);
    const task = await controlRoomTaskFor((await response.json()).reportId);
    expect(task.note).toContain('Last touch lifts (oldest first');
    expect(task.note).toContain('- touch, held 1200 ms, pressure varied, size varied: 1200: 0,0 p0.5 20x21 | 20: 4.3,0 p0.31 14x15 | 5: 10,0 p0.1 6x7');
    // An unknown type reads as a touch, and nothing but bounded numbers gets through.
    expect(task.note).toContain('- touch (taken by the browser), held 0 ms, pressure constant, size constant: ');
    expect(task.note).not.toContain('<b>');
    expect(task.note).not.toContain('laser');
    const lastLine = task.note.split('\n').find((line) => line.startsWith('- touch (taken by the browser)'));
    expect(lastLine.split(' | ')).toHaveLength(10);
    // Six lifts at most: the four empty ones before, the real one and the malformed one.
    expect(task.note.split('\n').filter((line) => /^- (touch|pen)/.test(line))).toHaveLength(6);

    const odd = await postBugReport({ metadata: metadataFor({ recentTouchLifts: { not: 'an array' } }) });
    expect(odd.status).toBe(201);
    expect((await controlRoomTaskFor((await odd.json()).reportId)).note).not.toContain('Last touch lifts');
  });

  it('defaults the card title when no description was given', async () => {
    const response = await postBugReport({ metadata: metadataFor({ description: undefined }) });
    const body = await response.json();
    const task = await controlRoomTaskFor(body.reportId);
    expect(task.title).toBe('Bug report (no description)');
  });

  it('leaves the card image_url null when no screenshot was submitted', async () => {
    const response = await postBugReport({ screenshot: null });
    const body = await response.json();
    const task = await controlRoomTaskFor(body.reportId);
    expect(task.image_url).toBeNull();
  });

  it('assigns each bug-report card the next sequential note_number', async () => {
    const first = await (await postBugReport()).json();
    const second = await (await postBugReport()).json();
    const firstTask = await controlRoomTaskFor(first.reportId);
    const secondTask = await controlRoomTaskFor(second.reportId);
    expect(secondTask.note_number).toBe(firstTask.note_number + 1);
  });

  it('is retrievable through the Control Room API like any other task', async () => {
    const posted = await (await postBugReport()).json();
    const uuid = posted.reportId.slice('report-'.length);
    const { response, body } = await api(`/control-room/tasks/bug-report-${uuid}`, adminSession());
    expect(response.status).toBe(200);
    expect(body.task.kind).toBe('bug-report');
    expect(body.task.status).toBe('queued');
  });
});

describe('GET /api/feedback/bug-reports/:reportId/screenshot', () => {
  it('serves the stored screenshot to an admin', async () => {
    const created = await (await postBugReport({ screenshot: screenshotFile(32) })).json();
    const response = await SELF.fetch(
      `https://higglehaven.test/api/feedback/bug-reports/${created.reportId}/screenshot`,
      adminSession(),
    );
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toHaveLength(32);
  });

  it('404s for a report with no screenshot', async () => {
    const created = await (await postBugReport({ screenshot: null })).json();
    const { response } = await api(`/feedback/bug-reports/${created.reportId}/screenshot`, adminSession());
    expect(response.status).toBe(404);
  });

  it('404s for an unknown report id', async () => {
    const { response } = await api('/feedback/bug-reports/report-does-not-exist/screenshot', adminSession());
    expect(response.status).toBe(404);
  });

  it('rejects a non-admin session', async () => {
    const email = `feedback-screenshot-${crypto.randomUUID()}@example.com`;
    const signedUp = await signup(email, 'a fine long password here');
    const sessionToken = extractSessionCookie(signedUp.response);
    const created = await (await postBugReport()).json();
    const { response } = await api(`/feedback/bug-reports/${created.reportId}/screenshot`, withSession(sessionToken));
    expect(response.status).toBe(403);
  });

  it('rejects an unauthenticated request', async () => {
    const created = await (await postBugReport()).json();
    const { response } = await api(`/feedback/bug-reports/${created.reportId}/screenshot`);
    expect(response.status).toBe(401);
  });
});
