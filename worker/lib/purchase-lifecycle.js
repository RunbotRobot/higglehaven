// #2615 (leaf of #2540, itself sub-issue of #2502/#2500's worker/index.js
// module split): the purchase lifecycle actions reachable after a purchase
// already exists -- the /api/purchases dispatcher itself, marking a
// physical good shipped, confirming delivery via the unauthenticated
// tracking-link token, and the seller/admin-initiated refund + buyer-
// initiated auto-resolve dispute paths, plus every helper exclusively used
// by them. Extracted verbatim, zero behavior change. Depended on the
// sibling "purchase creation" leaf (#2614, worker/lib/purchase-creation.js)
// landing first for purchaseFromRow/handlePurchaseFinalize.
//
// Deliberately NOT included here (stays with the sibling "purchase
// creation" leaf, #2614, since this leaf's own functions only call it, not
// the other way around): purchaseFromRow, handlePurchaseFinalize, and
// every other helper exclusive to that leaf.
import { purchaseProductName, orderProductText, ORPHANED_PRODUCT_NAME, ORPHANED_SELLER_NAME } from './purchase-record.js';
import { waitingBankPaymentsStatement, waitingBankPaymentFromRow } from './bank-payments.js'; // #5140
import { owedTabStatement, owedTabFromRows } from './tab-mine.js'; // #5135
import { shippingAddressFromRow } from './shipping-address.js'; // #4599
import { refundDetailsFor, refundCentsEach, cardChargeKeptOnRefund } from './refund-amounts.js'; // #4982
import { undoUncollectedFrontedOrder, uncollectedTabRefundMessage } from './tab-front.js'; // #5814
import { bankPriceModelEnabled } from './bank-price-amounts.js'; // #5813
import { json, HttpError, clientIp, ERROR_CODES } from './http.js';
import { checkRateLimit } from './rate-limit.js';
import {
  readJson, stringValue, queryLimit, decodeCursor, encodeCursor,
} from './validation.js';
import {
  requireSessionBuilder, requireCurrentUser, requireAdmin, assertOwner, sha256Hex,
} from './auth.js';
import { adminActionLogStatement } from './admin-log.js';
import { fireNotification } from './notifications.js';
import { handlePurchaseFinalize, purchaseFromRow, trackingFromRow } from './purchase-creation.js';
import { purchaseSellerShareCents } from './seller-payouts-tax.js';
import { latestDisputesByPurchase } from './purchase-disputes.js'; // #4651
import { sessionIsPurchaseBuyer, BUYER_PURCHASES_MATCH_SQL } from './purchase-buyer.js';
import { handleSellerFeedbackCreate, handleSellerFeedbackEdit, handleSellerFeedbackDelete } from './reputation.js';
import { utcDayText } from '../../shared/date-text.js';
import { withLedgerNote } from './higgles-ledger.js'; // #5912
import { sendEarningsRefundOnce, earningsRefundMessage } from './earnings-refund.js'; // #5924 leaf 3
import { SHARE_UNITS_PER_CENT, settlePurchaseFraction } from './builder-share.js'; // #5248
import { settleSellerFraction } from './seller-carry.js'; // #5811
import { paidFromEarnings } from './basket-orders.js'; // #5924
import { formatCentsExact } from '../../shared/money.js'; // #5248
import {
  stripeConfigured, stripeRequest, sellerExists, requireSessionSeller, formatCents,
} from '../index.js';

// #1978: workerd requires every named export of the main Worker entry
// module (worker/index.js) to be a function/class binding, not a plain
// const -- confirmed the hard way, per worker/lib/builder-profile.js's own
// comment on its identical D1_MAX_BOUND_PARAMETERS duplication. Duplicated
// here rather than exported-and-imported for that reason, same as
// worker/lib/stripe.js/seller-payouts-tax.js/seller-profile.js's own
// identical STRIPE_RATE_LIMIT_MAX copies -- this leaf's own
// handlePurchaseRefund is just one more caller of the same shared-key-rate-
// limit shape, not a reason to centralize it.
const STRIPE_RATE_LIMIT_MAX = 20;

// #651 (owner, Control Room, 2026-09-10): a real-money refund pays back
// only this fraction of the original total, never the full 100% — closes
// a fraud triangle (buy fake sale, cash out builder commission, refund
// full price) that a no-floor-guard refund would otherwise leave open. Set
// to exactly 1 - (PURCHASE_COMMISSION_RATE * PURCHASE_BUILDER_SPLIT), i.e.
// 1 minus the builder's typical share of a sale, so the haircut exactly
// offsets what the triangle could otherwise net — see handlePurchaseRefund's
// own comment for the full reasoning. Not derived from the other constants
// programmatically since the owner's own number (99%) is the actual
// policy, publish on a refund-policy page verbatim — this should change
// only if that policy itself changes, not silently drift if the
// commission rate ever does. #2614 moved PURCHASE_COMMISSION_RATE/
// PURCHASE_BUILDER_SPLIT themselves into worker/lib/purchase-creation.js;
// this constant's own derivation still references their values there. #5139: with PAYMENT_CHOICE_ENABLED on, the builder's part is 1%
// of the sale again (a third of a 3% commission), so the 99% still equals 1 minus the builder's share.
// #4341: whether the product an order was for is set to not accept returns, so the seller's own views can say so
// instead of offering a Refund the server will refuse (handlePurchaseRefund below reads the same flag).
function templateNoReturns(metadataJson) {
  try { return JSON.parse(metadataJson || '{}').noReturns === true; } catch { return false; }
}
// #2020 (sub-issue of #1212, owner-settled shape 2026-10-13): "disputes/
// refund requests at or below $15-25... exact value at implementer's
// discretion within that range" — picked the midpoint.
const DISPUTE_AUTO_RESOLVE_THRESHOLD_CENTS = 2000;
const DISPUTE_RATE_LIMIT_MAX = 20;
// Same unauthenticated-by-design reasoning as PURCHASE_FINALIZE_RATE_LIMIT_MAX
// (worker/lib/purchase-creation.js, #2614) — handlePurchaseConfirmDelivery has
// no buyer account to authenticate against either, so it's keyed by client IP
// rather than a builder/seller id.
const CONFIRM_DELIVERY_RATE_LIMIT_MAX = 20;

// #3196: the one place the dispute endpoint's "this purchase can no longer be
// disputed" rule lives, shared with GET /api/purchases/mine's `canDispute` so
// the list can never promise an action the endpoint then refuses. Returns null
// when the purchase is still open to a dispute, else the endpoint's refusal.
function disputeBlock(purchase) {
  if (purchase.refunded_at) {
    return { status: 409, message: 'This purchase has already been refunded' };
  }
  if (purchase.paid_out_at) {
    return { status: 409, message: 'This purchase has already been paid out and can no longer be refunded automatically — contact support for manual reconciliation.' };
  }
  return null;
}

const MY_PURCHASES_RATE_LIMIT_MAX = 60;
const MY_PURCHASES_DEFAULT_LIMIT = 50;
// #4751: a seller's reads of their orders carry each buyer's address, so they are limited like the buyer's own list
// ("Parity across sibling surfaces"). One bucket for both seller reads: the Orders leaf and a product's Sales panel.
const SELLER_ORDERS_RATE_LIMIT_MAX = 120;

