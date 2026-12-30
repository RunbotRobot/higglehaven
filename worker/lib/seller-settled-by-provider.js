// #6007: a seller whose sales were paid to their bank by the provider's own schedule could never delete their account. Deletion is refused
// while a real-money sale has no `paid_out_at` and `stripe_payout_id` (the DELETE's own NOT EXISTS, which keeps it atomic against a payout
// starting at the same moment: #732, #745), and only the old Cash out ever set them. With the provider paying every account each day, the
// money is gone from the seller's balance and the order rows stay unmarked for good.
//
// This runs just BEFORE the deletion statements are built and only ever RELAXES the guard, by marking orders it has just proved settled with
// the same two columns the guard reads (so the guard itself is not touched). It writes nothing itself: it hands back statements for the deletion's own
// batch, a mark in front of the DELETE and an undo behind it that clears the mark again when the seller is still there, so a refused deletion
// leaves every order refundable as before (second read of #6013, finding 1). Only the orders it listed BEFORE asking the provider are marked, so a
// sale whose Transfer landed after the provider's answer is not covered by it and keeps blocking (finding 2). An order counts as settled by the provider only when ALL hold:
//   - it already has a Transfer (`stripe_transfer_id`): its money was in the seller's balance. An order with no Transfer yet (a physical order
//     held until delivery, a held share) shows a zero balance too, while the platform still owes it, so it is never marked;
//   - it is a real-money sale of this seller that is not refunded, not claimed by a Cash out (a claim in flight keeps its own mark), and not marked;
//   - the seller has no share held for payout set-up (#5272);
//   - the provider says the seller's balance holds nothing (available and pending, dollars only; a negative one owes the platform, and holds
//     nothing for the seller), and no payout of theirs is pending or on its way.
// If the provider cannot be asked while there are orders that could be marked, deletion is refused with "try again", never decided on a guess.
// Marked `stripe_payout_id = 'provider-schedule'`; such an order can no longer be refunded from Orders, as one paid out by Cash out cannot.
import { HttpError, ERROR_CODES } from './http.js';
const CHUNK = 90;
import { stripeConfigured, stripeRequest } from '../index.js';

export const PROVIDER_SCHEDULE_PAYOUT_MARK = 'provider-schedule';

const holdsNothing = (entries) => (entries || []).every((entry) => entry?.currency === 'usd' && Number(entry.amount) <= 0);

// The proof both the deletion and the Payouts screen use: the ids of this seller's orders the provider's own schedule has paid out, listed BEFORE
// the provider is asked ([] when it cannot be proved). Throws the provider's error when it cannot be asked while there are orders to prove.
export async function provenSettledOrderIds(env, db, sellerId) {
  if (!env || !stripeConfigured(env)) return [];
  const { results: candidates } = await db.prepare(`
    SELECT purchase_id FROM purchases
    WHERE seller_id = ? AND payment_intent_id IS NOT NULL AND refunded_at IS NULL AND paid_out_at IS NULL AND stripe_payout_id IS NULL
      AND stripe_transfer_id IS NOT NULL
  `).bind(sellerId).all();
  if (!candidates.length) return [];
  const seller = await db.prepare('SELECT stripe_account_id FROM sellers WHERE seller_id = ?').bind(sellerId).first();
  if (!seller?.stripe_account_id) return [];
  if (await db.prepare("SELECT 1 AS ok FROM held_seller_shares WHERE seller_id = ? AND state = 'held' LIMIT 1").bind(sellerId).first()) return [];
  const balance = await stripeRequest(env, 'GET', 'balance', undefined, undefined, seller.stripe_account_id);
  const payouts = await stripeRequest(env, 'GET', 'payouts?limit=10', undefined, undefined, seller.stripe_account_id);
  if (!Array.isArray(balance?.available) || !Array.isArray(balance?.pending) || !Array.isArray(payouts?.data)) return [];
  if (!holdsNothing(balance.available) || !holdsNothing(balance.pending)) return [];
  if (payouts.data.some((payout) => payout?.status === 'pending' || payout?.status === 'in_transit')) return [];
  return candidates.map((row) => row.purchase_id);
}

export async function settledByProviderStatements(env, db, sellerId) {
  const none = { mark: [], undo: [] };
  let ids;
  try {
    ids = await provenSettledOrderIds(env, db, sellerId);
  } catch (error) {
    console.error('seller deletion: the provider could not be asked, nothing was marked', sellerId, error?.message || error);
    throw new HttpError('We could not check with Stripe whether your sales have been paid out just now, so nothing was deleted. Try again in a moment.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
  }
  if (!ids.length) return none;
  const mark = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    mark.push(db.prepare(`
      UPDATE purchases SET paid_out_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), stripe_payout_id = ?
      WHERE seller_id = ? AND purchase_id IN (${chunk.map(() => '?').join(', ')})
        AND payment_intent_id IS NOT NULL AND refunded_at IS NULL AND paid_out_at IS NULL AND stripe_payout_id IS NULL
        AND stripe_transfer_id IS NOT NULL
    `).bind(PROVIDER_SCHEDULE_PAYOUT_MARK, sellerId, ...chunk));
  }
  // Behind the DELETE: when the seller is still there the deletion did not happen, so the mark is taken back.
  const undo = [db.prepare(`
    UPDATE purchases SET paid_out_at = NULL, stripe_payout_id = NULL
    WHERE seller_id = ? AND stripe_payout_id = ? AND EXISTS (SELECT 1 FROM sellers WHERE seller_id = ?)
  `).bind(sellerId, PROVIDER_SCHEDULE_PAYOUT_MARK, sellerId)];
  return { mark, undo };
}
