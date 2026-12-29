// #5921 leaf 3, slice 2: collecting what a seller owes for a lost dispute's provider fee (seller_debts, migrations 0324 and 0325).
//
// A seller's money sits in their own connected balance, so the platform cannot deduct from a payout. The one lever is the one the paid payout uses
// (worker/lib/seller-paid-payout.js, takeCharge): reverse part of the seller's own earlier Transfers, newest first. The provider charges nothing for a
// reversal, and a reversal is allowed beyond the seller's balance (a seller's account has the platform carrying their losses, so the balance goes
// negative and their later sales make it up), so a debt is collected whenever a Transfer with something left in it exists.
//
// At most the debt, never the seller's whole balance. What the Transfers cannot cover stays owed and is tried again by the cron (a seller's next sale
// brings a new Transfer). The plan of reversals is stored before the first one is made and each carries the debt's key in its metadata and its
// idempotency key, so a try that stopped half way finishes the same plan and a reversal that landed is found again, never made twice.
//
// Behind DISPUTE_COST_TO_SELLER_ENABLED (off), the switch of everything in #5921: with it off nothing is collected, though a debt row that exists stays.
// What a reversal does to an order: it takes money the seller was sent for a sale, so a later refund of that sale reverses what is left of its Transfer
// (the same limit a paid payout's charge has; the seller's debt is taken from their newest Transfers first).
import { HttpError } from './http.js';
import { stripeConfigured, stripeRequest } from '../index.js';
import { disputeCostToSellerEnabled, putBackTryDue } from './dispute-recovery.js';
import { isStripeRefusal } from './seller-share-recovery.js';
import { notifySellerOfDebt, sellerDebtCollectedNotice } from './seller-debts.js'; // slice 3

const TRANSFERS_LOOKED_AT = 10;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
export const debtKey = (debt) => `${debt.dispute_id}:${debt.seller_id}`;

// Whether a planned reversal landed on its Transfer, found by the debt's key and its own number.
async function reversalLanded(env, entry, key) {
  const reversals = await stripeRequest(env, 'GET', `transfers/${encodeURIComponent(entry.id)}/reversals?limit=100`);
  return (reversals?.data || []).some((r) => r?.metadata?.debtFor === key && r?.metadata?.debtEntry === String(entry.n) && Number(r.amount) === entry.amount);
}

const totalOf = (entries) => entries.reduce((sum, e) => sum + e.amount, 0);

