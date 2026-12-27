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
// `tax` is the sales tax the product was sold with ({ taxCents, rateBps, locationCode }, migration 0295), or null when none is owed. The line
// keeps its price and its tax apart; the tab owes both, and the cap is on the whole of what is owed, so tax can never take an open tab to the
// card minimum. A product whose price plus tax is over the cap by itself is `tab_full_or_busy`, like one that would overfill the tab.
// `capPriceCents` (#5814, the price model): when given, `priceCents` is a bank price and the tab's lines may hold at most this many cents of
// prices between them, tax apart (18 cents: worker/lib/tab-model.js). It is held in the same UPDATE as the other guard, on the sum of the
// lines' own prices, so two Buys at once cannot take a tab past it. Left out, the tab is as built: one cap, on everything it owes.
export async function addLineToTab(db, { userId, purchaseId, sellerId = null, priceCents, tax = null, line: snapshot = {}, capPriceCents = null }) {
  if (typeof snapshot.instanceId !== 'string' || typeof snapshot.templateId !== 'string') throw new TypeError('A tab line needs the instance and the product it is for');
  if (capPriceCents !== null && (!Number.isInteger(capPriceCents) || capPriceCents < 1 || capPriceCents > TAB_CAP_CENTS)) throw new TypeError('A tab\'s cap on prices is a whole number of cents, at most what a tab can owe');
  if (!Number.isInteger(priceCents) || priceCents < 1 || priceCents > (capPriceCents ?? TAB_CAP_CENTS)) return { added: false, reason: 'not_tabbable' };
  const taxCents = tax ? tax.taxCents : 0;
  if (!Number.isInteger(taxCents) || taxCents < 0) throw new TypeError('A tab line\'s tax is a whole number of cents');
  const owedCents = priceCents + taxCents;
  if (owedCents > TAB_CAP_CENTS) return { added: false, reason: 'tab_full_or_busy' };
  const already = await db.prepare('SELECT tab_id FROM purchase_tab_lines WHERE purchase_id = ?').bind(purchaseId).first();
  if (already) return { added: false, reason: 'already_on_tab', tabId: already.tab_id };

  const open = await db.prepare("SELECT tab_id FROM purchase_tabs WHERE user_id = ? AND state = 'open'").bind(userId).first();
  const addLine = (tabId) => db.prepare(`
    INSERT INTO purchase_tab_lines (purchase_id, tab_id, seller_id, amount_cents, instance_id, template_id, buyer_builder_id, landlet_owner_builder_id,
      product_name, buyer_label, is_avatar_category, is_animation_category, tax_cents, tax_rate_bps, tax_location_code)
    SELECT ?, tab_id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM purchase_tabs WHERE tab_id = ? AND state = 'open' AND changes() > 0
  `).bind(purchaseId, sellerId, priceCents, snapshot.instanceId, snapshot.templateId, snapshot.buyerBuilderId ?? null, snapshot.landletOwnerBuilderId ?? null,
    snapshot.productName ?? null, snapshot.buyerLabel ?? null, snapshot.isAvatarCategory ? 1 : 0, snapshot.isAnimationCategory ? 1 : 0,
    taxCents, tax && Number.isInteger(tax.rateBps) ? tax.rateBps : null, tax && Number.isInteger(tax.locationCode) ? tax.locationCode : null, tabId);
  let tabId;
  let statements;
  if (open) {
    tabId = open.tab_id;
    statements = [
      capPriceCents === null
        ? db.prepare("UPDATE purchase_tabs SET amount_cents = amount_cents + ? WHERE tab_id = ? AND state = 'open' AND amount_cents + ? <= ?")
          .bind(owedCents, tabId, owedCents, TAB_CAP_CENTS)
        : db.prepare(`UPDATE purchase_tabs SET amount_cents = amount_cents + ?1 WHERE tab_id = ?2 AND state = 'open' AND amount_cents + ?1 <= ?3
            AND (SELECT COALESCE(SUM(amount_cents), 0) FROM purchase_tab_lines WHERE tab_id = ?2) + ?4 <= ?5`)
          .bind(owedCents, tabId, TAB_CAP_CENTS, priceCents, capPriceCents),
      addLine(tabId),
    ];
  } else {
    tabId = `tab-${crypto.randomUUID()}`;
    statements = [
      db.prepare(`
        INSERT INTO purchase_tabs (tab_id, user_id, state, amount_cents)
        SELECT ?, ?, 'open', ? WHERE NOT EXISTS (SELECT 1 FROM purchase_tabs WHERE user_id = ? AND state IN ('open', 'charging', 'failed'))
      `).bind(tabId, userId, owedCents, userId),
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
