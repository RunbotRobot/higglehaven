// #5272 (design on the issue, 2026-12-24): the owner's own tap that returns buyers' money for the sales held for a seller who never
// finished payout set-up. It exists only where a longest hold is set (HELD_MAX_DAYS, empty as it ships) and that seller's oldest held
// sale has passed it; nothing is ever returned by a rule ("Money that goes back to people after a wrong is sent by the owner's own tap,
// with the count and the total shown first; it is never automatic").
//
//   GET  /api/auth/admin-held-sales-return?sellerId=…   what the action would do (full admin only: it is sellers' and buyers' money)
//   POST /api/auth/admin-held-sales-return              do it, naming the count and the total that were confirmed
//
// The same shape as "Refund buyers" on a counterfeit flag and "Refund open orders" on a suspended seller, whose batch of refunds it
// shares (refundPurchaseBatch): each order goes through finalizeRefundReversal, which knows a held sale (the buyer is refunded from the
// platform's own charge and the held row is voided in the same step, so the late Transfer never goes), then clawBackPurchaseCommission.
// So the buyer gets what every refund sends: 99% of the price and shipping (#651) and all of the sales tax. An order already refunded in
// part is left alone and counted.
//
// A seller whose held sales are returned is recorded in held_returned_sellers at the first press. From then on (a) the rest of what is
// held for them stays returnable, however new, so a second press can finish a batch, and (b) nothing more is sold as held for them: their
// priced products are "not on sale yet" until payout set-up is complete (held-sales.js), so the same seller cannot queue another round.
import { json, HttpError } from './http.js';
import { checkRateLimit } from './rate-limit.js';
import { readJson } from './validation.js';
import { requireAdmin } from './auth.js';
import { adminActionLogStatement } from './admin-log.js';
import { refundDetailsForBatch } from './refund-amounts.js';
import { refundPurchaseBatch } from './counterfeit-refunds.js';
import { HELD_STATES, heldMaxDays, holdExpired, heldAgeDays } from './held-sales-state.js';
import { heldTotalsFor, heldShareCentsFor } from './held-sales.js';
import { formatCents } from '../../shared/money.js';

const HELD_RETURN_RATE_LIMIT_MAX = 20;
export const HELD_RETURN_BUYER_REASON = 'It was refunded because the seller did not set up payouts in time.';
// The seller's own notice for one returned order, in place of the general "refunded or disputed" one: what happened, why, and how much
// is no longer waiting for them (their part of the sale: the price and shipping less the commission).
export const heldReturnSellerNotice = (purchase) => (name) => `Your sale of "${name}" was refunded to the buyer because payouts were not set up in time, so ${formatCents(heldShareCentsFor(purchase.total_cents, purchase.commission_cents))} is no longer waiting for you.`;

export async function heldReturnStarted(db, sellerId) {
  return !!(await db.prepare('SELECT 1 AS ok FROM held_returned_sellers WHERE seller_id = ?').bind(sellerId).first());
}

// Whether the owner may return what is held for this seller, and the sentence when not. Pure, so the list and the action agree.
export function heldReturnRefusal({ maxDays, totals, payoutStatus, started, now = Date.now() }) {
  if (!(totals?.heldCount > 0)) return 'Nothing is held for this seller.';
  if (payoutStatus === 'complete') return 'This seller has finished payout set-up, so what is held is being sent to them.';
  if (started) return null;
  if (maxDays === null) return 'No longest hold is set, so nothing held is returned to buyers.';
  if (!holdExpired(heldAgeDays(totals.oldestAt, now), maxDays)) {
    return `This seller's oldest held sale has not passed the longest hold of ${maxDays === 1 ? '1 day' : `${maxDays} days`}.`;
  }
  return null;
}

