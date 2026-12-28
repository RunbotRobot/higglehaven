// Thin wrapper around the backend Worker API (worker/index.js). Every call
// here can fail — network down, Worker not deployed yet, etc. Callers are
// expected to catch and fall back to layoutStorage.js's localStorage
// functions, not this module; nothing in here retries or caches.
import { playerErrorMessage } from './errorCopy.js';
import { rateLimitMessage } from './rateLimitNotice.js';
import { DAILY_LIMIT_CODE, DAILY_LIMIT_HEADER, dailyLimitMessage, spentRequestsReopensAt } from '../shared/daily-limit.js'; // #5654, #5660

const API_BASE = '/api';

// #1954: one place that turns a failed response into a thrown Error, so every
// request path agrees on what the error carries. `message` is what a player
// may see: player copy for a known stable `code` (src/errorCopy.js), else the
// server's own text, else `fallback`. The server's original text stays on
// `serverMessage` for logs and diagnostics, with `code` and the HTTP `status`.
// #4577: a session that ended while the page was open answered every call with the worker's
// "Not authenticated", which each leaf then showed word for word. One place now says it in player words and
// tells the account code once, so it can offer sign-in (src/account/auth.js); the account code does nothing
// for a visitor who was never signed in. The /auth/* routes answer their own 401s (a wrong password).
const SESSION_ENDED_MESSAGE = 'Your session ended. Sign in again to keep going.';
let sessionEndedHandler = null;
export function setSessionEndedHandler(handler) {
  sessionEndedHandler = handler;
}
function isEndedSession(response, body) {
  if (response.status !== 401 || body.error !== 'Not authenticated') return false;
  try {
    return !new URL(response.url, 'https://x.invalid').pathname.startsWith('/api/auth/');
  } catch {
    return false;
  }
}

// #5150: the server refuses every world route to an account that has not cleared the card-or-ID step
// (worker/lib/adult-gate.js). The account code turns that one refusal into the step, once.
let adultGateHandler = null;
export function setAdultGateHandler(handler) {
  adultGateHandler = handler;
}

function apiError(response, body, fallback) {
  const endedSession = isEndedSession(response, body);
  if (response.status === 403 && body.code === 'adult_gate') {
    try { adultGateHandler?.(body, response.url); } catch (handlerError) { console.warn('Adult-gate handler failed:', handlerError); }
  }
  // #5654: the free plan's daily allowance is spent: say when it opens again, in this person's own time.
  // #5660: the day's Worker requests spent is answered by Cloudflare itself (a 429 that is not our JSON), and it is the same state.
  const reopensAt = body.code === DAILY_LIMIT_CODE ? body.reopensAt : spentRequestsReopensAt(response);
  const spent = body.code === DAILY_LIMIT_CODE || !!reopensAt;
  const error = new Error(endedSession ? SESSION_ENDED_MESSAGE : spent ? dailyLimitMessage(reopensAt) : playerErrorMessage(body.code, body.error || fallback));
  if (spent) error.reopensAt = reopensAt;
  if (endedSession) {
    error.sessionEnded = true;
    try { sessionEndedHandler?.(); } catch (handlerError) { console.warn('Session-ended handler failed:', handlerError); }
  }
  error.serverMessage = body.error;
  error.code = body.code;
  error.field = body.field; // #4598: the field a validation refusal names
  error.status = response.status;
  // #3447: the whole body, for the few callers that act on a flag the server
  // sends beside the message (assistantBusy, conversationEnded, ...).
  error.body = body;
  // #3258: a rate-limit 429 carries { limit, windowSeconds, retryAfterSeconds }
  // so a notice can say how much and until when (see worker/lib/rate-limit.js).
  if (response.status === 429 && typeof body.limit === 'number') {
    error.rateLimit = { limit: body.limit, windowSeconds: body.windowSeconds, retryAfterSeconds: body.retryAfterSeconds };
    // #3275: every caller that shows `message` states the limit and when it
    // lifts, instead of the server's generic "Too many attempts" text (still on
    // `serverMessage`).
    error.message = rateLimitMessage(error.rateLimit);
  }
  return error;
}

// #4342: a fetch() that never reached the server (dropped connection, offline, DNS) rejects with the browser's own
// TypeError ("Failed to fetch" in Chrome, "Load failed" in Safari, "NetworkError when attempting to fetch resource."
// in Firefox), and every caller that shows `err.message` showed that to the person. This says what happened in plain
// words, and for a write says that it may not have gone through, since a seller cannot otherwise tell whether a
// save landed. It stays a TypeError, so isNetworkError (src/build/scene.js) and the connectivity icon, which read
// "never reached a server" from exactly that, are unchanged.
export class ConnectionError extends TypeError {
  constructor(isWrite, cause) {
    super(isWrite
      ? "Couldn't reach higglehaven, so that may not have gone through. Check your connection, look again, and try once more."
      : "Couldn't reach higglehaven. Check your connection and try again.");
    this.name = 'ConnectionError';
    this.code = 'network';
    this.isWrite = isWrite;
    this.cause = cause;
  }
}

// #4699 (found walking #4677): a fetch() outside apiFetch (the upload wizard re-reads the stored model, the model loader
// reads it for the preview) still rejects with the browser's own TypeError, and the wizard showed `err.message`. This
// is the message to show for any caught error: the plain-words one for a raw lost-connection TypeError, otherwise the
// error's own message, otherwise the fallback.
const RAW_NETWORK_MESSAGE = /^(failed to fetch|load failed|networkerror when attempting to fetch resource\.?)$/i;
export function shownErrorMessage(err, fallback) {
  if (err instanceof TypeError && !(err instanceof ConnectionError) && RAW_NETWORK_MESSAGE.test(String(err.message).trim())) {
    return "Couldn't reach higglehaven. Check your connection and try again.";
  }
  return (err && err.message) || fallback;
}

// #5656: every answer the server gives is reported to whoever listens, by status, so the world can say when it is
// failing (a 5xx, which D1 answers once its daily allowance is spent) without each caller knowing. A lost connection
// is not an answer and is not reported: the connectivity icon owns that.
const outcomeListeners = [];
export function onApiOutcome(listener) {
  outcomeListeners.push(listener);
}
async function apiFetch(url, options) {
  try {
    const response = await fetch(url, options);
    for (const listener of outcomeListeners) {
      try { listener(response.status, { reopensAt: response.headers?.get?.(DAILY_LIMIT_HEADER) || spentRequestsReopensAt(response) }); } catch (listenerError) { console.warn('API outcome listener failed:', listenerError); }
    }
    return response;
  } catch (err) {
    if (err && err.name === 'AbortError') throw err; // a request the page itself cancelled is not a lost connection
    const method = String(options?.method ?? 'GET').toUpperCase();
    throw new ConnectionError(method !== 'GET' && method !== 'HEAD', err);
  }
}

async function requestJson(path, options) {
  const response = await apiFetch(`${API_BASE}${path}`, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    // #2440: previously `${path} failed with HTTP ${response.status}` --
    // raw request-plumbing language with no theming, shown verbatim to the
    // user whenever a response comes back !ok with no (or malformed)
    // {error} body of its own. Only the display text changed; `error.status`
    // below is unaffected and still carries the real HTTP status for any
    // caller-side logic (e.g. the #2222 403-vs-404 distinction noted below).
    // #1954: a response with a known stable `code` shows player copy
    // (src/errorCopy.js) instead of the server's developer-facing message,
    // which stays available as `serverMessage` for logging and diagnostics.
    // #2222: collectCreditOrb's own caller needs to tell a 403 ("not
    // actually near it yet, by the server's own record") apart from a 404
    // ("someone else already collected it") -- the former is worth
    // retrying once presence catches up, the latter isn't. apiError sets
    // `error.status` for exactly that.
    throw apiError(response, body, "Couldn't complete that — higglehaven ran into a problem on its end. Try again in a moment.");
  }
  return response.json();
}

// Real accounts (see docs/API.md's "Authentication"). Every call here
// relies on fetch's own default `credentials: 'same-origin'` behavior to
// carry the hh_session cookie — no explicit credentials option needed
// since the frontend and API are always same-origin.
// Returns the full response body, not just `user` — verificationEmailSent/
// devVerifyUrl (see docs/API.md's "Authentication") matter to the signup
// UI too, unlike logIn below where nothing but the user is ever relevant.
export async function signUp({ email, password, username, ageAttested, turnstileToken }) {
  return requestJson('/auth/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, username, ageAttested, turnstileToken }),
  });
}

// #2941: null sitekey (including on a fetch failure, never thrown to the
// caller) means either TURNSTILE_SITE_KEY isn't configured on this
// deployment or the lookup itself failed -- src/account/auth.js's own
// caller treats both identically, by just not rendering a widget at all.
// Same fail-open spirit as the backend check itself: this lookup is never
// allowed to block opening the signup form.
export async function getTurnstileSitekey() {
  try {
    const { sitekey } = await requestJson('/auth/turnstile-sitekey');
    return sitekey;
  } catch {
    return null;
  }
}

export async function logIn({ email, password }) {
  const { user } = await requestJson('/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return user;
}

export async function logOut() {
  await requestJson('/auth/logout', { method: 'POST' });
}

// #1146/#1149: real account deletion — revokes login on the `users` row
// (see worker/index.js's handleDeleteAccount for exactly what that does
// and doesn't touch). Distinct from deleteBuilder/deleteSeller below, which
// only ever reset a builder/seller profile, not the login itself.
export async function deleteAccount(password) {
  await requestJson('/auth/delete-account', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
}

// #1987 (sub-issue of #1983): GDPR/CCPA "right to access" -- the
// requesting account's own data as a single JSON bundle (see
// worker/index.js's handleExportData for exactly what it contains).
// Read-only, so unlike deleteAccount/changePassword above this needs no
// password confirmation, just the existing session.
export async function exportMyData() {
  return requestJson('/auth/export-data');
}

// GET /auth/me always returns 200 with `user: null` when nobody's logged
// in (see handleMe's own comment on why) — called unconditionally on every
// page load, so a 4xx here for the common "nobody's logged in" case would
// mean every visitor's very first request logs a browser-level console
// error. Deliberately no try/catch here (this module's own top comment:
// "nothing in here retries... callers catch and fall back") — a genuine
// backend error surfacing as a thrown Error, same as any other requestJson
// call, is exactly what lets refreshCurrentUser's own caller tell "really
// logged out" apart from "couldn't tell right now" instead of collapsing
// both into the same null.
export async function fetchCurrentUser() {
  const { user } = await requestJson('/auth/me');
  return user;
}

// #1181: a real in-session change-password form, separate from the
// forgot-password email-link flow below (requestPasswordReset/
// resetPassword), which stays as-is for the logged-out case. Requires the
// caller's current password (see worker/index.js's handleChangePassword).
export async function changePassword(currentPassword, newPassword) {
  await requestJson('/auth/change-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

// #4830: end every other session of this account and keep this one (worker/lib/auth-routes.js handleSignOutOtherDevices).
// Resolves to how many other sessions were ended.
export async function signOutOtherDevices(password) {
  const body = await requestJson('/auth/sign-out-other-devices', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  return body.signedOut ?? 0;
}

export async function requestPasswordReset(email) {
  return requestJson('/auth/request-password-reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
}

// #4866: the "this was not me" link in the notice to the address an account had until now. A POST, never a GET, so a mail
// scanner that opens the link does nothing; the page asks first.
export async function undoEmailChange(token) {
  return requestJson('/auth/undo-email-change', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
}

export async function resetPassword(token, newPassword) {
  await requestJson('/auth/reset-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, newPassword }),
  });
}

export async function verifyEmail(token) {
  await requestJson('/auth/verify-email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
}

export async function resendVerificationEmail() {
  return requestJson('/auth/resend-verification', { method: 'POST' });
}

// #1182: resets email verification and re-sends the verification email for
// the new address (see worker/index.js's handleChangeEmail for why) —
// callers should refresh currentAuthUser from the returned `user` rather
// than assuming the old emailVerified value still applies.
export async function changeEmail(password, email) {
  return requestJson('/auth/change-email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password, email }),
  });
}

// #556 (docs/SPEC.md §6): lets an existing session attest age after the
// fact — for accounts created before this requirement existed, since
// signup's own ageAttested checkbox only covers brand-new ones.
// #3763: save the account's "Show tips while the app opens" choice so it
// follows the person to another device. Best effort: the caller ignores a
// failure, because the device's own switch has already taken effect.
export async function saveLoadingTipsPreference(off) {
  const { user } = await requestJson('/auth/loading-tips', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ off }),
  });
  return user;
}

// #3657: the account remembers that the first-visit hints are done, so another
// device does not replay them. Best effort: the device already remembers on its
// own, and a signed-out visitor simply gets a 401 the caller ignores.
export async function saveFirstHintsDone() {
  const { user } = await requestJson('/auth/first-hints', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ done: true }),
  });
  return user;
}

export async function ageAttest() {
  const { user } = await requestJson('/auth/age-attest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ageAttested: true }),
  });
  return user;
}

// Returns `{ clientSecret, publishableKey, simulated }` — `simulated: true`
// (Stripe not configured on this deployment) means there's no card to
// collect at all; the caller should skip straight to confirmCard() with no
// setupIntentId (see handleCardSetupIntent's own comment in worker/index.js).
export async function cardSetupIntent() {
  return requestJson('/auth/card-setup-intent', { method: 'POST' });
}

// #1072: takes the SetupIntent's own id, not a PaymentMethod id -- the
// server derives the PaymentMethod itself from this SetupIntent (which it
// created for the current user), rather than trusting a client-supplied
// PaymentMethod id directly.
export async function confirmCard(setupIntentId) {
  const { user } = await requestJson('/auth/confirm-card', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupIntentId }),
  });
  return user;
}

// #5135: the card a shopper saves for a tab (a purchase too small for a card). All three answer 404 while the tab is switched off, so
// the page asks only when the server says tabs are available. Nothing about the card passes through our server: `tabCardSetup` makes
// the SetupIntent, Stripe.js confirms it in the browser, `tabCardConfirm` makes the server read the result back from Stripe.
export async function tabCardSetup() {
  return requestJson('/tab/card-setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agreed: true }),
  });
}

export async function tabCardConfirm(setupIntentId) {
  return requestJson('/tab/card-confirm', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupIntentId }),
  });
}

export async function getTabCard() {
  return requestJson('/tab/card');
}

