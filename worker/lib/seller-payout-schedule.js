// #5910 (leaf 3): a seller's connected account is put on a manual payout schedule, so the provider no longer sends it a payout every day there
// is a balance (each payout costs the platform $0.25 + 0.25% and the first one in a month $2, worker/lib/provider-payout-charges.js). Money then
// stays in the seller's own balance until the platform's payout job (a later leaf) pays it out under the owner's rule: one free payout a month
// once higglehaven's share on the balance covers the provider's charge, a paid payout sooner.
//
// Behind SELLER_PAYOUT_SCHEDULE_ENABLED, off unless the variable is the string "true", and the owner's yes to turn on: while it is off nothing here
// is called and every account is on the provider's default. It must not be turned on before the payout job exists (a manual schedule with no job
// pays nobody); that order is on the issue.
//
// The v2 route for a schedule is the Balance Settings API (https://docs.stripe.com/connect/manual-payouts): POST /v1/balance_settings with the
// connected account in the Stripe-Account header and payments[payouts][schedule][interval]=manual. It is best effort: a seller whose schedule
// could not be set is still onboarded (an account on the daily default is paid, only at the platform's cost), and the admin tool that applies it
// to every existing account is the way to fix one that failed.
import { stripeRequest } from '../index.js';

export function sellerPayoutScheduleEnabled(env) {
  return env?.SELLER_PAYOUT_SCHEDULE_ENABLED === 'true';
}

// Sets the account to manual. Returns true when the provider accepted it, false when it did not (the reason goes to the log, never to a person).
// `attempt` makes the idempotency key per attempt (the admin tool passes one): the provider replays a saved result, a refusal included, for 24 hours,
// so a retry under the same key would replay the refusal. Onboarding passes none and keeps the constant key.
export async function setManualPayoutSchedule(env, stripeAccountId, attempt) {
  if (typeof stripeAccountId !== 'string' || !stripeAccountId.startsWith('acct_')) return false;
  try {
    await stripeRequest(
      env, 'POST', 'balance_settings',
      { payments: { payouts: { schedule: { interval: 'manual' } } } },
      attempt ? `payout-schedule-manual:${stripeAccountId}:${attempt}` : `payout-schedule-manual:${stripeAccountId}`, stripeAccountId,
    );
    return true;
  } catch (error) {
    console.error('could not set the manual payout schedule', stripeAccountId, error?.message);
    return false;
  }
}
