// #5135: the one place a purchase is put on a shopper's tab, atomically and under the cap. Nothing calls it yet (the purchase route that
// uses it is the next slice) and the tab is behind TAB_PURCHASES_ENABLED (off). It writes only the two tab tables (migration 0266); it
// never touches a purchase, a seller's balance or Stripe, so nothing here moves money. A line is not a sale until its tab settles.
//
// The cap is held three ways at once, so no race can take an open tab to the card minimum: the guard in the UPDATE below, the CHECK on
// purchase_tabs (an open tab holds 1 to 49 cents), and the unique index that allows one live tab per account. The line is inserted in the
// same batch as the change of the tab's amount and only when that change really happened (changes() is the count of the statement just
// before it), so a line and the amount can never disagree; a purchase already on a tab is answered, not added twice (purchase_id is the key).
import { TAB_CAP_CENTS } from './tab-state.js';

// Answers one of:
//   { added: true, tabId, tabCents }          the line is on the tab, which now owes tabCents
//   { added: false, reason: 'already_on_tab', tabId }   this purchase was put on a tab by an earlier call (a retry): nothing changed
//   { added: false, reason: 'not_tabbable' }  the price is not 1 to the cap
//   { added: false, reason: 'tab_full_or_busy' } the tab cannot take it: it would reach the minimum, or the account's tab is charging or
//                                              failed. The caller decides what to do (a normal card payment of the whole figure, or a refusal).
// `line` is the snapshot a real purchase will need at settlement (migration 0292): instanceId and templateId are required, the rest may be null.
export async function addLineToTab(db, { userId, purchaseId, sellerId = null, priceCents, line: snapshot = {} }) {
  if (typeof snapshot.instanceId !== 'string' || typeof snapshot.templateId !== 'string') throw new TypeError('A tab line needs the instance and the product it is for');
  if (!Number.isInteger(priceCents) || priceCents < 1 || priceCents > TAB_CAP_CENTS) return { added: false, reason: 'not_tabbable' };
  const already = await db.prepare('SELECT tab_id FROM purchase_tab_lines WHERE purchase_id = ?').bind(purchaseId).first();
  if (already) return { added: false, reason: 'already_on_tab', tabId: already.tab_id };

  const open = await db.prepare("SELECT tab_id FROM purchase_tabs WHERE user_id = ? AND state = 'open'").bind(userId).first();
  const addLine = (tabId) => db.prepare(`
    INSERT INTO purchase_tab_lines (purchase_id, tab_id, seller_id, amount_cents, instance_id, template_id, buyer_builder_id, landlet_owner_builder_id,
      product_name, buyer_label, is_avatar_category, is_animation_category)
    SELECT ?, tab_id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM purchase_tabs WHERE tab_id = ? AND state = 'open' AND changes() > 0
  `).bind(purchaseId, sellerId, priceCents, snapshot.instanceId, snapshot.templateId, snapshot.buyerBuilderId ?? null, snapshot.landletOwnerBuilderId ?? null,
    snapshot.productName ?? null, snapshot.buyerLabel ?? null, snapshot.isAvatarCategory ? 1 : 0, snapshot.isAnimationCategory ? 1 : 0, tabId);
  let tabId;
  let statements;
  if (open) {
    tabId = open.tab_id;
    statements = [
      db.prepare("UPDATE purchase_tabs SET amount_cents = amount_cents + ? WHERE tab_id = ? AND state = 'open' AND amount_cents + ? <= ?")
        .bind(priceCents, tabId, priceCents, TAB_CAP_CENTS),
      addLine(tabId),
    ];
  } else {
    tabId = `tab-${crypto.randomUUID()}`;
    statements = [
      db.prepare(`
        INSERT INTO purchase_tabs (tab_id, user_id, state, amount_cents)
        SELECT ?, ?, 'open', ? WHERE NOT EXISTS (SELECT 1 FROM purchase_tabs WHERE user_id = ? AND state IN ('open', 'charging', 'failed'))
      `).bind(tabId, userId, priceCents, userId),
      addLine(tabId),
    ];
  }
  try {
    await db.batch(statements);
  } catch (error) {
    // Two calls for the same purchase at once: the other one's line won, and this batch rolled back whole.
    const won = await db.prepare('SELECT tab_id FROM purchase_tab_lines WHERE purchase_id = ?').bind(purchaseId).first();
    if (won) return { added: false, reason: 'already_on_tab', tabId: won.tab_id };
    throw error;
  }
  const line = await db.prepare('SELECT tab_id FROM purchase_tab_lines WHERE purchase_id = ?').bind(purchaseId).first();
  if (!line) return { added: false, reason: 'tab_full_or_busy' };
  // A line for this purchase that is not on the tab this call wrote to is another call's (a duplicate of the same purchase that won the race
  // to open the tab: this call's own tab insert and line insert matched nothing). Say so, and never claim the add as ours.
  if (line.tab_id !== tabId) return { added: false, reason: 'already_on_tab', tabId: line.tab_id };
  const tab = await db.prepare('SELECT amount_cents FROM purchase_tabs WHERE tab_id = ?').bind(line.tab_id).first();
  return { added: true, tabId: line.tab_id, tabCents: tab.amount_cents };
}