// #3565: tell the server Stripe refused a card. Best effort: never throws.
export async function reportCardRefusal(error) {
  try {
    await requestJson('/auth/card-refusal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: error && error.code, type: error && error.type,
        declineCode: error && error.decline_code,
      }),
    });
  } catch { /* fail open */ }
}

// docs/SPEC.md §6, #589 (sub-issue of #556): government-ID verification
// via Didit — the higher trust tier, above the credit-card tier. Starts a
// fresh Didit-hosted verification session; the frontend opens the
// returned `url` for the builder to complete it there.
export async function startDiditVerification() {
  return requestJson('/auth/didit-verification-session', { method: 'POST' });
}

// Polled by the frontend after a builder returns from Didit's hosted UI
// (the backend itself reconciles against Didit directly here, not just
// reporting a possibly-stale local row — see handleDiditVerificationStatus).
export async function fetchDiditVerificationStatus() {
  return requestJson('/auth/didit-verification-status');
}

// Paginated server-side (100 per request, same as instances/landlets) —
// pages through everything rather than silently keeping only the first
// 100 templates once the catalog grows past that.
// #4541 (size note): the whole catalogue is fetched at Shop start, 100 templates per round trip, about 570 bytes each
// (measured locally: 1,000 products = 10 trips and 0.57 MB; 5,000 = 50 trips and 2.9 MB; the server answers a page in
// about 10 ms, so the cost on a phone is the trips and the bytes). Past roughly 2,000 products this wants to load by
// region or on demand instead of whole; see the catalogue row of the audit on #4541.
export async function fetchCatalog() {
  // #1757: a template renamed (or repriced) by its seller while this loop is
  // mid-fetch can move from after the cursor to before it and be skipped.
  // The first page of each pass reports totalCount; when a pass comes up
  // short of it, re-run (bounded) and merge by templateId so the gap is
  // filled invisibly. Rows that disappear or a rising total only cost an
  // extra bounded pass.
  const byId = new Map();
  for (let pass = 0; pass < 3; pass += 1) {
    let cursor;
    let totalCount = null;
    for (;;) {
      const query = new URLSearchParams({ limit: '100' });
      if (cursor) query.set('cursor', cursor);
      const page = await requestJson(`/catalog?${query.toString()}`);
      if (!cursor && typeof page.totalCount === 'number') totalCount = page.totalCount;
      for (const template of page.templates) byId.set(template.templateId, template);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    if (totalCount === null || byId.size >= totalCount) break;
  }
  return [...byId.values()];
}

export async function fetchBuilders({ label } = {}) {
  const query = label ? `?${new URLSearchParams({ label }).toString()}` : '';
  const { builders } = await requestJson(`/builders${query}`);
  return builders;
}

// #717 (sub-issue of #711): a bounded lookup for exactly the builders a
// caller already knows it needs (Shop mode's per-landlet owner-label map),
// instead of fetchBuilders' entire roster. Empty/all-blank ids resolves to
// an empty list without a round trip, the same short-circuit the server
// side of this takes.
export async function fetchBuildersByIds(builderIds) {
  const ids = [...new Set(builderIds)].filter((id) => id);
  if (ids.length === 0) return [];
  const { builders } = await requestJson(`/builders?ids=${ids.map(encodeURIComponent).join(',')}`);
  return builders;
}

// The logged-in account's own builder profile (docs/API.md's
// "Authentication") — auto-provisioned server-side, so there's no
// separate "create" call needed the way the dev-mode identity picker
// used to require. Requires a session; throws (same as every other
// requestJson call) if not logged in.
export async function fetchMyBuilder() {
  const { builder } = await requestJson('/builders/me');
  return builder;
}

export async function renameBuilder(builderId, label) {
  const { builder } = await requestJson(`/builders/${encodeURIComponent(builderId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ label }),
  });
  return builder;
}

// Releases whatever this builder currently owns back to greenbelt
// server-side (see docs/API.md) — the caller doesn't need to separately
// reset the landlet.
export async function deleteBuilder(builderId) {
  const result = await requestJson(`/builders/${encodeURIComponent(builderId)}`, { method: 'DELETE' });
  return result.releasedLandletIds;
}

// #4598 (Shipping 1/8): a person's own addresses. The server decides every rule; the client shows its answers.
export async function fetchAddresses() {
  return requestJson('/addresses');
}

// #4602 (Shipping 5/8): where "ships to me" is judged from, and the dim switch. The server decides the country.
export async function fetchShippingDestination() {
  return requestJson('/shipping-destination');
}

export async function saveShippingDestination(change) {
  return requestJson('/shipping-destination', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) });
}

const JSON_HEADERS = { 'content-type': 'application/json' };

export async function addAddress(address) {
  return requestJson('/addresses', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(address) });
}

export async function editAddress(addressId, address) {
  return requestJson(`/addresses/${encodeURIComponent(addressId)}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(address) });
}

export async function removeAddress(addressId) {
  return requestJson(`/addresses/${encodeURIComponent(addressId)}`, { method: 'DELETE' });
}

export async function makeAddressDefault(addressId) {
  return requestJson(`/addresses/${encodeURIComponent(addressId)}/default`, { method: 'POST' });
}

// #4664: whether a basket can be paid for yet (public, no session).
export async function fetchBasketConfig() {
  return requestJson('/basket-config');
}

// #4983 (slice 2): whether the Terms and Privacy pages may be linked to yet (public, no session).
export async function fetchLegalConfig() {
  return requestJson('/legal-config');
}

// #4603 (slice 5): whether a stored shipping cost can be charged yet (public, no session).
export async function fetchShippingConfig() {
  return requestJson('/shipping-config');
}

// #5142: what a seller receives from one sale at a price, by the checkout's own function. `{ shown: false }` while the payment
// switch is off.
export async function fetchSellerReceives(priceCents) {
  return requestJson(`/seller-receives?priceCents=${encodeURIComponent(priceCents)}`);
}

// #5142: how much of the signed-in seller's stock is held for bank payments on their way: `{ shown, holds: [{ templateId,
// quantity }] }`. `shown` is false while the payment switch is off and nothing is held.
export async function fetchSellerStockHolds() {
  return requestJson('/seller-stock-holds');
}

// #4612 (Basket 2/7, part of #4604): the lines of a person's own basket. The server holds the caps and says which one was hit.
export async function fetchBasket() {
  return requestJson('/basket');
}

// #4666: the server's quote of the basket (#4613). `expected` is [[instanceId, unitPriceCents], ...] of prices the person saw.
// #4970: `priceForMe` (asked only while shipping costs are on) has the server price the basket for the buyer's own saved address, so the
// total is the one price the payment sheet carries; it answers `shippingIncluded` or `needsDestination`, never the address.
export async function fetchBasketQuote(expected = [], { priceForMe = false } = {}) {
  const parts = expected.map(([id, cents]) => `expected=${encodeURIComponent(`${id}:${cents}`)}`);
  if (priceForMe) parts.push('priceForMe=1');
  const query = parts.join('&');
  return requestJson(`/basket/quote${query ? `?${query}` : ''}`);
}

export async function addToBasket(instanceId, quantity = 1) {
  return requestJson('/basket', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ instanceId, quantity }) });
}

export async function setBasketQuantity(instanceId, quantity) {
  return requestJson(`/basket/${encodeURIComponent(instanceId)}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ quantity }) });
}

export async function removeFromBasket(instanceId) {
  return requestJson(`/basket/${encodeURIComponent(instanceId)}`, { method: 'DELETE' });
}

// #2067 (leaf sub-issue of #1973, part of #1947): this account's opt-in
// for an email alert on top of the dashboard notification already fired
// unconditionally when a placed product sells out.
export async function fetchNotificationPreferences() {
  return requestJson('/builders/me/notification-preferences');
}

export async function updateNotificationPreferences({ notifySoldOutEmail }) {
  return requestJson('/builders/me/notification-preferences', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ notifySoldOutEmail }),
  });
}

// #681 (sub-issue of #679/#680): which owned avatar (if any) the current
// account has equipped — { equippedTemplateId, modelUrl }, both null for
// the default hardcoded avatar. See docs/API.md's own "Avatar ownership +
// equip endpoint" section.
export async function fetchMyEquippedAvatar() {
  const { avatar } = await requestJson('/builders/me/avatar');
  return avatar;
}

export async function equipAvatar(templateId) {
  const { avatar } = await requestJson('/builders/me/avatar', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ templateId }),
  });
  return avatar;
}

// #1132: cursor-paginated like the sibling lists; resolves to { avatars,
// nextCursor } (nextCursor null on the last page).
export async function fetchMyOwnedAvatars(cursor = null) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const { avatars, nextCursor } = await requestJson(`/builders/me/avatars${query}`);
  return { avatars, nextCursor: nextCursor ?? null };
}

// #4709: the earnings behind a builder's higgles and the commissions still held; { earnings, nextCursor, holds }.
export async function fetchMyHigglesEarnings({ cursor = null, limit = 20 } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set('cursor', cursor);
  const { earnings, nextCursor, holds } = await requestJson(`/builders/me/higgles-earnings?${params}`);
  return { earnings, nextCursor: nextCursor ?? null, holds: holds ?? [] };
}

// #5912: every change to a builder's higgle balance, named; { changes, nextCursor }.
export async function fetchMyHigglesHistory({ cursor = null, limit = 20 } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set('cursor', cursor);
  const { changes, nextCursor } = await requestJson(`/builders/me/higgles-history?${params}`);
  return { changes: changes ?? [], nextCursor: nextCursor ?? null };
}

// #1164 (sub-issue of #1161): mirrors the three avatar helpers just above
// exactly, for standalone purchasable animations instead — see docs/API.md's
// own "Standalone animation category + ownership" section.
export async function fetchMyEquippedAnimation() {
  const { animation } = await requestJson('/builders/me/animation');
  return animation;
}

export async function equipAnimation(templateId) {
  const { animation } = await requestJson('/builders/me/animation', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ templateId }),
  });
  return animation;
}

// #1303: same shape as fetchMyOwnedAvatars above.
export async function fetchMyOwnedAnimations(cursor = null) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const { animations, nextCursor } = await requestJson(`/builders/me/animations${query}`);
  return { animations, nextCursor: nextCursor ?? null };
}

// Stripe Connect (Custom account) payout onboarding for a builder's own
// higgles-to-cash redemption (#624, sub-issue of #349/#324) — same shape
// as fetchSellerStripeAccount/submitSellerStripeAccount below, against
// the builders table instead of sellers.
export async function submitBuilderStripeAccount(payload) {
  return requestJson('/builders/me/stripe-account', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// Higgles-to-cash redemption (#625) — folds the builder's onboarding
// fields into one call, plus this builder's currently available-to-redeem
// balance.
export async function fetchBuilderRedeemStatus() {
  return requestJson('/builders/me/redeem');
}

export async function redeemHiggles(amountCents) {
  return requestJson('/builders/me/redeem', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(amountCents === undefined ? {} : { amountCents }),
  });
}

// The logged-in account's own seller profile — see fetchMyBuilder's own
// comment; the one difference is this is lazily created on first call
// (selling is opt-in), not guaranteed to already exist from signup.
export async function fetchMySeller() {
  const { seller } = await requestJson('/sellers/me');
  return seller;
}

export async function renameSeller(sellerId, label) {
  const { seller } = await requestJson(`/sellers/${encodeURIComponent(sellerId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ label }),
  });
  return seller;
}

// #5135: the seller's switch for digital products under the card minimum bought on a tab. Answers the seller.
export async function setSellerAcceptsTab(acceptsTab) {
  const { seller } = await requestJson('/sellers/me/tab', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ acceptsTab }),
  });
  return seller;
}

// #744: DELETE /api/sellers/:sellerId (worker/index.js, added by #732)
// existed with no frontend wrapper at all -- unlike deleteBuilder above,
// this doesn't release any owned resource (a seller has no landlet), it
// just 409s if real-money proceeds are still unpaid (see the endpoint's
// own guard).
export async function deleteSeller(sellerId) {
  await requestJson(`/sellers/${encodeURIComponent(sellerId)}`, { method: 'DELETE' });
}

// Stripe Connect (Custom account) payout onboarding — #452. See
// worker/index.js's own comment: no KYC field submitted here (name, DOB,
// SSN, bank account) is ever stored on our own seller row, only Stripe's
// resulting account id and a derived onboarding status.
// refresh: re-read Stripe's view first (used on coming back from Stripe's own
// onboarding step, #2928).
export async function fetchSellerStripeAccount({ refresh = false } = {}) {
  return requestJson(`/sellers/me/stripe-account${refresh ? '?refresh=1' : ''}`);
}

// #2928: single-use Stripe-hosted onboarding URL for what Stripe needs that
// our own forms never collect. Returns { url, expiresAt }.
export async function startSellerStripeStep() {
  return requestJson('/sellers/me/stripe-onboarding-link', { method: 'POST' });
}

export async function startBuilderStripeStep() {
  return requestJson('/builders/me/stripe-onboarding-link', { method: 'POST' });
}

export async function refreshBuilderStripeAccount() {
  return requestJson('/builders/me/stripe-account?refresh=1');
}

// #5228 (leaf 5): only the bank account of a payout account that already exists. Answers the payout status.
export async function changeSellerBankAccount({ routingNumber, accountNumber }) {
  return requestJson('/sellers/me/stripe-account/bank', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ externalAccount: { routingNumber, accountNumber } }),
  });
}
// #5228 (leaf 4): only the legal name and the EIN of a business's payout account. Answers the payout status.
export async function correctSellerBusinessDetails({ legalName, taxId }) {
  return requestJson('/sellers/me/stripe-account/business', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ company: { legalName, taxId } }),
  });
}
export async function changeBuilderBankAccount({ routingNumber, accountNumber }) {
  return requestJson('/builders/me/stripe-account/bank', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ externalAccount: { routingNumber, accountNumber } }),
  });
}

