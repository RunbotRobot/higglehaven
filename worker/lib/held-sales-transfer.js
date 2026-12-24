// #5272 leaf 3 (design on the issue): the late Transfer. A sale held for a seller who had not finished payout set-up (the charge sits on the
// platform; held-sales.js writes the ledger row with the order) is paid to them once their payout account is complete: one Stripe Transfer
// per held sale, made from the platform's available balance (never `source_transaction`, which may not be usable weeks after the charge).
//
// The order is read first, every time, so a sale that was refunded while it was held is never paid (the row is voided) and one refunded in
// part is paid its share of what stands (`purchaseSellerShareCents`, the figure every payout reader uses). Idempotent twice over: Stripe's key
// per sale, and, because Stripe forgets a key after a day, a look for a transfer already made in this sale's transfer group before making one.
// Called when a seller's status moves to complete (the webhook and the status re-read) and every ten minutes for what is still held (a
// failed Transfer is simply tried again). Runs whether or not HELD_SALES_ENABLED is still on: money owed is paid however the switch stands.
import { stripeConfigured, stripeRequest } from '../index.js';
import { isUserSuspended } from './account-moderation.js';
import { purchaseSellerShareCents } from './seller-payouts-tax.js';
import { HELD_STATES } from './held-sales-state.js';
import { fireNotification } from './notifications.js';
import { formatCents } from '../../shared/money.js';

const BATCH = 50; // held sales paid per seller per run; the rest on the next run

