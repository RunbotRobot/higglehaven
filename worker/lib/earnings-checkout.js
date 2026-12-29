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
//   - The balance is spent another way between the read and the debit (a payout, a reversal): the provider takes the debit all the same
//     and the account goes below zero. The balance is read again after every debit, and one that overdrew is given back whole and its
//     order closed (giveBackIfOverdrawn, #6016).
//
// What the provider answered in test mode (e2e/earnings-real-stripe.test.mjs, first run 2026-12-29), for what its pages do not say:
//   1. a debit is found again by its `transfer_group` (GET /v1/charges?transfer_group=): yes;
//   2. the debited money is in the platform's available balance at once, so the sellers' Transfers can follow it: yes (if one is ever
//      refused for want of balance it is retried by the cron, as a cart paid by bank already is);
//   3. a debit the balance cannot cover is NOT refused: one of $99,999.00 from an account holding $29.80 came back succeeded, and left
//      the account below zero. So the balance read before the debit (spendableFor) cannot be the only guard: the read and the debit are
//      two requests. The balance is read again after the debit, and a debit that overdrew the account is given back (#6016);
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
import { readAvailableCents } from './seller-payout-job.js';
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

// #6016: the provider takes a debit the balance does not cover (test mode, 2026-12-29: $99,999.00 from an account holding $29.80 came
// back succeeded), and the balance is read in one request and debited in another. So after a debit has gone through and before its order
// is finished, the account's balance is read once more. If it stands below zero the debit is given back whole, by a Transfer to the
// account (the provider's page: "To clear a connected account's negative balance ... send a transfer to the applicable account"), and the
// order is closed: nobody is sent anything, the buyer has what they had, and the platform is out only the provider's 1.5% on that debit.
//
// Worked example: a seller holds $30.00 and pays a $20.00 cart; between the read and the debit a $25.00 payout leaves. The debit takes
// the balance to -$15.00. It is read, $20.00 is sent back (the balance is $5.00, what the payout left), the order is closed, the buyer is
// told their earnings did not cover it, and higglehaven has paid $0.30.
//
// Answers true when the debit was given back and the order closed; false when the order is to be finished. Throws when it cannot tell
// (the balance cannot be read, or the Transfer's answer is lost twice): the order then stays open and is settled later, by this same
// check. `lookFirst` (the later settling) asks the provider whether the debit was already given back, so it is never given back twice
// once the idempotency key has lapsed.
export async function giveBackIfOverdrawn(env, { basketOrderId, totalCents, accountId }, debit, { lookFirst = false } = {}) {
  if (!accountId || !debit?.id) return false;
  if (lookFirst) {
    const made = await stripeRequest(env, 'GET', `transfers?transfer_group=${encodeURIComponent(basketOrderId)}&limit=20`);
    if ((made?.data || []).some((transfer) => transfer?.metadata?.undoesDebit === debit.id)) {
      await cancelPendingBasketOrder(env, basketOrderId);
      return true;
    }
  }
  const balanceCents = await readAvailableCents(env, accountId);
  if (balanceCents === null) throw new Error('earnings: the balance after the debit could not be read');
  if (balanceCents >= 0) return false;
  const log = (actionType, detail) => env.DB.prepare(`INSERT INTO admin_action_log (log_id, admin_user_id, action_type, target_type, target_id, detail_json)
      SELECT ?, NULL, ?, 'basket_order', ?, ? WHERE NOT EXISTS (SELECT 1 FROM admin_action_log WHERE action_type = ? AND target_id = ?)`)
    .bind(`admin-action-${crypto.randomUUID()}`, actionType, basketOrderId, JSON.stringify({ debitId: debit.id, amountCents: totalCents, balanceAfterDebitCents: balanceCents, ...detail }), actionType, basketOrderId)
    .run().catch((error) => console.error('earnings: an overdrawn debit was not logged', basketOrderId, error));
  const send = () => stripeRequest(env, 'POST', 'transfers', {
    amount: totalCents,
    currency: 'usd',
    destination: accountId,
    transfer_group: basketOrderId,
    metadata: { basketOrderId, undoesDebit: debit.id, reason: 'earnings_overdrawn' },
  }, `earnings-undo:${basketOrderId}`);
  // The provider will not send it back (the platform's own balance, say): the order is finished as paid, the account stays below zero as
  // it would have without this check, and the admin log says so, so it is seen.
  const kept = async (error) => {
    console.error('earnings: an overdrawn debit could not be given back, the order is finished', basketOrderId, error?.providerCode, error?.message);
    await log('earnings_overdrawn_kept', { why: error?.providerCode ?? null });
    return false;
  };
  try {
    await send();
  } catch (first) {
    if (isRefusal(first)) return kept(first);
    try {
      await send(); // the same key: the provider answers with the first try's result if it had one
    } catch (second) {
      if (isRefusal(second)) return kept(second);
      throw second;
    }
  }
  await cancelPendingBasketOrder(env, basketOrderId);
  await log('earnings_debit_given_back', {});
  return true;
}

