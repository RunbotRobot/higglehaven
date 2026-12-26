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

// #5811 (leaf 5 of #5795, section 5 of the design): a refund takes the seller's under-a-cent part back too, once.
//
// A sale that took the carry left the seller's carry moved by its FRACTION: the exact share less the whole cents sent,
// f = seller_share_units - (total_cents - commission_cents) * one cent. It is between -one cent and +one cent: positive when
// the sale sent less than it earned (the rest went into the carry), negative when the carry paid an extra cent. A refund
// that returns the whole line puts the carry back to where it stood before the sale (carry - f); one that returns part
// of it moves the same proportion of f, rounded down, and the order keeps how much it has moved (`seller_fraction_taken_units`,
// a magnitude: its direction is the sign of f, which never changes after the row is written). Like the builder's
// (settlePurchaseFraction in worker/lib/builder-share.js), every figure is a cumulative target, so a second delivery of the same
// refund, a repeated partial refund and a dispute won (which gives back only what the reversal took) cannot drift.
//
// Where the carry cannot hold the move (the design's open question, answered here): the carry is kept between nothing and just
// under one cent, so a move that would leave it outside is cut at the edge.
//   - taking back more than the carry holds (a later sale spent the fraction as an extra cent): the shortfall, under one cent,
//     is not collected; the seller keeps a cent that was sent against this sale and higglehaven bears it. The seller never owes;
//   - a give-back that would take the carry to a whole cent or more (the sale had spent a cent of carry and the refund returns it
//     after the carry has grown): the part over is not credited. It stays with higglehaven, never with a third party.
// Each cut is under one cent and is written to the admin log with the figures, so it is never silent.
import { fractionTakenTarget } from './builder-share.js';
import { adminActionLogStatement } from './admin-log.js';

// The fraction of one stored order: 0 for a sale that did not take the carry (no exact share, or not a cart line).
export function sellerSaleFraction(row) {
  if (!row || row.basket_order_id == null || !Number.isInteger(row.seller_share_units)) return 0;
  return row.seller_share_units - ((row.total_cents || 0) - (row.commission_cents || 0)) * U;
}

// How much of the fraction a refund of `refundedCents` of `totalCents` has moved, as a magnitude (never above the fraction).
export function sellerFractionTarget(fractionUnits, refundedCents, totalCents) {
  return fractionTakenTarget(Math.abs(fractionUnits), refundedCents, totalCents);
}

// The two statements for ONE db.batch that move the carry from `fromTaken` to `toTaken` (magnitudes) and record the new figure.
// `sign` is the sign of the sale's fraction. The move is guarded on the order still holding `fromTaken`, so a second delivery
// finds it already moved; the carry statement comes first so its guard reads the figure before the second one changes it.
export function settleSellerFractionStatements(db, { purchaseId, sellerId, sign, fromTakenUnits, toTakenUnits }) {
  if (!Number.isInteger(fromTakenUnits) || !Number.isInteger(toTakenUnits) || fromTakenUnits < 0 || toTakenUnits < 0) {
    throw new TypeError('settleSellerFractionStatements needs whole, non-negative unit counts');
  }
  if (toTakenUnits === fromTakenUnits || !sellerId || !sign) return [];
  const carryDelta = -sign * (toTakenUnits - fromTakenUnits);
  return [
    db.prepare(`
      UPDATE sellers SET earnings_fraction_units = MAX(0, MIN(${U - 1}, earnings_fraction_units + CAST(?1 AS INTEGER)))
      WHERE seller_id = ?2 AND EXISTS (SELECT 1 FROM purchases WHERE purchase_id = ?3 AND seller_fraction_taken_units = ?4)
    `).bind(carryDelta, sellerId, purchaseId, fromTakenUnits),
    db.prepare(`
      UPDATE purchases SET seller_fraction_taken_units = ?
      WHERE purchase_id = ? AND seller_fraction_taken_units = ? AND EXISTS (SELECT 1 FROM sellers WHERE seller_id = ?)
    `).bind(toTakenUnits, purchaseId, fromTakenUnits, sellerId),
  ];
}

// Brings how much of one order's seller fraction has been taken back in line with how much of the sale has been refunded.
// `refundedCents`: the cumulative amount refunded (Infinity or the total for a whole refund). A refund only raises the figure;
// `giveBack: true` is a dispute won, where the reversal's own taking is returned and the figure falls to what earlier partial
// refunds had taken. Reads the order fresh and tries once more when another delivery moved the figure in between.
// Returns the units the carry moved (negative: it fell), or 0.
export async function settleSellerFraction(db, purchaseId, { refundedCents, giveBack = false }) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const row = await db.prepare(
      `SELECT p.seller_id, p.basket_order_id, p.total_cents, p.commission_cents, p.seller_share_units, p.seller_fraction_taken_units,
              s.earnings_fraction_units AS carry
       FROM purchases p LEFT JOIN sellers s ON s.seller_id = p.seller_id WHERE p.purchase_id = ?`,
    ).bind(purchaseId).first();
    if (!row?.seller_id || row.carry == null) return 0;
    const fraction = sellerSaleFraction(row);
    if (fraction === 0) return 0;
    const taken = Math.min(row.seller_fraction_taken_units || 0, Math.abs(fraction));
    const wanted = sellerFractionTarget(fraction, refundedCents, row.total_cents);
    const target = giveBack ? Math.min(taken, wanted) : Math.max(taken, wanted);
    if (target === row.seller_fraction_taken_units) return 0;
    const sign = Math.sign(fraction);
    const wantedCarry = row.carry - sign * (target - row.seller_fraction_taken_units);
    const newCarry = Math.max(0, Math.min(U - 1, wantedCarry));
    const results = await db.batch(settleSellerFractionStatements(db, {
      purchaseId, sellerId: row.seller_id, sign, fromTakenUnits: row.seller_fraction_taken_units, toTakenUnits: target,
    }));
    if (results[1].meta.changes !== 1) continue;
    if (newCarry !== wantedCarry) {
      try {
        await adminActionLogStatement(db, null, 'seller_carry_clamped', 'purchase', purchaseId, {
          carryUnits: row.carry, wantedUnits: wantedCarry, keptUnits: newCarry, shortfallUnits: Math.abs(wantedCarry - newCarry),
          note: 'Under one cent: the seller\'s carry cannot hold the move, so higglehaven bears the difference. The seller never owes it.',
        }).run();
      } catch (logError) { console.error('could not log a clamped seller carry', purchaseId, logError); }
    }
    return newCarry - row.carry;
  }
  return 0;
}
