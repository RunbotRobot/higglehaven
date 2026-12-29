// #5924 (leaf 2, #5991): a cart paid from the buyer's own seller earnings. Behind SELLER_SPEND_EARNINGS_ENABLED (off); the owner's switch.
//
// The cart is priced exactly as a bank payment (the bank price, shipping, any Washington sales tax; no card charge, no tab carried), and its
// order is recorded as one priced by bank, with `basket_orders.earnings_account_id` saying the money came from that connected account.
// The money is one ACCOUNT DEBIT at the payment provider for the order's total (POST /v1/charges with the account as `source`: it leaves
// the seller's balance and arrives on the platform's, docs.stripe.com/connect/account-debits). The order is then finished by the code that
// finishes every cart (finalizeBasketPaymentIntent: each line an ordinary order, one Transfer per seller, the receipt), handed the debit in
// the shape of the payment it reads. The provider charges the PLATFORM 1.5% of the debit; the buyer pays the bank price and no more.
//
// Worked example (a seller with $30.00 to spend buys a $20.00 bank-price product): their balance falls to $10.00; the product's seller is
// sent $19.40; the builder is credited $0.20; higglehaven keeps $0.40 and pays the provider $0.30 for the debit.
//
// What can go wrong:
//   - The provider refuses (for any reason; a balance that is short is not one, see 3 below): nothing was taken, the order is closed, the
//     buyer is told in our words.
//   - The answer is lost: it is asked once more under the same key, which cannot take the money twice. Still unknown: the order stays open
//     and is settled later by LOOKING the debit up (settleEarningsOrder), never by asking for it again, so a debit cannot arrive late
//     behind a payment made another way. While it is open, this account's carts cannot be paid for by any means (minutes at most).
//   - A double tap: one open earnings order per account (a unique index), so a second debit cannot start beside the first.
//
// What the provider answered in test mode (e2e/earnings-real-stripe.test.mjs, first run 2026-12-29), for what its pages do not say:
//   1. a debit is found again by its `transfer_group` (GET /v1/charges?transfer_group=): yes;
//   2. the debited money is in the platform's available balance at once, so the sellers' Transfers can follow it: yes (if one is ever
//      refused for want of balance it is retried by the cron, as a cart paid by bank already is);
//   3. a debit the balance cannot cover is NOT refused: one of $99,999.00 from an account holding $29.80 came back succeeded, and left
//      the account below zero. So the balance read before the debit (spendableFor) is the only guard, and the read and the debit are two
//      requests: #6016 is what closes the gap between them, and it comes before any switch;
//   4. the smallest debit: one cent was accepted (a bank payment's minimum is applied here all the same);
//   5. a debit comes back `succeeded` at once: yes (one that came back on its way would be unconfirmed to the buyer, its order would wait
//      for it and never be closed under it; one that came back failed closes the order).
import { HttpError, ERROR_CODES } from './http.js';
import { stripeRequest } from '../index.js';
import { formatCents } from '../../shared/money.js';
import { bankPaymentAvailable } from '../../shared/payment-price.js';
import { orderCodeFor } from './order-code.js';
import { createBasketOrder, cancelPendingBasketOrder } from './basket-orders.js';
import { sellerSpendEarningsEnabled, spendableFor, spendConsentFor, MAX_SPEND_CENTS, SPEND_EARNINGS_CONSENT_VERSION } from './seller-spend-earnings.js';
import { paymentChoiceEnabled, finalizeSucceededPaymentIntent } from './purchase-creation.js';
import { settleEarlierBankPaymentsFor } from './bank-payment-guard.js';
import { finalizeBasketPaymentIntent, priceCartLines, takeFreeCartLines } from './basket-checkout.js';

// An open earnings order whose debit cannot be found is closed once it is this old. No request is still waiting on the provider by then.
export const EARNINGS_SETTLE_AFTER_MS = 15 * 60 * 1000;

// A refusal from the provider is definite (nothing was taken); anything else (a timeout, a 5xx, a 409 or a 429) may have been taken.
const isRefusal = (err) => err instanceof HttpError && Number(err.providerStatus) >= 400 && Number(err.providerStatus) < 500 && ![409, 429].includes(Number(err.providerStatus));
const went = (debit) => !!debit?.id && (debit.status === 'succeeded' || debit.paid === true);

// The debit, in the shape of the payment a cart's finish reads. No `latest_charge`: the sellers' Transfers are made from the platform's
// balance, where the debit put the money (guess 2 above).
export function paymentFromDebit(debit) {
  return { id: debit.id, amount: debit.amount, latest_charge: null, metadata: debit.metadata || {} };
}

