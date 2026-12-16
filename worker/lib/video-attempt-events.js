// #5398 (leaf of #5397): POST /api/video-attempt-events, the steps of a model attempt that only the browser knows, so the owner can
// see where first sellers get stuck ("monitor their experience for testing purposes"). Named steps from a fixed list, noted once
// per attempt, no free text, no video, no pixels (migrations/0284). A person's own steps in the Sell flow, and nothing outside it.
// Never in the way of the flow: the page ignores a failure, and a 429 here costs the seller nothing.
//
// Body: { attemptKey, step, jobId? }. `attemptKey` is made by the page (8 to 64 characters of a-z, 0-9 and "-"); the `sent` step carries
// the `jobId` of the video job the page has just started, which ties the attempt's steps to the admin attempts list.
import { json, HttpError } from './http.js';
import { readJson } from './validation.js';
import { checkRateLimit } from './rate-limit.js';
import { requireCurrentUser } from './auth.js';

export const VIDEO_ATTEMPT_STEPS = ['video_chosen', 'views_shown', 'view_changed', 'sent', 'sizes_reached', 'size_typed', 'sides_set_apart', 'turned_with_rings', 'left_before_sending'];
// An attempt makes about ten requests; a person trying many times in an hour stays well inside this.
const VIDEO_ATTEMPT_EVENT_RATE_LIMIT_MAX = 120;
export const VIDEO_ATTEMPT_EVENT_KEEP_DAYS = 90;
const KEY_PATTERN = /^[a-z0-9-]{8,64}$/;

export async function handleVideoAttemptEvent(request, env, db) {
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
  const user = await requireCurrentUser(request, db);
  await checkRateLimit(db, `video-attempt-event:${user.user_id}`, VIDEO_ATTEMPT_EVENT_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const attemptKey = typeof input.attemptKey === 'string' ? input.attemptKey : '';
  if (!KEY_PATTERN.test(attemptKey)) throw new HttpError('attemptKey must be 8 to 64 characters of a-z, 0-9 and "-"', 400);
  if (!VIDEO_ATTEMPT_STEPS.includes(input.step)) throw new HttpError(`step must be one of: ${VIDEO_ATTEMPT_STEPS.join(', ')}`, 400);
  const jobId = input.step === 'sent' && typeof input.jobId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(input.jobId) ? input.jobId : null;
  const now = new Date();
  // Noted the first time only; an attempt key another person made is not theirs to add to.
  await db.prepare(`
    INSERT INTO video_attempt_events (user_id, attempt_key, step, job_id, created_at)
    SELECT ?1, ?2, ?3, ?4, ?5
    WHERE NOT EXISTS (SELECT 1 FROM video_attempt_events WHERE attempt_key = ?2 AND user_id != ?1)
    ON CONFLICT (attempt_key, step) DO NOTHING
  `).bind(user.user_id, attemptKey, input.step, jobId, now.toISOString()).run();
  // The purge runs as events arrive: one indexed delete of what is past the keep period.
  await db.prepare('DELETE FROM video_attempt_events WHERE created_at < ?').bind(new Date(now.getTime() - VIDEO_ATTEMPT_EVENT_KEEP_DAYS * 86400000).toISOString()).run();
  return json({ ok: true }, 202);
}

// The steps noted for each of these video jobs (by the `sent` step's job id), in the order they happened, for the admin attempts list.
export async function stepsForJobs(db, jobIds) {
  const byJob = new Map();
  const ids = [...new Set(jobIds.filter(Boolean))];
  if (ids.length === 0) return byJob;
  const { results } = await db.prepare(`
    SELECT e.step, e.created_at, k.job_id FROM video_attempt_events e
    JOIN video_attempt_events k ON k.attempt_key = e.attempt_key AND k.job_id IN (${ids.map(() => '?').join(', ')})
    ORDER BY e.created_at, e.event_id
  `).bind(...ids).all();
  for (const row of results) {
    if (!byJob.has(row.job_id)) byJob.set(row.job_id, []);
    byJob.get(row.job_id).push({ step: row.step, at: row.created_at });
  }
  return byJob;
}
