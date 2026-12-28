// #5141, #5921: taking back from a seller, at Stripe, what they were sent for an order whose money the platform has lost: a
// bank payment returned by the buyer's bank (worker/lib/bank-returns.js) or a card dispute (worker/lib/dispute-recovery.js).
// Moved here from bank-returns.js so both use one piece of code; a bank return asks for exactly what it asked for before.
//
// How a seller was sent their share decides what is reversed:
//   - one product bought alone was a destination charge: Stripe sent the seller the whole charge and took the platform's share
//     back out of it as an application fee. The transfer is reversed for the price part still standing and the fee refunded
//     for the commission's share of it, the same two calls a refund makes, which leaves any sales tax where it is;
//   - a line of a cart, and a sale put on a tab, was a Transfer of the seller's share itself: that is reversed, no fee;
//   - a sale held for a seller without payouts (#5272) was a charge on the platform and, once their payouts were complete, a
//     late Transfer of the share: that is reversed if it was made, and there is nothing at the seller if it was not.
//
// Our sellers' accounts have the platform bearing their losses (`controller.losses.payments: application`), and for those
// Stripe reverses a transfer the balance does not cover and leaves the seller's balance below zero (the walk of 2026-12-18,
// e2e/bank-payment-real-stripe.test.mjs). So a reversal nearly always lands; what Stripe refuses is recorded by the caller.
//
// Safe to run again: the reversal carries a mark (`markKey: markValue` in its metadata) and one already carrying it is
// returned as made, and each Stripe call has its own idempotency key. A failure to reach Stripe throws; a refusal by Stripe
// is an answer.
import { HttpError } from './http.js';
import { stripeRequest } from '../index.js';
import { purchaseSellerShareCents } from './seller-payouts-tax.js';

// A refusal: Stripe answered, and its answer is one that asking again will not change (a transfer that does not exist or
// has nothing left to reverse; a seller's short balance is not one, see above). A rate limit, a conflict with a concurrent
// request, an auth failure or a 5xx is not: those throw, the webhook fails, and Stripe's redelivery asks again.
export const isStripeRefusal = (err) => err instanceof HttpError && [400, 402, 404].includes(err.providerStatus);

async function reverseMarked(env, transferId, purchaseId, wantedCents, how) {
  const id = encodeURIComponent(transferId);
  const reversals = await stripeRequest(env, 'GET', `transfers/${id}/reversals?limit=100`);
  const landed = (reversals?.data || []).find((r) => r?.metadata?.[how.markKey] === how.markValue);
  if (landed) return { reversedCents: Number(landed.amount) || 0, refused: false };
  const transfer = await stripeRequest(env, 'GET', `transfers/${id}`);
  const remainingCents = Number.isFinite(transfer?.amount) ? transfer.amount - (Number(transfer.amount_reversed) || 0) : wantedCents;
  const amountCents = Math.min(wantedCents, Math.max(0, remainingCents));
  if (amountCents <= 0) return { reversedCents: 0, refused: false };
  try {
    await stripeRequest(env, 'POST', `transfers/${id}/reversals`, { amount: amountCents, metadata: { purchaseId, [how.markKey]: how.markValue } }, how.reversalKey);
  } catch (err) {
    if (!isStripeRefusal(err)) throw err;
    console.error(`${how.label}: the seller's transfer could not be reversed`, purchaseId, err.message);
    return { reversedCents: 0, refused: true };
  }
  return { reversedCents: amountCents, refused: false };
}

const stateOf = (reversedCents, wantedCents, refused) => (refused || reversedCents === 0 ? 'not_recovered' : reversedCents < wantedCents ? 'partly' : 'recovered');

