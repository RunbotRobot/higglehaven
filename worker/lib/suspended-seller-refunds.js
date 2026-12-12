// #4823 slice 2: an admin's "Refund open orders" on a suspended seller. A seller under an unlifted suspension cannot ship
// (every seller route answers 403), so a buyer's paid, unshipped, physical order stands still. The owner's own decision
// ("Money that goes back to people after a wrong is sent by the owner's own tap, with the count and the total shown first;
// it is never automatic", #4376; the platform line, #4422) names exactly this case as the next one of its shape. So, the
// same shape as the counterfeit "Refund buyers" (worker/lib/counterfeit-refunds.js, whose batch of refunds it shares):
//
//   GET  /api/suspensions/:userId/refund-open-orders   what the action would do (a look-only admin may read it)
//   POST /api/suspensions/:userId/refund-open-orders   do it, for a full admin, naming what was confirmed
//
// Open order = a paid, unshipped, unrefunded, physical order of that seller with nothing confirmed delivered. Two lines, each
// confirmed on its own: the orders the seller's money still backs (refunded with the seller's transfer reversed), and the
// orders whose seller was already paid out (refunded from the platform's own balance, POST body `line: "platform"`, the
// seller's earnings stay as paid). An order already partly refunded is left alone and counted. Nothing is refunded unless the
// seller has an active suspension, and each buyer is told why ("the seller could not ship it").
import { json, HttpError } from './http.js';
import { checkRateLimit } from './rate-limit.js';
import { readJson } from './validation.js';
import { requireAdmin, requireAdminOrViewer } from './auth.js';
import { adminActionLogStatement } from './admin-log.js';
import { refundDetailsForBatch } from './refund-amounts.js'; // #4982
import { refundPurchaseBatch } from './counterfeit-refunds.js';

const SUSPENDED_SELLER_REFUND_RATE_LIMIT_MAX = 20;
const BUYER_REASON = 'It was refunded because the seller could not ship it.';

async function loadPlan(db, userId) {
  const seller = await db.prepare('SELECT seller_id, label FROM sellers WHERE user_id = ?').bind(userId).first();
  if (!seller) throw new HttpError('That account has no seller profile.', 404);
  const suspended = await db.prepare('SELECT 1 AS ok FROM account_suspensions WHERE user_id = ? AND lifted_at IS NULL AND escalated_at IS NULL LIMIT 1').bind(userId).first();
  if (!suspended) throw new HttpError('This seller is not suspended; there is nothing to refund on their behalf.', 409);
  const { results } = await db.prepare(`
    SELECT * FROM purchases
    WHERE seller_id = ? AND shipped_at IS NULL AND refunded_at IS NULL AND is_digital_good = 0
      AND delivery_confirmed_at IS NULL AND total_cents > 0
    ORDER BY created_at, purchase_id
  `).bind(seller.seller_id).all();
  const refundable = [];
  const platform = [];
  const blocked = [];
  for (const purchase of results) {
    if ((purchase.refunded_amount_cents || 0) > 0) blocked.push(purchase);
    else if (purchase.paid_out_at) platform.push(purchase);
    else refundable.push(purchase);
  }
  const sum = (rows, f) => rows.reduce((total, row) => total + f(row), 0);
  // #4982: each line's refund is worked out in the order the buttons will take them, from the lines still standing.
  const refundOf = await refundDetailsForBatch(db, refundable);
  const platformRefundOf = await refundDetailsForBatch(db, platform);
  return {
    seller,
    refundable,
    platform,
    summary: {
      userId,
      sellerName: seller.label,
      refundCount: refundable.length,
      refundCents: sum(refundable, (row) => refundOf.get(row.purchase_id).refundCents + refundOf.get(row.purchase_id).taxCents), // #5115: includes the tax that goes back
      orderTotalCents: sum(refundable, (row) => row.total_cents + (row.tax_cents || 0)),
      platformCount: platform.length,
      platformRefundCents: sum(platform, (row) => platformRefundOf.get(row.purchase_id).refundCents + platformRefundOf.get(row.purchase_id).taxCents),
      platformOrderTotalCents: sum(platform, (row) => row.total_cents + (row.tax_cents || 0)),
      notRefundableCount: blocked.length,
      notRefundableCents: sum(blocked, (row) => row.total_cents),
    },
  };
}