// An open order whose debit is still on its way after this long is written to the admin log, once, so it is seen and not only waited on.
export const EARNINGS_PENDING_LOGGED_AFTER_MS = 24 * 60 * 60 * 1000;

// Settles one open earnings order from what the provider says: 'paid' (the debit went through: the order is finished now), 'closed' (no
// debit, or one that failed, and the order is old enough that none can still arrive; or a debit that overdrew the account and was given
// back, #6016) or 'waiting'. Never asks for a debit. Throws if the
// provider cannot be asked.
// A debit that exists and has not failed may still go through (second read of #5998), so its order is never closed under it, however old:
// closing it would leave the buyer debited with no order. It waits, and past a day it is written to the admin log once.
export async function settleEarningsOrder(env, order, nowMs = Date.now()) {
  const debit = order.payment_intent_id
    ? await stripeRequest(env, 'GET', `charges/${encodeURIComponent(order.payment_intent_id)}`)
    : await findEarningsDebit(env, order);
  if (went(debit)) {
    await env.DB.prepare(`UPDATE basket_orders SET payment_intent_id = ? WHERE basket_order_id = ? AND payment_intent_id IS NULL`).bind(debit.id, order.basket_order_id).run();
    // #6016: a debit that left the account below zero is given back and its order closed, here as when the buyer is answered. Not once
    // any line of the order has been written, though (the second read of #6018): finishing an order is several steps, and one that
    // stopped part-way has lines, and perhaps a seller already sent their share. Such an order passed this check when its first line was
    // written; it is only finished from here, whatever the balance has become since for another reason.
    const begun = await env.DB.prepare('SELECT 1 AS x FROM purchases WHERE basket_order_id = ? LIMIT 1').bind(order.basket_order_id).first();
    if (!begun) {
      const givenBack = await giveBackIfOverdrawn(env, { basketOrderId: order.basket_order_id, totalCents: order.total_cents, accountId: order.earnings_account_id }, debit, { lookFirst: true });
      if (givenBack) return 'closed';
    }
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

  // The money has moved. One thing can still undo it (#6016): the debit took the account below zero, because the balance was spent
  // another way between the read and the debit. Then it is given back and the order closed. If that cannot be told now, the order stays
  // open and is settled by the same check later.
  await db.prepare(`UPDATE basket_orders SET payment_intent_id = ? WHERE basket_order_id = ? AND payment_intent_id IS NULL`).bind(debit.id, basketOrderId).run();
  let givenBack;
  try {
    givenBack = await giveBackIfOverdrawn(env, { basketOrderId, totalCents, accountId: quote.accountId }, debit);
  } catch (error) {
    console.error('earnings: paid, and the balance after the debit is not known yet; the order stays open', basketOrderId, error?.message || error);
    throw unconfirmed();
  }
  if (givenBack) {
    throw new HttpError('Your earnings did not cover this cart after all. What was taken has been put back in your balance.', 409, { code: ERROR_CODES.EARNINGS_SHORT });
  }
  // From here nothing is refused: the order is finished now, or by the cron if this request cannot.
  try {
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