export async function submitSellerStripeAccount(payload) {
  return requestJson('/sellers/me/stripe-account', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// Seller payout/cash-out (#454) — folds the same onboarding fields
// fetchSellerStripeAccount already returns into one call, plus this
// seller's currently held-vs-available-for-cash-out balance.
export async function fetchSellerPayouts() {
  return requestJson('/sellers/me/payouts');
}

export async function requestSellerPayout() {
  return requestJson('/sellers/me/payouts', { method: 'POST' });
}

// Tax reporting (#350/#612) — the calling account's gross income for the
// current calendar year, split by source (higgles commissions vs.
// real-money seller payouts), plus how close that combined total is to
// the tax-reporting threshold (#613).
export async function fetchTaxSummary() {
  return requestJson('/tax/summary');
}

// #614 — voluntary W-9 (US)/W-8BEN (non-US) submission ahead of actually
// being required to (see docs/API.md's own note on this). Resubmitting
// overwrites the prior submission outright.
export async function submitTaxIdForm(payload) {
  return requestJson('/tax/id-form', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
}

// #2843 (sub-issue of #2841) — general, jurisdiction-matched tax
// education content (not advice), resolved server-side from whatever
// W-9/W-8BEN is already on file above; { entries: [], jurisdiction: null }
// when none is.
export async function fetchMyTaxEducation() {
  return requestJson('/tax-education/mine');
}

// Seller-initiated once a physical real-money order has actually been
// shipped — starts the 7-day payout-hold fallback clock (see #454).
export async function markPurchaseShipped(purchaseId, { carrier = '', trackingNumber = '' } = {}) {
  // #4600: the carrier and tracking number are optional; both go with the one request.
  const { purchase } = await requestJson(`/purchases/${encodeURIComponent(purchaseId)}/mark-shipped`, {
    method: 'POST',
    // #4673: without this the server reads the body as plain text and drops the carrier and tracking number.
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ carrier, trackingNumber }),
  });
  return purchase;
}

// #4600: the seller corrects the carrier and tracking number of an order already marked shipped (empty clears one).
export async function setPurchaseTracking(purchaseId, { carrier = '', trackingNumber = '' } = {}) {
  const { purchase } = await requestJson(`/purchases/${encodeURIComponent(purchaseId)}/tracking`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' }, // #4673: see markPurchaseShipped
    body: JSON.stringify({ carrier, trackingNumber }),
  });
  return purchase;
}

// Unauthenticated on purpose (see worker/index.js's own comment on
// handlePurchaseConfirmDelivery) — there is no buyer account anywhere in
// this app; the unguessable token itself, handed to the buyer once in
// their own checkout's finalize response, is the only credential this
// needs.
export async function confirmPurchaseDelivery(token) {
  return requestJson('/purchases/confirm-delivery', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
}

// Pages through every instance on a landlet rather than returning just the
// first 100 (the server's per-request cap) — a landlet with a large build
// (a brick wall hundreds of pieces deep, say) silently lost everything
// past the first page otherwise, without so much as a sign anything was
// missing. Same pattern as fetchAllLandlets() below.
export async function fetchInstances(landletId, { forShop = false } = {}) {
  const all = [];
  let cursor;
  for (;;) {
    const query = new URLSearchParams({ landletId, limit: '100' });
    if (forShop) query.set('shop', '1'); // #5654: Shop's read of a draft is shared between shoppers for a minute (the server leaves the owner out)
    if (cursor) query.set('cursor', cursor);
    const { instances, nextCursor } = await requestJson(`/instances?${query.toString()}`);
    all.push(...instances);
    if (!nextCursor) return all;
    cursor = nextCursor;
  }
}

export async function fetchWorld() {
  const { world } = await requestJson('/world');
  return world;
}

// params is a plain object of query string keys (status, ownerBuilderId,
// limit, ...) — only non-null/undefined ones are included, so callers can
// pass `{ status, ownerBuilderId }` without worrying about either being
// unset.
export async function fetchLandlets(params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined) query.set(key, value);
  }
  const suffix = query.toString();
  const { landlets } = await requestJson(`/landlets${suffix ? `?${suffix}` : ''}`);
  return landlets;
}

export async function fetchLandlet(landletId) {
  const { landlet } = await requestJson(`/landlets/${encodeURIComponent(landletId)}`);
  return landlet;
}

// Pages through every matching landlet regardless of world size — unlike
// fetchLandlets above (which returns one page and drops nextCursor). Shop
// mode needs the whole world's ground shapes up front (no params, every
// landlet); a caller that needs a true total across a filtered subset
// (e.g. everything one builder owns, for the Land Cap panel) passes the
// same status/ownerBuilderId params fetchLandlets takes — otherwise a
// builder past the 100-per-page limit reads a silently undercounted total
// (#186).
export async function fetchAllLandlets(params = {}) {
  const all = [];
  let cursor;
  for (;;) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== null && value !== undefined) query.set(key, value);
    }
    query.set('limit', '100');
    if (cursor) query.set('cursor', cursor);
    const { landlets, nextCursor } = await requestJson(`/landlets?${query.toString()}`);
    all.push(...landlets);
    if (!nextCursor) return all;
    cursor = nextCursor;
  }
}

// #3477: every placement of every landlet in one 512 m tile, compact (docs/API.md
// "GET /api/far-placements"). Public. Read a tile when it comes into range, not
// on a timer: the server caches it for 60 s.
export async function fetchFarPlacements(tileX, tileY) {
  return requestJson(`/far-placements?tile=${Math.trunc(tileX)},${Math.trunc(tileY)}`);
}

// #5670: several tiles in one request ({ tiles: [payload, ...] } in the order asked), each answered from the same cache as
// the single read. The far view asks for the tiles that are due together, so a refresh round is one request, not one per tile.
export async function fetchFarPlacementsBatch(tiles) {
  const list = tiles.map((tile) => `${Math.trunc(tile.x)},${Math.trunc(tile.y)}`).join(';');
  const answer = await requestJson(`/far-placements?tiles=${encodeURIComponent(list)}`);
  return answer.tiles;
}

// docs/API.md's "Vertical construction — levels" (issue #168/#169). Public,
// no session required — matches fetchLandlet's own unauthenticated read.
export async function fetchLandletLevels(landletId) {
  const { levels } = await requestJson(`/landlets/${encodeURIComponent(landletId)}/levels`);
  return levels;
}

// Extends the lándlet's current level range by exactly one in `direction`
// ('up' or 'down') — the server infers *which* new levelIndex that is from
// the lándlet's own existing levels, never a client-supplied index. Throws
// (via requestJson) with the server's own message on a 409 — reaching the
// hard depth limit or the 10m² minimum footprint going down — for the
// caller to show inline rather than silently failing.
export async function addLandletLevel(landletId, direction) {
  const { level } = await requestJson(`/landlets/${encodeURIComponent(landletId)}/levels`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ direction }),
  });
  return level;
}

// Only the outermost existing level (in whichever direction levelIndex is
// on) can actually be removed — a 409 (surfaced via requestJson) otherwise.
// Returns the ids of any instances the server swept out of active space as
// a result (#901) — the caller still needs to prune its own local scene for
// those, since the server has no way to reach into it.
export async function deleteLandletLevel(landletId, levelIndex) {
  const { sweptInstanceIds, savedSignPostCount, savedCalendarEventCount } = await requestJson(`/landlets/${encodeURIComponent(landletId)}/levels/${encodeURIComponent(levelIndex)}`, {
    method: 'DELETE',
  });
  // #1756: how many sign posts / calendar events the saved layout kept, so the
  // caller can tell the builder (an older server omits both: treated as 0).
  return { sweptInstanceIds, savedSignPostCount: savedSignPostCount ?? 0, savedCalendarEventCount: savedCalendarEventCount ?? 0 };
}

// #1150: PATCH merges onto the existing record server-side (handleLandlets'
// own PATCH branch) — sending just `name` leaves every other field
// untouched. The server enforces case-insensitive uniqueness across every
// landlet, not just this builder's own; a collision throws via requestJson
// with the server's own "already taken" message.
export async function renameLandlet(landletId, name) {
  const { landlet } = await requestJson(`/landlets/${encodeURIComponent(landletId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  return landlet;
}

// #3783 (part of #3771): the lettering and colours a builder chose for their lándlet's name. PATCH merges onto
// the stored record, so only these two fields are sent; the Worker refuses an id the shared set does not offer
// (shared/wordmark-set.js) and a lándlet that is not the caller's, with its reason.
export async function setLandletWordmark(landletId, { wordmarkStyle, wordmarkColors }) {
  const { landlet } = await requestJson(`/landlets/${encodeURIComponent(landletId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wordmarkStyle, wordmarkColors }),
  });
  return landlet;
}

// builderId is never sent — the server derives "who's claiming" from the
// session cookie, never from a client-supplied field.
export async function claimLandlet(landletId) {
  const { landlet } = await requestJson(`/landlets/${encodeURIComponent(landletId)}/claim`, {
    method: 'POST',
  });
  return landlet;
}

export async function createInstanceRemote(instance) {
  const { instance: created } = await requestJson('/instances', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(instance),
  });
  return created;
}

export async function updateInstanceRemote(instanceId, patch) {
  const { instance: updated } = await requestJson(`/instances/${encodeURIComponent(instanceId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return updated;
}

export async function deleteInstanceRemote(instanceId) {
  await requestJson(`/instances/${encodeURIComponent(instanceId)}`, { method: 'DELETE' });
}

const INSTANCE_BATCH_CHUNK_SIZE = 100; // matches the worker's own per-request cap

function chunk(array, size) {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) chunks.push(array.slice(i, i + size));
  return chunks;
}

// Bulk create/update/delete, used anywhere many instances change at once
// (paste, a multi-item group move, multi-delete, and undo/redo restoring a
// snapshot that touches several). Chunks sequentially (never all at once)
// rather than firing one request per item: hundreds of simultaneous
// fire-and-forget single-instance requests is exactly the load pattern that
// let some quietly never reach the server while the rest succeeded, with
// nothing to tell the builder anything had gone wrong until their next
// reload silently came back short.
export async function createInstancesRemote(instances) {
  const created = [];
  for (const batch of chunk(instances, INSTANCE_BATCH_CHUNK_SIZE)) {
    try {
      const { instances: stored, rejectedInstanceIds } = await requestJson('/instances/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ instances: batch }),
      });
      created.push(...stored);
      // #1772: a 200-range response can still be a PARTIAL success — some
      // items in THIS chunk may have been rejected by a since-changed
      // landlet-ownership guard even though the request overall didn't
      // throw. Surfaced the same way a later chunk's own outright failure
      // already is (err.succeededCount, #903) so the existing "some items
      // didn't save" reporting below covers this case too.
      if (rejectedInstanceIds?.length) {
        throw new Error(`${rejectedInstanceIds.length} product(s) were rejected — the lándlet they're on may have changed owner.`);
      }
    } catch (err) {
      // #903: a later chunk failing doesn't mean nothing was saved — earlier
      // chunks already committed server-side. Attaching how many succeeded
      // lets a caller (syncBatchCreate) report the real remaining count
      // instead of claiming the whole request failed.
      err.succeededCount = created.length;
      throw err;
    }
  }
  return created;
}

// #3101: updateOnly asks the server not to create any id it has no row for
// (an item another tab deleted); those come back as missingInstanceIds and
// are reported on the result (updated.missingInstanceIds) instead of being
// silently recreated. Only for callers that are updating items the scene
// believes exist -- a deliberate recreate must keep using POST.
// #1062: items may carry expectedUpdatedAt (the updatedAt the caller last saw);
// the server then skips, rather than overwrites, any whose stored version has
// moved on, and the result carries staleInstances (their current stored state).
// onChunkStored(storedInstances) runs after each chunk lands, so a caller can
// record the new versions even if a later chunk fails.
export async function upsertInstancesRemote(instances, { updateOnly = false, onChunkStored } = {}) {
  const updated = [];
  const missingInstanceIds = [];
  const suspendedSellerInstanceIds = [];
  const staleInstances = [];
  for (const batch of chunk(instances, INSTANCE_BATCH_CHUNK_SIZE)) {
    try {
      const { instances: stored, rejectedInstanceIds, missingInstanceIds: missingInChunk, suspendedSellerInstanceIds: suspendedInChunk, staleInstances: staleInChunk } = await requestJson('/instances/batch', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(updateOnly ? { instances: batch, updateOnly: true } : { instances: batch }),
      });
      updated.push(...stored);
      onChunkStored?.(stored);
      if (staleInChunk?.length) staleInstances.push(...staleInChunk);
      if (missingInChunk?.length) missingInstanceIds.push(...missingInChunk);
      if (suspendedInChunk?.length) suspendedSellerInstanceIds.push(...suspendedInChunk);
      // #1772: same reasoning as createInstancesRemote's own fix above.
      if (rejectedInstanceIds?.length) {
        throw new Error(`${rejectedInstanceIds.length} product(s) were rejected — the lándlet they're on may have changed owner.`);
      }
    } catch (err) {
      // #1380: same reasoning as createInstancesRemote's own #903 fix above
      // — a later chunk failing doesn't mean nothing was saved.
      err.succeededCount = updated.length;
      throw err;
    }
  }
  if (missingInstanceIds.length > 0) {
    updated.missingInstanceIds = missingInstanceIds;
    updated.suspendedSellerInstanceIds = suspendedSellerInstanceIds;
  }
  if (staleInstances.length > 0) updated.staleInstances = staleInstances;
  return updated;
}

export async function deleteInstancesRemote(instanceIds) {
  let deletedCount = 0;
  for (const batch of chunk(instanceIds, INSTANCE_BATCH_CHUNK_SIZE)) {
    try {
      const { rejectedInstanceIds } = await requestJson('/instances/batch', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ instanceIds: batch }),
      });
      deletedCount += batch.length - (rejectedInstanceIds?.length ?? 0);
      // #1773: same reasoning as createInstancesRemote's own #1772 fix —
      // a 200-range response can still be a partial success.
      if (rejectedInstanceIds?.length) {
        throw new Error(`${rejectedInstanceIds.length} product(s) were rejected — the lándlet they're on may have changed owner.`);
      }
    } catch (err) {
      // #1380: same reasoning as createInstancesRemote's own #903 fix above
      // — a later chunk failing doesn't mean nothing was saved.
      err.succeededCount = deletedCount;
      throw err;
    }
  }
}

// #2764: groups 2+ placed instances under one freshly minted, persistent
// groupId. Unlike the batch endpoints above, this isn't chunked on the client:
// it is one request for the whole selection, because one group id has to be
// minted for all of it. The server chunks the work under D1's bound-parameter
// limit and accepts up to 5,000 items (#3304).
//
// #3327: `bundleId` (optional) links the new group to a saved bundle -- Save
// Bundle sends it for the instance that was just saved, and placing a bundle
// from the picker sends it for the placement. A plain Group sends none, which
// is a new unsaved bundle instance. The response's `bundleId` is the link the
// server actually stored (null if it was not asked for or the bundle vanished).
export async function groupInstancesRemote(instanceIds, { bundleId = null } = {}) {
  const { groupId, bundleId: linkedBundleId, instances } = await requestJson('/instances/group', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(bundleId ? { instanceIds, bundleId } : { instanceIds }),
  });
  return { groupId, bundleId: linkedBundleId ?? null, instances };
}