// #3196 (2/5 of #2115, "My Purchases"): the buyer's own list, keyed on the
// account (purchases.buyer_user_id, #3195), not the resettable builder
// profile. Returns only what the buyer already saw in the purchase flow plus
// three computed flags: no payment-intent id, no delivery token, no host
// builder, no commission figures. Every row here is the caller's by account
// (buyer_user_id), and the feedback and dispute actions authorise on the same
// account (#3214), so the flags below never depend on the resettable builder
// profile: a receipt whose builder link was cleared by a reset still offers
// both actions.
async function handleMyPurchases(request, env, url) {
  const db = env.DB;
  const user = await requireCurrentUser(request, db);
  await checkRateLimit(db, `purchases-mine:${user.user_id}`, MY_PURCHASES_RATE_LIMIT_MAX);
  const limit = queryLimit(url.searchParams.get('limit'), MY_PURCHASES_DEFAULT_LIMIT);
  const cursor = decodeCursor(url.searchParams.get('cursor'));
  const conditions = ['p.buyer_user_id = ?'];
  const bindings = [user.user_id];
  if (cursor) {
    conditions.push('(p.created_at < ? OR (p.created_at = ? AND p.purchase_id < ?))');
    bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
  }
  const purchasesStatement = db.prepare(`
    SELECT p.purchase_id, p.created_at, p.seller_id, p.quantity, p.total_cents, p.shipping_cents, p.is_digital_good,
           p.payment_method, p.card_charge_cents, p.bank_discount_cents, p.payment_intent_id, p.tax_cents, p.tab_id, p.seller_share_units,
           p.basket_order_id, p.shipped_at, p.shipping_carrier, p.tracking_number, p.refunded_at, p.refunded_amount_cents, p.paid_out_at, p.shipping_address_json, p.shipping_address_cleared_at,
           p.product_name AS recorded_name, p.product_kind AS recorded_kind, p.seller_name AS recorded_seller_name, p.product_description, p.product_specs_json,
           p.template_id, p.delivery_confirmed_at, t.name AS live_name, s.label AS live_seller_name,
           EXISTS (
             SELECT 1 FROM sellers su_s JOIN account_suspensions su ON su.user_id = su_s.user_id
             WHERE su_s.seller_id = p.seller_id AND su.lifted_at IS NULL AND su.escalated_at IS NULL
           ) AS seller_suspended,
           f.rating AS feedback_rating, f.text AS feedback_text,
           (SELECT CASE WHEN br.settled_at IS NULL THEN 0 ELSE 1 END FROM bank_returns br WHERE br.purchase_id = p.purchase_id) AS bank_return_settled,
           pr.review_id AS product_review_id, pr.rating AS product_review_rating, pr.text AS product_review_text
    FROM purchases p
    LEFT JOIN catalog_templates t ON t.template_id = p.template_id
    LEFT JOIN sellers s ON s.seller_id = p.seller_id
    LEFT JOIN seller_feedback f ON f.purchase_id = p.purchase_id
    LEFT JOIN product_reviews pr ON pr.purchase_id = p.purchase_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY p.created_at DESC, p.purchase_id DESC LIMIT ?
  `).bind(...bindings, limit + 1);
  // #5140: the first page also carries the account's bank payments still on their way (none while the payment switch has
  // never been on), read in the same round trip as the orders. A later page is orders only.
  // #5135: and the tab still owed, if there is one (see worker/lib/tab-mine.js).
  const [purchaseRows, waitingRows, tabRows] = cursor
    ? [await purchasesStatement.all(), null, null]
    : await db.batch([purchasesStatement, waitingBankPaymentsStatement(db, user.user_id), owedTabStatement(db, user.user_id)]);
  const owedTab = tabRows ? owedTabFromRows(tabRows.results, { model: bankPriceModelEnabled(env) }) : null; // #5813
  const results = purchaseRows.results;
  const hasMore = results.length > limit;
  const page = results.slice(0, limit);
  const last = page.at(-1);
  return json({
    purchases: page.map((row) => {
      const hasFeedback = row.feedback_rating !== null && row.feedback_rating !== undefined;
      const hasItemInHand = !!row.is_digital_good || !!row.shipped_at || !!row.delivery_confirmed_at; // #4918
      return {
        purchaseId: row.purchase_id,
        createdAt: row.created_at,
        // #3776: the order's own record first (written when it was made),
        // then the live row for an order not yet backfilled; nothing
        // surviving reads plainly, beside the order's own date and price.
        productName: row.recorded_name || row.live_name || ORPHANED_PRODUCT_NAME,
        productKind: row.recorded_kind || null,
        ...orderProductText(row), // #5258
        sellerName: row.recorded_seller_name || row.live_seller_name || ORPHANED_SELLER_NAME,
        quantity: row.quantity,
        totalCents: row.total_cents,
        // #5139: what the buyer paid for it. With the payment switch on a card payment carries the card companies' charge on top of
        // totalCents (the price the shares were taken on), so this, not totalCents, is the figure a buyer's view shows.
        chargedCents: row.total_cents + (row.card_charge_cents ?? 0),
        // #5564: the sales tax the order carried, on top of chargedCents (0 for every order made with sales tax off, and outside
        // Washington). Kept apart so the buyer's view names it as its own figure beside the price, as the receipt does (#5116).
        taxCents: row.tax_cents ?? 0,
        paymentMethod: row.payment_method ?? 'card',
        cardChargeCents: row.card_charge_cents ?? 0,
        bankDiscountCents: row.bank_discount_cents ?? 0,
        // #5813: the order was priced by the bank-price model (only such an order has its seller's exact share recorded), so the
        // page names a bank payment's saving the way that model means it. Said only when true.
        ...(row.seller_share_units != null ? { priceModel: true } : {}),
        // #5534: an order with a price and no payment on record took the no-card path (an admin buying from a seller without
        // finished payouts, #653), and My purchases says so (#5120). Decided here, where the payment is known: the page was
        // deciding it from a payment id this route never sent, so every paid order read as a test. The id itself stays here.
        // #5814: nor is an order sold on a tab and not yet collected a test: it is a real sale, the seller has been paid, and the buyer will
        // be charged for it when their tab is collected. `onTab` says so, and the page says "On your tab" where it would have said "test".
        testPurchase: row.total_cents > 0 && !row.payment_intent_id && !row.tab_id,
        ...(row.tab_id && !row.payment_intent_id ? { onTab: true } : {}),
        shippingCents: row.shipping_cents ?? 0, // #4812: the part of totalCents that was shipping (included in it)
        isDigitalGood: !!row.is_digital_good,
        // #4599: the address this order was bought for, its own copy (null for a digital good or an older order).
        shippingAddress: shippingAddressFromRow(row.shipping_address_json),
        addressClearedAt: row.shipping_address_cleared_at ?? null, // #4636
        // #4617: the lines of one basket payment share this id, so My purchases can show them as one order (null for an
        // ordinary one-product purchase). Each line is still its own order for confirming, rating and refunding.
        basketOrderId: row.basket_order_id || null,
        shippedAt: row.shipped_at,
        // #4823: a paid, unshipped, unrefunded physical order whose seller is suspended cannot move until the suspension
        // ends; My purchases says so in plain words (never why, never the word suspended), the same condition the buyer's
        // notice uses. The flag clears by itself when the suspension is lifted.
        sellerCannotShip: !!row.seller_suspended && !row.shipped_at && !row.refunded_at && !row.is_digital_good && !row.delivery_confirmed_at,
        shippingCarrier: row.shipping_carrier, // #4600
        trackingNumber: row.tracking_number,
        refundedAt: row.refunded_at,
        refundedAmountCents: row.refunded_amount_cents,
        // #5141: this order was cancelled because the buyer's bank returned its payment (a row in bank_returns); `bankOff` while
        // that return still holds paying by bank off for their account. Absent for every other order.
        ...(row.bank_return_settled === null || row.bank_return_settled === undefined ? {} : { bankReturn: { bankOff: !row.bank_return_settled } }),
        // Same rules handleSellerFeedbackCreate / handlePurchaseDispute apply:
        // a seller on record, not refunded, no feedback yet / not already
        // refunded or paid out.
        // #4918: a physical order is rated after it has shipped ("ask a buyer for feedback after they have had the item");
        // a digital good is in hand at once. Only what My purchases offers: the rating routes are unchanged.
        canLeaveFeedback: !!row.seller_id && !row.refunded_at && !hasFeedback && hasItemInHand,
        feedback: hasFeedback ? { rating: row.feedback_rating, text: row.feedback_text } : null,
        // #3775: rating a product is one-to-one with an order. The product on
        // this order, the rating given for it (if any), and whether this order
        // can still be rated (a product that still exists, not refunded, not yet rated).
        templateId: row.template_id,
        productReview: row.product_review_id
          ? { reviewId: row.product_review_id, rating: row.product_review_rating, text: row.product_review_text }
          : null,
        canReviewProduct: row.live_name !== null && row.live_name !== undefined && !row.refunded_at && !row.product_review_id && hasItemInHand,
        canDispute: disputeBlock(row) === null,
      };
    }),
    nextCursor: hasMore ? encodeCursor(last.created_at, last.purchase_id) : null,
    ...(waitingRows ? { bankPayments: waitingRows.results.map(waitingBankPaymentFromRow) } : {}),
    ...(owedTab ? { tab: owedTab } : {}),
  });
}

export async function handlePurchases(request, env, route, url) {
  const db = env.DB;

  // Ahead of the generic GET below: /mine is its own two-segment route.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'mine') {
    return handleMyPurchases(request, env, url);
  }

  if (request.method === 'POST' && route.length === 2 && route[1] === 'finalize') {
    return handlePurchaseFinalize(request, env);
  }

  if (request.method === 'GET' && route.length === 1) {
    const builderId = url.searchParams.get('builderId');
    const templateId = url.searchParams.get('templateId');
    const danglingSeller = url.searchParams.get('danglingSeller');
    // #3704 (Sell in the bud, slice 3): every sale of the signed-in seller's own products, newest
    // first, for the Orders leaf. Read-only and scoped to the session's seller, so it needs no id
    // from the client; Mark shipped and Refund still go through their own routes unchanged.
    // #4600: each sale carries its own copy of the address the buyer gave (null for a digital good or an older order),
    // read only here and on the product's own Sales list, both scoped to the seller of that order; never on the host's
    // commission view (builderId), whose builder is not the seller.
    if (url.searchParams.get('mine') === 'seller') {
      const sessionSeller = await requireSessionSeller(request, db);
      await checkRateLimit(db, `purchases-seller:${sessionSeller.seller_id}`, SELLER_ORDERS_RATE_LIMIT_MAX);
      // #4541: a seller with more than a page of sales reaches the older ones by cursor (newest first, same shape as
      // My purchases), so Mark shipped and Refund are never out of reach of an old order.
      const limit = queryLimit(url.searchParams.get('limit'), 100);
      const cursor = decodeCursor(url.searchParams.get('cursor'));
      const conditions = ['p.seller_id = ?'];
      const bindings = [sessionSeller.seller_id];
      if (cursor) {
        conditions.push('(p.created_at < ? OR (p.created_at = ? AND p.purchase_id < ?))');
        bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
      }
      const { results } = await db.prepare(`
        SELECT p.*, t.name AS live_name, t.metadata_json AS template_metadata_json
        FROM purchases p
        LEFT JOIN catalog_templates t ON t.template_id = p.template_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY p.created_at DESC, p.purchase_id DESC LIMIT ?
      `).bind(...bindings, limit + 1).all();
      const hasMore = results.length > limit;
      const page = results.slice(0, limit);
      const last = page.at(-1);
      const total = await db.prepare('SELECT COUNT(*) AS count FROM purchases WHERE seller_id = ?').bind(sessionSeller.seller_id).first();
      const disputes = await latestDisputesByPurchase(db, page.map((row) => row.purchase_id)); // #4651
      const refundOf = await refundCentsEach(db, page.filter((row) => !row.refunded_at)); // #4982: what a refund would return, line by line
      return json({
        // #3776: the order's own recorded name first, then the live product, so a delisted product
        // is still named on the seller's side too.
        purchases: page.map((row) => ({ ...purchaseFromRow(row), refundCents: row.payment_intent_id ? (refundOf.get(row.purchase_id) ?? purchaseFromRow(row).refundCents) : null, ...trackingFromRow(row), shippingAddress: shippingAddressFromRow(row.shipping_address_json), noReturns: templateNoReturns(row.template_metadata_json), productName: row.product_name || row.live_name || ORPHANED_PRODUCT_NAME, ...orderProductText(row), dispute: disputes.get(row.purchase_id) ?? null })),
        nextCursor: hasMore ? encodeCursor(last.created_at, last.purchase_id) : null,
        totalCount: total.count,
      });
    }
    // #1824: the admin dashboard's purchases-fallback panel needs a way to
    // find the purchases its own refund/mark-shipped admin-override
    // branches exist for (a seller_id that's non-null but no longer in
    // `sellers` -- see sellerExists' own comment) -- there was no way to
    // list those before this, only the two session-scoped filters below.
    // Admin-only since, unlike builderId/templateId above, nothing here is
    // scoped back to the caller's own session at all.
    if (danglingSeller) {
      await requireAdmin(request, db);
      const { results } = await db.prepare(`
        SELECT * FROM purchases
        WHERE seller_id IS NOT NULL AND seller_id NOT IN (SELECT seller_id FROM sellers)
        ORDER BY created_at DESC LIMIT 100
      `).all();
      const total = await db.prepare(`
        SELECT COUNT(*) AS count FROM purchases
        WHERE seller_id IS NOT NULL AND seller_id NOT IN (SELECT seller_id FROM sellers)
      `).first();
      return json({ purchases: results.map(purchaseFromRow), totalCount: total.count });
    }
    // builderId lists everything hosted on that builder's own land (their
    // "did I earn commission" view); templateId lists every sale of one
    // product across every builder who happens to host an instance of it
    // (the product's own seller's "did my product sell" view — see
    // "Simulated purchases" / "Refunds" in docs/API.md). Exactly one is
    // required; there's no "list everything" mode.
    if (builderId) {
      const id = stringValue(builderId, 'builderId');
      const sessionBuilder = await requireSessionBuilder(request, db);
      assertOwner(id, sessionBuilder.builder_id, 'Not your purchases');
      const { results } = await db.prepare(`
        -- #4541: still the newest 100 only, with totalCount beside it; past 100 hosted sales the older ones are not
        -- listed here (the seller-side Orders leaf above pages, this commission view does not yet).
        SELECT * FROM purchases WHERE builder_id = ? ORDER BY created_at DESC LIMIT 100
      `).bind(id).all();
      // The list above is capped at 100 rows (no pagination) — fine for the
      // list itself, but a naive .length undercounts once a builder has more
      // than 100 purchases. A dedicated COUNT has no such cap (same fix
      // already applied to the notifications unread badge).
      const total = await db.prepare('SELECT COUNT(*) AS count FROM purchases WHERE builder_id = ?').bind(id).first();
      return json({ purchases: results.map(purchaseFromRow), totalCount: total.count });
    }
    if (templateId) {
      const id = stringValue(templateId, 'templateId');
      const template = await db.prepare('SELECT seller_id, metadata_json FROM catalog_templates WHERE template_id = ?').bind(id).first();
      if (!template) throw new HttpError('Catalog template not found', 404);
      // #940: catalog_templates.seller_id has no FK constraint, so it can be
      // a genuinely dangling value once the owning seller self-deletes their
      // account (no live session can ever resolve to a deleted seller_id,
      // per getOrCreateSellerForUser) -- a plain truthiness check here would
      // 403 this endpoint forever, for everyone, the same way #932/#934/#936/
      // #937 already found on this resource's other sibling handlers.
      // #4673: a product with no seller at all (a seeded or fixture product) has nobody to ask, so like the dangling
      // case it is an admin's to read: its orders carry each buyer's address and payment reference, and the route
      // used to answer anyone for it.
      if (template.seller_id && await sellerExists(db, template.seller_id)) {
        const sessionSeller = await requireSessionSeller(request, db);
        assertOwner(template.seller_id, sessionSeller.seller_id, 'Not your product');
        await checkRateLimit(db, `purchases-seller:${sessionSeller.seller_id}`, SELLER_ORDERS_RATE_LIMIT_MAX); // #4751
      } else {
        await requireAdmin(request, db);
      }
      const { results } = await db.prepare(`
        -- #4541: a product's Sales panel shows the newest 100 and says so; past 100 sales of one product the older
        -- orders are reached from the Orders leaf (?mine=seller), which pages.
        SELECT * FROM purchases WHERE template_id = ? ORDER BY created_at DESC LIMIT 100
      `).bind(id).all();
      const total = await db.prepare('SELECT COUNT(*) AS count FROM purchases WHERE template_id = ?').bind(id).first();
      const disputes = await latestDisputesByPurchase(db, results.map((row) => row.purchase_id)); // #4651
      const refundOf = await refundCentsEach(db, results.filter((row) => !row.refunded_at)); // #4982
      return json({ purchases: results.map((row) => ({ ...purchaseFromRow(row), refundCents: row.payment_intent_id ? (refundOf.get(row.purchase_id) ?? purchaseFromRow(row).refundCents) : null, ...trackingFromRow(row), shippingAddress: shippingAddressFromRow(row.shipping_address_json), noReturns: templateNoReturns(template.metadata_json), dispute: disputes.get(row.purchase_id) ?? null })), totalCount: total.count });
    }
    throw new HttpError('builderId, templateId, mine=seller, or danglingSeller is required', 400);
  }

  if (request.method === 'POST' && route.length === 3 && route[2] === 'refund') {
    return handlePurchaseRefund(request, env, route[1]);
  }

  if (request.method === 'POST' && route.length === 3 && route[2] === 'dispute') {
    return handlePurchaseDispute(request, env, route[1]);
  }

  if (request.method === 'POST' && route.length === 3 && route[2] === 'mark-shipped') {
    return handleMarkShipped(request, env, route[1]);
  }

  if (request.method === 'PATCH' && route.length === 3 && route[2] === 'tracking') {
    return handleTrackingCorrection(request, env, route[1]);
  }

  if (request.method === 'POST' && route.length === 3 && route[2] === 'feedback') {
    return handleSellerFeedbackCreate(request, env, route[1]);
  }

  if (request.method === 'PATCH' && route.length === 3 && route[2] === 'feedback') {
    return handleSellerFeedbackEdit(request, env, route[1]);
  }

  if (request.method === 'DELETE' && route.length === 3 && route[2] === 'feedback') {
    return handleSellerFeedbackDelete(request, env, route[1]);
  }

  // Unauthenticated on purpose — see buildDeliveryConfirmFields' own
  // comment: there is no buyer account here to authenticate against, so
  // the unguessable token itself (hashed before ever reaching the DB) is
  // the only credential this needs, the same trust model a real
  // guest-checkout tracking link already relies on.
  if (request.method === 'POST' && route.length === 2 && route[1] === 'confirm-delivery') {
    return handlePurchaseConfirmDelivery(request, env);
  }

  return json({ error: 'Not found' }, 404);
}

