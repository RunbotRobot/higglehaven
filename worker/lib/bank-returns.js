// #5141 (part of #5126): what happens to the seller's money when a buyer's bank returns a payment that had arrived.
//
// Stripe's test mode (#5393) showed a bank return is a dispute lost at once: the platform is debited the whole payment and a
// fee, and Stripe takes nothing back from the seller. The existing reversal (worker/lib/stripe.js) already cancels the order
// in our records. This takes the seller's share back at Stripe, so that a returned payment costs the platform the fee and
// nothing more, and records what happened for each order in `bank_returns` (migration 0283).
//
// What cannot be taken back (Stripe reverses a transfer only while the seller's balance covers it) is recorded as not
// recovered. That amount is the platform's exposure: it is shown to the owner and nothing further is done by a rule
// (owner decision, #4422, "where the platform itself would pay").
//
// One product was a destination charge: Stripe sent the seller the whole charge and took the platform's share back out of
// it as an application fee. So the transfer is reversed for the price part still standing and the fee refunded for the
// commission's share of it, the same two calls a refund makes (refundTaxedSinglePurchase), which leaves any sales tax where
// it is. A cart's line was a transfer of the seller's share itself, so that is reversed and there is no fee to refund.
//
// Safe to run again: a row that is already written is returned as it is, each Stripe call has its own idempotency key, and
// the reversal carries the order's id so a rerun can see it landed. A failure to reach Stripe throws, so the webhook is
// redelivered and nothing has been marked; a refusal by Stripe is an answer, and is recorded.
import { HttpError } from './http.js';
import { stripeRequest } from '../index.js';
import { purchaseSellerShareCents } from './seller-payouts-tax.js';

// A refusal: Stripe answered, and its answer is one that asking again will not change (the seller's balance does not cover a
// reversal, a transfer that does not exist). A rate limit, a conflict with a concurrent request, an auth failure or a 5xx is
// not: those throw, the webhook fails, and Stripe's redelivery asks again.
const isRefusal = (err) => err instanceof HttpError && [400, 402, 404].includes(err.providerStatus);

async function reverseForBankReturn(env, transferId, purchaseId, wantedCents) {
  const id = encodeURIComponent(transferId);
  const reversals = await stripeRequest(env, 'GET', `transfers/${id}/reversals?limit=100`);
  const landed = (reversals?.data || []).find((r) => r?.metadata?.bankReturnFor === purchaseId);
  if (landed) return { reversedCents: Number(landed.amount) || 0, refused: false };
  const transfer = await stripeRequest(env, 'GET', `transfers/${id}`);
  const remainingCents = Number.isFinite(transfer?.amount) ? transfer.amount - (Number(transfer.amount_reversed) || 0) : wantedCents;
  const amountCents = Math.min(wantedCents, Math.max(0, remainingCents));
  if (amountCents <= 0) return { reversedCents: 0, refused: false };
  try {
    await stripeRequest(env, 'POST', `transfers/${id}/reversals`, { amount: amountCents, metadata: { purchaseId, bankReturnFor: purchaseId } }, `bank-return-reversal:${purchaseId}`);
  } catch (err) {
    if (!isRefusal(err)) throw err;
    console.error('bank return: the seller\'s transfer could not be reversed', purchaseId, err.message);
    return { reversedCents: 0, refused: true };
  }
  return { reversedCents: amountCents, refused: false };
}

