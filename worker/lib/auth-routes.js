// #2542: the actual /api/auth/* HTTP route handlers (signup, login,
// logout, delete-account, change-password, me, verify-email, request/
// reset-password, resend-verification, change-email, age-attest) --
// worker/lib/auth.js (#2528) holds the lower-level session/identity chain
// these call into (currentUser/requireCurrentUser/parseCookies/sha256Hex/
// SESSION_COOKIE_NAME); this is a different module, one layer up.
// userFromRow and cascadeDeleteAccount are imported back from
// worker/index.js itself, not from auth.js -- userFromRow is defined
// there (already exported for worker/lib/stripe.js, #2541) and used far
// more broadly than just these routes; cascadeDeleteAccount is also
// called by worker/index.js's own escalateExpiredSuspensions cron job.
//
// handleAuth itself (the /api/auth dispatcher) stays in worker/index.js
// rather than moving here, even though the issue that scoped this leaf
// named it: it also routes to handleAdminBootstrap/handleGrantAdmin/
// handleRevokeAdmin/handleListAdmins/handleSuspendAccount/
// handleUnsuspendAccount/handleSuspensionStatus (admin/suspension
// domain, not yet split out) and to card-setup/Didit/video-gen/Stripe-
// webhook handlers (#2541, already in their own worker/lib/ modules) --
// moving it here would mean importing all of those back from
// worker/index.js instead of the other way around. Same reasoning
// worker/lib/builder-profile.js's own comment gives for leaving
// handleBuilders (the /api/builders dispatcher) in worker/index.js
// (#2535).
//
// handleExportData (also named in the issue) stays too: it and its own
// exportCommerceData/exportSocialSection helpers reach into nearly every
// other domain's row-formatters (builderFromRow, sellerFromRow,
// purchaseFromRow, templateFromRow, bundleFromRow, friendshipFromRow,
// labelsByBuilderId, ownedLandletsByBuilderId, savedLayoutInstanceFromRow,
// versionInstanceFromRow) -- a GDPR data-export aggregator, not a clean
// auth-scoped handler. Flagged in this PR's own description rather than
// forced through a move that would just drag that whole surface along
// for the ride.
//
// hashPassword/generateToken/sendEmail/normalizeEmail also stay in
// worker/index.js and are imported back below -- each has a real caller
// outside this auth-routes surface (cascadeDeleteAccount's own password-
// revocation hash, a scheduled()-driven migration-drift alert email, an
// admin grant/revoke/suspend email lookup), so moving any of them here
// would mean worker/index.js importing back from here instead -- the
// same "whichever side has the one caller elsewhere keeps the shared
// helper" call #2528/#2535 already made for their own entangled helpers.
// DUMMY_PASSWORD_HASH stays for the same reason (tied to hashPassword's
// exact PBKDF2_ITERATIONS format) but is a plain const, not a function --
// workerd requires every named export of the main Worker entry module to
// be a function/class binding (#1978, same constraint
// worker/lib/builder-profile.js's own comment documents for
// D1_MAX_BOUND_PARAMETERS), so it's exported here as a getter,
// dummyPasswordHash(), instead.
import { fireNotification } from './notifications.js';
import { operatorAlert, ARRIVAL_QUIET_MS } from './operator-alerts.js';
import { HttpError, json, clientIp, ERROR_CODES } from './http.js';
import { checkRateLimit } from './rate-limit.js';
import { readJson, stringValue } from './validation.js';
import { timingSafeEqual, bytesToHex, hexToBytes } from './crypto.js';
import { turnstileConfigured, verifyTurnstileToken } from './turnstile.js';
import { isReservedUsername } from './fleet-agents.js';
import { normalizeUsername, usernameSkeleton, isReservedSkeleton, isLocalDevServer, looseUsernamesAllowed } from './username-rules.js';
import { ensureUsernameSkeletons } from './username-store.js';
import { verifyEmailMessage, passwordResetMessage, emailChangedNotice, passwordChangedNotice, passwordWasResetNotice, emailChangeUndoneNotice } from './email-layout.js'; // #3877, #4830, #4866
import {
  SESSION_COOKIE_NAME, parseCookies, sha256Hex, currentUser, requireCurrentUser,
} from './auth.js';
import {
  hashPassword, generateToken, sendEmail, normalizeEmail, appBaseUrl, dummyPasswordHash, cascadeDeleteAccount,
  userFromRow,
} from '../index.js';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000; // 1 hour — shorter than email verification since a leaked reset link is higher-stakes
const FAILED_LOGIN_LOCK_THRESHOLD = 5;
const FAILED_LOGIN_LOCK_DURATION_MS = 15 * 60 * 1000;

async function verifyPassword(password, stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const [, iterationsText, saltHex, hashHex] = parts;
  const iterations = Number(iterationsText);
  if (!Number.isInteger(iterations) || iterations <= 0) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: hexToBytes(saltHex), iterations }, key, 256,
  );
  return timingSafeEqual(bytesToHex(new Uint8Array(bits)), hashHex);
}

