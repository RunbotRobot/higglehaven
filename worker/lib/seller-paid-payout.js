// #5910 (leaf 5): the paid payout, "take it now". A seller whose balance is below the free-payout floor (or who has had this month's free
// payout) may ask for a payout sooner, for the PAYMENT PROVIDER's charge, named as the provider's and shown in dollars before they confirm
// (worker/lib/provider-payout-charges.js, the one function the floor is also read from). higglehaven adds nothing to it.
//
// The money is in the seller's own connected balance, so the platform cannot deduct the charge from the payout. It takes the charge first by
// reversing part of the seller's own earlier Transfers (newest first; the provider does not charge for a reversal), then sends the rest. The
// run is recorded in seller_payout_runs (kind 'paid', one a month per seller), and `fee_taken_cents` says how much of the charge has been taken
// already: a retry after a failure takes only what is left, and a reversal carries the run id so one that landed is found and never made twice.
// Before anything is reversed, the Transfers' unreversed total is checked to cover the whole charge, so a seller is never charged and not paid
// for want of a Transfer to take it from.
//
// Behind SELLER_PAYOUT_SCHEDULE_ENABLED (off). The refusal sentences are ours; a provider's words never reach a person.
import { HttpError } from './http.js';
import { stripeConfigured, stripeRequest } from '../index.js';
import { sellerPayoutScheduleEnabled } from './seller-payout-schedule.js';
import { providerPayoutChargeCents } from './provider-payout-charges.js';
import { payoutMonth, readAvailableCents, sendPayout } from './seller-payout-job.js';
import { PHYSICAL_GOOD_HOLD_DAYS } from './seller-payouts-tax.js';
import { payoutSendable, DISPUTE_PAYOUT_DELAY_DAYS, NEW_SELLER_PAYOUT_CAP_CENTS, NEW_SELLER_DAYS } from './payout-dispute-guard.js'; // #5921 leaf 5

export const MIN_SENT_CENTS = 100; // a payout smaller than a dollar is not worth the charge to the seller
const TRANSFERS_LOOKED_AT = 10;
const isProviderRefusal = (err) => err instanceof HttpError && [400, 402, 404].includes(err.providerStatus);

export const paidRunId = (sellerId, month) => `payout-${sellerId}-${month}-paid`;
const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