// Pays what is owed to one seller. Returns { transferred, voided, error } (error: the first failure, the others are still tried).
export async function transferHeldShares(env, db, sellerId) {
  const result = { transferred: 0, voided: 0, error: null };
  let sentCents = 0; // what this run paid, for the one notice below
  if (!stripeConfigured(env)) return result;
  const seller = await db.prepare('SELECT seller_id, user_id, stripe_account_id, stripe_onboarding_status FROM sellers WHERE seller_id = ?').bind(sellerId).first();
  if (!seller || seller.stripe_onboarding_status !== 'complete' || !seller.stripe_account_id) return result;
  // A seller the platform has stopped is not paid; the rows stay held for a person to decide ("Clean-up of live data is done by the owner's own tap").
  const closed = await db.prepare('SELECT 1 AS closed FROM closed_sellers WHERE seller_id = ?').bind(sellerId).first();
  if (closed || await isUserSuspended(db, seller.user_id)) return result;

  const { results: held } = await db.prepare(`
    SELECT h.purchase_id AS held_purchase_id, p.*
    FROM held_seller_shares h LEFT JOIN purchases p ON p.purchase_id = h.purchase_id
    WHERE h.seller_id = ? AND h.state = '${HELD_STATES.HELD}'
    ORDER BY h.created_at, h.purchase_id LIMIT ${BATCH}
  `).bind(sellerId).all();
  for (const row of held) {
    try {
      // No order to read (it cannot happen: the row is written in the order's own batch): leave it for a person rather than guess.
      if (!row.purchase_id) continue;
      const shareCents = purchaseSellerShareCents(row);
      if (row.refunded_at || !(shareCents > 0)) {
        const voided = await db.prepare(
          `UPDATE held_seller_shares SET state = '${HELD_STATES.VOIDED}', ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE purchase_id = ? AND state = '${HELD_STATES.HELD}'`,
        ).bind(row.held_purchase_id).run();
        if (voided.meta.changes > 0) result.voided += 1;
        continue;
      }
      const group = `held-${row.held_purchase_id}`;
      // Stripe forgets an idempotency key after a day, so a Transfer already made for this sale (our write failed after it) is looked for first.
      const existing = await stripeRequest(env, 'GET', `transfers?transfer_group=${encodeURIComponent(group)}&limit=1`);
      const found = Array.isArray(existing?.data) ? existing.data[0] : null;
      const transfer = found || await stripeRequest(env, 'POST', 'transfers', {
        amount: shareCents,
        currency: 'usd',
        destination: seller.stripe_account_id,
        transfer_group: group,
        metadata: { purchaseId: row.held_purchase_id, sellerId, held: 'true' },
      }, `held-transfer:${row.held_purchase_id}`);
      const [marked] = await db.batch([
        db.prepare(
          `UPDATE held_seller_shares SET state = '${HELD_STATES.TRANSFERRED}', transfer_id = ?, ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE purchase_id = ? AND state = '${HELD_STATES.HELD}'`,
        ).bind(transfer.id, row.held_purchase_id),
        db.prepare('UPDATE purchases SET stripe_transfer_id = ? WHERE purchase_id = ? AND stripe_transfer_id IS NULL').bind(transfer.id, row.held_purchase_id),
      ]);
      if (marked.meta.changes > 0) { result.transferred += 1; sentCents += shareCents; continue; }
      // The row stopped being held between the read and the Transfer: a refund voided it, looked for a Transfer, found none and
      // reversed nothing, so the money just sent for a refunded sale is pulled back here. The key is the refund path's own, so
      // whichever side runs second is a no-op.
      const now = await db.prepare('SELECT state FROM held_seller_shares WHERE purchase_id = ?').bind(row.held_purchase_id).first();
      if (now?.state === HELD_STATES.VOIDED) {
        await stripeRequest(env, 'POST', `transfers/${encodeURIComponent(transfer.id)}/reversals`, {
          amount: shareCents,
          metadata: { purchaseId: row.held_purchase_id },
        }, `refund-reversal:${row.held_purchase_id}`);
        result.voided += 1;
      }
    } catch (error) {
      console.error('held share not transferred; the others are still tried and it is tried again', row.held_purchase_id, error);
      result.error ??= error;
    }
  }
  // One notice for what this run paid, in the seller's own words (what is owed to them and that it is on its way); never blocks the money.
  if (result.transferred > 0 && sentCents > 0) {
    try {
      const owner = await db.prepare('SELECT builder_id FROM builders WHERE user_id = ?').bind(seller.user_id).first();
      if (owner) {
        const sales = result.transferred === 1 ? '1 sale' : `${result.transferred} sales`;
        await fireNotification(db, owner.builder_id, `Your payouts are set up, so ${formatCents(sentCents)} from ${sales} made before is on its way to you.`, null, 'products');
      }
    } catch (error) {
      console.error('held share notice not sent', sellerId, error);
    }
  }
  return result;
}

// After a seller's status has just moved to complete (the same `moved` rows the "your products are on sale" notice reads). Never throws:
// the status write has already happened and the cron tries again.
export async function releaseHeldSharesNowComplete(env, db, owners, newStatus) {
  if (newStatus !== 'complete') return;
  for (const { table, row } of owners) {
    if (table !== 'sellers') continue;
    try {
      await transferHeldShares(env, db, row.seller_id);
    } catch (error) {
      console.error('releaseHeldSharesNowComplete failed', row.seller_id, error);
    }
  }
}

// The cron: every seller with a complete account and sales still held. One indexed read when there are none.
export async function sweepHeldShares(env) {
  if (!stripeConfigured(env)) return { sellers: 0, transferred: 0, voided: 0 };
  const db = env.DB;
  const { results } = await db.prepare(`
    SELECT DISTINCT h.seller_id FROM held_seller_shares h JOIN sellers s ON s.seller_id = h.seller_id
    WHERE h.state = '${HELD_STATES.HELD}' AND s.stripe_onboarding_status = 'complete' AND s.stripe_account_id IS NOT NULL LIMIT 20
  `).all();
  const total = { sellers: results.length, transferred: 0, voided: 0 };
  for (const { seller_id: sellerId } of results) {
    const done = await transferHeldShares(env, db, sellerId);
    total.transferred += done.transferred;
    total.voided += done.voided;
  }
  return total;
}