// #454: seller-initiated (there's no buyer/shipping-carrier integration to
// do this automatically) — starts the 7-day fallback clock for a physical
// real-money purchase's payout hold (see PHYSICAL_GOOD_HOLD_DAYS). A
// digital good or a simulated (higgles) purchase has nothing to ship.
const MARK_SHIPPED_RATE_LIMIT_MAX = 20;

// #4600: the carrier and tracking number a seller may give when marking an order shipped (and correct afterwards).
// Both are optional free text, trimmed; an empty one clears it. The caps are generous for any real carrier name and
// tracking number, and control characters are refused so the value is safe to show as plain text.
const SHIPPING_CARRIER_MAX_LENGTH = 40;
const TRACKING_NUMBER_MAX_LENGTH = 64;

function optionalTrackingText(value, field, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new HttpError(`${field} must be text`, 400);
  const text = value.trim();
  if (text === '') return null;
  if (text.length > max) throw new HttpError(`${field} can be at most ${max} characters`, 400);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new HttpError(`${field} cannot contain line breaks or control characters`, 400);
  return text;
}

// Mark shipped has always been a bare POST; the details are optional, so a request with no body at all still works.
async function readShippingDetails(request) {
  if (!request.headers.get('content-type')?.includes('application/json')) return { carrier: null, trackingNumber: null };
  // A client that says JSON but sends nothing (the admin dashboard's bare POST) means no details.
  if (!(await request.clone().text()).trim()) return { carrier: null, trackingNumber: null };
  const input = await readJson(request);
  return {
    carrier: optionalTrackingText(input?.carrier, 'carrier', SHIPPING_CARRIER_MAX_LENGTH),
    trackingNumber: optionalTrackingText(input?.trackingNumber, 'trackingNumber', TRACKING_NUMBER_MAX_LENGTH),
  };
}


