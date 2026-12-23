// #5272 leaf 2 (design on the issue): the database side of a held sale. A seller who has not finished payout set-up may still sell while
// HELD_SALES_ENABLED is on (off by default, the owner's yes): the buyer is charged on the platform with nothing transferred, and the seller's
// part is recorded here until they finish set-up and the late Transfer is made (a later leaf). The rules (caps, states) are in held-sales-state.js.
import { HELD_CAP_CENTS, HELD_CAP_SALES, HELD_STATES, heldSalesEnabled, canHoldAnother } from './held-sales-state.js';

// What a held sale owes the seller: the whole charge on the goods and shipping less the commission, the same amount a normal sale's
// transfer carries (`totalCents - commissionCents`; sales tax stays with the platform).
export function heldShareCentsFor(totalCents, commissionCents) {
  const share = Number(totalCents) - Number(commissionCents);
  return Number.isInteger(share) && share >= 0 ? share : 0;
}

// Whether a priced product of this seller is sold as a held sale to this buyer right now: the switch is on, the seller is a real one
// whose payout set-up is not complete and who is not an admin, and the buyer is an ordinary one (an admin buyer keeps the no-card test
// path they have always had). The caps are checked separately, with the real amount, by `assertCanHold`.
export async function sellerIsHeldEligible(env, db, { user, template, seller }) {
  if (!heldSalesEnabled(env)) return false;
  if (!seller || !template?.seller_id || !(template.price_cents > 0)) return false;
  if (seller.stripe_onboarding_status === 'complete' || user?.is_admin) return false;
  const row = await db.prepare('SELECT is_admin FROM users WHERE user_id = ?').bind(seller.user_id).first();
  return !(row && row.is_admin === 1);
}

export async function heldTotalsFor(db, sellerId) {
  const row = await db.prepare(
    'SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS cents FROM held_seller_shares WHERE seller_id = ? AND state = ?',
  ).bind(sellerId, HELD_STATES.HELD).first();
  return { heldCount: row?.n ?? 0, heldCents: row?.cents ?? 0 };
}

// True when the seller can take one more held sale of `shareCents` (the caps of held-sales-state.js).
export async function canTakeHeldSale(db, sellerId, shareCents) {
  const totals = await heldTotalsFor(db, sellerId);
  return canHoldAnother({ ...totals, shareCents });
}

// The ledger row, written in the same batch as the order it belongs to so one cannot exist without the other. INSERT OR IGNORE on the
// order id: a second delivery of the same payment changes nothing.
export function heldShareStatement(db, { purchaseId, sellerId, amountCents }) {
  return db.prepare(
    `INSERT OR IGNORE INTO held_seller_shares (purchase_id, seller_id, amount_cents, state) VALUES (?, ?, ?, '${HELD_STATES.HELD}')`,
  ).bind(purchaseId, sellerId, amountCents);
}

// SQL: whether a seller aliased `sellerAlias` has reached a cap, so its products go back to "not on sale yet" ("Set up payouts to sell
// more"). By the dollar figure it is "no room for any further share"; the exact refusal for one particular sale is `canTakeHeldSale`.
export function heldCapReachedSql(sellerAlias) {
  return `((SELECT COUNT(*) FROM held_seller_shares hs WHERE hs.seller_id = ${sellerAlias}.seller_id AND hs.state = 'held') >= ${HELD_CAP_SALES}
    OR (SELECT COALESCE(SUM(hs2.amount_cents), 0) FROM held_seller_shares hs2 WHERE hs2.seller_id = ${sellerAlias}.seller_id AND hs2.state = 'held') >= ${HELD_CAP_CENTS})`;
}
