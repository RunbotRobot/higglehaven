// #5758 slice 2: the avatar job, against the fake engine only (no outbound call, no key). A finished model goes through the rig check, the
// skeleton and the clips, the file is held to the avatar checks, and a failure at any step returns the credits (a content-policy rejection keeps them).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signupBuilder } from './test-helpers.js';
import { fakeAvatarEngine, AVATAR_FAILURE } from './lib/avatar-engine.js';
import { advanceAvatarGenerationJob, handleAvatarGenerationJobCreate, handleAvatarGenerationJobStatus, sweepAvatarGenerationJobs, AVATAR_EXTRA_CREDITS } from './lib/avatar-generation.js';
import { inspectAvatarGlb } from './lib/avatar-glb.js';

function glb(json, extra = 0) {
  const encoded = new TextEncoder().encode(JSON.stringify(json));
  const chunkLength = Math.ceil(encoded.length / 4) * 4 + extra * 4;
  const bytes = new Uint8Array(20 + chunkLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, bytes.length, true);
  view.setUint32(12, chunkLength, true); view.setUint32(16, 0x4e4f534a, true);
  bytes.set(encoded, 20); bytes.fill(0x20, 20 + encoded.length);
  return bytes;
}
const GOOD = { asset: { version: '2.0' }, nodes: [{ name: 'Hips' }, { name: 'Spine' }], skins: [{ joints: [0, 1] }], animations: [{ name: 'idle' }, { name: 'walk' }] };
const NO_CLIPS = { ...GOOD, animations: [{ name: 'dance' }] };
const NO_SKIN = { asset: { version: '2.0' }, nodes: [{}], animations: GOOD.animations };

let builder;
let counter = 0;
const originalFetch = globalThis.fetch;
let served;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  builder = await signupBuilder('avgen');
});
beforeEach(() => {
  served = glb(GOOD);
  globalThis.fetch = async (input, ...rest) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://fake.invalid/')) return new Response(served, { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
    return originalFetch(input, ...rest);
  };
});