// Issue #200's owner decision: one real account per email, closing the
// sybil vector plain lowercasing leaves open — someone can otherwise
// register unlimited distinct accounts against one real inbox
// (`you+tag@gmail.com`, or Gmail's own dot-insensitivity:
// `first.last@gmail.com`/`firstlast@gmail.com` are the same inbox), which
// matters here specifically because of the one-claimed-landlet-per-builder
// fairness invariant. Deliberately only used to *detect* a collision at
// signup (see handleSignup) — the actual `email` column stays the plain
// lowercased address forever, so this never touches login, password
// reset, or any already-stored row.
function canonicalizeEmail(value) {
  const email = normalizeEmail(value);
  const atIndex = email.lastIndexOf('@');
  if (atIndex === -1) return email;
  const domain = email.slice(atIndex + 1);
  let local = email.slice(0, atIndex);
  const plusIndex = local.indexOf('+');
  if (plusIndex !== -1) local = local.slice(0, plusIndex);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replaceAll('.', '');
  }
  return `${local}@${domain}`;
}

// Deliberately permissive — "does this look roughly like an email" rather
// than a fully RFC-5322-correct pattern.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// #4476: what a person reads when sign-up or a password form refuses what they typed: what to do, not how the
// server phrased its check. (The routes below shown these verbatim.)
export const EMAIL_MESSAGE = 'Enter an email address like name@example.com.';
export const PASSWORD_REQUIRED_MESSAGE = 'Enter a password.';
export const PASSWORD_SHORT_MESSAGE = 'Use at least 8 characters for your password.';
export const PASSWORD_LONG_MESSAGE = 'Use 200 characters or fewer for your password.';

function emailValue(value) {
  const email = normalizeEmail(value);
  if (!EMAIL_PATTERN.test(email)) throw new HttpError(EMAIL_MESSAGE, 400);
  return email;
}

function passwordValue(value) {
  if (typeof value !== 'string') throw new HttpError(PASSWORD_REQUIRED_MESSAGE, 400);
  if (value.length < 8) throw new HttpError(PASSWORD_SHORT_MESSAGE, 400);
  if (value.length > 200) throw new HttpError(PASSWORD_LONG_MESSAGE, 400);
  return value;
}

// #4136: one set of rules for every route that sets a username (worker/lib/username-rules.js).
function usernameValue(value, env) {
  return normalizeUsername(value, { allowSpaces: looseUsernamesAllowed(env) });
}

export async function createSession(db, userId) {
  const token = generateToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(tokenHash, userId, expiresAt).run();
  return token;
}

