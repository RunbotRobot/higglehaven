// #4122: the admin dashboard's Video-to-3D jobs panel. Two admin-only routes:
//   GET  /api/admin-video-jobs                       the most recent jobs, newest first, with why a failed one failed
//   GET  /api/admin-video-jobs/attempts             #5397: each seller's model attempt from start to finish, newest first (the look-only role may read it)
//   POST /api/admin-video-jobs/:jobId/check          "Check the saved result": asks the provider about a failed job's
//                                                    task (free) and tries the store step without writing anything
// Nothing here changes a job's status or a credit, and nothing is ever returned to the builder. Built for today's
// size: the latest 50 jobs, no paging, until there are enough jobs that 50 does not reach back a week.
import { json, HttpError } from './http.js';
import { requireAdminOrViewer } from './auth.js';
import { checkRateLimit } from './rate-limit.js';
import { adminActionLogStatement } from './admin-log.js';
import { checkVideoGenerationJobResult } from './video-generation.js';
import { stepsForJobs } from './video-attempt-events.js'; // #5398

const ADMIN_VIDEO_JOBS_LIMIT = 50;
const ADMIN_VIDEO_JOB_CHECK_RATE_LIMIT_MAX = 10;
const ADMIN_MODEL_ATTEMPTS_LIMIT = 100;
// #5397: a finished model nobody made a product from within this long is counted as abandoned.
const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;

// The stage a job reached, in the words of the attempts list. `product` is the first product the same person made after the job finished
// (and before their next attempt), the closest thing the server keeps to "what happened next". Pure, so it is tested on its own.
export function attemptStage({ status, finishedAt, product, now = Date.now() }) {
  if (status === 'failed') return 'failed';
  if (status === 'pending') return 'waiting';
  if (status === 'processing') return 'making';
  if (product) return 'product_made';
  const finishedMs = finishedAt ? Date.parse(finishedAt) : NaN;
  return Number.isFinite(finishedMs) && now - finishedMs > ABANDONED_AFTER_MS ? 'abandoned' : 'finished';
}

export function attemptCounts(attempts, now = Date.now()) {
  const within = (days) => attempts.filter((a) => now - Date.parse(a.startedAt) <= days * 86400000);
  const count = (rows) => ({
    started: rows.length,
    finished: rows.filter((a) => ['finished', 'product_made', 'abandoned'].includes(a.stage)).length,
    failed: rows.filter((a) => a.stage === 'failed').length,
    abandoned: rows.filter((a) => a.stage === 'abandoned').length,
    products: rows.filter((a) => a.product).length,
  });
  return { last7Days: count(within(7)), last30Days: count(within(30)) };
}

function parseDetail(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch (_) { return { reason: 'unreadable' }; }
}

