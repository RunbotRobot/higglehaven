// #5758 slice 2 (the owner's "make an avatar from a picture"): the server job that takes a finished model through the skeleton steps to a worn
// avatar, against the engine interface of slice 1 (worker/lib/avatar-engine.js). A sibling of video_generation_jobs (migration 0306), not more stages
// on it. The picture-to-model step stays the existing code (worker/lib/video-generation.js); this job starts from its finished result.
//
//   checking  the free rig check on the model; a "no" fails the job with our words, before anything is paid.
//   rigging   the skeleton (paid).
//   clips     the stock idle and walk clips baked into the rigged file (paid, per clip).
//   storing   the final file downloaded, held to the checks an uploaded avatar gets (a skeleton, the clips our loader plays), kept in the
//             seller's models bucket; the job's `model_url` is then the pending file slice 3's Sell screen offers.
//
// Driven by the status poll and the cron sweep (no webhook for these steps in the provider's docs): each looks at the running stage's task and, when it
// has finished, starts the next. Every transition is one guarded UPDATE (`WHERE stage = ? AND processed_at IS NULL`), so two pollers cannot both start
// a paid step. Failure goes through one function: the refund and the terminal stamp in one batch, so a job can never refund twice or be completed after.
//
// Credit: the model step already took one when it started. Starting this job takes AVATAR_EXTRA_CREDITS more in the same step as creating the row
// (refused with the real number if the seller has fewer), and a failure that is ours or the provider's returns all of them (`credits_refundable`);
// only a content-policy rejection keeps them ("A platform-granted credit is refunded when the failure is ours or the provider's"). The owner confirms
// the number before any live run (#5758).
import { json, HttpError, ERROR_CODES } from './http.js';
import { checkRateLimit } from './rate-limit.js';
import { assertOwner, requireSessionBuilder } from './auth.js';
import { readJson } from './validation.js';
import { fireNotification } from './notifications.js';
import { avatarEngine, AVATAR_FAILURE, rigCheckFailure } from './avatar-engine.js';
import { storeTripoModelOutput, TripoStoreFatalError, logProviderBalanceRefusal } from './video-generation.js';
import { inspectAvatarGlb, readGlbJson } from './avatar-glb.js';
import { avatarFrontTurnFromGlbJson } from './avatar-facing.js';

// Rig 25 + two clips at 10 is 45 provider credits, about two and a half of a seller's rationed generation credits at 20 provider credits each; two
// more are taken (the model step's own is the third).
export const AVATAR_EXTRA_CREDITS = 2;
// A running avatar job that has had no end for this long is the provider's silence: it fails and refunds (the model step's own sweep is 15 minutes).
export const AVATAR_PROCESSING_TIMEOUT_MS = 40 * 60 * 1000;
const AVATAR_STORE_MAX_ATTEMPTS = 3;
const STATUS_RATE_LIMIT_MAX = 120;

const row = (db, jobId) => db.prepare('SELECT * FROM avatar_generation_jobs WHERE job_id = ?').bind(jobId).first();

// The one place a job fails. `failure` is one of AVATAR_FAILURE; `detail` is the real reason, kept for the admin and never shown to the seller.
async function failAvatarJob(db, jobId, failure, detail = null) {
  const job = await row(db, jobId);
  if (!job || job.processed_at !== null) return false;
  const stamp = db.prepare(`
    UPDATE avatar_generation_jobs SET status = 'failed', error_message = ?, failure_detail = ?, processed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE job_id = ? AND processed_at IS NULL
  `).bind(failure.message, detail === null ? null : JSON.stringify(detail), jobId);
  if (!failure.refundCredit) {
    const done = await stamp.run();
    return done.meta.changes === 1;
  }
  // The refund first, keyed on the job still being unprocessed, then the stamp under the same guard, in one batch.
  const refund = db.prepare(`
    UPDATE builders SET video_generation_credits = video_generation_credits + ?2
    WHERE builder_id = ?1 AND EXISTS (SELECT 1 FROM avatar_generation_jobs WHERE job_id = ?3 AND processed_at IS NULL)
  `).bind(job.builder_id, job.credits_refundable, jobId);
  const [, failed] = await db.batch([refund, stamp]);
  if (failed.meta.changes !== 1) return false;
  await fireNotification(db, job.builder_id, failure.message);
  return true;
}