// Takes back what the seller was sent for `purchase`, as far as Stripe allows.
//   how.markKey, how.markValue   the mark the reversal carries, so a rerun can see it landed
//   how.reversalKey, how.feeKey  the idempotency keys of the reversal and of the fee refund
//   how.label                    what the log lines start with
//   how.fraction                 the part of what stands that is asked back (1 unless the money lost was only part of the charge)
// Returns { recoveredCents, sellerShareCents, state }: what the seller is out, what they held of the part asked back, and
// 'recovered' | 'partly' | 'not_recovered' | 'nothing_to_recover'.
export async function recoverSellerShare(env, purchase, how) {
  const fraction = Number.isFinite(how.fraction) ? Math.min(1, Math.max(0, how.fraction)) : 1;
  const sellerShareCents = Math.round(purchaseSellerShareCents(purchase) * fraction);
  const nothing = { recoveredCents: 0, sellerShareCents: 0, state: 'nothing_to_recover' };
  if (!purchase.seller_id || !purchase.payment_intent_id || sellerShareCents <= 0) return nothing;
  // #5272: a held sale. Its late Transfer is found by the stored id or, when a sweep sent it a moment ago, by its group.
  const held = await env.DB.prepare('SELECT state FROM held_seller_shares WHERE purchase_id = ?').bind(purchase.purchase_id).first();
  if (held) {
    let transferId = purchase.stripe_transfer_id;
    if (!transferId) {
      const found = await stripeRequest(env, 'GET', `transfers?transfer_group=${encodeURIComponent(`held-${purchase.purchase_id}`)}&limit=1`);
      transferId = found?.data?.[0]?.id || null;
    }
    if (!transferId) return nothing; // still held: nothing was sent, and an order that no longer stands is never paid late
    const { reversedCents, refused } = await reverseMarked(env, transferId, purchase.purchase_id, sellerShareCents, how);
    return { recoveredCents: reversedCents, sellerShareCents, state: stateOf(reversedCents, sellerShareCents, refused) };
  }
  if (purchase.basket_order_id) {
    // A cart line whose transfer was never made has nothing at the seller to take back (and, being refunded now, is never
    // transferred later: the retry only looks at lines that still stand).
    if (!purchase.stripe_transfer_id) return nothing;
    const { reversedCents, refused } = await reverseMarked(env, purchase.stripe_transfer_id, purchase.purchase_id, sellerShareCents, how);
    return { recoveredCents: reversedCents, sellerShareCents, state: stateOf(reversedCents, sellerShareCents, refused) };
  }
  const intent = await stripeRequest(env, 'GET', `payment_intents/${encodeURIComponent(purchase.payment_intent_id)}?expand[]=latest_charge`);
  const charge = intent?.latest_charge && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  const transferId = typeof charge?.transfer === 'string' ? charge.transfer : charge?.transfer?.id;
  const feeId = typeof charge?.application_fee === 'string' ? charge.application_fee : charge?.application_fee?.id;
  if (!transferId) return nothing; // Stripe had not sent the seller anything for it
  // The price part still standing (an earlier partial refund already reversed its own part), and the commission on it.
  const fullShareCents = purchase.total_cents - purchase.commission_cents;
  const standingPriceCents = fullShareCents > 0 ? Math.round((purchase.total_cents * sellerShareCents) / fullShareCents) : 0;
  const { reversedCents, refused } = await reverseMarked(env, transferId, purchase.purchase_id, standingPriceCents, how);
  if (refused || reversedCents === 0) return { recoveredCents: 0, sellerShareCents, state: 'not_recovered' };
  const feeBackCents = purchase.total_cents > 0 ? Math.round((purchase.commission_cents * reversedCents) / purchase.total_cents) : 0;
  let feeReturnedCents = 0;
  if (feeBackCents > 0 && feeId) {
    try {
      await stripeRequest(env, 'POST', `application_fees/${encodeURIComponent(feeId)}/refunds`, { amount: feeBackCents }, how.feeKey);
      feeReturnedCents = feeBackCents;
    } catch (err) {
      if (!isStripeRefusal(err)) throw err;
      // The seller's transfer came back whole but their commission was not handed back to them: logged for a person, and
      // the record the caller writes says what the seller is actually out.
      console.error(`${how.label}: the commission could not be handed back to the seller after their transfer was reversed`, purchase.purchase_id, err.message);
    }
  }
  const recoveredCents = reversedCents - feeReturnedCents;
  return { recoveredCents, sellerShareCents, state: reversedCents < standingPriceCents ? 'partly' : 'recovered' };
}