// The debit made for this order, or null. Looked up by the order's id, which every debit carries as its transfer group and in its metadata.
export async function findEarningsDebit(env, order) {
  const list = await stripeRequest(env, 'GET', `charges?transfer_group=${encodeURIComponent(order.basket_order_id)}&limit=10`);
  const ours = (list?.data || []).filter((c) => c?.metadata?.basketOrderId === order.basket_order_id && c.amount === order.total_cents);
  // One that went through first, then one still on its way, then one that failed: the most that can be said about this order's money.
  return ours.find(went) || ours.find((c) => c.status !== 'failed') || ours[0] || null;
}

// An open order whose debit is still on its way after this long is written to the admin log, once, so it is seen and not only waited on.
export const EARNINGS_PENDING_LOGGED_AFTER_MS = 24 * 60 * 60 * 1000;

// Settles one open earnings order from what the provider says: 'paid' (the debit went through: the order is finished now), 'closed' (no
// debit, or one that failed, and the order is old enough that none can still arrive) or 'waiting'. Never asks for a debit. Throws if the
// provider cannot be asked.
// A debit that exists and has not failed may still go through (second read of #5998), so its order is never closed under it, however old:
// closing it would leave the buyer debited with no order. It waits, and past a day it is written to the admin log once.
export async function settleEarningsOrder(env, order, nowMs = Date.now()) {
  const debit = order.payment_intent_id
    ? await stripeRequest(env, 'GET', `charges/${encodeURIComponent(order.payment_intent_id)}`)
    : await findEarningsDebit(env, order);
  if (went(debit)) {
    await env.DB.prepare(`UPDATE basket_orders SET payment_intent_id = ? WHERE basket_order_id = ? AND payment_intent_id IS NULL`).bind(debit.id, order.basket_order_id).run();
    await finalizeBasketPaymentIntent(env, paymentFromDebit(debit));
    return 'paid';
  }
  if (debit?.id && debit.status !== 'failed') {
    await env.DB.prepare(`UPDATE basket_orders SET payment_intent_id = ? WHERE basket_order_id = ? AND payment_intent_id IS NULL`).bind(debit.id, order.basket_order_id).run();
    if (Date.parse(order.created_at) < nowMs - EARNINGS_PENDING_LOGGED_AFTER_MS) {
      await env.DB.prepare(`INSERT INTO admin_action_log (log_id, admin_user_id, action_type, target_type, target_id, detail_json)
        SELECT ?, NULL, 'earnings_debit_still_pending', 'basket_order', ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM admin_action_log WHERE action_type = 'earnings_debit_still_pending' AND target_id = ?)`)
        .bind(`admin-action-${crypto.randomUUID()}`, order.basket_order_id, JSON.stringify({ debitId: debit.id, amountCents: order.total_cents, status: debit.status ?? null }), order.basket_order_id)
        .run().catch((error) => console.error('earnings: a debit still on its way was not logged', order.basket_order_id, error));
    }
    return 'waiting';
  }
  if (Date.parse(order.created_at) < nowMs - EARNINGS_SETTLE_AFTER_MS) {
    await cancelPendingBasketOrder(env, order.basket_order_id);
    return 'closed';
  }
  return 'waiting';
}

// Before any payment of a cart is started: this account's open earnings order, if there is one, is settled first, and unless it turns out
// never to have been paid the new payment is refused, so nothing is paid for twice. One indexed read while the switch is on, none while off.
export async function assertNoOpenEarningsOrder(env, db, userId, nowMs = Date.now()) {
  if (!sellerSpendEarningsEnabled(env)) return;
  const open = await db.prepare(`SELECT * FROM basket_orders WHERE user_id = ? AND status = 'pending' AND earnings_account_id IS NOT NULL`).bind(userId).first();
  if (!open) return;
  let outcome = 'waiting';
  try {
    outcome = await settleEarningsOrder(env, open, nowMs);
  } catch (error) {
    console.error('earnings: an open order could not be settled', open.basket_order_id, error?.message || error);
  }
  if (outcome === 'paid') throw new HttpError('Your earlier payment from earnings went through, and your order is in My purchases. You were not charged again.', 409, { code: ERROR_CODES.EARNINGS_ALREADY_PAID });
  if (outcome === 'waiting') throw new HttpError('An earlier payment from your earnings is still being checked. Try again in a few minutes. You were not charged.', 409, { code: ERROR_CODES.EARNINGS_BUSY });
}

