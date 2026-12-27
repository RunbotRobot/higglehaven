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
