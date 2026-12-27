// #5135 (tab leaf 4, first half): the saved card for a tab. A person who wants to buy under the card minimum on a tab first says, in plain words,
// that they agree (the client sends agreed: true after showing the sentence); the Worker then makes (once) a Stripe Customer for the account and
// a SetupIntent on it with usage off_session, and hands the browser the client secret. The browser confirms it with Stripe directly, so no card
// data passes through the Worker ("Sensitive identity data that only a provider needs goes directly to that provider"). Recording the confirmed
// payment method is the second half. Everything here answers only while the Worker variable TAB_PURCHASES_ENABLED is "true" (off), and the route
// sits behind the adult gate like every route outside the sign-in allow-list.
import { json, HttpError } from './http.js';
import { requireCurrentUser } from './auth.js';
import { adminActionLogStatement } from './admin-log.js';
import { checkRateLimit } from './rate-limit.js';
import { readJson, stringValue } from './validation.js';
import { stripeConfigured, stripeRequest } from '../index.js';
import { tabPurchasesEnabled } from './tab-state.js';
import { bankPriceModelEnabled } from './bank-price-amounts.js'; // #5814
import { claimCardFingerprint } from './stripe.js';

// #5814: what a person reads when the card they tried to save for a tab is already another account's.
export const TAB_CARD_IN_USE_MESSAGE = 'This card is already in use on another account, so it cannot be saved for a tab here. Nothing was charged. Save a different card.';

const TAB_CARD_RATE_LIMIT_MAX = 20;

// The account's Stripe Customer id, made on first use. Only the account's internal id goes to Stripe (as metadata, the way the card check's SetupIntent
// already does): no email, no name. The idempotency key and the INSERT OR IGNORE plus re-read make two simultaneous first calls end on one Customer.
export async function getOrCreateTabCustomer(db, env, userId) {
  const existing = await db.prepare('SELECT stripe_customer_id FROM tab_cards WHERE user_id = ?').bind(userId).first();
  if (existing) return existing.stripe_customer_id;
  const customer = await stripeRequest(env, 'POST', 'customers', { metadata: { userId, purpose: 'tab' } }, `tab-customer-${userId}`);
  if (!customer?.id) throw new HttpError('Could not set up a saved card right now.', 503);
  await db.prepare('INSERT OR IGNORE INTO tab_cards (user_id, stripe_customer_id) VALUES (?, ?)').bind(userId, customer.id).run();
  const row = await db.prepare('SELECT stripe_customer_id FROM tab_cards WHERE user_id = ?').bind(userId).first();
  if (!row) throw new HttpError('Could not set up a saved card right now.', 503); // the insert was ignored (the Customer id is already on another account): never reached with real Stripe ids
  return row.stripe_customer_id;
}

// POST /api/tab/card-setup { agreed: true } -> { clientSecret, publishableKey } (or { simulated: true } where Stripe is not configured, as the card check does).
async function handleTabCardSetup(request, env, db) {
  const user = await requireCurrentUser(request, db);
  if (!tabPurchasesEnabled(env)) return json({ error: 'Not found' }, 404);
  await checkRateLimit(db, `tab-card-setup:${user.user_id}`, TAB_CARD_RATE_LIMIT_MAX);
  const input = await readJson(request);
  if (input.agreed !== true) throw new HttpError('Say you agree before saving a card for a tab.', 400);
  if (!stripeConfigured(env)) return json({ clientSecret: null, publishableKey: null, simulated: true });
  const customerId = await getOrCreateTabCustomer(db, env, user.user_id);
  await db.prepare("UPDATE tab_cards SET agreed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?").bind(user.user_id).run();
  const setupIntent = await stripeRequest(env, 'POST', 'setup_intents', {
    customer: customerId,
    usage: 'off_session',
    'payment_method_types[]': 'card',
    metadata: { userId: user.user_id, purpose: 'tab' },
  });
  return json({ clientSecret: setupIntent.client_secret, publishableKey: env.STRIPE_PUBLISHABLE_KEY });
}

