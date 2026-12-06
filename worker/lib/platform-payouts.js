// #5098 slice 2: the owner's own tap to move the platform's earnings to the company bank.
//
//   GET  /api/payouts         what could be paid out now (a full admin or a look-only admin may read it)
//   POST /api/payouts         pay it out, for a full admin, naming the amount they confirmed
//
// The amount is never typed: it is the safe figure of worker/lib/payout-safe-amount.js (Stripe's available USD balance, minus every
// higgle still owed to a builder, minus a cushion for refunds and disputes). The POST carries the figure the admin saw
// (`expectedCents`) and is refused with 409 if it has moved, so a sum the owner did not look at never leaves ("Money that goes back
// ... is sent by the owner's own tap", #4376). Each payout is written to the admin log. Nothing here runs on a schedule: the
// automatic sweep is a later slice, behind its own off switch. If Stripe's balance cannot be read, nothing pays out.
import { json, HttpError } from './http.js';
import { checkRateLimit } from './rate-limit.js';
import { readJson } from './validation.js';
import { requireAdmin, requireAdminOrViewer } from './auth.js';
import { adminActionLogStatement } from './admin-log.js';
import { computeSafePayout } from './payout-safe-amount.js';
import { stripeRequest } from '../index.js';

const PLATFORM_PAYOUT_RATE_LIMIT_MAX = 10;

// Stripe's available USD balance in cents, or null when it cannot be read (no key, Stripe down, no USD balance).
async function readAvailableUsdCents(env) {
  if (!env.STRIPE_SECRET_KEY) return null;
  try {
    const balance = await stripeRequest(env, 'GET', 'balance');
    const usd = (balance?.available || []).find((entry) => entry.currency === 'usd');
    return usd && Number.isInteger(usd.amount) ? usd.amount : null;
  } catch {
    return null;
  }
}

// The platform account's own payout schedule and bank. Both are best effort: a failed read is "unknown", never a refusal to look.
async function readPayoutSetup(env) {
  const setup = { scheduleInterval: null, bankLast4: null };
  if (!env.STRIPE_SECRET_KEY) return setup;
  try {
    const account = await stripeRequest(env, 'GET', 'account');
    setup.scheduleInterval = account?.settings?.payouts?.schedule?.interval || null;
  } catch { /* unknown */ }
  try {
    const banks = await stripeRequest(env, 'GET', 'account/external_accounts?object=bank_account&limit=1');
    setup.bankLast4 = banks?.data?.[0]?.last4 || null;
  } catch { /* unknown */ }
  return setup;
}

async function loadOverview(env) {
  const [availableCents, setup] = await Promise.all([readAvailableUsdCents(env), readPayoutSetup(env)]);
  const safe = await computeSafePayout(env.DB, availableCents);
  return {
    known: safe.known,
    availableCents: safe.known ? safe.availableCents : null,
    owedToBuildersCents: safe.known ? safe.owedCents : null,
    cushionCents: safe.known ? safe.cushionCents : null,
    safeCents: safe.safeCents,
    // Stripe pays the balance out on its own when this is anything but "manual"; the panel says so, because an owner payout on top of
    // an automatic one would race it.
    scheduleInterval: setup.scheduleInterval,
    scheduleIsManual: setup.scheduleInterval === 'manual',
    bankLast4: setup.bankLast4,
  };
}

export async function handlePlatformPayouts(request, env) {
  const db = env.DB;
  if (request.method === 'GET') {
    await requireAdminOrViewer(request, db);
    return json({ payout: await loadOverview(env) });
  }
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);

  const admin = await requireAdmin(request, db);
  await checkRateLimit(db, `platform-payout:${admin.user_id}`, PLATFORM_PAYOUT_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const { expectedCents } = input;
  if (!Number.isInteger(expectedCents) || expectedCents <= 0) {
    throw new HttpError('expectedCents is required: the amount the admin confirmed.', 400);
  }
  const overview = await loadOverview(env);
  if (!overview.known) throw new HttpError('Stripe\'s balance could not be read, so nothing can be paid out right now.', 503);
  if (overview.safeCents !== expectedCents) {
    throw new HttpError('The amount that is safe to pay out changed since you looked at it. Look at the new figure, then confirm again.', 409);
  }
  // Stripe replays the same payout for the same key, so a double tap pays once; once it has paid, the balance (and so the key) moves.
  const idempotencyKey = `platform-payout-${overview.availableCents}-${expectedCents}`;
  const payout = await stripeRequest(env, 'POST', 'payouts', {
    amount: expectedCents,
    currency: 'usd',
    description: 'higglehaven earnings to the company bank',
    metadata: { initiatedBy: admin.user_id, source: 'admin-payout' },
  }, idempotencyKey);
  await adminActionLogStatement(db, admin.user_id, 'platform_payout', 'stripe_payout', payout?.id ?? null, {
    amountCents: expectedCents,
    availableCents: overview.availableCents,
    owedToBuildersCents: overview.owedToBuildersCents,
    cushionCents: overview.cushionCents,
    bankLast4: overview.bankLast4,
    status: payout?.status ?? null,
    arrivalDate: payout?.arrival_date ?? null,
  }).run();
  return json({ paidOutCents: expectedCents, payoutId: payout?.id ?? null, status: payout?.status ?? null, arrivalDate: payout?.arrival_date ?? null });
}