// The suspended sellers that have orders to refund, for the dashboard's list: GET /api/suspensions/refund-open-orders
// (a full admin or a look-only admin; it carries no money amounts, those come from the per-seller GET).
export async function handleSuspendedSellerRefundList(request, env) {
  const db = env.DB;
  if (request.method !== 'GET') return json({ error: 'Not found' }, 404);
  await requireAdminOrViewer(request, db);
  const { results } = await db.prepare(`
    SELECT s.user_id AS user_id, s.label AS label, COUNT(p.purchase_id) AS open_orders, MIN(a.suspended_at) AS suspended_at
    FROM sellers s
    JOIN account_suspensions a ON a.user_id = s.user_id AND a.lifted_at IS NULL AND a.escalated_at IS NULL
    JOIN purchases p ON p.seller_id = s.seller_id AND p.shipped_at IS NULL AND p.refunded_at IS NULL AND p.is_digital_good = 0
      AND p.delivery_confirmed_at IS NULL AND p.total_cents > 0
    GROUP BY s.user_id, s.label
    ORDER BY MIN(a.suspended_at)
  `).all();
  return json({ sellers: results.map((r) => ({ userId: r.user_id, sellerName: r.label, openOrders: r.open_orders, suspendedAt: r.suspended_at })) });
}

export async function handleSuspendedSellerRefunds(request, env, route) {
  const db = env.DB;
  const userId = route[1];
  if (request.method === 'GET') {
    await requireAdminOrViewer(request, db);
    const { summary } = await loadPlan(db, userId);
    return json({ refundOpenOrders: summary });
  }
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);

  const admin = await requireAdmin(request, db);
  await checkRateLimit(db, `suspended-seller-refund:${admin.user_id}`, SUSPENDED_SELLER_REFUND_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const { expectedCount, expectedRefundCents } = input;
  const line = input.line === undefined ? 'seller' : input.line;
  if (line !== 'seller' && line !== 'platform') throw new HttpError('line must be "seller" or "platform".', 400);
  const platformLine = line === 'platform';
  if (!Number.isInteger(expectedCount) || !Number.isInteger(expectedRefundCents) || expectedCount < 0 || expectedRefundCents < 0) {
    throw new HttpError('expectedCount and expectedRefundCents are required: the count and total the admin confirmed.', 400);
  }
  const plan = await loadPlan(db, userId);
  const planCount = platformLine ? plan.summary.platformCount : plan.summary.refundCount;
  const planCents = platformLine ? plan.summary.platformRefundCents : plan.summary.refundCents;
  if (planCount !== expectedCount || planCents !== expectedRefundCents) {
    throw new HttpError('The list of orders to refund changed since you looked at it. Look at the new count and total, then confirm again.', 409);
  }

  const { refunded, refundedCents, failed, firstError } = await refundPurchaseBatch(env, platformLine ? plan.platform : plan.refundable, {
    platformLine, fallbackName: 'your order', buyerReason: BUYER_REASON,
  });
  const after = await loadPlan(db, userId);
  await adminActionLogStatement(db, admin.user_id, platformLine ? 'suspended_seller_refund_platform' : 'suspended_seller_refund_orders', 'user', userId, {
    sellerName: plan.seller.label,
    refunded,
    refundedCents,
    ...(platformLine ? { platformFundedCents: refundedCents } : {}),
    failed,
    remaining: platformLine ? after.summary.platformCount : after.summary.refundCount,
    notRefundableCount: after.summary.notRefundableCount,
    notRefundableCents: after.summary.notRefundableCents,
  }).run();
  return json({ refunded, refundedCents, failed, firstError, refundOpenOrders: after.summary });
}
