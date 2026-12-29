// #5924 (leaf 2, #5991): a seller spending their earnings on higglehaven. This file is what a seller can spend and the consent that the
// provider's account debit needs; the payment itself is worker/lib/earnings-checkout.js.
//
// Behind SELLER_SPEND_EARNINGS_ENABLED (off unless the variable is the string "true"). Switching it on is the owner's.
//
// The money is the seller's own, in dollars, in their own balance at the payment provider; nothing is held on the platform and it never
// becomes higgles. What may be spent is what a payout could send and never more, so money that could not leave as a payout cannot leave
// as a purchase either:
//   - the available balance, read from the provider now;
//   - through the payout guard of #5921 (payoutSendable: card sales inside the dispute window are held back, a new seller is capped;
//     the whole balance while DISPUTE_COST_TO_SELLER_ENABLED is off, exactly as for a payout);
//   - for a new seller, the cap counts what was already spent from earnings in the last day, so several carts cannot take out more than
//     one payout could (a payout's cap is per run, and the free payout runs once a month);
//   - less any dispute fee the seller still owes higglehaven (seller_debts, state open);
//   - and at most MAX_SPEND_CENTS in one purchase.
// The refusal sentences are ours; a provider's words never reach a person.
import { HttpError, ERROR_CODES, json } from './http.js';
import { stripeConfigured } from '../index.js';
import { readAvailableCents } from './seller-payout-job.js';
import { payoutSendable, NEW_SELLER_PAYOUT_CAP_CENTS } from './payout-dispute-guard.js';
import { EARNINGS_CONSENT_VERSION } from '../../shared/spend-earnings-copy.js';

// The number of the wording a seller agrees to before their balance is debited. It is defined beside the words themselves
// (shared/spend-earnings-copy.js), so the page and the server read one number; when the words change it goes up and a consent to an
// older wording is asked for again.
export const SPEND_EARNINGS_CONSENT_VERSION = EARNINGS_CONSENT_VERSION;
// The most one purchase takes from earnings. The provider's own limit on one debit is 100,000 USD; this is ours, far under it.
export const MAX_SPEND_CENTS = 100000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function sellerSpendEarningsEnabled(env) {
  return env.SELLER_SPEND_EARNINGS_ENABLED === 'true';
}

// Pure. What may be spent out of a payout guard's answer.
//   guard: { sendableCents, newSeller } from payoutSendable; owedCents: open dispute fees; spentTodayCents: earnings spent in the last day.
export function spendableAfterRules({ guard, owedCents = 0, spentTodayCents = 0 }) {
  const whole = (value) => Math.max(Math.floor(Number(value) || 0), 0);
  let cents = whole(guard?.sendableCents);
  if (guard?.newSeller) cents = Math.min(cents, Math.max(NEW_SELLER_PAYOUT_CAP_CENTS - whole(spentTodayCents), 0));
  cents = Math.max(cents - whole(owedCents), 0);
  return Math.min(cents, MAX_SPEND_CENTS);
}

// The consent on record for this account, or null. A consent to an older wording does not count.
export async function spendConsentFor(db, userId) {
  const row = await db.prepare('SELECT consented_at, wording_version FROM seller_spend_consents WHERE user_id = ?').bind(userId).first();
  return row && row.wording_version === SPEND_EARNINGS_CONSENT_VERSION ? { consentedAt: row.consented_at, version: row.wording_version } : null;
}

