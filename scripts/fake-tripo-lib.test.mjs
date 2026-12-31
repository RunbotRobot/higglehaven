import { describe, it, expect, vi, afterEach } from 'vitest';
import { createFakeTripo, FAKE_TRIPO_API_HOST, FAKE_TRIPO_OUTPUT_HOST } from './fake-tripo-lib.mjs';
import { videoEngine } from '../worker/lib/video-generation.js';
import { avatarEngine } from '../worker/lib/avatar-engine.js';

const post = (fake, path, body) => fake.handle({ method: 'POST', path, body: JSON.stringify(body) });
const upload = (fake) => fake.handle({ method: 'POST', path: 'files', isMultipart: true })[1].data.file_token;
const read = (fake, id) => fake.handle({ method: 'GET', path: `tasks/${id}` })[1].data;
// Polls a task to its end, as the Worker's status route does.
function finish(fake, id) {
  let task = read(fake, id);
  for (let i = 0; i < 5 && task.status === 'running'; i += 1) task = read(fake, id);
  return task;
}

describe('the fake model provider (#5758)', () => {
  it('walks a picture to a model: an upload, a task that runs and then succeeds with a file address', () => {
    const fake = createFakeTripo();
    const token = upload(fake);
    const [status, created] = post(fake, 'generation/image-to-model', { input: token, model: 'v3.0-20250812' });
    expect(status).toBe(200);
    expect(created.code).toBe(0);
    const id = created.data.task_id;
    expect(read(fake, id)).toMatchObject({ status: 'running', progress: 50, output: {} });
    const done = read(fake, id);
    expect(done.status).toBe('success');
    expect(done.output.model_url).toBe(`https://${FAKE_TRIPO_OUTPUT_HOST}/output/${id}.glb`);
    expect(fake.outputKind(`/output/${id}.glb`)).toBe('model');
  });

  it('gives a finished model a skeleton and clips, each step fed the id the provider wants', () => {
    const fake = createFakeTripo();
    const model = post(fake, 'generation/image-to-model', { input: upload(fake) })[1].data.task_id;
    finish(fake, model);
    const check = post(fake, 'animations/rig-check', { input: model })[1].data.task_id;
    expect(finish(fake, check).output).toEqual({ riggable: true, rig_type: 'biped' });
    const rig = post(fake, 'animations/rig', { input: model, rig_type: 'biped' })[1].data.task_id;
    expect(finish(fake, rig).status).toBe('success');
    expect(fake.outputKind(`/output/${rig}.glb`)).toBe('rigged');
    const clips = post(fake, 'animations/retarget', { input: rig, animations: ['preset:idle', 'preset:walk'] })[1].data.task_id;
    expect(finish(fake, clips).status).toBe('success');
    expect(fake.outputKind(`/output/${clips}.glb`)).toBe('animated');
  });

  it('refuses a skeleton step fed the wrong id, as the provider does', () => {
    const fake = createFakeTripo();
    const model = post(fake, 'generation/image-to-model', { input: upload(fake) })[1].data.task_id;
    // The model has not finished yet.
    expect(post(fake, 'animations/rig', { input: model })[0]).toBe(404);
    finish(fake, model);
    const rig = post(fake, 'animations/rig', { input: model })[1].data.task_id;
    // A retarget wants the rig's id, and a finished one: the model's id is refused, and so is the rig's while it runs.
    expect(post(fake, 'animations/retarget', { input: model, animations: ['preset:idle'] })[1].code).not.toBe(0);
    expect(post(fake, 'animations/retarget', { input: rig, animations: ['preset:idle'] })[1].code).not.toBe(0);
    finish(fake, rig);
    expect(post(fake, 'animations/retarget', { input: rig, animations: [] })[1].code).not.toBe(0);
    expect(post(fake, 'animations/retarget', { input: rig, animations: ['preset:idle'] })[1].code).toBe(0);
    // And a model wants a picture this fake was given.
    expect(post(fake, 'generation/image-to-model', { input: 'file_never_uploaded' })[1].code).not.toBe(0);
    expect(read(fake, 'task_never_made')).toBeUndefined();
  });

  it('plays a queued outcome once: a figure that cannot be rigged, a failed task, a refused call', () => {
    const fake = createFakeTripo();
    const model = post(fake, 'generation/image-to-model', { input: upload(fake) })[1].data.task_id;
    finish(fake, model);
    fake.queue({ for: 'rig-check', riggable: false });
    expect(finish(fake, post(fake, 'animations/rig-check', { input: model })[1].data.task_id).output.riggable).toBe(false);
    expect(finish(fake, post(fake, 'animations/rig-check', { input: model })[1].data.task_id).output.riggable).toBe(true);
    fake.queue({ for: 'rig-check', rigType: 'quadruped' });
    expect(finish(fake, post(fake, 'animations/rig-check', { input: model })[1].data.task_id).output.rig_type).toBe('quadruped');
    fake.queue({ for: 'rig', status: 'failed' });
    const failed = finish(fake, post(fake, 'animations/rig', { input: model })[1].data.task_id);
    expect(failed).toMatchObject({ status: 'failed', output: {} });
    expect(fake.outputKind(`/output/${failed.task_id}.glb`)).toBe(null);
    fake.queue({ for: 'image-to-model', refuse: { code: 2010, message: 'Insufficient balance', httpStatus: 403 } });
    expect(post(fake, 'generation/image-to-model', { input: upload(fake) })).toEqual([403, { code: 2010, message: 'Insufficient balance' }]);
    expect(post(fake, 'generation/image-to-model', { input: upload(fake) })[1].code).toBe(0);
    expect(() => fake.queue({})).toThrow();
  });

  it('keeps what it was asked, and two fakes never share an id', () => {
    const one = createFakeTripo();
    const two = createFakeTripo({ firstId: 1000 });
    expect(upload(one)).not.toBe(upload(two));
    post(one, 'generation/multiview-to-model', { inputs: [{ front: 'a' }, { back: 'b' }] });
    expect(one.state.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST files', 'POST generation/multiview-to-model']);
    expect(one.handle({ method: 'DELETE', path: 'tasks/x' })[0]).toBe(404);
  });
});

// The Worker's own engine code, with its requests to the provider handed to the fake: what the walk on a local world does through
// wrangler, held here in the unit suite so a change of the wire format on either side shows without a browser.
describe('the Worker\'s engines against the fake provider (#5758)', () => {
  afterEach(() => vi.unstubAllGlobals());

  function wire(fake) {
    vi.stubGlobal('fetch', async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.hostname !== FAKE_TRIPO_API_HOST) throw new Error(`unexpected request to ${url.hostname}`);
      const isMultipart = typeof init.body !== 'string' && init.body != null;
      const [status, body] = fake.handle({ method: init.method ?? 'GET', path: url.pathname, body: isMultipart ? '' : (init.body ?? ''), isMultipart });
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    });
  }
  async function untilDone(engine, env, taskId) {
    for (let i = 0; i < 6; i += 1) {
      const task = engine.readTask(await engine.getTask(env, taskId));
      if (task.state === 'success' || task.state === 'failed') return task;
    }
    throw new Error('the task never ended');
  }

  it('one picture becomes a model, a skeleton and clips', async () => {
    const fake = createFakeTripo();
    wire(fake);
    const env = { TRIPO_API_KEY: 'not_a_key' };
    const model = videoEngine();
    const token = await model.uploadView(env, new Uint8Array([1, 2, 3]).buffer, 'front.png', 'image/png');
    const { taskId: modelTask } = await model.startTask(env, { views: [{ front: token }] });
    expect((await untilDone(model, env, modelTask)).modelUrl).toContain(`/output/${modelTask}.glb`);

    const avatar = avatarEngine();
    const { taskId: checkTask } = await avatar.checkRig(env, modelTask);
    await untilDone(avatar, env, checkTask);
    expect(avatar.readRigCheck(await avatar.getTask(env, checkTask))).toEqual({ riggable: true, rigType: 'biped' });
    const { taskId: rigTask } = await avatar.startRig(env, modelTask);
    expect((await untilDone(avatar, env, rigTask)).state).toBe('success');
    const { taskId: clipsTask } = await avatar.startRetarget(env, rigTask);
    const clips = await untilDone(avatar, env, clipsTask);
    expect(clips.state).toBe('success');
    expect(fake.outputKind(new URL(clips.modelUrl).pathname)).toBe('animated');
    expect(fake.state.calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
      'files', 'generation/image-to-model', 'animations/rig-check', 'animations/rig', 'animations/retarget',
    ]);
  });

  it('a refused create call reaches the Worker as its own sentence, never the provider\'s words', async () => {
    const fake = createFakeTripo();
    wire(fake);
    const env = { TRIPO_API_KEY: 'not_a_key' };
    const model = videoEngine();
    const token = await model.uploadView(env, new Uint8Array([1]).buffer, 'front.png', 'image/png');
    fake.queue({ for: 'image-to-model', refuse: { code: 2010, message: 'Insufficient balance', httpStatus: 403 } });
    const refusal = await model.startTask(env, { views: [{ front: token }] }).catch((error) => error);
    expect(refusal.message).not.toMatch(/balance/i);
    expect(refusal.providerRefusal).toMatchObject({ kind: 'balance' });
  });
});
