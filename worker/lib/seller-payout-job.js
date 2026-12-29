// #5910 (leaf 4): the platform pays a seller out. With the seller's connected account on a manual payout schedule (leaf 3), money stays in
// the seller's own balance until this job sends it: once a calendar month (UTC), when the balance has reached the break-even floor
// (worker/lib/provider-payout-charges.js: the balance at which higglehaven's own share on that money covers the provider's charge for
// sending it). The owner's rule, 2026-12-28: no payout is sent that costs the platform more than it earned on that money. Below the floor
// nothing is sent here; a seller who wants it sooner takes a paid payout (a later leaf).
//
// Behind SELLER_PAYOUT_SCHEDULE_ENABLED (off). It runs on the daily cron only, looks at a few sellers a run (a Worker run has a small
// limit on outside requests, and the other jobs share it), the one looked at longest ago first, so every seller is reached in turn. Built
// for today's size: past a few hundred sellers it must look at more per run or run more often.
//
// Safe to run twice and to lose an answer: one row per seller per month (unique), the payout carries that row's id in its metadata and the
// provider's idempotency key, and a row left `started` is first looked for among the account's recent payouts before another is made.
// A payout the provider accepted is looked at each day until it is paid; one that failed or was cancelled afterwards puts its run back so the seller
// is paid again (the second read of #5935). Not here yet: the two-year limit on how long a balance may sit, the paid payout (leaf 5), builder
// redemption (leaf 6).
import { stripeConfigured, stripeRequest } from '../index.js';
import { sellerPayoutScheduleEnabled } from './seller-payout-schedule.js';
import { payoutFloorCents, providerPayoutChargeCents } from './provider-payout-charges.js';
import { payoutSendable } from './payout-dispute-guard.js'; // #5921 leaf 5

export const SELLERS_LOOKED_AT_PER_RUN = 5;
export const PAYOUTS_CONFIRMED_PER_RUN = 5;
const BAD_PAYOUT_STATUSES = new Set(['failed', 'canceled']);

export const payoutMonth = (now = Date.now()) => new Date(now).toISOString().slice(0, 7);
export const payoutRunId = (sellerId, month) => `payout-${sellerId}-${month}`;

// The USD balance the seller could be paid right now, in cents, or null when it cannot be read.
export async function readAvailableCents(env, stripeAccountId) {
  try {
    const balance = await stripeRequest(env, 'GET', 'balance', undefined, undefined, stripeAccountId);
    const usd = (balance?.available || []).find((entry) => entry.currency === 'usd');
    return usd && Number.isInteger(usd.amount) ? usd.amount : 0;
  } catch (error) {
    console.error('seller payout: balance not read', stripeAccountId, error?.message);
    return null;
  }
}

async function markRunFailed(db, runId, why) {
  await db.prepare(`UPDATE seller_payout_runs SET state = 'failed', last_error = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE run_id = ?`).bind(String(why).slice(0, 200), runId).run();
}

// Looks at a few payouts the provider accepted and not yet seen paid. Paid: confirmed. Failed or cancelled: the run goes back to `failed`, and the
// seller's next look pays again under a new key. A payout still on its way is looked at again tomorrow.
export async function confirmSentPayouts(env, db) {
  const { results } = await db.prepare(`SELECT run_id, stripe_account_id, stripe_payout_id FROM seller_payout_runs
    WHERE state = 'sent' AND paid_confirmed_at IS NULL AND stripe_payout_id IS NOT NULL ORDER BY updated_at, run_id LIMIT ${PAYOUTS_CONFIRMED_PER_RUN}`).all();
  let reopened = 0;
  for (const run of results) {
    let payout;
    try {
      payout = await stripeRequest(env, 'GET', `payouts/${encodeURIComponent(run.stripe_payout_id)}`, undefined, undefined, run.stripe_account_id);
    } catch (error) {
      console.error('seller payout: status not read', run.run_id, error?.message);
      continue;
    }
    if (payout?.status === 'paid') {
      await db.prepare(`UPDATE seller_payout_runs SET paid_confirmed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE run_id = ?`).bind(run.run_id).run();
    } else if (BAD_PAYOUT_STATUSES.has(payout?.status)) {
      await markRunFailed(db, run.run_id, `the payout ${run.stripe_payout_id} ${payout.status} after it was accepted`);
      reopened += 1;
    } else {
      await db.prepare(`UPDATE seller_payout_runs SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE run_id = ?`).bind(run.run_id).run(); // still on its way: later in the order tomorrow
    }
  }
  return reopened;
}