// Takes what it can of one open debt. Returns { collectedCents, state } as the debt stands afterwards. Throws only when the provider could not be
// reached (the cron tries again); a refusal by the provider is recorded and ends the try.
export async function collectSellerDebt(env, db, debt) {
  const key = debtKey(debt);
  let plan = debt.fee_plan_json ? JSON.parse(debt.fee_plan_json) : [];
  let stored = debt.fee_plan_json || null;
  // Saved only if the stored plan is still the one this try started from, so two tries never write different plans in turn.
  const save = async (entries) => {
    const next = JSON.stringify(entries);
    const changed = await db.prepare(
      `UPDATE seller_debts SET fee_plan_json = ?1, updated_at = ${NOW} WHERE dispute_id = ?2 AND seller_id = ?3 AND COALESCE(fee_plan_json, '') = ?4 AND state = 'open'`,
    ).bind(next, debt.dispute_id, debt.seller_id, stored || '').run();
    if (changed.meta.changes !== 1) return false;
    stored = next;
    return true;
  };
  const execute = async (entries) => {
    const landed = [];
    for (const entry of entries) {
      if (!(await reversalLanded(env, entry, key))) {
        try {
          await stripeRequest(env, 'POST', `transfers/${encodeURIComponent(entry.id)}/reversals`,
            { amount: entry.amount, metadata: { debtFor: key, debtEntry: String(entry.n) } }, `seller-debt:${key}:${entry.n}:${entry.id}:${entry.amount}`);
        } catch (err) {
          if (!isStripeRefusal(err)) throw err;
          console.error('seller debt: a reversal was refused', key, err.message);
          return { landed, refused: true };
        }
      }
      landed.push(entry);
    }
    return { landed, refused: false };
  };
  // What has landed is recorded as collected, never more than the fee, and the debt closes when the whole fee is in.
  const record = async (entries, error = null) => {
    const collected = Math.min(totalOf(entries), debt.fee_cents);
    const state = collected >= debt.fee_cents ? 'collected' : 'open';
    const changed = await db.prepare(
      `UPDATE seller_debts SET collected_cents = ?1, state = ?2, last_error = ?3, updated_at = ${NOW} WHERE dispute_id = ?4 AND seller_id = ?5 AND state = 'open' AND collected_cents <= ?1`,
    ).bind(collected, state, error, debt.dispute_id, debt.seller_id).run();
    // Slice 3 (No silent loss): each time more is taken, the seller is told how much, and what is left. Only when this write moved the figure up,
    // so a retry that finds it already recorded says nothing a second time.
    const takenCents = collected - (Number(debt.collected_cents) || 0);
    if (changed.meta.changes === 1 && takenCents > 0) {
      await notifySellerOfDebt(db, debt, sellerDebtCollectedNotice({ takenCents, feeCents: debt.fee_cents, leftCents: debt.fee_cents - collected }));
    }
    return { collectedCents: collected, state };
  };

  let done = await execute(plan);
  if (done.refused) {
    await save(done.landed);
    return record(done.landed, 'a reversal was refused');
  }
  const need = debt.fee_cents - totalOf(done.landed);
  if (need <= 0) return record(done.landed);

  // More is planned from the seller's newest Transfers that still have something in them (a sale already refunded has nothing to take).
  const { results } = await db.prepare(`
    SELECT DISTINCT stripe_transfer_id FROM purchases
    WHERE seller_id = ? AND stripe_transfer_id IS NOT NULL AND refunded_at IS NULL ORDER BY created_at DESC LIMIT ${TRANSFERS_LOOKED_AT}
  `).bind(debt.seller_id).all();
  const extra = [];
  let left = need;
  let n = done.landed.reduce((max, e) => Math.max(max, e.n), 0) + 1;
  for (const row of results) {
    if (left <= 0) break;
    // A Transfer the provider does not know (a bad id on an old row) holds nothing to take from. It must not stop the collection: left to
    // throw, every try would end here and the fee would stay with the platform whenever the seller's newer sales could not cover it. The paid
    // payout's charge skips one the same way (worker/lib/seller-paid-payout.js). Found by the faked-provider walk of a lost dispute (#5921).
    const transfer = await stripeRequest(env, 'GET', `transfers/${encodeURIComponent(row.stripe_transfer_id)}`).catch((err) => {
      if (err instanceof HttpError && err.providerStatus === 404) return null;
      throw err;
    });
    const remaining = Number.isFinite(transfer?.amount) ? transfer.amount - (Number(transfer.amount_reversed) || 0) : 0;
    if (remaining <= 0) continue;
    const amount = Math.min(left, remaining);
    extra.push({ id: row.stripe_transfer_id, amount, n: n++ });
    left -= amount;
  }
  if (extra.length === 0) return record(done.landed, 'no Transfer to take it from');
  plan = [...done.landed, ...extra];
  if (!(await save(plan))) throw new HttpError('This debt is being collected by another run.', 409); // stored before the first new reversal
  done = await execute(extra);
  if (done.refused) {
    const kept = [...plan.slice(0, plan.length - extra.length), ...done.landed];
    await save(kept);
    return record(kept, 'a reversal was refused');
  }
  return record(plan);
}

// The cron: open debts, a few at a time, oldest first. One indexed read when there are none. Never throws for one debt's sake.
export async function sweepSellerDebts(env, now = Date.now()) {
  const total = { open: 0, collected: 0 };
  if (!disputeCostToSellerEnabled(env) || !stripeConfigured(env)) return total;
  const db = env.DB;
  const { results } = await db.prepare("SELECT * FROM seller_debts WHERE state = 'open' ORDER BY updated_at, dispute_id LIMIT 10").all();
  total.open = results.length;
  for (const debt of results) {
    if (!putBackTryDue(Number(debt.attempts) || 0, now)) continue;
    try {
      const before = debt.collected_cents;
      const outcome = await collectSellerDebt(env, db, debt);
      if (outcome.state === 'collected') total.collected += 1;
      else if (outcome.collectedCents <= before) {
        // Nothing more came in this try (no Transfer to take it from, or a refusal): counted, so the cron slows down on a debt that waits.
        await db.prepare('UPDATE seller_debts SET attempts = attempts + 1 WHERE dispute_id = ? AND seller_id = ?').bind(debt.dispute_id, debt.seller_id).run();
      }
    } catch (err) {
      console.error('seller debt: a collection was not finished; it is tried again', debtKey(debt), err);
    }
  }
  return total;
}
