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
//  - a request with no session (a signed-out visitor, or a server-to-server call with its own key: Stripe, Didit and Tripo
//    webhooks, the assistants' inbox, the Control Room API): there is no account to check. What a signed-out visitor can read
//    is a separate question (docs/API.md, "Signed-out reads").
//  - an expired or unknown session cookie: the same as no session; the handler answers 401 as before.
//  - routes that are not the world: see ALLOWED_ROUTE_PREFIXES.
import { json } from './http.js';
import { parseCookies, sha256Hex, SESSION_COOKIE_NAME } from './auth.js';

// /api/<first segment> values an unverified session may still reach.
//  - health, csp-report: nothing about a person or the world.
//  - auth: its own account and nothing else (sign up and in, sign out, the email steps, age attestation, the card and ID steps
//    and their provider callbacks, change of password or email, delete my account, export my data, and the admin and fleet
//    routes, each of which checks its own rights). Every route under it is account-scoped.
//  - legal-config, shipping-config, basket-config: three public switches as booleans, read by the sign-up and checkout screens;
//    they carry no content.
export const ALLOWED_ROUTE_PREFIXES = new Set(['health', 'csp-report', 'auth', 'legal-config', 'shipping-config', 'basket-config']);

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

// Null to let the request go on; a Response to refuse it. `route` is the /api path split into segments.
export async function adultGate(request, db, route) {
  if (ALLOWED_ROUTE_PREFIXES.has(route[0])) return null;
  const token = parseCookies(request.headers.get('cookie'))[SESSION_COOKIE_NAME];
  if (!token) return null; // no session: nothing to check here (see the header)
  let row;
  try {
    const tokenHash = await sha256Hex(token);
    row = await db.prepare(`
      SELECT users.age_attested_at AS age_attested_at, users.trust_tier AS trust_tier
      FROM sessions JOIN users ON users.user_id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    `).bind(tokenHash).first();
  } catch (error) {
    // Fail closed: if the account cannot be read, the request is not served.
    console.error('adult gate could not read the session', error);
    return json({ error: 'Could not check your account right now. Try again in a moment.', code: 'adult_gate_unavailable' }, 503);
  }
  if (!row) return null; // an expired or unknown cookie is a signed-out request
  if (row.age_attested_at !== null && row.trust_tier !== 'none') return null;
  return adultGateRefusal({ ageAttested: row.age_attested_at !== null, trustTier: row.trust_tier });
}
