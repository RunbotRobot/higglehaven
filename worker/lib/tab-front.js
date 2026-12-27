// #5814 (leaf 8 of #5795, slice c): a tab sale whose seller is paid at the sale. The owner's price model (2026-12-26): a tab "pays its
// seller in full at the sale, is collected at 50 cents and never expires for the shopper". Not wired to a route in this slice: nothing calls
// frontTabSale yet, and it does nothing unless both BANK_PRICE_MODEL_ENABLED and TAB_PURCHASES_ENABLED are on (both are off).
//
// A seller who has been sent money must see the sale it is for, so a fronted sale is a real order from the moment it is made: the cart
// order of one line that one product is under the price model, written with no payment. Its row is written by the same function every order
// row is (the seller's whole cents come from their carry, the builder is credited their exact share, the product is the shopper's through
// that purchase), marked with the tab that owes for it (purchases.tab_id). The seller's Transfer is made from higglehaven's balance. The tab
// line stays as the record of what the shopper owes, and points at its order (order_purchase_id).
//
// What higglehaven fronts is capped. One account's tab holds at most 18 cents of bank prices (worker/lib/tab-model.js), and one seller is
// fronted at most TAB_FRONT_CAP_CENTS of sales not yet collected: sellers.tab_fronted_units, in exact units of their 97%, moved by one
// guarded UPDATE so two sales at once cannot both pass it. A sale that does not get the cap, or whose seller cannot be paid, is left exactly
// as a tab line is today: no order until the tab is collected, paid from the collected money. The shopper sees no difference.
//
// A Transfer Stripe refuses (higglehaven's balance is short until a collection or other sales fill it) does not undo anything: the order
// stands, the seller sees it, and the Transfer is tried again (payFrontedSeller; the cron calls it in the next slice). Every step can be run
// again: the line is claimed for one order by a guarded UPDATE, the order row is keyed by its own id, and a Transfer already made for the
// order is looked for in its transfer group before another is asked for.
import { stripeConfigured, stripeRequest } from '../index.js';
import { HttpError } from './http.js';
import { isUserSuspended } from './account-moderation.js';
import { bankPriceModelEnabled } from './bank-price-amounts.js';
import { tabPurchasesEnabled } from './tab-state.js';
import { tabLinesAsOrderLines } from './tab-settle.js';
import { TAB_FRONT_CAP_CENTS } from './tab-model.js';
import { createBasketOrder, cancelPendingBasketOrder } from './basket-orders.js';
import { writePurchaseRow } from './purchase-creation.js';
import { SHARE_UNITS_PER_CENT } from '../../shared/money.js';

export const TAB_FRONT_CAP_UNITS = TAB_FRONT_CAP_CENTS * SHARE_UNITS_PER_CENT;

// The seller's room under the cap, taken. True when it was; false when this sale would take them past it. D1 binds a number as a real,
// so the units are cast where they are stored (as the seller's carry is).
export async function reserveSellerFronting(db, sellerId, units) {
  if (!Number.isInteger(units) || units < 0) throw new RangeError('fronted units must be a whole number');
  const taken = await db.prepare(
    'UPDATE sellers SET tab_fronted_units = tab_fronted_units + CAST(?1 AS INTEGER) WHERE seller_id = ?2 AND tab_fronted_units + CAST(?1 AS INTEGER) <= CAST(?3 AS INTEGER)',
  ).bind(units, sellerId, TAB_FRONT_CAP_UNITS).run();
  return (taken.meta?.changes ?? 0) > 0;
}

// Given back: the sale was not fronted after all, or (the next slice) it was collected or refunded. Never below nothing.
export async function releaseSellerFronting(db, sellerId, units) {
  if (!Number.isInteger(units) || units < 0) throw new RangeError('fronted units must be a whole number');
  await db.prepare('UPDATE sellers SET tab_fronted_units = MAX(tab_fronted_units - CAST(?1 AS INTEGER), 0) WHERE seller_id = ?2').bind(units, sellerId).run();
}

