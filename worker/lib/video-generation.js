// #2541 (sub-issue of #2502, itself sub-issue of #2500's worker/index.js
// module split): video-to-3D generation via Tripo3D (#1619, sub-issue of
// #1616, docs/SPEC.md) -- the job-create/status-poll/webhook route
// handlers plus every helper exclusively used by them. Extracted
// verbatim, zero behavior change.
//
// requireSessionBuilder now lives in worker/lib/auth.js (#2543/#2528).
// hasValidImageSignature is still inline in worker/index.js (not yet its
// own leaf) and imported back from there below.
//
// MAX_MODEL_BYTES/formatBytes/validateGlb/getStorageUsage/reserveStorageBudget
// are the shared R2 storage-budget machinery (#2530) -- genuinely cross-domain
// (concept-image generation, catalog thumbnails, model uploads, and this
// video-to-3D pipeline all write into the same MODELS bucket under the same
// cap), so they live in worker/lib/storage.js, not worker/index.js -- imported
// from there directly rather than duplicated or routed back through
// worker/index.js.
import { json, HttpError, ERROR_CODES } from './http.js';
import { timingSafeEqual, bytesToHex } from './crypto.js';
import { checkRateLimit } from './rate-limit.js';
import { assertOwner, requireSessionBuilder } from './auth.js';
import { adminActionLogStatement } from './admin-log.js';
import { fireNotification } from './notifications.js';
import { hasValidImageSignature } from '../index.js';
import {
  MAX_MODEL_BYTES, formatBytes, validateGlb, getStorageUsage, reserveStorageBudget,
} from './storage.js';

// ---- Video-to-3D generation via Tripo3D (#1619, sub-issue of #1616,
// docs/SPEC.md) ----
//
// Same never-configured-in-tests convention as STRIPE_SECRET_KEY/
// DIDIT_API_KEY/OPENAI_API_KEY (worker/index.js): with env.TRIPO_API_KEY
// unset, tripoConfigured(env) is false and the route handlers below
// return a real 503 rather than attempting a live network call.
export function tripoConfigured(env) {
  return !!env.TRIPO_API_KEY;
}

// Tripo's V3 API (https://developers.tripo3d.ai/) — plain
// bearer-token auth and a JSON body for task-creation/status calls.
//
// #4079: Tripo runs two developer platforms with the same API shape. This is the
// INTERNATIONAL one (developers.tripo3d.ai, priced in US dollars, paid through Stripe);
// the other, developers.tripo3d.com, is the China site (yuan, Alipay). A key is made on
// one platform and works only against that platform's host, and the owner buys on the
// international one, so this host is that one. If the account ever moves to the China
// site, this is the one constant to change.
export const TRIPO_API_BASE = 'https://openapi.tripo3d.ai/v3';
// File upload (tripoUploadFile below) is the one call that needs a
// multipart body instead, so it doesn't go through this helper.
export async function tripoRequest(env, method, path, body) {
  const response = await fetch(`${TRIPO_API_BASE}/${path}`, {
    method,
    headers: { authorization: `Bearer ${env.TRIPO_API_KEY}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.code !== 0) throw providerRefusal(data, response.status, method);
  return data.data;
}

// #5269 leaf 4 (the owner met "Insufficient balance" on the form, which read as their own credits running out when the
// provider's account was the one that was empty): a provider's words never reach a person. A refusal becomes our own
// sentence, says it is on our side, and (at create time, where the credit is given back) says no credit was used. `kind`
// is 'balance' when the provider's account is out of funds, so the owner's admin log can say so once a day; the raw
// message stays only in the log detail, never in the response.
export const PROVIDER_REFUSAL_MESSAGE = 'Model generation isn\'t available right now. This is a problem on our side, not with your video or your credits.';
const PROVIDER_REFUSAL_CREDIT_NOT_USED = `${PROVIDER_REFUSAL_MESSAGE} Your credit has not been used.`;
export function providerRefusalKind(data) {
  const text = String(data?.message ?? '');
  return data?.code === 2010 || /balance|insufficient|credit|quota|payment|billing/i.test(text) ? 'balance' : 'other';
}
function providerRefusal(data, status, method) {
  const kind = providerRefusalKind(data);
  // A refusal while polling a task that already started is not a refund case: the credit was spent on that task.
  const message = method === 'GET' ? PROVIDER_REFUSAL_MESSAGE : PROVIDER_REFUSAL_CREDIT_NOT_USED;
  const error = new HttpError(message, status >= 500 || kind === 'balance' ? 503 : 400, { code: ERROR_CODES.SERVICE_UNAVAILABLE }); // the form's own line for this code says the credit was not used and the video is still there
  // A property of its own, not `extra`: `extra` is serialized into the response, and the provider's words must not be.
  error.providerRefusal = { kind, providerStatus: status, providerMessage: String(data?.message ?? '').slice(0, 200) };
  return error;
}

// One admin-log row a day, at most, when the provider refuses for balance, so the owner sees it without a seller hitting it.
export async function logProviderBalanceRefusal(db, builderId, refusal) {
  await db.prepare(`
    INSERT INTO admin_action_log (log_id, admin_user_id, action_type, target_type, target_id, detail_json)
    SELECT ?, NULL, 'video_generation_provider_out_of_balance', 'video_generation_provider', 'tripo', ?
    WHERE NOT EXISTS (
      SELECT 1 FROM admin_action_log
      WHERE action_type = 'video_generation_provider_out_of_balance' AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')
    )
  `).bind(`admin-action-${crypto.randomUUID()}`, JSON.stringify({ builderId, ...refusal })).run();
}

// POST /files — uploads one view image and returns the file_token
// multiview-to-model's own `inputs` field below takes in place of a
// public URL. Separate from tripoRequest since this is the one Tripo
// call that's multipart, not JSON.
async function tripoUploadFile(env, bytes, filename, contentType) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: contentType }), filename);
  const response = await fetch(`${TRIPO_API_BASE}/files`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.TRIPO_API_KEY}` },
    body: form,
  });
  const data = await response.json().catch(() => null);
  // Same response-shape validation generateConceptImageBytes/
  // fetchTax1099EfilingToken (#1548/#1563, worker/index.js) already do for
  // their own third-party JSON -- without it, an unexpected 2xx body would
  // carry an undefined file_token all the way into the multiview-to-model
  // call below instead of failing here with a clean error.
  if (!response.ok || data?.code !== 0 || !data?.data?.file_token) {
    // A refusal the provider explained (its account, its limits) is said in our words; a bare failure keeps the old line.
    if (data && data.code !== 0 && data.code !== undefined) throw providerRefusal(data, response.status, 'POST');
    throw new HttpError('Video-to-3D image upload failed. Try again', response.status >= 500 ? 502 : 400);
  }
  return data.data.file_token;
}

