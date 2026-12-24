// #5638 (part of #5135): a product comes off shoppers' tabs when it is removed for a confirmed violation, before anybody is charged for it.
//
// A product bought on a tab is a line on purchase_tab_lines until its tab is collected; only then is it an order. So when an admin approves
// a counterfeit flag, "Refund buyers" (worker/lib/counterfeit-refunds.js) cannot reach it: that tool reads orders. Without this the shopper
// would still owe for the product, be charged for it when their tab is collected, and the seller would be sent their share.
//
// No money has moved for a tab line, so taking it off pays nobody anything and needs no confirmation of an amount: it is a debt not collected.
// For every line of the product on a tab that is `open` or `failed`: the tab owes that much less (the price and its tax), the line goes, and
// the early ownership grant made for it (an owned_avatars / owned_animations row with no purchase behind it) goes with it, as a refund
// removes one. A tab left owing nothing is closed (`written_off`, 0 cents), which frees the account to open a tab again. A tab that is
// `charging` is left alone: its lines are becoming an order, which "Refund buyers" covers. Each shopper is told once ("No silent loss").
import { adminActionLogStatement } from './admin-log.js';
import { fireNotification } from './notifications.js';

const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

// What the shopper reads in their notices. `owedCents` is what the product had put on their tab (its price and its tax).
export function tabLineRemovedMessage(productName, owedCents) {
  return `"${productName || 'A product'}" was taken off your tab because the listing was removed after a confirmed report. You were not charged for it, and the ${dollars(owedCents)} it had put on your tab is no longer owed.`;
}

// -> { lines, cents, tabsClosed }: how many lines came off, the cents no longer owed, and how many tabs were left owing nothing and closed.
// Safe to call again: a line already gone is not found. `adminUserId` is who confirmed the violation, for the admin log.
export async function dropTemplatesFromTabs(db, templateIds, { adminUserId = null } = {}) {
  const ids = [...new Set((templateIds || []).filter((id) => typeof id === 'string' && id))];
  if (ids.length === 0) return { lines: 0, cents: 0, tabsClosed: 0 };
  const { results: found } = await db.prepare(`
    SELECT l.purchase_id, l.tab_id, l.amount_cents, l.tax_cents, l.template_id, l.buyer_builder_id, l.product_name, l.is_avatar_category, l.is_animation_category
    FROM purchase_tab_lines l JOIN purchase_tabs t ON t.tab_id = l.tab_id
    WHERE l.template_id IN (${ids.map(() => '?').join(', ')}) AND t.state IN ('open', 'failed')
    ORDER BY l.tab_id, l.created_at, l.purchase_id
  `).bind(...ids).all();
  let lines = 0;
  let cents = 0;
  let tabsClosed = 0;
  for (const l of found) {
    const owed = l.amount_cents + (Number.isInteger(l.tax_cents) && l.tax_cents > 0 ? l.tax_cents : 0);
    // The line goes only while its tab is still open or failed (a collection that started a moment ago keeps it), and the tab's amount
    // changes only if the line really went (changes() is the count of the statement just before it, as in the ledger's add). A tab left
    // owing nothing is closed in the same statement, so an open tab never holds 0 cents (the table's own CHECK).
    const [gone, tab] = await db.batch([
      db.prepare("DELETE FROM purchase_tab_lines WHERE purchase_id = ? AND tab_id IN (SELECT tab_id FROM purchase_tabs WHERE tab_id = ? AND state IN ('open', 'failed'))")
        .bind(l.purchase_id, l.tab_id),
      db.prepare(`
        UPDATE purchase_tabs SET
          state = CASE WHEN amount_cents - ? <= 0 THEN 'written_off' ELSE state END,
          written_off_at = CASE WHEN amount_cents - ? <= 0 THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE written_off_at END,
          amount_cents = MAX(amount_cents - ?, 0)
        WHERE tab_id = ? AND state IN ('open', 'failed') AND changes() > 0
        RETURNING state
      `).bind(owed, owed, owed, l.tab_id),
    ]);
    if ((gone.meta?.changes ?? 0) === 0) continue; // its tab began to be collected, or another call took the line: nothing to do here
    lines += 1;
    cents += owed;
    if (tab.results?.[0]?.state === 'written_off') tabsClosed += 1;
    // The product itself: the grant made when it went on the tab has no purchase behind it. It goes unless the shopper also owns the
    // product through a real purchase, and what they were wearing is taken off only if they no longer own it.
    const [grants, via, equipped] = l.is_animation_category
      ? ['owned_animations', 'owned_animation_purchases', 'equipped_animation_template_id']
      : ['owned_avatars', 'owned_avatar_purchases', 'equipped_avatar_template_id'];
    if ((l.is_animation_category || l.is_avatar_category) && l.buyer_builder_id) {
      await db.batch([
        db.prepare(`DELETE FROM ${grants} WHERE builder_id = ? AND template_id = ? AND purchase_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM ${via} WHERE builder_id = ? AND template_id = ?)`).bind(l.buyer_builder_id, l.template_id, l.buyer_builder_id, l.template_id),
        db.prepare(`UPDATE builders SET ${equipped} = NULL WHERE builder_id = ? AND ${equipped} = ?
          AND NOT EXISTS (SELECT 1 FROM ${grants} WHERE builder_id = ? AND template_id = ?)`).bind(l.buyer_builder_id, l.template_id, l.buyer_builder_id, l.template_id),
      ]);
    }
    if (l.buyer_builder_id) await fireNotification(db, l.buyer_builder_id, tabLineRemovedMessage(l.product_name, owed), l.template_id);
  }
  if (lines > 0) {
    await adminActionLogStatement(db, adminUserId, 'tab_lines_removed', 'template', ids[0], { templateIds: ids, lines, cents, tabsClosed }).run()
      .catch((error) => console.error('tab: lines removed but not logged', ids, lines, cents, error));
  }
  return { lines, cents, tabsClosed };
}
