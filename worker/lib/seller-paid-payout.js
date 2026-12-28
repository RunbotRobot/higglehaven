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
  const availableCents = await readAvailableCents(env, seller.stripe_account_id);
  if (availableCents === null) return { available: false, reason: 'We could not read your balance just now. Try again in a moment.' };
  // A run left over from an earlier try (the charge may already be partly taken) keeps the charge the seller confirmed.
  const earlier = await db.prepare(`SELECT * FROM seller_payout_runs WHERE run_id = ?`).bind(paidRunId(seller.seller_id, month)).first();
  const sentThisMonth = await db.prepare(`SELECT 1 AS x FROM seller_payout_runs WHERE seller_id = ? AND month = ? AND state = 'sent'`).bind(seller.seller_id, month).first();
  // The charge is worked out on the whole balance, a hair above what it will be on what is sent, so the platform never ends up short.
  const chargeCents = earlier ? earlier.provider_charge_cents : providerPayoutChargeCents(availableCents, { firstThisMonth: !sentThisMonth });
  const sendCents = availableCents - (chargeCents - (earlier ? earlier.fee_taken_cents : 0));
  if (sendCents < MIN_SENT_CENTS) {
    return { available: false, availableCents, chargeCents, reason: `Your balance is ${dollars(availableCents)} and the payment provider's charge for a payout is ${dollars(chargeCents)}, so there would be too little left to send.` };
  }
  return { available: true, availableCents, chargeCents, sendCents, month, earlier };
}

// Takes what is left of the run's charge from the seller's newest Transfers. The truth of how much was taken is the marked reversals on those
// Transfers (each carries the run id), not a counter, so a try that was cut off after a reversal landed is neither lost nor repeated.
// Returns true once the whole charge is taken, false when it could not be (nothing more is taken then).
async function takeCharge(env, db, seller, run) {
  const { results } = await db.prepare(`
    SELECT DISTINCT stripe_transfer_id FROM purchases
    WHERE seller_id = ? AND stripe_transfer_id IS NOT NULL ORDER BY created_at DESC LIMIT ${TRANSFERS_LOOKED_AT}
  `).bind(seller.seller_id).all();
  const transfers = [];
  let takenCents = 0;
  for (const row of results) {
    const id = encodeURIComponent(row.stripe_transfer_id);
    const transfer = await stripeRequest(env, 'GET', `transfers/${id}`);
    const reversals = await stripeRequest(env, 'GET', `transfers/${id}/reversals?limit=100`);
    takenCents += (reversals?.data || []).filter((r) => r?.metadata?.payoutRun === run.run_id).reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
    const remainingCents = Number.isFinite(transfer?.amount) ? transfer.amount - (Number(transfer.amount_reversed) || 0) : 0;
    if (remainingCents > 0) transfers.push({ id: row.stripe_transfer_id, remainingCents });
  }
  let need = run.provider_charge_cents - takenCents;
  const record = () => db.prepare('UPDATE seller_payout_runs SET fee_taken_cents = ? WHERE run_id = ?').bind(run.provider_charge_cents - Math.max(0, need), run.run_id).run();
  if (need > 0 && transfers.reduce((sum, t) => sum + t.remainingCents, 0) < need) return false; // checked before anything is taken
  for (const transfer of transfers) {
    if (need <= 0) break;
    const amountCents = Math.min(need, transfer.remainingCents);
    try {
      await stripeRequest(env, 'POST', `transfers/${encodeURIComponent(transfer.id)}/reversals`, { amount: amountCents, metadata: { payoutRun: run.run_id } }, `payout-fee:${run.run_id}:${transfer.id}:${amountCents}`);
    } catch (err) {
      if (!isProviderRefusal(err)) throw err;
      console.error('paid payout: the charge could not be taken from a Transfer', run.run_id, err.message);
      await record();
      return false;
    }
    need -= amountCents;
  }
  await record();
  return need <= 0;
}

// The seller confirmed `expectedChargeCents`. Returns { sentCents, chargeCents } or throws an HttpError with a sentence for the seller.
export async function takePaidPayout(env, db, seller, expectedChargeCents, now = Date.now()) {
  const quote = await paidPayoutQuote(env, db, seller, now);
  if (!quote.available) throw new HttpError(quote.reason, 409);
  if (!Number.isInteger(expectedChargeCents) || expectedChargeCents !== quote.chargeCents) {
    throw new HttpError(`The payment provider's charge is now ${dollars(quote.chargeCents)}, not ${Number.isInteger(expectedChargeCents) ? dollars(expectedChargeCents) : 'what you saw'}. Look at it again before you confirm.`, 409);
  }
  const runId = paidRunId(seller.seller_id, quote.month);
  let run = quote.earlier;
  const resumed = !!run && run.state === 'started';
  if (!run) {
    await db.prepare(`INSERT OR IGNORE INTO seller_payout_runs (run_id, seller_id, stripe_account_id, month, kind, amount_cents, provider_charge_cents, state)
      VALUES (?1, ?2, ?3, ?4, 'paid', ?5, ?6, 'started')`).bind(runId, seller.seller_id, seller.stripe_account_id, quote.month, quote.sendCents, quote.chargeCents).run();
  } else if (run.state === 'failed') {
    await db.prepare(`UPDATE seller_payout_runs SET state = 'started', amount_cents = ?, attempts = attempts + 1 WHERE run_id = ? AND state = 'failed'`).bind(quote.sendCents, runId).run();
  }
  run = await db.prepare('SELECT * FROM seller_payout_runs WHERE run_id = ?').bind(runId).first();
  if (!run || run.state !== 'started') throw new HttpError('This payout could not be started. Try again in a moment.', 409);
  if (!(await takeCharge(env, db, seller, run))) {
    await db.prepare(`UPDATE seller_payout_runs SET state = 'failed', last_error = 'the charge could not be taken from earlier Transfers', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE run_id = ?`).bind(runId).run();
    throw new HttpError('We could not take the payout charge from your earnings just now, so nothing was sent and nothing was taken. Try again later.', 409);
  }
  run = await db.prepare('SELECT * FROM seller_payout_runs WHERE run_id = ?').bind(runId).first();
  const outcome = await sendPayout(env, db, run, resumed);
  if (outcome !== 'sent') {
    throw new HttpError('Your payout was not sent just now. The charge is already set aside, so nothing more will be taken; try again in a moment.', 409);
  }
  return { sentCents: run.amount_cents, chargeCents: run.provider_charge_cents };
}
