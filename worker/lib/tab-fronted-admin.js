// #5815 (leaf 9 of #5795, the last slice): the owner's list of tab sales whose seller has been paid and whose shopper has not.
//
//   GET /api/auth/admin-fronted-tabs   full admin only: it is orders and money, so a look-only account is refused (worker/admin-viewer.test.js)
//
// Under the price model a product that goes on a tab is an order at once, and its seller is paid at the sale from higglehaven's own balance
// (worker/lib/tab-front.js). Until the shopper's tab is collected, that money is out: the seller's 97% of the bank price, sent as a Transfer,
// and the builder's 1%, credited as higgles. This is the list of it, with the part older than TAB_NOT_EXPECTED_DAYS set apart as "not
// expected". That is bookkeeping only (owner, 2026-12-25: "Keep it indefinitely as far as the shopper's account is concerned. We can write it
// off as a loss in our bookkeeping after the 30 days"): nothing here touches a shopper's tab, and nothing here changes anything.
//
// An order counts here while it is `tab_id IS NOT NULL AND payment_intent_id IS NULL AND refunded_at IS NULL`: written for a tab, not yet
// given the collecting payment's id (worker/lib/tab-settle.js completeTabSettlement), and not undone by a refund.
//
// Built for today's size ("An admin tool is built for today's size, and says when that stops being true"): the totals are sums over the
// orders the partial index idx_purchases_tab finds, the list shows the latest ADMIN_FRONTED_TABS_SHOWN, and the sellers are the
// ADMIN_FRONTED_TABS_SELLERS with the most fronted. Past a few thousand uncollected orders the sums want a counter kept as orders are written.
import { json } from './http.js';
import { requireAdmin } from './auth.js';
import { bankPriceModelEnabled } from './bank-price-amounts.js';
import { tabPurchasesEnabled } from './tab-state.js';
import { TAB_FRONT_CAP_UNITS } from './tab-front.js';
import { TAB_FLOAT_CENTS } from './tab-model.js';
import { SHARE_UNITS_PER_CENT } from '../../shared/money.js';

export const ADMIN_FRONTED_TABS_SHOWN = 50;
export const ADMIN_FRONTED_TABS_SELLERS = 20;
// After this many days an uncollected tab sale is counted as not expected to be collected. The shopper's tab stays as it is.
export const TAB_NOT_EXPECTED_DAYS = 30;

const UNCOLLECTED = 'p.tab_id IS NOT NULL AND p.payment_intent_id IS NULL AND p.refunded_at IS NULL';
// What a row's seller has been sent: its price less its commission (what their carry decided), once it has its Transfer.
const SENT = 'CASE WHEN p.stripe_transfer_id IS NOT NULL THEN p.total_cents - p.commission_cents ELSE 0 END';
const WAITING = 'CASE WHEN p.stripe_transfer_id IS NULL THEN p.total_cents - p.commission_cents ELSE 0 END';

const cents = (value) => Number(value) || 0;

