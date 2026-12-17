// #5425 (leaf B of #3042): the admin's one confirmed "send to NCMEC" action for a recorded report. Requirement of the whole path:
// nobody ever views the material. So this reads each preserved object from R2 inside the Worker and hands the bytes straight to
// the client in ncmec-client.js; no route, preview, thumbnail, link or download exists for them, the confirmation names counts and
// the reported account's id only, and nothing here puts a file name, key or content in a response, a row or the admin log.
//
// Never automatic: the only caller is an admin's POST with confirm: true, and it is behind NCMEC_SUBMISSION_ENABLED, which is off
// until the owner switches it on. A failure says plainly that the report has NOT been sent and why, keeps everything preserved,
// and is recorded as its own row (migrations/0287); a retry is a fresh attempt. An opened report that cannot be finished is
// retracted (best effort). Leaf C refines resuming inside NCMEC's 24 hour / 1 hour window; leaf D runs it against their test
// service. The report XML carries only what NCMEC's documentation lists as required (an incident type and time, and the
// reporter's email); voluntary details about the account are added once the schema can be read with credentials (leaf D).
import { json, HttpError } from './http.js';
import { requireAdmin } from './auth.js';
import { checkRateLimit } from './rate-limit.js';
import { adminActionLogStatement } from './admin-log.js';
import { stringValue } from './validation.js';
import {
  ncmecConfigured, ncmecSubmit, ncmecUpload, ncmecFileInfo, ncmecFinish, ncmecRetract, xmlEscape, NcmecError,
} from './ncmec-client.js';

export const NCMEC_INCIDENT_TYPE = 'Child Pornography (possession, manufacture, and distribution)';
// One attempt per report per rate-limit window: a second tap, or two admins at once, cannot open two reports at NCMEC.
const SUBMIT_RATE_LIMIT_MAX = 1;

export function ncmecSubmissionEnabled(env) {
  return env.NCMEC_SUBMISSION_ENABLED === 'true';
}

export function reportXml({ reporterEmail, incidentDateTime }) {
  return `<?xml version="1.0" encoding="UTF-8"?><report><incidentSummary><incidentType>${xmlEscape(NCMEC_INCIDENT_TYPE)}</incidentType>`
    + `<incidentDateTime>${xmlEscape(incidentDateTime)}</incidentDateTime></incidentSummary>`
    + `<reporter><reportingPerson><email>${xmlEscape(reporterEmail)}</email></reportingPerson></reporter></report>`;
}

// What the confirmation names, from the evidence row: counts only.
function evidencePlan(evidenceRow) {
  const content = evidenceRow ? JSON.parse(evidenceRow.content_json) : [];
  const keys = [];
  let notRetained = 0;
  for (const entry of content) {
    if (entry.status === 'preserved') for (const k of entry.r2Keys ?? []) keys.push(k.evidenceKey);
    else notRetained += 1;
  }
  return { keys, files: keys.length, notRetained };
}

async function loadReport(db, reportId) {
  const report = await db.prepare('SELECT * FROM ncmec_reports WHERE report_id = ?').bind(reportId).first();
  if (!report) throw new HttpError('No report with that id', 404);
  const evidence = await db.prepare('SELECT content_json FROM ncmec_evidence WHERE report_id = ?').bind(reportId).first();
  const attempts = (await db.prepare(
    'SELECT state, failed_step, error, request_id, created_at FROM ncmec_submissions WHERE report_id = ? ORDER BY created_at DESC, submission_id DESC',
  ).bind(reportId).all()).results;
  return { report, plan: evidencePlan(evidence), attempts };
}

// What each report row in the dashboard needs to draw its button and last result.
export async function submissionSummaries(db, reportIds) {
  const summaries = new Map(reportIds.map((id) => [id, { finished: false, attempts: 0, lastFailure: null }]));
  if (reportIds.length === 0) return summaries;
  const marks = reportIds.map(() => '?').join(',');
  const { results } = await db.prepare(
    `SELECT report_id, state, error, created_at FROM ncmec_submissions WHERE report_id IN (${marks}) ORDER BY created_at DESC, submission_id DESC`,
  ).bind(...reportIds).all();
  for (const row of results) {
    const s = summaries.get(row.report_id);
    s.attempts += 1;
    if (row.state === 'finished') s.finished = true;
    else if (!s.lastFailure) s.lastFailure = { error: row.error, createdAt: row.created_at };
  }
  return summaries;
}