// Mirrors checkAccessGate's own cookie-attribute reasoning (HttpOnly so
// frontend JS can never read the session token even via XSS; SameSite=Lax
// rather than a separate CSRF token, since every mutating endpoint here is
// POST and Lax cookies are already withheld from cross-site POST/fetch/
// form-submit by every modern browser; Secure omitted only for plain-http
// local dev).
export function sessionCookieHeader(url, token, maxAgeSeconds) {
  const attrs = [`${SESSION_COOKIE_NAME}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
  if (url.protocol === 'https:') attrs.push('Secure');
  return attrs.join('; ');
}

function clearSessionCookieHeader(url) {
  return sessionCookieHeader(url, '', 0);
}

// #5401: the mail provider's free plan allows 100 emails a day for everything. Verification mail to an address a person typed (sign-up,
// resend, change of email) may use this many of them in any rolling 24 hours (operator alerts have their own 30, #5407; password reset
// goes to an existing account's own address and has no ceiling), so a script typing addresses cannot use up the day and stop resets. Over it the account is still created and the person resends from inside ("verification and
// anti-abuse checks fail open": if the ledger itself fails, the email is sent).
export const SIGNUP_MAIL_PER_DAY = 40;
const SIGNUP_MAIL_KEEP_MS = 3 * 24 * 60 * 60 * 1000;

async function claimSignupMailSlot(db) {
  try {
    const now = Date.now();
    const slot = await db.prepare(`
      INSERT INTO signup_mail_sends (sent_at)
      SELECT ?1 WHERE (SELECT COUNT(*) FROM signup_mail_sends WHERE sent_at >= ?2) < ?3
    `).bind(now, now - 24 * 60 * 60 * 1000, SIGNUP_MAIL_PER_DAY).run();
    if (slot.meta.changes === 1) {
      await db.prepare('DELETE FROM signup_mail_sends WHERE sent_at < ?').bind(now - SIGNUP_MAIL_KEEP_MS).run();
      return true;
    }
    return false;
  } catch (error) {
    console.error('claimSignupMailSlot failed', error);
    return true;
  }
}

async function issueEmailVerification(env, db, userId, email) {
  const token = generateToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS).toISOString();
  await db.prepare('INSERT INTO email_verification_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(tokenHash, userId, expiresAt).run();
  const verifyUrl = `${appBaseUrl(env)}/?verifyEmail=${token}`;
  // #5401: when the day's ceiling is what stopped the mail (not a failed send), say so, so the page can tell the person it is the
  // day's allowance and not their address, and that the next try works once a slot frees (the oldest send is 24 hours old).
  const slot = !env.RESEND_API_KEY || await claimSignupMailSlot(db);
  const emailSent = slot && await sendEmail(env, { to: email, ...verifyEmailMessage(verifyUrl) });
  // #811: devVerifyUrl must reflect whether Resend is *configured*, not
  // whether the send happened to succeed -- same reasoning as
  // handleRequestPasswordReset's own env.RESEND_API_KEY gate below.
  return { emailSent, mailHeldBack: !slot, devVerifyUrl: env.RESEND_API_KEY ? null : verifyUrl };
}

// #4472: sign-up attempts one connection may make in a rate-limit window, whatever the address.
export const SIGNUP_CONNECTION_RATE_LIMIT_MAX = 20;

export async function handleSignup(request, env, db, url, ctx) {
  const input = await readJson(request);
  const email = emailValue(input.email);
  const password = passwordValue(input.password);
  const username = usernameValue(input.username, env);
  const usernameSkeletonValue = usernameSkeleton(username);
  // #3445: the assistants' agent names belong to the fleet; nobody else can
  // sign up as one. #4136: nor can they be matched by a look-alike, and the
  // plainly misleading names (admin, support, ...) are reserved the same way.
  if (isReservedUsername(username) || isReservedSkeleton(usernameSkeletonValue, { allowSessionNames: isLocalDevServer(env) })) {
    throw new HttpError('Username is already taken', 409);
  }
  await ensureUsernameSkeletons(db);

  await checkRateLimit(db, `signup:${clientIp(request)}:${email}`, 5);
  // #4472: the limit above is per connection AND address, so one connection could still try any number of
  // different addresses to find which are registered (a taken address answers 409). This one counts the
  // connection alone, high enough that a household signing up a few people never meets it; the 429 it raises
  // carries the limit and when it lifts like every other (src/errorCopy.js turns it into plain words).
  await checkRateLimit(db, `signup-connection:${clientIp(request)}`, SIGNUP_CONNECTION_RATE_LIMIT_MAX);

  if (input.ageAttested !== true) {
    throw new HttpError('You must confirm you meet the age requirement to sign up.', 400);
  }

  // #2941: never gates the signup itself -- see turnstile.js's own
  // comment and migrations/0173's for why turnstileFailedAt stays NULL
  // (rather than recording a failure) whenever the feature is off here,
  // not just when it actually passed.
  const turnstileFailedAt = turnstileConfigured(env) && !(await verifyTurnstileToken(env, input.turnstileToken, clientIp(request)))
    ? new Date().toISOString()
    : null;

  const emailCanonical = canonicalizeEmail(email);
  const userId = `user-${crypto.randomUUID()}`;
  const passwordHash = await hashPassword(password);
  const ageAttestedAt = new Date().toISOString();
  const inserted = await db.prepare(`
    INSERT INTO users (user_id, email, password_hash, username, username_skeleton, email_canonical, age_attested_at, turnstile_failed_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ? OR email_canonical = ? OR username = ? OR username_skeleton = ?)
  `).bind(
    userId, email, passwordHash, username, usernameSkeletonValue, emailCanonical, ageAttestedAt, turnstileFailedAt,
    email, emailCanonical, username, usernameSkeletonValue,
  ).run();
  if (inserted.meta.changes === 0) {
    const emailConflict = await db.prepare('SELECT 1 FROM users WHERE email = ? OR email_canonical = ?').bind(email, emailCanonical).first();
    if (emailConflict) throw new HttpError('Email is already registered', 409);
    throw new HttpError('Username is already taken', 409);
  }

  // docs/SPEC.md §3: "every user is automatically a builder — no separate
  // account types." A seller profile stays deliberately lazy instead.
  await db.prepare('INSERT INTO builders (builder_id, label, user_id) VALUES (?, ?, ?)')
    .bind(`builder-${crypto.randomUUID()}`, username, userId).run();

  const { emailSent, mailHeldBack, devVerifyUrl } = await issueEmailVerification(env, db, userId, email);
  const sessionToken = await createSession(db, userId);
  const row = await db.prepare('SELECT * FROM users WHERE user_id = ?').bind(userId).first();
  // #5320: the operator is told a real person arrived, off the request path; a failure never reaches the sign-up.
  ctx?.waitUntil(operatorAlert(env, db, 'signup', userId));

  return json({
    user: userFromRow(row),
    verificationEmailSent: emailSent,
    ...(mailHeldBack ? { verificationMailHeldBack: true } : {}),
    ...(devVerifyUrl ? { devVerifyUrl } : {}),
  }, 201, { 'set-cookie': sessionCookieHeader(url, sessionToken, SESSION_TTL_MS / 1000) });
}

export async function handleResendVerification(request, env, db) {
  const user = await requireCurrentUser(request, db);
  if (user.email_verified_at !== null) throw new HttpError('Email is already verified', 400);
  await checkRateLimit(db, `resend-verification:${user.user_id}`, 5);
  const { emailSent, mailHeldBack, devVerifyUrl } = await issueEmailVerification(env, db, user.user_id, user.email);
  return json({ verificationEmailSent: emailSent, ...(mailHeldBack ? { verificationMailHeldBack: true } : {}), ...(devVerifyUrl ? { devVerifyUrl } : {}) });
}

const CHANGE_EMAIL_RATE_LIMIT_MAX = 5;
// #4866: how long the "this was not me" link in the old address's notice stays good. A short window on purpose: someone who has
// lost their mailbox to another person could have a real change undone by that person for this long.
export const UNDO_WINDOW_MS = 72 * 60 * 60 * 1000;
export async function handleChangeEmail(request, env, db) {
  const user = await requireCurrentUser(request, db);
  await checkRateLimit(db, `change-email:${user.user_id}`, CHANGE_EMAIL_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const password = typeof input.password === 'string' ? input.password : '';
  if (!(await verifyPassword(password, user.password_hash))) {
    throw new HttpError('Incorrect password', 401);
  }
  const email = emailValue(input.email);
  if (email === user.email) throw new HttpError('That is already your current email', 400);
  const emailCanonical = canonicalizeEmail(email);
  // #4866: while an undo link from an earlier change is live the address is not changed again, so a change nobody made cannot be
  // buried under a second one. Said with when it lifts.
  const liveUndo = await db.prepare(`
    SELECT expires_at FROM email_change_undos
    WHERE user_id = ? AND used_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    ORDER BY expires_at DESC LIMIT 1
  `).bind(user.user_id).first();
  if (liveUndo) {
    const hours = Math.max(1, Math.ceil((new Date(liveUndo.expires_at).getTime() - Date.now()) / (60 * 60 * 1000)));
    throw new HttpError(
      `You changed your email recently, so it can't be changed again for about ${hours} more ${hours === 1 ? 'hour' : 'hours'}. That keeps a change you didn't make from being hidden under another one.`,
      409,
      { retryAfterSeconds: hours * 3600 },
    );
  }
  const result = await db.prepare(`
    UPDATE users SET email = ?, email_canonical = ?, email_verified_at = NULL,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE user_id = ?
      AND NOT EXISTS (SELECT 1 FROM users WHERE (email = ? OR email_canonical = ?) AND user_id != ?)
  `).bind(email, emailCanonical, user.user_id, email, emailCanonical, user.user_id).run();
  if (result.meta.changes === 0) throw new HttpError('Email is already registered', 409);
  // #4830 follow-up: the address the account had until now is told, best-effort (a failed send never undoes the change). A
  // fleet account's address is not a real mailbox.
  let devUndoUrl = null;
  if (user.is_fleet !== 1) {
    // #4866: the notice carries a link good once for 72 hours that puts that address back. Only the hash of its token is kept.
    const undoToken = generateToken();
    // Best effort like the mail: if the link cannot be stored the notice goes without one, and the change still stands.
    let undoUrl = null;
    try {
      await db.prepare(`
        INSERT INTO email_change_undos (token_hash, user_id, previous_email, previous_email_canonical, removed_email, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(await sha256Hex(undoToken), user.user_id, user.email, user.email_canonical ?? canonicalizeEmail(user.email), email,
        new Date(Date.now() + UNDO_WINDOW_MS).toISOString()).run();
      undoUrl = `${appBaseUrl(env)}/?undoEmailChange=${undoToken}`;
    } catch (err) {
      console.error('email change undo link not stored', err);
    }
    const noticeSent = await sendEmail(env, { to: user.email, ...emailChangedNotice(email, undoUrl) });
    // Local development only (no mail provider): the link is handed back, as devVerifyUrl is, so the flow can be walked.
    if (!noticeSent && !env.RESEND_API_KEY) devUndoUrl = undoUrl;
  }
  const { emailSent, mailHeldBack, devVerifyUrl } = await issueEmailVerification(env, db, user.user_id, email);
  const row = await db.prepare('SELECT * FROM users WHERE user_id = ?').bind(user.user_id).first();
  if (!row) return json({ error: 'Account no longer exists' }, 404);
  return json({ user: userFromRow(row), verificationEmailSent: emailSent, ...(mailHeldBack ? { verificationMailHeldBack: true } : {}), ...(devVerifyUrl ? { devVerifyUrl } : {}), ...(devUndoUrl ? { devUndoUrl } : {}) });
}

