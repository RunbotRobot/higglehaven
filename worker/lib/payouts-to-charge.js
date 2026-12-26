// #5160 (owner, 2026-12-08, revised the same evening): a seller may add and price products at any time. A priced product whose seller
// has no complete payout account is "not on sale yet" (see onSaleCondition below), never refused at save: a seller who is told no
// moves on, and one who is told the state plainly sets payouts up when they want to. Free products need no payouts at all.
//
// On unless PAYOUTS_REQUIRED_TO_CHARGE is the string 'false' (the vitest bindings and e2e/run-all.mjs pin it off for the
// many fixtures that seed priced products for sellers with no payout account; the tests of this rule turn it on).

import { heldSalesEnabled, heldMaxDays } from './held-sales-state.js';
import { heldStoppedSql } from './held-sales.js';
import { hasShippingCostOf } from './shipping-address.js';

// #5829: the same switch purchase-creation.js reads (shippingCostsEnabled), read here directly so this file does not import it back.
const shippingCostsOn = (env) => env?.SHIPPING_COSTS_ENABLED === 'true';

export function payoutsRequiredToCharge(env) {
  return env?.PAYOUTS_REQUIRED_TO_CHARGE !== 'false';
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
  // #5272: with held sales on, a seller still setting up payouts is on sale until a cap is reached or their oldest held sale passes the
  // longest hold, when one is set (then "not on sale yet" again).
  const heldOn = heldSalesEnabled(env);
  // #5829: a product priced 0 whose shipping costs something is priced (its charge is the shipping): "Charging needs payouts". The SQL
  // twin of hasShippingCostOf (worker/lib/shipping-address.js) for the stored cost fields (a positive zone amount or US-region amount) on
  // a physical product; it ignores whether the zone is one the product still ships to, which the save path does not allow to differ.
  // CASE, not AND: SQLite does not promise left-to-right evaluation of AND, and json_each on a malformed metadata_json would make the whole
  // catalog query throw (second read of #5834).
  const costsToSend = shippingCostsOn(env)
    ? `(CASE WHEN json_valid(COALESCE(${t}.metadata_json, '{}')) THEN (
        COALESCE(${t}.category, '') NOT IN ('avatar', 'animation')
        AND COALESCE(json_extract(COALESCE(${t}.metadata_json, '{}'), '$.digitalGoodDisclaimer'), 0) IN (0, '')
        AND (EXISTS (SELECT 1 FROM json_each(COALESCE(${t}.metadata_json, '{}'), '$.shippingZoneCosts') zc WHERE zc.type IN ('integer', 'real') AND zc.value > 0)
          OR EXISTS (SELECT 1 FROM json_each(COALESCE(${t}.metadata_json, '{}'), '$.shippingUsRegionCosts') rc WHERE rc.type IN ('integer', 'real') AND rc.value > 0))
      ) ELSE 0 END)`
    : '0';
  return {
    sql: `(${t}.price_cents IS NULL OR (${t}.price_cents <= 0 AND NOT ${costsToSend}) OR ${t}.seller_id IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM sellers ps LEFT JOIN users pu ON pu.user_id = ps.user_id
        WHERE ps.seller_id = ${t}.seller_id AND ps.stripe_onboarding_status != 'complete' AND COALESCE(pu.is_admin, 0) = 0
          ${heldOn ? `AND ${heldStoppedSql('ps', heldMaxDays(env))}` : ''}
      ) ${own})`,
    bindings: ownerUserId ? [ownerUserId] : [],
  };
}

// Of these catalog rows, the ids that are not on sale yet (same definition as onSaleCondition, read per seller), for the
// rows a seller sees of their own so the client can say so. Only meaningful while the rule is on.
export async function notOnSaleTemplateIds(db, rows, env = null) {
  // #5829: a product priced 0 whose shipping costs something counts as priced (see onSaleCondition).
  const priced = rows.filter((row) => row.seller_id && (row.price_cents > 0 || (row.price_cents <= 0 && shippingCostsOn(env) && hasShippingCostOf(row))));
  if (priced.length === 0) return new Set();
  const sellerIds = [...new Set(priced.map((row) => row.seller_id))];
  const { results } = await db.prepare(
    `SELECT sellers.seller_id FROM sellers LEFT JOIN users ON users.user_id = sellers.user_id
      WHERE sellers.seller_id IN (${sellerIds.map(() => '?').join(',')})
        AND sellers.stripe_onboarding_status != 'complete' AND COALESCE(users.is_admin, 0) = 0
        ${heldSalesEnabled(env) ? `AND ${heldStoppedSql('sellers', heldMaxDays(env))}` : ''}`, // #5272: with held sales on, only a seller at a cap or past the longest hold is not on sale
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