async function loadPlan(env, db, sellerId) {
  if (typeof sellerId !== 'string' || !sellerId) throw new HttpError('Choose the seller.', 400);
  const seller = await db.prepare('SELECT seller_id, label, stripe_onboarding_status FROM sellers WHERE seller_id = ?').bind(sellerId).first();
  const totals = await heldTotalsFor(db, sellerId);
  const maxDays = heldMaxDays(env);
  const refusal = heldReturnRefusal({ maxDays, totals, payoutStatus: seller?.stripe_onboarding_status ?? null, started: await heldReturnStarted(db, sellerId) });
  if (refusal) throw new HttpError(refusal, 409);
  const { results } = await db.prepare(`
    SELECT p.* FROM purchases p JOIN held_seller_shares h ON h.purchase_id = p.purchase_id
    WHERE h.seller_id = ? AND h.state = '${HELD_STATES.HELD}' AND p.refunded_at IS NULL AND p.total_cents > 0
    ORDER BY p.created_at, p.purchase_id
  `).bind(sellerId).all();
  const refundable = [];
  const blocked = [];
  for (const purchase of results) ((purchase.refunded_amount_cents || 0) > 0 ? blocked : refundable).push(purchase);
  const refundOf = await refundDetailsForBatch(db, refundable);
  const sum = (rows, f) => rows.reduce((total, row) => total + f(row), 0);
  return {
    seller,
    refundable,
    summary: {
      sellerId,
      sellerName: seller?.label ?? null,
      maxDays,
      // What goes back to buyers (99% of each order's price and shipping, and all of its sales tax) and what those orders cost them.
      refundCount: refundable.length,
      refundCents: sum(refundable, (row) => refundOf.get(row.purchase_id).refundCents + refundOf.get(row.purchase_id).taxCents),
      orderTotalCents: sum(refundable, (row) => row.total_cents + (row.tax_cents || 0)),
      // Left alone: an order already refunded in part (a full refund on top would exceed the charge).
      notRefundableCount: blocked.length,
      notRefundableCents: sum(blocked, (row) => row.total_cents),
    },
  };
}

const emptySummary = (sellerId, sellerName, maxDays) => ({
  sellerId, sellerName, maxDays, refundCount: 0, refundCents: 0, orderTotalCents: 0, notRefundableCount: 0, notRefundableCents: 0,
});

export async function handleAdminHeldSalesReturn(request, env, db, url) {
  const admin = await requireAdmin(request, db);
  if (request.method === 'GET') {
    const { summary } = await loadPlan(env, db, url.searchParams.get('sellerId') || '');
    return json({ heldReturn: summary });
  }
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);

  await checkRateLimit(db, `held-return:${admin.user_id}`, HELD_RETURN_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const { sellerId, expectedCount, expectedRefundCents } = input;
  if (!Number.isInteger(expectedCount) || !Number.isInteger(expectedRefundCents) || expectedCount < 0 || expectedRefundCents < 0) {
    throw new HttpError('expectedCount and expectedRefundCents are required: the count and total the admin confirmed.', 400);
  }
  const plan = await loadPlan(env, db, sellerId);
  // The confirmation named a count and a total; return only if that is still what would happen.
  if (plan.summary.refundCount !== expectedCount || plan.summary.refundCents !== expectedRefundCents) {
    throw new HttpError('The orders to return changed since you looked at them. Look at the new count and total, then confirm again.', 409);
  }
  // Recorded before the first refund: from here nothing more is sold as held for this seller, and the rest stays returnable.
  await db.prepare('INSERT OR IGNORE INTO held_returned_sellers (seller_id, admin_user_id) VALUES (?, ?)').bind(sellerId, admin.user_id).run();
  const { refunded, refundedCents, failed, firstError } = await refundPurchaseBatch(env, plan.refundable, {
    platformLine: false, fallbackName: 'your order', buyerReason: HELD_RETURN_BUYER_REASON, sellerNoticeFor: heldReturnSellerNotice,
  });
  let after;
  try {
    after = (await loadPlan(env, db, sellerId)).summary;
  } catch (error) {
    // Nothing is held any more (every order went back), or the seller finished set-up meanwhile: nothing is left for this action.
    if (!(error instanceof HttpError) || error.status !== 409) throw error;
    after = emptySummary(sellerId, plan.summary.sellerName, plan.summary.maxDays);
  }
  await adminActionLogStatement(db, admin.user_id, 'held_sales_returned', 'seller', sellerId, {
    sellerName: plan.summary.sellerName,
    maxDays: plan.summary.maxDays,
    refunded,
    refundedCents,
    failed,
    remaining: after.refundCount,
    notRefundableCount: after.notRefundableCount,
    notRefundableCents: after.notRefundableCents,
  }).run();
  return json({ refunded, refundedCents, failed, firstError, heldReturn: after });
}