const UNDO_EMAIL_CHANGE_RATE_LIMIT_MAX = 20;

// #4866: the "this was not me" link from the old address's notice. No session needed (the person may have none): the token is
// the proof. It puts the address the account had back as its verified address, signs out every device, and makes the password
// unusable until it is reset through a link sent to that restored address (whoever changed the address knew the password or held a
// session). The address that was removed is told, in one sentence, that the change was undone. Nothing here makes a new undo row.
export async function handleUndoEmailChange(request, env, db) {
  await checkRateLimit(db, `undo-email-change:${clientIp(request)}`, UNDO_EMAIL_CHANGE_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const token = stringValue(input.token, 'token');
  const tokenHash = await sha256Hex(token);
  const invalid = () => new HttpError('This link has already been used or has expired.', 400, { code: ERROR_CODES.UNDO_LINK_INVALID });

  const row = await db.prepare(`
    SELECT * FROM email_change_undos
    WHERE token_hash = ? AND used_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `).bind(tokenHash).first();
  if (!row) throw invalid();
  // A deleted account is not brought back, and its address is not put on it: the link reads as used.
  const holder = await db.prepare('SELECT 1 AS live FROM users WHERE user_id = ? AND deleted_at IS NULL').bind(row.user_id).first();
  if (!holder) throw invalid();

  // Consume the link first, as reset-password does, so two taps cannot both win.
  const claimed = await db.prepare(`
    UPDATE email_change_undos SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE token_hash = ? AND used_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `).bind(tokenHash).run();
  if (claimed.meta.changes !== 1) throw invalid();

  const unusablePasswordHash = await hashPassword(generateToken()); // nobody holds this password
  const results = await db.batch([
    // The users row changes only if the previous address is still free: someone may have registered it inside the window.
    db.prepare(`
      UPDATE users SET email = ?, email_canonical = ?, email_verified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        password_hash = ?, failed_login_attempts = 0, locked_until = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_id = ? AND deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM users WHERE (email = ? OR email_canonical = ?) AND user_id != ?)
    `).bind(row.previous_email, row.previous_email_canonical, unusablePasswordHash, row.user_id,
      row.previous_email, row.previous_email_canonical, row.user_id),
    // Everything else follows only when that row changed (the address and the new password hash are now the account's).
    db.prepare(`
      DELETE FROM sessions WHERE user_id = ?
        AND EXISTS (SELECT 1 FROM users WHERE user_id = ? AND email = ? AND password_hash = ?)
    `).bind(row.user_id, row.user_id, row.previous_email, unusablePasswordHash),
    db.prepare(`
      DELETE FROM password_reset_tokens WHERE user_id = ?
        AND EXISTS (SELECT 1 FROM users WHERE user_id = ? AND email = ? AND password_hash = ?)
    `).bind(row.user_id, row.user_id, row.previous_email, unusablePasswordHash),
    db.prepare(`
      DELETE FROM email_verification_tokens WHERE user_id = ?
        AND EXISTS (SELECT 1 FROM users WHERE user_id = ? AND email = ? AND password_hash = ?)
    `).bind(row.user_id, row.user_id, row.previous_email, unusablePasswordHash),
    db.prepare(`
      UPDATE email_change_undos SET used_at = COALESCE(used_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      WHERE user_id = ?
        AND EXISTS (SELECT 1 FROM users WHERE user_id = ? AND email = ? AND password_hash = ?)
    `).bind(row.user_id, row.user_id, row.previous_email, unusablePasswordHash),
  ]);
  if (results[0].meta.changes !== 1) {
    // Nothing changed: give the link back and say why.
    await db.prepare('UPDATE email_change_undos SET used_at = NULL WHERE token_hash = ?').bind(tokenHash).run();
    throw new HttpError(
      "That address is now on another account, so it can't be put back from here. An assistant in the app's Help can lend a hand.",
      409,
      { code: ERROR_CODES.UNDO_ADDRESS_TAKEN },
    );
  }

  // Best effort from here on, never undoing anything: the way back in is a normal reset link to the restored address, and the
  // address that was removed is told the change was undone.
  const resetToken = generateToken();
  await db.prepare('INSERT INTO password_reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256Hex(resetToken), row.user_id, new Date(Date.now() + PASSWORD_RESET_TTL_MS).toISOString()).run();
  const resetUrl = `${appBaseUrl(env)}/?resetPassword=${resetToken}`;
  const resetSent = await sendEmail(env, { to: row.previous_email, ...passwordResetMessage(resetUrl) });
  await sendEmail(env, { to: row.removed_email, ...emailChangeUndoneNotice() });
  return json({ undone: true, ...(!resetSent && !env.RESEND_API_KEY ? { devResetUrl: resetUrl } : {}) });
}

const LOGIN_RATE_LIMIT_MAX = 10;

export async function handleLogin(request, db, url, env = {}, ctx = null) {
  await checkRateLimit(db, `login:${clientIp(request)}`, LOGIN_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const email = normalizeEmail(input.email);
  const password = typeof input.password === 'string' ? input.password : '';

  const row = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  // #3888: said in the voice of docs/DESIGN.md ("how we say no"), the same words for every case so
  // nothing says which part was wrong or whether the address has an account.
  const invalidCredentials = () => new HttpError("That email or password isn't right. Try again.", 401);
  if (!row) {
    await verifyPassword(password, dummyPasswordHash());
    throw invalidCredentials();
  }

  if (row.locked_until && row.locked_until > new Date().toISOString()) {
    // #4473: the lock is a limit, so it says when it lifts (the time is on the row), and where to go meanwhile.
    const retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(row.locked_until) - Date.now()) / 1000));
    const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    throw new HttpError(
      `Too many wrong passwords. You can try again in about ${minutes} minute${minutes === 1 ? '' : 's'}, or use Forgot password.`,
      423,
      { retryAfterSeconds },
    );
  }

  const valid = await verifyPassword(password, row.password_hash);
  if (!valid) {
    await db.prepare(`
      UPDATE users SET
        failed_login_attempts = failed_login_attempts + 1,
        locked_until = CASE WHEN failed_login_attempts + 1 >= ? THEN ? ELSE locked_until END,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_id = ?
    `).bind(
      FAILED_LOGIN_LOCK_THRESHOLD,
      new Date(Date.now() + FAILED_LOGIN_LOCK_DURATION_MS).toISOString(),
      row.user_id,
    ).run();
    throw invalidCredentials();
  }

  await db.prepare(`
    UPDATE users SET failed_login_attempts = 0, locked_until = NULL,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE user_id = ?
  `).bind(row.user_id).run();

  const sessionToken = await createSession(db, row.user_id);
  const updated = await db.prepare('SELECT * FROM users WHERE user_id = ?').bind(row.user_id).first();
  if (!updated) return json({ error: 'Account no longer exists' }, 404);
  // #5320: at most one email per person per half hour, off the request path.
  ctx?.waitUntil(operatorAlert(env, db, 'arrival', row.user_id));
  // #5501: a username that is an email address shows that address to everyone; tell the person once, privately.
  ctx?.waitUntil(noticeUsernameIsEmail(db, updated));
  return json(
    { user: userFromRow(updated) },
    200,
    { 'set-cookie': sessionCookieHeader(url, sessionToken, SESSION_TTL_MS / 1000) },
  );
}

