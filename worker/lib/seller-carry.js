// #5810 (leaf 4 of #5795; the design is on #5795, section 3): the seller's 97% in whole cents, through a carry per seller.
//
// A Transfer is whole cents and 97% of most bank prices is not. So each seller has a carry, `sellers.earnings_fraction_units`
// (0 to under one cent, in units: a millionth of a cent, the unit the builder's carry uses). When a sale's order row is
// written, the seller's cents for it are floor((carry + this sale's exact share) / one cent) and the rest goes back into the
// carry. A sale's cents are therefore the exact figure rounded down, or one cent more; over any number of sales a seller's
// total is their exact 97% to within a cent; and nothing is ever sent that was not collected.
//
// It is decided in the SAME BATCH that writes the order row (the statements below ride behind that INSERT), which gives the
// three properties the leaf asks for without a lock of our own:
//   - two payments finishing together cannot both spend the same carry: a D1 batch is one transaction, and the two batches run
//     one after the other, each reading the carry the other left;
//   - the same payment finished twice (the buyer's call and the webhook, or a retry) moves the carry once: the second batch
//     fails on the order row's own uniqueness and rolls back whole, or never runs because the row is found first;
//   - a payment that is never finished spends nothing: nothing here runs at a quote or a checkout.
//
// The row's `commission_cents` becomes the bank price less the cents decided here, so "total less commission is what the
// seller is sent" stays true for every reader: the cart's Transfer (transferSellerShares), its retry sweep, the refund and
// dispute paths and the seller's earnings all read that one figure and need no change.
//
// Only a sale whose seller is paid AFTER the charge takes part: a line of a cart (one charge, then a Transfer for each seller).
// Under the model that is every paid sale: one product bought alone is started and finished as a cart of one
// (startOneProductAsCart in worker/lib/basket-checkout.js). A destination charge, whose seller amount is fixed before the
// shopper pays, never reaches these statements.
//
// D1 binds every JavaScript number as a REAL, and SQLite divides a REAL as a float, so the bound share is CAST to INTEGER
// wherever it is used (the note in worker/lib/builder-share.js); worker/seller-carry.test.js runs these statements against
// the real database, not only the model in shared/bank-price.js (sellerTransfer).
import { SHARE_UNITS_PER_CENT } from '../../shared/money.js';

const U = SHARE_UNITS_PER_CENT;
const SHARE = 'CAST(?1 AS INTEGER)';
// The seller's cents for this sale: the carry as it stands in this transaction, plus the sale's exact share, in whole cents.
const SELLER_CENTS = `((SELECT earnings_fraction_units FROM sellers WHERE seller_id = ?2) + ${SHARE}) / ${U}`;

// Whether a sale's amounts carry an exact seller share and its seller is paid after the charge (see above).
export function takesSellerCarry(amounts, basket) {
  return !!basket && Number.isInteger(amounts?.sellerShareUnits) && amounts.sellerShareUnits >= 0;
}

// The statements for ONE db.batch, to be placed after the INSERT of the purchase row `purchaseId` (and after its held-ledger
// row, when it has one). `shareUnits` is the sale's exact seller share. A seller whose row is gone changes nothing: the order
// keeps the whole cents it was quoted and no carry moves.
//   1. the order row: its commission becomes its total less the seller's cents; the rest of the commission after the
//      builder's whole cents is the platform's, as the column has always meant;
//   2. the seller's carry: what is left under a cent (SQLite reads the old row on the right-hand side, and statement 1 ran
//      first, so both saw the same carry);
//   3. a held sale's ledger row (#5272) is the amount its late Transfer sends, so it follows the order row.
export function sellerCarryStatements(db, { purchaseId, sellerId, shareUnits, held = false }) {
  if (!Number.isInteger(shareUnits) || shareUnits < 0) throw new TypeError('sellerCarryStatements needs a whole, non-negative share in units');
  const sellerExists = 'EXISTS (SELECT 1 FROM sellers WHERE seller_id = ?2)';
  const statements = [
    db.prepare(`
      UPDATE purchases SET
        commission_cents = total_cents - ${SELLER_CENTS},
        platform_share_cents = total_cents - ${SELLER_CENTS} - builder_share_cents
      WHERE purchase_id = ?3 AND ${sellerExists}
    `).bind(shareUnits, sellerId, purchaseId),
    db.prepare(`
      UPDATE sellers SET earnings_fraction_units = (earnings_fraction_units + ${SHARE}) % ${U}
      WHERE seller_id = ?2 AND EXISTS (SELECT 1 FROM purchases WHERE purchase_id = ?3)
    `).bind(shareUnits, sellerId, purchaseId),
  ];
  if (held) {
    statements.push(db.prepare(`
      UPDATE held_seller_shares SET amount_cents = (SELECT total_cents - commission_cents FROM purchases WHERE purchase_id = ?1)
      WHERE purchase_id = ?1 AND state = 'held'
    `).bind(purchaseId));
  }
  return statements;
}
