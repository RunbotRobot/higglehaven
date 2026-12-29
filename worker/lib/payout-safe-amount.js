// #5098 slice 1: the one figure every payout to the company's bank is held to.
//
// Checkout is a destination charge, so a seller is paid at the moment of sale and what stays in the platform's Stripe balance is the
// commission. Half of that is the builders' share, which sits there until a builder redeems higgles, and refunds and disputes are
// debited from the same balance first. An automatic sweep of the whole balance could therefore leave a redemption or a refund short.
// So the amount that may go to the bank is: Stripe's available balance, minus every higgle still owed to a builder, minus a cushion
// for refunds and disputes, and never below zero. If the balance is not known, nothing pays out.

import { SHARE_UNITS_PER_CENT } from '../../shared/money.js';
import { TAB_FLOAT_CENTS } from './tab-model.js'; // #5815
import { tabPurchasesEnabled } from './tab-state.js';
import { bankPriceModelEnabled } from './bank-price-amounts.js';

// #5815 (leaf 9 of #5795): while a tab's seller is paid at the sale (tabs on under the price model), that Transfer comes out of this same
// balance before the shopper's money arrives. A float is kept back so it does not fail for want of balance: one constant
// (TAB_FLOAT_CENTS, $20.00 to start), and nothing while either switch is off. `env` left out counts as off.
export function tabFloatCents(env) {
  return env && tabPurchasesEnabled(env) && bankPriceModelEnabled(env) ? TAB_FLOAT_CENTS : 0;
}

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

// #5921 leaf 6: a card dispute that was won returns the disputed money to the platform's balance, and what its opening had taken
// from the seller is sent back to them by a Transfer out of that same balance. A put-back still waiting (Stripe refused it, or the
// seller cannot be paid just now) is money owed to a seller and sitting in the balance, so it stays. An open dispute needs nothing
// here: Stripe has already debited it from the balance, which is why the available figure is lower. 0 until the dispute cost
// is on, and counted without looking at the switch.
export async function disputePutBacksOwedCents(db) {
  const row = await db.prepare("SELECT COALESCE(SUM(recovered_cents), 0) AS cents FROM dispute_recoveries WHERE put_back_state = 'waiting'").first();
  return Math.max(Number(row?.cents) || 0, 0);
}

// #5636: with sales tax on, the tax a buyer paid sits in this same balance (no share is taken on it and no seller is sent it) and a
// refund returns all of it from here. So the cushion counts it with the commission: the tax of the window's sales that have not been
// refunded is exactly what refunds of those sales would take back on top. 0 while SALES_TAX_ENABLED is off (no order carries tax), and
// counted without looking at the switch so it cannot be forgotten when the switch goes on.
export async function cushionCents(db, now = new Date()) {
  const since = new Date(now.getTime() - PAYOUT_CUSHION_WINDOW_DAYS * 86400000).toISOString();
  const row = await db.prepare(
    'SELECT COALESCE(SUM(commission_cents), 0) + COALESCE(SUM(CASE WHEN refunded_at IS NULL THEN tax_cents ELSE 0 END), 0) AS cents FROM purchases WHERE created_at >= ?',
  ).bind(since).first();
  return Math.max(PAYOUT_CUSHION_FLOOR_CENTS, Number(row?.cents) || 0);
}

// #5636: the first day (UTC) of the earliest quarter whose Washington return is not yet due. A quarter's return is due at the end of
// the month after it, so in the first month of a quarter the quarter before is still not due.
export function taxNotYetDueSince(now = new Date()) {
  const quarterStartMonth = Math.floor(now.getUTCMonth() / 3) * 3;
  const inFirstMonth = now.getUTCMonth() === quarterStartMonth;
  return new Date(Date.UTC(now.getUTCFullYear(), quarterStartMonth - (inFirstMonth ? 3 : 0), 1));
}