// Pinned to a specific Tripo model version (rather than always "latest")
// so a provider-side default change can't silently alter output quality/
// cost out from under this integration. v3.0-20250812 is docs' own
// "stable" tier as of #1617's research; the "latest" v3.1 tier is newer
// and less proven.
// What a model costs, from the international platform's price list (2026-11-23, #4079): the H series,
// "Multiview to 3D", standard texture (texture defaults to on), no add-ons, is 30 credits, and 1 credit
// is $0.01, so $0.30 a model. Turning texture off or choosing another version changes that; either is
// the owner's call, not a code detail.
const TRIPO_MODEL_VERSION = 'v3.0-20250812';

// #4122: the owner's first real generation came back as a 30.06 MB GLB against our 20 MB cap and was lost. Left to
// itself the provider picks "adaptive topology" (no face cap; the documented ceiling for this model version is a
// million triangles), which is far more than a phone draws: the shop's own middle version is built to 4,000
// triangles. So the request now asks for a face cap and says the texture quality, both documented fields of the
// multiview task (developers.tripo3d.com, generation-multiview-to-model). 50,000 is the top of Tripo's own
// "web/mobile" range of 10,000 to 50,000 faces. `texture_quality: "standard"` is the documented default, sent
// explicitly so a provider-side change of default cannot make the file larger. Neither is a listed add-on on the
// price page (the base price above stays as it is: HD and Ultra texture, quad and low-poly are the priced extras);
// the first generation after this ships is the check, and `compress: "geometry"` is left off on purpose: it
// returns a meshopt GLB that the viewer's loader and the version generator cannot read yet.
export const TRIPO_FACE_LIMIT = 50000;
export const TRIPO_TEXTURE_QUALITY = 'standard';

// A real (non-trivial) per-call cost -- ~$0.20-0.30/generation per #1617's
// own research -- same reasoning as DIDIT_SESSION_RATE_LIMIT_MAX
// (worker/lib/didit.js), bucketed per-builder since this is a session-gated
// seller action.
const VIDEO_GENERATION_RATE_LIMIT_MAX = 10;

// #1993 (sub-issue of #1976): the honest-budget message the owner asked
// for directly, shown whenever a builder has no video_generation_credits
// left (migrations/0127) -- not a bare cap, an explanation plus a real
// free alternative that doesn't need a credit at all.
const VIDEO_GENERATION_NO_CREDITS_MESSAGE = 'No free model-generation credits available right now — this platform is '
  + 'bootstrapped from very little budget, so generations are rationed. Collect a credit orb in the world, or '
  + 'generate a model for free elsewhere (e.g. Sketchfab) and upload it here directly — no credit needed for that.';
// handleVideoGenerationJobStatus below reconciles against a live Tripo
// status call whenever a job is still pending -- same cadence reasoning
// as DIDIT_STATUS_RATE_LIMIT_MAX, generous enough to cover the frontend's
// own poll loop across one generation attempt (which can take up to ~2
// minutes per #1617) without ever starving a legitimate caller.
const VIDEO_GENERATION_STATUS_RATE_LIMIT_MAX = 120;
const VIDEO_GENERATION_VIEWS = ['front', 'left', 'back', 'right'];
const VIDEO_GENERATION_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
// Headroom under Tripo's own 20MB-per-image cap -- a single extracted
// video frame has no business approaching that.
const MAX_VIDEO_GENERATION_FRAME_BYTES = 10 * 1024 * 1024;
// #1782: same reasoning as DIDIT_RESERVATION_TIMEOUT_MS (worker/lib/didit.js)
// -- a reservation left behind by a crash between reserveVideoGenerationJob's
// own INSERT and handleVideoGenerationJobCreate either flipping it to
// 'processing' or its catch block deleting it outright never resolves on
// its own if that crash didn't run the catch (a CPU-limit kill, isolate
// eviction -- not a thrown JS exception). A legitimate pending->processing
// transition happens within the same request, well under a minute even
// with the frame uploads ahead of it, so this stays well clear of that
// while still being far shorter than DIDIT_RESERVATION_TIMEOUT_MS.
// #1899/#1886: earlier wording here claimed "no real Didit/Tripo cost is
// ever in flight during this specific window (the row is still 'pending',
// not yet billed)" -- false. handleVideoGenerationJobCreate's own billed
// tripoUploadFile/tripoRequest calls happen *while* the row is still
// 'pending'; it only flips to 'processing' after Tripo has already been
// called and billed. A crash landing in that exact sub-window (the row
// genuinely is 'pending' with a real Tripo task already in flight) still
// gets swept by this timeout like any other stale 'pending' row -- a real,
// known residual gap, tracked separately at #1886 (which needs a durable
// task_id-persistence design, not a one-line fix) rather than solved here.
const VIDEO_GENERATION_RESERVATION_TIMEOUT_MS = 2 * 60 * 1000;

// Shared by handleVideoGenerationJobCreate (dedup an already-in-flight
// job) and handleVideoGenerationJobStatus (poll the current one) -- both
// need the same "most recent job row for this builder" lookup.
async function latestVideoGenerationJob(db, builderId) {
  return db.prepare(`
    SELECT * FROM video_generation_jobs WHERE builder_id = ? ORDER BY created_at DESC LIMIT 1
  `).bind(builderId).first();
}

// #2485: reserveVideoGenerationJob's own race-loser `existing` row (read in
// a separate, later query than the INSERT's own NOT EXISTS check that
// lost) isn't automatically still the same still-in-flight job that check
// saw -- it can be gone entirely (deleted in between) or already resolved
// (processed_at set by a concurrent completion) in the narrow window
// between that failed INSERT and this re-read. Exported, same direct-
// testing reasoning as reserveVideoGenerationJob just below, so this
// guard's own logic can be exercised without forcing that exact race
// window's own precise timing.
export function videoGenerationReservationStillUsable(existing) {
  return !!existing && existing.processed_at === null;
}

