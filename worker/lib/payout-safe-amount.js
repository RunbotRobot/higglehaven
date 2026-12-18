// #5098 slice 1: the one figure every payout to the company's bank is held to.
//
// Checkout is a destination charge, so a seller is paid at the moment of sale and what stays in the platform's Stripe balance is the
// commission. Half of that is the builders' share, which sits there until a builder redeems higgles, and refunds and disputes are
// debited from the same balance first. An automatic sweep of the whole balance could therefore leave a redemption or a refund short.
// So the amount that may go to the bank is: Stripe's available balance, minus every higgle still owed to a builder, minus a cushion
// for refunds and disputes, and never below zero. If the balance is not known, nothing pays out.

import { SHARE_UNITS_PER_CENT } from '../../shared/money.js';

// The cushion is the larger of a floor and the commission taken in the last CUSHION_WINDOW_DAYS: a refund or a dispute can only reach
// back to a recent sale, and the commission of those sales is what the balance would be asked to give back.
export const PAYOUT_CUSHION_FLOOR_CENTS = 5000;
export const PAYOUT_CUSHION_WINDOW_DAYS = 30;

// Higgles owed to builders, in cents. higgles_balance_cents already includes higgles held by an active bid (a hold only limits what
// the builder may redeem), so bids are not added again. A redemption that took its higgles out of the balance but whose Stripe
// transfer has not happened yet (stripe_transfer_id IS NULL) is still owed from the platform balance, so it is added. The fleet's own
// builder is counted like any other: over-reserving is the safe error.
//
// #5248: a builder's exact balance is higgles_balance_cents plus a part under a cent (higgles_fraction_units, in millionths of a
// cent). Those parts are owed too, and what is owed is rounded UP to the cent here, since it is subtracted from what may leave.
export async function owedToBuildersCents(db) {
  const balances = await db.prepare('SELECT COALESCE(SUM(higgles_balance_cents), 0) AS cents, COALESCE(SUM(higgles_fraction_units), 0) AS units FROM builders').first();
  const pending = await db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM higgles_redemptions WHERE stripe_transfer_id IS NULL').first();
  const carriedCents = Math.ceil(Math.max(Number(balances?.units) || 0, 0) / SHARE_UNITS_PER_CENT);
  return Math.max((Number(balances?.cents) || 0) + carriedCents, 0) + Math.max(Number(pending?.cents) || 0, 0);
}

// #5272: a sale whose seller had not finished payout set-up is charged to the platform with nothing sent on, so the seller's
// share sits in the same Stripe balance and is owed to them. Rows in state 'held' are exactly that money; 'transferred' and 'voided'
// ones are not in the balance any more. Counted whether or not HELD_SALES_ENABLED is on (the table is empty while it is off), so the
// figure can never be forgotten when the switch is turned on.
export async function heldSharesCents(db) {
  const row = await db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM held_seller_shares WHERE state = 'held'").first();
  return Math.max(Number(row?.cents) || 0, 0);
}

export async function cushionCents(db, now = new Date()) {
  const since = new Date(now.getTime() - PAYOUT_CUSHION_WINDOW_DAYS * 86400000).toISOString();
  const row = await db.prepare('SELECT COALESCE(SUM(commission_cents), 0) AS cents FROM purchases WHERE created_at >= ?').bind(since).first();
  return Math.max(PAYOUT_CUSHION_FLOOR_CENTS, Number(row?.cents) || 0);
}

// Pure: availableCents is Stripe's available USD balance, or null/undefined when the balance call failed or was not USD.
export function safePayoutCents({ availableCents, owedCents, cushionCents: cushion, heldCents = 0 }) {
  if (!Number.isFinite(availableCents) || availableCents == null) return { known: false, safeCents: 0 };
  const held = Math.max(Number(heldCents) || 0, 0);
  const safeCents = Math.max(Math.floor(availableCents) - Math.max(owedCents, 0) - held - Math.max(cushion, 0), 0);
  return { known: true, safeCents, availableCents: Math.floor(availableCents), owedCents, heldCents: held, cushionCents: cushion };
}

export async function computeSafePayout(db, availableCents, now = new Date()) {
  const [owed, cushion, held] = await Promise.all([owedToBuildersCents(db), cushionCents(db, now), heldSharesCents(db)]);
  return safePayoutCents({ availableCents, owedCents: owed, cushionCents: cushion, heldCents: held });
}