// The idempotency key of one try at a fronted order's Transfer: the plain key first, then one for each refusal Stripe has given (it saves
// a refusal under a key for a day, so the same key would get the same refusal back however full the balance had become).
export function frontTransferKey(purchaseId, attempts) {
  return attempts > 0 ? `tab-front-transfer:${purchaseId}:${attempts}` : `tab-front-transfer:${purchaseId}`;
}
// Stripe itself refused this request (a 400, 402, 403 or 404), which asking again under the same key cannot change.
const refusedForGood = (error) => { const status = Number(error?.providerStatus); return status >= 400 && status < 500 && status !== 409 && status !== 429; };

// Sends a fronted order's seller their cents (the order row's price less its commission: what their carry decided) from higglehaven's
// balance. Returns { transferred: true, transferId, cents } | { transferred: false, reason }: `nothing_to_send` (under a cent is owed and it
// is in their carry: Stripe refuses a Transfer of nothing), `already` (it has its Transfer), `not_standing` (refunded, or not a fronted
// order), `seller_not_payable`, or `refused` (Stripe said no: the balance is short; the next try uses the next key).
// Anything that is not Stripe refusing (no answer, a 5xx, a rate limit) throws, and the same key is used again.
export async function payFrontedSeller(env, purchaseId) {
  const db = env.DB;
  if (!stripeConfigured(env)) return { transferred: false, reason: 'stripe_not_configured' };
  const row = await db.prepare(`
    SELECT p.purchase_id, p.seller_id, p.total_cents, p.commission_cents, p.stripe_transfer_id, p.refunded_at, p.basket_order_id, p.tab_id,
           o.tab_transfer_attempts AS attempts
    FROM purchases p JOIN basket_orders o ON o.basket_order_id = p.basket_order_id
    WHERE p.purchase_id = ? AND p.tab_id IS NOT NULL AND o.tab_id IS NOT NULL
  `).bind(purchaseId).first();
  if (!row || row.refunded_at) return { transferred: false, reason: 'not_standing' };
  if (row.stripe_transfer_id) return { transferred: false, reason: 'already', transferId: row.stripe_transfer_id };
  const cents = row.total_cents - row.commission_cents;
  if (!(cents > 0)) return { transferred: false, reason: 'nothing_to_send' };
  const seller = row.seller_id ? await db.prepare('SELECT user_id, stripe_account_id, stripe_onboarding_status FROM sellers WHERE seller_id = ?').bind(row.seller_id).first() : null;
  if (!(await sellerCanBePaid(db, row.seller_id, seller))) return { transferred: false, reason: 'seller_not_payable' };
  // A Transfer already made for this order (our write of its id failed after it) is found before another is asked for.
  // The group is the order, and a fronted order is one line of one seller, so any Transfer in it is this one. (If a fronted order ever held
  // lines of several sellers, this look would have to match the seller too.)
  const existing = await stripeRequest(env, 'GET', `transfers?transfer_group=${encodeURIComponent(row.basket_order_id)}&limit=1`);
  let transfer = Array.isArray(existing?.data) ? existing.data[0] : null;
  if (!transfer) {
    try {
      transfer = await stripeRequest(env, 'POST', 'transfers', {
        amount: cents,
        currency: 'usd',
        destination: seller.stripe_account_id,
        transfer_group: row.basket_order_id,
        metadata: { basketOrderId: row.basket_order_id, purchaseId: row.purchase_id, sellerId: row.seller_id, tabFronted: 'true' },
      }, frontTransferKey(row.purchase_id, Number(row.attempts) || 0));
    } catch (error) {
      if (!refusedForGood(error)) throw error;
      // The count moves only from the value this try was made under, so two tries at once move it one step.
      await db.prepare('UPDATE basket_orders SET tab_transfer_attempts = tab_transfer_attempts + 1 WHERE basket_order_id = ? AND tab_transfer_attempts = ?')
        .bind(row.basket_order_id, Number(row.attempts) || 0).run();
      console.error('tab: a fronted seller\'s Transfer was refused; the order stands and it is tried again', row.purchase_id, error.providerStatus, error.message);
      return { transferred: false, reason: 'refused' };
    }
  }
  await db.prepare('UPDATE purchases SET stripe_transfer_id = ? WHERE purchase_id = ? AND stripe_transfer_id IS NULL').bind(transfer.id, row.purchase_id).run();
  // The order was read as standing before Stripe was asked. A refund that won its guard in between looked for a Transfer, found none and
  // reversed nothing, so the money just sent for a refunded order is pulled back here (the second read of #5875). The key is the refund
  // path's own, so whichever side runs second is a no-op. (A held sale's late Transfer closes the same gap the same way.)
  const now = await db.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(row.purchase_id).first();
  if (now?.refunded_at) {
    await stripeRequest(env, 'POST', `transfers/${encodeURIComponent(transfer.id)}/reversals`, { amount: cents, metadata: { purchaseId: row.purchase_id } }, `refund-reversal:${row.purchase_id}`);
    return { transferred: false, reason: 'not_standing', reversed: true, transferId: transfer.id };
  }
  return { transferred: true, transferId: transfer.id, cents };
}

