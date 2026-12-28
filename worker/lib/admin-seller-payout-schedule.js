// #5910: the owner's own tap that puts EXISTING seller accounts on the provider's manual payout schedule (new accounts are put on it when they are
// created, worker/lib/seller-payout-schedule.js). Full admin only: a look-only admin is refused by requireAdmin like every other write. Refused
// while SELLER_PAYOUT_SCHEDULE_ENABLED is off, because a manual schedule with no payout job pays nobody and the switch is the owner's yes.
//
// Built for today's size ("An admin tool is built for today's size, and says when that stops being true"): the panel asks for a count first
// (dryRun), the owner confirms it, then the panel walks the sellers a few at a time (offset/limit) so one request stays well inside a Worker's
// subrequest allowance. Setting the same schedule again is harmless, so a repeat tap is idempotent. At a few thousand sellers this wants a stored
// "done" marker per account instead of a walk; revisit it then.
import { json, HttpError } from './http.js';
import { requireAdmin } from './auth.js';
import { readJson } from './validation.js';
import { adminActionLogStatement } from './admin-log.js';
import { sellerPayoutScheduleEnabled, setManualPayoutSchedule } from './seller-payout-schedule.js';
import { stripeConfigured } from '../index.js';

export const SCHEDULE_TOOL_BATCH = 10;

const WITH_ACCOUNT = "stripe_account_id IS NOT NULL AND stripe_account_id LIKE 'acct_%'";

export async function handleAdminSellerPayoutSchedule(request, db, env) {
  const admin = await requireAdmin(request, db);
  const body = await readJson(request);
  if (!sellerPayoutScheduleEnabled(env)) {
    throw new HttpError('Manual payout schedules are switched off, so nothing was changed.', 409);
  }
  const total = (await db.prepare(`SELECT COUNT(*) AS n FROM sellers WHERE ${WITH_ACCOUNT}`).first())?.n || 0;
  if (body?.dryRun === true) return json({ total, batch: SCHEDULE_TOOL_BATCH });
  if (!stripeConfigured(env)) throw new HttpError('Payments are not configured here, so nothing was changed.', 409);

  const offset = Number.isInteger(body?.offset) && body.offset >= 0 ? body.offset : 0;
  const { results } = await db.prepare(
    `SELECT seller_id, stripe_account_id FROM sellers WHERE ${WITH_ACCOUNT} ORDER BY seller_id LIMIT ? OFFSET ?`,
  ).bind(SCHEDULE_TOOL_BATCH, offset).all();

  const attempt = crypto.randomUUID();
  let applied = 0;
  const failed = [];
  for (const row of results) {
    if (await setManualPayoutSchedule(env, row.stripe_account_id, attempt)) applied += 1;
    else failed.push(row.seller_id);
  }
  const next = offset + results.length;
  if (results.length > 0) {
    await adminActionLogStatement(
      db, admin.user_id, 'set_manual_payout_schedule', 'sellers', `offset-${offset}`,
      { applied, failed: failed.length, failedSellerIds: failed },
    ).run();
  }
  return json({ total, applied, failed, next, done: next >= total || results.length === 0 });
}