async function handleMarkShipped(request, env, purchaseId) {
  const db = env.DB;
  const purchase = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  if (!purchase) return json({ error: 'Purchase not found' }, 404);
  // #937: seller_id can be non-null yet dangling -- pointing at a seller row
  // DELETE /api/sellers/:id already removed. Without this sellerExists
  // check, assertOwner below would 403 forever once that happens (no live
  // session can ever match an id no longer in `sellers`), permanently
  // locking out this purchase's mark-shipped call. Mirrors
  // handlePurchaseRefund's own fallback to requireAdmin for the same reason.
  let admin;
  if (purchase.seller_id && await sellerExists(db, purchase.seller_id)) {
    const sessionSeller = await requireSessionSeller(request, db);
    assertOwner(purchase.seller_id, sessionSeller.seller_id, 'Not your product');
  } else {
    admin = await requireAdmin(request, db);
  }
  await checkRateLimit(db, `mark-shipped:${admin ? admin.user_id : purchase.seller_id}`, MARK_SHIPPED_RATE_LIMIT_MAX);
  const { carrier, trackingNumber } = await readShippingDetails(request); // #4600
  if (!purchase.payment_intent_id) {
    throw new HttpError('Only real-money purchases can be marked shipped', 400);
  }
  if (purchase.is_digital_good) {
    throw new HttpError('Digital goods have nothing to ship', 400);
  }
  if (purchase.shipped_at) {
    throw new HttpError('This purchase is already marked shipped', 409);
  }
  if (purchase.refunded_at) {
    throw new HttpError('This purchase has been refunded', 400);
  }
  // #925: the shipped_at check above and this UPDATE were a check-then-act
  // race -- two concurrent requests could both pass the check and both
  // write, silently overwriting shipped_at with whichever landed second.
  // Folding the guard into the UPDATE's own WHERE clause closes it, same
  // pattern as the other claim-before-act writes in this file (landlet-
  // level guards, friendship-accept, refund guards).
  // #1384: also re-checks refunded_at IS NULL here, not just above -- the
  // eager refunded_at read a few lines up is a fast-path only, same as
  // #925's own shipped_at read; a concurrent handlePurchaseRefund landing
  // in the window between that read and this write used to still let
  // shipped_at get set (and the "it shipped!" notification fire) on a
  // purchase that was, by the time this actually committed, refunded.
  const result = await db.prepare(
    'UPDATE purchases SET shipped_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\', \'now\'), shipping_carrier = ?, tracking_number = ? WHERE purchase_id = ? AND shipped_at IS NULL AND refunded_at IS NULL',
  ).bind(carrier, trackingNumber, purchaseId).run();
  if (result.meta.changes === 0) {
    const current = await db.prepare('SELECT shipped_at, refunded_at FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
    if (current.refunded_at) throw new HttpError('This purchase has been refunded', 400);
    throw new HttpError('This purchase is already marked shipped', 409);
  }
  // Logged only once the update above actually succeeded, same reasoning as
  // handlePurchaseRefund's own admin-override log: `admin` is only set on
  // the dangling/ownerless-fallback branch above, so an ordinary
  // seller-initiated mark-shipped logs nothing here.
  if (admin) {
    await adminActionLogStatement(db, admin.user_id, 'mark_shipped_override', 'purchase', purchaseId).run();
  }
  // #1288: every other "something happened that the other party should
  // passively learn about" event already fires a notification (dimension
  // changes, auction bids/sales, purchase sale/refund, friend requests,
  // reviews) -- the buyer waiting on a physical purchase was the one
  // missing. buyer_builder_id (not purchase.builder_id, the *hosting*
  // builder clawBackPurchaseCommission notifies for a different reason)
  // can be null (pre-#1112 purchase, or a self-deleted buyer -- ON DELETE
  // SET NULL), so skipped silently rather than erroring, same guard
  // clawBackPurchaseCommission uses for its own nullable builder_id.
  if (purchase.buyer_builder_id) {
    const template = { name: await purchaseProductName(db, purchase) }; // #3776: the order's own record
    await fireNotification(db, purchase.buyer_builder_id,
      `"${template?.name || 'A product'}" has shipped!`, null, 'purchases'); // #4498: a tap opens My purchases
  }
  const updated = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  return json({ purchase: { ...purchaseFromRow(updated), ...trackingFromRow(updated) } });
}

// #4600: the seller corrects the carrier and tracking number of an order already marked shipped (a typo, a number that
// came later). Same ownership rule as Mark shipped (the admin fallback for a dangling seller included); the buyer is
// not notified again, they simply read the corrected line on their order.
async function handleTrackingCorrection(request, env, purchaseId) {
  const db = env.DB;
  const purchase = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  if (!purchase) return json({ error: 'Purchase not found' }, 404);
  let admin;
  if (purchase.seller_id && await sellerExists(db, purchase.seller_id)) {
    const sessionSeller = await requireSessionSeller(request, db);
    assertOwner(purchase.seller_id, sessionSeller.seller_id, 'Not your product');
  } else {
    admin = await requireAdmin(request, db);
  }
  await checkRateLimit(db, `mark-shipped:${admin ? admin.user_id : purchase.seller_id}`, MARK_SHIPPED_RATE_LIMIT_MAX);
  const { carrier, trackingNumber } = await readShippingDetails(request);
  if (!purchase.shipped_at) throw new HttpError('Mark this order shipped first', 409);
  if (purchase.refunded_at) throw new HttpError('This purchase has been refunded', 400);
  await db.prepare('UPDATE purchases SET shipping_carrier = ?, tracking_number = ? WHERE purchase_id = ?')
    .bind(carrier, trackingNumber, purchaseId).run();
  if (admin) await adminActionLogStatement(db, admin.user_id, 'tracking_override', 'purchase', purchaseId).run();
  const updated = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  return json({ purchase: { ...purchaseFromRow(updated), ...trackingFromRow(updated) } });
}

async function handlePurchaseConfirmDelivery(request, env) {
  const db = env.DB;
  await checkRateLimit(db, `confirm-delivery:${clientIp(request)}`, CONFIRM_DELIVERY_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const token = stringValue(input.token, 'token');
  const tokenHash = await sha256Hex(token);
  const purchase = await db.prepare('SELECT purchase_id, template_id, seller_id, delivery_confirmed_at, refunded_at FROM purchases WHERE delivery_confirm_token_hash = ?')
    .bind(tokenHash).first();
  if (!purchase) throw new HttpError('This delivery-confirmation link is invalid.', 400);
  if (purchase.refunded_at) throw new HttpError('This purchase has been refunded.', 400);
  // Idempotent — clicking an already-confirmed link again (a second visit,
  // a bookmark) is a no-op, not an error. #1361: the guard is folded into
  // the UPDATE's own WHERE clause rather than branching on the preceding
  // read, so two concurrent requests with the same token can't both pass a
  // stale check and both fire the notification below — same pattern as
  // handleMarkShipped's own #925 fix just above.
  // #1384: also re-checks refunded_at IS NULL here, not just above -- the
  // eager read a few lines up is a fast-path only, same as #925's own
  // shipped_at read; a concurrent handlePurchaseRefund landing in the
  // window between that read and this write used to still let
  // delivery_confirmed_at get set (releasing the seller's payout hold
  // early and notifying them) on a purchase that was, by the time this
  // actually committed, refunded.
  const result = await db.prepare(
    'UPDATE purchases SET delivery_confirmed_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\', \'now\') WHERE purchase_id = ? AND delivery_confirmed_at IS NULL AND refunded_at IS NULL',
  ).bind(purchase.purchase_id).run();
  if (result.meta.changes === 0) {
    // Disambiguates the two reasons this UPDATE could no-op: already
    // confirmed (genuinely idempotent, still returns success below) vs.
    // refunded in the race window just described (not idempotent -- the
    // purchase was never actually confirmed, so this must still error the
    // same way the eager check above would have caught it synchronously).
    const current = await db.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(purchase.purchase_id).first();
    if (current.refunded_at) throw new HttpError('This purchase has been refunded.', 400);
  }
  if (result.meta.changes > 0) {
    // #1289: per #1043's own convention, every other real "something
    // happened that the other party should passively learn about" event in
    // this file fires a notification — this is also what releases the
    // seller's payout hold early (ahead of the 7-day shipped-at fallback,
    // see docs/API.md's "Seller payout" section), so the seller has a real
    // reason to want to know rather than re-poll for it. A seller-less or
    // dangling seller_id (same guard handleProductReviews' own notification
    // code uses) simply has nobody to notify.
    if (purchase.seller_id && await sellerExists(db, purchase.seller_id)) {
      const template = { name: await purchaseProductName(db, purchase) }; // #3776: the order's own record
      const owner = await db.prepare(`
        SELECT b.builder_id AS builder_id FROM sellers s
        JOIN builders b ON b.user_id = s.user_id
        WHERE s.seller_id = ?
      `).bind(purchase.seller_id).first();
      if (owner) {
        await fireNotification(db, owner.builder_id,
          `"${template?.name || 'A product'}" delivery was confirmed by the buyer.`, null, 'orders'); // #4498: a tap opens Orders
      }
    }
  }
  return json({ confirmed: true });
}

// #871: stable across a genuine client/network retry of the same refund
// (unlike a fresh crypto.randomUUID() per call), so a lost-response retry
// reuses the same Idempotency-Key and Stripe recognizes it as a duplicate
// instead of processing a second real refund. Exported for direct testing,
// since STRIPE_SECRET_KEY is never configured in this test suite.
export function refundIdempotencyKey(purchaseId) {
  return `refund:${purchaseId}`;
}

// #5551: Stripe keeps an idempotency key for 24 hours only. A cart line's refund is several calls and is released for another try when a later
// one fails; pressed again a day on, the first call's key has expired and Stripe would make a second refund, which for a cart line (a small part
// of one shared charge) fits in what is left. So the refund carries the purchase's id as metadata, and before sending it the charge's refunds are
// read: one of ours that is not failed or cancelled means it was already made. (A refund made before this note has no metadata, so for it the
// key alone still covers the first 24 hours, as before.)
async function sendLineRefundOnce(env, purchase, amountCents) {
  const list = await stripeRequest(env, 'GET', `refunds?payment_intent=${encodeURIComponent(purchase.payment_intent_id)}&limit=100`);
  const made = (list?.data || []).some((r) => r?.metadata?.purchaseId === purchase.purchase_id && r.status !== 'failed' && r.status !== 'canceled');
  if (made) return;
  await stripeRequest(env, 'POST', 'refunds', {
    payment_intent: purchase.payment_intent_id,
    amount: amountCents,
    metadata: { purchaseId: purchase.purchase_id },
  }, refundIdempotencyKey(purchase.purchase_id));
}

// #3072: every path that reverses a sale reduces the *seller's* earnings, but
// only the hosting builder was ever told. Resolves the seller's builder the
// same way handlePurchaseConfirmDelivery does (sellers.user_id ->
// builders.user_id) and fires one notice. Callers invoke it only on the
// branch that performed the first real state change (never on a no-op
// replay), and only after that write has committed. Best-effort: a missing
// seller, a seller with no builder, or a failed notification never affects
// the reversal itself.
export async function notifySellerOfSaleChange(db, purchase, messageFor) {
  try {
    if (!purchase.seller_id) return;
    const owner = await db.prepare(`
      SELECT b.builder_id AS builder_id FROM sellers s
      JOIN builders b ON b.user_id = s.user_id
      WHERE s.seller_id = ?
    `).bind(purchase.seller_id).first();
    if (!owner) return;
    const template = { name: await purchaseProductName(db, purchase) }; // #3776: the order's own record
    const message = messageFor(template?.name || 'A product');
    if (message) await fireNotification(db, owner.builder_id, message, null, 'orders'); // #4498: a tap opens Orders
  } catch (err) {
    console.error('notifySellerOfSaleChange failed', purchase.purchase_id, err);
  }
}

// #1304 (No silent loss): the buyer's side of the same reversals
// notifySellerOfSaleChange covers. Fired after the write that reversed the
// money has committed, and only on the branch that did the first real state
// change. Best-effort like the seller notice. A guest/removed buyer
// (buyer_builder_id NULL) has nobody to tell.
export async function notifyBuyerOfRefund(db, purchase, amountCents, { partial = false, reason = '' } = {}) {
  try {
    if (!purchase.buyer_builder_id || !(amountCents > 0)) return;
    const template = { name: await purchaseProductName(db, purchase) }; // #3776: the order's own record
    const name = template?.name || 'Your purchase';
    await fireNotification(db, purchase.buyer_builder_id,
      `${partial ? 'Part of your payment for' : 'Your payment for'} "${name}" was refunded: ${formatCents(amountCents)} is on its way back to your original payment method.${reason ? ` ${reason}` : ''}`, null, 'purchases'); // #4498
  } catch (err) {
    console.error('notifyBuyerOfRefund failed', purchase.purchase_id, err);
  }
}

// The seller's earnings a full reversal removes: whatever their share still
// was after any earlier partial refund (purchaseSellerShareCents is the same
// math the payout and 1099-K figures use).
// #4997: `refundGrossCents`, when the refund took less than the line's whole total (the seller keeps the shipping the
// remaining items still need), scales the figure to the part taken, like the builder's clawback above.
export function sellerReversalNotice(purchase, refundGrossCents = null) {
  const wholeCents = purchaseSellerShareCents(purchase);
  const partTaken = refundGrossCents != null && purchase.total_cents > 0 && refundGrossCents < purchase.total_cents ? Math.max(0, refundGrossCents) / purchase.total_cents : 1;
  const lostCents = Math.round(wholeCents * partTaken);
  if (lostCents <= 0) return null;
  return (name) => `A sale of "${name}" was refunded or disputed, so ${formatCents(lostCents)} will no longer be part of your earnings from it.`;
}

// #4651: the seller's notice when a dispute opens, in place of the generic "refunded or disputed" one: it says what it is
// and when evidence is due. `evidenceDueBy` is an ISO time or null. Tapping the notice opens Orders (kind 'orders').
export function sellerDisputeNotice(purchase, evidenceDueBy, recovery = null) {
  const dueDay = utcDayText(evidenceDueBy);
  const dueText = dueDay ? ` Evidence is due ${dueDay}.` : '';
  // #5921 leaf 4: with the dispute cost on the seller, money really was taken from their balance at the provider when the dispute
  // opened (worker/lib/dispute-recovery.js), so the notice says what was taken, and that it comes back if they win. "Held back"
  // would be untrue then: it described only our own accounting. `recovery` is the dispute_recoveries row, null with the switch off.
  if (recovery) {
    const takenCents = Number(recovery.recovered_cents) || 0;
    if (takenCents > 0) {
      const rest = recovery.recovery_state === 'partly' ? ' The rest could not be taken from your balance yet.' : '';
      return (name) => `A dispute was opened over a sale of "${name}". ${formatCents(takenCents)} was taken back from your balance while it is decided, and is sent back to you if it is decided in your favor.${rest}${dueText} Open Orders to see it.`;
    }
    if (recovery.recovery_state === 'not_recovered' && Number(recovery.seller_share_cents) > 0) {
      return (name) => `A dispute was opened over a sale of "${name}". We could not take its money back from your balance yet.${dueText} Open Orders to see it.`;
    }
    return (name) => `A dispute was opened over a sale of "${name}".${dueText} Open Orders to see it.`;
  }
  const heldCents = purchaseSellerShareCents(purchase);
  return (name) => `A dispute was opened over a sale of "${name}"${heldCents > 0 ? `, so ${formatCents(heldCents)} is held back from your earnings while it is decided` : ''}.${dueText} Open Orders to see it.`;
}

// #5921 leaf 4: a dispute decided for the seller, when its opening took money from them: what was sent back, or that it will
// be as soon as it can (Stripe refused it, or the seller cannot be paid just now). Null when nothing was taken, so the
// ordinary "counts toward your earnings again" notice stands.
export function sellerDisputeWonNotice(recovery, restoredCents) {
  const takenCents = Number(recovery?.recovered_cents) || 0;
  if (takenCents <= 0 || !['sent', 'waiting'].includes(recovery.put_back_state)) return null;
  const counts = restoredCents > 0 ? ', and the sale counts toward your earnings again' : '';
  return (name) => recovery.put_back_state === 'sent'
    ? `A dispute over a sale of "${name}" was decided in your favor. ${formatCents(Number(recovery.put_back_cents) || takenCents)} was sent back to you${counts}.`
    : `A dispute over a sale of "${name}" was decided in your favor. ${formatCents(takenCents)} will be sent back to you as soon as it can be${counts}.`;
}

// #5921 leaf 4: a dispute decided against the seller, when its opening took money from them: it stays taken.
export function sellerDisputeLostNotice(recovery) {
  const takenCents = Number(recovery?.recovered_cents) || 0;
  if (takenCents <= 0) return null;
  return (name) => `A dispute over a sale of "${name}" was decided against you, so the ${formatCents(takenCents)} taken from your balance stays taken.`;
}

// #1086: the builder-commission clawback a reversed purchase needs —
// debit the host builder's higgles_balance_cents by the full
// builder_share_cents (allowed to go negative, per the 2026-09-10
// decision #651's own comments reference) and notify them, then revoke
// any avatar ownership that purchase granted. Shared by
// handlePurchaseRefund (this app's own seller/admin-initiated endpoint)
// and handlePurchaseReversalWebhookEvent (a Stripe-initiated chargeback
// or dashboard refund) — the side effect is identical either way; only
// who's authorized to trigger it, and whether the caller also needs to
// reverse the Stripe charge itself, differ.
// Exported so #1122's own regression test can exercise the debit/notify
// split directly, the same way refundIdempotencyKey above is exported for
// its own refund-path test.
// #4376: `buyerReason` is one plain sentence added to the buyer's refund notice (why it happened), for a refund the
// buyer did not ask for.
// #4422: `sellerKeepsEarnings` is the platform-covered refund of a counterfeit order whose seller was already paid: the
// seller's earnings stay as paid, so they are not told they were reduced.
// #5141: `buyerMessage` replaces the buyer's refund notice with a sentence of its own, for a reversal that is not a refund
// (a bank payment returned by the buyer's bank: nothing is "on its way back").
export async function clawBackPurchaseCommission(db, purchase, templateName, { buyerReason = '', buyerRefundCents = null, sellerKeepsEarnings = false, sellerNotice: sellerNoticeOverride = null, refundGrossCents = null, cardChargeKeptCents = 0, buyerMessage = null, ledgerKind = 'refund' } = {}) { // #5912: 'dispute' when a dispute withdrew the funds
  // #5811: the seller's under-a-cent part of this sale (the carry) comes back with the refund, whole or in proportion to what was
  // returned (#4982), once however often this runs. It does not depend on a builder, so it runs before the builder's part.
  await settleSellerFraction(db, purchase.purchase_id, {
    refundedCents: refundGrossCents != null && purchase.total_cents > 0 && refundGrossCents < purchase.total_cents ? refundGrossCents : Infinity,
  });
  // builder_id can be null (migrations/0062 — SET NULL on the host
  // builder's account deletion, not CASCADE, so this purchase's own record
  // survives). Nothing to claw a balance back from in that case, and
  // notifications.builder_id is itself NOT NULL, so skip both statements
  // rather than crediting/notifying a builder that no longer exists.
  if (purchase.builder_id) {
    // #1109: part of this sale's commission may have been deferred into
    // an escrowed commission_holds row (worker/lib/commission-caps.js)
    // rather than ever actually credited to higgles_balance_cents at
    // purchase time -- clawing back the full purchase.builder_share_cents
    // unconditionally would pull that never-credited amount out of the
    // balance too, driving it artificially negative. Clawing back only
    // what was actually credited (builder_share_cents minus any still-
    // active hold's own amount_cents), and revoking that hold in the same
    // step so releaseDueCommissionHolds' own cron sweep never later
    // credits a hold whose underlying purchase has since been reversed,
    // keeps this correct whether or not a cap ever applied to this sale.
    // The common case (no hold row at all) behaves exactly as before.
    //
    // #2936: revoke-first, not read-first. A plain pre-read SELECT here
    // (the old shape) can go stale against a concurrent releaseDueCommissionHolds
    // sweep -- if the sweep's own credit+release already committed between
    // this function's read and its debit, the debit below would still
    // only remove the pre-sweep "immediate share," under-clawing back by
    // exactly the amount the sweep just (correctly, on its own) credited.
    // This guarded UPDATE's own WHERE (released_at IS NULL AND revoked_at
    // IS NULL) is the live, atomic answer to "is this hold still mine to
    // exclude from the debit, right now" -- RETURNING hands back the
    // revoked hold's own amount_cents in the same atomic step a separate
    // SELECT-then-UPDATE couldn't guarantee. If a concurrent sweep's own
    // credit already won, this WHERE simply finds no row (0 rows), and
    // activeHoldAmountCents correctly stays 0 -- that hold's money was
    // already credited elsewhere, so none of it should be excluded from
    // this debit either; the full builder_share_cents (minus whatever an
    // earlier partial refund already recovered, below) gets clawed back,
    // correctly reclaiming what the sweep just credited.
    const revokedHold = await db.prepare(`
      UPDATE commission_holds SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE purchase_id = ? AND released_at IS NULL AND revoked_at IS NULL
      RETURNING amount_cents
    `).bind(purchase.purchase_id).first();
    const activeHoldAmountCents = revokedHold?.amount_cents ?? 0;
    // #4982: a refund that returns less than the line's whole total (the seller keeps the shipping the remaining items still
    // need) takes back the builder's share of what was refunded, not of the whole line: "the shares are taken on all of it".
    const refundShare = refundGrossCents != null && purchase.total_cents > 0 && refundGrossCents < purchase.total_cents ? refundGrossCents / purchase.total_cents : 1;
    const creditedCents = Math.round((purchase.builder_share_cents - activeHoldAmountCents) * refundShare);
    // #2247: an earlier PARTIAL refund (handlePartialRefundWebhookEvent,
    // worker/lib/stripe.js) may already have proportionally clawed back
    // part of this same commission before this full reversal landed --
    // purchase.refunded_amount_cents is read by this function's caller
    // before THIS reversal's own guarded UPDATE runs, so it still holds
    // whatever cumulative partial-refund total had accumulated up to (but
    // not including) this full reversal. Clawing back the full
    // creditedCents again on top of that would double-count the portion
    // already recovered. `|| 0` covers a hand-built purchase object with
    // no such field (e.g. this file's own notification-fk-race test) the
    // same way its missing total_cents already does.
    const alreadyClawedBackCents = purchase.total_cents > 0
      ? Math.min(creditedCents, Math.round((creditedCents * (purchase.refunded_amount_cents || 0)) / purchase.total_cents))
      : 0;
    const clawbackAmountCents = creditedCents - alreadyClawedBackCents;
    if (clawbackAmountCents > 0) {
      await db.batch(withLedgerNote(db, purchase.builder_id, { kind: ledgerKind, purchaseId: purchase.purchase_id }, [ // #5912
        db.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents - ? WHERE builder_id = ?')
          .bind(clawbackAmountCents, purchase.builder_id),
      ]));
    }
    // #5248: the part of the builder's share under a cent comes back too, to the last unit: all of it for a whole refund,
    // the refunded proportion when less than the line's total is returned (#4982), and never what an earlier partial refund
    // already took (the purchase keeps its own running figure, so a repeated delivery changes nothing).
    const fractionTakenUnits = await settlePurchaseFraction(db, purchase.purchase_id, {
      refundedCents: refundShare < 1 ? refundGrossCents : Infinity,
      ledgerKind, // #5912
    });
    // #836 (owner decisions on the issue): the refunded sale no longer
    // counts toward land-cap-raising earnings -- remove the ledger rows it
    // (and any commission hold it later released) created. Runs after the
    // hold revoke above so a release can't slip a row in behind it. The
    // cap itself (builders.land_cap_m2) is a ratchet and is never lowered;
    // only later recomputations see the adjusted ledger.
    await db.prepare('DELETE FROM higgles_earnings_events WHERE purchase_id = ?')
      .bind(purchase.purchase_id).run();
    // #1122: fired separately, after the debit above commits — a self-
    // delete race on purchase.builder_id between this function's caller
    // reading the purchase row and this point would otherwise fail the
    // notification's own FK and roll back the clawback debit along with it.
    await fireNotification(db, purchase.builder_id,
      `A sale of "${templateName}" was refunded, so ${formatCentsExact(clawbackAmountCents * SHARE_UNITS_PER_CENT + fractionTakenUnits, SHARE_UNITS_PER_CENT)} comes off your higgles.`, null, 'orders'); // #4498
  }

  // #1304: tell the buyer what came back (the full total minus any earlier
  // partial refund they were already notified about).
  // `buyerRefundCents`: what really goes back when it is not the order's total (this app's own refund sends 99%, #651).
  if (buyerMessage) {
    try {
      if (purchase.buyer_builder_id) await fireNotification(db, purchase.buyer_builder_id, buyerMessage(templateName || 'Your purchase'), null, 'purchases');
    } catch (err) {
      console.error('buyer notice failed', purchase.purchase_id, err);
    }
  } else await notifyBuyerOfRefund(db, purchase,
    buyerRefundCents ?? purchase.total_cents - (purchase.refunded_amount_cents || 0),
    // #4982: when part of the line's shipping stays because the items they kept still need it, say so in one sentence.
    // #5139: and when the order was paid by card with the card companies' charge on top, that the charge does not come back
    // ("A message that limits or refuses an action states the limit"): the figure, and whose it is.
    { reason: [
      buyerReason || (refundGrossCents != null && refundGrossCents < purchase.total_cents ? 'It includes the part of the shipping your other products do not need.' : ''),
      cardChargeKeptCents > 0 ? `The card companies keep their charge on a refund, so ${formatCents(cardChargeKeptCents)} of what you paid does not come back.` : '',
    ].filter(Boolean).join(' ') });

  // #3072: the seller's side of the same reversal -- see notifySellerOfSaleChange.
  const sellerNotice = sellerKeepsEarnings ? null : (sellerNoticeOverride || sellerReversalNotice(purchase, refundGrossCents)); // #4651: a dispute words its own
  if (sellerNotice) await notifySellerOfSaleChange(db, purchase, sellerNotice);

  // #754: without this, a refunded avatar purchase left the buyer holding
  // (and able to keep equipped) an item they were just refunded for,
  // forever — nothing else revokes owned_avatars on refund. Looked up by
  // purchase_id (migrations/0085) rather than blindly deleted, so
  // equipped_avatar_template_id is only cleared for the builder who
  // actually held this exact grant (a no-op if the grant predates 0085, or
  // was never made — e.g. the buyer had self-deleted by finalize time).
  //
  // #801: this used to be gated behind `template?.category === 'avatar'`,
  // re-deriving "was this an avatar purchase" from catalog_templates' own
  // *live* category — but category is an ordinary mutable field (PATCH
  // /api/catalog/:id), so a seller changing it away from 'avatar' after the
  // sale silently skipped this whole block, letting the buyer keep the item
  // (and their refund) forever, the exact fraud shape #754 existed to
  // close. The owned_avatar_purchases row keyed by purchase_id is already
  // the correct, purchase-time-locked signal (same reasoning migrations/
  // 0085's own comment gave for owned_avatars.purchase_id) — it only ever
  // exists when the template genuinely was category 'avatar' at purchase
  // time, so checking it directly is both sufficient and immune to a later
  // category edit.
  //
  // #1033: a buyer can legitimately hold more than one unrefunded purchase
  // of the same avatar template (two separately-placed instances, both
  // bought) — owned_avatars' own single nullable purchase_id column only
  // ever tracked the FIRST one, so refunding it used to revoke ownership
  // even while a second, still-valid purchase backed the exact same grant.
  // owned_avatar_purchases (migrations/0094) records one row per granting
  // purchase, so this can now correctly check whether any OTHER unrefunded
  // purchase still exists before revoking — only clearing owned_avatars/
  // equip state once the count actually reaches zero.
  // #1261: the count-check used to be a separate SELECT, read after the
  // purchase_id row's own DELETE but before the owned_avatars DELETE/equip
  // clear below -- a non-atomic gap a concurrent grant of a NEW, unrefunded
  // purchase of the exact same (builder_id, template_id) could land in,
  // between the stale "nothing else backs this" read and the unconditional
  // delete that read justified. Folding the check directly into each
  // statement's own WHERE NOT EXISTS, inside the same db.batch as the
  // purchase_id row's own DELETE, makes the whole decrement-and-maybe-
  // revoke one atomic transaction -- no separate read for another
  // concurrent request's write to land in the middle of.
  const grant = await db.prepare(
    'SELECT builder_id, template_id FROM owned_avatar_purchases WHERE purchase_id = ?',
  ).bind(purchase.purchase_id).first();
  if (grant) {
    await db.batch([
      db.prepare('DELETE FROM owned_avatar_purchases WHERE purchase_id = ?').bind(purchase.purchase_id),
      db.prepare(`
        DELETE FROM owned_avatars WHERE builder_id = ? AND template_id = ?
        AND NOT EXISTS (SELECT 1 FROM owned_avatar_purchases WHERE builder_id = ? AND template_id = ?)
      `).bind(grant.builder_id, grant.template_id, grant.builder_id, grant.template_id),
      db.prepare(`
        UPDATE builders SET equipped_avatar_template_id = NULL
        WHERE builder_id = ? AND equipped_avatar_template_id = ?
        AND NOT EXISTS (SELECT 1 FROM owned_avatar_purchases WHERE builder_id = ? AND template_id = ?)
      `).bind(grant.builder_id, grant.template_id, grant.builder_id, grant.template_id),
    ]);
  }

  // #1163/#1251: same purchase_id-keyed, purchase-time-locked revocation as
  // the owned_avatars block just above, for owned_animations instead —
  // #1164 later added an "equipped" column (builders.equipped_animation_
  // template_id) that this block never got updated to clear, the same gap
  // #754 fixed for avatars.
  // #1261: same atomicity fix as the owned_avatars block above, same reason.
  const animationGrant = await db.prepare(
    'SELECT builder_id, template_id FROM owned_animation_purchases WHERE purchase_id = ?',
  ).bind(purchase.purchase_id).first();
  if (animationGrant) {
    await db.batch([
      db.prepare('DELETE FROM owned_animation_purchases WHERE purchase_id = ?').bind(purchase.purchase_id),
      db.prepare(`
        DELETE FROM owned_animations WHERE builder_id = ? AND template_id = ?
        AND NOT EXISTS (SELECT 1 FROM owned_animation_purchases WHERE builder_id = ? AND template_id = ?)
      `).bind(animationGrant.builder_id, animationGrant.template_id, animationGrant.builder_id, animationGrant.template_id),
      db.prepare(`
        UPDATE builders SET equipped_animation_template_id = NULL
        WHERE builder_id = ? AND equipped_animation_template_id = ?
        AND NOT EXISTS (SELECT 1 FROM owned_animation_purchases WHERE builder_id = ? AND template_id = ?)
      `).bind(animationGrant.builder_id, animationGrant.template_id, animationGrant.builder_id, animationGrant.template_id),
    ]);
  }
}

// The atomic refunded_at guard and (for a real-money purchase) the actual
// Stripe reversal — shared by handlePurchaseRefund (seller/admin-initiated)
// and, as of #2020, the buyer-initiated auto-resolve dispute path below.
// Extracted for the same reason #1086 already extracted
// clawBackPurchaseCommission just above: two independent trigger paths
// performing the identical money-moving step must never be free to drift
// apart from each other. Returns false if a concurrent request (a refund,
// a payout claim, or another dispute) already won the race; the caller is
// responsible for re-reading the row to report why.
// #5003: what a seller's Transfer can still give back. `alreadyReversed`: a reversal for this purchase already landed (a
// retry after a lost response), so none is made again. `remainingCents` is null when Stripe does not say.
// #5924: an order paid from the buyer's own seller earnings has no card or bank behind it, so neither refund below may run for it: its
// money goes back to the buyer's seller balance, by its own path (leaf 3 of #5924: finalizeRefundReversal and, for a line whose seller was
// stopped, refundLineWhole). The platform's own refund of a counterfeit order (finalizePlatformRefund) has no such path yet and still refuses
// one here, before anything is claimed or sent, in words the seller or the admin can read. No such order can exist while the switch is off.
async function assertRefundableHere(db, purchase) {
  if (await paidFromEarnings(db, purchase)) {
    throw new HttpError('This order was paid for from the buyer\'s earnings on higglehaven. Refunding an order paid that way is not available yet.', 409);
  }
}

async function transferStillHolds(env, transferId, purchaseId) {
  const id = encodeURIComponent(transferId);
  const reversals = await stripeRequest(env, 'GET', `transfers/${id}/reversals?limit=100`); // a basket can hold 20 lines, so one Transfer can carry more than Stripe's default 10 reversals
  if ((reversals?.data || []).some((r) => r?.metadata?.purchaseId === purchaseId)) return { alreadyReversed: true, remainingCents: null };
  const transfer = await stripeRequest(env, 'GET', `transfers/${id}`);
  const remainingCents = Number.isFinite(transfer?.amount) ? transfer.amount - (Number(transfer.amount_reversed) || 0) : null;
  return { alreadyReversed: false, remainingCents };
}

// #5115: a one-product purchase that carried sales tax. Its charge is price + tax and its application fee is commission + tax (#5113), and
// on a destination charge the Transfer is the WHOLE charge (price + tax) with the application fee collected back from the seller's account,
// so the seller's net is transfer - fee = price - commission, and the tax nets to the platform. Stripe's own `reverse_transfer` and
// `refund_application_fee` are both in proportion to the refund over the whole charge, which with tax in the charge would move the wrong
// amounts, so the buyer's refund is sent alone (the price part at 99%, #651, plus all of the tax) and the two reversals are made for the
// price part only: the Transfer is reversed by `refundCents` (the gross price part, exactly what the proportional call reverses without
// tax) and the application fee is refunded by the commission's share of it, `commission * refundCents / total`. The seller's net change is
// then -refundCents + commission * refundCents / total = -(total - commission) * refundCents / total, the same as without tax, and the tax
// is never refunded to the seller: it passes through the platform to the buyer. Read off the charge BEFORE anything is sent, so a missing
// Transfer or fee stops the refund cleanly; each call has its own idempotency key, so a retry after one landed and the next did not
// completes the rest. (Second read by higglehaven2 on #5315 caught the first version, which reversed the seller's net and refunded the tax.)
async function refundTaxedSinglePurchase(env, purchase, refundCents, taxCents) {
  const id = encodeURIComponent(purchase.payment_intent_id);
  const intent = await stripeRequest(env, 'GET', `payment_intents/${id}?expand[]=latest_charge`);
  const charge = intent?.latest_charge && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  const transferId = typeof charge?.transfer === 'string' ? charge.transfer : charge?.transfer?.id;
  const feeId = typeof charge?.application_fee === 'string' ? charge.application_fee : charge?.application_fee?.id;
  if (!transferId || !feeId) throw new HttpError('This order\'s payment could not be read from Stripe, so it was not refunded. Try again in a moment.', 502);
  await stripeRequest(env, 'POST', 'refunds', { payment_intent: purchase.payment_intent_id, amount: refundCents + taxCents }, refundIdempotencyKey(purchase.purchase_id));
  if (refundCents > 0) {
    await stripeRequest(env, 'POST', `transfers/${encodeURIComponent(transferId)}/reversals`, { amount: refundCents, metadata: { purchaseId: purchase.purchase_id } }, `refund-reversal:${purchase.purchase_id}`);
  }
  const feeBackCents = purchase.total_cents > 0 ? Math.round((purchase.commission_cents * refundCents) / purchase.total_cents) : 0;
  if (feeBackCents > 0) {
    await stripeRequest(env, 'POST', `application_fees/${encodeURIComponent(feeId)}/refunds`, { amount: feeBackCents }, `refund-fee:${purchase.purchase_id}`);
  }
}

export async function finalizeRefundReversal(env, purchase) {
  const db = env.DB;
  const fromEarnings = await paidFromEarnings(db, purchase); // #5924 leaf 3: no card or bank behind it; the buyer is paid back into their seller balance
  // #4982: what this refund returns is worked out first, from the lines of the order that are still standing (this one
  // included), so it is the same figure whether or not this purchase's own guard below has already run.
  const { grossCents, refundCents, taxCents } = await refundDetailsFor(db, purchase);
  let unreversedCents = 0; // #5003: the part of the seller's share the transfer could not give back
  // The refunded_at read at each caller's own top is a fast-path only — two
  // concurrent reversal requests (a double-click, a client retry, or a
  // buyer's dispute racing a seller's own refund) can both pass it before
  // either write lands. This conditional UPDATE is the actual atomic guard.
  // #1061: also re-checks paid_out_at IS NULL here, not just at each
  // caller's own eager check above — a concurrent claimPurchasesForPayout
  // (POST /sellers/me/payouts) landing in the window would otherwise still
  // let a reversal through, pulling money that's supposed to be backing
  // other, still-unpaid sales.
  const guard = await db.prepare(
    `UPDATE purchases SET refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), refund_gross_cents = ?
     WHERE purchase_id = ? AND refunded_at IS NULL AND paid_out_at IS NULL`,
  ).bind(grossCents, purchase.purchase_id).run(); // #4997: the gross refunded, so earnings and the yearly gross keep the rest
  if (guard.meta.changes === 0) return false;

  // #348: a real-money purchase (payment_intent_id set — see #453) needs its
  // Stripe charge actually reversed, not just the local row flagged.
  // reverse_transfer pulls the seller's own share back out of their
  // connected-account balance; refund_application_fee reverses
  // higglehaven's own cut too, proportional to the same capped amount. If
  // Stripe's call fails, the guard above is released (refunded_at reset to
  // NULL) and the error propagates before the builder's higgles balance is
  // ever touched — a failed real-money reversal should never look like a
  // successful refund, and should stay retryable.
  //
  // Owner (Control Room, 2026-09-10, on #651): REFUND_PAYOUT_RATE caps what
  // actually comes back to the buyer at 99% of the original total rather
  // than a full reversal, closing a fraud triangle where cashing out a
  // builder's real commission then refunding the full price nets the
  // cashed-out commission for free — see that constant's own comment. This
  // protection applies identically no matter which path triggered the
  // reversal.
  // #5814: a tab sale written as an order at the sale (its seller paid then) and not yet collected. The buyer has paid nothing, so nothing
  // is refunded to them: the order comes off their tab, the seller's Transfer is reversed and their room under the fronting cap comes back
  // (worker/lib/tab-front.js). The clawback the caller runs next takes back the builder's credit, the seller's carry and the ownership, as
  // for any refund. After its tab is collected the order has a payment and is refunded like any cart line, below.
  if (!purchase.payment_intent_id && purchase.tab_id) {
    try {
      const undone = await undoUncollectedFrontedOrder(env, purchase);
      const owedCents = undone.owedCents || purchase.total_cents + (purchase.tax_cents || 0);
      return { grossCents, refundCents: 0, taxCents: 0, unreversedCents: 0, cardChargeKeptCents: 0, buyerMessage: (name) => uncollectedTabRefundMessage(name, owedCents) };
    } catch (err) {
      await db.prepare('UPDATE purchases SET refunded_at = NULL, refund_gross_cents = NULL WHERE purchase_id = ?').bind(purchase.purchase_id).run();
      throw err;
    }
  }
  if (purchase.payment_intent_id) {
    if (!stripeConfigured(env)) {
      await db.prepare('UPDATE purchases SET refunded_at = NULL, refund_gross_cents = NULL WHERE purchase_id = ?').bind(purchase.purchase_id).run();
      throw new HttpError('Stripe payments are not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
    }
    try {
      // A held sale is one product bought alone or (#5272, the cart) one line of a cart; either way it has a row in the held ledger.
      const heldRow = await db.prepare('SELECT state FROM held_seller_shares WHERE purchase_id = ?').bind(purchase.purchase_id).first();
      if (heldRow) {
        // #5272 held sale: the charge was the platform's own (no destination, no application fee), so there is no
        // reverse_transfer to use. The buyer gets the same 99% back (and the tax in full) from the charge; the seller's part is
        // still held (voided here so the late Transfer never goes) or was already sent by the late Transfer, which is pulled back
        // by a reversal. The Transfer is looked up by its group as well as by the stored id, so a sweep that sent it a moment
        // before this refund's guard won is still reversed. Every call is idempotent by key, so a retry completes the rest.
        // A held line of a cart shares its charge with the cart's other lines, so the buyer's part goes back the way every cart line's
        // does (once per line, found by the line's own mark on the charge: #5551); a held sale bought alone is the whole charge.
        if (purchase.basket_order_id) await sendLineRefundOnce(env, purchase, refundCents + taxCents);
        else await stripeRequest(env, 'POST', 'refunds', { payment_intent: purchase.payment_intent_id, amount: refundCents + taxCents }, refundIdempotencyKey(purchase.purchase_id));
        await db.prepare("UPDATE held_seller_shares SET state = 'voided', ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE purchase_id = ? AND state = 'held'").bind(purchase.purchase_id).run();
        const commissionPartCents = purchase.total_cents > 0 ? Math.round(purchase.commission_cents * grossCents / purchase.total_cents) : 0;
        const sellerPartCents = grossCents - commissionPartCents;
        if (sellerPartCents > 0) {
          let transferId = purchase.stripe_transfer_id;
          if (!transferId) {
            const found = await stripeRequest(env, 'GET', `transfers?transfer_group=${encodeURIComponent(`held-${purchase.purchase_id}`)}&limit=1`);
            transferId = found?.data?.[0]?.id || null;
          }
          if (transferId) {
            // The late Transfer carried this sale's own share (price and its shipping, less the commission). In a cart, a refund can
            // return more shipping than the line's own share (#4982: the seller's combined shipping is re-split over the lines that
            // remain), so the part asked back is never more than that Transfer still holds; the rest was never sent to the seller.
            let reverseCents = sellerPartCents;
            if (purchase.basket_order_id && sellerPartCents > purchase.total_cents - purchase.commission_cents) {
              const still = await transferStillHolds(env, transferId, purchase.purchase_id);
              if (still.alreadyReversed) reverseCents = 0;
              else if (still.remainingCents !== null) reverseCents = Math.min(sellerPartCents, Math.max(0, still.remainingCents));
              unreversedCents = still.alreadyReversed ? 0 : sellerPartCents - reverseCents;
            }
            if (reverseCents > 0) {
              await stripeRequest(env, 'POST', `transfers/${encodeURIComponent(transferId)}/reversals`, {
                amount: reverseCents,
                metadata: { purchaseId: purchase.purchase_id },
              }, reverseCents === sellerPartCents ? `refund-reversal:${purchase.purchase_id}` : `refund-reversal:${purchase.purchase_id}:${reverseCents}`);
            }
          }
        }
      } else if (purchase.basket_order_id) {
        // #4616: a line of a basket was paid by one charge on the platform's own account (no destination, no
        // application fee), so there is nothing for reverse_transfer to reverse. The buyer gets the same 99% back from
        // the shared charge, and the seller's part of THIS line (its price minus the commission) is pulled back out of
        // the seller's Transfer for the order. The commission share is simply not reversed: the platform keeps it, as a
        // one-product refund keeps 1% (#651). A line whose Transfer does not exist yet has nothing to pull back; the
        // transfer step leaves a refunded line out. Both calls are idempotent by key, so a retry after one landed and the
        // other did not completes the rest.
        if (fromEarnings) await sendEarningsRefundOnce(env, purchase, refundCents + taxCents); // #5924 leaf 3: a Transfer to the buyer's seller balance, never to a card or bank
        else await sendLineRefundOnce(env, purchase, refundCents + taxCents); // #5115: the tax goes back in full, on top; it was never in the seller's Transfer, so nothing below changes. #5551: once, even a day later
        // #4982: only the part of the line that is refunded comes back out of the seller's transfer, with the commission
        // taken off it in proportion, so a seller who keeps the shipping the remaining items still need is not docked it.
        const commissionPartCents = purchase.total_cents > 0 ? Math.round(purchase.commission_cents * grossCents / purchase.total_cents) : 0;
        const sellerPartCents = grossCents - commissionPartCents;
        if (purchase.stripe_transfer_id && sellerPartCents > 0) {
          // #5003: a sibling line refunded BEFORE the Transfer was made is not in it, yet the shipping it carried is now
          // charged to this line (rule (c)), so the seller part can exceed what the Transfer still holds and Stripe would
          // refuse every retry. Only when the part is larger than this line's own share of the Transfer is that looked up.
          let reverseCents = sellerPartCents;
          let alreadyReversed = false;
          let looked = false;
          if (sellerPartCents > purchase.total_cents - purchase.commission_cents) {
            looked = true;
            const held = await transferStillHolds(env, purchase.stripe_transfer_id, purchase.purchase_id);
            alreadyReversed = held.alreadyReversed;
            if (held.remainingCents !== null) reverseCents = Math.min(sellerPartCents, Math.max(0, held.remainingCents));
          }
          unreversedCents = alreadyReversed ? 0 : sellerPartCents - reverseCents;
          if (!alreadyReversed && reverseCents > 0) {
            try {
              await stripeRequest(env, 'POST', `transfers/${encodeURIComponent(purchase.stripe_transfer_id)}/reversals`, {
                amount: reverseCents,
                metadata: { purchaseId: purchase.purchase_id },
              }, reverseCents === sellerPartCents ? `refund-reversal:${purchase.purchase_id}` : `refund-reversal:${purchase.purchase_id}:${reverseCents}`);
            } catch (err) {
              // Only the order-aware lookup path is reworded; an ordinary reversal failure keeps its own message and status.
              if (!looked) throw err;
              throw new HttpError(`${err.message} The buyer's refund was sent; only the seller's share of the transfer is still to be taken back. Press refund again, and do not reverse the transfer by hand in Stripe.`, err.status || 400, err.extra);
            }
          }
          if (unreversedCents > 0) {
            // #5003 "no silent loss": the difference is shipping the seller was never sent (the earlier refunded line was
            // left out of the Transfer), so it is still in higglehaven's own balance and nobody is out of pocket. One row,
            // written only after the guard won and the reversal landed, so a retried refund cannot write it twice.
            try {
              await adminActionLogStatement(db, null, 'refund_reversal_clamped', 'purchase', purchase.purchase_id, {
                buyerRefundedCents: refundCents, sellerPartCents, reversedCents: reverseCents, unreversedCents,
                note: "The unreversed difference stays in higglehaven's own balance; it was never sent to the seller.",
              }).run();
            } catch (logError) { console.error('could not log a clamped refund reversal', purchase.purchase_id, logError); }
          }
        }
      } else if (taxCents > 0) {
        await refundTaxedSinglePurchase(env, purchase, refundCents, taxCents);
      } else if ((purchase.card_charge_cents || 0) > 0) {
        // #5139: a one-product card payment priced with the payment switch on. Its charge is the price PLUS the card companies'
        // charge, and its application fee is the commission plus that charge, so Stripe's `reverse_transfer` and
        // `refund_application_fee` (both in proportion to the refund over the whole charge) would take too little back from the
        // seller and leave the platform out by about the card charge. So it is refunded the way a cart line is, in two explicit
        // steps: the buyer gets the same 99% of the price from the charge, and the seller's part (the price less the commission:
        // everything the transfer left them) is pulled back out of the destination charge's own transfer. The card companies keep
        // their charge on a refund (Stripe does not return its processing fee), so it is not returned; the buyer's notice says
        // so. The transfer is found before anything is sent, so a payment that cannot be read refunds nothing. Both calls are
        // idempotent by key, so a retry after one landed completes the other.
        const intent = await stripeRequest(env, 'GET', `payment_intents/${encodeURIComponent(purchase.payment_intent_id)}?expand%5B%5D=latest_charge`);
        const transfer = intent?.latest_charge?.transfer;
        const transferId = typeof transfer === 'string' ? transfer : transfer?.id;
        if (!transferId) {
          console.error('refund: no transfer on a destination charge', purchase.purchase_id);
          throw new HttpError('This order\'s payment could not be read just now, so nothing was refunded. Try again in a moment.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
        }
        await stripeRequest(env, 'POST', 'refunds', {
          payment_intent: purchase.payment_intent_id,
          amount: refundCents,
        }, refundIdempotencyKey(purchase.purchase_id));
        const commissionPartCents = purchase.total_cents > 0 ? Math.round(purchase.commission_cents * grossCents / purchase.total_cents) : 0;
        const sellerPartCents = grossCents - commissionPartCents;
        if (sellerPartCents > 0) {
          await stripeRequest(env, 'POST', `transfers/${encodeURIComponent(transferId)}/reversals`, {
            amount: sellerPartCents,
            metadata: { purchaseId: purchase.purchase_id },
          }, `refund-reversal:${purchase.purchase_id}`);
        }
      } else {
        await stripeRequest(env, 'POST', 'refunds', {
          payment_intent: purchase.payment_intent_id,
          amount: refundCents,
          reverse_transfer: true,
          refund_application_fee: true,
        }, refundIdempotencyKey(purchase.purchase_id));
      }
    } catch (err) {
      await db.prepare('UPDATE purchases SET refunded_at = NULL, refund_gross_cents = NULL WHERE purchase_id = ?').bind(purchase.purchase_id).run();
      throw err;
    }
  }
  // #5003: the figures actually sent, so a caller's notice and clawback never re-read a figure a sibling refund moved.
  return { grossCents, refundCents, taxCents, unreversedCents, cardChargeKeptCents: cardChargeKeptOnRefund(purchase, { grossCents, refundCents }), // #5115 the tax; #5139, #5811 what the card companies keep
    ...(fromEarnings ? { buyerMessage: earningsRefundMessage(refundCents + taxCents) } : {}) }; // #5924 leaf 3: said as what it is
}

// #4422 (owner chose B, 2026-11-27): the refund of a counterfeit order whose seller was already paid out, funded by
// higglehaven's own balance. A Stripe refund WITHOUT reverse_transfer, so nothing is pulled from the seller's
// connected account (their earnings stay as paid, and the money that backs their other sales is untouched: #1061);
// the application fee stays with the platform, which is paying the buyer the whole 99% (#651) itself. The guard is the
// atomic one: refunded_at and platform_refund_cents are set together on a paid-out purchase with no earlier refund,
// so a purchase is repaid once, and both are released if Stripe refuses so the press can be repeated. Its own
// idempotency key keeps a lost-response retry from refunding twice. Returns false if something else won the race.
export function platformRefundIdempotencyKey(purchaseId) {
  return `refund-platform:${purchaseId}`;
}
export async function finalizePlatformRefund(env, purchase) {
  await assertRefundableHere(env.DB, purchase); // #5924
  const db = env.DB;
  const { grossCents, refundCents, taxCents } = await refundDetailsFor(db, purchase); // #4982
  const guard = await db.prepare(
    `UPDATE purchases SET refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), platform_refund_cents = ?, refund_gross_cents = ?
     WHERE purchase_id = ? AND refunded_at IS NULL AND paid_out_at IS NOT NULL AND refunded_amount_cents = 0`,
  ).bind(refundCents, grossCents, purchase.purchase_id).run();
  if (guard.meta.changes === 0) return false;
  const release = () => db.prepare('UPDATE purchases SET refunded_at = NULL, platform_refund_cents = NULL, refund_gross_cents = NULL WHERE purchase_id = ?').bind(purchase.purchase_id).run();
  if (purchase.payment_intent_id) {
    if (!stripeConfigured(env)) {
      await release();
      throw new HttpError('Stripe payments are not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
    }
    try {
      await stripeRequest(env, 'POST', 'refunds', {
        payment_intent: purchase.payment_intent_id,
        amount: refundCents + taxCents, // #5115: the tax goes back in full too (it is the platform's own balance paying either way)
      }, platformRefundIdempotencyKey(purchase.purchase_id));
    } catch (err) {
      await release();
      throw err;
    }
  }
  return { grossCents, refundCents, taxCents }; // #5003: the figures sent
}

// Refund + higgles-commission clawback (migrations/0052_purchase_refunds.sql
// — see its own comment for why only higgles_balance_cents is touched, not
// higgles_earnings_events/land cap). Reachable from the Seller modal's own
// "Sales" panel on the product being refunded — a seller-initiated action
// (standing in for a real customer-service-initiated refund, per
// docs/SPEC.md §6's no-personal-support-contact policy), not shopper
// self-service, since shoppers have no account here to authenticate a
// "my purchases" view against in the first place.
async function handlePurchaseRefund(request, env, purchaseId) {
  const db = env.DB;
  const purchase = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  if (!purchase) return json({ error: 'Purchase not found' }, 404);
  // A purchase's seller_id can genuinely be null — catalog templates don't
  // require a sellerId at creation (an admin/system-owned placeholder
  // item can still be priced and purchased). That's fine for creating one,
  // but a refund actually claws back real higgles from a builder's
  // balance, so it can never fall through to "no owner, no check" the way
  // read-only/creation paths on ownerless resources do elsewhere — it
  // needs admin instead, the same fallback used for the other genuinely
  // ownerless-but-sensitive mutations (see requireAdmin's other callers).
  // sellerExists also catches a *dangling* (non-null but deleted) seller_id
  // the same way — otherwise a refund on a purchase whose seller has since
  // deleted their account would 403 forever, since no live session can
  // ever match an id that no longer exists in `sellers`.
  // Tracked only for the admin-override branch below (undefined on an
  // ordinary seller-initiated refund) — used to write an accountability
  // log entry for this specific override once the refund actually goes
  // through, per #813/#817: refunding on a seller's behalf, with no
  // record of which admin acted, is exactly the kind of sensitive
  // ownerless-fallback mutation that tracking issue exists to close.
  let admin;
  if (purchase.seller_id && await sellerExists(db, purchase.seller_id)) {
    const sessionSeller = await requireSessionSeller(request, db);
    assertOwner(purchase.seller_id, sessionSeller.seller_id, 'Not your product');
    // #1302: same "real outbound Stripe API call on the shared key" gap
    // #948/#1050 already closed for the other Stripe-calling handlers —
    // the refund below fires an unconditional real Stripe `refunds` call,
    // so it needs the identical guard. Same placement precedent: right
    // after the session/identity resolves, ahead of the rest of the
    // function.
    await checkRateLimit(db, `purchase-refund:${sessionSeller.seller_id}`, STRIPE_RATE_LIMIT_MAX);
  } else {
    admin = await requireAdmin(request, db);
    await checkRateLimit(db, `purchase-refund:${admin.user_id}`, STRIPE_RATE_LIMIT_MAX);
  }
  if (purchase.refunded_at) {
    throw new HttpError('This purchase has already been refunded', 409);
  }
  // Found via backlog audit: migrations/0072's own comment establishes
  // paid_out_at as meaning this purchase's seller-share has actually left
  // the platform via a triggered Stripe payout. Stripe's reverse_transfer
  // below debits whatever balance currently sits in the connected
  // account, not funds earmarked to this specific transfer — so refunding
  // a purchase that's already been paid out would silently pull money
  // that's supposed to be backing other, still-unpaid sales in that same
  // balance. Rejecting outright (rather than deciding what should happen
  // next — a separate chargeback? docked from the seller's next payout?)
  // matches this file's existing "guarantee money is never unaccounted
  // for, leave the policy call to a human" approach elsewhere (see
  // writeOrphanedPurchaseRow's own comment).
  if (purchase.paid_out_at) {
    throw new HttpError('This purchase has already been paid out and can no longer be refunded automatically — contact support for manual reconciliation.', 409);
  }
  // Owner (Control Room, 2026-09-10, on #651): a refund must never be
  // blocked just because a builder already redeemed their commission for
  // real cash — "a shopper should not be punished for the chance
  // occurrence of a builder cashing out... higglehaven will have to bear
  // the financial burden of the negative balance." A prior version of
  // this function rejected the refund here the same way paid_out_at does
  // above; removed per that direction — the unconditional clawback below
  // is now allowed to drive higgles_balance_cents negative.
  const template = await db.prepare('SELECT name, category, metadata_json FROM catalog_templates WHERE template_id = ?')
    .bind(purchase.template_id).first();
  if (template && JSON.parse(template.metadata_json || '{}').noReturns) {
    // #4341: this reads to the seller (an admin may also reach it), so it names the setting and where it is changed
    // instead of calling it somebody else's rule.
    throw new HttpError('This product is set to not accept returns, so this order can\'t be refunded. Turn returns back on under Edit returns policy in My products, then refund it.', 400);
  }
  const templateName = (await purchaseProductName(db, purchase)) || 'A product';

  // Run alone, not batched with the balance/notification statements below,
  // since D1's db.batch doesn't support skipping later statements based on
  // an earlier one's row count within the same call. Whichever request's
  // UPDATE loses the race (see finalizeRefundReversal's own comment on the
  // guard it runs) affects 0 rows and gets rejected here before it can
  // touch the builder's balance at all.
  const sent = await finalizeRefundReversal(env, purchase); // #5003: the figures it actually sent
  if (!sent) {
    const current = await db.prepare('SELECT refunded_at, paid_out_at FROM purchases WHERE purchase_id = ?')
      .bind(purchaseId).first();
    if (current?.paid_out_at) {
      throw new HttpError('This purchase has already been paid out and can no longer be refunded automatically — contact support for manual reconciliation.', 409);
    }
    throw new HttpError('This purchase has already been refunded', 409);
  }

  // #1086: the balance clawback, notification, and avatar-ownership
  // revocation below are identical regardless of which side initiated the
  // reversal (this endpoint, a bank chargeback, or a Stripe-dashboard
  // refund) — extracted into clawBackPurchaseCommission so the webhook
  // path handling the latter two can reuse the exact same logic rather
  // than drifting out of sync with it over time.
  // #4573 (the buying walk): a card order's refund sends 99% of the total (#651), so the buyer's notice names that
  // figure, not the full price the order row shows; an order with no card payment has nothing sent and keeps the total.
  const refundDetails = sent; // #4982, #5003
  await clawBackPurchaseCommission(db, purchase, templateName, { buyerRefundCents: purchase.payment_intent_id ? refundDetails.refundCents + (refundDetails.taxCents || 0) : null, refundGrossCents: purchase.payment_intent_id ? refundDetails.grossCents : null, cardChargeKeptCents: refundDetails.cardChargeKeptCents || 0, ...(refundDetails.buyerMessage ? { buyerMessage: refundDetails.buyerMessage } : {}) });

  // Logged last, only once every step above (including the real Stripe
  // reversal) has actually completed — not batched with any of them, since
  // several are conditional or already have their own atomicity concerns
  // (see the refunded_at guard's own comment above) and a log entry for a
  // refund that didn't actually complete would misattribute it to this
  // admin. `admin` is only set on the ownerless-fallback branch above; an
  // ordinary seller-initiated refund logs nothing here.
  if (admin) {
    await adminActionLogStatement(db, admin.user_id, 'refund_override', 'purchase', purchaseId, { templateName }).run();
  }

  const row = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  return json({ purchase: purchaseFromRow(row) });
}

// #2020 (sub-issue of #1212, owner-settled shape 2026-10-13, SPEC.md §5's
// "Low-value disputes from established accounts: auto-resolved in buyer's
// favor" bullet): unlike handlePurchaseRefund above (seller/admin-
// initiated), this is the buyer's own self-service path — there was no
// buyer-facing dispute/refund-request endpoint anywhere before this (see
// that handler's own comment on why refunding has always been seller/
// admin-only). Eligibility is derived entirely from this schema's existing
// signals, since builders carry no strike/flag column of their own (unlike
// sellers.strike_count, migrations/0131): "established" = at least one
// OTHER completed (non-refunded) purchase and zero refunded/disputed ones
// of this buyer's own. Anything that fails either test, or the dollar
// threshold, falls through to today's unchanged (i.e. no automated) path —
// this never fabricates a "pending review" state nothing else in this app
// reads, it only ever actually moves money when the owner's own
// auto-resolve conditions are met.
async function handlePurchaseDispute(request, env, purchaseId) {
  const db = env.DB;
  const sessionBuilder = await requireSessionBuilder(request, db);
  await checkRateLimit(db, `purchase-dispute:${sessionBuilder.user_id}`, DISPUTE_RATE_LIMIT_MAX);
  const purchase = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  if (!purchase) throw new HttpError('Purchase not found', 404);
  // Same buyer-ownership gate handleSellerFeedbackCreate uses (#1123) — a
  // dispute is the buyer's own standing to raise, not the seller's, the
  // hosting builder's, or an onlooker's.
  if (!sessionIsPurchaseBuyer(purchase, sessionBuilder)) {
    throw new HttpError('Only the buyer of this purchase can dispute it', 400);
  }
  const block = disputeBlock(purchase);
  if (block) throw new HttpError(block.message, block.status);

  const history = await db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM purchases WHERE ${BUYER_PURCHASES_MATCH_SQL} AND purchase_id != ? AND refunded_at IS NULL) AS completedCount,
      (SELECT COUNT(*) FROM purchases WHERE ${BUYER_PURCHASES_MATCH_SQL} AND refunded_at IS NOT NULL) AS refundedCount
  `).bind(sessionBuilder.user_id, sessionBuilder.builder_id, purchaseId, sessionBuilder.user_id, sessionBuilder.builder_id).first();
  const established = history.completedCount > 0 && history.refundedCount === 0;
  const lowValue = purchase.total_cents <= DISPUTE_AUTO_RESOLVE_THRESHOLD_CENTS;
  if (!established || !lowValue) {
    return json({ autoResolved: false, purchase: purchaseFromRow(purchase) });
  }

  const template = await db.prepare('SELECT name, metadata_json FROM catalog_templates WHERE template_id = ?')
    .bind(purchase.template_id).first();
  // #2020 only auto-resolves "in the buyer's favor" — a seller's own
  // no-returns policy (the same guard handlePurchaseRefund enforces above)
  // still applies; this isn't a bypass of that choice, just a faster path
  // to the same outcome a seller-initiated refund would reach anyway.
  if (template && JSON.parse(template.metadata_json || '{}').noReturns) {
    return json({ autoResolved: false, purchase: purchaseFromRow(purchase) });
  }
  const templateName = template?.name || 'A product';

  // #2224: the refundedCount read above is a plain SELECT taken at the top
  // of each independent call -- two concurrent disputes for different
  // purchases from the same buyer can both observe refundedCount === 0
  // before either's refund actually commits, so both pass `established`
  // and both would otherwise reach finalizeRefundReversal. This claim is
  // the real atomic guard, the same "claim first, release on failure"
  // idiom reserveDiditSession/reserveVideoGenerationJob already use for
  // their own per-builder one-at-a-time locks (migrations/0095,
  // worker/index.js's INSERT ... WHERE NOT EXISTS above) -- only the
  // request that wins this INSERT may proceed, and the loser falls
  // through exactly like today's unestablished/high-value path. Never
  // deleted on success: it becomes the permanent "this buyer has already
  // used their one-time auto-resolve pass" record, closing the race
  // without relying on purchases.refunded_at having committed yet.
  const claimed = await db.prepare(`
    INSERT INTO dispute_auto_resolve_claims (builder_id, purchase_id)
    SELECT ?, ? WHERE NOT EXISTS (
      SELECT 1 FROM dispute_auto_resolve_claims WHERE builder_id = ?
    )
  `).bind(sessionBuilder.builder_id, purchaseId, sessionBuilder.builder_id).run();
  if (claimed.meta.changes === 0) {
    return json({ autoResolved: false, purchase: purchaseFromRow(purchase) });
  }

  let refundSucceeded; // #5003: the figures sent, or false
  try {
    refundSucceeded = await finalizeRefundReversal(env, purchase);
  } catch (err) {
    // The claim above only reserves this buyer's one-time pass for this
    // attempt -- if finalizeRefundReversal never actually moved any money
    // (Stripe misconfigured, the outbound refund call itself failed), the
    // pass must not be permanently burned for nothing.
    await db.prepare('DELETE FROM dispute_auto_resolve_claims WHERE builder_id = ?').bind(sessionBuilder.builder_id).run();
    throw err;
  }
  if (!refundSucceeded) {
    await db.prepare('DELETE FROM dispute_auto_resolve_claims WHERE builder_id = ?').bind(sessionBuilder.builder_id).run();
    const current = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
    return json({ autoResolved: false, purchase: purchaseFromRow(current) });
  }
  // #4573 (the buying walk): a card order's refund sends 99% of the total (#651), so the buyer's notice names that
  // figure, not the full price the order row shows; an order with no card payment has nothing sent and keeps the total.
  const refundDetails = refundSucceeded; // #4982, #5003
  await clawBackPurchaseCommission(db, purchase, templateName, { buyerRefundCents: purchase.payment_intent_id ? refundDetails.refundCents + (refundDetails.taxCents || 0) : null, refundGrossCents: purchase.payment_intent_id ? refundDetails.grossCents : null, cardChargeKeptCents: refundDetails.cardChargeKeptCents || 0, ...(refundDetails.buyerMessage ? { buyerMessage: refundDetails.buyerMessage } : {}) });
  // null adminUserId, same convention adminActionLogStatement's own video-
  // generation-sweep caller uses for a system/automated action with no
  // human admin in the loop — this is exactly that: nobody reviewed it.
  await adminActionLogStatement(db, null, 'dispute_auto_resolved', 'purchase', purchaseId, { templateName, totalCents: purchase.total_cents }).run();

  const row = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  return json({ autoResolved: true, purchase: purchaseFromRow(row) });
}