// What a paid payout would cost this seller right now, or why it cannot be taken. Reads the balance from the provider.
export async function paidPayoutQuote(env, db, seller, now = Date.now()) {
  if (!sellerPayoutScheduleEnabled(env) || !stripeConfigured(env)) return { available: false, reason: 'Payouts on request are not open yet.' };
  if (!seller.stripe_account_id || seller.stripe_onboarding_status !== 'complete') return { available: false, reason: 'Finish setting up payouts first.' };
  const closed = await db.prepare('SELECT 1 AS x FROM closed_sellers WHERE seller_id = ?').bind(seller.seller_id).first();
  const suspended = await db.prepare('SELECT 1 AS x FROM account_suspensions WHERE user_id = ? AND lifted_at IS NULL AND escalated_at IS NULL').bind(seller.user_id).first();
  if (closed || suspended) return { available: false, reason: 'Payouts are paused for this account.' };
  const month = payoutMonth(now);
  const taken = await db.prepare(`SELECT state FROM seller_payout_runs WHERE seller_id = ? AND month = ? AND kind = 'paid' AND state = 'sent'`).bind(seller.seller_id, month).first();
  if (taken) return { available: false, reason: 'You have already taken a payout on request this month. The next one can be taken next month.' };
  const busy = await db.prepare(`SELECT 1 AS x FROM seller_payout_runs WHERE seller_id = ? AND month = ? AND state = 'started' AND kind = 'free'`).bind(seller.seller_id, month).first();
  if (busy) return { available: false, reason: 'A payout is on its way to you now. Check back in a few minutes.' };
  const balanceCents = await readAvailableCents(env, seller.stripe_account_id);
  if (balanceCents === null) return { available: false, reason: 'We could not read your balance just now. Try again in a moment.' };
  // #5921 leaf 5: what may be sent is the balance less the card sales still inside the dispute window, and at most the new-seller cap (the whole balance, while the
  // dispute cost is off). Everything below is worked out on that figure, so the charge taken from earlier Transfers never eats into what is held.
  const guard = await payoutSendable(env, db, seller.seller_id, balanceCents, now);
  const availableCents = guard.sendableCents;
  // A run that stopped part-way (some of its charge taken, or its answer lost) is carried over, in whatever month it began, until it is finished.
  const carried = await db.prepare(`SELECT * FROM seller_payout_runs WHERE seller_id = ? AND kind = 'paid' AND state IN ('started', 'failed') AND (fee_taken_cents > 0 OR state = 'started')
    ORDER BY created_at DESC LIMIT 1`).bind(seller.seller_id).first();
  const thisMonthRow = carried || await db.prepare(`SELECT * FROM seller_payout_runs WHERE run_id = ?`).bind(paidRunId(seller.seller_id, month)).first();
  const earlier = thisMonthRow;
  const keepsCharge = !!carried; // a failed run with nothing taken is worked out afresh
  // The $2 for the month's first payout to an account is charged once: a payout of any kind to this connected account counts, a builder's redemption
  // to the same account included (second read of #5965).
  const sentThisMonth = await db.prepare(`SELECT 1 AS x FROM seller_payout_runs WHERE stripe_account_id = ? AND month = ? AND state = 'sent'`).bind(seller.stripe_account_id, month).first()
    || await db.prepare(`SELECT 1 AS x FROM higgles_redemptions WHERE destination_account_id = ? AND substr(created_at, 1, 7) = ? LIMIT 1`).bind(seller.stripe_account_id, month).first();
  // The charge is worked out on the whole balance, a hair above what it will be on what is sent, so the platform never ends up short.
  const chargeCents = keepsCharge ? carried.provider_charge_cents : providerPayoutChargeCents(availableCents, { firstThisMonth: !sentThisMonth });
  const sendCents = availableCents - (chargeCents - (keepsCharge ? carried.fee_taken_cents : 0));
  // #6011: what the guard leaves in the balance is said in dollars and days whenever it leaves anything, in the refusal and in the quote alike.
  const heldNote = payoutHeldNote(balanceCents, guard);
  if (sendCents < MIN_SENT_CENTS) {
    return { available: false, availableCents, chargeCents, reason: `Your balance is ${dollars(balanceCents)} and the payment provider's charge for a payout is ${dollars(chargeCents)}, so there would be too little left to send.${heldNote ? ` ${heldNote}` : ''}` };
  }
  return { available: true, availableCents, chargeCents, sendCents, month, earlier, keepsCharge, heldCents: guard.heldCents, cappedCents: guard.cappedCents, balanceCents, heldNote };
}

// #6011: what a payout leaves in the seller's balance and why, in dollars and days, or '' when it leaves nothing (always '' while the dispute cost is
// off: the guard then holds nothing). `guard` is payoutSendable's answer. One function, so the refusal for a balance too small to send and the quote
// that can be taken say the same words, and the days and dollars are the guard's own constants ("A message that limits or refuses an action states
// the limit and when it lifts").
export function payoutHeldNote(balanceCents, guard) {
  const delivery = guard?.deliveryHeldCents > 0; // #6006: a physical order not yet delivered
  const held = guard?.disputeHeldCents > 0 || (guard?.heldCents > 0 && guard?.deliveryHeldCents === undefined);
  const capped = guard?.cappedCents > 0;
  if (!delivery && !held && !capped) return '';
  const why = [
    delivery ? `money for a physical order is held until the buyer confirms delivery, or ${PHYSICAL_GOOD_HOLD_DAYS} days after you mark it shipped` : '',
    held ? `the money from card sales is held for ${DISPUTE_PAYOUT_DELAY_DAYS} days in case of a dispute` : '',
    capped ? `a payout is at most ${dollars(NEW_SELLER_PAYOUT_CAP_CENTS)} while your first sale is under ${NEW_SELLER_DAYS} days old` : '',
  ].filter(Boolean).join(', and ');
  return `Of your balance of ${dollars(balanceCents)}, ${dollars(guard.sendableCents)} can be taken now: ${why}.`;
}

// Whether a planned reversal has landed on its Transfer (found by the run id it carries).
// Each planned reversal has its own number (`n`), carried in its metadata and its key, so two entries on one Transfer for the same amount are two.
async function reversalLanded(env, entry, runId) {
  const reversals = await stripeRequest(env, 'GET', `transfers/${encodeURIComponent(entry.id)}/reversals?limit=100`);
  return (reversals?.data || []).some((r) => r?.metadata?.payoutRun === runId && r?.metadata?.payoutEntry === String(entry.n) && Number(r.amount) === entry.amount);
}

