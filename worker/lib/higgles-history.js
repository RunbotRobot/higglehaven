// #5912: the history of a builder's higgle balance, read from higgles_balance_changes (migration 0315). Read-only: nothing here
// moves money. Reading your own history needs only a signed-in account, like the earnings list beside it.
import { json } from './http.js';
import { queryLimit, decodeCursor, encodeCursor } from './validation.js';
import { requireCurrentUser } from './auth.js';
import { getOrCreateBuilderForUser } from './builder-profile.js';
import { SHARE_UNITS_PER_CENT } from '../../shared/money.js';

// GET /api/builders/me/higgles-history?limit=&cursor= -> { changes, nextCursor }
// changes: newest first, cursor-paged (default and maximum 100). Each line: `changeId`, `deltaUnits` (the exact signed change in
// millionths of a cent, #5248), `deltaCents` (the same, in whole cents, truncated toward zero), `balanceAfterCents`,
// `balanceAfterUnits` (the part of a cent, so the balance after is cents * 1000000 + units), `kind` (null reads "balance change"
// until a site names it), `productName` (the product of a sale, from the order's own copy), and the ids the line carries
// (`purchaseId`, `redemptionId`, `bidId`, `landletId`). Lines start the day the ledger did: nothing before it is invented.
export async function handleMyHigglesHistory(request, db) {
  const user = await requireCurrentUser(request, db);
  const builder = await getOrCreateBuilderForUser(db, user);
  const url = new URL(request.url);
  const limit = queryLimit(url.searchParams.get('limit'), 100);
  const cursor = decodeCursor(url.searchParams.get('cursor'));
  const conditions = ['c.builder_id = ?'];
  const bindings = [builder.builder_id];
  if (cursor) {
    // A cursor this handler made carries the line's own number; anything else is a malformed one.
    if (!/^[0-9]{1,15}$/.test(cursor.id)) return json({ error: 'cursor is not valid' }, 400);
    conditions.push('c.change_id < ?');
    bindings.push(Number(cursor.id));
  }
  const { results } = await db.prepare(`
    SELECT c.change_id, c.delta_units, c.balance_after_cents, c.fraction_after_units, c.kind, c.purchase_id, c.redemption_id,
           c.bid_id, c.landlet_id, c.created_at, p.product_name
    FROM higgles_balance_changes c
    LEFT JOIN purchases p ON p.purchase_id = c.purchase_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY c.change_id DESC LIMIT ?
  `).bind(...bindings, limit + 1).all();
  const hasMore = results.length > limit;
  const rows = results.slice(0, limit);
  const last = rows.at(-1);
  return json({
    changes: rows.map((r) => ({
      changeId: r.change_id,
      createdAt: r.created_at,
      deltaUnits: r.delta_units,
      deltaCents: Math.trunc(r.delta_units / SHARE_UNITS_PER_CENT),
      balanceAfterCents: r.balance_after_cents,
      balanceAfterUnits: r.fraction_after_units,
      kind: r.kind || null,
      productName: r.product_name || null,
      purchaseId: r.purchase_id || null,
      redemptionId: r.redemption_id || null,
      bidId: r.bid_id || null,
      landletId: r.landlet_id || null,
    })),
    nextCursor: hasMore ? encodeCursor(last.created_at, String(last.change_id)) : null,
  });
}
