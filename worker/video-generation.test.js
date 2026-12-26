import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanupUnreferencedModels } from './lib/models.js';
import { reserveVideoGenerationJob, videoGenerationReservationStillUsable } from './lib/video-generation.js';
import { api, signupBuilder } from './test-helpers.js';

// Own file (own D1/worker isolate — see test-helpers.js's own comment on
// why the suite is split by file) so configuring TRIPO_API_KEY/
// TRIPO_WEBHOOK_SECRET here can't leak into any other file relying on
// either staying unset to exercise a 503-unconfigured path for a
// same-shaped endpoint elsewhere. Unlike Didit/OpenAI, this suite mocks
// the vendor outright (same idiom worker/tax-1099-filing-race.test.js's
// own globalThis.fetch override uses for TaxBandits) so the full job
// lifecycle — create, poll-reconcile, webhook — is exercised end-to-end,
// not just up to a 503.
let createCallCount = 0;
let taskCounter = 0;
let lastMultiviewBody = null; // #4122: what the last create call asked the provider for
let lastImageBody = null; // #5758: what the last single-picture create call asked the provider for
let nextTaskStatus = 'success';
let nextTaskProgress; // #5269: the provider's own percentage on an in-flight task, when set
const FAKE_MODEL_DOWNLOAD_URL = 'https://fake-tripo-cdn.test/output/model.glb';
// #1673: a distinct, always-failing download URL for the "Tripo reports
// success but the output URL is already expired/unreachable" case, so
// that test doesn't depend on mutating FAKE_MODEL_DOWNLOAD_URL's own
// response out from under any other test file sharing this isolate.
const BROKEN_MODEL_DOWNLOAD_URL = 'https://fake-tripo-cdn.test/output/expired.glb';
// #1755: a distinct download URL whose response is larger than
// MAX_MODEL_BYTES, so storeTripoModelOutput's own size check can be
// exercised the same isolated way #1673's BROKEN_MODEL_DOWNLOAD_URL
// exercises the download-failure path above.
const OVERSIZED_MODEL_DOWNLOAD_URL = 'https://fake-tripo-cdn.test/output/oversized.glb';
// #4122: a download that answers 200 with something that is not a GLB (the third fatal case).
const NOT_A_GLB_DOWNLOAD_URL = 'https://fake-tripo-cdn.test/output/not-a-glb.glb';
const MAX_MODEL_BYTES_FOR_TEST = 20 * 1024 * 1024;
// #3108: a download URL whose first N responses are a provider-side 503, then
// a valid model -- a transient failure Tripo's CDN recovers from. Padded so
// its content hash is its own (the storage step really runs rather than
// dedup-returning on a model another test already stored).
const FLAKY_MODEL_DOWNLOAD_URL = 'https://fake-tripo-cdn.test/output/flaky.glb';
let flakyDownloadFailuresRemaining = 0;
// Each test that needs the storage step to really run picks its own size, so
// its content hash isn't one a previous test already stored.
let flakyModelMinSize = 4096;
let nextModelDownloadUrl = FAKE_MODEL_DOWNLOAD_URL;
// #4122: when set, every task lookup after the first answers with this (a refreshed output URL).
let refreshedModelDownloadUrl = null;
let taskLookups = 0;
const originalFetch = globalThis.fetch;

function minimalGlbBytes() {
  return glbBytesOfAtLeast(0);
}