// Takes the run's charge from the seller's newest Transfers, by a plan that is fixed and stored before anything is reversed. Returns
// { ok, takenCents }. When a reversal is refused the plan is cut back to what landed, so a later try plans the rest afresh.
async function takeCharge(env, db, seller, run) {
  let plan = run.fee_plan_json ? JSON.parse(run.fee_plan_json) : [];
  // Saved only if the stored plan is still the one this try started from, so two different plans can never be written in turn.
  let stored = run.fee_plan_json || null;
  const save = async (entries) => {
    const next = JSON.stringify(entries);
    const changed = await db.prepare(`UPDATE seller_payout_runs SET fee_plan_json = ?1 WHERE run_id = ?2 AND COALESCE(fee_plan_json, '') = ?3`).bind(next, run.run_id, stored || '').run();
    if (changed.meta.changes !== 1) throw new HttpError('Your payout is already being taken. Check back in a minute.', 409);
    stored = next;
  };
  const execute = async (entries) => {
    const landed = [];
    for (const entry of entries) {
      if (!(await reversalLanded(env, entry, run.run_id))) {
        try {
          await stripeRequest(env, 'POST', `transfers/${encodeURIComponent(entry.id)}/reversals`, { amount: entry.amount, metadata: { payoutRun: run.run_id, payoutEntry: String(entry.n) } }, `payout-fee:${run.run_id}:${entry.n}:${entry.id}:${entry.amount}`);
        } catch (err) {
          if (!isProviderRefusal(err)) throw err;
          console.error('paid payout: the charge could not be taken from a Transfer', run.run_id, err.message);
          return { landed, refused: true };
        }
      }
      landed.push(entry);
    }
    return { landed, refused: false };
  };
  const total = (entries) => entries.reduce((sum, e) => sum + e.amount, 0);
  const record = (entries) => db.prepare('UPDATE seller_payout_runs SET fee_taken_cents = ? WHERE run_id = ?').bind(total(entries), run.run_id).run();

  let done = await execute(plan);
  if (done.refused) { await save(done.landed); await record(done.landed); return { ok: false, takenCents: total(done.landed) }; }
  let need = run.provider_charge_cents - total(done.landed);
  if (need > 0) {
    const { results } = await db.prepare(`
      SELECT DISTINCT stripe_transfer_id FROM purchases
      WHERE seller_id = ? AND stripe_transfer_id IS NOT NULL ORDER BY created_at DESC LIMIT ${TRANSFERS_LOOKED_AT}
    `).bind(seller.seller_id).all();
    const more = [];
    let held = 0;
    for (const row of results) {
      // A Transfer the provider does not know (a bad id on an old row) holds nothing to take from; it must not stop the seller's payout. Found by the walk (#5910).
      const transfer = await stripeRequest(env, 'GET', `transfers/${encodeURIComponent(row.stripe_transfer_id)}`).catch((err) => {
        if (err instanceof HttpError && err.providerStatus === 404) return null;
        throw err;
      });
      const remaining = Number.isFinite(transfer?.amount) ? transfer.amount - (Number(transfer.amount_reversed) || 0) : 0;
      if (remaining > 0) { more.push({ id: row.stripe_transfer_id, remaining }); held += remaining; }
    }
    if (held < need) { await record(done.landed); return { ok: false, takenCents: total(done.landed) }; } // checked before anything more is taken
    const extra = [];
    let nextN = done.landed.reduce((max, e) => Math.max(max, e.n), 0) + 1;
    for (const t of more) {
      if (need <= 0) break;
      const amount = Math.min(need, t.remaining);
      extra.push({ id: t.id, amount, n: nextN++ });
      need -= amount;
    }
    plan = [...done.landed, ...extra];
    await save(plan); // stored before the first new reversal is made
    done = await execute(extra);
    if (done.refused) { const kept = [...plan.slice(0, plan.length - extra.length), ...done.landed]; await save(kept); await record(kept); return { ok: false, takenCents: total(kept) }; }
    await record(plan);
    return { ok: true, takenCents: total(plan) };
  }
  await record(done.landed);
  return { ok: true, takenCents: total(done.landed) };
}