// #2764: dissolves a group back to independent items.
export async function ungroupInstancesRemote(groupId) {
  const { ungroupedInstanceIds, rejectedInstanceIds } = await requestJson('/instances/ungroup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ groupId }),
  });
  return { ungroupedInstanceIds, rejectedInstanceIds };
}

// Uploads a .glb file directly. Distinct from requestJson above since this
// needs a raw multipart body, not a JSON one.
//
// #3414 (Model tiers 2/7, #3412): { tier: 'mid' | 'far' } marks the upload as a
// product's reduced model, which the server counts against its own, larger
// rate-limit bucket so storing the two beside every full model does not use up
// the full-model allowance three times as fast.
export async function uploadModelFile(file, { tier } = {}) {
  const form = new FormData();
  form.append('file', file);
  const query = tier ? `?tier=${encodeURIComponent(tier)}` : '';
  const response = await apiFetch(`${API_BASE}/models${query}`, { method: 'POST', body: form });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    // #2440: previously `Model upload failed with HTTP ${response.status}` -- see requestJson's own #2440 comment above.
    throw apiError(response, body, "Couldn't upload that model — higglehaven ran into a problem on its end. Try again in a moment.");
  }
  return response.json(); // { modelUrl, sourceName, sizeBytes }
}

// #2718 (sub-issue of #2715, "[Tracking] In-app 'Submit feedback' bug
// reports..."): submits a bug report -- form holds an optional `screenshot`
// image blob plus a `metadata` JSON string field (WebGL renderer/vendor,
// browser info, the render-state ring buffer from src/feedback/
// renderStateBuffer.js, optional free-text, submittedAt) -- built by
// src/feedback/submitFeedbackUI.js. Same raw-multipart shape as
// uploadModelFile/createVideoGenerationJob above (a real image blob, not
// something JSON.stringify can carry).
//
// Posts to the Worker endpoint #2719 adds (POST /api/feedback/bug-report).
// Built ahead of that landing, per #2715's own "can be built against a
// stubbed/mocked... endpoint in the meantime if landing out of order" --
// until #2719 merges, this 404s, and the caller surfaces that as an
// ordinary error same as any other failed request here.
export async function submitFeedbackBugReport(form) {
  const response = await apiFetch(`${API_BASE}/feedback/bug-report`, { method: 'POST', body: form });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw apiError(response, body, "Couldn't submit that feedback — higglehaven ran into a problem on its end. Try again in a moment.");
  }
  return response.json();
}

// #1620 (sub-issue of #1616): kicks off an async video-to-3D generation
// job -- framesForm holds up to four view images (fields named 'front',
// 'left', 'back', 'right') extracted client-side from the seller's video,
// per worker/index.js's handleVideoGenerationJobCreate. A raw multipart
// body like uploadModelFile above, not JSON.
export async function createVideoGenerationJob(framesForm) {
  const response = await apiFetch(`${API_BASE}/video-generation-jobs`, { method: 'POST', body: framesForm });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    // #2440: previously `Video generation request failed with HTTP ${response.status}` -- see requestJson's own #2440 comment above.
    throw apiError(response, body, "Couldn't start turning that video into a 3D model — higglehaven ran into a problem on its end. Try again in a moment.");
  }
  return response.json(); // { jobId, status }
}

// #5758: gives a finished model a skeleton and checks it walks (two more of the seller's generations; the server refunds ours).
export async function createAvatarGenerationJob(modelJobId) {
  const response = await apiFetch(`${API_BASE}/avatar-generation-jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelJobId }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw apiError(response, body, "Couldn't start making that into an avatar. Try again in a moment.");
  }
  return response.json(); // { jobId, status, stage, modelUrl, error, createdAt, created }
}
export async function fetchAvatarGenerationJobStatus(jobId) {
  return requestJson(`/avatar-generation-jobs/${encodeURIComponent(jobId)}`);
}

// #5398: one named step of a model attempt, noted for the owner so they can see where first sellers get stuck. Never in the way of the
// flow: it returns nothing, and a refusal, a rate limit or a lost connection is ignored (the sibling server route is
// worker/lib/video-attempt-events.js; the step names are its list).
export function postVideoAttemptStep(attemptKey, step, jobId) {
  apiFetch(`${API_BASE}/video-attempt-events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(jobId ? { attemptKey, step, jobId } : { attemptKey, step }),
  }).catch(() => {});
}

// Polled by the frontend while a video-to-3D job is in flight (the
// backend itself reconciles against the provider directly here, the same
// "not just reporting a possibly-stale local row" shape
// fetchDiditVerificationStatus above already has).
export async function fetchVideoGenerationJobStatus(jobId) {
  return requestJson(`/video-generation-jobs/${encodeURIComponent(jobId)}`); // { jobId, status, modelUrl, error }
}

// #1728: unlike purchaseIdempotencyKey above (scoped by an existing
// instanceId), a brand-new catalog template has no pre-existing resource
// id to scope by -- the closest stable value known before the create
// call is the model the seller already uploaded (modelUrl). The server
// additionally folds in the creating seller's own id (see
// catalogTemplateIdempotencyKey in worker/index.js) the same way #974
// folded buyerBuilderId into the purchase key above, so this only needs
// to vary per modelUrl, not per seller, on this end.
const CATALOG_TEMPLATE_IDEMPOTENCY_TTL_MS = 30 * 60 * 1000;

function catalogTemplateIdempotencyStorageKey(modelUrl) {
  return `higglehaven-catalog-template-idempotency-${modelUrl || 'none'}`;
}

function catalogTemplateIdempotencyKey(modelUrl) {
  const storageKey = catalogTemplateIdempotencyStorageKey(modelUrl);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.key === 'string' && Date.now() - saved.at < CATALOG_TEMPLATE_IDEMPOTENCY_TTL_MS) {
      return saved.key;
    }
  } catch (e) { /* private-browsing/blocked storage, or corrupt value — mint a fresh one below */ }
  const key = crypto.randomUUID();
  try { localStorage.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch (e) { /* ignore */ }
  return key;
}

// Called once a create actually succeeds, so a later, genuinely separate
// creation that happens to reuse the same modelUrl (e.g. the "Duplicate"
// button in src/main.js, or two unrelated products built from the same
// uploaded file) mints its own fresh key instead of colliding with this
// completed one.
export function clearCatalogTemplateIdempotencyKey(modelUrl) {
  try { localStorage.removeItem(catalogTemplateIdempotencyStorageKey(modelUrl)); } catch (e) { /* ignore */ }
}

export async function createCatalogTemplate(template) {
  const { template: created } = await requestJson('/catalog', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...template, idempotencyKey: catalogTemplateIdempotencyKey(template.modelUrl) }),
  });
  clearCatalogTemplateIdempotencyKey(template.modelUrl);
  return created;
}

// #4816: one product as the server holds it now (GET /api/catalog/:id), so a save can start from the live record and not from
// what a page read earlier.
export async function fetchCatalogTemplate(templateId) {
  const { template } = await requestJson(`/catalog/${encodeURIComponent(templateId)}`);
  return template;
}

export async function updateCatalogTemplate(templateId, patch) {
  const { template: updated } = await requestJson(`/catalog/${encodeURIComponent(templateId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return updated;
}

// #5286: a seller's own photos of a product (worker/lib/product-photos.js).
export async function fetchProductPhotos(templateId) {
  const { photos } = await requestJson(`/catalog/${encodeURIComponent(templateId)}/photos`);
  return photos;
}

export async function addProductPhoto(templateId, imageDataUrl) {
  const { photo } = await requestJson(`/catalog/${encodeURIComponent(templateId)}/photos`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ imageDataUrl }),
  });
  return photo;
}

export async function removeProductPhoto(templateId, photoId) {
  await requestJson(`/catalog/${encodeURIComponent(templateId)}/photos/${encodeURIComponent(photoId)}`, { method: 'DELETE' });
}

export async function reorderProductPhotos(templateId, order) {
  await requestJson(`/catalog/${encodeURIComponent(templateId)}/photos`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ order }),
  });
}

// #5265: how many lándlets hold a copy of this product (and how many of them are the seller's own), for the delete confirmation.
export async function fetchCatalogRemovalPreview(templateId) {
  return requestJson(`/catalog/${encodeURIComponent(templateId)}/removal-preview`);
}

export async function deleteCatalogTemplate(templateId) {
  await requestJson(`/catalog/${encodeURIComponent(templateId)}`, { method: 'DELETE' });
}

// #2748 (leaf of #2745's shared-products redesign): "Sell this too" --
// attaches the caller's own listing (price/stock) to a product someone
// else originally uploaded, via the POST /api/catalog/listings endpoint
// #2747 shipped. No idempotency key here unlike createCatalogTemplate
// above -- that one exists specifically for a model-upload retry (the
// upload itself is the slow, droppable step a lost response could repeat);
// this call has no comparably slow prerequisite step worth protecting the
// same way.
// #4346: the same idea as the template key above, scoped by the product being listed: a lost response followed by a
// resubmit of the same form must not create a second listing. The server returns the listing it already made when
// price and stock are unchanged, and treats a changed price or stock as a new attempt.
function catalogListingIdempotencyKey(productId) {
  const storageKey = `higglehaven-catalog-listing-idempotency-${productId}`;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.key === 'string' && Date.now() - saved.at < CATALOG_TEMPLATE_IDEMPOTENCY_TTL_MS) {
      return saved.key;
    }
  } catch (e) { /* private-browsing/blocked storage, or corrupt value — mint a fresh one below */ }
  const key = crypto.randomUUID();
  try { localStorage.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch (e) { /* ignore */ }
  return key;
}

export async function createCatalogListing({ productId, priceCents, stockQuantity, priceTyped, bankPriceCents, shipping }) { // priceTyped: #5812, which of the two prices was typed (absent while the model is off)
  const { template: created } = await requestJson('/catalog/listings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ productId, priceCents, stockQuantity, priceTyped, bankPriceCents, shipping, idempotencyKey: catalogListingIdempotencyKey(productId) }), // shipping: #5894, this listing's own zones and amounts
  });
  return created;
}

// #327: persists the flat thumbnail (a PNG data URL) rendered client-side
// from this template's own 3D model, plus a cheap client-computed
// embedding for it — see src/main.js's persistCatalogThumbnail. Best-
// effort by every caller (this itself just does the request; each call
// site decides how to handle a failure), same "don't block the real
// action on this" posture as the note-numbering claim in the Control
// Room's own artifact.
export async function uploadCatalogTemplateThumbnail(templateId, { imageDataUrl, embedding } = {}) {
  const { imageUrl } = await requestJson(`/catalog/${encodeURIComponent(templateId)}/thumbnail`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ imageDataUrl, embedding }),
  });
  return imageUrl;
}

// #328: turns a builder's free-text prompt into a stored concept image.
// Session-gated and rate-limited server-side (see worker/index.js's own
// comment) — a 503 here means concept-image generation isn't configured on
// this server yet (no OPENAI_API_KEY, same dev-mode-friendly pattern as
// Stripe/Resend elsewhere in this file), and a 429 means this builder has
// hit the per-builder rate limit; both surface as an ordinary thrown Error
// for the caller to show.
export async function generateConceptImage(prompt) {
  const { imageUrl } = await requestJson('/catalog/concept-image', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt }),
  });
  return imageUrl;
}

// #329: ranks the catalog's own stored embeddings (see uploadCatalogTemplateThumbnail
// above) by cosine similarity against a query embedding and returns the
// closest matches, each with a `similarity` score merged in. Unauthenticated
// — read-only over already-public catalog data.
export async function searchCatalogBySimilarity(embedding, limit) {
  const { templates } = await requestJson('/catalog/similarity-search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ embedding, limit }),
  });
  return templates;
}

// Builder-facing notifications (see migrations/0038_notifications.sql) —
// currently only ever produced by a seller changing a placed product's
// dimensions. unreadOnly narrows the list server-side rather than filtering
// client-side, since the same call is used both for the unread badge count
// and (without the flag) the full history list.
// No builderId param — the server derives "whose notifications" from the
// session cookie, never from a client-supplied field.
export async function fetchNotifications({ unreadOnly = false, cursor = null } = {}) {
  const query = new URLSearchParams();
  if (unreadOnly) query.set('unreadOnly', 'true');
  if (cursor) query.set('cursor', cursor);
  return requestJson(`/notifications?${query.toString()}`);
}

// fetchNotifications' own list is now cursor-paginated (issue #320) — a
// builder with more than one page of notifications would still make this
// undercount if it just read that first page's own .length, same shape
// as the bug #245/#288 already fixed for the unread badge specifically.
// This hits a dedicated COUNT query instead, with no page cap at all.
// "My purchases" (#3197): the signed-in account's own receipts, newest first,
// cursor-paginated like fetchNotifications. Server: GET /api/purchases/mine.
export async function fetchMyPurchases({ cursor = null } = {}) {
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  const suffix = query.toString();
  return requestJson(`/purchases/mine${suffix ? `?${suffix}` : ''}`);
}

export async function fetchUnreadNotificationCount() {
  const { count } = await requestJson('/notifications/unread-count');
  return count;
}

export async function markNotificationRead(notificationId) {
  const { notification } = await requestJson(`/notifications/${encodeURIComponent(notificationId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ read: true }),
  });
  return notification;
}

// #3280: removes the caller's own notification (rather than flagging it).
export async function deleteNotification(notificationId) {
  await requestJson(`/notifications/${encodeURIComponent(notificationId)}`, { method: 'DELETE' });
}

// #3280: removes every notice the caller has already read; resolves to the
// number removed.
export async function clearReadNotifications() {
  const { deleted } = await requestJson('/notifications/clear-read', { method: 'POST' });
  return deleted;
}

export async function markAllNotificationsRead() {
  await requestJson('/notifications/mark-all-read', { method: 'POST' });
}

