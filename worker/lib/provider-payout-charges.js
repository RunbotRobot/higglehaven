// #5910 (leaf 1): what the payment provider charges the platform for sending a payout to a connected account, and the balance at which
// higglehaven's own share on that money pays for it. Pure arithmetic; no money moves and nothing reads this yet (the payout job, the
// paid "take it now" payout and builder redemption read it in later leaves, behind SELLER_PAYOUT_SCHEDULE_ENABLED, which is off).
//
// The provider's published charges for a marketplace that sets its own prices (https://stripe.com/connect/pricing, read 2026-12-28):
//   * $2 for each connected account in each month a payout is sent to it;
//   * $0.25 plus 0.25% of the payout, for each payout.
// Whether they apply to accounts made through the v2 Accounts API exactly so, and to automatic payouts, is not stated on the page: the
// first month's bill (January 2027) decides, and these four constants are the one place to correct (#5910).
//
// higglehaven's share of a sale is 1% of the bank price (the 3% is three equal shares: builder, higglehaven, processing), and a seller
// is sent 97% of it, so on a seller's balance B the share earned is B x 1 / 97 (owner, 2026-12-26, #5795). A builder's share is also
// 1%, so the same function stands for a builder redemption.
export const PROVIDER_ACTIVE_ACCOUNT_CENTS = 200;
export const PROVIDER_PAYOUT_FIXED_CENTS = 25;
export const PROVIDER_PAYOUT_PERCENT_BP = 25; // 0.25%, in basis points
export const PLATFORM_SHARE_BP = 100; // 1% of the bank price
export const SELLER_KEEPS_BP = 9700; // 97% of the bank price

const whole = (value) => Number.isInteger(value) && value > 0;

// The provider's charge, in cents, for one payout of `amountCents`. `firstThisMonth` is true when no payout has yet been sent to this
// account in the month (the $2 is charged once a month); rounded up, never down, so the figure shown is never less than the bill.
export function providerPayoutChargeCents(amountCents, { firstThisMonth = true } = {}) {
  if (!whole(amountCents)) return 0;
  const percent = Math.ceil((amountCents * PROVIDER_PAYOUT_PERCENT_BP) / 10000);
  return (firstThisMonth ? PROVIDER_ACTIVE_ACCOUNT_CENTS : 0) + PROVIDER_PAYOUT_FIXED_CENTS + percent;
}

// What higglehaven has earned on a balance of `balanceCents`, in cents (rounded down).
export function platformShareOnBalanceCents(balanceCents) {
  if (!whole(balanceCents)) return 0;
  return Math.floor((balanceCents * PLATFORM_SHARE_BP) / SELLER_KEEPS_BP);
}

// The smallest balance, in cents, for which the first payout of a month costs the platform no more than it earned on that money:
//   B x SHARE / KEEPS  >=  ACTIVE + FIXED + B x PERCENT / 10000
// solved in whole numbers, then nudged up until the rounded figures the screen shows (the charge rounded up, the share rounded down) agree
// with it, so the floor is exactly the first balance for which payoutNetCostCents is not positive. About $288 at the rates above. The one
// definition: the server and the screen both read it.
export function payoutFloorCents() {
  const fixed = PROVIDER_ACTIVE_ACCOUNT_CENTS + PROVIDER_PAYOUT_FIXED_CENTS;
  const room = PLATFORM_SHARE_BP * 10000 - SELLER_KEEPS_BP * PROVIDER_PAYOUT_PERCENT_BP; // per cent of balance, scaled
  if (room <= 0) return Infinity; // the share could never pay for the percentage: there is no free payout
  let floor = Math.ceil((fixed * SELLER_KEEPS_BP * 10000) / room);
  while (payoutNetCostCents(floor) > 0) floor += 1; // rounding, a few cents at most
  return floor;
}

// The platform's cost less what it earned, in cents (positive = the platform loses), for one payout of the whole balance.
export function payoutNetCostCents(balanceCents, { firstThisMonth = true } = {}) {
  return providerPayoutChargeCents(balanceCents, { firstThisMonth }) - platformShareOnBalanceCents(balanceCents);
}