// What the payment sheet may offer this buyer for a cart whose bank total is `bankTotalCents`: nothing at all (undefined) while the switch
// is off or for an account that has never sold; otherwise whether earnings can pay for it, how much can be spent, and whether consent is
// still to be given. Advisory: the checkout works everything out again.
export async function earningsOfferFor(env, db, user, { bankTotalCents, taxCents = 0, heldLine = false }) {
  if (!sellerSpendEarningsEnabled(env) || !paymentChoiceEnabled(env)) return undefined;
  const seller = await db.prepare('SELECT * FROM sellers WHERE user_id = ?').bind(user.user_id).first();
  if (!seller?.stripe_account_id) return undefined;
  const quote = await spendableFor(env, db, seller);
  if (!quote.available) return { offered: false, notOfferedReason: quote.reason };
  const consent = await spendConsentFor(db, user.user_id);
  return {
    offered: !heldLine && bankPaymentAvailable(bankTotalCents) && bankTotalCents <= quote.spendableCents,
    totalCents: bankTotalCents,
    // The sales tax inside that total, so the page's summary of this way to pay does not lean on another way's answer (#5994).
    taxCents,
    spendableCents: quote.spendableCents,
    consentNeeded: !consent,
    consentVersion: SPEND_EARNINGS_CONSENT_VERSION,
  };
}

