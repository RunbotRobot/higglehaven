// #5912: the history of a builder's higgle balance. The ledger itself is written by a trigger on `builders` (migration 0314), so
// no statement that changes the balance can miss it. This file only lets the code that knows WHY the balance changes say so.
//
// withLedgerNote wraps the statements of one db.batch: a note naming the change goes in just before them and comes out just
// after, so the trigger, firing inside the statement, reads exactly that note. The note is removed even when the statement
// changed nothing (a guard that did not match), so it can never name a later, unrelated change. Money is not touched here.

// The kinds a line can have. NULL (no note) reads as a plain "balance change".
export const LEDGER_KINDS = Object.freeze([
  'sale', 'sale_released', 'refund', 'dispute', 'reinstatement', 'redemption', 'redemption_returned',
  'bid_held', 'bid_returned', 'auction_sale', 'admin_grant',
]);

export function withLedgerNote(db, builderId, { kind, purchaseId = null, redemptionId = null, bidId = null, landletId = null }, statements) {
  if (!LEDGER_KINDS.includes(kind)) throw new TypeError(`withLedgerNote: unknown kind ${kind}`);
  if (!builderId) return statements;
  return [
    db.prepare(`
      INSERT OR REPLACE INTO higgles_change_notes (builder_id, kind, purchase_id, redemption_id, bid_id, landlet_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).bind(builderId, kind, purchaseId, redemptionId, bidId, landletId),
    ...statements,
    db.prepare('DELETE FROM higgles_change_notes WHERE builder_id = ?').bind(builderId),
  ];
}
