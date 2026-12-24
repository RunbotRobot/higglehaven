// #5272 leaf 2 (design on the issue): the database side of a held sale. A seller who has not finished payout set-up may still sell while
// HELD_SALES_ENABLED is on (off by default, the owner's yes): the buyer is charged on the platform with nothing transferred, and the seller's
// part is recorded here until they finish set-up and the late Transfer is made (a later leaf). The rules (caps, states) are in held-sales-state.js.
import { HELD_CAP_CENTS, HELD_CAP_SALES, HELD_STATES, heldSalesEnabled, canHoldAnother, holdExpired, heldAgeDays } from './held-sales-state.js';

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
  // A held sale is for a seller who is still setting up. An account Stripe has stopped (`action_needed`: Stripe gave a reason for
  // disabling it, which covers an account it rejected) is not sold from, exactly as before held sales existed: money held for an
  // account Stripe will not pay could never be sent. What was already held for them stays held and is paid if they are cleared.
  if (seller.stripe_onboarding_status === 'action_needed') return false;
  const row = await db.prepare('SELECT is_admin FROM users WHERE user_id = ?').bind(seller.user_id).first();
  if (row && row.is_admin === 1) return false;
  // The owner returned this seller's held sales to the buyers (held-sales-return.js): no second round until payout set-up is complete.
  return !(await db.prepare('SELECT 1 AS ok FROM held_returned_sellers WHERE seller_id = ?').bind(seller.seller_id).first());
}

export const HELD_CAP_MESSAGE = 'This seller has reached the most they can sell before setting up payouts.';

export async function heldTotalsFor(db, sellerId) {
  const row = await db.prepare(
    'SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS cents, MIN(created_at) AS oldest FROM held_seller_shares WHERE seller_id = ? AND state = ?',
  ).bind(sellerId, HELD_STATES.HELD).first();
  return { heldCount: row?.n ?? 0, heldCents: row?.cents ?? 0, oldestAt: row?.oldest ?? null };
}

// True when the seller can take one more held sale of `shareCents`: the caps of held-sales-state.js, and, when a longest hold is set
// (`maxDays`, from heldMaxDays(env)), no held sale of theirs older than it.
export async function canTakeHeldSale(db, sellerId, shareCents, maxDays = null) {
  const totals = await heldTotalsFor(db, sellerId);
  if (totals.heldCount > 0 && holdExpired(heldAgeDays(totals.oldestAt), maxDays)) return false;
  return canHoldAnother({ ...totals, shareCents });
}

// #5272, the cart: a cart is one payment, so a seller's held lines in it are counted together and on top of what is already held for them.
// `heldLines` are the cart's lines that would be sold as held, in cart order: [{ key, sellerId, shareCents }]. Returns the keys of the
// lines the caps (or the longest hold) leave no room for. The first-sale rule is a single purchase's: a seller with nothing held can
// take one sale whatever its size, which is one line, not a whole cart.
export async function heldCartLinesRefused(db, heldLines, maxDays = null) {
  const refused = new Set();
  const running = new Map();
  for (const line of heldLines) {
    if (!running.has(line.sellerId)) {
      const totals = await heldTotalsFor(db, line.sellerId);
      running.set(line.sellerId, { heldCents: totals.heldCents, heldCount: totals.heldCount, stopped: totals.heldCount > 0 && holdExpired(heldAgeDays(totals.oldestAt), maxDays) });
    }
    const seller = running.get(line.sellerId);
    if (seller.stopped || !canHoldAnother({ heldCents: seller.heldCents, heldCount: seller.heldCount, shareCents: line.shareCents })) { refused.add(line.key); continue; }
    seller.heldCents += line.shareCents;
    seller.heldCount += 1;
  }
  return refused;
}

// Whether this seller's priced products are on sale right now as held sales, for what the seller is told (the price step's note, #5160):
// the switch is on, they are still setting up (not complete, not stopped by Stripe), their held sales were never returned, and neither a
// cap nor the longest hold has stopped them. The same conditions `sellerIsHeldEligible` and `heldStoppedSql` apply to a purchase and a list.
export async function sellerOnSaleAsHeld(env, db, seller, maxDays = null) {
  if (!heldSalesEnabled(env) || !seller) return false;
  if (seller.stripe_onboarding_status === 'complete' || seller.stripe_onboarding_status === 'action_needed') return false;
  if (await db.prepare('SELECT 1 AS ok FROM held_returned_sellers WHERE seller_id = ?').bind(seller.seller_id).first()) return false;
  return !heldSellingStopped(await heldTotalsFor(db, seller.seller_id), maxDays);
}

// Whether nothing more can be held for this seller right now, for what the seller is shown: a cap is reached (by the dollar figure, no
// room for any further share) or their oldest held sale has passed the longest hold.
export function heldSellingStopped(totals, maxDays = null) {
  if (!(totals?.heldCount > 0)) return false;
  return totals.heldCount >= HELD_CAP_SALES || totals.heldCents >= HELD_CAP_CENTS || holdExpired(heldAgeDays(totals.oldestAt), maxDays);
}

// The ledger row, written in the same batch as the order it belongs to so one cannot exist without the other. INSERT OR IGNORE on the
// order id: a second delivery of the same payment changes nothing.
export function heldShareStatement(db, { purchaseId, sellerId, amountCents }) {
  return db.prepare(
    `INSERT OR IGNORE INTO held_seller_shares (purchase_id, seller_id, amount_cents, state) VALUES (?, ?, ?, '${HELD_STATES.HELD}')`,
  ).bind(purchaseId, sellerId, amountCents);
}

// SQL: whether nothing more can be held for a seller aliased `sellerAlias`, so its products go back to "not on sale yet" ("Set up payouts
// to sell more"): a cap is reached (by the dollar figure it is "no room for any further share"; the exact refusal for one particular sale
// is `canTakeHeldSale`), or, when a longest hold is set, a held sale of theirs is older than it. `maxDays` is heldMaxDays(env): null or a
// whole number, never text from a request, so it is safe to write into the statement. A seller whose held sales the owner returned to the
// buyers (held_returned_sellers) is stopped too, whatever is or is not held for them now.
export function heldStoppedSql(sellerAlias, maxDays = null) {
  const expired = Number.isInteger(maxDays) && maxDays > 0
    ? `
    OR EXISTS (SELECT 1 FROM held_seller_shares hs3 WHERE hs3.seller_id = ${sellerAlias}.seller_id AND hs3.state = 'held'
      AND hs3.created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${maxDays} days'))`
    : '';
  return `((SELECT COUNT(*) FROM held_seller_shares hs WHERE hs.seller_id = ${sellerAlias}.seller_id AND hs.state = 'held') >= ${HELD_CAP_SALES}
    OR (SELECT COALESCE(SUM(hs2.amount_cents), 0) FROM held_seller_shares hs2 WHERE hs2.seller_id = ${sellerAlias}.seller_id AND hs2.state = 'held') >= ${HELD_CAP_CENTS}${expired}
    OR EXISTS (SELECT 1 FROM held_returned_sellers hr WHERE hr.seller_id = ${sellerAlias}.seller_id)
    OR ${sellerAlias}.stripe_onboarding_status = 'action_needed')`; // an account Stripe has stopped is not sold from (sellerIsHeldEligible)
}