// Exported for direct testing, the same reasoning reserveDiditSession's
// own callers rely on (worker/lib/didit.js) -- TRIPO_API_KEY is never
// configured in any test file, so handleVideoGenerationJobCreate itself
// always 503s before ever reaching this far through a real HTTP request.
// Reserved atomically before ever calling Tripo's real, billed task-create
// API -- without this, two concurrent requests (a double-click, two open
// tabs) that both observed no in-flight job would both reach the outbound
// call and both get billed. Same "claim first, only the winner calls out"
// idiom reserveDiditSession (#1039) already uses.
export async function reserveVideoGenerationJob(db, builderId) {
  // #1782: same per-caller stale-placeholder cleanup as reserveDiditSession
  // (#1039) runs first, for the identical reason -- clearing out this
  // builder's own stuck 'pending' reservation (scoped to them, not a
  // global sweep) lets the NOT EXISTS guard below admit a genuinely fresh
  // reservation instead of blocking on one nothing will ever resolve.
  //
  // #1886 (piece 1 -- making the failure loud, not the still-open retry/
  // cost policy): a row swept here might be the exact residual gap
  // VIDEO_GENERATION_RESERVATION_TIMEOUT_MS's own comment documents -- a
  // real, billed Tripo call whose result never got persisted because the
  // worker was killed before handleVideoGenerationJobCreate's own UPDATE
  // ever ran. There's no way to tell from this row alone whether that
  // happened or whether it's just an abandoned, never-submitted
  // reservation -- so log every sweep that actually removes a row,
  // durably, rather than only ever being reconstructable by reading code.
  const staleCleanup = await db.prepare(`
    DELETE FROM video_generation_jobs
    WHERE builder_id = ? AND status = 'pending' AND processed_at IS NULL AND created_at < ?
  `).bind(builderId, new Date(Date.now() - VIDEO_GENERATION_RESERVATION_TIMEOUT_MS).toISOString()).run();
  if (staleCleanup.meta.changes > 0) {
    await adminActionLogStatement(db, null, 'video_generation_stale_reservation_swept', 'builder', builderId, {
      rowsDeleted: staleCleanup.meta.changes,
      reservationTimeoutMs: VIDEO_GENERATION_RESERVATION_TIMEOUT_MS,
    }).run();
  }
  const jobId = `job-${crypto.randomUUID()}`;
  const result = await db.prepare(`
    INSERT INTO video_generation_jobs (job_id, builder_id, status)
    SELECT ?, ?, 'pending'
    WHERE NOT EXISTS (
      SELECT 1 FROM video_generation_jobs WHERE builder_id = ? AND processed_at IS NULL
    )
  `).bind(jobId, builderId, builderId).run();
  if (result.meta.changes === 0) {
    return { reservationId: null, existing: await latestVideoGenerationJob(db, builderId) };
  }
  return { reservationId: jobId, existing: null };
}

// #2410: handleVideoGenerationJobCreate's own dedup pre-check (below,
// before the real-cost rate limit) must not treat a stale 'pending' row --
// the exact row reserveVideoGenerationJob's own sweep above exists to
// recover -- as still in flight. Without this, that pre-check intercepts
// every subsequent request for this builder forever, since it never routes
// through reserveVideoGenerationJob (or its sweep) at all once it does.
function isStaleVideoGenerationReservation(row) {
  return row.status === 'pending'
    && new Date(row.created_at).getTime() < Date.now() - VIDEO_GENERATION_RESERVATION_TIMEOUT_MS;
}

// Downloads Tripo's own (third-party, time-limited) output URL and
// re-stores the bytes in the same MODELS R2 bucket/content-addressed
// shape POST /api/models (handleModelUpload) already produces, so the
// client-side model optimizer pipeline (the pipeline-wiring sub-issue)
// gets an identical `/uploads/models/<hash>.glb` URL regardless of
// whether a model came from a direct upload or a video-to-3D job.
//
// #3108: Tripo already succeeded and the credit is spent, so a failure here
// that is our own side's and one-off (network blip, a 5xx from the provider's
// CDN, a D1 or R2 error, storage momentarily full) must not strand a good
// result. Only a failure that retrying cannot fix throws
// TripoStoreFatalError (an expired/denied output URL, an oversized or
// malformed file); anything else propagates as-is and applyTaskResult
// treats it as retryable.
export class TripoStoreFatalError extends Error {
  // #4122: `detail` says which of the fatal cases this was, for the admin only.
  constructor(message, detail) {
    super(message);
    this.detail = detail;
  }
}

// `outputKeys` (#4122): the keys the provider's output held, so a failure says what it did have.
// #5758: `inspect(bytes)` (optional) is one more check on the downloaded file, run after the GLB check and before anything is written; it
// throws TripoStoreFatalError to refuse the file (an avatar must carry a skeleton and the clips our loader reads).
export async function storeTripoModelOutput(env, tripoModelUrl, outputKeys = [], { dryRun = false, inspect = null } = {}) {
  const response = await fetch(tripoModelUrl);
  const contentType = response.headers?.get?.('content-type') ?? null;
  if (!response.ok) {
    const message = 'Failed to download the generated model from the video-to-3D provider';
    // 4xx other than 429: the output URL expired or is refused; asking again
    // returns the same answer.
    if (response.status >= 400 && response.status < 500 && response.status !== 429) {
      throw new TripoStoreFatalError(message, { reason: 'download_refused', httpStatus: response.status, contentType, outputKeys });
    }
    throw new HttpError(message, 502);
  }
  const bytes = await response.arrayBuffer();
  // #1755: every other writer into MODELS enforces this same per-file cap
  // before trusting the bytes any further (handleModelUpload checks
  // file.size, modelSizeBytes validation bounds itself against the same
  // constant) -- this path never did, so a generated model could land in
  // R2 well over the limit the rest of the app assumes every model is
  // under, with only the unrelated aggregate MAX_TOTAL_STORAGE_BYTES
  // budget below ever checked.
  if (bytes.byteLength > MAX_MODEL_BYTES) {
    throw new TripoStoreFatalError(`Generated model is ${formatBytes(bytes.byteLength)}, over the ${formatBytes(MAX_MODEL_BYTES)} limit`,
      { reason: 'too_big', bytes: bytes.byteLength, limitBytes: MAX_MODEL_BYTES, contentType, outputKeys });
  }
  try {
    validateGlb(bytes);
  } catch (err) {
    const validatorMessage = err instanceof Error ? err.message : 'Generated model is not a valid GLB';
    throw new TripoStoreFatalError(validatorMessage,
      { reason: 'not_a_glb', bytes: bytes.byteLength, contentType, validatorMessage, outputKeys });
  }

  if (inspect) inspect(bytes);

  // #4122: the admin's "Check the saved result" asks only whether this would have been kept; nothing is written.
  if (dryRun) return { dryRun: true, sizeBytes: bytes.byteLength, contentType };

  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hash = bytesToHex(digest);
  const key = `models/${hash}.glb`;
  const existing = await env.MODELS.head(key);
  if (existing) {
    return { modelUrl: `/uploads/${key}`, sizeBytes: existing.size };
  }

  const usage = await getStorageUsage(env.MODELS);
  const reservationId = await reserveStorageBudget(env.DB, usage, bytes.byteLength, 'Generated video-to-3D model');
  try {
    await env.MODELS.put(key, bytes, { httpMetadata: { contentType: 'model/gltf-binary' } });
  } finally {
    await env.DB.prepare('DELETE FROM model_upload_reservations WHERE reservation_id = ?').bind(reservationId).run();
  }
  return { modelUrl: `/uploads/${key}`, sizeBytes: bytes.byteLength };
}

