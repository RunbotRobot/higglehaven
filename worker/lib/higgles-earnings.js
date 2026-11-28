// #4709: a builder's own higgles earnings, read-only: each credit behind the "Available to redeem" figure (a sale's
// commission, an auction sold, a grant), newest first, with the product's name for a sale. It reads the ledger that
// already exists (higgles_earnings_events); nothing here writes. A refunded sale keeps its row (the clawback is a
// separate event on the purchase), so `refunded` says so instead of hiding the line.
import { json, HttpError } from './http.js';
import { queryLimit, decodeCursor, encodeCursor } from './validation.js';
import { requireCurrentUserAndBuilder } from './auth.js';

export function earningKind(row) {
  if (row.purchase_id) return 'sale';
  if (String(row.event_id).startsWith('earnings-auction-')) return 'auction';
  if (String(row.event_id).startsWith('admin-grant-')) return 'grant';
  return 'other';
}

// GET /api/builders/me/higgles-earnings?limit=20&cursor=...
export async function handleMyHigglesEarnings(request, db, url) {
  if (request.method !== 'GET') throw new HttpError('Method not allowed', 405);
  const { builder } = await requireCurrentUserAndBuilder(request, db);
  const limit = queryLimit(url.searchParams.get('limit'), 20);
  const cursor = decodeCursor(url.searchParams.get('cursor'));
  const { results } = await db.prepare(`
    SELECT e.event_id, e.amount_cents, e.created_at, e.purchase_id, p.product_name, p.refunded_at
    FROM higgles_earnings_events e
    LEFT JOIN purchases p ON p.purchase_id = e.purchase_id
    WHERE e.builder_id = ? AND (? IS NULL OR e.created_at < ? OR (e.created_at = ? AND e.event_id < ?))
    ORDER BY e.created_at DESC, e.event_id DESC
    LIMIT ?
  `).bind(builder.builder_id, cursor?.createdAt ?? null, cursor?.createdAt ?? null, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1).all();
  const page = results.slice(0, limit);
  return json({
    events: page.map((row) => ({
      eventId: row.event_id,
      kind: earningKind(row),
      amountCents: row.amount_cents,
      createdAt: row.created_at,
      productName: row.product_name ?? null,
      refunded: Boolean(row.refunded_at),
    })),
    nextCursor: results.length > limit ? encodeCursor(page[page.length - 1].created_at, page[page.length - 1].event_id) : null,
  });
}