// Friend requests (see migrations/0049_friendships.sql). Each returned
// friendship is already shaped relative to `builderId` — otherLabel,
// direction, otherLandlet — so the frontend never has to figure out "which
// side of this row am I."
// No builderId param — the server derives "whose friendships" from the
// session cookie, never from a client-supplied field.
// #728: the endpoint itself is now cursor-paginated (previously unbounded),
// so this pages through every result internally rather than exposing
// nextCursor to callers — both call sites (renderFriends,
// refreshFriendsBadge) need the complete list, same as fetchAllLandlets/
// fetchAllAuctions page internally for their own always-want-everything
// callers.
export async function fetchFriendships() {
  const all = [];
  let cursor;
  for (;;) {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const { friendships, nextCursor } = await requestJson(`/friendships?${query.toString()}`);
    all.push(...friendships);
    if (!nextCursor) return all;
    cursor = nextCursor;
  }
}

// requesterBuilderId is never sent — the server derives "who's requesting"
// from the session cookie. recipientBuilderId is a genuine reference (who
// the request targets), not a claim of identity, so it stays.
export async function sendFriendRequest(recipientBuilderId) {
  const { friendship } = await requestJson('/friendships', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recipientBuilderId }),
  });
  return friendship;
}

export async function acceptFriendRequest(friendshipId) {
  const { friendship } = await requestJson(`/friendships/${encodeURIComponent(friendshipId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'accepted' }),
  });
  return friendship;
}

export async function removeFriendship(friendshipId) {
  await requestJson(`/friendships/${encodeURIComponent(friendshipId)}`, { method: 'DELETE' });
}

// Direct messages (#1637, see migrations/0120_direct_messages.sql) — a
// thread with one other builder, gated server-side on both sides being
// trust_tier === 'id_verified' and an existing accepted friendship. No
// builderId param on any of these — the server derives "who's sending/
// reading" from the session cookie, same as notifications/friendships.
export async function fetchDirectMessages(withBuilderId, { cursor = null } = {}) {
  const query = new URLSearchParams({ withBuilderId });
  if (cursor) query.set('cursor', cursor);
  return requestJson(`/direct-messages?${query.toString()}`);
}

export async function fetchUnreadDirectMessageCount() {
  const { count } = await requestJson('/direct-messages/unread-count');
  return count;
}

// #1719: same "mint+persist a raw key across a retry of what the client
// considers the same attempt" pattern as purchaseIdempotencyKey above —
// dmComposeInput's text isn't cleared on error (src/main.js's compose-form
// handler), so a dropped response after the message already landed
// server-side invites an innocent resubmit of the exact same text. A much
// shorter TTL than a purchase's 30 minutes: composing a message is low-
// friction enough that an abandoned draft retried minutes later should
// mint a fresh key, not dedupe against a stale one.
const DIRECT_MESSAGE_IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;

function directMessageIdempotencyStorageKey(recipientBuilderId) {
  return `higglehaven-dm-idempotency-${recipientBuilderId}`;
}

function directMessageIdempotencyKey(recipientBuilderId) {
  const storageKey = directMessageIdempotencyStorageKey(recipientBuilderId);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.key === 'string' && Date.now() - saved.at < DIRECT_MESSAGE_IDEMPOTENCY_TTL_MS) {
      return saved.key;
    }
  } catch (e) { /* private-browsing/blocked storage, or corrupt value — mint a fresh one below */ }
  const key = crypto.randomUUID();
  try { localStorage.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch (e) { /* ignore */ }
  return key;
}

// Called once a send to this recipient actually succeeds (see
// src/main.js's compose-form handler) so the NEXT message mints its own
// fresh key instead of colliding with this completed one.
export function clearDirectMessageIdempotencyKey(recipientBuilderId) {
  try { localStorage.removeItem(directMessageIdempotencyStorageKey(recipientBuilderId)); } catch (e) { /* ignore */ }
}

export async function sendDirectMessage(recipientBuilderId, text) {
  const { message } = await requestJson('/direct-messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recipientBuilderId, text, idempotencyKey: directMessageIdempotencyKey(recipientBuilderId) }),
  });
  return message;
}

export async function markDirectMessagesRead(withBuilderId) {
  await requestJson('/direct-messages/mark-read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ withBuilderId }),
  });
}

// Order threads (#5600, leaf 3 of #5596 is #5602): the messages between a buyer and a seller about one order. The
// server finds the thread from the order, answers 404 to anyone who is not one of its two people, and says in its own
// words why a send is refused (a limit with when it lifts, a closed date, a block), so these pass its message through.
export async function openOrderThread(order) {
  const { thread } = await requestJson('/order-threads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(order),
  });
  return thread;
}

export async function fetchOrderThreadMessages(threadId, { cursor = null } = {}) {
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return requestJson(`/order-threads/${encodeURIComponent(threadId)}/messages${suffix}`);
}

export async function sendOrderThreadMessage(threadId, text, idempotencyKey) {
  const { message } = await requestJson(`/order-threads/${encodeURIComponent(threadId)}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, idempotencyKey }),
  });
  return message;
}

export async function markOrderThreadRead(threadId) {
  await requestJson(`/order-threads/${encodeURIComponent(threadId)}/read`, { method: 'POST' });
}

// #5603: report a message the other person wrote in this thread (the server copies it and the few around it for an admin and
// tells the other person nothing), and block them from inside the thread without the page being handed their account id.
export async function reportOrderThreadMessage(threadId, messageId) {
  const { reportId } = await requestJson(`/order-threads/${encodeURIComponent(threadId)}/report`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messageId }),
  });
  return reportId;
}

export async function blockOrderThreadPerson(threadId) {
  await requestJson(`/order-threads/${encodeURIComponent(threadId)}/block`, { method: 'POST' });
}

// Landlet versions (see docs/API.md's "Landlet drafts"/"Landlet versions") —
// snapshots of where a landlet's products are placed (position/rotation; the
// products themselves stay live, so a seller's edit shows in a published
// version and the builder is notified, #797), separate from the
// mutable placed_instances rows a builder is actively editing. A landlet's
// activeVersionId points at whichever snapshot (if any) shoppers see; a
// landlet that's never been published has none, and Shop mode falls back to
// showing the live draft in that case (see loadShopLandletInstances).
export async function fetchLandletVersions(landletId, { limit, cursor } = {}) {
  const query = new URLSearchParams();
  if (limit) query.set('limit', String(limit));
  if (cursor) query.set('cursor', cursor);
  const qs = query.toString();
  return requestJson(`/landlets/${encodeURIComponent(landletId)}/versions${qs ? `?${qs}` : ''}`);
}

// #1721: same #473 pattern as purchaseIdempotencyKey above -- a lost
// response after this POST already landed (a network drop, not a
// double-click: the Publish button already disables itself for the
// duration, same as every other owner-gated save in this file) looks,
// from here, identical to the request never having reached the server at
// all, and naturally invites clicking Publish again. Persisting one key
// per landlet means that retry reuses the same key the server dedupes on
// (see versionIdempotencyKey in worker/index.js), while a genuinely later
// Publish of the same landlet still gets its own fresh one, since
// clearVersionIdempotencyKey below is called once a save actually
// succeeds.
const VERSION_IDEMPOTENCY_TTL_MS = 30 * 60 * 1000;

function versionIdempotencyStorageKey(landletId) {
  return `higglehaven-version-idempotency-${landletId}`;
}

function versionIdempotencyKey(landletId) {
  const storageKey = versionIdempotencyStorageKey(landletId);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.key === 'string' && Date.now() - saved.at < VERSION_IDEMPOTENCY_TTL_MS) {
      return saved.key;
    }
  } catch (e) { /* private-browsing/blocked storage, or corrupt value — mint a fresh one below */ }
  const key = crypto.randomUUID();
  try { localStorage.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch (e) { /* ignore */ }
  return key;
}

export function clearVersionIdempotencyKey(landletId) {
  try { localStorage.removeItem(versionIdempotencyStorageKey(landletId)); } catch (e) { /* ignore */ }
}

// #2249: same #1721/#1726 reasoning as versionIdempotencyKey above, just for
// PUT /landlets/:id/draft's own auto-version side effect (the "Restore to
// Editor" action) -- that endpoint already reads and dedupes on a
// client-supplied idempotencyKey (#1726/#2184), but replaceLandletDraft
// never sent one, so a dropped-response retry of a restore minted a fully
// duplicate version every time. Own storage key (not shared with the
// Publish flow's) since the two actions can be retried independently.
function draftIdempotencyStorageKey(landletId) {
  return `higglehaven-draft-idempotency-${landletId}`;
}

function draftIdempotencyKey(landletId) {
  const storageKey = draftIdempotencyStorageKey(landletId);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.key === 'string' && Date.now() - saved.at < VERSION_IDEMPOTENCY_TTL_MS) {
      return saved.key;
    }
  } catch (e) { /* private-browsing/blocked storage, or corrupt value — mint a fresh one below */ }
  const key = crypto.randomUUID();
  try { localStorage.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch (e) { /* ignore */ }
  return key;
}

export function clearDraftIdempotencyKey(landletId) {
  try { localStorage.removeItem(draftIdempotencyStorageKey(landletId)); } catch (e) { /* ignore */ }
}

// Snapshots the landlet's *current* placement layout as a new
// version — this alone doesn't change what shoppers see (see
// activateLandletVersion); "Publish" in the UI does both in sequence.
export async function saveLandletVersion(landletId, { name, metadata } = {}) {
  const { version } = await requestJson(`/landlets/${encodeURIComponent(landletId)}/versions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, metadata, idempotencyKey: versionIdempotencyKey(landletId) }),
  });
  return version;
}

// Version metadata plus its snapshotted `instances` array (same shape as an
// ordinary placed instance — see worker/index.js's versionInstanceFromRow —
// so it can be handed straight to createMeshForInstance or replaceLandletDraft).
export async function fetchLandletVersion(landletId, versionId) {
  const { version } = await requestJson(`/landlets/${encodeURIComponent(landletId)}/versions/${encodeURIComponent(versionId)}`);
  return version;
}

// Points the landlet's activeVersionId at an existing snapshot — the
// builder's own live draft is untouched, only what Shop mode shows changes.
// #4094: the signed-in builder's own archived lándlet versions (a lándlet released for inactivity keeps its
// builder's versions), and adding one to a lándlet they own as a new saved version. Neither changes the live
// draft or the active version.
export async function fetchArchivedVersions() {
  return requestJson('/builders/me/archived-versions'); // { archivedVersions }
}

export async function restoreArchivedVersion(versionId, landletId) {
  return requestJson(`/builders/me/archived-versions/${encodeURIComponent(versionId)}/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' }, // #4673: the server refuses a body that does not say it is JSON (415)
    body: JSON.stringify({ landletId }),
  }); // { version }
}

export async function activateLandletVersion(landletId, versionId) {
  return requestJson(`/landlets/${encodeURIComponent(landletId)}/versions/${encodeURIComponent(versionId)}/activate`, {
    method: 'POST',
  });
}

// Atomically replaces the landlet's entire live draft (every placed
// instance) with `instances` — used to restore an older version into the
// editor. Always creates a new version snapshot of its own as a side effect
// (even restoring counts as a save), giving a clean audit trail back to
// "restored from Version N" rather than silently overwriting history.
export async function replaceLandletDraft(landletId, { instances, versionName, versionMetadata } = {}) {
  return requestJson(`/landlets/${encodeURIComponent(landletId)}/draft`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ instances, versionName, versionMetadata, idempotencyKey: draftIdempotencyKey(landletId) }),
  });
}

// Bundles (see migrations/0039_bundles.sql) — a saved, named group of items
// a builder can stamp down together later, in the exact relative-offset
// shape (dx/dy/dz + rotation + crop + scale per item) placeClipboardItems
// already consumes for an ordinary Paste, so a fetched bundle's `items` can
// be handed straight to enterPlacementMode({ type: 'clipboard', items })
// with no translation. Private to the owning builder.
// No builderId param — the server derives "whose bundles" from the session
// cookie, never from a client-supplied field.
// #1035: GET /api/bundles is cursor-paginated (#751) at 100 per page, but
// every caller here wants the builder's whole saved-bundle set for the
// picker — same "one page silently truncates past 100" shape #186/#190
// already fixed for landlets/auctions, just applied in-place here (rather
// than a separate fetchAll* export) since no caller ever wants only the
// first page.
// #4859: the names of the bundles this builder has saved or listed this session, kept current by every call below that
// reads or changes one, so a placed copy's card can be titled with its saved name (src/build/scene.js) without a second
// fetch and without going stale after a rename.
export const savedBundleNames = new Map();

export async function fetchBundles() {
  const all = [];
  let cursor;
  for (;;) {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const { bundles, nextCursor } = await requestJson(`/bundles?${query.toString()}`);
    all.push(...bundles);
    for (const b of bundles) savedBundleNames.set(b.bundleId, b.name);
    if (!nextCursor) return all;
    cursor = nextCursor;
  }
}

// #1720: same shape as purchaseIdempotencyKey above (#473/#974) — persist
// a key across a retry of what the caller considers the same save attempt
// (most commonly a dropped response after the server's INSERT already
// landed, leading to a second "Save bundle" click with the same content).
// There's no pre-existing id to key the storage entry off of the way
// purchaseIdempotencyKey keys off instanceId (a bundle doesn't exist yet
// at the point this key is minted), so the exact content being saved
// (name + items) is the stable anchor instead — distinguishing a genuine
// retry of this save from an unrelated, differently-named/shaped one. A
// short TTL, not purchase's 30 minutes: an abandoned-then-resumed checkout
// tab is a real scenario this reuses the pattern from, but there's no
// equivalent "came back to finish this later" case for a bundle save, so
// this only needs to outlive an immediate retry, not a long gap.
const BUNDLE_IDEMPOTENCY_TTL_MS = 2 * 60 * 1000;

function bundleIdempotencyStorageKey(name, items) {
  return `higglehaven-bundle-idempotency-${name}:${JSON.stringify(items)}`;
}

function bundleIdempotencyKey(name, items) {
  const storageKey = bundleIdempotencyStorageKey(name, items);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.key === 'string' && Date.now() - saved.at < BUNDLE_IDEMPOTENCY_TTL_MS) {
      return saved.key;
    }
  } catch (e) { /* private-browsing/blocked storage, or corrupt value — mint a fresh one below */ }
  const key = crypto.randomUUID();
  try { localStorage.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch (e) { /* ignore */ }
  return key;
}

// Called once a bundle save actually succeeds (see src/main.js's Save
// Bundle handler) so a later, genuinely new bundle that happens to reuse
// the same name+items doesn't collide with this already-completed one.
export function clearBundleIdempotencyKey(name, items) {
  try { localStorage.removeItem(bundleIdempotencyStorageKey(name, items)); } catch (e) { /* ignore */ }
}