async function sellerCanBePaid(db, sellerId, seller) {
  if (!sellerId || !seller || !seller.stripe_account_id || seller.stripe_onboarding_status !== 'complete') return false;
  const closed = await db.prepare('SELECT 1 AS closed FROM closed_sellers WHERE seller_id = ?').bind(sellerId).first();
  return !closed && !(await isUserSuspended(db, seller.user_id));
}

const orderIdOfPurchase = (purchaseId) => purchaseId.split(':')[1]; // `basket:<order>:<line>`, the id every cart line's order row has

// Writes a tab line's sale as an order now and pays its seller. `linePurchaseId` is the tab line's own key.
// Returns { fronted: true, purchaseId, basketOrderId, transfer } (transfer: payFrontedSeller's answer) or { fronted: false, reason }:
//   off (a switch is off) | no_line | tab_not_open | no_product (the product or where it stood is gone) | seller_not_payable | seller_cap.
// Called again for a line already fronted, it finishes whatever the first call did not (the order row, the Transfer) and answers the same.
export async function frontTabSale(env, { userId, buyerBuilderId, tabId, linePurchaseId }) {
  const db = env.DB;
  if (!bankPriceModelEnabled(env) || !tabPurchasesEnabled(env)) return { fronted: false, reason: 'off' };
  const line = await db.prepare('SELECT * FROM purchase_tab_lines WHERE purchase_id = ? AND tab_id = ?').bind(linePurchaseId, tabId).first();
  if (!line) return { fronted: false, reason: 'no_line' };
  const [orderLine] = tabLinesAsOrderLines(env, [line]);
  let purchaseId = line.order_purchase_id;
  if (!purchaseId) {
    const tab = await db.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ? AND user_id = ?').bind(tabId, userId).first();
    if (!tab || tab.state !== 'open') return { fronted: false, reason: 'tab_not_open' };
    const [instance, template, seller] = await Promise.all([
      db.prepare('SELECT instance_id FROM placed_instances WHERE instance_id = ?').bind(line.instance_id).first(),
      db.prepare('SELECT template_id FROM catalog_templates WHERE template_id = ?').bind(line.template_id).first(),
      line.seller_id ? db.prepare('SELECT user_id, stripe_account_id, stripe_onboarding_status FROM sellers WHERE seller_id = ?').bind(line.seller_id).first() : null,
    ]);
    if (!instance || !template) return { fronted: false, reason: 'no_product' };
    if (!(await sellerCanBePaid(db, line.seller_id, seller))) return { fronted: false, reason: 'seller_not_payable' };
    if (!(await reserveSellerFronting(db, line.seller_id, orderLine.sellerShareUnits))) return { fronted: false, reason: 'seller_cap' };
    // The order, then the line claimed for it. A claim that loses (another call fronted the line, or the tab began to be collected) undoes
    // both: the order was never more than pending, and the room under the cap goes back.
    let basketOrderId = null;
    let claimed = false;
    try {
      ({ basketOrderId } = await createBasketOrder(env, { userId, buyerBuilderId, lines: [orderLine] }));
      purchaseId = `basket:${basketOrderId}:1`;
      const claim = await db.prepare(`
        UPDATE purchase_tab_lines SET order_purchase_id = ?
        WHERE purchase_id = ? AND order_purchase_id IS NULL AND tab_id IN (SELECT tab_id FROM purchase_tabs WHERE tab_id = ? AND state = 'open')
      `).bind(purchaseId, linePurchaseId, tabId).run();
      claimed = (claim.meta?.changes ?? 0) > 0;
    } finally {
      if (!claimed) {
        await releaseSellerFronting(db, line.seller_id, orderLine.sellerShareUnits);
        if (basketOrderId) await cancelPendingBasketOrder(env, basketOrderId);
      }
    }
    if (!claimed) {
      const now = await db.prepare('SELECT order_purchase_id FROM purchase_tab_lines WHERE purchase_id = ?').bind(linePurchaseId).first();
      if (!now?.order_purchase_id) return { fronted: false, reason: 'tab_not_open' };
      purchaseId = now.order_purchase_id; // the other call's order: finish it below, as a rerun would
    }
  }
  const basketOrderId = orderIdOfPurchase(purchaseId);
  // Paid for by the tab: `paid` with no payment, so no sweep of unpaid sheets closes it, and marked with the tab.
  await db.prepare("UPDATE basket_orders SET status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), tab_id = ? WHERE basket_order_id = ? AND status = 'pending'")
    .bind(tabId, basketOrderId).run();
  if (!(await db.prepare('SELECT 1 AS ok FROM purchases WHERE purchase_id = ?').bind(purchaseId).first())) {
    const [instance, template] = await Promise.all([
      db.prepare('SELECT * FROM placed_instances WHERE instance_id = ?').bind(line.instance_id).first(),
      db.prepare('SELECT * FROM catalog_templates WHERE template_id = ?').bind(line.template_id).first(),
    ]);
    if (!instance || !template) throw new Error(`tab: the product of a fronted line is gone before its order was written (${linePurchaseId})`);
    const amounts = {
      quantity: 1, buyerLabel: line.buyer_label || null, unitPriceCents: orderLine.unitPriceCents, totalCents: orderLine.totalCents,
      commissionCents: orderLine.commissionCents, builderShareCents: orderLine.builderShareCents, builderShareUnits: orderLine.builderShareUnits,
      sellerShareUnits: orderLine.sellerShareUnits, platformShareUnits: orderLine.platformShareUnits, platformShareCents: orderLine.platformShareCents,
      taxCents: orderLine.taxCents, taxRateBps: orderLine.taxRateBps, taxLocationCode: orderLine.taxLocationCode,
      shippingCents: 0, paymentMethod: 'card', cardChargeCents: 0, bankDiscountCents: 0, // a tab is paid by card; nothing is added until it is collected
    };
    await writePurchaseRow(
      env, instance, template, { owner_builder_id: line.landlet_owner_builder_id }, amounts, null, true, buyerBuilderId,
      !!line.is_avatar_category, purchaseId, !!line.is_animation_category, true, null, { basketOrderId, lineNo: 1, tabId },
    );
    // The grant made when the product went on the tab had no purchase behind it; it has one now.
    if (line.is_avatar_category || line.is_animation_category) {
      const [grants, via] = line.is_animation_category ? ['owned_animations', 'owned_animation_purchases'] : ['owned_avatars', 'owned_avatar_purchases'];
      await db.prepare(
        `UPDATE ${grants} SET purchase_id = (SELECT purchase_id FROM ${via} WHERE builder_id = ? AND template_id = ? LIMIT 1) WHERE builder_id = ? AND template_id = ? AND purchase_id IS NULL`,
      ).bind(line.buyer_builder_id, line.template_id, line.buyer_builder_id, line.template_id).run();
    }
  }
  let transfer;
  try {
    transfer = await payFrontedSeller(env, purchaseId);
  } catch (error) {
    // The order stands whatever became of the Transfer; it is tried again.
    console.error('tab: a fronted seller\'s Transfer could not be made now', purchaseId, error?.message || error);
    transfer = { transferred: false, reason: 'error' };
  }
  return { fronted: true, purchaseId, basketOrderId, transfer };
}