// #1755: same minimal-but-genuinely-valid GLB shape as minimalGlbBytes
// above, just padded (with trailing whitespace inside the JSON chunk --
// trimEnd'd off before JSON.parse, same as minimalGlbBytes' own padding)
// to at least minSize bytes, so the oversized-model test below exercises
// storeTripoModelOutput's own size check specifically, not validateGlb
// rejecting a malformed file for an unrelated reason.
function glbBytesOfAtLeast(minSize) {
  const payload = JSON.stringify({ asset: { version: '2.0' } });
  const encoded = new TextEncoder().encode(payload);
  const chunkLength = Math.max(Math.ceil(encoded.length / 4) * 4, Math.ceil(Math.max(0, minSize - 20) / 4) * 4);
  const bytes = new Uint8Array(20 + chunkLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.length, true);
  view.setUint32(12, chunkLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(encoded, 20);
  bytes.fill(0x20, 20 + encoded.length);
  return bytes;
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.TRIPO_API_KEY = 'test-tripo-api-key';
  env.TRIPO_WEBHOOK_SECRET = 'test-tripo-webhook-secret';

  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === 'https://openapi.tripo3d.ai/v3/files') {
      createCallCount += 1;
      return new Response(JSON.stringify({ code: 0, data: { file_token: `token-${createCallCount}` } }), { status: 200 });
    }
    if (url === 'https://openapi.tripo3d.ai/v3/generation/image-to-model') {
      // #5758: one front picture; the file token goes as a bare string.
      lastImageBody = JSON.parse(init.body);
      taskCounter += 1;
      return new Response(JSON.stringify({ code: 0, data: { task_id: `task-${taskCounter}` } }), { status: 200 });
    }
    if (url === 'https://openapi.tripo3d.ai/v3/generation/multiview-to-model') {
      const body = JSON.parse(init.body);
      lastMultiviewBody = body;
      if (globalThis.__tripoRefuse) return new Response(JSON.stringify(globalThis.__tripoRefuse.body), { status: globalThis.__tripoRefuse.status });
      if (!body.inputs || body.inputs.length < 2) {
        return new Response(JSON.stringify({ code: 1, message: 'at least 2 views required' }), { status: 400 });
      }
      taskCounter += 1;
      // A unique task_id per call -- idx_video_generation_jobs_provider_task_id
      // (migrations/0119) rejects two job rows sharing one, and this suite
      // creates many jobs across many tests.
      return new Response(JSON.stringify({ code: 0, data: { task_id: `task-${taskCounter}` } }), { status: 200 });
    }
    if (url.startsWith('https://openapi.tripo3d.ai/v3/tasks/')) {
      const taskId = url.slice('https://openapi.tripo3d.ai/v3/tasks/'.length);
      if (nextTaskStatus === 'success') {
        taskLookups += 1;
        const modelUrl = refreshedModelDownloadUrl && taskLookups > 1 ? refreshedModelDownloadUrl : nextModelDownloadUrl;
        return new Response(JSON.stringify({
          code: 0,
          data: { task_id: taskId, status: 'success', output: { model_url: modelUrl } },
        }), { status: 200 });
      }
      // #2226: Tripo reporting success with no output/model_url at all --
      // a distinct sentinel from the normal 'success' case above, which
      // always includes output, so this doesn't disturb any other test.
      if (nextTaskStatus === 'success-no-output') {
        return new Response(JSON.stringify({ code: 0, data: { task_id: taskId, status: 'success' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 0, data: { task_id: taskId, status: nextTaskStatus, ...(nextTaskProgress === undefined ? {} : { progress: nextTaskProgress }) } }), { status: 200 });
    }
    if (url === FAKE_MODEL_DOWNLOAD_URL) {
      return new Response(minimalGlbBytes(), { status: 200 });
    }
    if (url === FLAKY_MODEL_DOWNLOAD_URL) {
      if (flakyDownloadFailuresRemaining > 0) {
        flakyDownloadFailuresRemaining -= 1;
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(glbBytesOfAtLeast(flakyModelMinSize), { status: 200 });
    }
    if (url === BROKEN_MODEL_DOWNLOAD_URL) {
      return new Response('Gone', { status: 404 });
    }
    if (url === OVERSIZED_MODEL_DOWNLOAD_URL) {
      return new Response(glbBytesOfAtLeast(MAX_MODEL_BYTES_FOR_TEST + 1), { status: 200 });
    }
    if (url === NOT_A_GLB_DOWNLOAD_URL) {
      return new Response('<html>not a model</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return originalFetch(input, init);
  };
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  env.TRIPO_API_KEY = undefined;
  env.TRIPO_WEBHOOK_SECRET = undefined;
});

// #1713: real view-image uploads now get their magic bytes checked, not
// just the claimed Content-Type -- so a fake all-zero-byte "image" (what
// this helper produced before #1713) would fail the happy-path tests below
// for the wrong reason. Stamping the real signature for the given type
// keeps every existing caller producing a genuinely valid file by default.
const IMAGE_SIGNATURE_BYTES = {
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/webp': [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
};

function frameFile(name = 'frame.png', type = 'image/png', size = 16) {
  const bytes = new Uint8Array(size);
  const signature = IMAGE_SIGNATURE_BYTES[type];
  if (signature) bytes.set(signature.slice(0, size));
  return new File([bytes], name, { type });
}

function jobCreateForm({ front = frameFile(), left = frameFile(), back, right } = {}) {
  const form = new FormData();
  if (front) form.set('front', front);
  if (left) form.set('left', left);
  if (back) form.set('back', back);
  if (right) form.set('right', right);
  return form;
}

async function postJobCreate(form, { headers } = {}) {
  return SELF.fetch('https://higglehaven.test/api/video-generation-jobs', { method: 'POST', body: form, headers });
}

async function videoGenerationCredits(builderId) {
  const row = await env.DB.prepare('SELECT video_generation_credits FROM builders WHERE builder_id = ?').bind(builderId).first();
  return row.video_generation_credits;
}

// #1993: every test in this file below predates the credit gate
// (`handleVideoGenerationJobCreate` now rejects with 402 at 0 credits,
// see worker/index.js) and expects job creation to just work -- granting
// a generous flat balance up front here, rather than tuning each test's
// own exact credit need individually, keeps every existing scenario
// (including the 10-attempt rate-limit test and the 15-repeat dedup
// test, neither of which is about credits at all) passing unchanged.
// The credit gate's own behavior (402 at zero, spend-one-per-create,
// refund-on-lost-race, refund-on-never-billed-failure, no-refund-once-
// billed) gets its own dedicated coverage further down instead.
async function signupBuilderWithCredits(label, credits = 20) {
  const builder = await signupBuilder(label);
  await env.DB.prepare('UPDATE builders SET video_generation_credits = ? WHERE builder_id = ?')
    .bind(credits, builder.builderId).run();
  return builder;
}

async function signTripoPayload(timestamp, rawBody) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.TRIPO_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const signatureBytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${rawBody}`)));
  return [...signatureBytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function postWebhook(payloadObject, { signatureHeader, body, timestamp } = {}) {
  const rawBody = body !== undefined ? body : JSON.stringify(payloadObject);
  const headers = { 'content-type': 'application/json' };
  if (signatureHeader !== undefined) {
    headers['tripo-webhook-signature'] = signatureHeader;
  } else {
    const ts = timestamp !== undefined ? timestamp : Math.floor(Date.now() / 1000);
    headers['tripo-webhook-signature'] = `t=${ts},v1=${await signTripoPayload(ts, rawBody)}`;
  }
  return SELF.fetch('https://higglehaven.test/api/auth/video-generation-webhook', { method: 'POST', headers, body: rawBody });
}

describe('Video-to-3D job creation (#1619)', () => {
  it('requires a session', async () => {
    const rejected = await postJobCreate(jobCreateForm());
    expect(rejected.status).toBe(401);
  });

  it('rejects a missing front view before checking configuration or rate limits', async () => {
    const builder = await signupBuilderWithCredits('video-gen-missing-front');
    const rejected = await postJobCreate(
      jobCreateForm({ front: null, left: frameFile(), back: frameFile() }),
      { headers: { cookie: `hh_session=${builder.sessionToken}` } },
    );
    expect(rejected.status).toBe(400);
  });

  it('takes one front picture through the single-image task (#5758), and a left view alone is still refused', async () => {
    const builder = await signupBuilderWithCredits('video-gen-one-view');
    lastImageBody = null;
    lastMultiviewBody = null;
    const created = await postJobCreate(
      jobCreateForm({ front: frameFile(), left: null }),
      { headers: { cookie: `hh_session=${builder.sessionToken}` } },
    );
    expect(created.status).toBe(201);
    expect(lastMultiviewBody).toBeNull();
    expect(lastImageBody).toMatchObject({ model: 'v3.0-20250812' });
    expect(typeof lastImageBody.input).toBe('string');
    const rejected = await postJobCreate(
      jobCreateForm({ front: null, left: frameFile() }),
      { headers: { cookie: `hh_session=${builder.sessionToken}` } },
    );
    expect(rejected.status).toBe(400);
  });

  it('rejects an oversized view image', async () => {
    const builder = await signupBuilderWithCredits('video-gen-oversized');
    const rejected = await postJobCreate(
      jobCreateForm({ front: frameFile('front.png', 'image/png', 11 * 1024 * 1024) }),
      { headers: { cookie: `hh_session=${builder.sessionToken}` } },
    );
    expect(rejected.status).toBe(413);
  });

  it('rejects a view image with an unsupported content type', async () => {
    const builder = await signupBuilderWithCredits('video-gen-bad-type');
    const rejected = await postJobCreate(
      jobCreateForm({ front: frameFile('front.gif', 'image/gif') }),
      { headers: { cookie: `hh_session=${builder.sessionToken}` } },
    );
    expect(rejected.status).toBe(415);
  });

  it('rejects a view image whose bytes do not match its claimed content type (#1713)', async () => {
    const builder = await signupBuilderWithCredits('video-gen-fake-signature');
    const fakeImage = new File([new Uint8Array(16)], 'front.png', { type: 'image/png' });
    const rejected = await postJobCreate(
      jobCreateForm({ front: fakeImage }),
      { headers: { cookie: `hh_session=${builder.sessionToken}` } },
    );
    expect(rejected.status).toBe(415);
  });

  it('accepts a real JPEG and a real WebP view image', async () => {
    const builder = await signupBuilderWithCredits('video-gen-jpeg-webp');
    const created = await postJobCreate(
      jobCreateForm({
        front: frameFile('front.jpg', 'image/jpeg'),
        left: frameFile('left.webp', 'image/webp'),
      }),
      { headers: { cookie: `hh_session=${builder.sessionToken}` } },
    );
    expect(created.status).toBe(201);
  });

  it('asks the provider for a phone-sized model: a face cap and the standard texture, no compression (#4122)', async () => {
    const builder = await signupBuilderWithCredits('video-gen-request-fields');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    expect(created.status).toBe(201);
    expect(lastMultiviewBody.face_limit).toBe(50000);
    expect(lastMultiviewBody.texture_quality).toBe('standard');
    // a meshopt GLB cannot be read by the viewer's loader or the version generator yet
    expect(lastMultiviewBody.compress).toBeUndefined();
    expect(lastMultiviewBody.model).toBe('v3.0-20250812');
  });

  it('kicks off a real job and the status endpoint reconciles it to complete', async () => {
    const builder = await signupBuilderWithCredits('video-gen-happy-path');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.status).toBe('processing');
    expect(createdBody.jobId).toMatch(/^job-/);

    nextTaskStatus = 'success';
    const status = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
    expect(status.response.status).toBe(200);
    expect(status.body.status).toBe('complete');
    expect(status.body.modelUrl).toMatch(/^\/uploads\/models\/[0-9a-f]{64}\.glb$/);

    // Reconciling again is a safe no-op (processed_at guard) rather than
    // re-downloading/re-storing.
    const again = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
    expect(again.body).toEqual(status.body);
  });

  // #5269 leaf 1: the elapsed time and stage come from real states; a percentage is passed through only when the provider sends one.
  it('reports when the job began, which stage it is in, and the provider\'s own progress, never an invented one', async () => {
    const builder = await signupBuilderWithCredits('video-gen-progress');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const { jobId } = await created.json();
    try {
      nextTaskStatus = 'queued';
      nextTaskProgress = undefined;
      const queued = await api(`/video-generation-jobs/${jobId}`, builder.session());
      expect(queued.body.status).toBe('processing');
      expect(queued.body.stage).toBe('waiting');
      expect('progress' in queued.body).toBe(false);
      expect(Date.parse(queued.body.createdAt)).toBeLessThanOrEqual(Date.now());

      nextTaskStatus = 'running';
      nextTaskProgress = 42.6;
      const running = await api(`/video-generation-jobs/${jobId}`, builder.session());
      expect(running.body.stage).toBe('making');
      expect(running.body.progress).toBe(43);
      expect(running.body.createdAt).toBe(queued.body.createdAt);

      nextTaskProgress = 250; // a provider value out of range is clamped, not shown as is
      expect((await api(`/video-generation-jobs/${jobId}`, builder.session())).body.progress).toBe(100);

      nextTaskStatus = 'success';
      nextTaskProgress = undefined;
      const done = await api(`/video-generation-jobs/${jobId}`, builder.session());
      expect(done.body.status).toBe('complete');
      expect('stage' in done.body).toBe(false);
      expect(done.body.createdAt).toBe(queued.body.createdAt);
    } finally {
      nextTaskStatus = 'success';
      nextTaskProgress = undefined;
    }
  });

  // #5269 leaf 4: a refusal at create time is said in our words (never the provider's), spends no credit, and an empty
  // provider account is written to the owner's admin log once a day.
  it('says a provider refusal in our own words, spends no credit, and logs an empty provider account once a day', async () => {
    const builder = await signupBuilderWithCredits('video-gen-provider-refusal');
    const credits = async () => (await env.DB.prepare('SELECT video_generation_credits AS n FROM builders WHERE builder_id = ?').bind(builder.builderId).first()).n;
    const before = await credits();
    globalThis.__tripoRefuse = { status: 403, body: { code: 2010, message: 'Insufficient balance' } };
    try {
      const first = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
      const firstBody = await first.json();
      expect(first.status).toBe(503);
      expect(firstBody.code).toBe('service_unavailable');
      expect(firstBody.error).toBe('Model generation isn\'t available right now. This is a problem on our side, not with your video or your credits. Your credit has not been used.');
      expect(JSON.stringify(firstBody)).not.toMatch(/balance/i);
      expect(await credits()).toBe(before);
      const second = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
      expect(second.status).toBe(503);
      const rows = await env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'video_generation_provider_out_of_balance'").all();
      expect(rows.results).toHaveLength(1);
      expect(JSON.parse(rows.results[0].detail_json).providerMessage).toBe('Insufficient balance');

      // another refusal (not about money) is also in our words and is not logged as a balance problem
      globalThis.__tripoRefuse = { status: 400, body: { code: 1004, message: 'image rejected: some provider detail' } };
      const other = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
      const otherBody = await other.json();
      expect(otherBody.error).not.toMatch(/image rejected|provider detail/);
      expect(otherBody.error).toMatch(/Your credit has not been used/);
      expect(await credits()).toBe(before);
    } finally {
      delete globalThis.__tripoRefuse;
    }
  });

  it('records a failed job when Tripo reports a terminal failure status', async () => {
    const builder = await signupBuilderWithCredits('video-gen-failure-path');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const createdBody = await created.json();

    nextTaskStatus = 'banned';
    const status = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
    expect(status.body.status).toBe('failed');
    // #3111: plain words and the credit outcome, never the provider's raw
    // status word.
    expect(status.body.error).toMatch(/can't be turned into a 3D model/);
    expect(status.body.error).toMatch(/credit/);
    expect(status.body.error).not.toMatch(/banned/i);
    nextTaskStatus = 'success';
  });

  // #3111: every terminal Tripo status maps to its own plain wording; none
  // leaks the provider word, and none tells the builder to change their video
  // when the video was not the problem (expired, cancelled).
  for (const [tripoStatus, expectation] of [
    ['failed', /couldn't turn this video/],
    ['cancelled', /cancelled before it finished/],
    ['expired', /expired before we could save it/],
  ]) {
    it(`words a ${tripoStatus} Tripo task in plain language and says what happened to the credit (#3111)`, async () => {
      const builder = await signupBuilderWithCredits(`video-gen-plain-${tripoStatus}`);
      const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
      const createdBody = await created.json();

      nextTaskStatus = tripoStatus;
      try {
        const status = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
        expect(status.body.status).toBe('failed');
        expect(status.body.error).toMatch(expectation);
        expect(status.body.error).toMatch(/credit/);
        expect(status.body.error).not.toMatch(/Video generation (failed|cancelled|expired|banned)/);
        if (tripoStatus === 'expired' || tripoStatus === 'cancelled') {
          expect(status.body.error).not.toMatch(/different video/);
        }
      } finally {
        nextTaskStatus = 'success';
      }
    });
  }

  it('#1673: fails the job immediately (not stuck processing) when Tripo reports success but the model download fails', async () => {
    const builder = await signupBuilderWithCredits('video-gen-broken-download');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const createdBody = await created.json();

    nextTaskStatus = 'success';
    nextModelDownloadUrl = BROKEN_MODEL_DOWNLOAD_URL;
    try {
      const status = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(status.body.status).toBe('failed');
      expect(status.body.error).toMatch(/model was made, but we couldn't save it/);
      expect(status.body.error).toMatch(/credit has been returned/);
      // #4122: the person reads a plain sentence; the real reason is kept for the admin and never sent.
      expect(JSON.stringify(status.body)).not.toMatch(/download_refused|failure/i);

      const row = await env.DB.prepare('SELECT status, processed_at, failure_detail FROM video_generation_jobs WHERE job_id = ?').bind(createdBody.jobId).first();
      expect(row.status).toBe('failed');
      expect(row.processed_at).not.toBeNull();
      const detail = JSON.parse(row.failure_detail);
      expect(detail.reason).toBe('download_refused');
      expect(detail.httpStatus).toBeGreaterThanOrEqual(400);
      expect(detail.outputKeys).toContain('model_url');
    } finally {
      nextModelDownloadUrl = FAKE_MODEL_DOWNLOAD_URL;
    }
  });

  it('#4122: a refused download asks the provider once for a fresh URL and saves the model from it', async () => {
    const builder = await signupBuilderWithCredits('video-gen-fresh-url');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const createdBody = await created.json();

    nextTaskStatus = 'success';
    nextModelDownloadUrl = BROKEN_MODEL_DOWNLOAD_URL;
    refreshedModelDownloadUrl = FAKE_MODEL_DOWNLOAD_URL;
    taskLookups = 0;
    try {
      const status = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(status.body.status).toBe('complete');
      const row = await env.DB.prepare('SELECT status, model_url, failure_detail FROM video_generation_jobs WHERE job_id = ?').bind(createdBody.jobId).first();
      expect(row.status).toBe('complete');
      expect(row.model_url).toMatch(/^\/uploads\/models\//);
      expect(row.failure_detail).toBeNull();
    } finally {
      nextModelDownloadUrl = FAKE_MODEL_DOWNLOAD_URL;
      refreshedModelDownloadUrl = null;
    }
  });

  it('#2226: fails the job immediately (not stuck processing) when Tripo reports success with no output file at all', async () => {
    const builder = await signupBuilderWithCredits('video-gen-no-output');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const createdBody = await created.json();

    nextTaskStatus = 'success-no-output';
    try {
      const status = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(status.body.status).toBe('failed');
      expect(status.body.error).toMatch(/couldn't retrieve the finished model/);
      expect(status.body.error).not.toMatch(/provider/i);

      const row = await env.DB.prepare('SELECT status, processed_at, failure_detail FROM video_generation_jobs WHERE job_id = ?').bind(createdBody.jobId).first();
      expect(row.status).toBe('failed');
      expect(row.processed_at).not.toBeNull();
      expect(JSON.parse(row.failure_detail).reason).toBe('no_model_url');
    } finally {
      nextTaskStatus = 'success';
    }
  });

  // #1755: storeTripoModelOutput used to buffer and store a generated
  // model of any size -- no check against the same MAX_MODEL_BYTES cap
  // every direct upload is held to. Mirrors #1673's broken-download test
  // above, just for the oversized-output case.
  it('#1755: fails the job when the generated model exceeds MAX_MODEL_BYTES', async () => {
    const builder = await signupBuilderWithCredits('video-gen-oversized-model');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const createdBody = await created.json();

    nextTaskStatus = 'success';
    nextModelDownloadUrl = OVERSIZED_MODEL_DOWNLOAD_URL;
    try {
      const status = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(status.body.status).toBe('failed');
      // #4122: too large says so and does not invite a second paid run of the same result.
      expect(status.body.error).toMatch(/model was made, but it came out too large for us to keep/);
      expect(status.body.error).toMatch(/Your credit has been returned/);
      expect(status.body.error).not.toMatch(/try again in a little while/i);

      const row = await env.DB.prepare('SELECT status, model_url, processed_at, failure_detail FROM video_generation_jobs WHERE job_id = ?').bind(createdBody.jobId).first();
      expect(row.status).toBe('failed');
      expect(row.model_url).toBeNull();
      const detail = JSON.parse(row.failure_detail);
      expect(detail.reason).toBe('too_big');
      expect(detail.bytes).toBeGreaterThan(detail.limitBytes);
      // #4122: a lost paid result raises one bug-report card on its own, with the job id and the kept reason.
      const card = await env.DB.prepare('SELECT kind, status, waiting_on, title, note FROM control_room_tasks WHERE task_id = ?').bind(`video-store-failed-${createdBody.jobId}`).first();
      expect(card.kind).toBe('bug-report');
      expect(card.status).toBe('queued');
      expect(card.title).toMatch(/could not be saved \(too_big\)/);
      expect(card.note).toContain(createdBody.jobId);
      expect(row.processed_at).not.toBeNull();
    } finally {
      nextModelDownloadUrl = FAKE_MODEL_DOWNLOAD_URL;
    }
  });

  it('#4122: keeps why when the provider\'s output is not a model we accept, and the person still reads one plain sentence', async () => {
    const builder = await signupBuilderWithCredits('video-gen-not-a-glb');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const createdBody = await created.json();

    nextTaskStatus = 'success';
    nextModelDownloadUrl = NOT_A_GLB_DOWNLOAD_URL;
    try {
      const status = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(status.body.status).toBe('failed');
      expect(status.body.error).toMatch(/model was made, but we couldn't save it/);
      const row = await env.DB.prepare('SELECT failure_detail FROM video_generation_jobs WHERE job_id = ?').bind(createdBody.jobId).first();
      const detail = JSON.parse(row.failure_detail);
      expect(detail.reason).toBe('not_a_glb');
      expect(detail.contentType).toBe('text/html');
      expect(detail.validatorMessage).toBeTruthy();
    } finally {
      nextModelDownloadUrl = FAKE_MODEL_DOWNLOAD_URL;
    }
  });

  // #3108: Tripo already succeeded and the credit is spent -- a one-off
  // failure on our side of fetching/storing the result must not strand it.
  it('#3108: keeps the job processing through a transient download failure, then completes it on the next poll with no extra credit', async () => {
    const builder = await signupBuilderWithCredits('video-gen-transient-download', 5);
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const createdBody = await created.json();
    const creditsAfterCreate = await videoGenerationCredits(builder.builderId);

    nextTaskStatus = 'success';
    nextModelDownloadUrl = FLAKY_MODEL_DOWNLOAD_URL;
    flakyDownloadFailuresRemaining = 2;
    try {
      const first = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(first.body.status).toBe('processing');
      expect(first.body.error ?? null).toBeNull();
      const pending = await env.DB.prepare('SELECT status, processed_at FROM video_generation_jobs WHERE job_id = ?').bind(createdBody.jobId).first();
      expect(pending.status).toBe('processing');
      expect(pending.processed_at).toBeNull();

      const second = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(second.body.status).toBe('processing');

      const third = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(third.body.status).toBe('complete');
      expect(third.body.modelUrl).toMatch(/^\/uploads\/models\/[0-9a-f]{64}\.glb$/);
      expect(await videoGenerationCredits(builder.builderId)).toBe(creditsAfterCreate);
    } finally {
      nextModelDownloadUrl = FAKE_MODEL_DOWNLOAD_URL;
      flakyDownloadFailuresRemaining = 0;
    }
  });

  it('#3108: keeps the job processing through a transient R2 write failure, then completes it on the next poll', async () => {
    const builder = await signupBuilderWithCredits('video-gen-transient-r2', 5);
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const createdBody = await created.json();

    nextTaskStatus = 'success';
    nextModelDownloadUrl = FLAKY_MODEL_DOWNLOAD_URL;
    flakyDownloadFailuresRemaining = 0;
    flakyModelMinSize = 8192;
    const originalPut = env.MODELS.put;
    let putCalls = 0;
    env.MODELS.put = async (...args) => {
      putCalls += 1;
      if (putCalls === 1) throw new Error('simulated transient R2 put failure');
      return originalPut.apply(env.MODELS, args);
    };
    try {
      const first = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(first.body.status).toBe('processing');

      const second = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(second.body.status).toBe('complete');
      expect(second.body.modelUrl).toMatch(/^\/uploads\/models\/[0-9a-f]{64}\.glb$/);
      expect(putCalls).toBe(2);
    } finally {
      env.MODELS.put = originalPut;
      flakyModelMinSize = 4096;
      nextModelDownloadUrl = FAKE_MODEL_DOWNLOAD_URL;
    }
  });

  it('#3108: gives up and fails the job once a persistent store failure has used up its retries', async () => {
    const builder = await signupBuilderWithCredits('video-gen-persistent-store-failure', 5);
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const createdBody = await created.json();

    nextTaskStatus = 'success';
    nextModelDownloadUrl = FLAKY_MODEL_DOWNLOAD_URL;
    flakyDownloadFailuresRemaining = 1000;
    try {
      for (let attempt = 1; attempt <= 4; attempt++) {
        const poll = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
        expect(poll.body.status).toBe('processing');
      }
      const last = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
      expect(last.body.status).toBe('failed');
      expect(last.body.error).toMatch(/model was made, but we couldn't save it/);
      const row = await env.DB.prepare('SELECT status, processed_at, store_attempts FROM video_generation_jobs WHERE job_id = ?').bind(createdBody.jobId).first();
      expect(row.status).toBe('failed');
      expect(row.processed_at).not.toBeNull();
      expect(row.store_attempts).toBe(5);
    } finally {
      nextModelDownloadUrl = FAKE_MODEL_DOWNLOAD_URL;
      flakyDownloadFailuresRemaining = 0;
    }
  });

  it('leaves a job processing on a non-terminal status like "running"', async () => {
    const builder = await signupBuilderWithCredits('video-gen-running');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const createdBody = await created.json();

    nextTaskStatus = 'running';
    const status = await api(`/video-generation-jobs/${createdBody.jobId}`, builder.session());
    expect(status.body.status).toBe('processing');
    expect(status.body.modelUrl).toBeFalsy();
    nextTaskStatus = 'success';
  });

  it('hands back the already-in-flight job instead of starting a second one', async () => {
    const builder = await signupBuilderWithCredits('video-gen-dedup');
    const first = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const firstBody = await first.json();

    const second = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    expect(second.status).toBe(200);
    const secondBody = await second.json();
    expect(secondBody.jobId).toBe(firstBody.jobId);

    const rows = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE builder_id = ?').bind(builder.builderId).all();
    expect(rows.results).toHaveLength(1);
  });

  // #1783: the dedup path above used to charge the same real-cost rate
  // limit this test exercises, before ever reaching reserveVideoGenerationJob
  // -- a repeat call while a job is still in flight (the frontend's own
  // disabled-button guard resets on a page reload) could exhaust the
  // budget on pure no-ops, leaving no headroom for a genuinely new job
  // once the in-flight one finished.
  it('does not charge the real-cost rate limit on a dedup return', async () => {
    const builder = await signupBuilderWithCredits('video-gen-dedup-no-charge');
    const first = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    expect(first.status).toBe(201);
    const firstBody = await first.json();

    // 15 repeats > the 10-per-window real-cost limit the test just below
    // this one exercises -- if the dedup path charged that same bucket,
    // this loop alone would trip a 429 well before it finishes.
    for (let i = 0; i < 15; i++) {
      const repeat = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
      expect(repeat.status).toBe(200);
      const repeatBody = await repeat.json();
      expect(repeatBody.jobId).toBe(firstBody.jobId);
    }
  });

  // #2410: the dedup pre-check just above (`latest.processed_at === null`)
  // used to treat a stale 'pending' row the exact same as a genuinely
  // in-flight one -- intercepting it forever, before reserveVideoGenerationJob
  // (and its own #1782 stale-sweep) ever ran. Unlike the happy-path create
  // above, which flips straight to 'processing' synchronously, this
  // reproduces the real crash window by reserving a 'pending' row directly
  // (bypassing the HTTP handler) and backdating it past
  // VIDEO_GENERATION_RESERVATION_TIMEOUT_MS, the same way the
  // reserveVideoGenerationJob-level stale-sweep test above does.
  it('#2410: does not dedup against a stale pending row -- starts a fresh job instead', async () => {
    const builder = await signupBuilderWithCredits('video-gen-stale-dedup');
    const stale = await reserveVideoGenerationJob(env.DB, builder.builderId);
    await env.DB.prepare(`
      UPDATE video_generation_jobs SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 minutes') WHERE job_id = ?
    `).bind(stale.reservationId).run();

    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.jobId).not.toBe(stale.reservationId);

    // The stale placeholder is gone (swept by reserveVideoGenerationJob),
    // leaving exactly the fresh job behind.
    const rows = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE builder_id = ?').bind(builder.builderId).all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].job_id).toBe(createdBody.jobId);
  });

  it('rate-limits repeated job-creation attempts from the same builder', async () => {
    const builder = await signupBuilderWithCredits('video-gen-rate-limit');
    // Each attempt must land as a distinct job (not the dedup path above),
    // so each gets reconciled to a terminal state before the next fires.
    for (let i = 0; i < 10; i++) {
      const attempt = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
      expect(attempt.status).not.toBe(429);
      const body = await attempt.json();
      await api(`/video-generation-jobs/${body.jobId}`, builder.session());
    }
    const limited = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    expect(limited.status).toBe(429);
  });

  it('returns 503 once past validation when Tripo is not configured', async () => {
    const builder = await signupBuilderWithCredits('video-gen-503');
    env.TRIPO_API_KEY = undefined;
    try {
      const rejected = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
      expect(rejected.status).toBe(503);
    } finally {
      env.TRIPO_API_KEY = 'test-tripo-api-key';
    }
  });

  // #4076: the client reads this to say video-to-model is off before anything is recorded.
  it('#4076: GET /builders/me says whether video-to-model is available', async () => {
    const builder = await signupBuilderWithCredits('video-gen-available-flag');
    const cookie = { cookie: `hh_session=${builder.sessionToken}` };
    const on = await (await SELF.fetch('https://example.com/api/builders/me', { headers: cookie })).json();
    expect(on.builder.videoGenerationAvailable).toBe(true);
    env.TRIPO_API_KEY = undefined;
    try {
      const off = await (await SELF.fetch('https://example.com/api/builders/me', { headers: cookie })).json();
      expect(off.builder.videoGenerationAvailable).toBe(false);
    } finally {
      env.TRIPO_API_KEY = 'test-tripo-api-key';
    }
  });

  // #1886 (piece 1 -- making the failure loud, not the still-open retry/
  // cost policy, which stays owner-judgment): the billed tripoRequest call
  // can succeed and still have its result lost if persisting task_id then
  // fails (a transient D1 write error) -- same env.DB.prepare-wrapping
  // technique worker/auctions.test.js's own #1693 test uses to force one
  // specific statement's .run() to throw. Confirms that gets logged
  // durably before the reservation is deleted, rather than silently
  // discarded.
  it('#1886: logs durably when the billed call succeeds but persisting its task_id then fails', async () => {
    const builder = await signupBuilderWithCredits('video-gen-task-id-lost', 3);

    const originalPrepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql) => {
      const stmt = originalPrepare(sql);
      if (!sql.includes('SET provider_task_id')) return stmt;
      return {
        bind: (...args) => {
          const bound = stmt.bind(...args);
          return new Proxy(bound, {
            get(target, prop) {
              if (prop === 'run') return async () => { throw new Error('simulated transient D1 failure'); };
              const value = target[prop];
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
        },
      };
    };
    let created;
    try {
      created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    } finally {
      env.DB.prepare = originalPrepare;
    }
    expect(created.status).toBeGreaterThanOrEqual(500);

    // The reservation itself was released (so this builder isn't
    // permanently blocked from starting a new job)...
    const rows = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE builder_id = ?').bind(builder.builderId).all();
    expect(rows.results).toHaveLength(0);

    // ...but the billed, now-untracked task_id was recorded durably first.
    const lostLog = await env.DB.prepare(
      'SELECT * FROM admin_action_log WHERE action_type = ? AND target_type = ? ORDER BY created_at DESC LIMIT 1',
    ).bind('video_generation_task_id_lost', 'video_generation_job').first();
    expect(lostLog).toBeTruthy();
    expect(lostLog.admin_user_id).toBeNull();
    const detail = JSON.parse(lostLog.detail_json);
    expect(detail.builderId).toBe(builder.builderId);
    expect(detail.providerTaskId).toMatch(/^task-/);
    expect(detail.error).toMatch(/simulated transient D1 failure/);

    // #1993: the billed call did go out -- the credit was legitimately
    // spent regardless of what happened after, so it's NOT refunded here
    // (unlike an ordinary never-billed failure, covered separately below).
    expect(await videoGenerationCredits(builder.builderId)).toBe(2);
  });
});

describe('video_generation_credits (#1993)', () => {
  it('rejects with the honest-budget message and spends nothing when the builder has no credits', async () => {
    const builder = await signupBuilder('video-gen-no-credits');
    expect(await videoGenerationCredits(builder.builderId)).toBe(0);

    const rejected = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    expect(rejected.status).toBe(402);
    const body = await rejected.json();
    expect(body.error).toMatch(/bootstrapped from very little budget/);
    expect(body.error).toMatch(/Sketchfab/);

    expect(await videoGenerationCredits(builder.builderId)).toBe(0);
    const rows = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE builder_id = ?').bind(builder.builderId).all();
    expect(rows.results).toHaveLength(0);
  });

  it('spends exactly one credit per successful job creation', async () => {
    const builder = await signupBuilderWithCredits('video-gen-credit-spend', 3);
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    expect(created.status).toBe(201);
    expect(await videoGenerationCredits(builder.builderId)).toBe(2);
  });

  // Two concurrent requests from the same builder can each pass the
  // in-flight pre-check before either reserves a row (the same genuine
  // race reserveVideoGenerationJob's own "reserve-race" test below
  // exercises directly) -- both spend a credit, but only one actually
  // starts a job. The loser's spend must be refunded, or a builder could
  // lose a real credit to pure bad luck with no job to show for it.
  it('refunds the credit when losing the in-flight reservation race', async () => {
    const builder = await signupBuilderWithCredits('video-gen-credit-race', 2);
    const [first, second] = await Promise.all([
      postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } }),
      postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } }),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 201]);

    const rows = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE builder_id = ?').bind(builder.builderId).all();
    expect(rows.results).toHaveLength(1);
    // Both spent a credit (2 -> 0), then the loser's was refunded (0 -> 1)
    // -- net one credit spent for the one real job that actually started.
    expect(await videoGenerationCredits(builder.builderId)).toBe(1);
  });

  it('refunds the credit on an ordinary never-billed failure (the upload call itself fails)', async () => {
    const builder = await signupBuilderWithCredits('video-gen-credit-refund-never-billed', 3);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://openapi.tripo3d.ai/v3/files') {
        return new Response(JSON.stringify({ code: 1, message: 'simulated upload failure' }), { status: 500 });
      }
      return originalFetch(input, init);
    };
    let created;
    try {
      created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(created.status).toBeGreaterThanOrEqual(500);

    const rows = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE builder_id = ?').bind(builder.builderId).all();
    expect(rows.results).toHaveLength(0);
    // The billed call never actually went out -- the credit spent above
    // is refunded, net zero change.
    expect(await videoGenerationCredits(builder.builderId)).toBe(3);
  });
});