// #5636: the sales tax collected and not yet due to the state, in cents: the tax on orders not refunded since `taxNotYetDueSince`. It is
// shown beside a payout and never subtracted from it: the state is paid from the company's bank at the quarterly return, so this money
// does have to reach the bank, and the owner should see how much of what leaves is the state's.
export async function salesTaxNotYetDueCents(db, now = new Date()) {
  const row = await db.prepare('SELECT COALESCE(SUM(tax_cents), 0) AS cents FROM purchases WHERE refunded_at IS NULL AND created_at >= ?')
    .bind(taxNotYetDueSince(now).toISOString()).first();
  return Math.max(Number(row?.cents) || 0, 0);
}

// #5910 leaf 7: the payment provider's charges for sending sellers' and builders' payouts ($2 for each account paid in a month, 0.25% and 25 cents
// a payout) are billed to the platform, not to the seller, and arrive after the payout. Until Stripe has billed them they sit in this balance as
// money that is spoken for: a free payout's charge is covered by higglehaven's share of the sale, a paid payout's and a redemption's was taken from
// the person's own money and kept here to pay it. So the figure reserves what the payouts sent this month and last month said they cost
// (`seller_payout_runs.provider_charge_cents` and `higgles_redemptions.provider_cost_cents`, which holds the charge also for a redemption that was free to the builder), two months because the bill for a month comes after it ends.
// Over-reserving is the safe error. Not verified by a session: exactly when Stripe bills these (read the first billed line in January 2027 and
// narrow the window if it is earlier). 0 while no such payout has been sent, which is the case until the payout switch is on.
export async function providerFeesReservedCents(db, now = new Date()) {
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString();
  const [runs, redemptions] = await Promise.all([
    db.prepare("SELECT COALESCE(SUM(provider_charge_cents), 0) AS cents FROM seller_payout_runs WHERE state = 'sent' AND created_at >= ?").bind(since).first(),
    db.prepare('SELECT COALESCE(SUM(MAX(provider_cost_cents, charge_cents)), 0) AS cents FROM higgles_redemptions WHERE stripe_payout_id IS NOT NULL AND created_at >= ?').bind(since).first(),
  ]);
  return Math.max(Number(runs?.cents) || 0, 0) + Math.max(Number(redemptions?.cents) || 0, 0);
}

// Pure: availableCents is Stripe's available USD balance, or null/undefined when the balance call failed or was not USD.
// `floatCents` (#5815): what stays for paying tab sellers at the sale (tabFloatCents above).
// `disputeOwedCents` (#5921): put-backs to sellers who won a dispute and are waiting (disputePutBacksOwedCents above).
// `providerFeeCents` (#5910): the provider's charges for payouts not yet billed (providerFeesReservedCents above).
export function safePayoutCents({ availableCents, owedCents, cushionCents: cushion, heldCents = 0, floatCents = 0, disputeOwedCents = 0, providerFeeCents = 0 }) {
  if (!Number.isFinite(availableCents) || availableCents == null) return { known: false, safeCents: 0 };
  const held = Math.max(Number(heldCents) || 0, 0);
  const float = Math.max(Number(floatCents) || 0, 0);
  const disputeOwed = Math.max(Number(disputeOwedCents) || 0, 0);
  const providerFee = Math.max(Number(providerFeeCents) || 0, 0);
  const safeCents = Math.max(Math.floor(availableCents) - Math.max(owedCents, 0) - held - Math.max(cushion, 0) - float - disputeOwed - providerFee, 0);
  return { known: true, safeCents, availableCents: Math.floor(availableCents), owedCents, heldCents: held, cushionCents: cushion, floatCents: float, disputeOwedCents: disputeOwed, providerFeeCents: providerFee };
}

export async function computeSafePayout(db, availableCents, now = new Date(), env = null) {
  const [owed, cushion, held, salesTaxCents, disputeOwed, providerFee] = await Promise.all([owedToBuildersCents(db), cushionCents(db, now), heldSharesCents(db), salesTaxNotYetDueCents(db, now), disputePutBacksOwedCents(db), providerFeesReservedCents(db, now)]);
  return { ...safePayoutCents({ availableCents, owedCents: owed, cushionCents: cushion, heldCents: held, floatCents: tabFloatCents(env), disputeOwedCents: disputeOwed, providerFeeCents: providerFee }), salesTaxCents };
}