// A tab's lines that were claimed for an order whose row was never written (the step stopped between the two) get their order now, so
// "fronted" always means "is an order". Called before a tab is collected or carried; a line with its order is left alone. Throws if an
// order cannot be finished: a tab is not collected over a line in that state. Callers use frontedOrdersReady below, which does not throw.
export async function ensureFrontedOrders(env, { tabId, userId, buyerBuilderId = null }) {
  const db = env.DB;
  const { results } = await db.prepare(`
    SELECT l.purchase_id, l.buyer_builder_id FROM purchase_tab_lines l
    WHERE l.tab_id = ? AND l.order_purchase_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM purchases p WHERE p.purchase_id = l.order_purchase_id)
  `).bind(tabId).all();
  for (const line of results) {
    const out = await frontTabSale(env, { userId, buyerBuilderId: buyerBuilderId ?? line.buyer_builder_id, tabId, linePurchaseId: line.purchase_id });
    if (!out.fronted) throw new Error(`tab: a fronted line has no order and could not be given one (${line.purchase_id}: ${out.reason})`);
  }
  return results.length;
}

// What the buyer reads when a tab sale is refunded before their tab was collected: nothing comes back, because nothing was paid.
export function uncollectedTabRefundMessage(productName, owedCents) {
  return `"${productName || 'A product'}" was refunded before your tab was collected. You were not charged for it, and the $${(owedCents / 100).toFixed(2)} it had put on your tab is no longer owed.`;
}

