// #5160 (owner, 2026-12-08): charging needs payouts, giving away does not. A seller whose payout account is not complete
// cannot save a product with a price above 0, new or changed from free (a free product moves no money, so it is never
// refused here). The refusal carries a code the client turns into one plain sentence on the price step, so a stale page
// cannot get round it; nothing is ever saved as priced-but-not-on-sale. An admin is exempt, as on the purchase path (the
// no-card test purchase), so the fleet and the owner can still prepare test products.
//
// On unless PAYOUTS_REQUIRED_TO_CHARGE is the string 'false' (the vitest bindings and e2e/run-all.mjs pin it off for the
// many fixtures that seed priced products for sellers with no payout account; the tests of this rule turn it on).
import { HttpError, ERROR_CODES } from './http.js';

export function payoutsRequiredToCharge(env) {
  return env?.PAYOUTS_REQUIRED_TO_CHARGE !== 'false';
}

// `previousPriceCents` is the price the product has now (null for a new one); an unchanged price is not a new charge, so
// editing a priced product's name or size is never blocked by this.
export async function assertSellerCanCharge(db, env, sellerId, priceCents, previousPriceCents = null) {
  if (!payoutsRequiredToCharge(env)) return;
  if (!sellerId || !(priceCents > 0) || priceCents === previousPriceCents) return;
  const seller = await db.prepare(
    `SELECT sellers.stripe_onboarding_status, users.is_admin
       FROM sellers LEFT JOIN users ON users.user_id = sellers.user_id
      WHERE sellers.seller_id = ?`,
  ).bind(sellerId).first();
  if (!seller) return; // a seller that no longer exists is not this rule's case (assertReferenceExists answers it)
  if (seller.is_admin) return;
  if (seller.stripe_onboarding_status === 'complete') return;
  throw new HttpError('Set up payouts before charging for a product.', 403, { code: ERROR_CODES.PAYOUTS_REQUIRED_TO_CHARGE });
}

// #5160 (owner revised, 2026-12-08): a priced product whose seller has no complete payout account is "not on sale yet":
// saved, but not in what shoppers or builders read, and not buyable. One derived state, read from the seller's payout
// status each time (no second flag to drift), so it goes on sale by itself the moment the account is complete. Free
// products, seller-less products (the built-ins) and an admin seller's products are never off sale, and a seller still
// sees their own (My products says so beside each). Returns null when the rule is off (same switch as above), else a SQL
// condition on `templateAlias` and its bindings; a caller adds it with AND to a list a shopper or builder reads.
export function onSaleCondition(env, ownerUserId = null, templateAlias = 'catalog_templates') {
  if (!payoutsRequiredToCharge(env)) return null;
  const t = templateAlias;
  const own = ownerUserId ? `OR ${t}.seller_id IN (SELECT seller_id FROM sellers WHERE user_id = ?)` : '';
  return {
    sql: `(${t}.price_cents IS NULL OR ${t}.price_cents <= 0 OR ${t}.seller_id IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM sellers ps LEFT JOIN users pu ON pu.user_id = ps.user_id
        WHERE ps.seller_id = ${t}.seller_id AND ps.stripe_onboarding_status != 'complete' AND COALESCE(pu.is_admin, 0) = 0
      ) ${own})`,
    bindings: ownerUserId ? [ownerUserId] : [],
  };
}

// Of these catalog rows, the ids that are not on sale yet (same definition as onSaleCondition, read per seller), for the
// rows a seller sees of their own so the client can say so. Only meaningful while the rule is on.
export async function notOnSaleTemplateIds(db, rows) {
  const priced = rows.filter((row) => row.seller_id && row.price_cents > 0);
  if (priced.length === 0) return new Set();
  const sellerIds = [...new Set(priced.map((row) => row.seller_id))];
  const { results } = await db.prepare(
    `SELECT sellers.seller_id FROM sellers LEFT JOIN users ON users.user_id = sellers.user_id
      WHERE sellers.seller_id IN (${sellerIds.map(() => '?').join(',')})
        AND sellers.stripe_onboarding_status != 'complete' AND COALESCE(users.is_admin, 0) = 0`,
  ).bind(...sellerIds).all();
  const unpaid = new Set(results.map((row) => row.seller_id));
  return new Set(priced.filter((row) => unpaid.has(row.seller_id)).map((row) => row.template_id));
}

// #5160: the catalog rows of not-on-sale products that this builder has placed on their own lándlets, so Build can draw
// each where it stands as a ghost (the builder "has full information": an empty spot with no explanation is what that
// rule exists to prevent). Nothing here reaches a shopper: the list that carries it is the builder's own read, a
// shopper's Shop skips a notOnSale product, and the far view and the published version leave it out on the server.
// Suspended and permanently closed sellers have their own removal and are not repeated here.
export async function placedNotOnSaleRows(db, env, builderId) {
  const rule = onSaleCondition(env, null, 't');
  if (!rule || !builderId) return [];
  const { results } = await db.prepare(`
    SELECT t.* FROM catalog_templates t
    WHERE t.delisted_at IS NULL AND NOT ${rule.sql}
      AND t.template_id IN (
        SELECT pi.template_id FROM placed_instances pi
        JOIN landlets l ON l.landlet_id = pi.landlet_id WHERE l.owner_builder_id = ?
      )
      AND NOT EXISTS (
        SELECT 1 FROM sellers s JOIN account_suspensions a ON a.user_id = s.user_id
          AND a.lifted_at IS NULL AND a.escalated_at IS NULL WHERE s.seller_id = t.seller_id
      )
      AND NOT EXISTS (SELECT 1 FROM closed_sellers c WHERE c.seller_id = t.seller_id)
    LIMIT 200
  `).bind(builderId).all();
  return results;
}