async function setCredits(n) { await env.DB.prepare('UPDATE builders SET video_generation_credits = ? WHERE builder_id = ?').bind(n, builder.builderId).run(); }
const credits = async () => (await env.DB.prepare('SELECT video_generation_credits AS c FROM builders WHERE builder_id = ?').bind(builder.builderId).first()).c;
async function modelJob({ status = 'complete' } = {}) {
  counter += 1;
  const task = `tripo-model-task-${counter}`;
  const jobId = `job-avgen-${counter}`;
  await env.DB.prepare("INSERT INTO video_generation_jobs (job_id, builder_id, provider_task_id, status, model_url, processed_at) VALUES (?, ?, ?, ?, '/uploads/models/x.glb', strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    .bind(jobId, builder.builderId, task, status).run();
  return jobId;
}
const request = (body) => new Request('https://example.test/api/avatar-generation-jobs', {
  method: 'POST', headers: { 'content-type': 'application/json', cookie: `hh_session=${builder.sessionToken}` }, body: JSON.stringify(body),
});
const get = (id) => new Request(`https://example.test/api/avatar-generation-jobs/${id}`, { headers: { cookie: `hh_session=${builder.sessionToken}` } });
async function start(modelJobId, engine) {
  const res = await handleAvatarGenerationJobCreate(request({ modelJobId }), env, env.DB, engine);
  return { status: res.status, body: await res.json() };
}
const stageOf = async (id) => env.DB.prepare('SELECT * FROM avatar_generation_jobs WHERE job_id = ?').bind(id).first();
async function drive(id, engine, times = 8) {
  for (let i = 0; i < times; i += 1) {
    const job = await advanceAvatarGenerationJob(env, env.DB, id, engine);
    if (job.processed_at !== null) return job;
  }
  return stageOf(id);
}
async function clear() { await env.DB.prepare('DELETE FROM rate_limit_events').run(); await env.DB.prepare('DELETE FROM avatar_generation_jobs').run(); await env.DB.prepare('DELETE FROM video_generation_jobs').run(); }

describe('the avatar file check', () => {
  it('wants a skeleton and the idle and walk clips', () => {
    expect(inspectAvatarGlb(glb(GOOD))).toMatchObject({ ok: true, joints: 2, missing: [] });
    expect(inspectAvatarGlb(glb(NO_CLIPS)).missing).toEqual(['idle', 'walk']);
    expect(inspectAvatarGlb(glb(NO_SKIN)).missing).toEqual(['skeleton']);
    expect(inspectAvatarGlb(glb({ asset: { version: '2.0' }, skins: [{ joints: [] }], animations: [{ name: 'Idle' }, { name: 'Walking' }] })).missing).toEqual(['skeleton']);
  });
});

describe('the job', () => {
  beforeEach(async () => { await clear(); await setCredits(5); });

  it('takes a finished model through the check, the skeleton and the clips to a kept avatar file, spending the extra credits once', async () => {
    const engine = fakeAvatarEngine();
    const { status, body } = await start(await modelJob(), engine);
    expect(status).toBe(201);
    expect(body).toMatchObject({ status: 'processing', created: true });
    expect(await credits()).toBe(5 - AVATAR_EXTRA_CREDITS);
    const job = await drive(body.jobId, engine);
    expect(job).toMatchObject({ status: 'complete' });
    expect(job.model_url).toMatch(/^\/uploads\/models\/[0-9a-f]{64}\.glb$/);
    expect(job.check_task_id).toBeTruthy(); expect(job.rig_task_id).toBeTruthy(); expect(job.retarget_task_id).toBeTruthy();
    expect(await credits()).toBe(5 - AVATAR_EXTRA_CREDITS);
    const status2 = await (await handleAvatarGenerationJobStatus(get(body.jobId), env, env.DB, body.jobId, engine)).json();
    expect(status2).toMatchObject({ status: 'complete', modelUrl: job.model_url });
  });

  it('records which way the kept rig faces and hands it to the page as the turn that stands the avatar the way it walks (#5867)', async () => {
    const rigFacing = (leftZ) => ({
      ...GOOD,
      nodes: [{ name: 'mixamorigHips', translation: [0, 0.9, 0], children: [1, 2, 3] }, { name: 'mixamorigLeftUpLeg', translation: [0, -0.02, leftZ] },
        { name: 'mixamorigRightUpLeg', translation: [0, -0.02, -leftZ] }, { name: 'Head', translation: [0, 0.85, 0] }],
      skins: [{ joints: [0, 1, 2] }],
    });
    for (const [leftZ, expected] of [[-0.0547, -Math.PI / 2], [0.0547, Math.PI / 2]]) {
      served = glb(rigFacing(leftZ));
      const engine = fakeAvatarEngine();
      const { body } = await start(await modelJob(), engine);
      const job = await drive(body.jobId, engine);
      expect(job.front_turn_rad).toBeCloseTo(expected, 6);
      const status = await (await handleAvatarGenerationJobStatus(get(body.jobId), env, env.DB, body.jobId, engine)).json();
      expect(status.orientation).toEqual({ rotationX: 0, rotationY: 0, rotationZ: job.front_turn_rad });
      await clear(); await setCredits(5);
    }
  });

  it('a rig that already faces the standard way, or whose pose cannot be read, has no turn to hand over (#5867)', async () => {
    const engine = fakeAvatarEngine();
    const { body } = await start(await modelJob(), engine); // the plain fixture has joints with no sides
    const job = await drive(body.jobId, engine);
    expect(job.front_turn_rad).toBeNull();
    const status = await (await handleAvatarGenerationJobStatus(get(body.jobId), env, env.DB, body.jobId, engine)).json();
    expect(status.orientation).toBeNull();
  });

  it('is idempotent for the same model and refuses a model that is not finished, not the caller\'s, or already tried and failed', async () => {
    const engine = fakeAvatarEngine();
    const id = await modelJob();
    const first = await start(id, engine);
    const second = await start(id, engine);
    expect(second.body).toMatchObject({ jobId: first.body.jobId, created: false });
    expect(await credits()).toBe(5 - AVATAR_EXTRA_CREDITS);
    await expect(handleAvatarGenerationJobCreate(request({ modelJobId: await modelJob({ status: 'processing' }) }), env, env.DB, engine)).rejects.toMatchObject({ status: 409 });
    await expect(handleAvatarGenerationJobCreate(request({ modelJobId: 'nope' }), env, env.DB, engine)).rejects.toMatchObject({ status: 404 });
    await expect(handleAvatarGenerationJobCreate(request({}), env, env.DB, engine)).rejects.toMatchObject({ status: 400 });
  });

  it('starts a failed try over from the model already made, taking back the credits its failure returned (#5855)', async () => {
    const id = await modelJob();
    const failing = fakeAvatarEngine({ failAt: 'startRig' });
    const first = await start(id, failing);
    expect((await drive(first.body.jobId, failing)).status).toBe('failed');
    expect(await credits()).toBe(5 + 1); // the failure gave all three back (the model step's one and the two extra)
    const models = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM video_generation_jobs').first()).n;
    const before = await models();
    const good = fakeAvatarEngine();
    const again = await start(id, good);
    expect(again).toMatchObject({ status: 201, body: { jobId: first.body.jobId, created: true } });
    expect(await models()).toBe(before); // no second model is made
    expect(await credits()).toBe(5 + 1 - (AVATAR_EXTRA_CREDITS + 1));
    const done = await drive(first.body.jobId, good);
    expect(done).toMatchObject({ status: 'complete', error_message: null, failure_detail: null });
  });

  it('cannot retry a try the provider rejected for its content, and refuses a retry the seller cannot pay for (#5855)', async () => {
    const id = await modelJob();
    const rejecting = { ...fakeAvatarEngine(), async getTask(_e, taskId) { return String(taskId).startsWith('fake-checkRig') ? { status: 'success', output: { riggable: true, rig_type: 'biped' } } : { status: 'banned' }; } };
    const first = await start(id, rejecting);
    const job = await drive(first.body.jobId, rejecting);
    expect(job).toMatchObject({ status: 'failed', error_message: AVATAR_FAILURE.rejected.message });
    await expect(handleAvatarGenerationJobCreate(request({ modelJobId: id }), env, env.DB, fakeAvatarEngine())).rejects.toMatchObject({ status: 409 });
    await clear(); await setCredits(5);
    const id2 = await modelJob();
    const failing = fakeAvatarEngine({ failAt: 'startRig' });
    const second = await start(id2, failing);
    await drive(second.body.jobId, failing);
    await setCredits(2);
    const err = await handleAvatarGenerationJobCreate(request({ modelJobId: id2 }), env, env.DB, fakeAvatarEngine()).catch((e) => e);
    expect(err.status).toBe(409);
    expect(err.message).toContain('3 generation credits and you have 2');
    expect(await credits()).toBe(2);
    expect((await stageOf(second.body.jobId)).status).toBe('failed');
  });

  it('refuses with the real numbers when the seller has too few credits, and takes none', async () => {
    await setCredits(1);
    const err = await handleAvatarGenerationJobCreate(request({ modelJobId: await modelJob() }), env, env.DB, fakeAvatarEngine()).catch((e) => e);
    expect(err.status).toBe(409);
    expect(err.message).toContain('2 more generation credits and you have 1');
    expect(await credits()).toBe(1);
  });

  it('allows one running avatar per seller', async () => {
    const slow = { ...fakeAvatarEngine(), async getTask() { return { status: 'running' }; } };
    await start(await modelJob(), slow);
    await expect(handleAvatarGenerationJobCreate(request({ modelJobId: await modelJob() }), env, env.DB, slow)).rejects.toMatchObject({ status: 409 });
  });

  it('says the figure cannot be given a skeleton, before any paid step, and returns all three credits', async () => {
    const engine = fakeAvatarEngine({ riggable: false });
    const { body } = await start(await modelJob(), engine);
    const job = await drive(body.jobId, engine);
    expect(job).toMatchObject({ status: 'failed', error_message: AVATAR_FAILURE.notRiggable.message });
    expect(job.rig_task_id).toBeNull();
    expect(await credits()).toBe(5 + 1);
  });

  it('says a figure that is not two-legged is not a single whole figure', async () => {
    const engine = fakeAvatarEngine({ rigType: 'quadruped' });
    const { body } = await start(await modelJob(), engine);
    expect((await drive(body.jobId, engine)).error_message).toBe(AVATAR_FAILURE.notAFigure.message);
  });

  it('returns the credits when a step cannot be started, and fails with our words, never the provider\'s', async () => {
    for (const [failAt, words] of [['startRig', AVATAR_FAILURE.rigFailed.message], ['startRetarget', AVATAR_FAILURE.clipsFailed.message]]) {
      await clear(); await setCredits(5);
      const engine = fakeAvatarEngine({ failAt });
      const { body } = await start(await modelJob(), engine);
      const job = await drive(body.jobId, engine);
      expect(job).toMatchObject({ status: 'failed', error_message: words });
      expect(job.failure_detail).toContain(`fake ${failAt} failed`);
      expect(job.error_message).not.toContain('fake');
      expect(await credits()).toBe(5 + 1);
    }
  });

  it('keeps the provider\'s status and message for the admin when it refuses a step, never for the seller (#5855)', async () => {
    const refusing = (kind, message) => ({
      ...fakeAvatarEngine(),
      async checkRig() { throw Object.assign(new Error('Model generation isn\'t available right now.'), { providerRefusal: { kind, providerStatus: 400, providerMessage: message } }); },
    });
    await env.DB.prepare('DELETE FROM admin_action_log WHERE action_type = ?').bind('video_generation_provider_out_of_balance').run();
    const engine = refusing('other', 'parameter invalid');
    const { body } = await start(await modelJob(), engine);
    const job = await drive(body.jobId, engine);
    expect(job.status).toBe('failed');
    expect(JSON.parse(job.failure_detail)).toMatchObject({ step: 'checking', providerStatus: 400, providerMessage: 'parameter invalid', kind: 'other' });
    expect(job.error_message).not.toContain('parameter invalid');
    expect(await credits()).toBe(5 + 1);
    const logged = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM admin_action_log WHERE action_type = ?').bind('video_generation_provider_out_of_balance').first()).n;
    expect(await logged()).toBe(0);
    await clear(); await setCredits(5);
    const empty = refusing('balance', 'Insufficient balance');
    const second = await start(await modelJob(), empty);
    await drive(second.body.jobId, empty);
    expect(await logged()).toBe(1);
  });

  it('keeps the credits on a content-policy rejection, and refunds a provider failure', async () => {
    for (const [status, kept] of [['banned', true], ['failed', false]]) {
      await clear(); await setCredits(5);
      const engine = { ...fakeAvatarEngine(), async getTask(_e, id) { return String(id).startsWith('fake-checkRig') ? { status: 'success', output: { riggable: true, rig_type: 'biped' } } : { status }; } };
      const { body } = await start(await modelJob(), engine);
      const job = await drive(body.jobId, engine);
      expect(job.status).toBe('failed');
      expect(job.error_message).toBe(kept ? AVATAR_FAILURE.rejected.message : AVATAR_FAILURE.rigFailed.message);
      expect(await credits()).toBe(kept ? 3 : 6);
    }
  });

  it('refuses a file with no skeleton or no clips, and refunds', async () => {
    for (const bad of [NO_CLIPS, NO_SKIN]) {
      await clear(); await setCredits(5);
      served = glb(bad);
      const engine = fakeAvatarEngine();
      const { body } = await start(await modelJob(), engine);
      const job = await drive(body.jobId, engine);
      expect(job).toMatchObject({ status: 'failed', error_message: AVATAR_FAILURE.clipsFailed.message });
      expect(JSON.parse(job.failure_detail).reason).toBe('avatar_checks');
      expect(await credits()).toBe(6);
    }
  });

  it('never refunds twice or completes a failed job, however many pollers arrive', async () => {
    const engine = fakeAvatarEngine({ riggable: false });
    const { body } = await start(await modelJob(), engine);
    await Promise.all([drive(body.jobId, engine), drive(body.jobId, engine), drive(body.jobId, engine)]);
    expect(await credits()).toBe(6);
    await advanceAvatarGenerationJob(env, env.DB, body.jobId, fakeAvatarEngine());
    expect(await credits()).toBe(6);
  });

  it('times out a job the provider never finishes, with the credits returned, and moves a running one on in the cron sweep', async () => {
    const stuck = { ...fakeAvatarEngine(), async getTask() { return { status: 'running' }; } };
    const { body } = await start(await modelJob(), stuck);
    await env.DB.prepare("UPDATE avatar_generation_jobs SET created_at = '2020-01-01T00:00:00.000Z' WHERE job_id = ?").bind(body.jobId).run();
    await sweepAvatarGenerationJobs(env, env.DB, stuck);
    expect(await stageOf(body.jobId)).toMatchObject({ status: 'failed' });
    expect(await credits()).toBe(6);
    await clear(); await setCredits(5);
    const engine = fakeAvatarEngine();
    const started = await start(await modelJob(), engine);
    await sweepAvatarGenerationJobs(env, env.DB, engine);
    await sweepAvatarGenerationJobs(env, env.DB, engine);
    await sweepAvatarGenerationJobs(env, env.DB, engine);
    await sweepAvatarGenerationJobs(env, env.DB, engine);
    expect((await stageOf(started.body.jobId)).stage).not.toBe('checking');
  });

  it('is not readable by another builder', async () => {
    const engine = fakeAvatarEngine();
    const { body } = await start(await modelJob(), engine);
    const other = await signupBuilder('avgen-other');
    const req = new Request(`https://example.test/api/avatar-generation-jobs/${body.jobId}`, { headers: { cookie: `hh_session=${other.sessionToken}` } });
    await expect(handleAvatarGenerationJobStatus(req, env, env.DB, body.jobId, engine)).rejects.toMatchObject({ status: 403 });
  });
});
