// #5150 (leaf 4): the adult gate, on the server. higglehaven is for adults, and the owner's rule (2026-12-08, a requirement on
// the operator, not a preference) is that nobody uses any part of the app, shopping included, before the card-or-ID step. The
// screens already gate entry; this makes the API refuse too, so a session that has not cleared the step cannot read the world
// by calling it directly, by an old tab, or from a person's own script.
//
// The rule, in one place:
//  - A request that carries a valid session whose account has no age attestation, or has trust_tier 'none', gets a refusal
//    for every /api route except the short allow-list below (default deny: a route added later is closed until someone opts it
//    in here, on purpose, the way a look-only admin's routes are). No "no grandfathering": it reads the account on every
//    request, so an old open session is refused too, without signing in again.
//  - The refusal is 403 with `{ code: 'adult_gate', verificationRequired: true, ageAttested, trustTier }`. One shape: the client
//    turns it into the card-or-ID step (src/api.js, src/account/auth.js), and Buy's existing handler already reads
//    `verificationRequired`.
//  - Fails closed. "Verification and anti-abuse checks fail open" does not apply here: the thing that would fail open is the
//    gate itself. If the lookup of the session or the account throws, the request is refused (503, not served); a provider
//    that cannot be reached to clear the step never grants the tier (that is the card/ID routes' own rule, worker/lib/stripe.js
//    and didit.js), so the person stays outside and is told so.
//
// What this leaves alone, on purpose, and says so (the PR says it again):
//  - a request with no session: there is no account to check here; signed out, it is refused too (SIGNED_OUT_WORLD_CLOSED below,
//    docs/API.md "Signed-out reads"), except for the Control Room API, which carries its own key.
//  - an expired or unknown session cookie: the same as no session; the handler answers 401 as before.
//  - routes that are not the world: see ALLOWED_ROUTE_PREFIXES.
import { json } from './http.js';
import { isDailyLimitError, dailyLimitResponse } from './daily-limit.js'; // #5654
import { parseCookies, sha256Hex, SESSION_COOKIE_NAME } from './auth.js';

// /api/<first segment> values an unverified session may still reach.
//  - health, csp-report: nothing about a person or the world.
//  - auth: its own account and nothing else (sign up and in, sign out, the email steps, age attestation, the card and ID steps
//    and their provider callbacks, change of password or email, delete my account, export my data, and the admin and fleet
//    routes, each of which checks its own rights). Every route under it is account-scoped.
//  - legal-config, shipping-config, basket-config: three public switches as booleans, read by the sign-up and checkout screens;
//    they carry no content.
export const ALLOWED_ROUTE_PREFIXES = new Set(['health', 'csp-report', 'auth', 'legal-config', 'shipping-config', 'basket-config']);

// #5150 (the rest of leaf 4): a request with NO session gets nothing of the world either. On unless SIGNED_OUT_WORLD_CLOSED is the
// string 'false' (the vitest bindings and e2e/run-all.mjs pin it off, because most of the suites read the public routes signed out;
// worker/signed-out-world.test.js turns it on and walks every route). Signed out, the same allow-list applies, plus the one route
// that carries its own key and no cookie: the Control Room API (x-control-room-key, or an admin session). The webhooks live under
// /auth, the assistants and the fleet sign in with a session like everyone else, so they are inside the gate already.
export const SIGNED_OUT_EXTRA_ROUTE_PREFIXES = new Set(['control-room']);
export function signedOutWorldClosed(env) {
  return env?.SIGNED_OUT_WORLD_CLOSED !== 'false';
}
export function signInRequiredRefusal() {
  return json({ error: 'Sign in to continue.', code: 'sign_in_required' }, 401);
}

// The one refusal. `extra` carries the account's real state so the client can show the right step without another call.
export function adultGateRefusal({ ageAttested, trustTier }) {
  return json({
    error: 'Age attestation and credit-card (or government-ID) verification are required to continue.',
    code: 'adult_gate',
    verificationRequired: true,
    ageAttested: ageAttested === true,
    trustTier: trustTier ?? 'none',
  }, 403);
}

// #5292: "has passed the door", in one place. An account has when it attested to being an adult and cleared the card-or-ID step
// (trust_tier above 'none'). The gate below and any route that needs only that (talking to an assistant) read this, so the rule is
// not copied. Features between users (direct messages, voice between friends) ask for the government-ID tier instead, not this.
export function hasPassedAdultGate(user) {
  return Boolean(user) && user.age_attested_at !== null && user.age_attested_at !== undefined && user.trust_tier !== 'none';
}

// Null to let the request go on; a Response to refuse it. `route` is the /api path split into segments.
export async function adultGate(request, db, route, env = null) {
  if (ALLOWED_ROUTE_PREFIXES.has(route[0])) return null;
  const signedOut = () => (signedOutWorldClosed(env) && !SIGNED_OUT_EXTRA_ROUTE_PREFIXES.has(route[0]) ? signInRequiredRefusal() : null);
  const token = parseCookies(request.headers.get('cookie'))[SESSION_COOKIE_NAME];
  if (!token) return signedOut(); // no session: nothing of the world, unless the switch is off (see SIGNED_OUT_WORLD_CLOSED)
  let row;
  try {
    const tokenHash = await sha256Hex(token);
    row = await db.prepare(`
      SELECT users.age_attested_at AS age_attested_at, users.trust_tier AS trust_tier
      FROM sessions JOIN users ON users.user_id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    `).bind(tokenHash).first();
  } catch (error) {
    // Fail closed: if the account cannot be read, the request is not served. #5654: when the cause is the day's spent allowance, say that.
    if (isDailyLimitError(error)) return dailyLimitResponse();
    console.error('adult gate could not read the session', error);
    return json({ error: 'Could not check your account right now. Try again in a moment.', code: 'adult_gate_unavailable' }, 503);
  }
  if (!row) return signedOut(); // an expired or unknown cookie is a signed-out request
  if (hasPassedAdultGate(row)) return null;
  return adultGateRefusal({ ageAttested: row.age_attested_at !== null, trustTier: row.trust_tier });
}
