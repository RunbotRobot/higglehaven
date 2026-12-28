// #5912: the history of a builder's higgle balance. The ledger itself is written by a trigger on `builders` (migration 0315), so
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

// The two statements that bracket a stretch of a batch: `open` puts the note in, `close` takes it out. Use this where the balance
// statements are pushed one by one among others (a sale); use withLedgerNote where they are already a list. Statements between
// the two that change the builder's balance are all named by the note; changes to any other builder are not.
export function ledgerNote(db, builderId, { kind, purchaseId = null, redemptionId = null, bidId = null, landletId = null }) {
  if (!LEDGER_KINDS.includes(kind)) throw new TypeError(`ledgerNote: unknown kind ${kind}`);
  return {
    open: db.prepare(`
      INSERT OR REPLACE INTO higgles_change_notes (builder_id, kind, purchase_id, redemption_id, bid_id, landlet_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).bind(builderId, kind, purchaseId, redemptionId, bidId, landletId),
    close: db.prepare('DELETE FROM higgles_change_notes WHERE builder_id = ?').bind(builderId),
  };
}

export function withLedgerNote(db, builderId, note, statements) {
  if (!builderId) return statements;
  const { open, close } = ledgerNote(db, builderId, note);
  return [open, ...statements, close];
}