// POST /api/tab/card-confirm { setupIntentId } -> { card: { brand, last4 } }. The browser has confirmed the SetupIntent with Stripe; this reads it back
// from Stripe (never trusting an id or a card the caller sends) and keeps the payment method only if the SetupIntent is this account's own tab set-up, on
// this account's own Customer, and succeeded. Only Stripe's ids, the brand and the last four are stored. Same shape as the sign-up card check's confirm
// (worker/lib/stripe.js handleConfirmCard, #1072), for the same reason: derive the payment method from a resource already known to belong to the caller.
async function handleTabCardConfirm(request, env, db) {
  const user = await requireCurrentUser(request, db);
  if (!tabPurchasesEnabled(env)) return json({ error: 'Not found' }, 404);
  await checkRateLimit(db, `tab-card-confirm:${user.user_id}`, TAB_CARD_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const setupIntentId = stringValue(input.setupIntentId, 'setupIntentId');
  if (!stripeConfigured(env)) return json({ card: null, simulated: true });
  const saved = await db.prepare('SELECT stripe_customer_id, payment_method_id FROM tab_cards WHERE user_id = ? AND agreed_at IS NOT NULL').bind(user.user_id).first();
  if (!saved) throw new HttpError('Start saving a card first.', 400);
  const setupIntent = await stripeRequest(env, 'GET', `setup_intents/${encodeURIComponent(setupIntentId)}`);
  if (setupIntent.metadata?.userId !== user.user_id || setupIntent.metadata?.purpose !== 'tab' || setupIntent.customer !== saved.stripe_customer_id) {
    throw new HttpError('This card set-up does not belong to your account.', 403);
  }
  if (setupIntent.status !== 'succeeded' || typeof setupIntent.payment_method !== 'string') {
    throw new HttpError('The card was not saved yet. Try again.', 400);
  }
  const paymentMethod = await stripeRequest(env, 'GET', `payment_methods/${encodeURIComponent(setupIntent.payment_method)}`);
  if (paymentMethod.type !== 'card' || paymentMethod.customer !== saved.stripe_customer_id || !paymentMethod.card?.last4) {
    throw new HttpError('The card was not saved yet. Try again.', 400);
  }
  // #5814: under the price model a tab's seller is paid at the sale, before the shopper's money is collected, so what one person can leave
  // unpaid has to stay what one tab can hold. One card is therefore one account's tab: the card's fingerprint is claimed in the table the
  // adult check at sign-up claims a credit card in (`card_fingerprints`, one account for good), which also covers an account that came in
  // by government ID and never claimed a card. A card already another account's is refused in our words and taken off this account's
  // Customer at Stripe, so nothing is left saved there that the app does not show. A card Stripe gives no fingerprint for is let through
  // (it always gives one for a card; the check must not fail a person for our lack of an answer) and logged.
  if (bankPriceModelEnabled(env)) {
    const fingerprint = typeof paymentMethod.card.fingerprint === 'string' && paymentMethod.card.fingerprint ? paymentMethod.card.fingerprint : null;
    if (!fingerprint) console.error('tab card: Stripe gave no fingerprint for a card, saved without the claim', user.user_id);
    if (fingerprint && await claimCardFingerprint(db, fingerprint, user.user_id)) {
      try {
        await stripeRequest(env, 'POST', `payment_methods/${encodeURIComponent(paymentMethod.id)}/detach`);
      } catch (error) {
        console.error('tab card: could not detach a refused payment method at Stripe', paymentMethod.id, error);
        await adminActionLogStatement(db, null, 'tab_payment_method_detach_failed', 'stripe_payment_method', paymentMethod.id, { paymentMethodId: paymentMethod.id })
          .run().catch((logError) => console.error('tab card: could not log the payment method left at Stripe', paymentMethod.id, logError));
      }
      throw new HttpError(TAB_CARD_IN_USE_MESSAGE, 409);
    }
  }
  const brand = String(paymentMethod.card.brand || '').slice(0, 20) || null;
  const last4 = String(paymentMethod.card.last4);
  await db.prepare("UPDATE tab_cards SET payment_method_id = ?, card_brand = ?, card_last4 = ?, confirmed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?")
    .bind(paymentMethod.id, brand, last4, user.user_id).run();
  // A replaced card is detached at Stripe so the account never holds a card there that the app no longer shows (second read of #5213). Best effort and
  // never silent: the new card is already saved, so a failure here leaves one admin-log row naming the old payment method id to remove by hand.
  if (saved.payment_method_id && saved.payment_method_id !== paymentMethod.id) {
    try {
      await stripeRequest(env, 'POST', `payment_methods/${encodeURIComponent(saved.payment_method_id)}/detach`);
    } catch (error) {
      console.error('tab card: could not detach the replaced payment method at Stripe', saved.payment_method_id, error);
      await adminActionLogStatement(db, null, 'tab_payment_method_detach_failed', 'stripe_payment_method', saved.payment_method_id, { paymentMethodId: saved.payment_method_id })
        .run().catch((logError) => console.error('tab card: could not log the payment method left at Stripe', saved.payment_method_id, logError));
    }
  }
  return json({ card: { brand, last4 } });
}

// GET /api/tab/card -> { card: { brand, last4 } | null }: the card the account has saved for a tab, for showing it back to its owner.
async function handleTabCardRead(request, env, db) {
  const user = await requireCurrentUser(request, db);
  if (!tabPurchasesEnabled(env)) return json({ error: 'Not found' }, 404);
  const row = await db.prepare('SELECT card_brand, card_last4 FROM tab_cards WHERE user_id = ? AND payment_method_id IS NOT NULL').bind(user.user_id).first();
  return json({ card: row ? { brand: row.card_brand, last4: row.card_last4 } : null });
}

export async function handleTab(request, env, db, route) {
  if (request.method === 'POST' && route.length === 2 && route[1] === 'card-setup') return handleTabCardSetup(request, env, db);
  if (request.method === 'POST' && route.length === 2 && route[1] === 'card-confirm') return handleTabCardConfirm(request, env, db);
  if (request.method === 'GET' && route.length === 2 && route[1] === 'card') return handleTabCardRead(request, env, db);
  return json({ error: 'Not found' }, 404);
}
