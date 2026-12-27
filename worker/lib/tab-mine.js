// #5135: what a shopper owes on their tab, for My purchases. The tab's design promised "You will always see what is owed in My
// purchases" and nothing showed it: a product bought on a tab is not an order until the tab is collected, so until then it was in
// no list at all. `GET /api/purchases/mine` now carries the tab still owed (`open`, being `charging`, or `failed`) with its lines,
// on the first page, read in the same round trip as the orders. A settled tab's lines are ordinary orders by then, and a
// written-off one is owed nothing, so neither is here. Reads only; it does not look at the switch, because a tab that exists is
// owed whether or not new ones can be opened.
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js';
import { TAB_CAP_BANK_CENTS } from './tab-model.js'; // #5813

export function owedTabStatement(db, userId) {
  return db.prepare(`
    SELECT t.tab_id, t.state, t.amount_cents AS owed_cents, l.purchase_id, l.product_name, l.amount_cents AS price_cents, l.tax_cents, l.created_at,
           s.label AS seller_name
    FROM purchase_tabs t
    JOIN purchase_tab_lines l ON l.tab_id = t.tab_id
    LEFT JOIN sellers s ON s.seller_id = l.seller_id
    WHERE t.user_id = ? AND t.state IN ('open', 'charging', 'failed')
    ORDER BY l.created_at, l.purchase_id
  `).bind(userId);
}

// The joined rows -> { state, owedCents, minimumCents, lines: [{ productName, sellerName, priceCents, taxCents, createdAt }] }, or null.
// `owedCents` is the tab's own figure (every line's price plus its sales tax), which is what the card will be charged for it.
// #5813: `model` is whether the price model is on. A tab then holds bank prices and is paid with the next payment by card, or when a
// purchase would take it past `capCents`; the answer says `capCents` so the page words it that way (shared/tab-copy.js tabOwedNote).
export function owedTabFromRows(rows, { model = false } = {}) {
  if (!rows || rows.length === 0) return null;
  return {
    state: rows[0].state,
    owedCents: rows[0].owed_cents,
    minimumCents: CARD_MINIMUM_CENTS,
    ...(model ? { capCents: TAB_CAP_BANK_CENTS } : {}),
    lines: rows.map((row) => ({
      productName: row.product_name || 'A product',
      sellerName: row.seller_name || null,
      priceCents: row.price_cents,
      taxCents: row.tax_cents ?? 0,
      createdAt: row.created_at,
    })),
  };
}