// The money side of refunding a fronted order that has not been collected (purchases.tab_id set, no payment). The buyer has paid nothing,
// so nothing is sent to them: the order's line comes off their tab (the tab owes that much less, and is closed if it then owes nothing),
// the seller's Transfer is reversed for what it carried, and the seller's room under the fronting cap comes back. The caller has already
// won the order's refund guard and runs the usual clawback after this (the builder's credit, the seller's carry, the ownership).
// Returns { owedCents, reversedCents }. Throws a 409 while the tab is being collected (the order is about to have a payment; the refund is
// then an ordinary one), and whatever Stripe throws for the reversal: the caller releases its guard and the refund can be pressed again,
// which finds the line already gone and goes on to the reversal (its key is the refund path's own, so it is made once).
export async function undoUncollectedFrontedOrder(env, purchase) {
  const db = env.DB;
  const line = await db.prepare(`
    SELECT l.purchase_id, l.tab_id, l.amount_cents, l.tax_cents, t.state FROM purchase_tab_lines l JOIN purchase_tabs t ON t.tab_id = l.tab_id WHERE l.order_purchase_id = ?
  `).bind(purchase.purchase_id).first();
  let owedCents = 0;
  if (line) {
    if (line.state !== 'open' && line.state !== 'failed') {
      throw new HttpError('This order is being paid for right now. Try again in a moment.', 409);
    }
    const owed = line.amount_cents + (Number.isInteger(line.tax_cents) && line.tax_cents > 0 ? line.tax_cents : 0);
    // The line goes only while its tab is still open or failed; the tab's amount changes only if the line really went (changes() is the
    // count of the statement just before it), and a tab left owing nothing is closed in the same statement (tab-remove.js does the same).
    const [gone] = await db.batch([
      db.prepare("DELETE FROM purchase_tab_lines WHERE purchase_id = ? AND order_purchase_id = ? AND tab_id IN (SELECT tab_id FROM purchase_tabs WHERE tab_id = ? AND state IN ('open', 'failed'))")
        .bind(line.purchase_id, purchase.purchase_id, line.tab_id),
      db.prepare(`
        UPDATE purchase_tabs SET
          state = CASE WHEN amount_cents - ?1 <= 0 THEN 'written_off' ELSE state END,
          written_off_at = CASE WHEN amount_cents - ?1 <= 0 THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE written_off_at END,
          amount_cents = MAX(amount_cents - ?1, 0)
        WHERE tab_id = ?2 AND state IN ('open', 'failed') AND changes() > 0
      `).bind(owed, line.tab_id),
    ]);
    if ((gone.meta?.changes ?? 0) === 0) throw new HttpError('This order is being paid for right now. Try again in a moment.', 409);
    owedCents = owed;
    // The line went in this call, once: the seller's room under the cap comes back with it.
    if (purchase.seller_id && Number.isInteger(purchase.seller_share_units)) await releaseSellerFronting(db, purchase.seller_id, purchase.seller_share_units);
  } else {
    // No line: an earlier try of this refund already took it off (and stopped at the reversal), or the tab was collected a moment ago.
    const now = await db.prepare('SELECT payment_intent_id FROM purchases WHERE purchase_id = ?').bind(purchase.purchase_id).first();
    if (now?.payment_intent_id) throw new HttpError('This order was paid for a moment ago. Try again in a moment.', 409);
  }
  // What the seller was sent for it comes back. The Transfer is looked for in the order's group as well as on the row, so one made a
  // moment ago (its id not yet written) is still reversed; an order whose Transfer was never made has nothing to pull back.
  const sellerCents = purchase.total_cents - purchase.commission_cents;
  let reversedCents = 0;
  if (sellerCents > 0 && stripeConfigured(env)) {
    let transferId = purchase.stripe_transfer_id;
    if (!transferId && purchase.basket_order_id) {
      const found = await stripeRequest(env, 'GET', `transfers?transfer_group=${encodeURIComponent(purchase.basket_order_id)}&limit=1`);
      transferId = found?.data?.[0]?.id || null;
    }
    if (transferId) {
      await stripeRequest(env, 'POST', `transfers/${encodeURIComponent(transferId)}/reversals`, { amount: sellerCents, metadata: { purchaseId: purchase.purchase_id } }, `refund-reversal:${purchase.purchase_id}`);
      reversedCents = sellerCents;
    }
  }
  return { owedCents, reversedCents };
}