export const USERNAME_EMAIL_NOTICE =
  'Your username contains an @, so it may show your email address to everyone who meets you. You can change it in Settings.';

// #5501: best-effort, once per person (matched on the exact message), never throws into the login.
export async function noticeUsernameIsEmail(db, userRow) {
  try {
    if (!userRow || typeof userRow.username !== 'string' || !userRow.username.includes('@')) return;
    const builder = await db.prepare('SELECT builder_id FROM builders WHERE user_id = ?').bind(userRow.user_id).first();
    if (!builder) return;
    const seen = await db.prepare('SELECT 1 AS x FROM notifications WHERE builder_id = ? AND message = ?')
      .bind(builder.builder_id, USERNAME_EMAIL_NOTICE).first();
    if (seen) return;
    await fireNotification(db, builder.builder_id, USERNAME_EMAIL_NOTICE);
  } catch { /* a notice is never worth failing a sign-in */ }
}

export async function handleLogout(request, db, url) {
  const cookies = parseCookies(request.headers.get('cookie'));
  const token = cookies[SESSION_COOKIE_NAME];
  if (token) {
    const tokenHash = await sha256Hex(token);
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  }
  return json({ loggedOut: true }, 200, { 'set-cookie': clearSessionCookieHeader(url) });
}

const DELETE_ACCOUNT_RATE_LIMIT_MAX = 5;