export async function frontedTabsOverview(env, db, now = new Date()) {
  const cutoff = new Date(now.getTime() - TAB_NOT_EXPECTED_DAYS * 24 * 60 * 60 * 1000).toISOString();
  // created_at is written by SQLite ('YYYY-MM-DD HH:MM:SS') on some rows and as ISO on others: compare on the same shape.
  const OLD = "replace(substr(p.created_at, 1, 19), ' ', 'T') < substr(?1, 1, 19)";
  const [totals, sellers, list] = await Promise.all([
    db.prepare(`
      SELECT COUNT(*) AS orders, COUNT(DISTINCT p.buyer_user_id) AS shoppers,
             COALESCE(SUM(p.total_cents), 0) AS bank_cents, COALESCE(SUM(p.tax_cents), 0) AS tax_cents,
             COALESCE(SUM(${SENT}), 0) AS sent_cents, COALESCE(SUM(${WAITING}), 0) AS waiting_cents,
             COALESCE(SUM(p.builder_share_units), 0) AS builder_units,
             COALESCE(SUM(CASE WHEN ${OLD} THEN 1 ELSE 0 END), 0) AS old_orders,
             COALESCE(SUM(CASE WHEN ${OLD} THEN ${SENT} ELSE 0 END), 0) AS old_sent_cents,
             COALESCE(SUM(CASE WHEN ${OLD} THEN p.builder_share_units ELSE 0 END), 0) AS old_builder_units,
             COALESCE(SUM(CASE WHEN ${OLD} THEN p.total_cents + p.tax_cents ELSE 0 END), 0) AS old_owed_cents
      FROM purchases p WHERE ${UNCOLLECTED}
    `).bind(cutoff).first(),
    db.prepare(`
      SELECT seller_id, label, tab_fronted_units FROM sellers
      WHERE tab_fronted_units > 0 ORDER BY tab_fronted_units DESC, seller_id LIMIT ?
    `).bind(ADMIN_FRONTED_TABS_SELLERS).all(),
    db.prepare(`
      SELECT p.purchase_id, p.created_at, p.product_name, p.seller_name, p.total_cents, p.tax_cents, p.commission_cents,
             p.stripe_transfer_id, o.tab_transfer_attempts AS attempts, ${OLD} AS old
      FROM purchases p LEFT JOIN basket_orders o ON o.basket_order_id = p.basket_order_id
      WHERE ${UNCOLLECTED}
      ORDER BY p.created_at DESC, p.purchase_id DESC LIMIT ?2
    `).bind(cutoff, ADMIN_FRONTED_TABS_SHOWN).all(),
  ]);
  const orders = cents(totals?.orders);
  return {
    // Fronting happens only while tabs are on under the price model; a row can outlast a switch, so the list is read either way.
    enabled: tabPurchasesEnabled(env) && bankPriceModelEnabled(env),
    floatCents: TAB_FLOAT_CENTS,
    sellerCapCents: TAB_FRONT_CAP_UNITS / SHARE_UNITS_PER_CENT,
    notExpectedAfterDays: TAB_NOT_EXPECTED_DAYS,
    totals: {
      orders,
      shoppers: cents(totals?.shoppers),
      // What shoppers owe on these orders: the bank prices and the sales tax worked out at the sale. What the card adds is worked out
      // when a tab is collected, on all of it together, so it is not a figure an order has.
      owedByShoppersCents: cents(totals?.bank_cents) + cents(totals?.tax_cents),
      bankPriceCents: cents(totals?.bank_cents),
      taxCents: cents(totals?.tax_cents),
      sentToSellersCents: cents(totals?.sent_cents),
      // An order whose Transfer Stripe refused or that has not been tried yet: it is retried by the sweep (worker/lib/tab-sweeps.js).
      waitingForTransferCents: cents(totals?.waiting_cents),
      // Exact units (1,000,000 to a cent): the builder's 1% is carried, so a sum of it is not a whole number of cents.
      creditedToBuildersUnits: cents(totals?.builder_units),
      notExpected: {
        orders: cents(totals?.old_orders),
        owedByShoppersCents: cents(totals?.old_owed_cents),
        sentToSellersCents: cents(totals?.old_sent_cents),
        creditedToBuildersUnits: cents(totals?.old_builder_units),
      },
    },
    sellers: (sellers.results || []).map((row) => ({
      sellerId: row.seller_id,
      sellerName: row.label || null,
      frontedUnits: cents(row.tab_fronted_units),
    })),
    shown: (list.results || []).length,
    orders: (list.results || []).map((row) => ({
      purchaseId: row.purchase_id,
      createdAt: row.created_at,
      productName: row.product_name || null,
      sellerName: row.seller_name || null,
      bankPriceCents: row.total_cents,
      taxCents: cents(row.tax_cents),
      sellerCents: row.total_cents - row.commission_cents,
      transferred: !!row.stripe_transfer_id,
      transferAttempts: cents(row.attempts),
      notExpected: !!row.old,
    })),
  };
}

export async function handleAdminFrontedTabs(request, env, db) {
  await requireAdmin(request, db);
  return json({ frontedTabs: await frontedTabsOverview(env, db) });
}
