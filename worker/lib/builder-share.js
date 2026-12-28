// #5248 (owner, 2026-12-11, from the first real sale): a builder's share of a sale used to be rounded to a whole cent on
// every sale, so a 50 cent sale (commission one cent) credited the builder the whole cent and the platform nothing. The
// running total has to be exact: "I want to make sure the running total didn't round on a per-transaction basis."
//
// The design (written on the issue before this file): everything that moves higgles in whole cents keeps doing so (the cap
// and escrow, refunds, redemption, auction holds are all guarded cents machinery), and the part of a sale's share that is
// UNDER a cent is carried exactly, per builder, in `builders.higgles_fraction_units`. So:
//
//   exact balance = higgles_balance_cents * SHARE_UNITS_PER_CENT + higgles_fraction_units      (0 <= fraction < one cent)
//
// and higgles_balance_cents is, by construction, that exact sum rounded DOWN to the cent: what is displayed, what a
// redemption may take, what a bid may hold. Nothing is ever rounded up into money that was not earned.
//
// This file is the arithmetic only: pure functions, plus the two statements that move the carry. Nothing here reads a
// request or decides who is paid.

import { SHARE_UNITS_PER_CENT } from '../../shared/money.js';
import { withLedgerNote } from './higgles-ledger.js'; // #5912

// One cent is SHARE_UNITS_PER_CENT units (a million; defined in shared/money.js so what a person reads uses the same unit).
// Always an integer, never a float: a third of a cent (the 3% in three shares, #5139) loses under a millionth of a cent per
// sale, and every sum stays far inside 2^53 (the largest sale's commission is about 3e12 units).
export { SHARE_UNITS_PER_CENT };
const U = SHARE_UNITS_PER_CENT;

// "0.5% floor protecting builders" (docs/SPEC.md 5), in units per cent of the sale's total: U * 5 / 1000.
const BUILDER_FLOOR_UNITS_PER_TOTAL_CENT = 5000;

// The builder's and the platform's exact shares of one sale's commission. `split` is the builder's part of the commission as
// a fraction ({ num, den }: 1/2 live, 1/3 under #5139), so the arithmetic is whole numbers throughout.
//   builderShareUnits   the exact share. Never more than the commission: the shares of a sale always add up to it.
//   builderShareCents   its whole cents (rounded DOWN); this part goes through the existing cents machinery.
//   builderFractionUnits  the rest, under one cent; this part goes to the builder's carry.
//   platformShareUnits  the commission minus the builder's exact share.
//   platformShareCents  commission_cents - builder_share_cents (the column's long-standing meaning; nothing reads it for money).
export function builderShareOfSale({ totalCents, commissionCents, split }) {
  const commissionUnits = commissionCents * U;
  const splitUnits = Math.floor((commissionUnits * split.num) / split.den);
  const floorUnits = totalCents * BUILDER_FLOOR_UNITS_PER_TOTAL_CENT;
  const builderShareUnits = Math.max(0, Math.min(commissionUnits, Math.max(splitUnits, floorUnits)));
  const builderShareCents = Math.floor(builderShareUnits / U);
  return {
    builderShareUnits,
    builderShareCents,
    builderFractionUnits: builderShareUnits - builderShareCents * U,
    platformShareUnits: commissionUnits - builderShareUnits,
    platformShareCents: commissionCents - builderShareCents,
  };
}

// The under-a-cent part of a stored purchase's builder share. A row from before #5248 has no builder_share_units: it gave
// whole cents and has no fraction. Clamped, so a hand-built or damaged row can never move more than a cent.
export function purchaseFractionUnits(purchase) {
  const units = purchase?.builder_share_units;
  if (units == null) return 0;
  const fraction = units - (purchase.builder_share_cents || 0) * U;
  return Math.min(Math.max(fraction, 0), U - 1);
}

// How much of a sale's fraction should have been taken back once `refundedCents` of its `totalCents` have been refunded:
// all of it for a full refund, otherwise the same proportion, rounded down (cumulative, like the cents clawback beside it:
// each step moves the difference between two cumulative figures, so repeated partial refunds cannot drift).
export function fractionTakenTarget(fractionUnits, refundedCents, totalCents) {
  if (!(fractionUnits > 0)) return 0;
  if (!(totalCents > 0) || refundedCents >= totalCents) return fractionUnits;
  if (!(refundedCents > 0)) return 0;
  return Math.floor((fractionUnits * refundedCents) / totalCents);
}

// Pure model of the carry, used by the tests to check the statements below and by anything that needs the arithmetic
// without a database: adds `deltaUnits` (negative takes away) to an exact balance held as { cents, units }.
export function moveCarry({ cents, units }, deltaUnits) {
  const total = units + deltaUnits;
  const carried = Math.floor(total / U);
  return { cents: cents + carried, units: total - carried * U };
}

// Credits `units` (>= 0) to a builder's carry; every whole cent the carry reaches moves into higgles_balance_cents in the
// same statement (SQLite reads the old row on the right-hand side of every SET, so both columns see the same carry).
// `guardSql`/`guardArgs`: an optional extra condition (for example "this purchase's taken figure is still what I read").
//
// D1 binds every JavaScript number as a REAL, and SQLite divides a REAL as a float: `(carry + ?1) / 1000000` with a bound
// number credited HALF A CENT to an integer column as 0.5. So the bound amount is CAST to INTEGER wherever it is used, and
// the test runs these statements against the real database, not only the model.
const UNITS = 'CAST(?1 AS INTEGER)';
export function creditFractionStatement(db, builderId, units, guardSql = '', guardArgs = []) {
  return db.prepare(`
    UPDATE builders SET
      higgles_balance_cents = higgles_balance_cents + (higgles_fraction_units + ${UNITS}) / ${U},
      higgles_fraction_units = (higgles_fraction_units + ${UNITS}) % ${U}
    WHERE builder_id = ?2${guardSql ? ` AND ${guardSql}` : ''}
  `).bind(units, builderId, ...guardArgs);
}