// The seller confirmed `expectedChargeCents`. Returns { sentCents, chargeCents } or throws an HttpError with a sentence for the seller.
export async function takePaidPayout(env, db, seller, expectedChargeCents, now = Date.now()) {
  const quote = await paidPayoutQuote(env, db, seller, now);
  if (!quote.available) throw new HttpError(quote.reason, 409);
  if (!Number.isInteger(expectedChargeCents) || expectedChargeCents !== quote.chargeCents) {
    throw new HttpError(`The payment provider's charge is now ${dollars(quote.chargeCents)}, not ${Number.isInteger(expectedChargeCents) ? dollars(expectedChargeCents) : 'what you saw'}. Look at it again before you confirm.`, 409);
  }
  let run = quote.earlier;
  const runId = run ? run.run_id : paidRunId(seller.seller_id, quote.month);
  const resumed = !!run && run.state === 'started';
  if (!run) {
    await db.prepare(`INSERT OR IGNORE INTO seller_payout_runs (run_id, seller_id, stripe_account_id, month, kind, amount_cents, provider_charge_cents, state)
      VALUES (?1, ?2, ?3, ?4, 'paid', ?5, ?6, 'started')`).bind(runId, seller.seller_id, seller.stripe_account_id, quote.month, quote.sendCents, quote.chargeCents).run();
  } else if (run.state === 'failed') {
    // A failed run with some of its charge already taken keeps that charge and plan; one with nothing taken is worked out afresh.
    await db.prepare(`UPDATE seller_payout_runs SET state = 'started', amount_cents = ?1, attempts = attempts + 1,
      provider_charge_cents = CASE WHEN fee_taken_cents > 0 THEN provider_charge_cents ELSE ?2 END,
      fee_plan_json = CASE WHEN fee_taken_cents > 0 THEN fee_plan_json ELSE NULL END WHERE run_id = ?3 AND state = 'failed'`).bind(quote.sendCents, quote.chargeCents, runId).run();
  }
  // A run carried over from an earlier month is this month's from now on: it counts as this month's one paid payout, and the $2 is not quoted again.
  if (run && run.month !== quote.month) {
    await db.prepare(`DELETE FROM seller_payout_runs WHERE seller_id = ? AND kind = 'paid' AND month = ? AND run_id <> ? AND state = 'failed' AND fee_taken_cents = 0`).bind(seller.seller_id, quote.month, runId).run();
    await db.prepare(`UPDATE seller_payout_runs SET month = ? WHERE run_id = ?`).bind(quote.month, runId).run();
  }
  // One request at a time works on a run: a double tap, or the same request twice, gets a plain refusal instead of a second set of reversals.
  const lockNow = new Date().toISOString();
  const claimed = await db.prepare('UPDATE seller_payout_runs SET locked_at = ? WHERE run_id = ? AND (locked_at IS NULL OR locked_at < ?)')
    .bind(lockNow, runId, new Date(Date.now() - 120000).toISOString()).run();
  if (claimed.meta.changes !== 1) throw new HttpError('Your payout is already being taken. Check back in a minute.', 409);
  try {
    run = await db.prepare('SELECT * FROM seller_payout_runs WHERE run_id = ?').bind(runId).first();
    if (!run || run.state !== 'started') throw new HttpError('This payout could not be started. Try again in a moment.', 409);
    const charged = await takeCharge(env, db, seller, run);
    if (!charged.ok) {
      await db.prepare(`UPDATE seller_payout_runs SET state = 'failed', last_error = 'the charge could not be taken from earlier Transfers', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE run_id = ?`).bind(runId).run();
      throw new HttpError(charged.takenCents > 0
        ? `We took ${dollars(charged.takenCents)} of the payment provider's charge from your earnings but could not take the rest just now, so nothing was sent yet. Nothing more is taken until you try again; the ${dollars(charged.takenCents)} already taken counts towards your payout.`
        : 'We could not take the payout charge from your earnings just now, so nothing was sent and nothing was taken. Try again later.', 409);
    }
    run = await db.prepare('SELECT * FROM seller_payout_runs WHERE run_id = ?').bind(runId).first();
    const outcome = await sendPayout(env, db, run, resumed);
    if (outcome !== 'sent') {
      throw new HttpError('Your payout was not sent just now. The charge is already set aside, so nothing more will be taken; try again in a moment.', 409);
    }
    return { sentCents: run.amount_cents, chargeCents: run.provider_charge_cents };
  } catch (err) {
    // Our own refusals (an HttpError with no provider status) are sentences for the seller; anything else is the provider's or an internal one, and is not.
    if (err instanceof HttpError && err.providerStatus === undefined) throw err;
    console.error('paid payout: stopped by an error', runId, err?.message);
    throw new HttpError('We could not reach the payment provider just now. Nothing was lost; try again in a moment.', 503);
  } finally {
    await db.prepare('UPDATE seller_payout_runs SET locked_at = NULL WHERE run_id = ?').bind(runId).run();
  }
}
