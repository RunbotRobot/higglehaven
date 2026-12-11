// #4709: what a builder's higgles are made of. A read-only list of the earnings events behind the balance (which sale, how
// much, when) and the commissions still held and when each becomes theirs, so nobody is left wondering where a figure came
// from ("The builder has full information and full autonomy over anything that happens on their landlet"). Reading your own
// ledger needs only a signed-in account, like the owned-avatars list beside it.
import { json } from './http.js';
import { queryLimit, decodeCursor, encodeCursor } from './validation.js';
import { requireCurrentUser } from './auth.js';
import { getOrCreateBuilderForUser } from './builder-profile.js';

const MAX_HOLDS_SHOWN = 50;

// An event's source, from what it carries: a sale has its purchase, an auction's payout and an admin grant have their own
// id shapes, and anything else is plain "other" (the client words it).
export function earningsSource(row) {
  if (row.purchase_id) return 'sale';
  if (String(row.event_id).startsWith('earnings-auction-')) return 'auction';
  if (String(row.event_id).startsWith('admin-grant-')) return 'grant';
  return 'other';
}

// #5248: an earning from a sale can be finer than a cent: `amountUnits` is the part under a cent (millionths of a cent) beside
// `amountCents`, so a small sale's line reads what it gave and not $0.00.
// GET /api/builders/me/higgles-earnings?limit=&cursor= -> { earnings, nextCursor, holds }
// earnings: newest first, cursor-paged (default and maximum 100). holds: commissions kept back until their release time
// (not released, not revoked), soonest first, on the first page only.
export async function handleMyHigglesEarnings(request, db) {
  const user = await requireCurrentUser(request, db);
  const builder = await getOrCreateBuilderForUser(db, user);
  const url = new URL(request.url);
  const limit = queryLimit(url.searchParams.get('limit'), 100);
  const cursor = decodeCursor(url.searchParams.get('cursor'));
  const conditions = ['e.builder_id = ?'];
  const bindings = [builder.builder_id];
  if (cursor) {
    conditions.push('(e.created_at < ? OR (e.created_at = ? AND e.event_id < ?))');
    bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
  }
  const { results } = await db.prepare(`
    SELECT e.event_id, e.amount_cents, e.amount_units, e.created_at, e.purchase_id,
           COALESCE(p.product_name, t.name) AS product_name
    FROM higgles_earnings_events e
    LEFT JOIN purchases p ON p.purchase_id = e.purchase_id
    LEFT JOIN catalog_templates t ON t.template_id = p.template_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY e.created_at DESC, e.event_id DESC LIMIT ?
  `).bind(...bindings, limit + 1).all();
  const hasMore = results.length > limit;
  const rows = results.slice(0, limit);
  const last = rows.at(-1);
  let holds = [];
  if (!cursor) {
    const held = await db.prepare(`
      SELECT h.amount_cents, h.release_at, COALESCE(p.product_name, t.name) AS product_name
      FROM commission_holds h
      LEFT JOIN purchases p ON p.purchase_id = h.purchase_id
      LEFT JOIN catalog_templates t ON t.template_id = p.template_id
      WHERE h.builder_id = ? AND h.released_at IS NULL AND h.revoked_at IS NULL
      ORDER BY h.release_at ASC LIMIT ?
    `).bind(builder.builder_id, MAX_HOLDS_SHOWN).all();
    holds = held.results.map((h) => ({ amountCents: h.amount_cents, releaseAt: h.release_at, productName: h.product_name || null }));
  }
  return json({
    earnings: rows.map((row) => ({
      eventId: row.event_id, amountCents: row.amount_cents, amountUnits: row.amount_units ?? 0, createdAt: row.created_at, source: earningsSource(row), productName: row.product_name || null,
    })),
    nextCursor: hasMore ? encodeCursor(last.created_at, last.event_id) : null,
    holds,
  });
}