// Takes `units` (>= 0) out of a builder's carry, borrowing whole cents from higgles_balance_cents when the carry is short
// (the balance may go negative, as a refund's cents clawback already allows). The carry stays within 0..one cent.
export function debitFractionStatement(db, builderId, units, guardSql = '', guardArgs = []) {
  const borrow = `CASE WHEN higgles_fraction_units >= ${UNITS} THEN 0 ELSE (${UNITS} - higgles_fraction_units + ${U - 1}) / ${U} END`;
  return db.prepare(`
    UPDATE builders SET
      higgles_balance_cents = higgles_balance_cents - ${borrow},
      higgles_fraction_units = higgles_fraction_units - ${UNITS} + ${U} * ${borrow}
    WHERE builder_id = ?2${guardSql ? ` AND ${guardSql}` : ''}
  `).bind(units, builderId, ...guardArgs);
}

// Sets how much of one purchase's fraction has been taken back, moving the difference in or out of the builder's carry.
// Returns the statements for ONE db.batch (atomic): both are guarded on the purchase still holding `fromTakenUnits`, so a
// second delivery of the same refund, or a concurrent one, finds the figure already moved and changes nothing. The builder
// statement comes first so its guard reads the figure before the second statement changes it.
export function settleFractionStatements(db, { purchaseId, builderId, fromTakenUnits, toTakenUnits }) {
  if (!Number.isInteger(fromTakenUnits) || !Number.isInteger(toTakenUnits) || fromTakenUnits < 0 || toTakenUnits < 0) {
    throw new TypeError('settleFractionStatements needs whole, non-negative unit counts');
  }
  if (toTakenUnits === fromTakenUnits || !builderId) return [];
  const guard = 'EXISTS (SELECT 1 FROM purchases WHERE purchase_id = ?3 AND builder_fraction_taken_units = ?4)';
  const delta = toTakenUnits - fromTakenUnits;
  const move = delta > 0
    ? debitFractionStatement(db, builderId, delta, guard, [purchaseId, fromTakenUnits])
    : creditFractionStatement(db, builderId, -delta, guard, [purchaseId, fromTakenUnits]);
  return [
    move,
    // Guarded on the builder still existing as well (second read of #5254): with the builder row gone the statement above
    // moved nothing, so the figure must not advance either.
    db.prepare(`
      UPDATE purchases SET builder_fraction_taken_units = ?
      WHERE purchase_id = ? AND builder_fraction_taken_units = ? AND EXISTS (SELECT 1 FROM builders WHERE builder_id = ?)
    `).bind(toTakenUnits, purchaseId, fromTakenUnits, builderId),
  ];
}

// The exact share a sale's amounts carry, split the way the writers need it. `amounts.builderShareUnits` is absent on a
// payment whose amounts were locked in before #5248 (a PaymentIntent or a cart line from before the deploy): that sale is
// finalized with the whole-cent share it was quoted and has no fraction.
export function saleShareParts(amounts) {
  const cents = amounts.builderShareCents || 0;
  const known = Number.isInteger(amounts.builderShareUnits) && amounts.builderShareUnits >= 0;
  const shareUnits = known ? amounts.builderShareUnits : null;
  const fractionUnits = purchaseFractionUnits({ builder_share_units: shareUnits, builder_share_cents: cents });
  return { shareUnits, fractionUnits, exactUnits: cents * U + fractionUnits };
}

// Brings how much of one purchase's under-a-cent share has been taken back in line with how much of the sale has been
// refunded, and moves the difference in the builder's carry. `refundedCents`: the cumulative amount refunded (anything at
// or above the sale's total, or Infinity, is a full refund). A refund never gives any back, so the figure only rises;
// `giveBack: true` is the dispute won, where the reversal's own taking is returned and the figure falls to what earlier
// partial refunds had taken. Reads the purchase fresh (the caller's copy may be older than a concurrent delivery) and tries
// once more if another delivery moved the figure in between. Returns the units taken from the builder (negative: given back).
export async function settlePurchaseFraction(db, purchaseId, { refundedCents, giveBack = false, ledgerKind = null }) { // #5912: ledgerKind names the change in the higgle history
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const row = await db.prepare(
      'SELECT builder_id, total_cents, builder_share_cents, builder_share_units, builder_fraction_taken_units FROM purchases WHERE purchase_id = ?',
    ).bind(purchaseId).first();
    if (!row?.builder_id) return 0;
    const fraction = purchaseFractionUnits(row);
    const taken = Math.min(row.builder_fraction_taken_units || 0, fraction);
    const wanted = fractionTakenTarget(fraction, refundedCents, row.total_cents);
    const target = giveBack ? Math.min(taken, wanted) : Math.max(taken, wanted);
    if (target === row.builder_fraction_taken_units) return 0;
    const statements = settleFractionStatements(db, {
      purchaseId, builderId: row.builder_id, fromTakenUnits: row.builder_fraction_taken_units, toTakenUnits: target,
    });
    const named = ledgerKind ? withLedgerNote(db, row.builder_id, { kind: ledgerKind, purchaseId }, statements) : statements;
    const results = await db.batch(named);
    if (results[1 + (named.length - statements.length > 0 ? 1 : 0)].meta.changes === 1) return target - row.builder_fraction_taken_units;
  }
  return 0;
}
