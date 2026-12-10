// #5228: the payout row follows Stripe without the seller doing anything. The webhooks that normally move a row
// (account.updated; the v2 thin events) depend on the Stripe Dashboard destination subscribing to them, which a session
// cannot read, and a missed one left the owner's row "action needed" after Stripe showed the account complete (their
// products stayed "not on sale yet" and the "your products are on sale" notice never fired until they reopened Payouts).
// So the existing cron (worker/index.js scheduled(), every ten minutes) re-reads Stripe for accounts we hold as not
// complete, through the same refreshStoredStripeStatus the Payouts leaf and the webhooks use (same ordering floor, same
// notices). Idempotent: a row already up to date changes nothing and says nothing.
//
// Built for today's size: at most SWEEP_BATCH accounts per run, the one read longest ago first, none read in the last
// STATUS_REREAD_AFTER_MS. That is a Stripe GET each, so with N unfinished accounts every one is re-read about every
// N / SWEEP_BATCH runs (ten minutes each) once N passes SWEEP_BATCH * 3. Past a few hundred unfinished accounts, age the
// cadence by how long an account has sat unfinished instead.
import { refreshStoredStripeStatus } from './seller-profile.js';
import { stripeConfigured } from '../index.js';

export const STATUS_REREAD_AFTER_MS = 30 * 60 * 1000;
const SWEEP_BATCH = 5;

const TABLES = [['sellers', 'seller_id'], ['builders', 'builder_id']];

export async function sweepStripeAccountStatus(env, nowMs = Date.now()) {
  if (!stripeConfigured(env)) return { refreshed: 0, failed: 0 };
  const db = env.DB;
  const cutoff = new Date(nowMs - STATUS_REREAD_AFTER_MS).toISOString();
  let refreshed = 0;
  let failed = 0;
  for (const [table, idColumn] of TABLES) {
    const { results } = await db.prepare(`
      SELECT * FROM ${table}
      WHERE stripe_account_id IS NOT NULL AND coalesce(stripe_onboarding_status, '') != 'complete'
        AND coalesce(stripe_updated_at, '') < ?
      ORDER BY coalesce(stripe_updated_at, '') LIMIT ?
    `).bind(cutoff, SWEEP_BATCH).all();
    for (const row of results) {
      try {
        await refreshStoredStripeStatus(env, db, table, idColumn, row);
        refreshed += 1;
      } catch (error) {
        // One account Stripe cannot answer for must not stop the rest; the next run tries it again.
        failed += 1;
        console.error('sweepStripeAccountStatus failed', row.stripe_account_id, error);
      }
    }
  }
  return { refreshed, failed };
}