export async function handleDeleteAccount(request, db, url, env = null) {
  const user = await requireCurrentUser(request, db);
  await checkRateLimit(db, `delete-account:${user.user_id}`, DELETE_ACCOUNT_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const password = typeof input.password === 'string' ? input.password : '';
  if (!(await verifyPassword(password, user.password_hash))) {
    throw new HttpError('Incorrect password', 401);
  }

  await cascadeDeleteAccount(db, user.user_id, env);

  return json({ accountDeleted: true }, 200, { 'set-cookie': clearSessionCookieHeader(url) });
}

const CHANGE_PASSWORD_RATE_LIMIT_MAX = 5;

export async function handleChangePassword(request, db, env = {}) {
  const user = await requireCurrentUser(request, db);
  await checkRateLimit(db, `change-password:${user.user_id}`, CHANGE_PASSWORD_RATE_LIMIT_MAX);
  const input = await readJson(request);
  // #4476: the new password is checked before the current one is (a password check is the slow step), so a new
  // password that is too short is reported at once, not after the check of the old one.
  const newPassword = passwordValue(input.newPassword);
  const currentPassword = typeof input.currentPassword === 'string' ? input.currentPassword : '';
  if (!(await verifyPassword(currentPassword, user.password_hash))) {
    throw new HttpError('Incorrect password', 401);
  }
  const passwordHash = await hashPassword(newPassword);
  const cookies = parseCookies(request.headers.get('cookie'));
  const currentTokenHash = await sha256Hex(cookies[SESSION_COOKIE_NAME]);

  await db.batch([
    db.prepare(`
      UPDATE users SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_id = ?
    `).bind(passwordHash, user.user_id),
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.user_id, currentTokenHash),
    db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').bind(user.user_id),
  ]);
  // #4830 follow-up: the account's address is told, best-effort (a failed send never undoes the change).
  if (user.is_fleet !== 1) await sendEmail(env, { to: user.email, ...passwordChangedNotice() });
  return json({ changed: true });
}

const SIGN_OUT_OTHER_DEVICES_RATE_LIMIT_MAX = 5;

// #4830: end every OTHER session of the account and keep this one, without changing the password. A person who lost a
// phone, or signed in on a borrowed laptop, had only change-password to do this. Same bar as change-password: a session, and
// the current password re-entered. A fleet account refuses it: twelve sessions share the one account, and "never change that
// account's password" would be undone by ending their sessions from underneath them.
export async function handleSignOutOtherDevices(request, db) {
  const user = await requireCurrentUser(request, db);
  // (not assertNotFleetAccount: fleet.js imports this module, so it would be a cycle)
  if (user.is_fleet === 1) throw new HttpError('A fleet account cannot sign out its other devices.', 403);
  await checkRateLimit(db, `sign-out-other-devices:${user.user_id}`, SIGN_OUT_OTHER_DEVICES_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const password = typeof input.password === 'string' ? input.password : '';
  if (!(await verifyPassword(password, user.password_hash))) {
    throw new HttpError('Incorrect password', 401);
  }
  const cookies = parseCookies(request.headers.get('cookie'));
  const currentTokenHash = await sha256Hex(cookies[SESSION_COOKIE_NAME]);
  const ended = await db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.user_id, currentTokenHash).run();
  return json({ signedOut: ended.meta?.changes ?? 0 });
}

