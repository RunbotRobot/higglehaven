// #5272 (design on the issue, 2026-12-24): the owner's list of money held for sellers who have not finished payout set-up.
//
//   GET /api/auth/admin-held-sales   full admin only: it is sellers' money, so a look-only account is refused (like the returned bank
//                                    payments, worker/admin-viewer.test.js)
//
// It states the rules as the server has them (the two caps of held-sales-state.js and the longest hold, HELD_MAX_DAYS, empty as it ships),
// then one row per seller with money held, oldest first: what is held, how old the oldest sale is, and whether a cap or the longest hold has
// stopped their priced products being sold. Nothing here changes anything. `canReturn` says whether the owner's return action
// (held-sales-return.js, its own route) would be accepted for that seller, by the same rule that route applies.
import { json } from './http.js';
import { requireAdmin } from './auth.js';
import { HELD_CAP_CENTS, HELD_CAP_SALES, HELD_STATES, heldSalesEnabled, heldMaxDays, holdExpired, heldAgeDays } from './held-sales-state.js';
import { heldReturnRefusal } from './held-sales-return.js';
import { HELD_TRANSFER_FAST_TRIES } from './held-sales-transfer.js';

// Built for today's size ("An admin tool is built for today's size, and says when that stops being true"): every seller with money held,
// up to this many, each with at most HELD_CAP_SALES orders. Past it the answer says how many are not shown, and this needs paging.
export const ADMIN_HELD_SELLERS_LIMIT = 100;

export async function heldSalesOverview(env, db, now = Date.now()) {
  const maxDays = heldMaxDays(env);
  const totals = await db.prepare(`
    SELECT COUNT(DISTINCT seller_id) AS sellers, COUNT(*) AS sales, COALESCE(SUM(amount_cents), 0) AS cents
    FROM held_seller_shares WHERE state = '${HELD_STATES.HELD}'
  `).first();
  const { results: sellerRows } = await db.prepare(`
    SELECT h.seller_id, s.user_id, s.label, s.stripe_onboarding_status, u.username,
      COUNT(*) AS n, COALESCE(SUM(h.amount_cents), 0) AS cents, MIN(h.created_at) AS oldest, hr.returned_at AS return_started_at,
      COALESCE(SUM(h.transfer_attempts > 0), 0) AS refused_sales, COALESCE(MAX(h.transfer_attempts), 0) AS most_refusals
    FROM held_seller_shares h LEFT JOIN sellers s ON s.seller_id = h.seller_id LEFT JOIN users u ON u.user_id = s.user_id
      LEFT JOIN held_returned_sellers hr ON hr.seller_id = h.seller_id
    WHERE h.state = '${HELD_STATES.HELD}'
    GROUP BY h.seller_id ORDER BY oldest ASC, h.seller_id ASC LIMIT ?
  `).bind(ADMIN_HELD_SELLERS_LIMIT).all();
  const ordersBySeller = new Map();
  if (sellerRows.length) {
    const ids = sellerRows.map((row) => row.seller_id);
    const { results: orderRows } = await db.prepare(`
      SELECT h.purchase_id, h.seller_id, h.amount_cents, h.created_at, p.product_name, p.total_cents, p.tax_cents
      FROM held_seller_shares h LEFT JOIN purchases p ON p.purchase_id = h.purchase_id
      WHERE h.state = '${HELD_STATES.HELD}' AND h.seller_id IN (${ids.map(() => '?').join(',')})
      ORDER BY h.created_at ASC, h.purchase_id ASC
    `).bind(...ids).all();
    for (const row of orderRows) {
      const list = ordersBySeller.get(row.seller_id) || [];
      list.push({
        purchaseId: row.purchase_id,
        productName: row.product_name ?? null,
        shareCents: row.amount_cents,
        // What the buyer paid on the order (price and shipping, and the sales tax), null when the order row itself is gone.
        paidCents: Number.isInteger(row.total_cents) ? row.total_cents + (row.tax_cents || 0) : null,
        heldAt: row.created_at,
      });
      ordersBySeller.set(row.seller_id, list);
    }
  }
  return {
    enabled: heldSalesEnabled(env),
    capCents: HELD_CAP_CENTS,
    capSales: HELD_CAP_SALES,
    maxDays,
    totals: { sellers: totals?.sellers ?? 0, sales: totals?.sales ?? 0, cents: totals?.cents ?? 0 },
    shown: sellerRows.length,
    sellers: sellerRows.map((row) => {
      const ageDays = heldAgeDays(row.oldest, now);
      return {
        sellerId: row.seller_id,
        sellerName: row.label ?? null,
        username: row.username ?? null,
        // null: the seller profile is gone; what is held for it stays on record here.
        payoutStatus: row.stripe_onboarding_status ?? null,
        heldCount: row.n,
        heldCents: row.cents,
        oldestHeldAt: row.oldest,
        oldestAgeDays: Math.floor(ageDays),
        atCap: row.n >= HELD_CAP_SALES || row.cents >= HELD_CAP_CENTS,
        pastLongestHold: holdExpired(ageDays, maxDays),
        // #5668: sales whose late Transfer Stripe has refused, and the most refusals any one of them has had. A day or two of these is
        // a balance still clearing; many is a refusal that will not clear by itself (HELD_TRANSFER_FAST_TRIES: then tried hourly).
        refusedSales: row.refused_sales,
        mostRefusals: row.most_refusals,
        refusalsSlowed: row.most_refusals >= HELD_TRANSFER_FAST_TRIES,
        // The owner's return action: started for this seller already, and whether it would be accepted now.
        returnStarted: !!row.return_started_at,
        canReturn: heldReturnRefusal({ maxDays, totals: { heldCount: row.n, heldCents: row.cents, oldestAt: row.oldest }, payoutStatus: row.stripe_onboarding_status ?? null, started: !!row.return_started_at, now }) === null,
        orders: ordersBySeller.get(row.seller_id) || [],
      };
    }),
  };
}

export async function handleAdminHeldSales(request, env, db) {
  await requireAdmin(request, db);
  return json({ heldSales: await heldSalesOverview(env, db) });
}
