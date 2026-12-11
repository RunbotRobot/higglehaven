// #5287 (slice 1): the admin dashboard's Products table, so the owner can see every listing, who owns it, how many copies are
// placed and how many orders name it. Read-only here; Remove and Give to a seller are their own routes (later slices).
//
// Built for today's size ("An admin tool is built for today's size"): about thirty listings, every one returned, sorted in the
// page. At a few thousand listings this must be paged and the counts asked for only the page's rows; ADMIN_PRODUCTS_LIMIT is the
// size at which that is due (the response says when rows were left out).
//
// A fixed number of queries whatever the count: the listing rows with their seller's username, then two grouped counts joined here.
// Never returned: model URLs, metadata, anything of a buyer. The seller is shown as a username, or as why there is none.
import { json } from './http.js';
import { requireAdminOrViewer } from './auth.js';

export const ADMIN_PRODUCTS_LIMIT = 1000;

// Where a listing's seller stands, in the words the table shows: a username, or the honest reason there is none.
export function sellerStanding(row) {
  if (!row.seller_id) return { sellerLabel: 'No seller', sellerState: 'none' };
  if (!row.seller_user_id) return { sellerLabel: row.seller_id, sellerState: 'no_row' };
  if (!row.seller_username) return { sellerLabel: row.seller_id, sellerState: 'no_account' };
  return { sellerLabel: row.seller_username, sellerState: 'account' };
}

export async function handleAdminProducts(request, db) {
  await requireAdminOrViewer(request, db);
  const { results } = await db.prepare(`
    SELECT t.template_id, t.name, t.category, t.price_cents, t.seller_id, t.created_at, t.delisted_at, t.flagged_hidden_at,
           t.is_test_model, t.stock_quantity,
           s.user_id AS seller_user_id, u.username AS seller_username
    FROM catalog_templates t
    LEFT JOIN sellers s ON s.seller_id = t.seller_id
    LEFT JOIN users u ON u.user_id = s.user_id
    ORDER BY t.created_at DESC, t.template_id
    LIMIT ?
  `).bind(ADMIN_PRODUCTS_LIMIT).all();
  const total = await db.prepare('SELECT COUNT(*) AS count FROM catalog_templates').first();
  const placed = await db.prepare(`
    SELECT template_id, COUNT(*) AS copies, COUNT(DISTINCT landlet_id) AS landlets FROM placed_instances GROUP BY template_id
  `).all();
  const orders = await db.prepare('SELECT template_id, COUNT(*) AS n FROM purchases WHERE template_id IS NOT NULL GROUP BY template_id').all();
  const placedBy = new Map(placed.results.map((r) => [r.template_id, r]));
  const ordersBy = new Map(orders.results.map((r) => [r.template_id, r.n]));
  return json({
    products: results.map((row) => ({
      templateId: row.template_id,
      name: row.name,
      kind: row.category ?? null,
      priceCents: row.price_cents,
      ...sellerStanding(row),
      sellerId: row.seller_id ?? null,
      createdAt: row.created_at,
      delistedAt: row.delisted_at ?? null,
      hiddenForFlag: !!row.flagged_hidden_at,
      isTestModel: !!row.is_test_model,
      copiesPlaced: placedBy.get(row.template_id)?.copies ?? 0,
      landletsPlacedOn: placedBy.get(row.template_id)?.landlets ?? 0,
      orders: ordersBy.get(row.template_id) ?? 0,
    })),
    totalCount: total.count,
    limit: ADMIN_PRODUCTS_LIMIT,
  });
}