// Sends the payout for one run row (state started or failed), once. Returns 'sent', 'failed' or 'unknown' (the answer was lost: asked again later).
export async function sendPayout(env, db, run, resumed) {
  // A payout the provider made earlier whose answer never reached us is found by the run id in its metadata, and not made again.
  if (resumed) {
    try {
      const recent = await stripeRequest(env, 'GET', 'payouts?limit=10', undefined, undefined, run.stripe_account_id);
      const ours = (recent?.data || []).filter((p) => p?.metadata?.run_id === run.run_id && p?.metadata?.attempt === String(run.attempts));
      const made = ours.find((p) => !BAD_PAYOUT_STATUSES.has(p.status));
      if (!made && ours.length) {
        // The only payout this run made has failed or been cancelled: it is a refusal, and the next look pays again under a new key
        // (a POST under the old key would only be answered with that same failed payout).
        await markRunFailed(db, run.run_id, `the payout ${ours[0].id} ${ours[0].status}`);
        return 'failed';
      }
      if (made) {
        await db.prepare(`UPDATE seller_payout_runs SET state = 'sent', stripe_payout_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE run_id = ?`).bind(made.id, run.run_id).run();
        return 'sent';
      }
    } catch (error) {
      console.error('seller payout: recent payouts not read', run.run_id, error?.message);
      return 'unknown';
    }
  }
  try {
    const payout = await stripeRequest(
      env, 'POST', 'payouts',
      { amount: run.amount_cents, currency: 'usd', metadata: { run_id: run.run_id, attempt: String(run.attempts) } },
      run.attempts > 1 ? `seller-payout:${run.run_id}:${run.attempts}` : `seller-payout:${run.run_id}`, run.stripe_account_id,
    );
    if (BAD_PAYOUT_STATUSES.has(payout.status)) {
      await markRunFailed(db, run.run_id, `the payout ${payout.id} ${payout.status}`);
      return 'failed';
    }
    await db.prepare(`UPDATE seller_payout_runs SET state = 'sent', stripe_payout_id = ?, last_error = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE run_id = ?`).bind(payout.id, run.run_id).run();
    return 'sent';
  } catch (error) {
    // A refusal from the provider is definite (nothing was sent); anything else (a timeout, a 5xx) may have been, so it stays `started`.
    const refused = Number(error?.providerStatus) >= 400 && Number(error?.providerStatus) < 500 && Number(error?.providerStatus) !== 409 && Number(error?.providerStatus) !== 429;
    await db.prepare(`UPDATE seller_payout_runs SET state = ?, last_error = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE run_id = ?`)
      .bind(refused ? 'failed' : 'started', String(error?.message || 'payout failed').slice(0, 200), run.run_id).run();
    console.error('seller payout: not sent', run.run_id, error?.message);
    return refused ? 'failed' : 'unknown';
  }
}