// POST /api/basket/checkout { paymentMethod: 'earnings', ... }, once the cart has been read and judged (worker/lib/basket-checkout.js).
// Returns the answer's fields: `requiresPayment: false` and the orders written, as a cart of free lines answers.
// Each refusal's code has one sentence on the page (src/errorCopy.js shows its own copy for a code, not the sentence sent here), so a code
// never stands for two different things; the amounts of `earnings_short` travel as fields for the page to say.
export async function payCartFromEarnings(env, cart) {
  const { db, user, buyerBuilder } = cart;
  const notOffered = (why) => new HttpError(`${why} You were not charged.`, 409, { code: ERROR_CODES.EARNINGS_NOT_OFFERED });
  if (!paymentChoiceEnabled(env)) throw notOffered('Paying from earnings is not open yet.');
  const seller = await db.prepare('SELECT * FROM sellers WHERE user_id = ?').bind(user.user_id).first();
  if (!seller) throw notOffered('You have no earnings to spend yet.');
  if (!(await spendConsentFor(db, user.user_id))) {
    throw new HttpError('Agree to paying from your earnings first. You were not charged.', 409, { code: ERROR_CODES.EARNINGS_CONSENT_NEEDED, consentVersion: SPEND_EARNINGS_CONSENT_VERSION });
  }
  await assertNoOpenEarningsOrder(env, db, user.user_id);

  const { lines, shippingAddress } = await priceCartLines(env, cart, 'bank');
  // A held sale is paid by card only, as it is refused a bank payment (#5272).
  if (lines.some((line) => line.held)) throw notOffered('A product in your cart can be paid for by card only.');
  const cartCents = lines.reduce((sum, line) => sum + line.chargeCents, 0);
  if (!bankPaymentAvailable(cartCents)) throw notOffered('This cart is too small to pay for from earnings.');
  if (cartCents > MAX_SPEND_CENTS) throw notOffered(`One purchase from earnings is at most ${formatCents(MAX_SPEND_CENTS)}, and this cart costs ${formatCents(cartCents)}.`);
  const quote = await spendableFor(env, db, seller);
  if (!quote.available) throw notOffered(quote.reason);
  if (cartCents > quote.spendableCents) {
    throw new HttpError(`This cart costs ${formatCents(cartCents)}, and ${formatCents(quote.spendableCents)} of your earnings can be spent right now. You were not charged.`, 409,
      { code: ERROR_CODES.EARNINGS_SHORT, totalCents: cartCents, spendableCents: quote.spendableCents });
  }
  // Nothing in this cart may be paid for twice: a bank payment started earlier for any of these products is replaced or, if it is already
  // on its way, refuses this one (the rule every cart payment has).
  await settleEarlierBankPaymentsFor(env, {
    userId: user.user_id,
    things: lines.map((line) => ({ instanceId: line.instanceId, templateId: line.templateId, ownedOnce: line.isAvatarCategory || line.isAnimationCategory })),
    keepOrderId: null,
    finalize: (paymentIntent) => finalizeSucceededPaymentIntent(env, paymentIntent),
  });

  let created;
  try {
    created = await createBasketOrder(env, { userId: user.user_id, buyerBuilderId: buyerBuilder.builder_id, lines, earningsAccountId: quote.accountId });
  } catch (error) {
    // The one-open-order index: another payment from this account's earnings began in this same moment.
    if (/UNIQUE constraint/i.test(String(error?.message || error))) {
      throw new HttpError('A payment from your earnings is already being made. Try again in a moment. You were not charged.', 409, { code: ERROR_CODES.EARNINGS_BUSY });
    }
    throw error;
  }
  const { basketOrderId, totalCents } = created;
  const close = () => cancelPendingBasketOrder(env, basketOrderId);
  if (totalCents !== cartCents) {
    // The order's total is what is debited, and it must be the figure every check above was made on.
    await close();
    console.error('earnings: the order total is not the cart total', basketOrderId, totalCents, cartCents);
    throw new HttpError('The payment from your earnings could not be made. You were not charged.', 500, { code: ERROR_CODES.PAYMENT_NOT_STARTED });
  }

  const orderCode = await orderCodeFor(basketOrderId);
  const ask = () => stripeRequest(env, 'POST', 'charges', {
    amount: totalCents,
    currency: 'usd',
    source: quote.accountId,
    transfer_group: basketOrderId,
    metadata: { basketOrderId, shippingAddress: shippingAddress ? JSON.stringify(shippingAddress) : '', orderCode, paidFrom: 'earnings', buyerUserId: user.user_id },
  }, `earnings-debit:${basketOrderId}`);
  const refused = async (error) => {
    await close();
    console.error('earnings: the provider refused the debit', basketOrderId, error?.providerCode, error?.message);
    return error?.providerCode === 'balance_insufficient'
      ? new HttpError('Your earnings did not cover this cart after all. You were not charged.', 409, { code: ERROR_CODES.EARNINGS_SHORT })
      : new HttpError('The payment from your earnings could not be made. You were not charged.', 409, { code: ERROR_CODES.PAYMENT_NOT_STARTED });
  };
  const unconfirmed = () => new HttpError('We could not confirm the payment from your earnings. If it went through, your order will be in My purchases within a few minutes. You will not be charged twice.', 502, { code: ERROR_CODES.EARNINGS_UNCONFIRMED });
  let debit;
  try {
    debit = await ask();
  } catch (first) {
    if (isRefusal(first)) throw await refused(first);
    try {
      debit = await ask(); // the same key: the provider answers with the first try's result if it had one
    } catch (second) {
      if (isRefusal(second)) throw await refused(second);
      console.error('earnings: the debit is unconfirmed, the order stays open', basketOrderId, second?.message || second);
      throw unconfirmed();
    }
  }
  if (!went(debit)) {
    if (debit?.status === 'failed') throw await refused({ message: 'the debit came back failed' });
    // On its way: its id is kept on the order, so the order is settled from this very debit and never closed under it.
    if (debit?.id) await db.prepare(`UPDATE basket_orders SET payment_intent_id = ? WHERE basket_order_id = ? AND payment_intent_id IS NULL`).bind(debit.id, basketOrderId).run();
    console.error('earnings: the debit did not come back as made, the order stays open', basketOrderId, debit?.status);
    throw unconfirmed();
  }

  // The money has moved. From here nothing is refused: the order is finished now, or by the cron if this request cannot.
  try {
    await db.prepare(`UPDATE basket_orders SET payment_intent_id = ? WHERE basket_order_id = ? AND payment_intent_id IS NULL`).bind(debit.id, basketOrderId).run();
    const finished = await (await finalizeBasketPaymentIntent(env, paymentFromDebit(debit), { answeringBuyer: true })).json();
    let freePurchases = [];
    if (cart.freeLines.length) {
      freePurchases = await takeFreeCartLines(env, cart).catch((error) => { console.error('earnings: the free lines were not taken', basketOrderId, error?.message || error); return []; });
    }
    return { requiresPayment: false, paidFromEarnings: true, totalCents, ...finished, ...(freePurchases.length ? { freePurchases } : {}) };
  } catch (error) {
    console.error('earnings: paid, and the order is not finished yet', basketOrderId, error?.message || error);
    throw new HttpError('Your payment from earnings went through, and your order is still being written. It will be in My purchases within a few minutes. You will not be charged twice.', 502, { code: ERROR_CODES.EARNINGS_UNCONFIRMED });
  }
}