// #2970 (owner decision 2026-11-05): a credit is returned when the failure is
// the platform's or the provider's, and stays spent only for `banned`.
describe('video_generation_credits refund on failure (#2970)', () => {
  async function startJob(label) {
    const builder = await signupBuilderWithCredits(label, 5);
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const { jobId } = await created.json();
    expect(await videoGenerationCredits(builder.builderId)).toBe(4);
    return { builder, jobId };
  }

  async function creditNoticeCount(builderId) {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE builder_id = ? AND message LIKE '%credit has been returned%'",
    ).bind(builderId).first();
    return row.n;
  }

  for (const tripoStatus of ['failed', 'cancelled', 'expired']) {
    it(`returns the credit exactly once when Tripo reports ${tripoStatus}, however often it is polled`, async () => {
      const { builder, jobId } = await startJob(`video-refund-${tripoStatus}`);
      nextTaskStatus = tripoStatus;
      try {
        const first = await api(`/video-generation-jobs/${jobId}`, builder.session());
        expect(first.body.status).toBe('failed');
        expect(first.body.error).toMatch(/credit has been returned/);
        expect(await videoGenerationCredits(builder.builderId)).toBe(5);
        await api(`/video-generation-jobs/${jobId}`, builder.session());
        await api(`/video-generation-jobs/${jobId}`, builder.session());
        expect(await videoGenerationCredits(builder.builderId)).toBe(5);
        expect(await creditNoticeCount(builder.builderId)).toBe(1);
      } finally {
        nextTaskStatus = 'success';
      }
    });
  }

  it('keeps the credit spent, and sends no refund notice, when Tripo bans the input', async () => {
    const { builder, jobId } = await startJob('video-refund-banned');
    nextTaskStatus = 'banned';
    try {
      const result = await api(`/video-generation-jobs/${jobId}`, builder.session());
      expect(result.body.status).toBe('failed');
      expect(result.body.error).toMatch(/credit for this attempt was used/);
      await api(`/video-generation-jobs/${jobId}`, builder.session());
      expect(await videoGenerationCredits(builder.builderId)).toBe(4);
      expect(await creditNoticeCount(builder.builderId)).toBe(0);
    } finally {
      nextTaskStatus = 'success';
    }
  });

  it('returns the credit when Tripo reports success with no output file', async () => {
    const { builder, jobId } = await startJob('video-refund-no-output');
    nextTaskStatus = 'success-no-output';
    try {
      const result = await api(`/video-generation-jobs/${jobId}`, builder.session());
      expect(result.body.status).toBe('failed');
      await api(`/video-generation-jobs/${jobId}`, builder.session());
      expect(await videoGenerationCredits(builder.builderId)).toBe(5);
    } finally {
      nextTaskStatus = 'success';
    }
  });

  it('returns the credit once when a persistent store failure uses up its retries', async () => {
    const { builder, jobId } = await startJob('video-refund-store-failure');
    nextTaskStatus = 'success';
    nextModelDownloadUrl = FLAKY_MODEL_DOWNLOAD_URL;
    flakyDownloadFailuresRemaining = 1000;
    try {
      for (let attempt = 1; attempt <= 4; attempt++) {
        await api(`/video-generation-jobs/${jobId}`, builder.session());
        expect(await videoGenerationCredits(builder.builderId)).toBe(4); // still retrying: nothing returned yet
      }
      const last = await api(`/video-generation-jobs/${jobId}`, builder.session());
      expect(last.body.status).toBe('failed');
      expect(last.body.error).toMatch(/credit has been returned/);
      expect(await videoGenerationCredits(builder.builderId)).toBe(5);
      await api(`/video-generation-jobs/${jobId}`, builder.session());
      expect(await videoGenerationCredits(builder.builderId)).toBe(5);
      expect(await creditNoticeCount(builder.builderId)).toBe(1);
    } finally {
      nextModelDownloadUrl = FAKE_MODEL_DOWNLOAD_URL;
      flakyDownloadFailuresRemaining = 0;
    }
  });

  it('returns the credit once when a poll and a webhook race to the same failure', async () => {
    const { builder, jobId } = await startJob('video-refund-race');
    const row = await env.DB.prepare('SELECT provider_task_id FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
    nextTaskStatus = 'failed';
    try {
      await Promise.all([
        api(`/video-generation-jobs/${jobId}`, builder.session()),
        postWebhook({ type: 'task.failed', data: { task_id: row.provider_task_id, status: 'failed' } }),
        api(`/video-generation-jobs/${jobId}`, builder.session()),
        postWebhook({ type: 'task.failed', data: { task_id: row.provider_task_id, status: 'failed' } }),
      ]);
      expect(await videoGenerationCredits(builder.builderId)).toBe(5);
      expect(await creditNoticeCount(builder.builderId)).toBe(1);
    } finally {
      nextTaskStatus = 'success';
    }
  });

  it('does not let a late success complete a job whose credit was already returned', async () => {
    const { builder, jobId } = await startJob('video-refund-late-success');
    nextTaskStatus = 'failed';
    try {
      await api(`/video-generation-jobs/${jobId}`, builder.session());
    } finally {
      nextTaskStatus = 'success';
    }
    expect(await videoGenerationCredits(builder.builderId)).toBe(5);
    const late = await api(`/video-generation-jobs/${jobId}`, builder.session());
    expect(late.body.status).toBe('failed');
    const row = await env.DB.prepare('SELECT status, model_url FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
    expect(row.status).toBe('failed');
    expect(row.model_url).toBeNull();
    expect(await videoGenerationCredits(builder.builderId)).toBe(5);
  });
});

describe('reserveVideoGenerationJob (#1619)', () => {
  it('reserves a pending row for the first caller', async () => {
    const builder = await signupBuilderWithCredits('video-gen-reserve-first');
    const result = await reserveVideoGenerationJob(env.DB, builder.builderId);
    expect(result.reservationId).not.toBeNull();
    expect(result.existing).toBeNull();

    const rows = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE builder_id = ?').bind(builder.builderId).all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].job_id).toBe(result.reservationId);
    expect(rows.results[0].status).toBe('pending');
  });

  it('hands the existing reservation back to a concurrent second caller instead of creating a duplicate', async () => {
    const builder = await signupBuilderWithCredits('video-gen-reserve-race');
    const [first, second] = await Promise.all([
      reserveVideoGenerationJob(env.DB, builder.builderId),
      reserveVideoGenerationJob(env.DB, builder.builderId),
    ]);
    const winner = first.reservationId ? first : second;
    const loser = first.reservationId ? second : first;
    expect(winner.reservationId).not.toBeNull();
    expect(loser.reservationId).toBeNull();
    expect(loser.existing.job_id).toBe(winner.reservationId);

    const rows = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE builder_id = ?').bind(builder.builderId).all();
    expect(rows.results).toHaveLength(1);
  });

  it('allows a fresh reservation once the previous job is processed', async () => {
    const builder = await signupBuilderWithCredits('video-gen-reserve-reprocessed');
    const first = await reserveVideoGenerationJob(env.DB, builder.builderId);
    await env.DB.prepare(`
      UPDATE video_generation_jobs SET status = 'failed', processed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE job_id = ?
    `).bind(first.reservationId).run();

    const second = await reserveVideoGenerationJob(env.DB, builder.builderId);
    expect(second.reservationId).not.toBeNull();
    expect(second.reservationId).not.toBe(first.reservationId);
  });

  // #1782: a reservation left behind by a crash between this INSERT and
  // handleVideoGenerationJobCreate either flipping it to 'processing' or
  // its own catch block deleting it outright (a CPU-limit kill, isolate
  // eviction -- not a thrown JS exception) never gets processed_at set --
  // nothing else ever revisits a 'pending' row (expireStaleVideoGeneration
  // Jobs' own cron sweep only ever scans 'processing'). Before this fix,
  // idx_video_generation_jobs_one_pending_per_builder's own guard meant
  // this blocked the affected builder from ever starting a new video-to-3D
  // job again (and, per #1702, from self-deleting their own account).
  it('clears a stale pending reservation that never progressed past VIDEO_GENERATION_RESERVATION_TIMEOUT_MS, and allows a fresh one', async () => {
    const builder = await signupBuilderWithCredits('video-gen-reserve-stale-placeholder');

    const first = await reserveVideoGenerationJob(env.DB, builder.builderId);
    await env.DB.prepare(`
      UPDATE video_generation_jobs SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 minutes') WHERE job_id = ?
    `).bind(first.reservationId).run();

    const second = await reserveVideoGenerationJob(env.DB, builder.builderId);
    expect(second.reservationId).not.toBeNull();
    expect(second.reservationId).not.toBe(first.reservationId);

    // The stale placeholder is actually gone, not just superseded --
    // exactly one row for this builder, and it's the fresh one.
    const rows = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE builder_id = ?').bind(builder.builderId).all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].job_id).toBe(second.reservationId);

    // #1886 (piece 1): this sweep can't tell whether the row it just
    // deleted was a real, billed-but-never-persisted Tripo task or just an
    // abandoned, never-submitted reservation -- so it logs every sweep
    // that actually removes a row, durably, rather than only ever being
    // reconstructable by reading code.
    const sweepLog = await env.DB.prepare(
      'SELECT * FROM admin_action_log WHERE action_type = ? AND target_id = ? ORDER BY created_at DESC LIMIT 1',
    ).bind('video_generation_stale_reservation_swept', builder.builderId).first();
    expect(sweepLog).toBeTruthy();
    expect(sweepLog.admin_user_id).toBeNull();
    expect(sweepLog.target_type).toBe('builder');
    expect(JSON.parse(sweepLog.detail_json)).toMatchObject({ rowsDeleted: 1 });
  });

  it('does not clear a still-fresh pending reservation -- only one that is actually past the timeout', async () => {
    const builder = await signupBuilderWithCredits('video-gen-reserve-fresh-placeholder');

    const first = await reserveVideoGenerationJob(env.DB, builder.builderId);
    const second = await reserveVideoGenerationJob(env.DB, builder.builderId);
    expect(second.reservationId).toBeNull();
    expect(second.existing.job_id).toBe(first.reservationId);

    // Nothing was actually swept, so no sweep log either (#1886 piece 1
    // only logs when staleCleanup.meta.changes is actually nonzero).
    const sweepLog = await env.DB.prepare(
      'SELECT * FROM admin_action_log WHERE action_type = ? AND target_id = ?',
    ).bind('video_generation_stale_reservation_swept', builder.builderId).first();
    expect(sweepLog).toBeFalsy();
  });
});

// #2485: reserveVideoGenerationJob's own race-loser `existing` row isn't
// automatically still usable as "here's your in-flight job" --
// handleVideoGenerationJobCreate's own guard (videoGenerationReservation
// StillUsable) decides that. Tested directly, the same reasoning this
// file's own describe blocks above already test reserveVideoGenerationJob
// directly for narrow race/timing states a real HTTP request can't force
// deterministically.
describe('videoGenerationReservationStillUsable (#2485)', () => {
  it('is false for a null existing row (e.g. deleted in the narrow race window)', () => {
    expect(videoGenerationReservationStillUsable(null)).toBe(false);
    expect(videoGenerationReservationStillUsable(undefined)).toBe(false);
  });

  it('is false for an already-resolved job (processed_at set by a concurrent completion)', () => {
    expect(videoGenerationReservationStillUsable({ job_id: 'job-real', status: 'completed', processed_at: '2026-01-01T00:00:00.000Z' })).toBe(false);
  });

  it('is true for a genuine, still-pending job', async () => {
    const builder = await signupBuilderWithCredits('video-gen-still-usable-pending');
    const reservation = await reserveVideoGenerationJob(env.DB, builder.builderId);
    const existing = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE job_id = ?').bind(reservation.reservationId).first();

    expect(videoGenerationReservationStillUsable(existing)).toBe(true);
  });
});

describe('Video-to-3D job status polling (#1619)', () => {
  it('requires a session', async () => {
    const rejected = await SELF.fetch('https://higglehaven.test/api/video-generation-jobs/job-does-not-exist');
    expect(rejected.status).toBe(401);
  });

  it('returns 404 for a job that does not exist', async () => {
    const builder = await signupBuilderWithCredits('video-gen-status-404');
    const rejected = await api('/video-generation-jobs/job-does-not-exist', builder.session());
    expect(rejected.response.status).toBe(404);
  });

  it('returns 403 for a job owned by a different builder', async () => {
    const owner = await signupBuilderWithCredits('video-gen-status-owner');
    const intruder = await signupBuilderWithCredits('video-gen-status-intruder');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${owner.sessionToken}` } });
    const { jobId } = await created.json();

    const rejected = await api(`/video-generation-jobs/${jobId}`, intruder.session());
    expect(rejected.response.status).toBe(403);
  });

  // #1037's own reasoning for GET .../didit-verification-status, applied
  // here: rate-limited before the tripoConfigured check inside
  // reconcileVideoGenerationJob (not after), so the limiter still fires
  // regardless of configuration.
  it('rate-limits repeated polls of a still-processing job', async () => {
    const builder = await signupBuilderWithCredits('video-gen-status-rate-limit');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const { jobId } = await created.json();
    nextTaskStatus = 'running';

    for (let i = 0; i < 120; i++) {
      const response = await api(`/video-generation-jobs/${jobId}`, builder.session());
      expect(response.response.status).toBe(200);
    }
    const limited = await api(`/video-generation-jobs/${jobId}`, builder.session());
    expect(limited.response.status).toBe(429);
    nextTaskStatus = 'success';
  });
});

describe('Video-to-3D webhook (#1619)', () => {
  it('rejects a webhook with a missing or malformed signature header', async () => {
    const noSig = await postWebhook({ data: { task_id: 'task-abc123', status: 'success' } }, { signatureHeader: '' });
    expect(noSig.status).toBe(401);

    const malformed = await postWebhook({ data: { task_id: 'task-abc123', status: 'success' } }, { signatureHeader: 'not-a-real-signature' });
    expect(malformed.status).toBe(401);
  });

  it('rejects a webhook with a wrong signature', async () => {
    const timestamp = Math.floor(Date.now() / 1000);
    const wrong = await postWebhook(
      { data: { task_id: 'task-abc123', status: 'success' } },
      { signatureHeader: `t=${timestamp},v1=${'a'.repeat(64)}` },
    );
    expect(wrong.status).toBe(401);
  });

  // #1659: same `t=...,v1=...` scheme as the Stripe webhook (stripe-webhook.
  // test.js's own "too old" case) -- a correctly-signed-but-stale delivery
  // must still be rejected, not just a wrong/missing signature.
  it('rejects a webhook whose signature is correctly signed but too old', async () => {
    const builder = await signupBuilderWithCredits('video-gen-webhook-stale-timestamp');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const { jobId } = await created.json();
    const row = await env.DB.prepare('SELECT provider_task_id FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();

    const staleTimestamp = Math.floor(Date.now() / 1000) - 10 * 60;
    const stale = await postWebhook(
      { data: { task_id: row.provider_task_id, status: 'success', output: { model_url: FAKE_MODEL_DOWNLOAD_URL } } },
      { timestamp: staleTimestamp },
    );
    expect(stale.status).toBe(401);

    const updated = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
    expect(updated.status).toBe('processing');
    expect(updated.processed_at).toBeNull();
  });

  it('is a safe no-op for an unknown task_id', async () => {
    const response = await postWebhook({ data: { task_id: 'task-does-not-exist', status: 'success' } });
    expect(response.status).toBe(200);
    const rows = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE provider_task_id = ?').bind('task-does-not-exist').all();
    expect(rows.results).toHaveLength(0);
  });

  it('applies a task.completed delivery by downloading and storing the model', async () => {
    const builder = await signupBuilderWithCredits('video-gen-webhook-completed');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const { jobId } = await created.json();
    const row = await env.DB.prepare('SELECT provider_task_id FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();

    const response = await postWebhook({
      type: 'task.completed',
      data: { task_id: row.provider_task_id, status: 'success', output: { model_url: FAKE_MODEL_DOWNLOAD_URL } },
    });
    expect(response.status).toBe(200);

    const updated = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
    expect(updated.status).toBe('complete');
    expect(updated.model_url).toMatch(/^\/uploads\/models\/[0-9a-f]{64}\.glb$/);
    expect(updated.processed_at).not.toBeNull();
  });

  // #1644: a completed job's model has no catalog_templates row of its own
  // yet (that's only created once a human finishes the upload wizard,
  // #1620) -- cleanupUnreferencedModels used to only check catalog_templates'
  // model_url/image_url columns, so this real, billed R2 object looked
  // "unreferenced" and got swept by the next cron run within minutes of
  // generation completing. Same shape as the #774 image_url regression test
  // above, just for this second writer into the same bucket/scheme.
  it('treats a video-generation job\'s model_url as still referenced, not an orphan to sweep', async () => {
    const builder = await signupBuilderWithCredits('video-gen-cleanup-still-referenced');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const { jobId } = await created.json();
    const row = await env.DB.prepare('SELECT provider_task_id FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();

    const webhook = await postWebhook({
      type: 'task.completed',
      data: { task_id: row.provider_task_id, status: 'success', output: { model_url: FAKE_MODEL_DOWNLOAD_URL } },
    });
    expect(webhook.status).toBe(200);
    const { model_url: modelUrl } = await env.DB.prepare('SELECT model_url FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();

    const cleanup = await cleanupUnreferencedModels(env, { maxDeletes: 100, dryRun: false, minAgeMs: 0 });
    expect(cleanup.targetModelUrls).not.toContain(modelUrl);
    expect((await SELF.fetch(`https://higglehaven.test${modelUrl}`)).status).toBe(200);
  });

  it('applies a task.failed delivery', async () => {
    const builder = await signupBuilderWithCredits('video-gen-webhook-failed');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const { jobId } = await created.json();
    const row = await env.DB.prepare('SELECT provider_task_id FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();

    const response = await postWebhook({
      type: 'task.failed',
      data: { task_id: row.provider_task_id, status: 'failed', error: { code: 'task_failed', message: 'Generation failed' } },
    });
    expect(response.status).toBe(200);

    const updated = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
    expect(updated.status).toBe('failed');
    expect(updated.model_url).toBeNull();
  });

  // Guards against a duplicate webhook delivery (Tripo, like most webhook
  // senders, retries on a non-2xx response or timeout) double-applying.
  it('ignores a repeat delivery for an already-processed job', async () => {
    const builder = await signupBuilderWithCredits('video-gen-webhook-duplicate');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const { jobId } = await created.json();
    const row = await env.DB.prepare('SELECT provider_task_id FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();

    const first = await postWebhook({ data: { task_id: row.provider_task_id, status: 'failed' } });
    expect(first.status).toBe(200);

    const replay = await postWebhook({ data: { task_id: row.provider_task_id, status: 'success', output: { model_url: FAKE_MODEL_DOWNLOAD_URL } } });
    expect(replay.status).toBe(200);

    const updated = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
    // Still 'failed' from the first delivery -- the replay's 'success' was
    // ignored, not re-applied on top.
    expect(updated.status).toBe('failed');
  });

  it('returns 503 when the webhook secret is not configured', async () => {
    env.TRIPO_WEBHOOK_SECRET = undefined;
    try {
      const response = await SELF.fetch('https://higglehaven.test/api/auth/video-generation-webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'tripo-webhook-signature': 't=1,v1=abc' },
        body: JSON.stringify({ data: { task_id: 'task-abc123', status: 'success' } }),
      });
      expect(response.status).toBe(503);
    } finally {
      env.TRIPO_WEBHOOK_SECRET = 'test-tripo-webhook-secret';
    }
  });
});

// #1645: migrations/0119 declared video_generation_jobs.builder_id with no
// ON DELETE clause at all (D1/SQLite's own restrictive default), the one
// REFERENCES builders(builder_id) FK in the whole schema still missing an
// explicit behavior after migrations/0091 and 0093 closed every other one
// -- DELETE /api/builders/:id threw an unhandled constraint-violation error
// for any builder who had ever started a video-to-3D job. migrations/0120
// rebuilt the table with ON DELETE CASCADE; mirrors
// worker/didit-verification.test.js's own "still cascades a deleted
// builder into its own X" regression style for the other tables that
// migration's own sibling migrations (0091/0093) touched.
describe('video_generation_jobs cascades on builder deletion (#1645)', () => {
  it('cascades a deleted builder into its own video_generation_jobs', async () => {
    const builder = await signupBuilderWithCredits('video-gen-builder-delete-cascade');
    const created = await postJobCreate(jobCreateForm(), { headers: { cookie: `hh_session=${builder.sessionToken}` } });
    const { jobId } = await created.json();

    await env.DB.prepare('DELETE FROM builders WHERE builder_id = ?').bind(builder.builderId).run();

    const { results } = await env.DB.prepare('SELECT * FROM video_generation_jobs WHERE job_id = ?').bind(jobId).all();
    expect(results).toHaveLength(0);
  });
});
