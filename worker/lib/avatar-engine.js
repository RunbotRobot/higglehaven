// #5758 slice 1 (the owner's "make an avatar from a picture"): the three steps that turn a finished model into a worn
// avatar sit behind the same kind of interface as the model step (worker/lib/video-generation.js, #5283): a rig check,
// the skeleton, and the stock clips. This file is the engine's side only: its wire format, how it reads its answers, and
// the words a seller reads when a step says no. Nothing here runs a job (that is slice 2), draws a screen (slice 3) or
// spends a credit by itself.
//
// The Tripo wire format below is from the provider's own published pages (#5855, read 2026-12-26 after the owner's first
// real avatar was refused at the rig check in 132 ms: the first version had the research comment's guessed paths and
// field names). developers.tripo3d.ai/en/docs/animations-rig-check.md: `POST /animations/rig-check`, body `input` (the model
// task id), answer `output.riggable` and `output.rig_type`. .../animations-rig.md: `POST /animations/rig`, body `input` (the
// model task id), `model`, `rig_type`, `spec` (only for a biped), `out_format`. .../animations-retarget.md: `POST
// /animations/retarget`, body `input` (the RIG task id), `animations` (up to five presets), `out_format`. The preset names
// `preset:idle` and `preset:walk` belong to rig model `v3.0-20260909` (the docs' default, `v1.0-20240301`, names them
// `preset:biped:idle`), so the rig step sends that model explicitly. No session has made a live call (a live generation
// spends a provider credit and is the owner's own action, #5758); a refusal now keeps the provider's status and message
// (avatar-generation.js), so a wrong line here is read off the record, not guessed. One block of constants to correct.
import { tripoRequest, tripoConfigured, videoEngine } from './video-generation.js';

export const AVATAR_RIG_CHECK_PATH = 'animations/rig-check';
export const AVATAR_RIG_PATH = 'animations/rig';
export const AVATAR_RETARGET_PATH = 'animations/retarget';
export const AVATAR_RIG_SPEC = 'mixamo';
export const AVATAR_RIG_MODEL = 'v3.0-20260909';
export const AVATAR_RIG_TYPE = 'biped';
// The clips our loader reads by name (src/avatarClipNames.js): idle and walk are what an avatar must have.
export const AVATAR_RETARGET_PRESETS = Object.freeze(['preset:idle', 'preset:walk']);
// What one avatar costs the provider, in its credits (research comment on #5758): the picture's model 40, rig 25,
// two clips at 10. The rig check is free. Said in Sell before anything starts, and on the pull request that builds it.
export const AVATAR_PROVIDER_CREDITS = Object.freeze({ model: 40, rig: 25, retargetPerClip: 10 });

// Our words. A provider's own words never reach a person, and each says what happened to the credit
// ("A platform-granted credit is refunded when the failure is ours or the provider's").
export const AVATAR_FAILURE = Object.freeze({
  notRiggable: {
    message: 'We couldn\'t give this figure a skeleton. It works best with the whole body in the picture, the arms a little away from the body, and a plain background. Your credit has been returned. You can try again with a different picture.',
    refundCredit: true,
  },
  notAFigure: {
    message: 'This picture doesn\'t show a single whole figure standing up, so it can\'t be made into an avatar. Your credit has been returned.',
    refundCredit: true,
  },
  rigFailed: {
    message: 'We couldn\'t give this figure a skeleton. This is a problem on our side. Your credit has been returned. You can try again.',
    refundCredit: true,
  },
  clipsFailed: {
    message: 'The avatar was made, but we couldn\'t teach it to stand and walk. This is a problem on our side. Your credit has been returned. You can try again.',
    refundCredit: true,
  },
  rejected: {
    message: 'This picture can\'t be turned into an avatar. The credit for this attempt was used. Try a different picture.',
    refundCredit: false,
  },
});

// The free check before paying for a skeleton: `{ riggable, rigType }` from the engine's own answer. Anything that is not
// a plain yes (a missing field, a non-biped figure) is a no, since the skeleton step is built for a two-legged figure.
export function readRigCheck(task) {
  const result = task?.output ?? task?.result ?? task ?? {};
  const rigType = typeof result.rig_type === 'string' ? result.rig_type : null;
  return { riggable: result.riggable === true && (rigType === null || rigType === AVATAR_RIG_TYPE), rigType };
}

// Which of our sentences a rig check's "no" is: a figure that is not biped is not a single whole figure; anything else
// is the arms/background advice.
export function rigCheckFailure(check) {
  if (check.rigType && check.rigType !== AVATAR_RIG_TYPE) return AVATAR_FAILURE.notAFigure;
  return AVATAR_FAILURE.notRiggable;
}

const tripoAvatarEngine = {
  name: 'tripo',
  configured: (env) => tripoConfigured(env),
  // Free. `modelTaskId` is the finished model step's task id.
  async checkRig(env, modelTaskId) {
    const task = await tripoRequest(env, 'POST', AVATAR_RIG_CHECK_PATH, { input: modelTaskId });
    return { taskId: task?.task_id ?? null };
  },
  async startRig(env, modelTaskId) {
    const task = await tripoRequest(env, 'POST', AVATAR_RIG_PATH, {
      input: modelTaskId, model: AVATAR_RIG_MODEL, rig_type: AVATAR_RIG_TYPE, spec: AVATAR_RIG_SPEC, out_format: 'glb',
    });
    return { taskId: task?.task_id ?? null };
  },
  // `rigTaskId` must be the rig step's own id (the provider refuses any other input).
  async startRetarget(env, rigTaskId, presets = AVATAR_RETARGET_PRESETS) {
    const task = await tripoRequest(env, 'POST', AVATAR_RETARGET_PATH, { input: rigTaskId, animations: [...presets], out_format: 'glb' });
    return { taskId: task?.task_id ?? null };
  },
  getTask: (env, taskId) => tripoRequest(env, 'GET', `tasks/${encodeURIComponent(taskId)}`),
  // A rig or retarget task reads like a model task (same statuses, same output.model_url), so the existing reading
  // (and its rule that only a content-policy rejection keeps the credit) is reused, not copied.
  readTask: (task) => videoEngine().readTask(task),
  readRigCheck,
};

// A fake for a local world and for tests: every step succeeds at once with one rigged file the repo already has
// (e2e/fixtures/test-rigged-avatar.glb), or fails the way a test asks (`failAt`: 'checkRig' | 'startRig' | 'startRetarget').
// It never makes an outbound call.
export function fakeAvatarEngine({ modelUrl = 'https://fake.invalid/rigged-avatar.glb', riggable = true, rigType = AVATAR_RIG_TYPE, failAt = null } = {}) {
  let counter = 0;
  const step = (name) => async () => {
    if (failAt === name) throw new Error(`fake ${name} failed`);
    counter += 1;
    return { taskId: `fake-${name}-${counter}` };
  };
  return {
    name: 'fake',
    configured: () => true,
    checkRig: step('checkRig'),
    startRig: step('startRig'),
    startRetarget: step('startRetarget'),
    async getTask(_env, taskId) {
      if (String(taskId).startsWith('fake-checkRig')) return { status: 'success', output: { riggable, rig_type: rigType } };
      return { status: 'success', output: { model_url: modelUrl } };
    },
    readTask: (task) => videoEngine().readTask(task),
    readRigCheck,
  };
}

// The engine in use for avatars: the same single choice as the model step, so one variable the owner sets moves both.
export function avatarEngine() {
  return tripoAvatarEngine;
}