// Tripo's own task statuses (https://developers.tripo3d.ai/en/docs/task-query): 'success'
// means the output is ready to fetch; 'failed'/'cancelled'/'banned'/
// 'expired' are all terminal failures (banned = input violated content
// policy, expired = output no longer available) -- recorded as 'failed'
// so a stuck 'processing' row doesn't linger forever. 'queued'/'running'
// leave the row as-is, handled by callers as "nothing to resolve yet".
const TRIPO_TERMINAL_FAILURE_STATUSES = new Set(['failed', 'cancelled', 'banned', 'expired']);

// #3111: what the builder reads when Tripo ends a task without a model. The
// raw provider status ("banned", "expired") used to be pasted into the
// message, and every case said "try a different video", which is wrong for a
// provider-side failure and for an expired result. Each one also says what
// happened to the credit: it is spent when the job starts (see
// handleVideoGenerationJobCreate).
//
// #2970 (owner decision 2026-11-05, AGENTS.md "A platform-granted credit is
// refunded when the failure is ours or the provider's"): every failure that
// is not attributable to what the builder submitted returns the credit, and
// the message says so. `banned` (a content-policy rejection of the builder's
// own video) is the one case that keeps it spent, so the filter can't be
// probed for free.
const TRIPO_FAILURE_MESSAGES = {
  failed: 'We couldn\'t turn this video into a 3D model. Your credit has been returned. You can try again, ideally with a different video.',
  cancelled: 'This generation was cancelled before it finished. Your credit has been returned.',
  banned: 'This video can\'t be turned into a 3D model. The credit for this attempt was used. Try a different video.',
  expired: 'The finished model expired before we could save it. Your credit has been returned. Start a new generation.',
};

// Statuses whose credit is NOT returned (see the comment above).
const TRIPO_CREDIT_KEPT_STATUSES = new Set(['banned']);

// #5283 leaf 3: the call to the generator sits behind one interface, so a second engine is a new object here and not a
// rewrite of the job code below. An engine is
//   { name, configured(env),
//     uploadView(env, bytes, filename, contentType) -> a token for one view image,
//     startTask(env, { views: [{ front: token }, ...] }) -> { taskId } (one view: the single-image task; more: the multi-view task),
//     getTask(env, taskId) -> the engine's own task object (a read, no charge),
//     readTask(task) -> { state: 'queued' | 'running' | 'success' | 'failed', progress?, modelUrl?, outputKeys,
//                         failure?: { message, refundCredit } } }
// Everything above readTask is the engine's own business (its wire format, its statuses, its refusal words, which are
// already mapped to ours by providerRefusal); everything that decides what a seller reads, whether a credit comes back
// and when a job ends stays below, once, for every engine. The webhook is the one engine-specific route (each provider
// signs its own), so a second engine registers its own beside handleVideoGenerationWebhook.
const tripoEngine = {
  name: 'tripo',
  configured: (env) => tripoConfigured(env),
  uploadView: (env, bytes, filename, contentType) => tripoUploadFile(env, bytes, filename, contentType),
  async startTask(env, { views }) {
    if (views.length === 1) {
      // #5758: the single-image task takes the file token as a bare string (the provider's image-to-model page, read 2026-12-26).
      const task = await tripoRequest(env, 'POST', 'generation/image-to-model', {
        input: Object.values(views[0])[0],
        model: TRIPO_MODEL_VERSION,
        face_limit: TRIPO_FACE_LIMIT,
        texture_quality: TRIPO_TEXTURE_QUALITY,
      });
      return { taskId: task?.task_id ?? null };
    }
    const task = await tripoRequest(env, 'POST', 'generation/multiview-to-model', {
      inputs: views,
      model: TRIPO_MODEL_VERSION,
      face_limit: TRIPO_FACE_LIMIT,
      texture_quality: TRIPO_TEXTURE_QUALITY,
    });
    return { taskId: task?.task_id ?? null };
  },
  getTask: (env, taskId) => tripoRequest(env, 'GET', `tasks/${encodeURIComponent(taskId)}`),
  readTask(task) {
    const status = task?.status;
    const raw = task?.progress;
    const progress = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : undefined;
    const common = { progress, modelUrl: task?.output?.model_url ?? null, outputKeys: Object.keys(task?.output ?? {}) };
    if (status === 'success') return { state: 'success', ...common };
    if (TRIPO_TERMINAL_FAILURE_STATUSES.has(status)) {
      return { state: 'failed', ...common, failure: { message: TRIPO_FAILURE_MESSAGES[status], refundCredit: !TRIPO_CREDIT_KEPT_STATUSES.has(status) } };
    }
    return { state: status === 'queued' ? 'queued' : 'running', ...common };
  },
};

// The engine in use. Only one exists today; a later one is chosen here (by a variable the owner sets, never by a
// request), and an engine that is not configured answers like an unconfigured one: a plain 503 and no outbound call.
export function videoEngine() {
  return tripoEngine;
}

const VIDEO_GENERATION_CREDIT_RETURNED_NOTICE = 'Your 3D model generation didn\'t finish, so your credit has been returned. You can start a new generation.';