// Whether a tab can be collected or carried now: true once every fronted line has its order (finishing any that lack one). False when one
// cannot be finished (its product or the place it stood was deleted between the claim and the write): the tab then waits for a person, and
// only the tab. The second read of #5875: thrown from here, the failure took down every card payment and every pay-ways answer of that
// shopper, not just the tab. One admin-log row for a tab says so, so it is seen before the shopper asks.
export async function frontedOrdersReady(env, { tabId, userId, buyerBuilderId = null }) {
  try {
    await ensureFrontedOrders(env, { tabId, userId, buyerBuilderId });
    return true;
  } catch (error) {
    console.error('tab: a fronted line has no order and it could not be finished; the tab is not collected until it is', tabId, error?.message || error);
    await env.DB.prepare(`INSERT INTO admin_action_log (log_id, admin_user_id, action_type, target_type, target_id, detail_json)
      SELECT ?, NULL, 'tab_fronted_order_unfinished', 'purchase_tab', ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM admin_action_log WHERE action_type = 'tab_fronted_order_unfinished' AND target_id = ?)`)
      .bind(`admin-action-${crypto.randomUUID()}`, tabId, JSON.stringify({ tabId, userId, reason: String(error?.message || error).slice(0, 300) }), tabId)
      .run().catch((logError) => console.error('tab: the unfinished fronted order was not logged', tabId, logError));
    return false;
  }
}