// Moves the job from `from` to `to` only if it is still there: true for the one caller that won.
async function claimStage(db, jobId, from, to, setSql = '', binds = []) {
  const result = await db.prepare(`
    UPDATE avatar_generation_jobs SET stage = ?, ${setSql}updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE job_id = ? AND stage = ? AND processed_at IS NULL
  `).bind(to, ...binds, jobId, from).run();
  return result.meta.changes === 1;
}

const setTask = (db, jobId, column, taskId) => db.prepare(
  `UPDATE avatar_generation_jobs SET ${column} = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE job_id = ? AND processed_at IS NULL`,
).bind(taskId, jobId).run();

// Looks at the running stage once and moves it on if it can. Never throws for a provider or a storage trouble: those become a failed job (refunded) or
// are tried again at the next poll. Returns the job as it stands.
export async function advanceAvatarGenerationJob(env, db, jobId, engine = avatarEngine()) {
  let job = await row(db, jobId);
  if (!job || job.processed_at !== null) return job;
  try {
    const modelJob = await db.prepare('SELECT provider_task_id FROM video_generation_jobs WHERE job_id = ?').bind(job.model_job_id).first();
    if (job.stage === 'checking') {
      if (!job.check_task_id) {
        const started = await engine.checkRig(env, modelJob?.provider_task_id);
        if (!started.taskId) throw new Error('rig check returned no task id');
        await setTask(db, jobId, 'check_task_id', started.taskId);
      } else {
        const task = engine.readTask(await engine.getTask(env, job.check_task_id));
        if (task.state === 'failed') {
          await failAvatarJob(db, jobId, AVATAR_FAILURE.rigFailed, { step: 'checking', message: task.failure?.message });
        } else if (task.state === 'success') {
          const check = engine.readRigCheck(await engine.getTask(env, job.check_task_id));
          if (!check.riggable) {
            await failAvatarJob(db, jobId, rigCheckFailure(check), { step: 'checking', rigType: check.rigType });
          } else if (await claimStage(db, jobId, 'checking', 'rigging')) {
            const started = await engine.startRig(env, modelJob?.provider_task_id);
            if (!started.taskId) throw new Error('rig returned no task id');
            await setTask(db, jobId, 'rig_task_id', started.taskId);
          }
        }
      }
    } else if (job.stage === 'rigging') {
      if (job.rig_task_id) {
        const task = engine.readTask(await engine.getTask(env, job.rig_task_id));
        if (task.state === 'failed') {
          await failAvatarJob(db, jobId, task.failure?.refundCredit === false ? AVATAR_FAILURE.rejected : AVATAR_FAILURE.rigFailed, { step: 'rigging', message: task.failure?.message });
        } else if (task.state === 'success' && await claimStage(db, jobId, 'rigging', 'clips')) {
          const started = await engine.startRetarget(env, job.rig_task_id);
          if (!started.taskId) throw new Error('retarget returned no task id');
          await setTask(db, jobId, 'retarget_task_id', started.taskId);
        }
      }
    } else if (job.stage === 'clips') {
      if (job.retarget_task_id) {
        const task = engine.readTask(await engine.getTask(env, job.retarget_task_id));
        if (task.state === 'failed') {
          await failAvatarJob(db, jobId, task.failure?.refundCredit === false ? AVATAR_FAILURE.rejected : AVATAR_FAILURE.clipsFailed, { step: 'clips', message: task.failure?.message });
        } else if (task.state === 'success') {
          if (!task.modelUrl) {
            await failAvatarJob(db, jobId, AVATAR_FAILURE.clipsFailed, { step: 'clips', reason: 'no_model_url', outputKeys: task.outputKeys });
          } else if (await claimStage(db, jobId, 'clips', 'storing')) {
            await storeAvatarResult(env, db, jobId, task);
          }
        }
      }
    } else if (job.stage === 'storing') {
      // A transient store failure left the job here: try the same finished result again (the provider's output is still valid).
      const task = engine.readTask(await engine.getTask(env, job.retarget_task_id));
      if (task.state === 'success' && task.modelUrl) await storeAvatarResult(env, db, jobId, task);
    }
  } catch (error) {
    // A provider call that threw when starting a step: nothing was billed for a step that never started, and nothing will move this job on.
    const refreshed = await row(db, jobId);
    if (refreshed && refreshed.processed_at === null) {
      const failure = refreshed.stage === 'clips' ? AVATAR_FAILURE.clipsFailed : AVATAR_FAILURE.rigFailed;
      // #5855: the owner's first real avatar failed 132 ms in, and the record could not say whether the path, a field or the account was
      // wrong, because only our own sentence was kept. The provider's status, message (cut to 200 characters) and kind are kept for the
      // admin and never shown to the seller; a refusal for the provider's balance reaches the admin log once a day, as the model step's does.
      const refusal = error?.providerRefusal;
      await failAvatarJob(db, jobId, failure, {
        step: refreshed.stage, message: error instanceof Error ? error.message : String(error),
        ...(refusal ? { providerStatus: refusal.providerStatus, providerMessage: refusal.providerMessage, kind: refusal.kind } : {}),
      });
      if (refusal?.kind === 'balance') await logProviderBalanceRefusal(db, refreshed.builder_id, refusal).catch(() => {});
    }
  }
  job = await row(db, jobId);
  return job;
}

