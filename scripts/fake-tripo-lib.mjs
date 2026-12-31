// #5758 slice 4: a small stateful stand-in for the model provider (Tripo's V3 API as worker/lib/video-generation.js and
// worker/lib/avatar-engine.js call it), so the whole path from a picture to a stored, wearable avatar can be walked against the real
// local Worker with no key, no credit and no request leaving the machine. It sits beside the Stripe fake in the faked local world
// (scripts/local-fake-stripe.mjs), which hands it every request the Worker makes to openapi.tripo3d.ai.
//
// Pure: no network, no clock but the one passed in, no files. The runner decides which bytes a finished task's file is (outputKind
// below says which kind it should be). What it answers is what the provider's own pages say it answers, as far as the Worker reads it:
//
//   POST files                              (multipart)                  -> { code: 0, data: { file_token } }
//   POST generation/image-to-model          { input: <file token>, ... } -> { code: 0, data: { task_id } }
//   POST generation/multiview-to-model      { inputs: [...], ... }       -> { code: 0, data: { task_id } }
//   POST animations/rig-check               { input: <model task id> }   -> { code: 0, data: { task_id } }
//   POST animations/rig                     { input: <model task id> }   -> { code: 0, data: { task_id } }
//   POST animations/retarget                { input: <rig task id> }     -> { code: 0, data: { task_id } }
//   GET  tasks/<id>                                                       -> { code: 0, data: { task_id, type, status, progress, output } }
//
// A task reads `running` for its first `pollsBeforeSuccess` polls and then ends: `success` unless an outcome was queued for it. Like the
// provider, the skeleton steps refuse an input that is not what they need (a rig wants a finished model task, a retarget wants a rig
// task): a Worker that sent the wrong id passes a fake that takes anything and fails on the live site, which is how the owner's first
// real avatar was refused (#5855).
//
// queue(outcome) decides how the NEXT call or task of one kind goes, once:
//   { for: 'rig-check', riggable: false }                 the figure cannot be given a skeleton
//   { for: 'rig-check', rigType: 'quadruped' }            not a two-legged figure
//   { for: 'rig', status: 'failed' }                      a task that ends in one of the provider's failures ('failed', 'banned', 'expired', 'cancelled', 'unknown')
//   { for: 'image-to-model', refuse: { code: 2010, message: 'Insufficient balance', httpStatus: 403 } }   the create call itself is refused
// `for` is one of 'files', 'image-to-model', 'multiview-to-model', 'rig-check', 'rig', 'retarget'.

export const FAKE_TRIPO_API_HOST = 'openapi.tripo3d.ai';
// Where a finished task's file is "stored": a name that can never resolve, so a request that slipped past the runner would go nowhere.
export const FAKE_TRIPO_OUTPUT_HOST = 'fake-tripo.invalid';

const KINDS = {
  'generation/image-to-model': { type: 'image-to-model', output: 'model' },
  'generation/multiview-to-model': { type: 'multiview-to-model', output: 'model' },
  'animations/rig-check': { type: 'rig-check', output: null },
  'animations/rig': { type: 'rig', output: 'rigged' },
  'animations/retarget': { type: 'retarget', output: 'animated' },
};
const MODEL_TYPES = new Set(['image-to-model', 'multiview-to-model']);

