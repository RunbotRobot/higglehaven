// #5913 (the owner, from their list: a payout arrived in an account they did not expect): where a seller's payouts go, read from the
// payment provider each time the Payouts screen opens and shown as "<bank name> ending 1234".
//
// "Sensitive identity data that only a provider needs goes directly to that provider; the platform never handles it, even in transit":
// only the bank's name and the last four digits are read (the provider already shows both to the account holder), and nothing here is
// stored, logged or cached. The full number is never requested. A refusal or a failure is "unknown" (null): the line is simply left
// off and the rest of the screen works.
import { stripeConfigured, stripeRequest } from '../index.js';

const LAST4 = /^\d{4}$/;

// What one external account of the provider's list says for a person to read, or null if it is not a thing we can name.
function describeExternalAccount(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.last4 !== 'string' || !LAST4.test(entry.last4)) return null;
  if (entry.object === 'bank_account') {
    const name = typeof entry.bank_name === 'string' ? entry.bank_name.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    return { kind: 'bank_account', bankName: name || null, last4: entry.last4 };
  }
  if (entry.object === 'card') return { kind: 'card', bankName: null, last4: entry.last4 }; // a debit card payouts go to
  return null;
}

// -> { state: 'set', kind, bankName, last4 } | { state: 'none' } | null (not asked, or the provider could not say).
// The default for the currency is the one a payout goes to; with none marked, the first bank account, then the first card.
export async function readPayoutDestination(env, accountId) {
  if (!accountId || !stripeConfigured(env)) return null;
  let list;
  try {
    list = await stripeRequest(env, 'GET', `accounts/${encodeURIComponent(accountId)}/external_accounts?limit=10`);
  } catch {
    return null; // unknown: never an error on the screen, and nothing about it is kept
  }
  if (!list || !Array.isArray(list.data)) return null;
  const named = list.data.map(describeExternalAccount).filter(Boolean);
  if (named.length === 0) return list.data.length === 0 ? { state: 'none' } : null;
  const defaultEntry = list.data.find((entry) => entry?.default_for_currency === true && describeExternalAccount(entry));
  const chosen = (defaultEntry && describeExternalAccount(defaultEntry))
    || named.find((entry) => entry.kind === 'bank_account') || named[0];
  return { state: 'set', ...chosen };
}