// Downloads the finished file, holds it to the avatar checks, keeps it. A refusal that retrying cannot fix fails the job (refunded); a one-off
// storage trouble is counted and tried again at the next poll, up to AVATAR_STORE_MAX_ATTEMPTS.
async function storeAvatarResult(env, db, jobId, task) {
  let frontTurnRad = null; // #5867: which way the rig faces, read from the file as it is kept
  const inspect = (bytes) => {
    const report = inspectAvatarGlb(bytes);
    if (!report.ok) throw new TripoStoreFatalError('The avatar file lacks what an avatar needs', { reason: 'avatar_checks', missing: report.missing, clipNames: report.clipNames, joints: report.joints });
    try { frontTurnRad = avatarFrontTurnFromGlbJson(readGlbJson(bytes)); } catch { frontTurnRad = null; } // never in the way of keeping the avatar
  };
  try {
    const stored = await storeTripoModelOutput(env, task.modelUrl, task.outputKeys, { inspect });
    await db.prepare(`
      UPDATE avatar_generation_jobs SET status = 'complete', model_url = ?, front_turn_rad = ?, processed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE job_id = ? AND processed_at IS NULL
    `).bind(stored.modelUrl, frontTurnRad, jobId).run();
  } catch (error) {
    if (error instanceof TripoStoreFatalError) {
      await failAvatarJob(db, jobId, AVATAR_FAILURE.clipsFailed, { step: 'storing', ...error.detail, message: error.message });
      return;
    }
    const attempt = await db.prepare(`
      UPDATE avatar_generation_jobs SET store_attempts = store_attempts + 1 WHERE job_id = ? AND processed_at IS NULL RETURNING store_attempts
    `).bind(jobId).first();
    if (attempt && attempt.store_attempts >= AVATAR_STORE_MAX_ATTEMPTS) {
      await failAvatarJob(db, jobId, AVATAR_FAILURE.clipsFailed, { step: 'storing', reason: 'store_error', message: error instanceof Error ? error.message : String(error) });
    }
  }
}