export async function createBundle({ name, items, shared }) {
  const { bundle } = await requestJson('/bundles', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, items, shared, idempotencyKey: bundleIdempotencyKey(name, items) }),
  });
  clearBundleIdempotencyKey(name, items);
  if (bundle?.bundleId) savedBundleNames.set(bundle.bundleId, bundle.name);
  return bundle;
}

// A partial update — only send the fields actually changing (see the
// worker's own PATCH handler, which treats each of name/shared
// independently and leaves the other untouched when omitted).
export async function updateBundle(bundleId, patch) {
  const { bundle } = await requestJson(`/bundles/${encodeURIComponent(bundleId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (bundle?.bundleId) savedBundleNames.set(bundle.bundleId, bundle.name);
  return bundle;
}

// #4769: report another builder's shared bundle to the team (silent to its author).
export async function reportBundle(bundleId, reason) {
  await requestJson(`/bundles/${encodeURIComponent(bundleId)}/reports`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reason ? { reason } : {}), // the optional reason a person gave (#4769)
  });
}

// The community tab: every builder's shared bundles, not just one
// builder's — a separate listing from fetchBundles(builderId), not a
// filtered version of it (see the worker's own GET handler). Paginated
// the same way fetchBundles() is (#1035) — the platform-wide shared pool
// is exactly as likely to cross 100 as any one builder's own bundles.
export async function fetchSharedBundles() {
  const all = [];
  let cursor;
  for (;;) {
    const query = new URLSearchParams({ shared: 'true', limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const { bundles, nextCursor } = await requestJson(`/bundles?${query.toString()}`);
    all.push(...bundles);
    // #4859: another builder's shared bundle placed here is titled by its name too.
    for (const b of bundles) savedBundleNames.set(b.bundleId, b.name);
    if (!nextCursor) return all;
    cursor = nextCursor;
  }
}

export async function deleteBundle(bundleId) {
  await requestJson(`/bundles/${encodeURIComponent(bundleId)}`, { method: 'DELETE' });
}

// Community sign posts (see migrations/0041_community_signs.sql) — nested
// under the sign's own instanceId, not a top-level collection, since a post
// never exists independent of the sign it's on.
export async function fetchSignPosts(instanceId) {
  return requestJson(`/instances/${encodeURIComponent(instanceId)}/posts`);
}

// #1718: same "a lost response looks identical to never having reached the
// server" protection as calendarEventIdempotencyKey below (#1716) / the
// purchase flow's own purchaseIdempotencyKey (#473) — a dropped POST
// response and the innocent manual retry it invites would otherwise create
// a second, fully duplicate sign_posts row. Scoped per instanceId only --
// #1830 made posting require a session, but there's no need to additionally
// namespace this cache key by user id the way #974 did for purchases: this
// key only ever lives in one browser's own localStorage, cleared on
// success, so a deliberate second, distinct post to the SAME sign shortly
// after mints its own fresh key instead of colliding with the first.
const SIGN_POST_IDEMPOTENCY_TTL_MS = 30 * 60 * 1000;

function signPostIdempotencyStorageKey(instanceId) {
  return `higglehaven-sign-post-idempotency-${instanceId}`;
}

function signPostIdempotencyKey(instanceId) {
  const storageKey = signPostIdempotencyStorageKey(instanceId);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.key === 'string' && Date.now() - saved.at < SIGN_POST_IDEMPOTENCY_TTL_MS) {
      return saved.key;
    }
  } catch (e) { /* private-browsing/blocked storage, or corrupt value — mint a fresh one below */ }
  const key = crypto.randomUUID();
  try { localStorage.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch (e) { /* ignore */ }
  return key;
}

function clearSignPostIdempotencyKey(instanceId) {
  try { localStorage.removeItem(signPostIdempotencyStorageKey(instanceId)); } catch (e) { /* ignore */ }
}

// #1830: authorLabel is no longer a param here -- the server always
// derives it from the posting user's own session now, so there's nothing
// for this call to send.
export async function createSignPost(instanceId, { text }) {
  const { post } = await requestJson(`/instances/${encodeURIComponent(instanceId)}/posts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, idempotencyKey: signPostIdempotencyKey(instanceId) }),
  });
  clearSignPostIdempotencyKey(instanceId);
  return post;
}

// #2388: `category` is required server-side on a moderation delete (admin
// override or the landlet-owner moderation path) and ignored/unread on an
// author's own self-delete (that branch never calls readJson at all) -- so
// it's an optional param here, sent only when the caller is the moderation
// UI, not the author's own "delete my post" button.
export async function deleteSignPost(instanceId, postId, { category } = {}) {
  await requestJson(`/instances/${encodeURIComponent(instanceId)}/posts/${encodeURIComponent(postId)}`, {
    method: 'DELETE',
    ...(category ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ category }) } : {}),
  });
}

// #4722: report another person's sign note to the team (silent to its author).
export async function reportSignPost(instanceId, postId, reason) {
  await requestJson(`/instances/${encodeURIComponent(instanceId)}/posts/${encodeURIComponent(postId)}/reports`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reason ? { reason } : {}), // the optional reason a person gave (#4769)
  });
}

// #4768: report another person's calendar event to the team (silent to its organiser).
export async function reportCalendarEvent(instanceId, eventId, reason) {
  await requestJson(`/instances/${encodeURIComponent(instanceId)}/events/${encodeURIComponent(eventId)}/reports`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reason ? { reason } : {}), // the optional reason a person gave (#4769)
  });
}

// #1830: lets a shopper edit their own previously-posted note (gated
// author-only server-side — see handleSignPosts' own PATCH branch).
export async function editSignPost(instanceId, postId, { text }) {
  const { post } = await requestJson(`/instances/${encodeURIComponent(instanceId)}/posts/${encodeURIComponent(postId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  return post;
}

// Community calendar events (see migrations/0042_community_calendar.sql) —
// same nested-under-the-instance shape as sign posts above, for the same
// reason.
export async function fetchCalendarEvents(instanceId) {
  return requestJson(`/instances/${encodeURIComponent(instanceId)}/events`);
}

// authorLabel is not accepted here — docs/SPEC.md §6 calls calendar events
// "builder-authored" (unlike sign posts' anonymous shopper authorLabel),
// so the server derives it from the logged-in, landlet-owning builder's
// own profile instead of trusting client-supplied free text.

// #1716: same "a lost response looks identical to never having reached the
// server" protection as purchaseIdempotencyKey above (#473) — a dropped
// POST response and the innocent manual retry it invites would otherwise
// create a second, fully duplicate calendar event that independently
// re-fires its own one-shot trigger effect. Scoped per instanceId (not
// globally), and cleared on success below, so a deliberate second, distinct
// event for the SAME instance shortly after mints its own fresh key instead
// of colliding with the first.
const CALENDAR_EVENT_IDEMPOTENCY_TTL_MS = 30 * 60 * 1000;

function calendarEventIdempotencyStorageKey(instanceId) {
  return `higglehaven-calendar-event-idempotency-${instanceId}`;
}

function calendarEventIdempotencyKey(instanceId) {
  const storageKey = calendarEventIdempotencyStorageKey(instanceId);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.key === 'string' && Date.now() - saved.at < CALENDAR_EVENT_IDEMPOTENCY_TTL_MS) {
      return saved.key;
    }
  } catch (e) { /* private-browsing/blocked storage, or corrupt value — mint a fresh one below */ }
  const key = crypto.randomUUID();
  try { localStorage.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch (e) { /* ignore */ }
  return key;
}

function clearCalendarEventIdempotencyKey(instanceId) {
  try { localStorage.removeItem(calendarEventIdempotencyStorageKey(instanceId)); } catch (e) { /* ignore */ }
}

export async function createCalendarEvent(instanceId, { text, scheduledAt } = {}) {
  const { event } = await requestJson(`/instances/${encodeURIComponent(instanceId)}/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, scheduledAt, idempotencyKey: calendarEventIdempotencyKey(instanceId) }),
  });
  clearCalendarEventIdempotencyKey(instanceId);
  return event;
}

// #2388: same optional-category shape as deleteSignPost above -- required
// server-side on a moderation delete, unread on the author's own self-delete.
export async function deleteCalendarEvent(instanceId, eventId, { category } = {}) {
  await requestJson(`/instances/${encodeURIComponent(instanceId)}/events/${encodeURIComponent(eventId)}`, {
    method: 'DELETE',
    ...(category ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ category }) } : {}),
  });
}