export function createFakeTripo({ firstId = 1, pollsBeforeSuccess = 1 } = {}) {
  const state = { files: {}, tasks: {}, calls: [], next: [], counter: firstId - 1, pollsBeforeSuccess };
  const ok = (data) => [200, { code: 0, data }];
  const refused = (code, message, httpStatus = 400) => [httpStatus, { code, message }];
  const nextId = (prefix) => { state.counter += 1; return `${prefix}_fake_${state.counter}`; };
  function take(kind) {
    const index = state.next.findIndex((outcome) => outcome.for === kind);
    return index === -1 ? null : state.next.splice(index, 1)[0];
  }
  const finished = (id, types) => { const task = state.tasks[id]; return Boolean(task && types.has(task.type) && task.final === 'success' && task.status === 'success'); };

  function handle({ method, path, body = '', isMultipart = false }) {
    const route = String(path).replace(/^\/+/, '').replace(/^v3\//, '').replace(/\?.*$/, '');
    state.calls.push({ method, path: route, ...(isMultipart ? { multipart: true } : { body: body ? safeJson(body) : null }) });

    if (method === 'POST' && route === 'files') {
      const outcome = take('files');
      if (outcome?.refuse) return refused(outcome.refuse.code ?? 2000, outcome.refuse.message ?? 'refused', outcome.refuse.httpStatus);
      if (!isMultipart) return refused(1004, 'a file upload must be multipart', 400);
      const token = nextId('file');
      state.files[token] = { token };
      return ok({ file_token: token });
    }

    const kind = method === 'POST' ? KINDS[route] : null;
    if (kind) {
      const outcome = take(kind.type);
      if (outcome?.refuse) return refused(outcome.refuse.code ?? 2000, outcome.refuse.message ?? 'refused', outcome.refuse.httpStatus);
      const sent = safeJson(body) ?? {};
      if (kind.type === 'image-to-model') {
        if (typeof sent.input !== 'string' || !state.files[sent.input]) return refused(1004, 'input must be the file token of an uploaded picture', 400);
      } else if (kind.type === 'multiview-to-model') {
        if (!Array.isArray(sent.inputs) || sent.inputs.length < 2) return refused(1004, 'inputs must hold at least two views', 400);
      } else if (kind.type === 'rig-check' || kind.type === 'rig') {
        if (!finished(sent.input, MODEL_TYPES)) return refused(2002, 'input must be the task id of a finished model', 404);
      } else if (kind.type === 'retarget') {
        if (!finished(sent.input, new Set(['rig']))) return refused(2002, 'input must be the task id of a finished rig', 404);
        if (!Array.isArray(sent.animations) || sent.animations.length === 0 || sent.animations.length > 5) return refused(1004, 'animations must name one to five presets', 400);
      }
      const id = nextId('task');
      state.tasks[id] = {
        task_id: id, type: kind.type, input: sent.input ?? sent.inputs ?? null, status: 'queued', polls: 0,
        final: outcome?.status ?? 'success',
        // What a successful task of this kind carries. The rig check carries its verdict; the others a file.
        output: kind.type === 'rig-check'
          ? { riggable: outcome?.riggable ?? true, rig_type: outcome?.rigType ?? 'biped' }
          : { model_url: `https://${FAKE_TRIPO_OUTPUT_HOST}/output/${id}.glb` },
        outputKind: kind.output,
        ...(kind.type === 'retarget' ? { animations: sent.animations } : {}),
      };
      return ok({ task_id: id });
    }

    const read = method === 'GET' ? route.match(/^tasks\/([^/]+)$/) : null;
    if (read) {
      const task = state.tasks[decodeURIComponent(read[1])];
      if (!task) return refused(2002, 'task not found', 404);
      task.polls += 1;
      const done = task.polls > state.pollsBeforeSuccess;
      task.status = done ? task.final : 'running';
      return ok({
        task_id: task.task_id, type: task.type, status: task.status, progress: done ? 100 : 50,
        output: task.status === 'success' ? task.output : {},
      });
    }

    return refused(1001, `the fake provider has no ${method} ${route}`, 404);
  }

  // Which file a finished task's output address stands for: 'model' (a plain model), 'rigged' (a skeleton), 'animated' (a skeleton and
  // the clips), or null when the address is not one of this fake's finished file tasks.
  function outputKind(pathname) {
    const match = String(pathname).match(/^\/output\/([^/]+)\.glb$/);
    const task = match ? state.tasks[decodeURIComponent(match[1])] : null;
    return task && task.status === 'success' && task.outputKind ? task.outputKind : null;
  }

  function queue(outcome) {
    if (!outcome || typeof outcome.for !== 'string') throw new Error('an outcome names what it is for');
    state.next.push(outcome);
  }

  return { state, handle, outputKind, queue };
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}