// Takes back what the seller was sent for `purchase`, as far as Stripe allows. Returns { recoveredCents, sellerShareCents, state }.
async function recoverSellerShare(env, purchase) {
  const sellerShareCents = purchaseSellerShareCents(purchase);
  const nothing = { recoveredCents: 0, sellerShareCents: Math.max(0, sellerShareCents), state: 'nothing_to_recover' };
  if (!purchase.seller_id || !purchase.payment_intent_id || sellerShareCents <= 0) return { ...nothing, sellerShareCents: 0 };
  if (purchase.basket_order_id) {
    // A cart line whose transfer was never made has nothing at the seller to take back (and, being refunded now, is never
    // transferred later: the retry only looks at lines that still stand).
    if (!purchase.stripe_transfer_id) return { ...nothing, sellerShareCents: 0 };
    const { reversedCents, refused } = await reverseForBankReturn(env, purchase.stripe_transfer_id, purchase.purchase_id, sellerShareCents);
    return { recoveredCents: reversedCents, sellerShareCents, state: refused || reversedCents === 0 ? 'not_recovered' : reversedCents < sellerShareCents ? 'partly' : 'recovered' };
  }
  const intent = await stripeRequest(env, 'GET', `payment_intents/${encodeURIComponent(purchase.payment_intent_id)}?expand[]=latest_charge`);
  const charge = intent?.latest_charge && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  const transferId = typeof charge?.transfer === 'string' ? charge.transfer : charge?.transfer?.id;
  const feeId = typeof charge?.application_fee === 'string' ? charge.application_fee : charge?.application_fee?.id;
  if (!transferId) return { ...nothing, sellerShareCents: 0 }; // Stripe had not sent the seller anything for it
  // The price part still standing (an earlier partial refund already reversed its own part), and the commission on it.
  const fullShareCents = purchase.total_cents - purchase.commission_cents;
  const standingPriceCents = fullShareCents > 0 ? Math.round((purchase.total_cents * sellerShareCents) / fullShareCents) : 0;
  const { reversedCents, refused } = await reverseForBankReturn(env, transferId, purchase.purchase_id, standingPriceCents);
  if (refused || reversedCents === 0) return { recoveredCents: 0, sellerShareCents, state: 'not_recovered' };
  const feeBackCents = purchase.total_cents > 0 ? Math.round((purchase.commission_cents * reversedCents) / purchase.total_cents) : 0;
  let feeReturnedCents = 0;
  if (feeBackCents > 0 && feeId) {
    try {
      await stripeRequest(env, 'POST', `application_fees/${encodeURIComponent(feeId)}/refunds`, { amount: feeBackCents }, `bank-return-fee:${purchase.purchase_id}`);
      feeReturnedCents = feeBackCents;
    } catch (err) {
      if (!isRefusal(err)) throw err;
      // The seller's transfer came back whole but their commission was not handed back to them: logged for a person, and
      // the record below says what the seller is actually out.
      console.error('bank return: the commission could not be handed back to the seller after their transfer was reversed', purchase.purchase_id, err.message);
    }
  }
  const recoveredCents = reversedCents - feeReturnedCents;
  return { recoveredCents, sellerShareCents, state: reversedCents < standingPriceCents ? 'partly' : 'recovered' };
}

export async function bankReturnFor(db, purchaseId) {
  return db.prepare('SELECT * FROM bank_returns WHERE purchase_id = ?').bind(purchaseId).first();
}

// The whole step for one returned order: take the seller's share back, write the record, return it. `dispute` is the Stripe
// Dispute object from the event (its fee and reason are kept; nothing about a person is read from it).
export async function handleBankReturn(env, purchase, dispute) {
  const db = env.DB;
  const existing = await bankReturnFor(db, purchase.purchase_id);
  if (existing) return existing;
  // An order already refunded in full when the return came has had the seller's share taken back by that refund.
  let outcome;
  if (purchase.refunded_at) {
    outcome = { recoveredCents: 0, sellerShareCents: 0, state: 'nothing_to_recover' };
  } else {
    try {
      outcome = await recoverSellerShare(env, purchase);
    } catch (err) {
      // A refusal while only reading (the payment or the transfer cannot be found at Stripe) must not leave the return
      // unrecorded and the order standing for as long as Stripe redelivers: nothing was recovered, and the record says so.
      if (!isRefusal(err)) throw err;
      console.error('bank return: the seller\'s share could not be looked up at Stripe', purchase.purchase_id, err.message);
      outcome = { recoveredCents: 0, sellerShareCents: Math.max(0, purchaseSellerShareCents(purchase)), state: 'not_recovered' };
    }
  }
  const { recoveredCents, sellerShareCents, state } = outcome;
  const buyer = purchase.buyer_builder_id
    ? await db.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(purchase.buyer_builder_id).first()
    : null;
  const feeCents = Math.max(0, ...((dispute?.balance_transactions || []).map((b) => Number(b?.fee) || 0)), 0);
  const nowIso = new Date().toISOString();
  // What the bank took for this order: its price and tax, less what an earlier refund had already sent back.
  const returnedCents = Math.max(0, purchase.total_cents + (purchase.tax_cents || 0) - (purchase.refunded_amount_cents || 0));
  await db.prepare(`
    INSERT INTO bank_returns
      (purchase_id, payment_intent_id, user_id, seller_id, returned_cents, seller_share_cents, recovered_cents, recovery_state,
       dispute_fee_cents, dispute_reason, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?,
           CASE WHEN EXISTS (SELECT 1 FROM bank_returns WHERE payment_intent_id = ?) THEN 0 ELSE ? END, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM bank_returns WHERE purchase_id = ?)
  `).bind(
    purchase.purchase_id, purchase.payment_intent_id, buyer?.user_id ?? null, purchase.seller_id ?? null, returnedCents, sellerShareCents, recoveredCents, state,
    purchase.payment_intent_id, feeCents, typeof dispute?.reason === 'string' ? dispute.reason.slice(0, 80) : null, nowIso, nowIso,
    purchase.purchase_id,
  ).run();
  return bankReturnFor(db, purchase.purchase_id);
}
