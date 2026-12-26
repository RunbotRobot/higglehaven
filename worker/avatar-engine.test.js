// #5758 slice 1: the avatar steps behind the engine interface, read and worded once for every engine.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tripoRequest } from './lib/video-generation.js';
import {
  avatarEngine, fakeAvatarEngine, readRigCheck, rigCheckFailure, AVATAR_FAILURE, AVATAR_RETARGET_PRESETS, AVATAR_RIG_CHECK_PATH, AVATAR_RIG_PATH, AVATAR_RETARGET_PATH, AVATAR_RIG_MODEL,
} from './lib/avatar-engine.js';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(answers) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(init.body) : undefined });
    return new Response(JSON.stringify({ code: 0, data: answers.shift() }), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  return calls;
}

// #5855: a stand-in for the provider that refuses what the real one refuses (an unknown path, a field it does not take, a
// missing `input`), so a wrong constant fails a test. The real provider's answer to the owner's first avatar was exactly that.
const KNOWN = {
  'animations/rig-check': { required: ['input'], allowed: ['input'] },
  'animations/rig': { required: ['input'], allowed: ['input', 'model', 'rig_type', 'spec', 'out_format'] },
  'animations/retarget': { required: ['input'], allowed: ['input', 'animation', 'animations', 'out_format', 'export_with_geometry', 'animate_in_place'] },
};
function strictProvider() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const path = String(url).split('/v3/')[1];
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push({ path, body });
    const rule = KNOWN[path];
    const bad = !rule || rule.required.some((k) => typeof body[k] !== 'string' && !Array.isArray(body[k])) || Object.keys(body).some((k) => !rule.allowed.includes(k));
    return new Response(JSON.stringify(bad ? { code: 1004, message: 'parameter invalid' } : { code: 0, data: { task_id: `t-${calls.length}` } }), { status: bad ? 400 : 200, headers: { 'content-type': 'application/json' } });
  }));
  return calls;
}

describe('the avatar engine interface (#5758)', () => {
  const engine = avatarEngine();
  const env = { TRIPO_API_KEY: 'k' };

  it('offers every step and is unconfigured without its key', () => {
    for (const fn of ['configured', 'checkRig', 'startRig', 'startRetarget', 'getTask', 'readTask', 'readRigCheck']) expect(typeof engine[fn]).toBe('function');
    expect(engine.configured({})).toBe(false);
  });

  it('sends the rig check, the rig and the two clips from the right task ids', async () => {
    const calls = stubFetch([{ task_id: 'c1' }, { task_id: 'r1' }, { task_id: 't1' }]);
    expect(await engine.checkRig(env, 'm0')).toEqual({ taskId: 'c1' });
    expect(await engine.startRig(env, 'm0')).toEqual({ taskId: 'r1' });
    expect(await engine.startRetarget(env, 'r1')).toEqual({ taskId: 't1' });
    expect(calls.map((c) => c.url.split('/v3/')[1])).toEqual([AVATAR_RIG_CHECK_PATH, AVATAR_RIG_PATH, AVATAR_RETARGET_PATH]);
    expect(calls[0].body).toEqual({ input: 'm0' });
    expect(calls[1].body).toMatchObject({ input: 'm0', model: AVATAR_RIG_MODEL, rig_type: 'biped', spec: 'mixamo', out_format: 'glb' });
    expect(calls[2].body).toMatchObject({ input: 'r1', animations: [...AVATAR_RETARGET_PRESETS] });
  });

  it('is accepted by a provider that refuses unknown paths and fields (#5855)', async () => {
    const calls = strictProvider();
    const engine2 = avatarEngine();
    await expect(engine2.checkRig(env, 'm0')).resolves.toEqual({ taskId: 't-1' });
    await expect(engine2.startRig(env, 'm0')).resolves.toEqual({ taskId: 't-2' });
    await expect(engine2.startRetarget(env, 'r1')).resolves.toEqual({ taskId: 't-3' });
    expect(calls).toHaveLength(3);
    // and the stand-in does refuse the wire format the first version used
    await expect(tripoRequest(env, 'POST', 'animation/prerigcheck', { original_model_task_id: 'm0' })).rejects.toMatchObject({ providerRefusal: { providerStatus: 400 } });
  });

  it('reads a rig check: only a plain yes for a biped is a yes', () => {
    expect(readRigCheck({ output: { riggable: true, rig_type: 'biped' } })).toEqual({ riggable: true, rigType: 'biped' });
    expect(readRigCheck({ output: { riggable: true } }).riggable).toBe(true);
    expect(readRigCheck({ output: { riggable: false, rig_type: 'biped' } }).riggable).toBe(false);
    expect(readRigCheck({ output: { riggable: true, rig_type: 'quadruped' } }).riggable).toBe(false);
    expect(readRigCheck(null).riggable).toBe(false);
  });

  it('says a refusal in our words and returns the credit for everything but a content rejection', () => {
    expect(rigCheckFailure({ riggable: false, rigType: 'quadruped' })).toBe(AVATAR_FAILURE.notAFigure);
    expect(rigCheckFailure({ riggable: false, rigType: 'biped' })).toBe(AVATAR_FAILURE.notRiggable);
    expect(AVATAR_FAILURE.notRiggable.message).toMatch(/arms a little away from the body/);
    for (const [name, failure] of Object.entries(AVATAR_FAILURE)) {
      expect(failure.refundCredit, name).toBe(name !== 'rejected');
      expect(failure.message, name).not.toMatch(/tripo|provider|riggable|task/i);
    }
  });

  it('reads rig and clip tasks like model tasks, so the credit rule lives in one place', () => {
    expect(engine.readTask({ status: 'success', output: { model_url: 'https://x/a.glb' } })).toMatchObject({ state: 'success', modelUrl: 'https://x/a.glb' });
    expect(engine.readTask({ status: 'banned' }).failure.refundCredit).toBe(false);
    expect(engine.readTask({ status: 'failed' }).failure.refundCredit).toBe(true);
  });
});

describe('the fake avatar engine', () => {
  it('walks all three steps at once without a network call', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const fake = fakeAvatarEngine({ modelUrl: 'https://x/rigged.glb' });
    const check = await fake.checkRig({}, 'm');
    expect(fake.readRigCheck(await fake.getTask({}, check.taskId)).riggable).toBe(true);
    const rig = await fake.startRig({}, 'm');
    const clips = await fake.startRetarget({}, rig.taskId);
    expect(fake.readTask(await fake.getTask({}, clips.taskId))).toMatchObject({ state: 'success', modelUrl: 'https://x/rigged.glb' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('can say no at the rig check, or fail a chosen step', async () => {
    const no = fakeAvatarEngine({ riggable: false });
    const check = await no.checkRig({}, 'm');
    expect(no.readRigCheck(await no.getTask({}, check.taskId)).riggable).toBe(false);
    await expect(fakeAvatarEngine({ failAt: 'startRig' }).startRig({}, 'm')).rejects.toThrow(/startRig/);
  });
});
