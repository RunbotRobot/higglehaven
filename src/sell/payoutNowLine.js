// #5910 (leaf 7): what the Payouts screen says about taking a payout now, for the payment provider's charge, from GET /api/sellers/me/payout-now.
// Pure, so it is tested without the page. The charge is the provider's and is named as theirs, in dollars, before anything is confirmed.
//   { closed: true }                                    -> null: nothing at all (the switch is off)
//   { available: false, reason }                        -> the server's own sentence, or null when there is none
//   { available: true, balanceCents, chargeCents, sendCents } -> { text, confirmMessage, confirmLabel }
const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

export function payoutNowView(quote) {
  if (!quote || typeof quote !== 'object' || quote.closed) return null;
  if (!quote.available) {
    return typeof quote.reason === 'string' && quote.reason.trim() ? { text: quote.reason.trim(), action: false } : null;
  }
  const { balanceCents, chargeCents, sendCents } = quote;
  if (![balanceCents, chargeCents, sendCents].every((n) => Number.isInteger(n) && n >= 0)) return null;
  return {
    action: true,
    text: `Your balance is ${dollars(balanceCents)}. You can take a payout now: the payment provider charges ${dollars(chargeCents)} to send it, so ${dollars(sendCents)} is sent.`,
    confirmMessage: `The payment provider charges ${dollars(chargeCents)} for this payout. ${dollars(sendCents)} is sent to your bank, out of your balance of ${dollars(balanceCents)}.`,
    confirmLabel: `Take ${dollars(sendCents)} now`,
    chargeCents,
  };
}

// The rule, in dollars, for a seller who has not been paid yet or has not looked: one free payout a month once the balance reaches the floor; sooner, or a
// second one in a month, the payment provider's charge, named as theirs and shown before anything is confirmed. null while the switch is off or the server
// sent no floor (the figure is the server's: never a second copy here).
export function payoutRuleLine(quote) {
  if (!quote || typeof quote !== 'object' || quote.closed || !Number.isInteger(quote.floorCents) || quote.floorCents <= 0) return null;
  return `Your balance is paid out once a month, free, when it reaches ${dollars(quote.floorCents)}. To be paid sooner, or more than once a month, you pay the payment provider's charge for sending it, and you see it in dollars before you confirm.`;
}
