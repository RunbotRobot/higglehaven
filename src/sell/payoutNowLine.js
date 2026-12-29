// #5910 (leaf 7): what the Payouts screen says about taking a payout now, for the payment provider's charge, from GET /api/sellers/me/payout-now.
// Pure, so it is tested without the page. The charge is the provider's and is named as theirs, in dollars, before anything is confirmed.
//   { closed: true }                                    -> null: nothing at all (the switch is off)
//   { available: false, reason }                        -> the server's own sentence, or null when there is none
//   { available: true, balanceCents, chargeCents, sendCents[, heldNote] } -> { text, confirmMessage, confirmLabel }
const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

export function payoutNowView(quote) {
  if (!quote || typeof quote !== 'object' || quote.closed) return null;
  if (!quote.available) {
    return typeof quote.reason === 'string' && quote.reason.trim() ? { text: quote.reason.trim(), action: false } : null;
  }
  const { balanceCents, chargeCents, sendCents } = quote;
  if (![balanceCents, chargeCents, sendCents].every((n) => Number.isInteger(n) && n >= 0)) return null;
  // #6011: when part of the balance stays where it is (the server's `heldNote` says how much and why, in its own words), `balanceCents` is only
  // the part that can be paid out now, so it is never called "your balance".
  const heldNote = typeof quote.heldNote === 'string' && quote.heldNote.trim() ? quote.heldNote.trim() : '';
  return {
    action: true,
    text: heldNote
      ? `${heldNote} You can take a payout now: the payment provider charges ${dollars(chargeCents)} to send it, so ${dollars(sendCents)} is sent.`
      : `Your balance is ${dollars(balanceCents)}. You can take a payout now: the payment provider charges ${dollars(chargeCents)} to send it, so ${dollars(sendCents)} is sent.`,
    confirmMessage: heldNote
      ? `The payment provider charges ${dollars(chargeCents)} for this payout. ${dollars(sendCents)} is sent to your bank, out of the ${dollars(balanceCents)} of your balance that can be paid out now.`
      : `The payment provider charges ${dollars(chargeCents)} for this payout. ${dollars(sendCents)} is sent to your bank, out of your balance of ${dollars(balanceCents)}.`,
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

// What the top of the Payouts screen says a seller is owed, from GET /api/sellers/me/payouts: { total, parts, byRule }.
// Before the payout rule, the figures are worked out from the orders (what can be cashed out, what is held until delivery). With the rule on
// (`payoutRule` in the answer) and a payout account to ask about, the money is in the seller's own balance with the payment provider until a
// payout sends it, so the balance is what is owed: the whole of it, and how much of it is still clearing when some is. `byRule` also tells
// the screen to draw no Cash out. When the balance could not be read, that is said, and no figure is guessed. `format` is the page's own
// way of writing money and `nextEligible` the date a held order is released, already as text.
export function owedView(payouts, { hasAccount = false, format = dollars, nextEligible = '' } = {}) {
  const rule = payouts && typeof payouts.payoutRule === 'object' ? payouts.payoutRule : null;
  if (rule && hasAccount) {
    const balance = rule.balance;
    if (!balance || !Number.isInteger(balance.availableCents) || !Number.isInteger(balance.pendingCents)) {
      return { byRule: true, total: '', parts: ['We could not read your balance just now. Close Payouts and open it again in a moment.'] };
    }
    const parts = balance.pendingCents > 0
      ? [`Ready to be paid out: ${format(balance.availableCents)}`, `Still clearing: ${format(balance.pendingCents)}`]
      : [];
    return { byRule: true, total: `${format(balance.availableCents + balance.pendingCents)} owed to you so far`, parts };
  }
  const available = Number(payouts?.availableCents) || 0;
  const held = Number(payouts?.heldCents) || 0;
  const parts = [`Available to cash out: ${format(available)}`];
  if (held > 0) parts.push(`Held: ${format(held)}`);
  if (nextEligible) parts.push(`Next eligible: ${nextEligible}`);
  return { byRule: false, total: `${format(available + held)} owed to you so far`, parts };
}