// #2970: the single place a video_generation_job moves to 'failed'. The
// optional credit refund is made atomic with that transition: both statements
// run in one D1 batch (a transaction), the refund FIRST and keyed on the job
// still being unprocessed (`processed_at IS NULL`), then the status update
// under the same guard. Whichever of the webhook, a status poll, or the
// timeout sweep gets there first both refunds and fails the job; any later
// arrival sees `processed_at` already set, so its refund matches no row and
// its status update changes none -- a job can never refund twice, and a
// refunded job can never be completed afterwards (a late success hits the
// same `processed_at IS NULL` guard in applyTaskResult). The
// notification is sent only by the caller whose status update actually
// changed the row.
async function failVideoGenerationJob(db, jobId, message, { refundCredit, failureDetail = null }) {
  // #4122: failureDetail is the real reason, kept for the admin and never sent to the builder.
  const failJob = db.prepare(`
    UPDATE video_generation_jobs SET status = 'failed', error_message = ?, failure_detail = ?, processed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE job_id = ? AND processed_at IS NULL
  `).bind(message, failureDetail === null ? null : JSON.stringify(failureDetail), jobId);
  if (!refundCredit) {
    await failJob.run();
    return false;
  }
  const job = await db.prepare('SELECT builder_id FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
  if (!job) return false;
  const refund = db.prepare(`
    UPDATE builders SET video_generation_credits = video_generation_credits + 1
    WHERE builder_id = (SELECT builder_id FROM video_generation_jobs WHERE job_id = ? AND processed_at IS NULL)
  `).bind(jobId);
  const [, failed] = await db.batch([refund, failJob]);
  if (failed.meta.changes !== 1) return false;
  await fireNotification(db, job.builder_id, VIDEO_GENERATION_CREDIT_RETURNED_NOTICE);
  return true;
}

// #4122 ("No silent loss"): when the provider made a model and we could not keep it, a paid result is lost, so the
// fleet is told without waiting for anyone to report it: one bug-report card per job, with the job id and the kept
// reason (the same detail the admin panel shows). INSERT OR IGNORE: a repeat of the same job raises nothing twice.
async function raiseLostModelCard(db, jobId, failureDetail) {
  try {
    const now = new Date().toISOString();
    const title = `A finished video-to-3D model could not be saved (${failureDetail?.reason ?? 'unknown'})`;
    const note = `Job ${jobId}: the provider reported success but storing its output failed. Kept reason: ${JSON.stringify(failureDetail)}. The builder's credit was returned; the provider's charge was not. In the admin dashboard, Video-to-3D jobs > Check the saved result shows whether saving would work now.`;
    await db.prepare(
      `INSERT OR IGNORE INTO control_room_tasks
         (task_id, kind, note_number, title, status, session, posted_by, waiting_on, note, note_updated_at, note_author, created_at, updated_at)
       VALUES (?, 'bug-report', (SELECT COALESCE(MAX(note_number), 0) + 1 FROM control_room_tasks), ?, 'queued', '', 'system', 'claude', ?, ?, 'system', ?, ?)`,
    ).bind(`video-store-failed-${jobId}`, title, note, now, now, now).run();
  } catch (err) {
    // The card is a courtesy on top of the job row, which already holds the reason; never fail the job over it.
    console.error('video-to-3D: could not raise the lost-model card', jobId, err);
  }
}

// #3108: how many times a transient failure to store a finished model is
// retried (once per status poll or webhook delivery) before the job is given
// up on. Bounded so a persistent fault, e.g. storage genuinely full, doesn't
// re-download the model on every poll until the 15-minute expiry sweep; kept
// small because Tripo's output URL is time-limited.
const TRIPO_STORE_MAX_ATTEMPTS = 5;

// Shared by the webhook and the status-poll fallback below, so "a job
// finishes but the webhook is slow or never arrives" doesn't leave it
// stuck. The atomic `processed_at IS NULL` guard is the same idiom
// applyDiditDecision (worker/lib/didit.js) uses -- whichever of the
// webhook or a poll gets there first applies the result; the other is a
// safe no-op.
// #4122: ask the provider again about a job's task for a fresh output URL. Never throws: a failed ask means no new URL.
async function refreshedModelUrl(db, env, jobId) {
  try {
    const engine = videoEngine();
    if (!engine.configured(env)) return null;
    const job = await db.prepare('SELECT provider_task_id FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
    if (!job?.provider_task_id) return null;
    const fresh = engine.readTask(await engine.getTask(env, job.provider_task_id));
    if (fresh.state !== 'success' || !fresh.modelUrl) return null;
    return { url: fresh.modelUrl, outputKeys: fresh.outputKeys };
  } catch {
    return null;
  }
}

async function applyTaskResult(db, env, jobId, rawTask) {
  const task = videoEngine().readTask(rawTask);
  if (task.state === 'success') {
    // #2226: sibling case to the #1673 catch below -- Tripo can also report
    // success with the output/model_url missing entirely (not just an
    // output URL that fails to download). Without marking the job failed
    // here too, this left the row stuck at status='processing' until the
    // cron sweep's own generic "timed out" message, since the thrown error
    // below was never caught by either caller (the webhook handler, or the
    // status-poll path).
    if (!task.modelUrl) {
      await failVideoGenerationJob(db, jobId,
        'We couldn\'t retrieve the finished model. Your credit has been returned. Start a new generation.',
        { refundCredit: true, failureDetail: { reason: 'no_model_url', outputKeys: task.outputKeys } });
      return;
    }
    // Fetching/storing happens before the atomic claim below (unlike
    // applyDiditDecision, which has no slow step) -- a race between the
    // webhook and a poll can therefore both redundantly store the same
    // content-addressed object, which is harmless (identical bytes,
    // identical key, env.MODELS.head's own dedup check above), rather
    // than risking only a losing caller's unused upload ever reaching R2.
    //
    // #1673: storeTripoModelOutput can throw (Tripo's own output URL is
    // third-party and time-limited -- its own comment says so -- plus any
    // transient download failure or a GLB that fails validateGlb). Without
    // this catch, that exception propagated straight up to the caller and
    // the row below never got updated -- left at status='processing' until
    // expireStaleVideoGenerationJobs' cron sweep eventually caught it (up to
    // ~25 min later) with a misleading generic "timed out" message, instead
    // of failing immediately with the real cause.
    let stored;
    try {
      try {
        stored = await storeTripoModelOutput(env, task.modelUrl, task.outputKeys);
      } catch (firstErr) {
        // #4122: the provider's output URL is short-lived. A refused download
        // (4xx) asks the provider once more, which costs nothing, for a fresh
        // URL before giving up; only a different URL is worth another try.
        if (!(firstErr instanceof TripoStoreFatalError) || firstErr.detail?.reason !== 'download_refused') throw firstErr;
        const refreshed = await refreshedModelUrl(db, env, jobId);
        if (!refreshed || refreshed.url === task.modelUrl) throw firstErr;
        stored = await storeTripoModelOutput(env, refreshed.url, refreshed.outputKeys);
      }
    } catch (err) {
      // #3108: a transient failure leaves the job 'processing' (processed_at
      // unset) so the next poll or webhook retries the store from Tripo's
      // still-valid result -- the credit was spent at job creation and the
      // one-pending-job-per-builder index keeps the builder from starting a
      // second billed generation meanwhile. Counted atomically so concurrent
      // callers can't each think they're on attempt one.
      // #4122: keep the real reason on the job and in the log; the person reads the plain sentence below.
      const failureDetail = err instanceof TripoStoreFatalError
        ? { ...err.detail, message: err.message }
        : { reason: 'store_error', message: err instanceof Error ? err.message : String(err), outputKeys: task.outputKeys };
      console.error('video-to-3D: provider succeeded but the model could not be stored', jobId, JSON.stringify(failureDetail));
      if (!(err instanceof TripoStoreFatalError)) {
        const attempt = await db.prepare(`
          UPDATE video_generation_jobs SET store_attempts = store_attempts + 1
          WHERE job_id = ? AND processed_at IS NULL
          RETURNING store_attempts
        `).bind(jobId).first();
        if (!attempt || attempt.store_attempts < TRIPO_STORE_MAX_ATTEMPTS) return;
      }
      // #4122: a result that came back too large comes back the same size on a second go, so "try again in a
      // little while" would only invite a second paid run of the same thing. Say what happened and not to retry.
      const message = failureDetail.reason === 'too_big'
        ? 'The model was made, but it came out too large for us to keep. Your credit has been returned. We\'ve been told, so please wait before trying again.'
        : 'The model was made, but we couldn\'t save it. Your credit has been returned. Please try again in a little while.';
      await failVideoGenerationJob(db, jobId, message, { refundCredit: true, failureDetail });
      await raiseLostModelCard(db, jobId, failureDetail);
      return;
    }
    await db.prepare(`
      UPDATE video_generation_jobs SET status = 'complete', model_url = ?, processed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE job_id = ? AND processed_at IS NULL
    `).bind(stored.modelUrl, jobId).run();
    return;
  }
  if (task.state === 'failed') {
    await failVideoGenerationJob(db, jobId, task.failure.message, { refundCredit: task.failure.refundCredit });
  }
}

// #1619: a job that never reaches a terminal status on Tripo's side
// (provider silence, a dropped webhook with no further poll ever
// arriving) would otherwise sit in 'processing' forever -- nothing else
// ever revisits it once handleVideoGenerationJobCreate's own 201 response
// has gone out. Mirrors pruneStaleAvatarPresence's own cutoff-sweep shape
// (worker/index.js), called from scheduled() on the existing cron. 15
// minutes is a generous multiple of the ~2-minute typical completion time
// (see VIDEO_GENERATION_STATUS_RATE_LIMIT_MAX's own comment above) --
// long enough that a merely-slow job never gets falsely failed, short
// enough that a genuinely stuck one doesn't block its builder's
// one-pending-per-builder slot (idx_video_generation_jobs_one_pending_per_builder)
// indefinitely. Scoped to 'processing' specifically -- a job still
// 'pending' (died between the reservation and ever reaching Tripo) is a
// different crash class, handled instead by reserveVideoGenerationJob's
// own per-caller stale-placeholder cleanup (#1782) -- handleVideoGenerationJobCreate's
// catch block alone only covers a thrown-exception crash, not a harder
// kill (CPU limit, isolate eviction) that never reaches it.
const VIDEO_GENERATION_PROCESSING_TIMEOUT_MS = 15 * 60 * 1000;

export async function expireStaleVideoGenerationJobs(db) {
  const cutoff = new Date(Date.now() - VIDEO_GENERATION_PROCESSING_TIMEOUT_MS).toISOString();
  // #2970: a timeout is the provider's silence, not the builder's doing, so
  // each stale job returns its credit; handled per job so the refund and the
  // status change stay one atomic step (failVideoGenerationJob).
  const { results: stale } = await db.prepare(`
    SELECT job_id FROM video_generation_jobs
    WHERE status = 'processing' AND processed_at IS NULL AND created_at < ?
  `).bind(cutoff).all();
  for (const { job_id: jobId } of stale) {
    await failVideoGenerationJob(db, jobId,
      'This generation timed out. Your credit has been returned. Try again.',
      { refundCredit: true });
  }
}

// Shared by handleVideoGenerationJobStatus (poll the current job's task)
// and the webhook below, so a slow/missing webhook doesn't leave a
// builder stuck reading "processing" forever.
async function reconcileVideoGenerationJob(env, db, job) {
  const engine = videoEngine();
  if (!engine.configured(env)) return null;
  const task = await engine.getTask(env, job.provider_task_id);
  await applyTaskResult(db, env, job.job_id, task);
  return task;
}

// #5269 leaf 1: what a seller waiting on a job is shown, from real states only. `stage` is where the job is now:
// 'sending' (our row exists, the provider has no task yet), 'waiting' (the provider has it queued), 'making' (it is working).
// `progress` is the provider's own percentage when it reports one, a whole number 0 to 100, and is left out otherwise
// (never invented). Nothing else from the provider's task object reaches the client.
export function inFlightProgress(job, task) {
  if (!job.provider_task_id) return { stage: 'sending' };
  const read = videoEngine().readTask(task);
  const stage = read.state === 'queued' ? 'waiting' : 'making';
  const progress = read.progress;
  return progress === undefined ? { stage } : { stage, progress };
}

// Accepts a few still frames extracted client-side from the seller's
// walkaround video (no provider evaluated by #1617 accepts raw video
// directly, and Cloudflare Workers has no video-decoding capability to
// extract frames server-side) and kicks off an async Tripo
// multiview-to-model job. Tracking the job to completion is
// handleVideoGenerationJobStatus/handleVideoGenerationWebhook's job, not
// this one.
export async function handleVideoGenerationJobCreate(request, env, db) {
  const sessionBuilder = await requireSessionBuilder(request, db);

  const contentType = request.headers.get('content-type') || '';
  if (!contentType.includes('multipart/form-data')) {
    throw new HttpError('Expected multipart/form-data', 415);
  }
  const form = await request.formData().catch(() => {
    throw new HttpError('Request body is not valid multipart/form-data', 400);
  });

  // Front is required (Tripo rejects a job without it); at least one more
  // view is required too (Tripo rejects a job with fewer than 2 images).
  // Validated before the "is this configured" check below, so a malformed
  // request always gets a real, specific 400/413/415 rather than being
  // masked by a 503 -- same convention POST /api/catalog/concept-image's
  // own prompt-length check already establishes.
  const views = VIDEO_GENERATION_VIEWS
    .map((view) => [view, form.get(view)])
    .filter(([, file]) => file && typeof file.arrayBuffer === 'function');
  if (!views.some(([view]) => view === 'front')) {
    throw new HttpError('A "front" view image is required', 400);
  }
  // #5758: one front picture is enough (the owner's "make a custom avatar from the attached image"): it goes to the provider's single-image
  // task, which infers the rest. More views go to the multi-view task as before; each extra view gives the back and sides for real.
  for (const [, file] of views) {
    if (file.size > MAX_VIDEO_GENERATION_FRAME_BYTES) {
      throw new HttpError(`Image is ${formatBytes(file.size)}, over the ${formatBytes(MAX_VIDEO_GENERATION_FRAME_BYTES)} limit`, 413);
    }
    if (!VIDEO_GENERATION_IMAGE_TYPES.includes(file.type)) {
      throw new HttpError('Each view image must be PNG, JPEG, or WebP', 415);
    }
    // #1713: file.type is only the client's claimed Content-Type for this
    // multipart part -- check the real magic bytes before this ever reaches
    // Tripo, same posture as validateGlb/decodeThumbnailDataUrl.
    if (!hasValidImageSignature(await file.arrayBuffer(), file.type)) {
      throw new HttpError('Each view image must be a real PNG, JPEG, or WebP file', 415);
    }
  }

  const engine = videoEngine();
  if (!engine.configured(env)) {
    throw new HttpError('Video-to-3D generation is not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
  }
  // #1783: a repeat call while a job is already in flight is the common
  // case, not the rare one -- the frontend's own disabled-button guard
  // resets on a page reload, so a builder waiting out a ~2-minute Tripo
  // job can easily re-trigger this several times. Checking for one here,
  // before the real-cost rate limit below, means that never charges it --
  // same shape as handleDiditVerificationSession's own latestDiditSession
  // pre-check (worker/lib/didit.js), which resolves an already-pending
  // session via a separate, cheaper bucket before its real-cost
  // didit-session: one is ever reached. (reserveVideoGenerationJob's own
  // dedup branch below still exists to atomically catch a genuine
  // concurrent-race double-submit this pre-check can't see -- same
  // residual gap Didit's own reserveDiditSession has for the identical
  // reason.)
  const latest = await latestVideoGenerationJob(db, sessionBuilder.builder_id);
  if (latest && latest.processed_at === null && !isStaleVideoGenerationReservation(latest)) {
    return json({ jobId: latest.job_id, status: latest.status });
  }
  await checkRateLimit(db, `video-generation:${sessionBuilder.builder_id}`, VIDEO_GENERATION_RATE_LIMIT_MAX);
  // #1993: alongside (not instead of) the rate limit above -- the rate
  // limit still guards against abuse of a large credit balance, this
  // guards against spending credits the builder doesn't have. Folding the
  // balance check into the UPDATE's own WHERE clause makes "is there a
  // credit" and "spend it" one atomic statement, the same race-safe shape
  // checkRateLimit's own INSERT...WHERE uses just above.
  const creditSpent = await db.prepare(
    'UPDATE builders SET video_generation_credits = video_generation_credits - 1 WHERE builder_id = ? AND video_generation_credits > 0',
  ).bind(sessionBuilder.builder_id).run();
  if (creditSpent.meta.changes === 0) {
    throw new HttpError(VIDEO_GENERATION_NO_CREDITS_MESSAGE, 402);
  }
  const { reservationId, existing } = await reserveVideoGenerationJob(db, sessionBuilder.builder_id);
  if (!reservationId) {
    // Lost a genuine concurrent race against another request for this
    // same builder -- hand back that one instead of ever calling Tripo.
    // #1993: no new job actually started here, so the credit spent above
    // was never really used -- refund it rather than charging a request
    // that just relayed an already-in-flight job's own status.
    await db.prepare('UPDATE builders SET video_generation_credits = video_generation_credits + 1 WHERE builder_id = ?')
      .bind(sessionBuilder.builder_id).run();
    // #2485: `existing` is a separate, later query than the INSERT's own
    // NOT EXISTS check above, so by the time it runs the row it's reading
    // may no longer be the still-in-flight job that check saw -- it can be
    // gone entirely (deleted in between), or already resolved
    // (processed_at set by a concurrent completion) while this request was
    // still mid-flight. Handing back a resolved job's own stale status
    // here would make pollVideoGenerationJob load an old, already-consumed
    // result into the upload wizard for free -- a clean 409 (credit
    // already refunded above) tells the client to retry, and the `latest`
    // check at the top of this handler reports the real current state
    // next time.
    if (!videoGenerationReservationStillUsable(existing)) {
      throw new HttpError('A video-generation job is already starting. Try again in a moment', 409);
    }
    return json({ jobId: existing.job_id, status: existing.status });
  }

  // #1886 (piece 1): set only once the billed tripoRequest call has
  // actually returned a real task_id -- lets the catch below tell "the
  // outbound call itself failed" (never billed, or at least no task_id in
  // hand) apart from "the billed call succeeded but persisting its result
  // failed," which needs a durable record rather than a silent delete.
  let billedTaskId = null;
  try {
    const inputs = [];
    for (const [view, file] of views) {
      const bytes = await file.arrayBuffer();
      const fileToken = await engine.uploadView(env, bytes, file.name || `${view}.png`, file.type);
      inputs.push({ [view]: fileToken });
    }
    const task = await engine.startTask(env, { views: inputs });
    if (!task?.taskId) {
      throw new HttpError('Video-to-3D job creation failed. Try again', 502, { code: ERROR_CODES.UPSTREAM_FAILED });
    }
    billedTaskId = task.taskId;
    await db.prepare(`
      UPDATE video_generation_jobs SET provider_task_id = ?, status = 'processing' WHERE job_id = ?
    `).bind(task.taskId, reservationId).run();
    return json({ jobId: reservationId, status: 'processing' }, 201);
  } catch (err) {
    // #1886 (piece 1 -- making the failure loud, not the still-open retry/
    // cost policy, which stays owner-judgment): if billedTaskId is set, the
    // outbound call didn't fail -- only persisting its result did (a
    // transient D1 write error; a hard kill between the two never reaches
    // this catch at all, see reserveVideoGenerationJob's own stale-sweep
    // logging above for that case instead). Deleting the reservation below
    // either way (so this builder isn't permanently blocked) would
    // otherwise discard the only local record that a real, billed
    // generation is now untracked -- log it durably first.
    if (billedTaskId) {
      await adminActionLogStatement(db, null, 'video_generation_task_id_lost', 'video_generation_job', reservationId, {
        builderId: sessionBuilder.builder_id,
        providerTaskId: billedTaskId,
        error: err instanceof Error ? err.message : String(err),
      }).run();
    }
    // The outbound call itself failed (or a later view's upload failed
    // after an earlier one succeeded) -- release the reservation so it
    // doesn't permanently block this builder from ever starting a video-
    // to-3D job again.
    await db.prepare('DELETE FROM video_generation_jobs WHERE job_id = ?').bind(reservationId).run();
    // #1993: if the billed call never went out (or never got a real
    // task_id back), the credit spent above paid for nothing -- refund it.
    // If it's already billed, the credit was legitimately spent regardless
    // of what happened after (same "billed means billed" reasoning the
    // #1886/#1935 durable-logging above already applies).
    if (!billedTaskId) {
      if (err?.providerRefusal?.kind === 'balance') {
        await logProviderBalanceRefusal(db, sessionBuilder.builder_id, err.providerRefusal).catch(() => {});
      }
      await db.prepare('UPDATE builders SET video_generation_credits = video_generation_credits + 1 WHERE builder_id = ?')
        .bind(sessionBuilder.builder_id).run();
    }
    throw err;
  }
}

// Polling fallback for the frontend while a job is in flight: reconciles
// directly against Tripo's own task-status endpoint whenever the
// builder's job is still locally pending, rather than requiring the
// webhook to have already landed.
export async function handleVideoGenerationJobStatus(request, env, db, jobId) {
  const sessionBuilder = await requireSessionBuilder(request, db);
  const job = await db.prepare('SELECT * FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
  if (!job) throw new HttpError('Video-to-3D job not found', 404);
  assertOwner(job.builder_id, sessionBuilder.builder_id, 'This video-to-3D job belongs to a different builder.');
  // createdAt is always sent so the elapsed time is right after a reload or on another device (#5269).
  if (job.processed_at !== null) {
    return json({ jobId: job.job_id, status: job.status, modelUrl: job.model_url, error: job.error_message, createdAt: job.created_at });
  }
  if (!job.provider_task_id) {
    // Still mid-creation, or the create call died before ever reaching
    // Tripo -- nothing to reconcile against yet.
    return json({ jobId: job.job_id, status: job.status, createdAt: job.created_at, ...inFlightProgress(job, null) });
  }
  await checkRateLimit(db, `video-generation-status:${sessionBuilder.builder_id}`, VIDEO_GENERATION_STATUS_RATE_LIMIT_MAX);
  const task = await reconcileVideoGenerationJob(env, db, job);
  const refreshed = await db.prepare('SELECT * FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
  const finished = refreshed.processed_at !== null;
  return json({
    jobId: refreshed.job_id, status: refreshed.status, modelUrl: refreshed.model_url, error: refreshed.error_message,
    createdAt: refreshed.created_at, ...(finished ? {} : inFlightProgress(refreshed, task)),
  });
}

// Tripo signs each webhook delivery with an HMAC-SHA256 of
// `${t}.${rawBody}` (https://developers.tripo3d.ai/en/docs/webhooks: the `Tripo-Webhook-Signature: t=<unix>,v1=<hex>` header, HMAC-SHA256 over `{t}.{raw body}`, the 5-minute tolerance; checked against the docs on 2026-11-23, #4079),
// keyed by a webhook-specific secret -- verified here via a constant-time
// hex comparison (timingSafeEqual, already used elsewhere in this file
// for password/token/Didit-signature checks), never a plain ===. Reads
// the raw body text (not readJson) because the signature is computed
// over the exact bytes Tripo sent, not this codebase's own
// re-serialization of a parsed object.
//
// #1659: same `t=...,v1=...` scheme as the Stripe webhook
// (worker/lib/stripe.js), so it needs the identical timestamp-tolerance
// check (see that module's own STRIPE_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS
// comment, #872) -- without it, a captured-but-still-valid delivery could
// be replayed indefinitely.
const TRIPO_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;

export async function handleVideoGenerationWebhook(request, env, db) {
  if (!env.TRIPO_WEBHOOK_SECRET) throw new HttpError('Video-to-3D webhook is not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
  const rawBody = await request.text();
  const signatureHeader = request.headers.get('tripo-webhook-signature') || '';
  const match = /^t=(\d+),v1=([0-9a-f]+)$/.exec(signatureHeader);
  if (!match) throw new HttpError('Invalid webhook signature', 401);
  const [, timestamp, signature] = match;
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.TRIPO_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const expectedSignature = bytesToHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${rawBody}`))));
  if (!timingSafeEqual(signature, expectedSignature)) {
    throw new HttpError('Invalid webhook signature', 401);
  }
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > TRIPO_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS) {
    throw new HttpError('Invalid webhook signature', 401);
  }
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    throw new HttpError('Webhook body is not valid JSON', 400);
  }
  const taskId = payload?.data?.task_id;
  const status = payload?.data?.status;
  if (!taskId || !status) return json({ received: true });
  const job = await db.prepare('SELECT * FROM video_generation_jobs WHERE provider_task_id = ?').bind(taskId).first();
  if (!job || job.processed_at !== null) return json({ received: true });
  await applyTaskResult(db, env, job.job_id, payload.data);
  return json({ received: true });
}

// #4122: the admin's "Check the saved result" on a failed job. Asks the provider about the job's task (a read,
// no charge), then tries the same download, size and GLB checks the store step runs, writing nothing. The job's
// status and credit are left exactly as they are; only what the check found is recorded on the job (failure_detail),
// so the owner and the fleet can see why a finished model was not kept. Returns what it found.
export async function checkVideoGenerationJobResult(env, db, job) {
  const engine = videoEngine();
  if (!engine.configured(env)) throw new HttpError('Video-to-3D is not configured', 503);
  if (!job.provider_task_id) throw new HttpError('This job never reached the provider, so there is nothing to check', 409);
  const task = await engine.getTask(env, job.provider_task_id);
  const read = engine.readTask(task);
  const outputKeys = read.outputKeys;
  const found = { checkedAt: new Date().toISOString(), taskStatus: task?.status ?? null, outputKeys };
  if (read.state !== 'success' || !read.modelUrl) {
    found.reason = read.state === 'success' ? 'no_model_url' : 'task_not_successful';
  } else {
    try {
      const stored = await storeTripoModelOutput(env, read.modelUrl, outputKeys, { dryRun: true });
      found.reason = 'would_save_now';
      found.bytes = stored.sizeBytes;
      found.contentType = stored.contentType;
    } catch (err) {
      Object.assign(found, err instanceof TripoStoreFatalError
        ? { ...err.detail, message: err.message }
        : { reason: 'store_error', message: err instanceof Error ? err.message : String(err) });
    }
  }
  await db.prepare('UPDATE video_generation_jobs SET failure_detail = ? WHERE job_id = ?').bind(JSON.stringify(found), job.job_id).run();
  return found;
}
