// #5142 (part of #5126): what a seller is told about stock held for bank payments that are on their way.
//
// A bank payment takes the quantity it pays for out of `catalog_templates.stock_quantity` the moment it is known to be on its
// way (worker/lib/bank-payments.js, #5141), up to four business days before any order exists. The seller's card showed the
// lowered number, or "Sold out", with nothing in Orders to explain it; a seller who "corrects" the count then has one unit
// too many when the order arrives. So the card asks this route and says how many are held and why.
//
// Read-only, for the signed-in person's own products only (resolved from the session, never from an id in the request; a
// person who has never sold has no seller row and is answered with nothing, and none is made for them). It names no buyer and
// no payment: a count per product.
//
// #5542: each row also carries the product's stock as it is now, so the card draws the held count and the stock from one answer of one age
// (a hold lowers the stored stock when it is made, so a page-load stock number beside a fresh held count counts that unit twice).
//
// `shown` is false only while the payment switch is off and nothing is held, so the page asks once and not again; holds that
// outlive the switch being turned off are still told.
import { json } from './http.js';
import { requireCurrentUser } from './auth.js';
import { paymentChoiceEnabled } from './purchase-creation.js';

// GET /api/seller-stock-holds
export async function handleSellerStockHolds(request, env) {
  const user = await requireCurrentUser(request, env.DB);
  const { results } = await env.DB.prepare(`
    SELECT h.template_id AS templateId, SUM(h.quantity) AS quantity, t.stock_quantity AS stockQuantity
    FROM bank_stock_holds h
    JOIN catalog_templates t ON t.template_id = h.template_id
    JOIN sellers s ON s.seller_id = t.seller_id
    WHERE s.user_id = ? AND h.applied = 1 AND h.quantity > 0
    GROUP BY h.template_id, t.stock_quantity
    ORDER BY h.template_id
  `).bind(user.user_id).all();
  return json({ shown: paymentChoiceEnabled(env) || results.length > 0, holds: results });
}