export async function handleMe(request, db, env = {}, ctx = null) {
  const user = await currentUser(request, db);
  if (!user) return json({ user: null });
  // #5320: a person who comes back to the site with their session still good never signs in, so the page's own "who am I" is the
  // moment they arrive. The operator is told at most once per person per half hour; the row already read says whether that half hour
  // has not yet passed, so the usual call costs nothing. Off the request path, and it never throws.
  const alertedAt = user.operator_arrival_alert_at ? Date.parse(user.operator_arrival_alert_at) : 0;
  // An account left out of these emails (fleet, admin, ticked exclude) never queues the check, so it costs those pages no queries.
  if (ctx && user.is_fleet !== 1 && user.is_admin !== 1 && user.operator_alerts_excluded !== 1 && !(alertedAt > Date.now() - ARRIVAL_QUIET_MS)) {
    ctx.waitUntil(operatorAlert(env, db, 'arrival', user.user_id));
  }
  // #2929: requireCurrentUser (every OTHER authenticated endpoint) throws
  // 403 for a suspended account before returning anything, so the #2031
  // in-app suspension notice (reason/grace-period-date/dispute contact,
  // fired straight to `notifications` the moment a suspension lands) was
  // never actually reachable -- not through GET /api/notifications, not
  // through any of the mode-entry flows that resolve a builder/seller
  // profile first, all of which hit that same gate before a client could
  // ever get far enough to read it. This handler is the one exception
  // (deliberately plain currentUser, not requireCurrentUser, so a
  // suspended session's own login/session-restore still succeeds --
  // see this function's own pre-existing behavior/tests) and therefore
  // the one reliable place to surface it: same field shape as the
  // admin-only handleSuspensionStatus above, minus the admin-internal
  // fields (evidenceNote/adminUserId) this isn't the account owner's to see.
  const activeSuspension = await db.prepare(`
    SELECT reason, grace_period_ends_at FROM account_suspensions
    WHERE user_id = ? AND lifted_at IS NULL AND escalated_at IS NULL
  `).bind(user.user_id).first();
  return json({
    user: {
      ...userFromRow(user),
      ...(activeSuspension ? {
        suspension: { reason: activeSuspension.reason, gracePeriodEndsAt: activeSuspension.grace_period_ends_at },
      } : {}),
    },
  });
}

const AGE_ATTEST_RATE_LIMIT_MAX = 20;

export async function handleAgeAttest(request, db) {
  const user = await requireCurrentUser(request, db);
  await checkRateLimit(db, `age-attest:${user.user_id}`, AGE_ATTEST_RATE_LIMIT_MAX);
  const input = await readJson(request);
  if (input.ageAttested !== true) {
    throw new HttpError('You must confirm you meet the age requirement to continue.', 400);
  }
  if (user.age_attested_at === null) {
    await db.prepare(`
      UPDATE users SET age_attested_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_id = ?
    `).bind(new Date().toISOString(), user.user_id).run();
  }
  const updated = await db.prepare('SELECT * FROM users WHERE user_id = ?').bind(user.user_id).first();
  if (!updated) return json({ error: 'Account no longer exists' }, 404);
  return json({ user: userFromRow(updated) });
}

// #3763: the account's own "Show tips while the app opens" choice, so it
// follows the person to another device. `off: true` hides the tips.
const LOADING_TIPS_RATE_LIMIT_MAX = 60;

export async function handleLoadingTips(request, db) {
  const user = await requireCurrentUser(request, db);
  await checkRateLimit(db, `loading-tips:${user.user_id}`, LOADING_TIPS_RATE_LIMIT_MAX);
  const input = await readJson(request);
  if (typeof input.off !== 'boolean') throw new HttpError('off must be true or false.', 400);
  await db.prepare(`
    UPDATE users SET loading_tips_off = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE user_id = ?
  `).bind(input.off ? 1 : 0, user.user_id).run();
  const updated = await db.prepare('SELECT * FROM users WHERE user_id = ?').bind(user.user_id).first();
  if (!updated) return json({ error: 'Account no longer exists' }, 404);
  return json({ user: userFromRow(updated) });
}

// #3657: the account remembers that the first-visit hints (walk, look, fly) have
// been done, so another device does not replay them. Only `done: true` is
// accepted and it is never cleared: a person who has been through the hints has.
const FIRST_HINTS_RATE_LIMIT_MAX = 20;

export async function handleFirstHints(request, db) {
  const user = await requireCurrentUser(request, db);
  await checkRateLimit(db, `first-hints:${user.user_id}`, FIRST_HINTS_RATE_LIMIT_MAX);
  const input = await readJson(request);
  if (input.done !== true) throw new HttpError('done must be true.', 400);
  await db.prepare(`
    UPDATE users SET first_hints_done = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE user_id = ? AND (first_hints_done IS NULL OR first_hints_done != 1)
  `).bind(user.user_id).run();
  const updated = await db.prepare('SELECT * FROM users WHERE user_id = ?').bind(user.user_id).first();
  if (!updated) return json({ error: 'Account no longer exists' }, 404);
  return json({ user: userFromRow(updated) });
}

