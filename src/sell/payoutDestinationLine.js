// #5913: the one line on the Payouts screen that says where payouts go, from what the server read from the provider just now
// (`payoutDestination` of GET /api/sellers/me/payouts). Pure, so it is tested without the page. Nothing here is stored.
//   { state: 'set', kind: 'bank_account', bankName, last4 } -> "Payouts go to Chase ending 1234"
//   { state: 'none' }                                       -> says there is no bank account on file, with the way forward
//   anything else (absent: the provider could not say)      -> null: no line, never an error
export function payoutDestinationText(destination) {
  if (!destination || typeof destination !== 'object') return null;
  if (destination.state === 'none') return 'No bank account is on file for your payouts yet.';
  if (destination.state !== 'set' || typeof destination.last4 !== 'string' || !/^\d{4}$/.test(destination.last4)) return null;
  if (destination.kind === 'card') return `Payouts go to your debit card ending ${destination.last4}`;
  const name = typeof destination.bankName === 'string' ? destination.bankName.trim() : '';
  return name ? `Payouts go to ${name} ending ${destination.last4}` : `Payouts go to your bank account ending ${destination.last4}`;
}