// Looks at a few sellers and pays the ones due. Returns { looked, paid } for the log.
export async function sweepSellerPayouts(env, now = Date.now()) {
  const result = { looked: 0, paid: 0 };
  if (!env.DB || !sellerPayoutScheduleEnabled(env) || !stripeConfigured(env)) return result;
  const db = env.DB;
  const month = payoutMonth(now);
  const floorCents = payoutFloorCents();
  await confirmSentPayouts(env, db); // a payout that failed after it was accepted puts its run back to `failed` before sellers are chosen below
  const { results: sellers } = await db.prepare(`
    SELECT s.seller_id, s.user_id, s.stripe_account_id
    FROM sellers s
    LEFT JOIN seller_payout_checks c ON c.seller_id = s.seller_id
    WHERE s.stripe_account_id IS NOT NULL AND s.stripe_onboarding_status = 'complete'
      AND NOT EXISTS (SELECT 1 FROM closed_sellers x WHERE x.seller_id = s.seller_id)
      AND NOT EXISTS (SELECT 1 FROM account_suspensions a WHERE a.user_id = s.user_id AND a.lifted_at IS NULL AND a.escalated_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM seller_payout_runs r WHERE r.seller_id = s.seller_id AND r.month = ?1 AND r.kind = 'free' AND r.state = 'sent')
      AND NOT EXISTS (SELECT 1 FROM seller_payout_runs r WHERE r.seller_id = s.seller_id AND r.month = ?1 AND r.kind = 'paid' AND r.state = 'started') -- a paid payout is in the middle of being taken (leaf 5)
    ORDER BY COALESCE(c.last_checked_at, '') ASC, s.seller_id
    LIMIT ${SELLERS_LOOKED_AT_PER_RUN}
  `).bind(month).all();
  const stamp = new Date(now).toISOString();
  for (const seller of sellers) {
    result.looked += 1;
    // Stamped before anything else, so a seller whose lookup keeps failing goes to the back of the line and cannot fill the five slots for ever.
    await db.prepare(`INSERT INTO seller_payout_checks (seller_id, last_checked_at) VALUES (?1, ?2) ON CONFLICT(seller_id) DO UPDATE SET last_checked_at = ?2`).bind(seller.seller_id, stamp).run();
    const runId = payoutRunId(seller.seller_id, month);
    let run = await db.prepare(`SELECT * FROM seller_payout_runs WHERE run_id = ?`).bind(runId).first();
    let resumed = false;
    if (run && run.state === 'started') {
      // A try whose answer was lost: the same attempt, amount and key, after a look for the payout it may have made.
      resumed = true;
    } else {
      // No payout yet this month, or the provider refused the last one (nothing was sent): look at the balance as it stands now.
      const available = await readAvailableCents(env, seller.stripe_account_id);
      await db.prepare(`UPDATE seller_payout_checks SET last_available_cents = ? WHERE seller_id = ?`).bind(available, seller.seller_id).run();
      if (available === null) continue;
      // #5921 leaf 5: what a payout may send is the balance less the seller's card sales still inside the dispute window, and at most the new-seller cap
      // (the whole balance, unchanged, while DISPUTE_COST_TO_SELLER_ENABLED is off). The floor and the charge are worked out on that figure.
      const { sendableCents } = await payoutSendable(env, db, seller.seller_id, available, now);
      if (sendableCents < floorCents) continue;
      const chargeCents = providerPayoutChargeCents(sendableCents, { firstThisMonth: true });
      if (!run) {
        await db.prepare(`INSERT OR IGNORE INTO seller_payout_runs (run_id, seller_id, stripe_account_id, month, kind, amount_cents, provider_charge_cents, state)
          VALUES (?1, ?2, ?3, ?4, 'free', ?5, ?6, 'started')`).bind(runId, seller.seller_id, seller.stripe_account_id, month, sendableCents, chargeCents).run();
      } else if (run.state === 'failed') {
        await db.prepare(`UPDATE seller_payout_runs SET state = 'started', amount_cents = ?, provider_charge_cents = ?, attempts = attempts + 1 WHERE run_id = ? AND state = 'failed'`)
          .bind(sendableCents, chargeCents, runId).run();
      }
      run = await db.prepare(`SELECT * FROM seller_payout_runs WHERE run_id = ?`).bind(runId).first();
      if (!run || run.state !== 'started') continue;
    }
    if (await sendPayout(env, db, run, resumed) === 'sent') result.paid += 1;
  }
  return result;
}
