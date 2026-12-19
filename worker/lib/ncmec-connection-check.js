// #5427 (leaf D of #3042), first slice: an admin's one tap that asks NCMEC's TEST service whether it is reachable and the credentials
// the owner entered as Worker secrets are accepted. Answers only ok / not ok, NCMEC's response code, HTTP status and Request-ID (what
// NCMEC support asks for); never a credential, header or response body. Refused outright when NCMEC_API_MODE is "production", so a check
// can never touch the live CyberTipline. It opens no report and sends nothing about anyone; the full run (open, upload a harmless file,
// fileinfo, retract) is the next slice. POST rather than GET so a look-only admin, who may not act, cannot make the Worker call out.
import { json, HttpError } from './http.js';
import { requireAdmin } from './auth.js';
import { checkRateLimit } from './rate-limit.js';
import { adminActionLogStatement } from './admin-log.js';
import { ncmecConfigured, ncmecStatus, NcmecError } from './ncmec-client.js';

const CHECK_RATE_LIMIT_MAX = 6;

// POST /api/ncmec-reports/connection-check
export async function handleNcmecConnectionCheck(request, env) {
  const db = env.DB;
  const admin = await requireAdmin(request, db);
  if (env.NCMEC_API_MODE === 'production') {
    throw new HttpError('This check runs only against NCMEC\'s test service, and the details are set for the live service. Nothing was sent.', 409);
  }
  if (!ncmecConfigured(env)) throw new HttpError('NCMEC details are not set up yet, so nothing was sent.', 409);
  await checkRateLimit(db, 'ncmec-connection-check', CHECK_RATE_LIMIT_MAX);

  let check;
  try {
    const { requestId } = await ncmecStatus(env);
    check = { ok: true, code: 0, httpStatus: 200, requestId };
  } catch (error) {
    if (!(error instanceof NcmecError)) throw error;
    check = { ok: false, code: error.ncmecCode, httpStatus: error.httpStatus, requestId: error.requestId, message: error.message };
  }
  await adminActionLogStatement(db, admin.user_id, 'ncmec_connection_check', 'ncmec_service', 'test', {
    ok: check.ok, code: check.code, httpStatus: check.httpStatus, requestId: check.requestId,
  }).run();
  return json({ check: { ...check, service: 'NCMEC test service' } });
}
