// #5910 (leaf 6): what the payment provider charges the platform for sending a builder the cash for their higgles, and who bears it.
// Same rule as a seller's payout (worker/lib/provider-payout-charges.js, worker/lib/seller-paid-payout.js): a redemption is free to the builder
// only when it is at or above the break-even floor and is the first of the month; otherwise the provider's charge is named as the provider's, shown
// in dollars before the builder confirms, and taken off what is sent (the higgles are debited in full). A builder's share of a sale is 1%, the same
// as higglehaven's own, so the one floor holds for builders.
//
// Behind SELLER_PAYOUT_SCHEDULE_ENABLED (off): while it is off the charge is 0 and a redemption is paid in full at the platform's cost, as before.
import { sellerPayoutScheduleEnabled } from './seller-payout-schedule.js';
import { payoutFloorCents, providerPayoutChargeCents } from './provider-payout-charges.js';
import { payoutMonth } from './seller-payout-job.js';

export const MIN_REDEEMED_SENT_CENTS = 100; // less than a dollar sent is not worth a redemption

// Whether this builder has already redeemed in the current month (a second one is never free).
export async function redeemedThisMonth(db, builderId, now = Date.now()) {
  return !!(await db.prepare(`SELECT 1 AS x FROM higgles_redemptions WHERE builder_id = ? AND substr(created_at, 1, 7) = ? LIMIT 1`).bind(builderId, payoutMonth(now)).first());
}

// What redeeming `amountCents` now costs: `providerCostCents` is the provider's charge to the platform for sending it (whoever bears it), and
// `chargeCents` the part taken off the builder (0 when the redemption is free to them: at or above the floor and the first of the month). Both 0
// while the switch is off or for no amount.
export async function builderRedemptionCosts(env, db, builder, amountCents, now = Date.now()) {
  if (!sellerPayoutScheduleEnabled(env) || !(amountCents > 0)) return { providerCostCents: 0, chargeCents: 0 };
  const month = payoutMonth(now);
  const redeemedThisMonth = await db.prepare(`SELECT 1 AS x FROM higgles_redemptions WHERE builder_id = ? AND substr(created_at, 1, 7) = ? LIMIT 1`).bind(builder.builder_id, month).first();
  // The $2 for the month's first payout to this account is not charged again if a payout already went to it (a redemption, or a seller payout when
  // the same connected account is the seller's too).
  const accountPaid = redeemedThisMonth || (builder.stripe_account_id
    ? await db.prepare(`SELECT 1 AS x FROM seller_payout_runs WHERE stripe_account_id = ? AND month = ? AND state IN ('started', 'sent') LIMIT 1`).bind(builder.stripe_account_id, month).first()
    : null);
  const providerCostCents = providerPayoutChargeCents(amountCents, { firstThisMonth: !accountPaid });
  const free = amountCents >= payoutFloorCents() && !redeemedThisMonth;
  return { providerCostCents, chargeCents: free ? 0 : providerCostCents };
}

// The charge, in cents, for redeeming `amountCents` now (0 when it is free or the switch is off).
export async function builderRedemptionChargeCents(env, db, builder, amountCents, now = Date.now()) {
  return (await builderRedemptionCosts(env, db, builder, amountCents, now)).chargeCents;
}