// #1975: lets an event's own author edit it directly (gated author-only
// server-side — see handleCalendarEvents' own PATCH branch), independent
// of who currently owns the hosting landlet. Only sends the fields the
// caller actually passed, same reasoning as editProductReview — an omitted
// field keeps its existing value server-side rather than needing to be
// resent; `scheduledAt: null` explicitly clears an existing schedule.
export async function editCalendarEvent(instanceId, eventId, { text, scheduledAt } = {}) {
  const body = {};
  if (text !== undefined) body.text = text;
  if (scheduledAt !== undefined) body.scheduledAt = scheduledAt;
  const { event } = await requestJson(`/instances/${encodeURIComponent(instanceId)}/events/${encodeURIComponent(eventId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return event;
}

// The one-shot creative-tool trigger (docs/SPEC.md §6's own "scheduled
// confetti-cannon" example) — see docs/API.md's "Community calendar" for
// why this is idempotent and safe to call speculatively any time a
// calendar's events are loaded, not just once a builder is sure it's due.
export async function triggerCalendarEvent(instanceId, eventId) {
  return requestJson(`/instances/${encodeURIComponent(instanceId)}/events/${encodeURIComponent(eventId)}/trigger`, { method: 'POST' });
}

// Placed instance backup chains (#2050/#2051, see docs/API.md's "Placed
// instance backup chains") — an ordered list of replacement products for
// one specific placed instance, consulted server-side the moment its
// currently-active product sells out. Nested under the instance itself,
// same reasoning as sign posts/calendar events just above.
export async function fetchInstanceBackups(instanceId) {
  return requestJson(`/instances/${encodeURIComponent(instanceId)}/backups`);
}

export async function addInstanceBackup(instanceId, { templateId }) {
  const { backup } = await requestJson(`/instances/${encodeURIComponent(instanceId)}/backups`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ templateId }),
  });
  return backup;
}

// order is the full, current set of this instance's own backupIds, in the
// desired new order — the endpoint itself rejects anything else (a partial
// list, a stray id) with a 400, so there's no partial-reorder call to
// support here.
export async function reorderInstanceBackups(instanceId, order) {
  return requestJson(`/instances/${encodeURIComponent(instanceId)}/backups`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ order }),
  });
}

export async function deleteInstanceBackup(instanceId, backupId) {
  await requestJson(`/instances/${encodeURIComponent(instanceId)}/backups/${encodeURIComponent(backupId)}`, { method: 'DELETE' });
}

// #2987 (3/5 of #2305): the signed-in builder's own pending-restoration
// slots -- placed products removed from their land because the seller was
// suspended (#2986) -- and the permanent-clear action that discards one.
export async function fetchPendingRestorations() {
  const { pendingRestorations } = await requestJson('/instances/pending-restoration');
  return pendingRestorations;
}

export async function clearPendingRestoration(snapshotId) {
  await requestJson(`/instances/pending-restoration/${encodeURIComponent(snapshotId)}`, { method: 'DELETE' });
}

// Product reviews (see migrations/0048_product_reviews_on_template.sql) —
// nested under the catalog *template* (the product itself), not under any
// one placed instance of it, so the same review list is shared by every
// placement of that product. GET's response also carries
// averageRating/count so callers don't need to recompute them from the raw
// list.
export async function fetchProductReviews(templateId) {
  return requestJson(`/catalog/${encodeURIComponent(templateId)}/reviews`);
}

// #2422: same "a lost response looks identical to never having reached the
// server" protection as signPostIdempotencyKey/calendarEventIdempotencyKey
// above -- a dropped POST response and the innocent manual retry it
// invites would otherwise either fail the eligibility check the first
// attempt already consumed, or silently create a second, distinct review
// against a different eligible purchase of the same product. Scoped per
// templateId only, same reasoning as those two: this key only ever lives
// in one browser's own localStorage, cleared on success.
const PRODUCT_REVIEW_IDEMPOTENCY_TTL_MS = 30 * 60 * 1000;

function productReviewIdempotencyStorageKey(templateId) {
  return `higglehaven-product-review-idempotency-${templateId}`;
}

function productReviewIdempotencyKey(templateId) {
  const storageKey = productReviewIdempotencyStorageKey(templateId);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.key === 'string' && Date.now() - saved.at < PRODUCT_REVIEW_IDEMPOTENCY_TTL_MS) {
      return saved.key;
    }
  } catch (e) { /* private-browsing/blocked storage, or corrupt value — mint a fresh one below */ }
  const key = crypto.randomUUID();
  try { localStorage.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch (e) { /* ignore */ }
  return key;
}

function clearProductReviewIdempotencyKey(templateId) {
  try { localStorage.removeItem(productReviewIdempotencyStorageKey(templateId)); } catch (e) { /* ignore */ }
}

// #1113: authorLabel is no longer accepted here -- the server derives it
// from the session (closing #893's spoofing gap), so a caller needs a real
// session (ensureBuilderIdentity()) before this will ever succeed.
export async function createProductReview(templateId, { rating, text, purchaseId } = {}) {
  const { review } = await requestJson(`/catalog/${encodeURIComponent(templateId)}/reviews`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rating, text, ...(purchaseId ? { purchaseId } : {}), idempotencyKey: productReviewIdempotencyKey(templateId) }),
  });
  clearProductReviewIdempotencyKey(templateId);
  return review;
}

// #2388: same optional-category shape as deleteSignPost/deleteCalendarEvent
// above -- required server-side on a moderation delete (admin, seller, or
// the anonymous/orphaned-template fallback), unread on the author's own
// self-delete.
export async function deleteProductReview(templateId, reviewId, { category } = {}) {
  await requestJson(`/catalog/${encodeURIComponent(templateId)}/reviews/${encodeURIComponent(reviewId)}`, {
    method: 'DELETE',
    ...(category ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ category }) } : {}),
  });
}

// #1975: author-only -- PATCH 403s with "Not your review" for anyone else's
// review. Only sends the fields the caller actually passed, so a caller
// fixing just the rating doesn't have to resend the existing text (and vice
// versa) -- the server keeps an omitted field as-is.
export async function editProductReview(templateId, reviewId, { rating, text } = {}) {
  const body = {};
  if (rating !== undefined) body.rating = rating;
  if (text !== undefined) body.text = text;
  const { review } = await requestJson(`/catalog/${encodeURIComponent(templateId)}/reviews/${encodeURIComponent(reviewId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return review;
}

// Seller feedback (issue #1096) — distinct from product reviews above:
// rates a specific seller's own service for one specific purchase from
// them, rather than the product itself. GET's response carries
// averageRating/count for the same "callers don't need to recompute it"
// reasoning fetchProductReviews' own comment gives.
// #3680: the storefront names of some sellers, for the name on a product's card.
// Server: GET /api/sellers?ids=a,b, `{ sellers: [{ sellerId, label, ... }] }`
// (public; a seller that has closed their shop is simply not in the answer).
export async function fetchSellerLabels(sellerIds) {
  const ids = [...new Set(sellerIds.filter(Boolean))];
  if (ids.length === 0) return {};
  const { sellers } = await requestJson(`/sellers?ids=${ids.map(encodeURIComponent).join(',')}`);
  return Object.fromEntries(sellers.map((seller) => [seller.sellerId, seller.label]));
}

// #4375: label plus how well the seller is rated, for the product card's seller line.
// { [sellerId]: { label, ratingAverage, ratingCount } }
export async function fetchSellerSummaries(sellerIds) {
  const ids = [...new Set(sellerIds.filter(Boolean))];
  if (ids.length === 0) return {};
  const { sellers } = await requestJson(`/sellers?ids=${ids.map(encodeURIComponent).join(',')}`);
  return Object.fromEntries(sellers.map((seller) => [seller.sellerId, {
    label: seller.label,
    ratingAverage: seller.ratingAverage ?? null,
    ratingCount: seller.ratingCount ?? 0,
  }]));
}

export async function fetchSellerFeedback(sellerId) {
  return requestJson(`/sellers/${encodeURIComponent(sellerId)}/feedback`);
}

// "Report a problem" on a purchase (#3199). Server: POST /api/purchases/:id/dispute,
// `{ autoResolved, purchase }`; a 409 means the purchase was already paid out.
export async function disputePurchase(purchaseId) {
  return requestJson(`/purchases/${encodeURIComponent(purchaseId)}/dispute`, { method: 'POST' });
}

export async function createSellerFeedback(purchaseId, { rating, text } = {}) {
  const { feedback } = await requestJson(`/purchases/${encodeURIComponent(purchaseId)}/feedback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rating, text }),
  });
  return feedback;
}

// "My purchases" (#3198): author-direct edit/delete of one's own seller
// feedback (PATCH/DELETE /api/purchases/:id/feedback, #1975). Errors carry
// error.status so the panel can tell 409 (changed concurrently) apart.
export async function editSellerFeedback(purchaseId, { rating, text } = {}) {
  const { feedback } = await requestJson(`/purchases/${encodeURIComponent(purchaseId)}/feedback`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rating, text }),
  });
  return feedback;
}

export async function deleteSellerFeedback(purchaseId) {
  return requestJson(`/purchases/${encodeURIComponent(purchaseId)}/feedback`, { method: 'DELETE' });
}

// Land acquisition auctions (see migrations/0045_auctions.sql). builderId is
// never sent — the server derives "who's starting this auction" from the
// session cookie (and requires it to be the landlet's current owner).
export async function startAuction(landletId, { startingBidCents, durationHours } = {}) {
  const { auction } = await requestJson(`/landlets/${encodeURIComponent(landletId)}/auction`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ startingBidCents, durationHours }),
  });
  return auction;
}

export async function fetchAuctions({ status, landletId } = {}) {
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (landletId) params.set('landletId', landletId);
  const query = params.toString();
  const { auctions } = await requestJson(`/auctions${query ? `?${query}` : ''}`);
  return auctions;
}

// Pages through every matching auction regardless of how many are active
// at once — unlike fetchAuctions above (one page, drops nextCursor).
// Mirrors fetchAllLandlets's own pattern (#186 fixed this same silent-
// truncation shape for the Land Cap panel): a caller browsing the world's
// full active-auction list, not just one landlet's own, needs the true
// total rather than an arbitrary first 100.
export async function fetchAllAuctions(params = {}) {
  const all = [];
  let cursor;
  for (;;) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== null && value !== undefined) query.set(key, value);
    }
    query.set('limit', '100');
    if (cursor) query.set('cursor', cursor);
    const { auctions, nextCursor } = await requestJson(`/auctions?${query.toString()}`);
    all.push(...auctions);
    if (!nextCursor) return all;
    cursor = nextCursor;
  }
}

export async function fetchAuction(auctionId) {
  const { auction } = await requestJson(`/auctions/${encodeURIComponent(auctionId)}`);
  return auction;
}

// The list is capped at 200 rows server-side (no pagination) — totalCount
// comes from a dedicated, uncapped COUNT so callers can tell when the cap
// actually truncates something (same fix already applied to purchases'
// fetchPurchases above).
export async function fetchAuctionBids(auctionId) {
  const { bids, totalCount } = await requestJson(`/auctions/${encodeURIComponent(auctionId)}/bids`);
  return { bids, totalCount };
}

// builderId is never sent — the server derives "who's bidding" from the
// session cookie, never from a client-supplied field.
export async function placeBid(auctionId, { amountCents }) {
  const { bid } = await requestJson(`/auctions/${encodeURIComponent(auctionId)}/bids`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ amountCents }),
  });
  return bid;
}

export async function resolveAuctionNow(auctionId) {
  const { auction } = await requestJson(`/auctions/${encodeURIComponent(auctionId)}/resolve`, { method: 'POST' });
  return auction;
}

// Buying a priced, placed product (migrations/0051_purchases.sql). Most
// sellers have no Stripe Connect account (or haven't finished onboarding),
// in which case this stays exactly the dev-mode simulation it always was —
// no real payment, but the real commission math still credits the
// builder, completing the earning loop land cap (migrations/0050) is
// normalized against. For a seller who HAS fully connected (#452), this
// instead returns `{ requiresPayment: true, clientSecret, paymentIntentId,
// publishableKey }` — the caller must collect real payment via Stripe
// Elements (see runCheckoutFlow in src/main.js) and then call
// finalizePurchase below once Stripe confirms it succeeded, before the
// purchase is actually recorded (#453).
// #473: a lost response after Stripe already created a real PaymentIntent
// (a network drop between the server and this browser, not a Stripe-side
// failure) looks, from here, identical to the request never having
// reached the server at all — the buyer just sees an error and naturally
// tries "Buy" again. Persisting one key per instance (not globally) means
// that retry reuses the same key the server forwards to Stripe (see
// purchaseIdempotencyKey in worker/index.js), while a genuine, separate
// later purchase of the SAME item still gets its own fresh one, since
// clearPurchaseIdempotencyKey below is called once a purchase actually
// finalizes. The TTL is a safety net against a key stuck forever behind
// an abandoned tab or a browser crash mid-checkout.
const PURCHASE_IDEMPOTENCY_TTL_MS = 30 * 60 * 1000;

function purchaseIdempotencyStorageKey(instanceId) {
  return `higglehaven-purchase-idempotency-${instanceId}`;
}

function purchaseIdempotencyKey(instanceId) {
  const storageKey = purchaseIdempotencyStorageKey(instanceId);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.key === 'string' && Date.now() - saved.at < PURCHASE_IDEMPOTENCY_TTL_MS) {
      return saved.key;
    }
  } catch (e) { /* private-browsing/blocked storage, or corrupt value — mint a fresh one below */ }
  const key = crypto.randomUUID();
  try { localStorage.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch (e) { /* ignore */ }
  return key;
}

// Called once a purchase of this instance actually finalizes (see
// src/main.js's Buy handler) so the NEXT purchase attempt — a real,
// separate one, whether of this same item again or after this one simply
// expired off the shop floor — mints its own fresh key instead of
// colliding with this completed one.
export function clearPurchaseIdempotencyKey(instanceId) {
  try { localStorage.removeItem(purchaseIdempotencyStorageKey(instanceId)); } catch (e) { /* ignore */ }
}

// #3946: what Buy would do, read-only: `paysWithCard` says whether the purchase
// opens a card payment or completes on the spot. Creates and charges nothing.
export async function getPurchaseQuote(instanceId) {
  return requestJson(`/instances/${encodeURIComponent(instanceId)}/purchase-quote`);
}

// #4958: the figure a shipped product costs this signed-in buyer, shipping included, for their saved default address (the product
// card's price). Answers `shippingIncluded: { totalCents }` only when the server's shipping switch is on and there is one to
// say; never the address. Asked apart from Buy's own quote so looking at products does not use up its allowance.
export async function getPurchasePriceForMe(instanceId) {
  return requestJson(`/instances/${encodeURIComponent(instanceId)}/purchase-quote?priceForMe=1`);
}

// #5140: what this purchase costs by card and by bank, so the sheet can offer the choice before any payment exists. Takes what the
// purchase takes and creates nothing. The server answers 404 while the payment switch is off; the caller then offers no choice.
export async function getPurchasePayWays(instanceId, { quantity, shippingAddress, taxZip } = {}) {
  return requestJson(`/instances/${encodeURIComponent(instanceId)}/pay-ways`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ quantity, shippingAddress, ...(taxZip ? { taxZip } : {}) }),
  });
}

export async function purchaseInstance(instanceId, { quantity, buyerLabel, expectedUnitPriceCents, shippingAddress, taxZip, paymentMethod, payOnTab } = {}) {
  return requestJson(`/instances/${encodeURIComponent(instanceId)}/purchase`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // #4456: the price the shopper saw; the server refuses, uncharged, if it has changed since.
    // #4599: where a shipped product goes (left out for a digital good); the server checks it and keeps a copy on the order.
    // #5116: the one ZIP a sale with no address on file is taxed at (only sent after the server asked for it; left out otherwise).
    // #5140: how the shopper chose to pay, sent only when the sheet offered the choice (nothing is sent while the switch is off).
    body: JSON.stringify({ quantity, buyerLabel, expectedUnitPriceCents, shippingAddress, ...(taxZip ? { taxZip } : {}), ...(paymentMethod ? { paymentMethod } : {}), ...(payOnTab ? { payOnTab: true } : {}), idempotencyKey: purchaseIdempotencyKey(instanceId) }),
  });
}

// Called once stripe.confirmCardPayment resolves successfully client-side
// — the server independently re-verifies the PaymentIntent actually
// succeeded (via Stripe's own API, using our secret key) before writing
// the purchases row and crediting the builder, rather than trusting that
// client-side signal on its own (#453).
// #454: deliveryConfirmUrl is only present for a physical (non-digital-
// good) real-money purchase — the buyer's only chance to ever see this
// link, since the server never stores the raw token, only its hash (see
// buildDeliveryConfirmFields in worker/index.js). Returned alongside
// `purchase` rather than folded into it since it's this ONE checkout's
// own one-time credential, not a durable field of the purchase record.
export async function finalizePurchase(paymentIntentId) {
  const { purchase, deliveryConfirmUrl, purchases, deliveryConfirmUrls, processing, bankPayment } = await requestJson('/purchases/finalize', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paymentIntentId }),
  });
  // #4666: a basket payment answers `purchases` and one delivery link per physical line instead of `purchase`.
  // #5140: a bank payment that has started but not arrived answers `processing` and what it is for instead of a purchase.
  return { purchase, deliveryConfirmUrl, purchases, deliveryConfirmUrls, ...(processing ? { processing: true, bankPayment } : {}) };
}

// #4666 slice 2: starts the one card payment for the whole basket (POST /api/basket/checkout, #4614). `expected` is
// { <instanceId>: <unitPriceCents> } of what the person last saw; a refusal is a 409 whose body carries `lines`.
export async function startBasketCheckout({ expected, shippingAddress, taxZip, paymentMethod, payOnTab }) {
  return requestJson('/basket/checkout', {
    method: 'POST',
    headers: JSON_HEADERS,
    // #5116: the one ZIP, only after the server asked. #5140: the way of paying, only when the sheet offered the choice.
    // #5784: `payOnTab`, only when the cart's quote offered the tab (a cart too small for a card, of products a tab takes).
    body: JSON.stringify({ expected, ...(shippingAddress ? { shippingAddress } : {}), ...(taxZip ? { taxZip } : {}), ...(paymentMethod ? { paymentMethod } : {}), ...(payOnTab ? { payOnTab: true } : {}) }),
  });
}

// #5135: the sheet of a cart payment that carries the shopper's tab was closed unpaid: the server cancels the payment and frees the tab at once.
export async function cancelBasketCheckout(basketOrderId) {
  return requestJson('/basket/checkout/cancel', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ basketOrderId }) });
}

// #5140: what the cart costs by card and by bank (POST /api/basket/pay-ways); the cart's twin of getPurchasePayWays.
export async function getBasketPayWays({ expected, shippingAddress, taxZip }) {
  return requestJson('/basket/pay-ways', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ expected, ...(shippingAddress ? { shippingAddress } : {}), ...(taxZip ? { taxZip } : {}) }),
  });
}

// The list is capped at 100 rows server-side (no pagination) — totalCount
// comes from a dedicated, uncapped COUNT so callers can show the real total
// even past that cap (same fix already applied to notifications' unread
// badge — see fetchUnreadNotificationCount above).
export async function fetchPurchases({ builderId, templateId } = {}) {
  const params = new URLSearchParams();
  if (builderId) params.set('builderId', builderId);
  if (templateId) params.set('templateId', templateId);
  const { purchases, totalCount } = await requestJson(`/purchases?${params.toString()}`);
  return { purchases, totalCount };
}

// #3704: every sale of the signed-in seller's own products, newest first, for the Orders leaf.
// #4541: older orders arrive by cursor, one page (100) at a time.
export async function fetchSellerOrders({ cursor } = {}) {
  const query = cursor ? `&${new URLSearchParams({ cursor }).toString()}` : '';
  const { purchases, totalCount, nextCursor } = await requestJson(`/purchases?mine=seller${query}`);
  return { purchases, totalCount, nextCursor: nextCursor ?? null };
}

// #1949: every finite-stock template the session builder currently has
// placed, each annotated with an estimated days-remaining figure -- see
// handleBuilderLowStock's own comment in worker/index.js for how that's
// computed.
export async function fetchLowStock() {
  const { templates } = await requestJson('/builders/me/low-stock');
  return templates;
}