export async function handleAdminVideoJobs(request, env, db, route) {
  const admin = await requireAdminOrViewer(request, db); // #4175: a look-only admin gets the GET below and nothing else

  if (request.method === 'GET' && route.length === 1) {
    const { results } = await db.prepare(`
      SELECT j.job_id, j.status, j.created_at, j.processed_at, j.error_message, j.failure_detail,
             j.provider_task_id, u.username
      FROM video_generation_jobs j
      LEFT JOIN builders b ON b.builder_id = j.builder_id
      LEFT JOIN users u ON u.user_id = b.user_id
      ORDER BY j.created_at DESC LIMIT ?
    `).bind(ADMIN_VIDEO_JOBS_LIMIT).all();
    // #5269: the model provider's own account is out of balance. The create route writes one row a day, at most, while that holds
    // (worker/lib/video-generation.js), so a row from the last day means it is probably still empty. The provider's own words stay in the log row.
    const balanceRow = await db.prepare(`
      SELECT created_at FROM admin_action_log
      WHERE action_type = 'video_generation_provider_out_of_balance' AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')
      ORDER BY created_at DESC LIMIT 1
    `).first();
    return json({
      limit: ADMIN_VIDEO_JOBS_LIMIT,
      providerOutOfBalanceAt: balanceRow?.created_at ?? null,
      jobs: results.map((row) => ({
        jobId: row.job_id, status: row.status, createdAt: row.created_at, finishedAt: row.processed_at,
        username: row.username ?? null, message: row.error_message, detail: parseDetail(row.failure_detail),
        canCheck: row.status === 'failed' && Boolean(row.provider_task_id),
      })),
    });
  }

  // #5397: "Model attempts", read from what the server already keeps (the job rows, the account, and the product that followed). Usernames only:
  // no email, no video, no pixels. The steps only the browser knows (a view changed, a step left) are a later leaf. Built for today's size: the
  // latest 100 attempts, no paging, until 100 does not reach back a month.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'attempts') {
    const { results } = await db.prepare(`
      SELECT j.job_id, j.status, j.created_at, j.processed_at, j.error_message, u.username,
        (SELECT t.template_id FROM catalog_templates t JOIN sellers s ON s.seller_id = t.seller_id
          WHERE s.user_id = b.user_id AND j.status = 'complete' AND t.created_at >= j.processed_at
            AND t.created_at < COALESCE((SELECT MIN(n.created_at) FROM video_generation_jobs n WHERE n.builder_id = j.builder_id AND n.created_at > j.created_at), '9999')
          ORDER BY t.created_at LIMIT 1) AS product_id
      FROM video_generation_jobs j
      LEFT JOIN builders b ON b.builder_id = j.builder_id
      LEFT JOIN users u ON u.user_id = b.user_id
      ORDER BY j.created_at DESC LIMIT ?
    `).bind(ADMIN_MODEL_ATTEMPTS_LIMIT).all();
    const productIds = [...new Set(results.map((row) => row.product_id).filter(Boolean))];
    const products = new Map();
    if (productIds.length > 0) {
      const { results: rows } = await db.prepare(`
        SELECT template_id, name, price_cents, image_url, created_at, delisted_at, flagged_hidden_at, seller_id FROM catalog_templates
        WHERE template_id IN (${productIds.map(() => '?').join(', ')})
      `).bind(...productIds).all();
      for (const row of rows) products.set(row.template_id, row);
    }
    // #5428: this table is the one admin surface that draws a seller's picture inline, so the picture is left out (the server never
    // sends its address) for a product with an open or approved flag, one hidden by a flag, a removed one, or one named in a recorded
    // NCMEC report: a person reading attempts must never be shown material that is under review (#3042).
    const withheld = new Set();
    if (productIds.length > 0) {
      const marks = productIds.map(() => '?').join(', ');
      const { results: flagged } = await db.prepare(
        `SELECT DISTINCT template_id FROM product_flags WHERE template_id IN (${marks}) AND status IN ('pending', 'approved')`,
      ).bind(...productIds).all();
      for (const row of flagged) withheld.add(row.template_id);
      // Every recorded report is read: that table holds a handful of rows today; look the ids up per product instead once it holds thousands.
      const { results: reports } = await db.prepare('SELECT content_refs_json, reported_user_id FROM ncmec_reports').all();
      const reported = reports.map((row) => row.content_refs_json).join('\n');
      for (const id of productIds) if (reported.includes(id)) withheld.add(id);
      // A report that names the account (a suspension may carry no content refs) withholds every product that account sells.
      const reportedUsers = new Set(reports.map((row) => row.reported_user_id));
      const sellerIds = [...new Set([...products.values()].map((row) => row.seller_id).filter(Boolean))];
      if (reportedUsers.size > 0 && sellerIds.length > 0) {
        const { results: sellerRows } = await db.prepare(
          `SELECT seller_id, user_id FROM sellers WHERE seller_id IN (${sellerIds.map(() => '?').join(', ')})`,
        ).bind(...sellerIds).all();
        const reportedSellers = new Set(sellerRows.filter((row) => reportedUsers.has(row.user_id)).map((row) => row.seller_id));
        for (const row of products.values()) if (reportedSellers.has(row.seller_id)) withheld.add(row.template_id);
      }
    }
    const steps = await stepsForJobs(db, results.map((row) => row.job_id)); // #5398: what only the browser knew
    const now = Date.now();
    const attempts = results.map((row) => {
      const found = row.product_id ? products.get(row.product_id) : null;
      const product = found ? {
        templateId: found.template_id, name: found.name, priceCents: found.price_cents,
        imageUrl: found.delisted_at || found.flagged_hidden_at || withheld.has(found.template_id) ? null : (found.image_url ?? null),
        createdAt: found.created_at, removed: Boolean(found.delisted_at),
      } : null;
      const startedMs = Date.parse(row.created_at);
      const finishedMs = row.processed_at ? Date.parse(row.processed_at) : NaN;
      return {
        jobId: row.job_id, username: row.username ?? null, startedAt: row.created_at, finishedAt: row.processed_at ?? null,
        stage: attemptStage({ status: row.status, finishedAt: row.processed_at, product, now }),
        seconds: Number.isFinite(startedMs) && Number.isFinite(finishedMs) ? Math.max(0, Math.round((finishedMs - startedMs) / 1000)) : null,
        message: row.status === 'failed' ? row.error_message : null, // our sentence; the provider's own words stay in the admin log
        product,
        steps: steps.get(row.job_id) ?? [],
      };
    });
    return json({ limit: ADMIN_MODEL_ATTEMPTS_LIMIT, counts: attemptCounts(attempts, now), attempts });
  }

  if (request.method === 'POST' && route.length === 3 && route[2] === 'check') {
    await checkRateLimit(db, `admin-video-job-check:${admin.user_id}`, ADMIN_VIDEO_JOB_CHECK_RATE_LIMIT_MAX);
    const job = await db.prepare('SELECT * FROM video_generation_jobs WHERE job_id = ?').bind(route[1]).first();
    if (!job) throw new HttpError('Video-to-3D job not found', 404);
    if (job.status !== 'failed') throw new HttpError('Only a failed job can be checked', 409);
    const found = await checkVideoGenerationJobResult(env, db, job);
    await adminActionLogStatement(db, admin.user_id, 'video_job_result_checked', 'video_generation_job', job.job_id, { reason: found.reason }).run();
    return json({ jobId: job.job_id, detail: found });
  }

  return json({ error: 'Not found' }, 404);
}