// What this seller can spend right now, or why nothing. Reads the balance from the provider (one request).
// Answers { available: false, reason } or { available: true, balanceCents, spendableCents, accountId }.
export async function spendableFor(env, db, seller, now = Date.now()) {
  if (!sellerSpendEarningsEnabled(env) || !stripeConfigured(env)) return { available: false, reason: 'Paying from earnings is not open yet.' };
  if (!seller?.stripe_account_id || seller.stripe_onboarding_status !== 'complete') return { available: false, reason: 'Finish setting up payouts first. Your earnings can be spent once they are.' };
  const closed = await db.prepare('SELECT 1 AS x FROM closed_sellers WHERE seller_id = ?').bind(seller.seller_id).first();
  const suspended = await db.prepare('SELECT 1 AS x FROM account_suspensions WHERE user_id = ? AND lifted_at IS NULL AND escalated_at IS NULL').bind(seller.user_id).first();
  if (closed || suspended) return { available: false, reason: 'Paying from earnings is paused for this account.' };
  const balanceCents = await readAvailableCents(env, seller.stripe_account_id);
  if (balanceCents === null) return { available: false, reason: 'We could not read your earnings just now. Try again in a moment.' };
  const guard = await payoutSendable(env, db, seller.seller_id, balanceCents, now);
  const owed = await db.prepare(`SELECT COALESCE(SUM(fee_cents - collected_cents), 0) AS cents FROM seller_debts WHERE seller_id = ? AND state = 'open'`).bind(seller.seller_id).first();
  const spent = guard.newSeller
    ? await db.prepare(`SELECT COALESCE(SUM(total_cents), 0) AS cents FROM basket_orders WHERE user_id = ? AND earnings_account_id IS NOT NULL AND status = 'paid' AND paid_at >= ?`)
      .bind(seller.user_id, new Date(now - DAY_MS).toISOString()).first()
    : null;
  const spendableCents = spendableAfterRules({ guard, owedCents: owed?.cents ?? 0, spentTodayCents: spent?.cents ?? 0 });
  return { available: true, balanceCents: Math.max(balanceCents, 0), spendableCents, accountId: seller.stripe_account_id };
}

// Records that this account agrees to its balance being debited for its purchases, with the date. Agreeing again keeps the first date for
// the same wording and takes a new date for a new one.
export async function recordSpendConsent(db, user, seller, version) {
  if (version !== SPEND_EARNINGS_CONSENT_VERSION) throw new HttpError('This wording has changed. Read it again, then agree.', 409, { code: ERROR_CODES.EARNINGS_CONSENT_NEEDED });
  await db.prepare(`
    INSERT INTO seller_spend_consents (user_id, seller_id, stripe_account_id, wording_version) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET seller_id = excluded.seller_id, stripe_account_id = excluded.stripe_account_id,
      wording_version = excluded.wording_version, consented_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE seller_spend_consents.wording_version <> excluded.wording_version
  `).bind(user.user_id, seller.seller_id, seller.stripe_account_id, version).run();
  return spendConsentFor(db, user.user_id);
}

// GET /api/sellers/me/spend-earnings: what can be spent and whether consent is on record. `closed: true` while the switch is off, so the
// page draws nothing at all. POST { agree: true, version }: records consent. The caller has already found the session's seller and
// counted the request against the seller's allowance for provider calls.
export async function handleSpendEarnings(request, env, db, user, seller, input) {
  if (request.method === 'GET') {
    if (!sellerSpendEarningsEnabled(env)) return json({ available: false, closed: true });
    const quote = await spendableFor(env, db, seller);
    const consent = await spendConsentFor(db, user.user_id);
    const consentFields = { consentVersion: SPEND_EARNINGS_CONSENT_VERSION, consentedAt: consent?.consentedAt ?? null };
    return json(quote.available
      ? { available: true, balanceCents: quote.balanceCents, spendableCents: quote.spendableCents, maxCents: MAX_SPEND_CENTS, ...consentFields }
      : { available: false, reason: quote.reason, ...consentFields });
  }
  if (!sellerSpendEarningsEnabled(env)) throw new HttpError('Not found', 404);
  if (input?.agree !== true) throw new HttpError('agree must be true', 400);
  if (!seller?.stripe_account_id || seller.stripe_onboarding_status !== 'complete') throw new HttpError('Finish setting up payouts first. Your earnings can be spent once they are.', 409, { code: ERROR_CODES.EARNINGS_NOT_OFFERED });
  const consent = await recordSpendConsent(db, user, seller, input.version);
  return json({ consentVersion: consent.version, consentedAt: consent.consentedAt });
}