const EMAIL_VERIFY_RATE_LIMIT_MAX = 20;

export async function handleVerifyEmail(request, db) {
  await checkRateLimit(db, `email-verify:${clientIp(request)}`, EMAIL_VERIFY_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const token = stringValue(input.token, 'token');
  const tokenHash = await sha256Hex(token);
  const row = await db.prepare(`
    SELECT * FROM email_verification_tokens
    WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `).bind(tokenHash).first();
  if (!row) {
    // #4475: a link that was already used (a mail scanner opened it first, or it was tapped twice) for an address that is
    // verified is a success for the person, not a refusal.
    const used = await db.prepare(`
      SELECT u.email_verified_at FROM email_verification_tokens t JOIN users u ON u.user_id = t.user_id
      WHERE t.token_hash = ? AND t.consumed_at IS NOT NULL
    `).bind(tokenHash).first();
    if (used?.email_verified_at) return json({ verified: true, alreadyVerified: true });
    throw new HttpError('Verification link is invalid or has expired', 400, { code: ERROR_CODES.VERIFY_LINK_INVALID });
  }

  const result = await db.prepare(`
    UPDATE email_verification_tokens SET consumed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE token_hash = ? AND consumed_at IS NULL
  `).bind(tokenHash).run();
  if (result.meta.changes !== 1) throw new HttpError('Verification link is invalid or has expired', 400, { code: ERROR_CODES.VERIFY_LINK_INVALID });

  await db.prepare(`
    UPDATE users SET email_verified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE user_id = ?
  `).bind(row.user_id).run();
  return json({ verified: true });
}

// #5401: password-reset requests one connection may make in a rate-limit window, whatever the address.
export const PASSWORD_RESET_CONNECTION_RATE_LIMIT_MAX = 20;

export async function handleRequestPasswordReset(request, env, db, ctx) {
  const input = await readJson(request);
  const email = normalizeEmail(input.email);

  await checkRateLimit(db, `password-reset:${clientIp(request)}:${email}`, 5);
  // #5401: the limit above is per connection AND address, so one connection could still ask for a reset for any
  // number of different registered addresses (each writes a token row). This counts the connection alone, the same
  // shape and size as sign-up's connection limit, so a household never meets it.
  await checkRateLimit(db, `password-reset-connection:${clientIp(request)}`, PASSWORD_RESET_CONNECTION_RATE_LIMIT_MAX);

  const row = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();

  let devResetUrl = null;
  if (row) {
    const token = generateToken();
    const tokenHash = await sha256Hex(token);
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS).toISOString();
    await db.prepare('INSERT INTO password_reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .bind(tokenHash, row.user_id, expiresAt).run();
    const resetUrl = `${appBaseUrl(env)}/?resetPassword=${token}`;
    const emailPayload = { to: email, ...passwordResetMessage(resetUrl) };
    if (env.RESEND_API_KEY) {
      ctx.waitUntil(sendEmail(env, emailPayload).catch((error) => {
        console.error('Password reset email failed', error);
      }));
    } else {
      const emailSent = await sendEmail(env, emailPayload);
      if (!emailSent) devResetUrl = resetUrl;
    }
  }
  return json({ requested: true, ...(devResetUrl ? { devResetUrl } : {}) });
}

const PASSWORD_RESET_CONSUME_RATE_LIMIT_MAX = 20;

export async function handleResetPassword(request, db, env = {}) {
  await checkRateLimit(db, `password-reset-consume:${clientIp(request)}`, PASSWORD_RESET_CONSUME_RATE_LIMIT_MAX);
  const input = await readJson(request);
  const token = stringValue(input.token, 'token');
  const newPassword = passwordValue(input.newPassword);
  const tokenHash = await sha256Hex(token);

  const row = await db.prepare(`
    SELECT * FROM password_reset_tokens
    WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `).bind(tokenHash).first();
  if (!row) throw new HttpError('Reset link is invalid or has expired', 400, { code: ERROR_CODES.RESET_LINK_INVALID });

  const result = await db.prepare(`
    UPDATE password_reset_tokens SET consumed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE token_hash = ? AND consumed_at IS NULL
  `).bind(tokenHash).run();
  if (result.meta.changes !== 1) throw new HttpError('Reset link is invalid or has expired', 400, { code: ERROR_CODES.RESET_LINK_INVALID });

  const passwordHash = await hashPassword(newPassword);
  await db.batch([
    db.prepare(`
      UPDATE users SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_id = ?
    `).bind(passwordHash, row.user_id),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.user_id),
    db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').bind(row.user_id),
  ]);
  // #4866: the account's address is told, best-effort (a failed send never undoes the reset). A fleet account's address is not a mailbox.
  const account = await db.prepare('SELECT email, is_fleet FROM users WHERE user_id = ?').bind(row.user_id).first();
  if (account && account.is_fleet !== 1) await sendEmail(env, { to: account.email, ...passwordWasResetNotice() });
  return json({ reset: true });
}