// The cron sweep: a job with no end after AVATAR_PROCESSING_TIMEOUT_MS is the provider's silence (refunded), and the rest are moved on once,
// so a seller who closed the page still gets a finished avatar.
export async function sweepAvatarGenerationJobs(env, db, engine = avatarEngine(), now = Date.now()) {
  const { results } = await db.prepare(`
    SELECT job_id, created_at FROM avatar_generation_jobs WHERE processed_at IS NULL ORDER BY created_at LIMIT 20
  `).all();
  for (const { job_id: jobId, created_at: createdAt } of results) {
    if (new Date(createdAt).getTime() < now - AVATAR_PROCESSING_TIMEOUT_MS) {
      await failAvatarJob(db, jobId, { message: 'This avatar took too long and timed out. Your credits have been returned. You can try again.', refundCredit: true }, { reason: 'timeout' });
    } else if (engine.configured(env)) {
      await advanceAvatarGenerationJob(env, db, jobId, engine);
    }
  }
}

const publicJob = (job) => ({
  jobId: job.job_id, status: job.status, stage: job.stage, modelUrl: job.model_url, error: job.error_message, createdAt: job.created_at,
  // #5867: the turn that stands the avatar the way it walks (the app's orientation), or null when it already does
  orientation: Number.isFinite(job.front_turn_rad) && job.front_turn_rad !== 0 ? { rotationX: 0, rotationY: 0, rotationZ: job.front_turn_rad } : null,
});