// #2068 (leaf sub-issue of #1973/#1947): grayed-out sold-out markers for
// one specific landlet -- landlet-scoped, not a cross-landlet "mine" list
// like fetchLowStock above, since a marker's x/y are landlet-local
// coordinates that only mean anything inside the one landlet's own scene.
export async function fetchSoldOutMarkers(landletId) {
  const { markers } = await requestJson(`/landlets/${encodeURIComponent(landletId)}/sold-out-markers`);
  return markers;
}

export async function dismissSoldOutMarker(landletId, markerId) {
  return requestJson(`/landlets/${encodeURIComponent(landletId)}/sold-out-markers/${encodeURIComponent(markerId)}/dismiss`, {
    method: 'POST',
  });
}

// Refund + higgles-commission clawback (migrations/0052_purchase_refunds.sql).
export async function refundPurchase(purchaseId) {
  const { purchase } = await requestJson(`/purchases/${encodeURIComponent(purchaseId)}/refund`, { method: 'POST' });
  return purchase;
}

// #634 (sub-issue of #631): the current builder's own saved level layouts
// (#633's snapshot of a removed level's swept-out instances) — newest
// first, paginated.
export async function fetchSavedLayouts({ limit, cursor } = {}) {
  const query = new URLSearchParams();
  if (limit) query.set('limit', String(limit));
  if (cursor) query.set('cursor', cursor);
  const qs = query.toString();
  return requestJson(`/builders/me/saved-layouts${qs ? `?${qs}` : ''}`);
}

// #635: one saved layout's full instance snapshot (position, rotation,
// template, etc. — same shape as a landlet version's own snapshotted
// instances, see versionInstanceFromRow in worker/index.js) for the
// faux-layout preview to actually render.
export async function fetchSavedLayout(savedLayoutId) {
  const { savedLayout } = await requestJson(`/saved-layouts/${encodeURIComponent(savedLayoutId)}`);
  return savedLayout;
}

// #634: permanently deletes one saved layout.
export async function deleteSavedLayout(savedLayoutId) {
  await requestJson(`/saved-layouts/${encodeURIComponent(savedLayoutId)}`, { method: 'DELETE' });
}

// #1098 (sub-issue of #1095, multiplayer presence): upserts the caller's
// own live position. Server-side rate-limited — #1100's own client loop is
// what keeps calls to this infrequent in practice, this is just the plain
// request.
export async function reportPresence({ x, y, z, heading, landletId, flying, afk, engaged, far }) {
  const { presence, far: farPeople } = await requestJson('/presence', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ x, y, z, heading, landletId, flying, afk, engaged, ...(far ? { far: true } : {}) }),
  });
  // #5782: when the report asked for the far ring, it comes back on the presence object's side as `far` (an older server answers without).
  return far ? { ...presence, far: Array.isArray(farPeople) ? farPeople : null } : presence;
}

// #5676: the same report, also asking who is near (`nearby: true`): the answer carries `avatars`, the list GET /api/presence
// gives, so a person alone sends one request where they sent two. Returns `{ avatars, far }`, `avatars` being that list (an older
// server that does not know the question answers without one: null, and the caller's own poll carries on).
export async function reportPresenceAskingNearby({ x, y, z, heading, landletId, flying, afk, engaged, far }) {
  const { avatars, far: farPeople } = await requestJson('/presence', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ x, y, z, heading, landletId, flying, afk, engaged, nearby: true, ...(far ? { far: true } : {}) }),
  });
  // #5782: `far` rides on the answer when it was asked for (an older server answers without: null).
  return { avatars: Array.isArray(avatars) ? avatars : null, far: Array.isArray(farPeople) ? farPeople : null };
}

// #1099: other builders' last-reported positions, scoped to one landlet at
// a time (never the caller's own row — the backend excludes it). #2269: the
// landlet itself is derived server-side from the caller's own last-reported
// presence row, not a client-supplied parameter — this takes no argument.
export async function fetchNearbyPresence() {
  const { avatars } = await requestJson('/presence');
  return avatars;
}

// #1176: the caller's own last-reported position — unlike fetchNearbyPresence
// above, not scoped by landletId or filtered by staleness, since "wherever I
// was last" is exactly what the "Go to last location" spawn button needs,
// however long ago that was. null when the caller has never reported a
// position at all (a brand-new account, or one that's never entered Shop
// mode before).
export async function fetchOwnLastPresence() {
  const { presence } = await requestJson('/presence/me');
  return presence;
}

// #2779 (sub-issue of #2777): a nearby-avatars-only text message. Same
// server-side landlet derivation as presence above (#2269) — this takes no
// landletId of its own.
export async function sendNearbyChatMessage(text) {
  const { message } = await requestJson('/nearby-chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  return message;
}

// #2779: poll forward from a cursor — src/shop/nearbyChat.js is the only
// caller, and always passes back whatever nextCursor its previous call
// returned (see that cursor's own "poll forward, not paginate backward"
// shape in worker/lib/social.js's handleNearbyChat).
export async function fetchNearbyChatMessages({ cursor = null } = {}) {
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  return requestJson(`/nearby-chat?${query.toString()}`);
}

// #3447 (part of #3444): asking an assistant a question. The server's side is
// worker/lib/assistant-chat.js; src/shop/assistantChat.js is the only caller.
const jsonPost = (path, body) => requestJson(path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body ?? {}),
});
export function startAssistantChat({ assistantUserId, text }) {
  return jsonPost('/assistant-chat/start', { assistantUserId, text });
}
// #3636 part 2: who is on shift and where each one stands (asked for, never pushed).
export async function fetchStandingAssistants() {
  const { assistants } = await requestJson('/assistant/standing');
  return assistants;
}
export function fetchAssistantChat({ afterSeq = 0 } = {}) {
  return requestJson(`/assistant-chat/current?afterSeq=${encodeURIComponent(afterSeq)}`);
}
export function sendAssistantChat(text) {
  return jsonPost('/assistant-chat/send', { text });
}
export function endAssistantChat() {
  return jsonPost('/assistant-chat/end');
}
// #3448: a question left for the assistants, and the shopper's own view of it.
export function leaveAssistantQuestion(text) {
  return jsonPost('/assistant-chat/question', { text });
}
export function fetchAssistantQuestion() {
  return requestJson('/assistant-chat/question');
}
export function closeAssistantQuestion() {
  return jsonPost('/assistant-chat/question/close');
}

// #4690: report a product as counterfeit or prohibited. The server holds every rule (one flag per account per listing, the
// rate limit, the weighting, the auto-hide); the answer is only "recorded" or an error whose message says why.
export async function reportProduct(templateId, reason) {
  await requestJson(`/catalog/${encodeURIComponent(templateId)}/flags`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reason ? { reason } : {}),
  });
}

// #4767: report one product review (invisible to its author; nothing is hidden by a report alone). The server holds the
// rules (verified account, one report per account and author, the rate limit) and says why in its own words.
export async function reportProductReview(templateId, reviewId, reason) {
  await requestJson(`/catalog/${encodeURIComponent(templateId)}/reviews/${encodeURIComponent(reviewId)}/reports`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reason ? { reason } : {}),
  });
}

// #2956: parity with sendVoiceReport below -- mute itself is purely local/
// client-side (src/shop/nearbyChat.js) and never calls the server at all.
export async function sendNearbyChatReport({ reportedBuilderId, reason }) {
  const { reportId } = await requestJson('/nearby-chat/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reportedBuilderId, reason }),
  });
  return reportId;
}

// #4169: a conduct report about someone the caller has a message thread with; the server keeps who and why,
// never any message text, and the other person is told nothing.
export async function sendDirectMessageReport({ reportedBuilderId, reason }) {
  const { reportId } = await requestJson('/direct-messages/reports', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reportedBuilderId, reason }),
  });
  return reportId;
}

// #3140 (sub-issue of #3124): durable, silent blocks keyed on the account.
// Blocking takes whichever id the surface already has (a builder id on
// presence, chat and friends); the server resolves it to the account itself.
export async function blockPerson({ builderId }) {
  await requestJson('/blocks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ builderId }),
  });
}

export async function fetchBlockedPeople() {
  const { blocks } = await requestJson('/blocks');
  return blocks;
}

export async function unblockPerson(userId) {
  await requestJson(`/blocks/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

// #2817/#2818 (sub-issues of #2780, proximity voice chat): the WebRTC
// signaling relay — point-to-point, unlike fetchNearbyChatMessages' own
// landlet-wide broadcast above. src/shop/voiceChat.js is the only caller.
// `channelOwnerBuilderId` (#2781) is optional — set only when this signal
// is for a friend group voice channel peer, see that module's own comment.
export async function sendVoiceSignal({ toBuilderId, kind, payload, channelOwnerBuilderId } = {}) {
  const { message } = await requestJson('/voice/signal', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ toBuilderId, kind, payload, channelOwnerBuilderId }),
  });
  return message;
}

// Same forward-cursor poll shape as fetchNearbyChatMessages above, except
// the response is always the caller's own inbox, never a landlet-wide feed.
export async function fetchVoiceSignals({ cursor = null } = {}) {
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  return requestJson(`/voice/signal?${query.toString()}`);
}

// #2818: STUN always; TURN only once the owner's self-hosted relay secret
// is actually configured server-side (worker/lib/social.js's
// handleVoiceIceConfig) — cached by the caller (src/shop/voiceChat.js, re-fetched before the TURN credential expires -- #3039), not
// polled, since this almost never changes mid-session.
export async function fetchVoiceIceConfig() {
  const { iceServers } = await requestJson('/voice/ice-config');
  return iceServers;
}

// #2819 (sub-issue of #2780): the report half of the per-shopper mute +
// report mechanism — mute itself is purely local/client-side
// (src/shop/voiceChat.js) and never calls the server at all.
export async function sendVoiceReport({ reportedBuilderId, reason }) {
  const { reportId } = await requestJson('/voice/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reportedBuilderId, reason }),
  });
  return reportId;
}

// #2781 (sub-issue of #2777): friend group voice channels -- membership
// keyed by accepted friendship instead of #2817/#2818's own landlet-
// proximity gate above. src/shop/voiceChat.js (join/leave) and
// src/account/menu.js (the friends-panel UI affordance) are the callers.
// Returns every channel the caller is currently a member of, including
// one they themselves own -- [{ ownerBuilderId, members: [builderId...] }].
export async function fetchFriendVoiceChannels() {
  const { channels } = await requestJson('/voice/friend-channels');
  return channels;
}

// Joining your own channel (ownerBuilderId === the caller's own builderId)
// is also how a channel gets started in the first place -- see
// worker/lib/social.js's handleFriendVoiceChannels for why there's no
// separate "start" endpoint.
export async function joinFriendVoiceChannel(ownerBuilderId) {
  return requestJson(`/voice/friend-channels/${encodeURIComponent(ownerBuilderId)}/join`, { method: 'POST' });
}

// The owner leaving closes the channel for everyone; anyone else leaving
// only removes themselves — see handleFriendVoiceChannels' own comment.
export async function leaveFriendVoiceChannel(ownerBuilderId) {
  return requestJson(`/voice/friend-channels/${encodeURIComponent(ownerBuilderId)}/leave`, { method: 'POST' });
}

// #1995 (sub-issue of #1976): every currently-active credit orb, optionally
// scoped to one landlet — see docs/API.md's "Credit orbs" for the shape.
// Unauthenticated, same as GET /api/instances.
export async function fetchCreditOrbs(landletId) {
  const { orbs } = await requestJson(`/credit-orbs?landletId=${encodeURIComponent(landletId)}`);
  return orbs;
}

// #4387: with the ids collected in the last few seconds, so an orb another person collected pops for an onlooker too (docs/API.md
// "Credit orbs").
// #5658: the same for several lándlets in one request (each orb carries its landletId), so the refresh is one request however many
// greenbelt lándlets are in range. At most 40 ids a request (the server's limit); the caller sends them in slices.
export const CREDIT_ORB_LANDLETS_PER_REQUEST = 40;
// #5672: with `collectedOnly`, only the ids collected a moment ago come back (`orbs` is null): what most refreshes need, and it reads
// next to nothing where the whole list re-reads every uncollected orb in range.
export async function fetchCreditOrbsForLandlets(landletIds, { collectedOnly = false } = {}) {
  const { orbs, collectedOrbIds } = await requestJson(`/credit-orbs?landletIds=${landletIds.map(encodeURIComponent).join(',')}${collectedOnly ? '&collectedOnly=1' : ''}`);
  return { orbs: orbs ?? null, collectedOrbIds: collectedOrbIds ?? [] };
}

// #3441: where the signed-in person stands against the orb collect limit
// ({ limit, windowSeconds, remaining, retryAfterSeconds }), so an orb over the
// limit can be left alone before it is touched. Resolves to null when there is
// no session or the read fails -- the server still enforces the limit either way.
// #4228: the standing is the person's, not a landlet's, and opening Shop asked for it once per greenbelt landlet
// in range (four identical authenticated requests at once on the live site, each about 1 to 2 s on a phone). A call
// that arrives while one is in flight shares its answer; once it has settled the next call asks again, because the
// standing changes with every collect, so nothing here is kept or goes stale.
let creditOrbStandingInFlight = null;
export function fetchCreditOrbStanding() {
  if (creditOrbStandingInFlight) return creditOrbStandingInFlight;
  const request = (async () => {
    try {
      const { standing, credits } = await requestJson('/credit-orbs/standing');
      // #4123: the balance rides along with the standing, so the note can say how many credits a person holds.
      return standing ? { ...standing, credits: typeof credits === 'number' ? credits : null } : null;
    } catch {
      return null;
    } finally {
      creditOrbStandingInFlight = null;
    }
  })();
  creditOrbStandingInFlight = request;
  return request;
}

// #1995: claims an orb on proximity auto-collect. The server's own atomic
// "first builder wins" check is authoritative — a 404 here just means
// someone else got there first, not a real error, so callers should treat
// it as a quiet no-op rather than surfacing it to the shopper. #2222: a 403
// means the server's own avatar_presence record hasn't caught up with this
// walk-in yet -- worth a silent retry, not a drop, see updateCreditOrbs'
// own catch handler.
export async function collectCreditOrb(orbId) {
  return requestJson(`/credit-orbs/${encodeURIComponent(orbId)}/collect`, { method: 'POST' });
}
