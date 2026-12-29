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

// Stripe's USD balance, in cents: what is available, and the pending balance when it is below zero (null when the balance cannot be read:
// no key, Stripe down, no USD balance). #5926: Stripe refuses a Transfer or a payout when the available balance, less whatever a negative
// pending balance owes, does not cover it, so the figure that decides what can leave is `drawableCents`, not the available figure alone.
// A positive pending balance is not yet money and is never added.
async function readUsdBalance(env) {
  if (!env.STRIPE_SECRET_KEY) return null;
  try {
    const balance = await stripeRequest(env, 'GET', 'balance');
    const usd = (balance?.available || []).find((entry) => entry.currency === 'usd');
    if (!usd || !Number.isInteger(usd.amount)) return null;
    const pendingUsd = (balance?.pending || []).filter((entry) => entry?.currency === 'usd').reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0);
    const owedPendingCents = pendingUsd < 0 ? -pendingUsd : 0;
    return { availableCents: usd.amount, owedPendingCents, drawableCents: usd.amount - owedPendingCents };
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
  const [balance, setup] = await Promise.all([readUsdBalance(env), readPayoutSetup(env)]);
  const safe = await computeSafePayout(env.DB, balance ? balance.drawableCents : null, new Date(), env);
  return {
    known: safe.known,
    // #5926: availableCents is what can be drawn: Stripe's available balance less a negative pending balance (shown apart below).
    availableCents: safe.known ? safe.availableCents : null,
    stripeAvailableCents: balance ? balance.availableCents : null,
    owedPendingCents: balance ? balance.owedPendingCents : null, // a negative pending balance at Stripe, as a positive number of cents

    owedToBuildersCents: safe.known ? safe.owedCents : null,
    heldForSellersCents: safe.known ? safe.heldCents : null, // #5272: sellers' shares held until their payout set-up is complete
    cushionCents: safe.known ? safe.cushionCents : null,
    // #5815: kept back so a tab seller's Transfer at the sale does not fail (0 unless tabs are on under the price model).
    tabFloatCents: safe.known ? safe.floatCents : null,
    // #5910: the payment provider's charges for payouts sent this month and last, kept back until the provider has billed them.
    providerFeesCents: safe.known ? safe.providerFeeCents : null,
    // #5636: sales tax collected and not yet due to the state. Inside the balance and not subtracted (it is paid to the state from the
    // bank); shown so a payout that carries it is seen for what it is. Read from the orders, so it is known even when the balance is not.
    salesTaxNotYetDueCents: safe.salesTaxCents,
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
    owedPendingCents: overview.owedPendingCents,
    owedToBuildersCents: overview.owedToBuildersCents,
    heldForSellersCents: overview.heldForSellersCents,
    cushionCents: overview.cushionCents,
    tabFloatCents: overview.tabFloatCents,
    providerFeesCents: overview.providerFeesCents,
    bankLast4: overview.bankLast4,
    status: payout?.status ?? null,
    arrivalDate: payout?.arrival_date ?? null,
  }).run();
  return json({ paidOutCents: expectedCents, payoutId: payout?.id ?? null, status: payout?.status ?? null, arrivalDate: payout?.arrival_date ?? null });
}

// #5098 slice 4: the automatic weekly sweep, BUILT SWITCHED OFF. It does nothing unless the Worker variable AUTO_PAYOUTS_ENABLED is the
// string "true", and nobody sets that but the owner ("Switching on a path that charges or pays real money is the owner's tap"). It runs
// from scheduled()'s once-a-day cron and acts only on a Monday (UTC), and pays the same safe figure as the owner's button, never more:
// it is skipped, with a log line and no payout, when the switch is off, the balance cannot be read, Stripe is not on Manual payouts (an
// automatic Stripe schedule would race it), or the safe figure is under the minimum. A payout is one `platform_payout_auto` row in the
// admin log (no admin user: the server did it), with the same detail as the button's row. Stripe's idempotency key carries the date, the
// balance and the amount, so a retried run on the same Monday pays once.
export const AUTO_PAYOUT_MINIMUM_CENTS = 10000;
export const AUTO_PAYOUT_WEEKDAY_UTC = 1; // Monday

// A skipped or failed Monday leaves one admin-log row so the owner can see a missed week instead of learning of it from money that did not
// arrive (second read of #5148). Only the outcomes that need a look are recorded: balance unknown, Stripe not on Manual, and a thrown
// error. "Off", "not a Monday" and "under the minimum" are normal and write nothing. The row is best effort: if the log write itself fails
// it is logged and never hides the real outcome.
async function recordAutomaticPayoutProblem(env, actionType, detail) {
  try {
    await adminActionLogStatement(env.DB, null, actionType, 'stripe_payout', null, detail).run();
  } catch (error) {
    console.error('automatic payout problem could not be written to the admin log', error);
  }
}

export async function runAutomaticPayout(env, now = new Date()) {
  if (env.AUTO_PAYOUTS_ENABLED !== 'true') return { status: 'off' };
  if (now.getUTCDay() !== AUTO_PAYOUT_WEEKDAY_UTC) return { status: 'not_payout_day' };
  const day = now.toISOString().slice(0, 10);
  try {
    const overview = await loadOverview(env);
    if (!overview.known) {
      console.log('automatic payout skipped: Stripe balance could not be read');
      await recordAutomaticPayoutProblem(env, 'platform_payout_auto_skipped', { day, reason: 'balance_unknown' });
      return { status: 'unknown' };
    }
    if (!overview.scheduleIsManual) {
      console.log('automatic payout skipped: Stripe is not set to Manual payouts');
      await recordAutomaticPayoutProblem(env, 'platform_payout_auto_skipped', { day, reason: 'not_manual', scheduleInterval: overview.scheduleInterval });
      return { status: 'not_manual' };
    }
    if (overview.safeCents < AUTO_PAYOUT_MINIMUM_CENTS) { console.log('automatic payout skipped: the safe amount is under the minimum'); return { status: 'below_minimum', safeCents: overview.safeCents }; }
    const amount = overview.safeCents;
    const payout = await stripeRequest(env, 'POST', 'payouts', {
      amount,
      currency: 'usd',
      description: 'higglehaven earnings to the company bank (weekly)',
      metadata: { initiatedBy: 'automatic', source: 'auto-payout' },
    }, `platform-payout-auto-${day}-${overview.availableCents}-${amount}`);
    await adminActionLogStatement(env.DB, null, 'platform_payout_auto', 'stripe_payout', payout?.id ?? null, {
      amountCents: amount,
      availableCents: overview.availableCents,
      owedPendingCents: overview.owedPendingCents, // #5926: the same detail as the button's row
      owedToBuildersCents: overview.owedToBuildersCents,
      heldForSellersCents: overview.heldForSellersCents,
      cushionCents: overview.cushionCents,
      tabFloatCents: overview.tabFloatCents,
      bankLast4: overview.bankLast4,
      status: payout?.status ?? null,
      arrivalDate: payout?.arrival_date ?? null,
    }).run();
    return { status: 'paid', paidOutCents: amount, payoutId: payout?.id ?? null };
  } catch (error) {
    await recordAutomaticPayoutProblem(env, 'platform_payout_auto_failed', { day, message: String(error?.message || error).slice(0, 300) });
    throw error; // scheduled() logs it too
  }
}
