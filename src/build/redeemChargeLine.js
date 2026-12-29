// #5910 (leaf 7): what a builder's Redeem screen says about the payment provider's charge for sending the money, from GET /api/builders/me/redeem.
// Pure, so it is tested without the page. The charge is the provider's and is named as theirs, in dollars, before anything is confirmed.
// `redemptionChargeCents` is 0 while the switch is off or when the redemption is free, and then there is nothing to say.
const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

export function redeemChargeView(status) {
  if (!status || typeof status !== 'object' || status.pendingRedemption) return null; // a redemption already claimed was confirmed when it was made
  const { availableCents, redemptionChargeCents: chargeCents } = status;
  if (!Number.isInteger(chargeCents) || chargeCents <= 0 || !Number.isInteger(availableCents) || availableCents <= chargeCents) return null;
  const sendCents = availableCents - chargeCents;
  return {
    chargeCents,
    text: `The payment provider charges ${dollars(chargeCents)} to send this payout, so ${dollars(sendCents)} is sent to your bank.`,
    confirmMessage: `The payment provider charges ${dollars(chargeCents)} for this payout. ${dollars(sendCents)} is sent to your bank, out of ${dollars(availableCents)}.`,
    confirmLabel: `Redeem ${dollars(sendCents)}`,
  };
}
