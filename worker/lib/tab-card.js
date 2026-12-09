// #5135 (tab leaf 4, first half): the saved card for a tab. A person who wants to buy under the card minimum on a tab first says, in plain words,
// that they agree (the client sends agreed: true after showing the sentence); the Worker then makes (once) a Stripe Customer for the account and
// a SetupIntent on it with usage off_session, and hands the browser the client secret. The browser confirms it with Stripe directly, so no card
// data passes through the Worker ("Sensitive identity data that only a provider needs goes directly to that provider"). Recording the confirmed
// payment method is the second half. Everything here answers only while the Worker variable TAB_PURCHASES_ENABLED is "true" (off), and the route
// sits behind the adult gate like every route outside the sign-in allow-list.
import { json, HttpError } from './http.js';
import { requireCurrentUser } from './auth.js';
import { checkRateLimit } from './rate-limit.js';
import { readJson } from './validation.js';
import { stripeConfigured, stripeRequest } from '../index.js';
import { tabPurchasesEnabled } from './tab-state.js';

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

export async function handleTab(request, env, db, route) {
  if (request.method === 'POST' && route.length === 2 && route[1] === 'card-setup') return handleTabCardSetup(request, env, db);
  return json({ error: 'Not found' }, 404);
}