// GET /api/ncmec-reports/:id/submission -- what the confirmation shows. Counts and ids, never content.
export async function handleNcmecSubmissionGet(request, env, reportId) {
  await requireAdmin(request, env.DB);
  const { report, plan, attempts } = await loadReport(env.DB, stringValue(reportId, 'reportId'));
  return json({
    submission: {
      reportId: report.report_id,
      reportedUserId: report.reported_user_id,
      files: plan.files,
      notRetained: plan.notRetained,
      switchedOn: ncmecSubmissionEnabled(env),
      configured: ncmecConfigured(env) && !!env.NCMEC_REPORTER_EMAIL,
      service: env.NCMEC_API_MODE === 'production' ? 'NCMEC CyberTipline' : 'NCMEC test service',
      finished: attempts.some((a) => a.state === 'finished'),
      attempts: attempts.map((a) => ({ state: a.state, failedStep: a.failed_step, error: a.error, requestId: a.request_id, createdAt: a.created_at })),
    },
  });
}

// POST /api/ncmec-reports/:id/submit { confirm: true }
export async function handleNcmecSubmit(request, env, reportId) {
  const db = env.DB;
  const admin = await requireAdmin(request, db);
  const id = stringValue(reportId, 'reportId');
  if (!ncmecSubmissionEnabled(env)) throw new HttpError('Sending reports to NCMEC is not switched on. Nothing was sent.', 409);
  if (!ncmecConfigured(env) || !env.NCMEC_REPORTER_EMAIL) {
    throw new HttpError('NCMEC details are not set up yet, so nothing was sent.', 409);
  }
  const input = await request.json().catch(() => ({}));
  if (input?.confirm !== true) throw new HttpError('This sends the report to NCMEC. Confirm it to go on.', 400);
  const { report, plan, attempts } = await loadReport(db, id);
  if (attempts.some((a) => a.state === 'finished')) throw new HttpError('That report has already been sent to NCMEC.', 409);
  await checkRateLimit(db, `ncmec-submit:${id}`, SUBMIT_RATE_LIMIT_MAX);

  const files = [];
  let ncmecReportId = null;
  let finished = false;
  let failure = null;
  const step = async (name, run) => {
    try { return await run(); } catch (error) {
      failure = { step: name, error: error instanceof NcmecError ? error.message : 'Something went wrong on our side', requestId: error?.requestId ?? null };
      throw error;
    }
  };
  try {
    ({ reportId: ncmecReportId } = await step('open', () => ncmecSubmit(env, reportXml({
      reporterEmail: env.NCMEC_REPORTER_EMAIL, incidentDateTime: report.created_at,
    }))));
    for (const key of plan.keys) {
      const entry = { ok: false };
      files.push(entry);
      const object = await step('upload', () => env.MODELS.get(key).then((o) => {
        if (!o) throw new NcmecError('A preserved file could not be read from storage');
        return o;
      }));
      const name = key.split('/').pop();
      const { fileId } = await step('upload', async () => ncmecUpload(env, ncmecReportId, await object.blob(), name));
      entry.fileId = fileId;
      await step('fileinfo', () => ncmecFileInfo(env, { reportId: ncmecReportId, fileId, originalFileName: name }));
      entry.ok = true;
    }
    await step('finish', () => ncmecFinish(env, ncmecReportId));
    finished = true;
  } catch (error) {
    if (!failure) failure = { step: 'open', error: 'Something went wrong on our side', requestId: null };
    console.error('ncmec submit failed', failure.step, error?.name);
    if (ncmecReportId) await ncmecRetract(env, ncmecReportId).catch(() => {});
  }
  files.forEach((f, i) => { f.index = i; });
  const submissionId = `ncmec-submission-${crypto.randomUUID()}`;
  await db.batch([
    db.prepare(`
      INSERT INTO ncmec_submissions
        (submission_id, report_id, state, ncmec_report_id, files_json, failed_step, error, request_id, submitted_by_admin_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      submissionId, id, finished ? 'finished' : 'failed', finished ? ncmecReportId : null, JSON.stringify(files),
      finished ? null : failure.step, finished ? null : failure.error, failure?.requestId ?? null, admin.user_id,
    ),
    adminActionLogStatement(db, admin.user_id, finished ? 'ncmec_report_submit' : 'ncmec_report_submit_failed', 'ncmec_report', id, {
      submissionId, files: plan.files, ...(finished ? {} : { failedStep: failure.step }),
    }),
  ]);
  if (!finished) {
    throw new HttpError(`The report has NOT been sent to NCMEC: ${failure.error}. Everything is still preserved and you can send it again.`, 502, { code: 'ncmec_not_sent' });
  }
  return json({ submission: { submissionId, state: 'finished', files: plan.files } }, 201);
}
