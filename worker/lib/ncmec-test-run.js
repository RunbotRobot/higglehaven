// #5427 (leaf D of #3042), slice 3: one admin tap that walks the whole submission against NCMEC's TEST service with a harmless file of
// our own: open a report, upload a fixed 1x1 picture, send its details, and RETRACT. It never finishes the report and never touches
// any person's content: the file is a constant in this module, not an upload and not read from storage. Refused outright when
// NCMEC_API_MODE is "production" (the same exact comparison ncmecBaseUrl makes, so the two cannot disagree), and this module does
// not import the finish call at all, so a run cannot finish a report even by mistake. The answer is one line per step (ok or not ok,
// NCMEC's code, Request-ID): never a credential, header, response body or NCMEC's own report id.
import { json, HttpError } from './http.js';
import { requireAdmin } from './auth.js';
import { checkRateLimit } from './rate-limit.js';
import { adminActionLogStatement } from './admin-log.js';
import { ncmecConfigured, ncmecSubmit, ncmecUpload, ncmecFileInfo, ncmecRetract, NcmecError } from './ncmec-client.js';
import { reportXml } from './ncmec-submission.js';

const TEST_RUN_RATE_LIMIT_MAX = 3;
// A 1x1 transparent PNG: nothing about anyone, nothing that could be mistaken for material.
const HARMLESS_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const HARMLESS_FILE_NAME = 'higglehaven-test-pixel.png';

function harmlessFile() {
  const bytes = Uint8Array.from(atob(HARMLESS_PNG_BASE64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: 'image/png' });
}

// POST /api/ncmec-reports/test-run
export async function handleNcmecTestRun(request, env) {
  const db = env.DB;
  const admin = await requireAdmin(request, db);
  if (env.NCMEC_API_MODE === 'production') {
    throw new HttpError('This run is only for NCMEC\'s test service, and the details are set for the live service. Nothing was sent.', 409);
  }
  if (!ncmecConfigured(env) || !env.NCMEC_REPORTER_EMAIL) {
    throw new HttpError('NCMEC details are not set up yet, so nothing was sent.', 409);
  }
  await checkRateLimit(db, 'ncmec-test-run', TEST_RUN_RATE_LIMIT_MAX);

  const steps = [];
  const record = (step, result) => steps.push({ step, ...result });
  const attempt = async (step, run) => {
    try {
      const out = await run();
      record(step, { ok: true, code: 0, requestId: out?.requestId ?? null });
      return out;
    } catch (error) {
      if (!(error instanceof NcmecError)) throw error;
      record(step, { ok: false, code: error.ncmecCode, httpStatus: error.httpStatus, requestId: error.requestId, message: error.message });
      return null;
    }
  };

  let reportId = null;
  const opened = await attempt('open', () => ncmecSubmit(env, reportXml({ reporterEmail: env.NCMEC_REPORTER_EMAIL, incidentDateTime: new Date().toISOString() })));
  if (opened) {
    reportId = opened.reportId;
    // Always taken down again, whatever the middle steps did, even one that throws something other than a refusal: a test report is
    // never left open, and never finished.
    try {
      const uploaded = await attempt('upload', () => ncmecUpload(env, reportId, harmlessFile(), HARMLESS_FILE_NAME));
      if (uploaded) await attempt('fileinfo', () => ncmecFileInfo(env, { reportId, fileId: uploaded.fileId, originalFileName: HARMLESS_FILE_NAME }));
    } finally {
      await attempt('retract', () => ncmecRetract(env, reportId)).catch(() => {});
    }
  }
  const ok = steps.length === 4 && steps.every((s) => s.ok);
  await adminActionLogStatement(db, admin.user_id, 'ncmec_test_run', 'ncmec_service', 'test', {
    ok, steps: steps.map(({ step, ok: stepOk, code, requestId }) => ({ step, ok: stepOk, code, requestId })),
  }).run();
  return json({ run: { ok, service: 'NCMEC test service', steps } });
}