// POST /api/avatar-generation-jobs  { modelJobId }: starts the skeleton steps on a finished model of the caller's. Idempotent for the same model.
export async function handleAvatarGenerationJobCreate(request, env, db, engine = avatarEngine()) {
  const builder = await requireSessionBuilder(request, db);
  const input = await readJson(request);
  const modelJobId = typeof input.modelJobId === 'string' ? input.modelJobId : '';
  if (!modelJobId) throw new HttpError('modelJobId is required', 400);
  if (!engine.configured(env)) throw new HttpError('Making an avatar is not available on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
  const modelJob = await db.prepare('SELECT * FROM video_generation_jobs WHERE job_id = ?').bind(modelJobId).first();
  if (!modelJob) throw new HttpError('Model not found', 404);
  assertOwner(modelJob.builder_id, builder.builder_id, 'This model belongs to a different builder.');
  if (modelJob.status !== 'complete' || !modelJob.provider_task_id) throw new HttpError('The model is not finished yet. Wait for it, then make it an avatar.', 409);
  const existing = await db.prepare('SELECT * FROM avatar_generation_jobs WHERE model_job_id = ?').bind(modelJobId).first();
  if (existing) {
    if (existing.status !== 'failed') return json({ ...publicJob(existing), created: false });
    // #5855: a failed try after the model was made must not pay for the model again (40 of the provider's credits, the dearest step). The
    // seller's "try again" starts the same job over from the finished model. Only a try whose credits came back can be repeated: a content
    // rejection kept them, so it cannot be probed for free ("A platform-granted credit is refunded when the failure is ours or the provider's").
    if (existing.error_message === AVATAR_FAILURE.rejected.message) throw new HttpError('This picture was turned down. Try a different picture.', 409);
    await takeBackAndReset(db, builder, existing);
    return json({ ...publicJob(await advanceAvatarGenerationJob(env, db, existing.job_id, engine)), created: true }, 201);
  }
  await checkRateLimit(db, `avatar-generation-create:${builder.builder_id}`, 10);
  const jobId = `avatar-job-${crypto.randomUUID()}`;
  const refundable = AVATAR_EXTRA_CREDITS + 1;
  let inserted;
  try {
    inserted = await db.prepare(`
      INSERT INTO avatar_generation_jobs (job_id, builder_id, model_job_id, credits_refundable)
      SELECT ?1, ?2, ?3, ?4 WHERE (SELECT video_generation_credits FROM builders WHERE builder_id = ?2) >= ?5
    `).bind(jobId, builder.builder_id, modelJobId, refundable, AVATAR_EXTRA_CREDITS).run();
  } catch (error) {
    // The unique index: another avatar is already running for this builder, or a second request for this model won.
    throw new HttpError('You already have an avatar being made. Wait for it to finish.', 409);
  }
  if (inserted.meta.changes !== 1) {
    const have = await db.prepare('SELECT video_generation_credits AS c FROM builders WHERE builder_id = ?').bind(builder.builder_id).first();
    throw new HttpError(`An avatar takes ${AVATAR_EXTRA_CREDITS} more generation credits and you have ${have?.c ?? 0}. Collect credit orbs in the world, then try again.`, 409);
  }
  const taken = await db.prepare(`
    UPDATE builders SET video_generation_credits = video_generation_credits - ?2 WHERE builder_id = ?1 AND video_generation_credits >= ?2
  `).bind(builder.builder_id, AVATAR_EXTRA_CREDITS).run();
  if (taken.meta.changes !== 1) {
    await db.prepare('DELETE FROM avatar_generation_jobs WHERE job_id = ?').bind(jobId).run(); // the credits went elsewhere in between
    throw new HttpError(`An avatar takes ${AVATAR_EXTRA_CREDITS} more generation credits. Collect credit orbs in the world, then try again.`, 409);
  }
  const job = await advanceAvatarGenerationJob(env, db, jobId, engine);
  return json({ ...publicJob(job), created: true }, 201);
}

// The same job row starts over from its finished model, taking back the credits its failure returned (the model step's one and the extra ones).
async function takeBackAndReset(db, builder, existing) {
  await checkRateLimit(db, `avatar-generation-create:${builder.builder_id}`, 10);
  const cost = existing.credits_refundable;
  let reset;
  try {
    reset = await db.prepare(`
      UPDATE avatar_generation_jobs SET status = 'processing', stage = 'checking', check_task_id = NULL, rig_task_id = NULL, retarget_task_id = NULL,
        model_url = NULL, error_message = NULL, failure_detail = NULL, store_attempts = 0, processed_at = NULL,
        created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE job_id = ?1 AND status = 'failed' AND (SELECT video_generation_credits FROM builders WHERE builder_id = ?2) >= ?3
    `).bind(existing.job_id, builder.builder_id, cost).run();
  } catch (error) {
    throw new HttpError('You already have an avatar being made. Wait for it to finish.', 409);
  }
  if (reset.meta.changes !== 1) {
    const have = await db.prepare('SELECT video_generation_credits AS c FROM builders WHERE builder_id = ?').bind(builder.builder_id).first();
    throw new HttpError(`Trying this avatar again takes ${cost} generation credits and you have ${have?.c ?? 0}. Collect credit orbs in the world, then try again.`, 409);
  }
  const taken = await db.prepare(`
    UPDATE builders SET video_generation_credits = video_generation_credits - ?2 WHERE builder_id = ?1 AND video_generation_credits >= ?2
  `).bind(builder.builder_id, cost).run();
  if (taken.meta.changes !== 1) {
    await db.prepare(`
      UPDATE avatar_generation_jobs SET status = 'failed', error_message = ?2, processed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE job_id = ?1 AND processed_at IS NULL
    `).bind(existing.job_id, AVATAR_FAILURE.rigFailed.message).run(); // the credits went elsewhere in between: back to failed, nothing taken
    throw new HttpError(`Trying this avatar again takes ${cost} generation credits. Collect credit orbs in the world, then try again.`, 409);
  }
}

// GET /api/avatar-generation-jobs/:id: the job as it stands; a running one is moved on by this poll.
export async function handleAvatarGenerationJobStatus(request, env, db, jobId, engine = avatarEngine()) {
  const builder = await requireSessionBuilder(request, db);
  const job = await row(db, jobId);
  if (!job) throw new HttpError('Avatar job not found', 404);
  assertOwner(job.builder_id, builder.builder_id, 'This avatar job belongs to a different builder.');
  if (job.processed_at !== null) return json(publicJob(job));
  await checkRateLimit(db, `avatar-generation-status:${builder.builder_id}`, STATUS_RATE_LIMIT_MAX);
  return json(publicJob(await advanceAvatarGenerationJob(env, db, jobId, engine)));
}
