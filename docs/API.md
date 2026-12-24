#3279 (supersedes #1291): removing a template that any builder owns as an
avatar or animation (`owned_avatars`/`owned_animations`) **delists** it
instead of deleting it. The row stays, with `delisted_at` set (exposed as
`delistedAt` on the template); every owner keeps it exactly as it was -- still
owned, still equipped, model still served -- and nobody is notified, because
nothing changed for them. A delisted template leaves `GET /api/catalog`
(browsing, search and the seller's own list), is `404` to its seller for
further `PATCH`/`PUT`/`DELETE`, and cannot be purchased (`400`, "This product
is no longer for sale"); `GET /api/catalog/:templateId` still returns it so
owners' lookups keep working. A template nobody owns is hard-deleted as
before. The placed-instance, saved-layout, version-history, backup-chain and
archived-version `409`s above apply only to a template that would really be
deleted (#4887): a template that anyone owns or has bought is delisted even
while it is still placed on a builder's lándlet or held by a snapshot, since
delisting changes no row that anything points at (the placement stays, and the
builder sees it as a ghost). `DELETE /api/catalog/batch` does the same per id.

#5265: a seller can always delete their own product (a template whose `sellerId` is a live seller). Every placed copy is taken
off its lándlet the way a closed seller's are (kept as a permanent Removed product with the name, listed in the builder's Removed
products), each affected builder gets one notice per call naming the products ("... was removed by its seller, so it was taken off
your lándlet ..."), and the template is deleted when nothing else names it or delisted when an order, an owned avatar or animation,
a saved layout, a version, a backup or an archived version still does. The `409`s above therefore apply only to a template
with no live seller (the admin Products tool, #5287, is how those are cleared). `GET /api/catalog/:templateId/removal-preview` (seller of the
product only) answers `{ landlets, yourLandlets }`: how many lándlets hold a copy and how many of them are the seller's own, for the
delete confirmation to say before it is asked.

# higglehaven backend API

This document describes the current dev-only Cloudflare Worker + D1 API contract.
It is meant to keep backend and frontend work aligned while higglehaven moves
from browser `localStorage` placeholders toward persistent data.

## Scope and assumptions

- Real account auth (signup/login, session cookies) and a real seller/builder
  identity model are built and live — see "Authentication," "Authorization
  model," and "Builders" below. **Correction (#2908):** this line used to
  also claim "payments, multiplayer, and moderation are still dev-only/
  simulated today" — the exact same stale claim AGENTS.md's own
  "Real account auth..." line made until it was directly corrected
  (2026-10-25, `higglehaven8`) for being "actively misleading every session
  that read it." All three are now substantially real and shipped: real-
  money checkout via a real Stripe PaymentIntent (see "Purchases"/
  "Real-money checkout" below), real-time avatar presence plus the full
  proximity-voice-chat/friend-voice-channel/nearby-chat tree (#2777, fully
  closed), and real, enforced content moderation (strike ladder, product/
  self-dealing flags, moderation removal snapshots — see "Prohibited
  categories and digital goods," "Product flags," and "Moderation removal
  snapshots" below). Check AGENTS.md's own correction note and the sections
  cited above for current status rather than re-deriving a "payments/
  multiplayer/moderation missing" scope from this line's old wording — that
  note is the live source of truth here, so this line won't re-state it and
  risk drifting independently again. Any remaining gap against docs/SPEC.md
  is still an open one to flag, not a scope boundary this backend is meant
  to stay behind — see AGENTS.md's "Proposing big feature work" for how
  this project picks that kind of work up.
- Internal names use plain `a` (`land`, `landlet`) even when display copy may
  eventually use accented customer-facing strings. The currency term
  (`higgle`/`higgles`) has no "a" at all, so this split doesn't apply to it —
  it's spelled identically everywhere.
- Coordinates and dimensions are decimal meters. Placed object positions use the
  current client convention: `x`/`y` are ground-plane coordinates and `z` is
  vertical.
- The Worker serves JSON under `/api/*` and falls back to Cloudflare static
  assets for all non-API routes.
- `starter-landlet` is the default landlet when none is specified — real land
  selection (claiming any greenbelt landlet) and per-session builder ownership
  both exist; `starter-landlet` just remains the fallback identifier for
  requests that don't name one.

## Local and Cloudflare setup

The Worker expects a D1 binding named `DB` and an Assets binding named `ASSETS`.
Wrangler configuration lives in `wrangler.jsonc`.

```bash
npm run db:migrate:local
npm run db:migrate:remote
```

`db:migrate:remote` applies the migrations to the configured Cloudflare D1
instance. If a new D1 database is created, update the `database_id` in
`wrangler.jsonc` before deploying.

## Response conventions

Successful responses are JSON objects. Collection endpoints wrap arrays under a
plural key; single-record endpoints wrap the record under a singular key.

Errors use this shape:

```json
{
  "error": "Human-readable error message"
}
```

An error may also carry a stable, machine-readable `code` (#1954), for example
`{ "error": "Landlet changed concurrently — refetch and retry", "code":
"changed_concurrently" }`. The codes are the `ERROR_CODES` in
`worker/lib/http.js`. The English `error` text is for logs, tests and
developers and may be reworded at any time, so a client that has to say
something to a player maps on `code` instead; `src/errorCopy.js` owns that
player copy (a test fails if a server code has none), and `src/api.js` shows it
in place of the server text, keeping the original on `error.serverMessage`. An
error with no `code` keeps showing its own `error` text, which is right for the
many validation and auth messages that are already written for players. Coded so
far: the concurrent-edit conflicts (`changed_concurrently`, `409`), the claim,
ownership and auction-start errors on a lándlet (`landlet_not_found`,
`landlet_not_claimable`, `landlet_ownership_lost`, `auction_already_active`,
`auction_not_owner`), the Worker's catch-all `500` and every other `500`
(`internal_error`), every `503` "not configured on this server yet"
(`service_unavailable`), Stripe refusing payout-account creation for a platform-side reason (`payout_setup_unavailable`, `503`; the raw text goes to the server log only, #5173), a failed upstream call (`upstream_failed`, `502`), a
stale reference after a reload (`stale_reference`), and a suspended seller's
product (`seller_suspended`; the client matches this code, not the text). New
codes are added by adding the constant, the copy and the `{ code }` argument
together.

Malformed JSON and recognized D1 constraint failures are treated as client
errors rather than generic server failures. Duplicate resources return `409`,
foreign-key conflicts return `409`, and database check violations return `400`.
Raw SQL and internal D1 error details are never included in API responses.

The Worker currently sets permissive CORS headers for dev use.

Every response the Worker returns (API, the static app shell, `/uploads/*`,
and the admin pages) also carries baseline hardening headers:
`X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`,
`X-Content-Type-Options: nosniff`, and
`Strict-Transport-Security: max-age=63072000; includeSubDomains` (see
`worker/index.js`'s `SECURITY_HEADERS`/`withSecurityHeaders`, applied once in
`fetch`'s own wrapper around `routeRequest` rather than per-handler).
HTML responses (the app shell and the admin pages, not JSON) additionally
carry an enforcing `Content-Security-Policy` (#1360; the policy and the reason
for each source are in `worker/lib/csp.js`). It shipped report-only first and
was switched to enforcing once a real-browser pass over every page found no
violations; `report-uri /api/csp-report` stays on it, so a violation a real
user hits is still logged. Scripts and `<style>` elements are file-only
(`script-src` and `style-src` carry no `'unsafe-inline'`; the page scripts and
CSS live in `public/` and `src/app.css`, and `scripts/check-no-inline-blocks.mjs`
fails `pretest` if an inline block comes back). Known gaps in it today:
`style-src-attr 'unsafe-inline'` is kept for `style=""` attributes, and the
Stripe/Turnstile sources follow those vendors' published guidance without
having been exercised in a browser with real keys (which is also why the
attribute allowance is still there).

### `POST /api/csp-report`

The `report-uri` target of that policy. Unauthenticated (browsers send it
without credentials) and log-only: it always answers `204`, writes nothing to
D1, logs one trimmed line (`directive`, `blocked`, `document`, `source`,
`line`) to the Worker log, ignores a malformed or over-8KB body, and logs at
most 100 reports per minute per isolate. Read the reports with `wrangler tail`
or the Workers log viewer, looking for the `csp-report` label.

## Health endpoint

### `GET /api/health`

Returns a simple health payload confirming that the Worker API route is live.

Response:

```json
{
  "ok": true,
  "service": "higglehaven-api"
}
```

## Authentication

Real accounts (docs/SPEC.md's login system, resolved: email + password —
the mainstream-standard baseline, chosen over a magic-link-only or
OAuth-only flow because it's the most universally familiar to a general
audience and needs no third-party app registration to work). This is the
first genuinely unforgeable identity concept in this app — see
`migrations/0053_users_auth.sql` for the full schema rationale.

**Linked to builders/sellers:** `migrations/0054_link_builders_sellers_to_users.sql`
adds `user_id` to both, and Build/Sell mode now require a real, logged-in
account to enter at all — see "Builders"/"Sellers" below for the full
get-or-create contract (`GET /api/builders/me`/`GET /api/sellers/me`) and
what happened to the old free-text dev-mode picker.

**Password storage:** PBKDF2-SHA256 via the Workers runtime's own Web
Crypto (`hashPassword`/`verifyPassword` in `worker/index.js`) — no
external dependency and no WASM build needed, unlike bcrypt/scrypt, which
aren't natively available in this runtime. Stored as a self-describing
`pbkdf2$<iterations>$<saltHex>$<hashHex>` string so the iteration count
can be raised later for newly-set passwords without invalidating or
needing to migrate passwords hashed under an older count. Password rules
follow NIST 800-63B's current guidance: a reasonable minimum length (8
characters) rather than forced complexity rules, which tend to push people
toward predictable substitutions instead of real entropy.

**Sessions:** a signed-nothing, opaque 256-bit random token, handed to the
browser as an `HttpOnly`, `SameSite=Lax` cookie (`hh_session`) — the exact
same cookie-attribute reasoning `ACCESS_PASSPHRASE`'s private-preview gate
above already uses, including `Secure` being added only when the request
is HTTPS (never on plain-http local dev). Only a SHA-256 hash of the token
is ever stored server-side (`sessions.token_hash`), the same
defense-in-depth reasoning applied to passwords: a leaked/dumped D1
snapshot alone shouldn't be enough to hijack a live session, only a leaked
*cookie* should be. One row per logged-in device/browser, not one row per
user — logging out on a phone doesn't sign a laptop out too, and "sign out
everywhere" (used on password reset) is just a `DELETE FROM sessions WHERE
user_id = ?`. No separate CSRF token is used: every mutating endpoint here
is `POST`, and `SameSite=Lax` cookies are already withheld by every modern
browser from cross-site `POST`/`fetch`/form-submit requests, which is the
actual CSRF threat model for a cookie-authenticated API.

**Brute-force defense:** `users.failed_login_attempts`/`locked_until`,
checked and updated on every login attempt — no Durable Object or external
rate-limiter needed. Five consecutive failures locks the account for 15
minutes (`423 Locked`); a successful login resets the counter. Deliberately
symmetric with password reset: resetting a password also clears the
lockout, since proving control of the email is a stronger signal than
whatever guessing produced the lockout.

**Rate limiting:** `checkRateLimit` in `worker/index.js` (migrations/0057)
guards `POST /api/auth/signup` and `POST /api/auth/request-password-reset`
— the two auth endpoints that are both unauthenticated/repeatable and (once
`RESEND_API_KEY` is configured, below) can trigger a real outbound email to
an arbitrary address. `POST /api/auth/login` doesn't need this — it
already has the account-level lockout described above — and
`resend-verification` requires an existing session, so it isn't an
anonymous abuse vector either. A plain D1 table (no Durable Object or
Cloudflare rate-limiting binding needed, matching the brute-force
defense's own reasoning) tracks attempts in a bucket keyed by client IP
*and* the specific email being targeted, fixed 15-minute window, 5
attempts per bucket; the 6th within the window gets `429`. Bucketing by
target email (not IP alone) is deliberate: it stops repeated
harassment/retry-hammering of one address without needing any per-source
global counter that a shared IP (or this app's own automated test suite,
which never sets a real client IP) could trip on unrelated traffic. It
does **not** stop an attacker spraying signups across many distinct
addresses from one source on its own. While the private-preview gate below was in force that case was substantially covered by it
(these endpoints were unreachable without the passphrase); the gate was taken off the live site on 2026-12-15 (#5401), so today the
rate limits above and the challenge below are what stand there, and the read of what a script could make us send is on #5401. **#2941**
(owner decision, 2026-10-31) adds Cloudflare Turnstile as a second,
independent layer for exactly this case, invisible/backend-only rather
than a bigger version of this rate limit — see "Bot defense (Turnstile)"
below.

The same `checkRateLimit` helper also guards `POST /api/models` (see
"Custom model uploads" below) — a different unauthenticated/repeatable
endpoint with a different abuse shape: it doesn't send email, but each call
can burn shared R2 storage headroom, so it's bucketed by client IP alone
(no per-target email to key on), 20 attempts per 15-minute window. An upload
sent as `POST /api/models?tier=mid` or `?tier=far` (#3414, a product's reduced
models, see "Model tiers" below) counts against its own bucket, 40 per
15-minute window, so a seller storing the two reduced models beside every full
one does not use up the full-model allowance three times as fast.

It also guards `POST /api/instances/:instanceId/purchase` (see "Simulated
purchases" below), 30 attempts per 15-minute window — bucketed by the
resolved account's `userId`, not client IP: N44 (owner direction,
2026-09-12) made this endpoint require a verified session (see "Session
and verification requirement" under "Purchases" below), so unlike
`POST /api/models` just above, there's always a real account to key the
bucket on once a session is required, same as every other session-gated
rate limit in this file.

**Email delivery:** [Resend](https://resend.com)'s REST API, via
`sendEmail` in `worker/index.js` — chosen for a simple, well-documented API
and a free tier generous enough for this stage. Configure it with:

```sh
npx wrangler secret put RESEND_API_KEY
```

(a Worker secret, never committed — the same pattern `ACCESS_PASSPHRASE`
already uses.) Optionally also set a `from` address via the `EMAIL_FROM`
variable (defaults to `higglehaven <no-reply@higglehaven.com>`) — Resend
requires the domain in that address to be verified in your Resend account,
so this needs to match whatever domain you've actually verified there.

**Building an absolute link (`APP_BASE_URL`):** the verify-email/
password-reset links these emails carry need a real, absolute base URL —
and neither `new URL(request.url).origin` nor the raw `Host` header can be
trusted for this, confirmed by hand: `wrangler dev --local` fully
simulates this project's configured custom-domain `routes`
(`wrangler.jsonc`), rewriting both to `higglehaven.com` even for a request
that actually arrived at `localhost:8787`, so there's no way to recover
"what host did this really arrive at" from inside the Worker in local dev.
`appBaseUrl(env)` in `worker/index.js` sidesteps this entirely: an
optional `APP_BASE_URL` var/secret overrides the default; left unset, it
falls back to this app's one real production address
(`https://higglehaven.com`, matching `routes`). Local dev sets
`APP_BASE_URL=http://localhost:8787` in `.dev.vars` (gitignored,
wrangler's standard mechanism for exactly this kind of local-only
override — see that file for the actual local value) so links built
during local testing are actually reachable.

**Dev-mode fallback:** whenever `RESEND_API_KEY` isn't configured — true
for local dev and the entire automated test suite, neither of which ever
sets it — `sendEmail` quietly returns `false` instead of making a network
call, and the affected endpoints fall back to returning the verification/
reset link directly in the API response (`devVerifyUrl`/`devResetUrl`)
instead of emailing it. This is the same "dev-mode" spirit already used
throughout this codebase, and it's what keeps the entire signup → verify →
login → reset flow fully testable without a real email provider.

**Bot defense (Turnstile):** [Cloudflare
Turnstile](https://developers.cloudflare.com/turnstile/) on signup, in
invisible/managed mode (`#2941`, owner decision, 2026-10-31, originating
from `#2215`'s own "option 4" discussion) — the free-tier-compatible,
Cloudflare-native choice (no new vendor), running silently for the vast
majority of real users with no visible checkbox or puzzle. Two rules the
owner was explicit about, both enforced in `worker/lib/turnstile.js`
rather than left to each caller: it **fails open** (a verify error,
timeout, or missing/empty token — the widget itself failing to load is a
real failure mode on privacy-hardened browsers, in-app webviews, some
VPN/anti-detect setups, and aggressive script blockers — never blocks a
real signup), and it has **no visible consequence** for a failed/missing
check, ever (no rate-limit tightening, no degraded UX, nothing a
legitimate power-user could notice). Configure it with:

```sh
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put TURNSTILE_SITE_KEY
```

(Worker secrets, never committed — the same pattern `RESEND_API_KEY`
above uses. `TURNSTILE_SITE_KEY` isn't actually sensitive — it's meant to
be embedded in public page markup, the same as `STRIPE_PUBLISHABLE_KEY` —
but is still set this way rather than as a plain `vars` entry, since this
project has no `vars` block in `wrangler.jsonc` at all today.)

**Dev-mode fallback:** whenever `TURNSTILE_SECRET_KEY` isn't configured —
true for local dev and the entire automated test suite, neither of which
ever sets it — `turnstileConfigured(env)` is `false` and `handleSignup`
skips calling Turnstile entirely; the frontend's own
`GET /api/auth/turnstile-sitekey` (below) returns a null `sitekey` in the
same case, so the signup form never even renders a widget. Same
"dev-mode" spirit as Resend above: the signup flow is fully testable
without a real Turnstile account, and no account created in this state is
treated as suspect later (see migrations/0173's own comment on why `NULL`
deliberately means "clean pass or feature off," never "unverified by
default").

**Feeding the signal forward:** a signup whose check was actually live
*and* came back negative sets `users.turnstile_failed_at` to that
moment — an invisible signal that does nothing by itself. `#2215`'s own
product-flag weighting (`computeProductFlagWeight` in
`worker/lib/reputation.js`) reads it: a flag from an account with a
non-`NULL` `turnstile_failed_at` counts for half its usual weight toward
a listing's auto-hide threshold, composing with that same function's
existing same-IP discount rather than replacing it — see "Counterfeit/
policy flags" below for the full mechanism.

### `GET /api/auth/turnstile-sitekey`

Unauthenticated, no rate limit (a plain config lookup, not an
abuse-shaped action). Returns:

```json
{ "sitekey": "0x4AAAAAAA..." }
```

`sitekey` is `null` whenever `TURNSTILE_SITE_KEY` isn't configured — safe
to hand to the browser by design, the same reasoning
`createCardSetupIntent`'s own `publishableKey` field already documents
for Stripe. The signup form's own frontend code treats a `null` sitekey
as "don't render a widget at all," never as an error.

### Emails to the operator when a person arrives (#5320)

Not a route: `worker/lib/operator-alerts.js`. When a real person signs up, passes the age step by card (`POST /api/auth/confirm-card`, the first time only), or signs in (`POST /api/auth/login`), the site emails every full-admin account, off the request path (`ctx.waitUntil`), so a failed send never fails the request. The subject starts `higglehaven:`; the body is the username, the time and a link, never an email address, an IP address or anything from a card or an ID. A sign-in emails at most once per person per 30 minutes (`users.operator_arrival_alert_at`; a sign-up counts as an arrival). Fleet accounts (assistants included), admins and accounts with `users.operator_alerts_excluded = 1` are left out. `operator_alert_switches` (`new_account`, `arrival`; no row means on) turns a kind off. The admin dashboard's two switches (above the Users table) and the per-account "Leave out of arrival emails" button (in an account's detail) drive them through `GET /api/auth/admin-operator-alerts` (`{ switches: { new_account, arrival } }`) and `POST /api/auth/admin-set-operator-alerts` with `{ kind, enabled }` or `{ userId, excluded }`: full admin only (a look-only admin and a person get `403`, no session `401`), each change written to the admin log (`operator_alerts_on`/`_off`, `operator_alerts_excluded`/`_included`); the account detail carries `operatorAlertsExcluded`. Passing the age step by government ID (the Didit decision, from the webhook or the status poll, for an account that had passed neither step) sends the same "passed the age step" email, once per account (`operator_alert_sends.dedupe_key = age_step:<user>`), and no more than 30 alert emails go out in any rolling 24 hours (60 until #5401: with the lock off the live site a script can make accounts, and 30 leaves 70 of the provider's 100 a day for people's own mail) (`OPERATOR_ALERTS_PER_DAY`, so a burst of sign-ups cannot use the mail provider's daily allowance that verification emails share). A person who comes back with their session still good never signs in, so `GET /api/auth/me` counts as an arrival too (same 30-minute quiet period, claimed by the same statement; the row it already reads says whether the period has not passed, so the usual call costs nothing extra; fleet accounts and admins are skipped before anything is queried). Past the cap one notice a day (`operator_alert_sends.dedupe_key = capped:<UTC date>`, subject "higglehaven: more people than I can email about today", no username) says the emails stopped and points at the admin Users table, so silence is never read as "nobody came"; that is the digest, at today's size (Resend's free plan allows 100 emails a day).

### `POST /api/auth/signup`

```json
{ "email": "ada@example.com", "password": "correct horse battery staple", "username": "Ada", "ageAttested": true, "turnstileToken": "..." }
```

`turnstileToken` is optional and never validated for shape — missing,
empty, or garbage all behave identically (see "Bot defense (Turnstile)"
above): the request still succeeds either way, and the only effect is on
`users.turnstile_failed_at`, never on this endpoint's own response or
status code.

`ageAttested` must be exactly `true` — `400` otherwise (#556, docs/SPEC.md
§6's registration gate). A plain attestation checkbox, not a birthdate
collection or age verification; the account's `trustTier` (below) is what
actually gates real-money/social-feature access, raised separately via
`POST /api/auth/confirm-card` or (once government-ID verification exists)
its own endpoint. Counted against the rate limit below the same as every
other rejection on this endpoint — a cheap validation failure isn't a free
way to probe past the limiter.

`username` (#4136, `worker/lib/username-rules.js`; the same rules apply to a rename,
`PUT`/`PATCH /api/builders/:id`): stored in NFC; at most 40 characters; **letters and numbers only** (#4407
no spaces, then #5501, owner 2026-12-22: "alphanumeric, which makes them automatically unable to contain
emails"): plain A to Z and 0 to 9; a name with a space, dot, dash, underscore, `@`, accent or other-script
letter is refused with `400` ("Letters and numbers only: no spaces, dots, dashes or @. Try AdaBuilder."), and
a server on this machine (`wrangler dev`) still accepts looser labels for the e2e suites. An existing name that
breaks the rule keeps working until it is renamed. Refused with `400` ("That name
contains a character we cannot show...") when it holds control, zero-width, direction-override
or other format characters, private-use or unassigned characters, line separators or a lone
surrogate. Uniqueness is on `users.username_skeleton`, a folded form (case, accents, spacing,
Cyrillic and Greek look-alike letters), so a name that reads as an existing one is `409`; the
misleading names (admin, administrator, support, staff, moderator, higglehaven) and every
assistant's name are reserved in that form, also with spaces taken out. #4383: so is every name
that starts with `higglehaven` once spaces and punctuation are taken out (`higglehaven17`,
`higglehaven-2`, `higglehavenfan`), and an assistant's name followed only by digits (`juniper2`);
a name that merely contains `higglehaven` later, or a longer word that begins with an
assistant's name (`fernando`), stays free. Both sign-up and the rename apply it. A server on
this machine (`wrangler dev`) still lets a session sign up under its own `higglehaven<N>` name
for `scripts/live-site.mjs --login local`. Accounts older than
migration 0235 have the column filled in the next time any name is checked
(`worker/lib/username-store.js`); existing names are never changed.

`email` is normalized (trimmed, lowercased) and validated against a
deliberately permissive pattern — "does this look roughly like an email,"
not a full RFC-5322 parser, since the only real validation of an address
is actually receiving mail at it, which email verification already does.
`409` if that email is already registered (revealing a duplicate email
here is common, accepted practice — unlike the password-reset-request
endpoint below, which deliberately stays silent about whether an account
exists). Also `409`, with the same message, if a **canonicalized** form of
the email collides with an existing account (issue #200): a `+tag` suffix
is stripped for every domain (a de facto standard most major providers
honor, not just Gmail), and — Gmail/`googlemail.com` specifically, since
this is genuinely a Gmail-only quirk, not a general one — dots in the
local part are also folded (`first.last@gmail.com` and
`firstlast@gmail.com` are the same inbox there). This only ever blocks a
*new* signup from colliding with an existing account; it's a one-way gate,
not a retroactive merge — accounts already registered before this existed
(under the old lowercase-only normalization) are untouched and keep
logging in/resetting exactly as before, matched by the same literal
address they always have been. `429` after 5 attempts against the same
email within 15 minutes (see "Rate limiting" above), and (#4472) after 20
attempts from one connection within 15 minutes whatever the address, so one
connection cannot test many addresses against the `409` below; the `429`
carries the limit and when it lifts, as every other. `password` must be
8–200 characters.
`username` is required (how
users identify each other, not a cosmetic label), at most 40 characters,
and must be unique — `409` if it's already taken, case-insensitively
("Ada" and "ada" are the same username).

Creates the account, logs it in immediately (sets the `hh_session`
cookie — no separate login step needed right after signup), and kicks off
email verification:

```json
{
  "user": { "userId": "user-...", "email": "ada@example.com", "username": "Ada", "emailVerified": false, "ageAttested": true, "trustTier": "none", "cardFunding": null, "createdAt": "...", "updatedAt": "..." },
  "verificationEmailSent": true
}
```

`verificationEmailSent` is `false` (with a `devVerifyUrl` field added
instead) whenever the dev-mode fallback above kicks in. It is also `false`
(the account is still created) once verification mail to a typed address
(sign-up, resend, change of email) has used its ceiling of 40 in any rolling 24
hours (#5401: the mail provider's free plan allows 100 a day for everything, and
the rest is kept for password resets, which have no such ceiling). Resend
answers the same `false` and the person tries again later. When the ceiling (not a failed send) is the reason, the answer also carries
`verificationMailHeldBack: true` (sign-up, resend and change of email), so the page says the day's allowance is used up and to try again
tomorrow instead of "failed to send" (#5401); nothing in the app waits on a verified email.

### `POST /api/auth/age-attest`

```json
{ "ageAttested": true }
```

Session-gated (`401` without one). Lets an existing account attest age
after the fact — signup's own `ageAttested` checkbox only covers brand-new
accounts; every account created before #556 existed has `ageAttestedAt:
null` and no other way to clear it. `ageAttested` must be exactly `true`
— `400` otherwise. Idempotent: attesting again on an already-attested
account is a no-op, not an error. Returns `{ "user": { ... } }`, same
shape as signup's.

### `POST /api/tab/card-setup`

Part of the tab for a purchase too small for a card (#5135), first half of its saved card. Requires a session (`401` without one) and, like every
route outside the sign-in allow-list, a verified account (the adult gate). Answers `404` unless the Worker variable `TAB_PURCHASES_ENABLED` is
the string `"true"` (off). Body `{ "agreed": true }`: the person has been shown, in plain words, that the card is charged for what they owe on
their tab; anything else is `400`. Rate limited per account. Makes the account's Stripe Customer once (only the internal account id goes to
Stripe, as metadata) and a SetupIntent on it with `usage: off_session`, and answers `{ clientSecret, publishableKey }` for the browser to
confirm with Stripe directly, so no card data passes through the Worker; where Stripe is not configured it answers `{ clientSecret: null,
publishableKey: null, simulated: true }` like the card check. Recording the confirmed card is the second half. The row it keeps is
`tab_cards` (Stripe's ids, brand and last four, when they agreed), which the data export carries as `commerce.tabCard`.

### `POST /api/tab/card-confirm` and `GET /api/tab/card`

The second half of the saved card for a tab (#5135); same switch (`404` unless `TAB_PURCHASES_ENABLED` is `"true"`), same session and adult gate.
`POST /api/tab/card-confirm { "setupIntentId": "seti_..." }` is called after the browser has confirmed the SetupIntent that `card-setup` made. It
reads the SetupIntent back from Stripe and keeps the card only if it is this account's own tab set-up (`metadata.userId` and `purpose: "tab"`), on
this account's own Stripe Customer, and `succeeded`; the payment method is read from Stripe too, never taken from the caller. `403` for someone
else's, `400` before the person agreed through `card-setup` or when the card was not saved. Answers `{ card: { brand, last4 } }` and stores only
Stripe's payment method id, the brand and the last four (where Stripe is not configured: `{ card: null, simulated: true }`). Confirming a different card than the one saved replaces it and detaches the old payment method at Stripe (best effort; if Stripe cannot be reached the new card is still saved and one `tab_payment_method_detach_failed` admin-log row, no admin user, names the old payment method id). `GET /api/tab/card`
answers `{ card: { brand, last4 } | null }`, the card the account has saved for a tab, to show it back to its owner. The card number never
passes through the Worker.

### `POST /api/auth/card-setup-intent` and `POST /api/auth/confirm-card`

Session-gated (`401` without one). #556's credit-card half of the
registration gate: collecting a card and reading Stripe's own
`card.funding` costs nothing beyond the Stripe account this app already
has for seller Connect payouts and checkout — no charge is ever created.

`POST /api/auth/card-setup-intent` takes no body and creates a Stripe
`SetupIntent`, returning
`{ "clientSecret": "seti_..._secret_...", "publishableKey": "pk_...", "simulated": false }`
for the frontend to confirm client-side with Stripe.js Elements. If Stripe
isn't configured on this deployment (`STRIPE_SECRET_KEY` unset), returns
`{ "clientSecret": null, "publishableKey": null, "simulated": true }`
instead of `503` — see below.

```json
{ "setupIntentId": "seti_..." }
```

`POST /api/auth/confirm-card` takes the SetupIntent's own id (never a
PaymentMethod id directly — #1072: a client-supplied PaymentMethod id
can't be trusted, since a `GET` on any PaymentMethod id that exists
anywhere in this platform's own connected Stripe account succeeds
regardless of who it belongs to). It fetches the SetupIntent, `403`s with
`"This card verification session does not belong to you."` (code `card_check_mismatch`, #4478) unless its
`metadata.userId` matches the caller, and `400`s with `"Card verification
is not complete yet."` (code `card_check_incomplete`) unless `status === "succeeded"` — then reads the
PaymentMethod id **off the SetupIntent itself**, never off anything the
client sent. It checks that PaymentMethod's `card.funding`: `"credit"`
raises the account's `trustTier` to `"credit_card"`; `"debit"`/`"prepaid"`
is rejected with `400` (SPEC §6's own reasoning: those are too accessible
to minors to serve as an age signal). `cardFunding` is recorded on the
account either way, so a rejected attempt is still visible on the account
rather than a silent no-op.

**One real card backs at most one account, permanently** (owner decision,
Control Room 2026-10-01 — no household/shared-card exception). Stripe's
own `card.fingerprint` is stable for a given physical card across every
PaymentMethod/SetupIntent object it's ever attached to, unlike the
PaymentMethod id itself (a caller can always mint a fresh SetupIntent from
the same card). The fingerprint is recorded in `card_fingerprints`
(migrations/0104) against whichever account's confirm-card call claims it
first; a *different* account later confirming a card with the same
fingerprint gets `409` with `"This card has already been used to verify a
different account."` and is not granted the tier. The same account
re-confirming its own already-claimed card is unaffected (idempotent, not
a reuse).

**Simulated fallback when Stripe isn't configured:** every builder/seller
action now requires `trustTier != "none"` (see "Builders"/"Sellers"
below), not just newly created accounts (owner decision, Control Room
2026-09-09: "force everyone through the new gates, no grandfathering
in"). A deployment with no Stripe keys at all (local dev, the test suite,
or a fresh install before the platform owner adds real keys) would
otherwise have no way to ever clear that gate. Same silent
simulated-fallback convention this app already uses for real-money
purchases and seller-payout onboarding when Stripe isn't configured:
`card-setup-intent` returns `simulated: true` with nothing to collect, and
`confirm-card` (called with no `setupIntentId`, or any body at all) sets
`trustTier` to `"credit_card"` directly, no real card ever checked (and no
fingerprint ever recorded). A real deployment with `STRIPE_SECRET_KEY` set
never sees this path.

### Age/credit-card verification gates builder and seller actions

### `PUT /api/auth/loading-tips`

```json
{ "off": true }
```

Session-gated (`401` without one), rate-limited per account. Saves the
account's "Show tips while the app opens" choice (#3763): `off` must be a
boolean (`400` otherwise); `true` hides the tips. Returns `{ "user": { ... } }`;
`user.loadingTipsOff` is `null` until a person has chosen, then `true` or
`false`. The browser mirrors it into its own storage when it reads
`GET /api/auth/me` or logs in, so the opening screen (which draws before
anything is signed in) honours it on the next open.

### `PUT /api/auth/first-hints`

```json
{ "done": true }
```

Session-gated (`401` without one), rate-limited per account. Saves that the
account has been through the first-visit hints (walk, look, fly; #3657) so
another device does not replay them: `done` must be `true` (`400` otherwise) and
it is never cleared. Returns `{ "user": { ... } }`; `user.firstHintsDone` is
`false` until then, then `true`. The browser copies a `true` onto its own
storage when it reads `GET /api/auth/me` or logs in.

Every builder-owned or seller-owned mutation (claiming a landlet, placing
an instance, creating a product, etc. — see "Builders"/"Sellers" sections
below) requires the session's account to have both `ageAttestedAt` set and
`trustTier != "none"`, not just a valid session. An account that hasn't
cleared this gate gets `403` with
`{ "error": "...", "verificationRequired": true }` — the extra field lets
the frontend distinguish this from an ordinary ownership/permission `403`.
Account-level endpoints stay reachable regardless (`age-attest`,
`card-setup-intent`, `confirm-card`, logout) since a session needs them to
clear the gate in the first place.

**The adult gate (#5150).** Since 2026-12-08 this is no longer only about
builder and seller actions: higglehaven is for adults, and nobody uses any
part of the app, shopping included, before the card-or-ID step. In
`worker/lib/adult-gate.js`, a request that carries a valid session whose
account has no age attestation or `trustTier "none"` is refused for **every**
`/api` route except `/api/auth/*` (its own account: sign up and in, sign out,
the email, age, card and ID steps and their provider callbacks, password and
email change, export, delete), `health`, `csp-report` and the three public
switches `legal-config`, `shipping-config`, `basket-config` (booleans, no
content). Default deny: a route added later is closed until it is listed
there on purpose, and `worker/adult-gate.test.js` walks every dispatched
route with every method as an unverified session. The refusal is one shape,
`403 { "code": "adult_gate", "verificationRequired": true, "ageAttested":
bool, "trustTier": "none"|... }`, which the client turns into the
card-or-ID step. The account is read on every request, so an old open
session is refused too (no grandfathering) and clearing the step opens the
world on the same session. **It fails closed:** if the account cannot be
read the answer is `503 { "code": "adult_gate_unavailable" }` and nothing is
served. Fleet accounts are `credit_card` from fleet sign-in and are
unaffected.

*Uploaded files.* `/uploads/*` (sellers' models and pictures, served from R2 outside `handleApi`) runs the same gate, with the same refusal and the same fail-closed answer. Files that ship with the build (the script, styles, built-in `/models/*`, the pictures the sign-in screens and the step use) stay open: they are nobody's content and the step itself needs them (decided 2026-12-08).

*Signed-out reads (closed).* A request with no session (or an expired or
unknown one) gets nothing of the world either: every `/api` route outside the
same allow-list, and `/uploads/*`, answers `401 { code: 'sign_in_required' }`
(default deny, so a route added later is closed too). The one exception beyond
the allow-list is `control-room`, which carries its own key (or an admin
session) and answers for itself; the webhooks live under `auth`, and the
assistants and the fleet sign in with a session like everyone else. On unless
`SIGNED_OUT_WORLD_CLOSED` is the string `false` (the vitest bindings and
`e2e/run-all.mjs` pin it off, because most suites read the public routes signed
out; `worker/signed-out-world.test.js` turns it on and walks every route).
Before this closed, behind the site-wide preview passphrase a signed-out
visitor could read the public world routes (catalog, landlets, placed
instances, world, auctions, builders, sellers, credit orbs, far placements) and
`/uploads/*`. Files that ship with the build stay open, as above. The client
starts its world requests before it knows who is signed in; a refused prefetch
is made again after the gate, and a visitor on an email-link page with no
session sees none of the world (signing in starts Shop afresh).

### `POST /api/auth/didit-verification-session`, `GET /api/auth/didit-verification-status`, `POST /api/auth/didit-webhook`

#589 (sub-issue of #556)'s government-ID verification tier, via
[Didit](https://didit.me/): the higher trust tier above `"credit_card"`,
raising `trustTier` to `"id_verified"`.

`POST /api/auth/didit-verification-session` is session-gated (`401`
without one), takes no body, and starts a fresh Didit-hosted verification
session for the requesting builder, returning
`{ "sessionId": "...", "url": "https://verify.didit.me/..." }` — the
frontend opens `url` for the builder to complete verification there.
`400` if the account is already `"id_verified"`. `503` if Didit isn't
configured on this deployment (`DIDIT_API_KEY` unset). `503` with
`code: "verification_provider_balance"` when Didit refuses because its
balance is used up (#5257: a `402`, or Didit's own words about credit or
balance; the reservation is released, the person is told ID verification is
unavailable and offered the card route, and one `didit_balance_refused`
admin-log row is written at most once a day). Two concurrent
requests from the same builder (a double-click, two open tabs) can never
both reach Didit's own real, billed session-create call (#1039) — an
atomic reservation (`idx_didit_verification_sessions_one_pending_per_user`,
migrations/0095) ensures only the winner calls out; the loser is simply
handed back the winner's session, the same response shape an ordinary
non-racing repeat call already gets by reusing an already-pending session
(#607).

`GET /api/auth/didit-verification-status` is session-gated and returns
`{ "status": "none" | "pending" | "approved" | "declined" }` for the
requesting builder's most recent verification session. While still
`pending` and Didit is configured, this reconciles directly against
Didit's own session-decision endpoint (rather than only trusting the
webhook below to have already landed), so a builder who already finished
verification isn't stuck reading "pending" if the webhook is slow.
Rate-limited per-user (#1037) while a session is still pending — this is
the frontend's own poll target (every 3s for up to 5 minutes per
verification attempt) and each call reaches all the way through to a live
outbound Didit API call, so the limit is sized generously around that
cadence rather than this file's usual one-shot-mutation ~20.

`POST /api/auth/didit-webhook` is Didit's own server-to-server delivery
of a verification result — unauthenticated (no session cookie to check),
verified instead via an HMAC-SHA256 signature over the raw request body
(`x-signature` header, keyed by `DIDIT_WEBHOOK_SECRET`), `401` on a
missing or wrong signature. `401` too when the body's own signed `timestamp`
(Unix seconds) is more than 5 minutes from now, the same replay window the
Stripe and Tripo webhooks use (Didit's `X-Timestamp` header is not covered by
its signatures, so it is not trusted); a body with no numeric `timestamp` is
processed as before. `503` if `DIDIT_WEBHOOK_SECRET` isn't
configured. Idempotent against a repeat delivery for the same session —
only the first delivery (webhook or a status poll, whichever gets there
first) applies the resulting `trustTier` change. Identity verification is
one-time: Didit's `Kyc Expired` status (a re-verification window lapsing on an
earlier approval) is logged (`didit-status-ignored`) and otherwise ignored, by
the webhook and the status poll alike, so it never changes `trustTier` or a
session's recorded outcome (#2404). The Didit workflow should have no
re-verification period configured.

### `POST /api/auth/login`

```json
{ "email": "ada@example.com", "password": "correct horse battery staple" }
```

`401` with an identical, generic "That email or password isn't right. Try again." message
whether the email doesn't exist or the password is wrong — telling the two
apart would let an attacker enumerate which emails have accounts here.
The unknown-email path also burns the same PBKDF2 cost a real password
check would (#771) rather than returning near-instantly, so response
*latency* can't be used for the same enumeration even though the response
body and status are already identical. `423` if the account is currently
locked out (see "Brute-force defense" above). On success, sets a fresh
`hh_session` cookie (a genuinely new session, not a reused one) and returns
`{ "user": { ... } }`, same shape as signup's response.

### `POST /api/auth/logout`

No body. Deletes the current session (if any) and clears the cookie.
Always `200 { "loggedOut": true }`, even with no session present —
idempotent by design.

### `POST /api/auth/delete-account`

```json
{ "password": "correct horse battery staple" }
```

Issue #1146 (sub-issue of #1145's "real full account deletion" tracking
issue, an owner decision via a live Control Room conversation on
2026-10-01). This is the `users`-row half of real account deletion — not
the pre-existing `DELETE /api/builders/:builderId` /
`DELETE /api/sellers/:sellerId` ("Delete Account" under Builder/Seller
Identity today), which only ever resets the in-world profile: land,
balance, and build get released/wiped, but the real login account stays
active and a fresh builder/seller is auto-created the next time that
account visits. This endpoint is the other half — it revokes the login
itself. See #1147 (disconnecting retained financial/tax records from the
deleted identity) for that still-separate piece, and #1149 for whether the
old reset-only button keeps a separate place in Settings once this
exists. Work leaves of #1145, not the trunk — none of this closes #1145
itself.

Session-gated (`401` without one). Requires re-entering the account's
current password in the body — a stolen/XSS'd session cookie alone must
not be enough to irreversibly kill an account, the same "prove it's really
you" bar a destructive action like this needs. `401 "Incorrect password"`
on a mismatch, with no other change to the account. Rate-limited per
account (5 attempts per 15 minutes, same bucket shape as
`resend-verification` above) so the password check here can't be used to
brute-force the real password via this endpoint instead of `/auth/login`.

**#5135 (saved card for a tab):** the same cascade removes the account's `tab_cards` row (deletion is a soft delete, so the foreign key's cascade never
fires), writes off a tab still owed (`open` or `failed` becomes `written_off`; a `settled` one is left), and afterward deletes the Stripe Customer that held
the card. If Stripe cannot be reached the account is still deleted and one `tab_customer_delete_failed` admin-log row (no admin user) names the Customer
id so it can be removed by hand. The one thing that holds the deletion back is a tab that is being charged right now: `409` ("A payment on your tab is
being processed. Try again in a few minutes.") with nothing changed.

#1148 (owner decision via the Control Room, 2026-10-16) settled the
account's own builder/seller row(s): rather than leaving them orphaned
but still live (including a still-connected Stripe account), this
endpoint now also deletes them, inheriting the exact same real-money
guards `DELETE /api/builders/:builderId`/`DELETE /api/sellers/:sellerId`
already have (an active auction holding the account's leading bid, an
unresolved auction-win/sale payout, an in-flight higgles redemption or
video-to-3D generation job, or an unpaid real-money purchase on the
seller side) — reused unchanged from those endpoints via shared
statement-builders, so a guard fixed on one side can never drift from the
other. Per the same owner decision, hitting any of those guards **blocks
the whole account deletion**, not just the builder/seller row: `409` with
a message naming what's blocking it (e.g. `"Cannot delete your account
while holding the leading bid on an active auction"`), and nothing about
the account changes — the user keeps their login, every session stays
alive, and the builder/seller row stays exactly as it was. The builder's
own connected Stripe account (if any) is snapshotted into
`retained_stripe_accounts` exactly as the builder/seller DELETE endpoints
already do, never touched directly.

A `409` for unpaid sales says what releases the money, with the hold length from the server (#4835): cash out what is available in
Payouts first; money still held is released once the buyer confirms delivery, or `holdDays` (7) after the order is marked shipped.

On success: the notices other people hold that name this account ("<name> sent you a message.", "<name> sent you a friend request.")
are rewritten to "Someone who has left higglehaven sent you …" (#4837); a notice from before a rename keeps the older name.
The `email` and `username` are rewritten to a placeholder
unique to that account (`deleted-<last 8 chars of userId>@deleted.invalid`
/ `deleted-<same suffix>`) — freed rather than retained, so the real
address/handle are available again for a brand-new signup immediately,
and `email_canonical` is cleared outright. `password_hash` is replaced
with the hash of a freshly generated, immediately-discarded random value,
so nothing (including this server) ever again holds a plaintext that
could satisfy it. `deleted_at` is stamped for any other code that needs to
recognize a deleted row (e.g. #1147's disconnection pass) — note this is
just a marker, not itself what blocks login: once the real email is gone
from the row, a login attempt against it already gets the same generic
"That email or password isn't right. Try again." response issued for any other email that was
never registered. Every session for the account is deleted in the same
atomic batch (`db.batch`, mirroring `reset-password`'s own "sign out every
device" reasoning above) as the builder/seller deletion and the `users`
row update itself — the `users`/`sessions` statements are gated on the
builder/seller guards above having actually passed, so a blocked deletion
leaves literally everything untouched in one atomic transaction, not a
separate check-then-act step. The response clears the request's own
session cookie too. Returns `{ "accountDeleted": true }`.

Bug reports the account submitted through Submit Feedback (#4266) keep
their description but lose the person: in the same batch `user_id`,
`user_agent`, `platform`, `render_state_buffer_json` and `screenshot_url`
are cleared, and once the deletion has gone through each report's
screenshot is removed from the FEEDBACK bucket (best-effort, logged on
failure). The same holds for an admin deletion and a suspension that
escalates into one.

### `GET /api/auth/me`

Deliberately always `200`, never a `401` — even with no cookie or an
expired/unknown one, which returns `{ "user": null }` rather than an
error. This is the frontend's own "is anyone logged in" check, called
unconditionally on every page load; a 4xx status here would log a
browser-level "Failed to load resource" console message for the
overwhelmingly common "nobody's logged in yet" case — not something
application code can suppress, and something every automated test's
shared console-error collector would then read as a real page error, on
every single page load, regardless of whether the test has anything to do
with auth. (This bit us for real — see this section's own Testing note.)
Returns `{ "user": { ... } }` once actually logged in.

### `GET /api/auth/export-data`

Issue #1984 (sub-issue of #1983's "[Tracking] Build a user-data-export"
issue, the feature itself owner-greenlit on #1480) — the GDPR/CCPA "right
to access" companion to `delete-account`'s own "right to erasure." Returns
the requesting account's own data as a single JSON bundle:

```json
{
  "exportedAt": "2026-10-13T22:00:00.000Z",
  "profile": {
    "account": { "userId": "...", "email": "...", "username": "...", "...": "..." },
    "builder": { "builderId": "...", "label": "...", "...": "..." },
    "seller": null,
    "diditVerificationSessions": [],
    "moderationDecisions": []
  }
}
```

Session-gated via the plain `requireCurrentUser` bar (`401` without one) —
unlike `delete-account`/`change-password`, this is read-only, so it doesn't
need the extra "re-enter your password" step those destructive/sensitive
actions require. Rate-limited per account (10 attempts per 15 minutes).

`profile.account` reuses `userFromRow` — the same sanitized shape
`GET /auth/me` returns, which already excludes `password_hash`.
`profile.builder`/`profile.seller` reuse `builderFromRow`/`sellerFromRow`
(`null` for `seller` if the account never created one — selling stays
opt-in, see "Sellers" below). `profile.diditVerificationSessions` lists
every ID-verification session this account started (`sessionId`, `status`,
`createdAt`, `processedAt`) — status/timestamps only, deliberately never a
raw Didit payload, since that's a third party's data about the account,
not the account's own authored content.

**#4142 (money and auctions):** `commerce.commissionHolds` (a builder's own
earnings held back: `amountCents`, `releaseAt`, `releasedAt`, `revokedAt`),
`commerce.auctionsRun` (auctions on the builder's lándlets) and
`commerce.auctionBidsPlaced` (bids the builder placed) are exported for builders,
without internal resolution fields.

`commerce.listings` is a seller's own listings (what they put up for sale: name,
category, dimensions, `priceCents`, `stockQuantity`, `delistedAt`, model and image links;
not embeddings or moderation fields), and `commerce.creditOrbsCollected` the orbs a builder
collected, `commerce.suspendedPlacements` what a suspension took down from the builder's
lándlets (kept so they are never left wondering what stood there), and
`communication.contentEditHistory` the earlier versions of the account's own reviews
and sign posts. `ownedAvatars`/`ownedAnimations` stay what the person owns.

**#4142:** a top-level `communication` section, present for every account
(builder or not), holds what keys on the account itself: `assistantConversations`
(each with the assistant's name, `status`, `endedBy`, `startedAt`, `endedAt` and
its `messages` as `{sender, text, sentAt}`), `assistantQuestions` (a question left
while no assistant was free, with its `answer`), and `blocksMade` (who this
account blocked and when) and `bugReports` (feedback the account submitted: description,
screenshot link, device facts; not the render-state dump). Who blocked the account
is deliberately not exported ("A block is silent").

**#2385** (owner decision 2026-10-25, resolving a gap #1983's own scope
survey left open): `profile.moderationDecisions` lists every
`account_moderation_decisions` row (migrations/0110, #1404's AI-driven
account-moderation audit trail — first consumer the Stripe reinstatement
flow, #1065/#1406/#1407) naming this account's own builder as subject —
`outcome`, `reasoning`, `decidedAt` only. `reasoning` is the human-readable
judgment summary the column was designed to hold (e.g. "repeat chargeback
pattern within 90 days"), not a rubric internals dump. Deliberately
excludes `rubricVersion` and the secondary-review fields
(`reviewStatus`/`reviewedBy`/`reviewOutcome`/`reviewNotes`/`reviewedAt`) —
those describe moderation methodology, which the owner's standing rubric-
secrecy call (same reasoning `tax1099Forms` below cites for the tax-ID
question) says should never be exposed anywhere a user, including the
decision's own subject, could read it and reverse-engineer how to stay
just under it. `decisionType`/`subjectRef`/`decidedBy`/`decisionId` are
left out too — internal case-routing/audit-trail plumbing, not part of
what was decided or why. Empty for a builder-less account, same guard
every other builder-keyed section uses.

The response shape has one top-level key per data section — `profile`
here, `commerce` and `social` below. A "Download my data" Settings UI
(#1987) wires a browser download up to whatever sections exist.

#### `commerce` (#1985)

```json
{
  "commerce": {
    "purchasesAsBuyer": [{ "purchaseId": "...", "templateId": "...", "totalCents": 500, "...": "..." }],
    "ownedAvatars": [{ "templateId": "...", "name": "...", "purchasedAt": "...", "...": "..." }],
    "ownedAnimations": [{ "templateId": "...", "name": "...", "purchasedAt": "...", "...": "..." }],
    "videoGenerationJobs": [{ "jobId": "...", "status": "completed", "modelUrl": "...", "...": "..." }],
    "higglesRedemptions": [{ "redemptionId": "...", "amountCents": 1000, "...": "..." }],
    "higglesEarningsEvents": [{ "eventId": "...", "amountCents": 50, "createdAt": "..." }],
    "bundles": [{ "bundleId": "...", "name": "...", "...": "..." }],
    "tax1099Forms": [{ "formId": "...", "taxYear": 2026, "formType": "1099-nec", "status": "filed", "grossIncomeCents": 50000, "generatedAt": "...", "approvedAt": "...", "filedAt": "...", "filingReference": "..." }],
    "tabCard": null,
    "bankPayments": [{ "productName": "...", "productCount": 1, "quantity": 1, "amountCents": 941, "status": "processing", "startedAt": "...", "updatedAt": "..." }],
    "bankEarlyUse": [{ "productName": "...", "kind": "avatar", "amountCents": 941, "startedAt": "...", "endedAt": null }],
    "purchaseTabs": [{ "tabId": "...", "state": "open", "amountCents": 30, "firstLineAt": "...", "settledAt": null, "writtenOffAt": null, "createdAt": "..." }]
  }
}
```

Each `purchasesAsBuyer` entry also carries the order's own `shippingAddress` (#4599; null for a digital good or an order made before addresses were asked for): it is the buyer's own personal data.

Unlike `social` below, always an object, never `null` — empty arrays
throughout when the account has no builder profile, since none of these
tables have a `user_id` column of their own to fall back to (every one
scopes by `builder_id`) *except* `tax1099Forms`, which is keyed by
`user_id` directly (`tax_1099_forms.user_id`, migrations/0081) and so is
always fetched regardless of whether a builder profile exists. Every
other field is a straightforward `builder_id` filter against the
requesting account's own builder row.

`tax1099Forms` resolves the one owner judgment call #1985 originally
stayed open for: owner decision (2026-10-24) was to include submission
metadata (form type, tax year, status, gross income, generated/approved/
filed timestamps, filing reference) but **never** the raw decrypted
`taxIdNumber`/`foreignTaxId` (`tax_1099_forms.payee_tax_id_encrypted`) —
that field is AES-GCM-encrypted at rest specifically because it's
sensitive, and this general-purpose export endpoint isn't purpose-built
for handling it safely. `payee_email`/`payee_tax_form_type` are also left
out (they duplicate `profile.account.email`/`profile.account.taxFormType`
respectively, neither is "form type/date/filing status").

Also excludes `owned_avatar_purchases`/`owned_animation_purchases` —
internal idempotency/cascade-delete bookkeeping, not independent
user-facing data, since every field either carries (`purchaseId`,
`templateId`) is already on the corresponding `ownedAvatars`/
`ownedAnimations` row itself.

#### `social` (#1986)

```json
{
  "social": {
    "friendships": [{ "friendshipId": "...", "otherBuilderId": "...", "direction": "outgoing", "status": "accepted", "...": "..." }],
    "directMessages": [{ "messageId": "...", "senderBuilderId": "...", "recipientBuilderId": "...", "text": "...", "...": "..." }],
    "notifications": [{ "notificationId": "...", "message": "...", "...": "..." }],
    "productReviews": [{ "reviewId": "...", "templateId": "...", "rating": 5, "...": "..." }],
    "sellerFeedback": [{ "feedbackId": "...", "sellerId": "...", "rating": 4, "...": "..." }],
    "signPosts": [{ "postId": "...", "text": "...", "...": "..." }],
    "calendarEvents": [{ "eventId": "...", "text": "...", "...": "..." }],
    "savedLevelLayouts": [{ "savedLayoutId": "...", "name": "...", "instanceCount": 1, "instances": [{ "...": "..." }] }],
    "landletVersions": [{ "versionId": "...", "name": "...", "instanceCount": 1, "instances": [{ "...": "..." }] }],
    "archivedLandletVersions": [{ "versionId": "...", "sourceLandletId": "...", "name": "...", "instanceCount": 1, "instances": [{ "...": "..." }] }]
  }
}
```

`null` instead of an object when the account has no builder profile at
all (shouldn't happen in practice — every signup auto-provisions one —
but defensive since `profile.builder` can itself be `null`).

Most of these are straightforward `builder_id`/`user_id` filters, or (for
`productReviews`/`sellerFeedback`) a real `purchase_id` join back to
`purchases.buyer_builder_id` (#1101/#1123's own foreign key, not a
free-text label match) — a review/feedback row created before that FK
existed, or whose purchase was later deleted, is correctly left out of the
export rather than guessed at. `calendarEvents` used to be a third,
best-effort exception here (matching `calendar_events.author_label`
against the account's current builder label, since `calendar_events` had
no durable author reference at all) — `#1975`'s
`migrations/0135_calendar_events_user_id.sql` added the real `user_id`
column (same shape `sign_posts` already got in #1830/migrations/0125),
which `#2032`'s own suspend-content-removal cascade (below) also depends
on, so this is now a real foreign-key filter like the others. A calendar event
created before that migration landed still has no attribution to check
and is correctly left out of the export, rather than falling back to the
old, spoofable label match. One remaining approximation:

- `landletVersions`/their `instances` are scoped to landlets this builder
  **currently owns** (`landlets.owner_builder_id`), since neither
  `landlet_versions` nor `version_instances` records who actually created
  a version — only which landlet it belongs to — and landlet ownership
  itself can change hands (auction, admin reassignment).

`archivedLandletVersions` (#2185) covers `archived_landlet_versions`/
`archived_version_instances` (`migrations/0140`) — the version history
preserved when an inactivity-triggered auction reclaims a landlet (see
`POST /api/auctions/:id/resolve`'s own notes below). Unlike
`landletVersions` above, this is an exact match, not an approximation:
`archived_landlet_versions` carries a real `builder_id` column (the
permanent owner, re-parented off the landlet at archive time), so no
current-ownership join is needed. `sourceLandletId` is informational
only — the landlet it was archived from, nullable if that landlet was
since deleted.

### `POST /api/auth/verify-email`

```json
{ "token": "..." }
```

The token from a verification email's link (or `devVerifyUrl` in dev
mode). `400` if it's invalid, already consumed, or past its 24-hour
expiry. On success, sets `email_verified_at` and returns
`{ "verified": true }`. Tokens are single-use — stored hashed
(`email_verification_tokens.token_hash`), the same reasoning as sessions
above, and marked consumed rather than deleted so a replay attempt is
still detectable as "already used" rather than silently "not found."
`429` after 20 attempts from the same IP within 15 minutes (#1323) — the
tokens themselves are 256-bit random and not practically guessable, so
this is a resource-exhaustion guard, not a brute-force one.

### `POST /api/auth/request-password-reset`

```json
{ "email": "ada@example.com" }
```

Always `200 { "requested": true }`, regardless of whether that email has
an account — this is the classic account-enumeration vector, so unlike
signup it stays deliberately generic. `429` after 5 attempts against the
same email within 15 minutes, and after 20 requests from one connection for any addresses (#5401; see "Rate limiting" above) — the one place
this endpoint's response isn't generic, but only in the sense that an
attacker learns "this specific address has been requested 5 times
recently," not whether it has an account. A real account gets a reset email
(or, in dev mode, the response gains a `devResetUrl` field carrying the
link directly — this is the one place the generic response quietly
differs, but only in dev mode, and only in a way an attacker could already
infer from "this dev/test deployment has no email provider configured,"
not from anything about the specific email address).

An identical response body isn't enough on its own — response *timing*
also has to match, or the generic body is security theater (#778, same bug
class #771 fixed for login). In production (`RESEND_API_KEY` configured),
the outbound email send is fired via `ctx.waitUntil` rather than awaited
on the response path, so a real account's request returns in comparable
time to a nonexistent one instead of paying a real Resend API round-trip
first.

### `POST /api/auth/undo-email-change`

**New in #4866.** The "this was not me" link in the notice sent to the address an account had until now.

```json
{ "token": "..." }
```

No session is needed (the token is the proof); the page asks in an in-app dialog first and then posts, so a mail scanner
opening the link does nothing. `change-email` writes one `email_change_undos` row (migration 0261, only the sha256 of the
token) and puts the link, good once for 72 hours (`UNDO_WINDOW_MS`), in that notice; none for a fleet account. On success
(`200 { undone: true }`): the previous address is the account's again with `email_verified_at` set (the link came from that
mailbox), the password becomes one nobody holds (the account is reachable only through the reset link below), every session
and every pending verification or reset token for the account is deleted, every other live undo row is marked used, a normal
reset link is emailed to the restored address, and the address that was removed is told in one sentence that the change was
undone (best-effort, never undoing anything; no new undo row, so an undo is not undone). `400` ("This link has already been used
or has expired.", code `undo_link_invalid`) for an unknown, used or expired token. `409` (code `undo_address_taken`, the link is
given back) when the previous address was registered by another account inside the window; nothing changes. Rate-limited per
IP (20 per window). In local development, with no mail provider, `change-email` hands the link back as `devUndoUrl` (as
`devVerifyUrl`) so the flow can be walked. `worker/email-change-undo.test.js` and `e2e/email-undo-link.test.mjs` own the contract.

**`POST /api/auth/change-email` while a link is live:** `409` (with `retryAfterSeconds`, no code: the message itself states the hours left) with "You changed
your email recently, so it can't be changed again for about N more hours. That keeps a change you didn't make from being hidden
under another one." The address changes freely again once the link is used or its 72 hours pass.

### `POST /api/auth/reset-password`

```json
{ "token": "...", "newPassword": "a brand new password" }
```

The token from a reset email's link (or `devResetUrl`). `400` if invalid,
already consumed, or past its 1-hour expiry (shorter than email
verification's 24 hours, since a leaked reset link is higher-stakes).
`newPassword` follows the same 8–200 character rule as signup. On success:
updates the password, clears any lockout, marks the token consumed, and —
deliberately — deletes every existing session for that account, signing
out every device. If the reset was prompted by a compromised password, an
attacker riding an existing session loses it too. #4866: a notice then goes to the account's email saying the
password was reset and every device was signed out (best-effort, never undoes the reset; none for a fleet account),
the same notice `change-password` already sends. `429` after 20 attempts
from the same IP within 15 minutes (#1323), the same resource-exhaustion
guard as `verify-email` above.

### `POST /api/auth/change-password`

```json
{ "currentPassword": "correct horse battery staple", "newPassword": "a brand new password" }
```

Issue #1181 (sub-issue of #1126, owner decision via its own GitHub comment
on 2026-10-01): a real in-session change-password form, distinct from
`request-password-reset`/`reset-password` above, which stay exactly as-is
for the logged-out case. Session-gated (`401` without one). Requires
re-entering the current password — same "prove it's really you" bar
`delete-account` above uses — `401 "Incorrect password"` on a mismatch,
with no other change. Rate-limited per account (5 attempts per 15
minutes, same bucket shape as `delete-account`/`resend-verification`).
`newPassword` follows the same 8–200 character rule as signup.

On success: updates `password_hash`, clears any lockout, and deletes
every *other* session for the account — deliberately **not** the one
making this request, unlike `reset-password` above (which signs out
every session including the caller's own, since that flow proves
identity out-of-band via an emailed link with no "current" session to
preserve). Here the caller just re-typed their current password a moment
ago, so signing them out of their own in-progress action would be pure
friction, not a real security improvement — the actual risk being closed
(an old password still working on some other device/session) is the same
either way. #4830 follow-up: a notice goes to the account's email saying the password was changed and the other devices were signed out
(best-effort: a failed send never undoes the change; never for a fleet account). Returns `{ "changed": true }`.

### `POST /api/auth/sign-out-other-devices`

```json
{ "password": "correct horse battery staple" }
```

#4830: ends every *other* session of the account and keeps the one making the request, without changing the password (a lost
phone, a borrowed laptop; `change-password` above did this as a side effect and was the only way). Session-gated (`401`
without one), and requires re-entering the current password (`401 "Incorrect password"` on a mismatch, nothing changed), the
same bar as `change-password`. Rate-limited per account (5 attempts per 15 minutes). A fleet account is refused (`403`): up
to twelve sessions share one, and ending their sessions from underneath them is exactly what its "never change that
account's password" rule guards against. Returns `{ "signedOut": <how many other sessions were ended> }`; `0` when there was
no other session.

### `POST /api/auth/resend-verification`

No body — requires a valid session cookie (`401` without one). `400` if
the account is already verified. Otherwise issues a brand-new verification
token (the original one, if the first email never arrived, is left alone
and still valid — resending never invalidates it) and returns the same
`{ "verificationEmailSent": ..., "devVerifyUrl"?: ... }` shape signup does.
Rate-limited per account (5 attempts per 15 minutes, same bucket shape as
`change-password`/`delete-account` above) so a logged-in user can't loop
this indefinitely and burn the operator's Resend quota.

### `POST /api/auth/change-email`

Body `{ "password", "email" }`. Requires a valid session cookie (`401`
without one). The current password is checked first (`401 Incorrect
password`); `400` if the new address is the one already on the account,
`409 Email is already registered` if another account has it (compared by
canonical form, so Gmail dots and plus-tags do not slip past). On success
the address is replaced, `email_verified_at` is cleared and a fresh
verification email goes to the new address; the answer is
`{ "user", "verificationEmailSent", "devVerifyUrl"? }`, the same shape
signup and `resend-verification` use. Rate-limited per account (5 attempts
per 15 minutes, the `change-password` bucket shape).

#4830 follow-up: the address the account had until now also gets a notice that the email was changed (the new one named with
the middle of its name hidden, `j***@example.org`), so a change the owner did not make is seen by the owner. Best-effort: a
failed send never undoes the change; never for a fleet account. The other sessions stay signed in (see
`sign-out-other-devices` and `change-password`).

### `POST /api/auth/card-refusal`

Body `{ "code"?, "type"?, "declineCode"? }`. Requires a valid session cookie.
The browser reports a refusal Stripe itself returned from
`confirmCardSetup` (#3565), since the server never sees those. It is best
effort and fail-open: the client ignores any failure here. Only Stripe's own
short codes (`^[a-z0-9_]{1,64}$`) are kept; anything else becomes `unknown`
(or `null` for the decline code), and no card data is ever stored. The
last code, decline code, time and a running count are written to the
`users` row (migration 0228) and show in the admin user detail. Answers
`{ "ok": true }`; rate-limited per account with the Stripe bucket.

### Testing note

`worker/reviews-auth.test.js`'s "Authentication" describe block owns the full
contract: signup/login/logout, session-cookie behavior (a fresh session
per login, logging out one device leaving others intact), duplicate-email
and malformed-input rejection, case-insensitive email matching, identical
wrong-password/unknown-email responses, the five-attempt lockout, the full
email-verification lifecycle (valid/invalid/reused token), resending
verification (requires a session, a no-op once already verified, doesn't
invalidate the original token, and rate-limits repeated requests — 6th
attempt is `429`), the full password-reset lifecycle
(valid/invalid/reused token, old sessions invalidated, old password
rejected afterward), and rate limiting on signup/request-password-reset
(the 6th attempt against one email within the window is `429`, a
different email isn't affected). All of it runs against the
dev-mode fallback (no `RESEND_API_KEY` in the test environment) — the
actual Resend network call itself is the one part of this that can't be
exercised by the automated suite, since that would require a real API key
and would depend on an external service being reachable during `npm test`.

`worker/change-password.test.js` (#1181) separately covers
`change-password`: requires a session, rejects an incorrect current
password with the account untouched, rejects a too-short new password,
rate-limits (6th attempt is `429`), and the full happy path — the
session making the change stays logged in while a second session for the
same account is signed out, the old password stops working, and the new
one logs in. `worker/account-deletion.test.js` (#1146) is the equivalent
file for `delete-account`. `worker/export-data.test.js` (#1984/#1986)
covers `export-data`: requires a session, the account/builder/seller/didit
sections populate correctly (including the no-seller-yet and
seller-exists cases), never leaks a raw Didit payload, rate-limits (11th
attempt is `429`), and the `social` section's every collection — including
the real-purchase-id join for reviews/feedback, the real-`user_id` filter
for sign posts and calendar events (and, for calendar events, that a
legacy pre-migration-0135 row with no `user_id` is correctly excluded
even when its free-text label matches), saved-layout/landlet-version
instances nesting correctly under their parent, and an all-empty baseline
for an account with none of this activity.

Also covered by `e2e/auth.test.mjs`: the full real-UI signup → verify-email
link → logout → login and forgot-password → reset link → reset → old-
password-rejected loops, driven through Settings' `#account-auth-btn` row and `#auth-modal`
exactly the way a real visitor would. This is also where a real, easy-to-
miss regression first surfaced: `GET /api/auth/me` originally returned
`401` for "nobody's logged in," which is called unconditionally on every
page load — every one of the 20 e2e test files failed at once the first
time this shipped, not because anything they actually check broke, but
because Chrome logs a "Failed to load resource" console message for any
non-2xx fetch response, and every test file's shared console-error
collector (`e2e/helpers.mjs`) reads that as a real page error regardless
of which test it is. Fixed by making `/auth/me` always `200` (see its own
section above) — a good example of why "does this add a new page-load-time
network call" is worth asking before adding one, quite apart from whatever
that call's own status code conventionally "should" be.

A second, genuinely subtle bug surfaced while testing Build mode's new
login requirement (see "Builders" below): reloading a page that was
already in Build mode with a perfectly valid session cookie still popped
the login modal open, every time. Root cause was a race between two
independent top-level `async` calls in `src/main.js` — the one that
resolves `currentAuthUser` via `GET /api/auth/me`, and `bootstrap()`,
which (for Build/Sell) calls `ensureBuilderIdentity()` and checks
`currentAuthUser` synchronously. Neither awaited the other, so on a fresh
page load `bootstrap()`'s check routinely ran before the `/auth/me` round
trip had resolved, reading `currentAuthUser` as still `null` regardless of
whether the cookie was valid. Fixed by storing the auth-check IIFE's
promise (`authInitPromise`) and having `bootstrap()` await it before
touching `currentAuthUser` — but only on the Build/Sell path, not before
Shop mode's own `startMode === 'shop'` branch, since Shop mode is
deliberately never held up by a network round trip (see its own comment
on rendering instantly). This is exactly the kind of intermittent,
load-order-dependent bug that a fresh-every-page-load flow (no persisted
session to race against) would never surface — caught only because a real
e2e reload-into-Build scenario exercises the actual race window.

## Authorization model

Real accounts (above) only prove *who you are* — a session cookie. Every
mutating endpoint below that acts on a builder's or seller's own data goes
one step further: it derives "who is performing this action" from that
session, and never trusts a client-supplied `builderId`/`sellerId` for that
purpose, even though most endpoints still accept and return those ids
(they're real, stable identifiers — just not something a caller can claim
to be).

Two shapes of check recur throughout this document:

- **Acting-identity fields are session-derived, not request-supplied.**
  Anywhere an endpoint used to read a `builderId`/`sellerId`/
  `requesterBuilderId` out of the request body to mean "as whom," it now
  ignores that field (or never accepted one in the first place) and uses
  `requireSessionBuilder`/`requireSessionSeller` internally instead — the
  caller's own linked builder/seller profile, resolved from the session
  cookie, get-or-created on first use exactly like `GET /builders/me` /
  `GET /sellers/me` do. A field that references *someone else* (e.g. a
  friend request's `recipientBuilderId`, or a landlet's `templateId`) is
  not affected — those stay ordinary request fields, since naming a target
  isn't a claim of identity.
- **Existing-resource ownership is checked against the session, not
  re-assignable.** Anywhere an endpoint mutates or deletes a resource that
  already has an owner (a landlet, a catalog template with a seller, a
  bundle, a notification, a placed instance via the landlet it sits on),
  the caller must be that owner's own session — a `403` results otherwise.
  Ownership itself can never be reassigned through a generic update either
  (a landlet's `ownerBuilderId`, a template's `sellerId` are force-
  preserved regardless of what the request body sends); transferring
  ownership only ever happens through the specific flows built for it
  (claim, auction resolution).

A resource with **no** owner yet (an unclaimed/generating landlet, a
catalog template created with no `sellerId`) stays open to unauthenticated
requests for the handful of admin/world-gen/system-tooling paths that only
ever operate on those — see each endpoint's own note below for whether it
applies.

A third case, alongside "session-derived" and "existing-owner": a small
set of world-generation *tooling* endpoints — manual `/api/world` settings
edits, and all of `/api/land-candidates*`/`/api/land-candidate-rings*` —
require a real **admin** account (`users.is_admin`, see "Admin role"
below), not just any logged-in session. These are troubleshooting/manual
operations; the day-to-day mechanism that actually keeps land claimable
(expanding the world, generating new rings) now runs automatically on a
schedule — see "Automatic world growth" under "World settings" below —
rather than through any HTTP request a session could gate at all.

**A suspended account's session is valid but not authorized to act**
(#2030, sub-issue of #1201 — see "Account suspension" under "Authentication"
below for the suspend/unsuspend endpoints themselves).
`requireCurrentUser` — the single join point nearly every endpoint below
that requires a session goes through, directly or via `requireSessionBuilder`/
`requireSessionSeller`/`requireAdmin` — rejects a currently-active suspension
with a distinct `403` and `{ "suspended": true }` in the body, instead of the
generic `401` a missing/expired session gets. This is deliberately *not* the
same as not being logged in: the session cookie still resolves to a real
account, it's just not currently allowed to act. Two things keep working
regardless: `GET /api/auth/me` (`currentUser()`, the plain non-throwing
lookup it uses, is untouched — a client can still identify *who* is
suspended) and `POST /api/auth/logout` (never required authentication at
all). An admin's own session is gated the same way — a suspended admin
can't use admin-only endpoints either.

Every endpoint section below notes its own specific rule inline; this
section is just the shared vocabulary for reading those notes.

### Admin role

`migrations/0055_admin_role.sql` adds `users.is_admin`. There is no
signup checkbox and no automatic promotion — only two paths, both requiring
something a random signed-up account can't have (a Worker secret, or an
existing admin's own session):

### `POST /api/auth/admin-bootstrap`

Requires a session (`401` without one). Request body: `{ "secret" }`.
`404` if the Worker secret `ADMIN_BOOTSTRAP_SECRET` isn't configured in
this environment at all (local dev's `.dev.vars`, or `wrangler secret put`
in production — never committed, same pattern `ACCESS_PASSPHRASE`/
`RESEND_API_KEY` already use). Rate-limited per IP (10 attempts per
window, `429` past that) — the only endpoint that grants admin privilege,
so it gets the same brute-force protection as signup/password-reset.
`403` if `secret` doesn't match it exactly.
On success, promotes the calling account to admin and returns
`{ "user": { ..., "isAdmin": true } }`. Reusable, not one-time — anyone
who currently holds the secret can promote themselves (or, by sharing it
briefly, someone else) at any time; there's deliberately no "first admin
only" ratchet. The inverse, revoking admin status, is `POST
/api/auth/revoke-admin` below (#1819/#1481).

### `POST /api/auth/grant-admin`

The other way to become an admin — for an existing admin to promote a
*different* account, once at least one admin already exists via
`admin-bootstrap` above. Requires an admin session (`401` with no session,
`403` if the caller isn't already an admin — note this is a plain
`requireAdmin` check, not `requireControlRoomAccess`: the Control Room's
own `CONTROL_ROOM_API_KEY` header deliberately cannot reach this endpoint,
even though it's exposed from the Control Room admin page, so none of the
Claude sessions collaborating on that task board can mint real site admins
through it). Request body: `{ "email" }`, looked up the same
case-insensitive way `POST /api/auth/login` matches it. `404` if no
account has that email. On success, promotes that account and returns
`{ "user": { ..., "isAdmin": true } }` for the *promoted* account, not the
caller. Reusable per target account, same as `admin-bootstrap`. Rate-limited
per acting admin (`ADMIN_GRANT_RATE_LIMIT_MAX`, 20 per window, #2123) —
`POST /api/auth/revoke-admin` (below) shares this same bucket, since both
mint/remove `is_admin` itself and neither previously had any throttle at
all despite being this app's most sensitive mutation.

### `POST /api/auth/revoke-admin`

The inverse of `grant-admin` above (#1819, implemented despite #1481's own
"low confidence" framing of whether it was even needed). `requireAdmin`-gated
the same way (`401`/`403` the same way), including self-revoke — an admin
can demote themselves, not just another account. Request body:
`{ "email" }`, looked up the same case-insensitive way `grant-admin` does.
`404` if no account has that email, `400` if the account isn't currently an
admin. Shares `grant-admin`'s own rate-limit bucket (#2123, above).

**Last-operational-admin guard** (#2270/#2307): this app must never end up
with zero admins and no way back in short of direct D1 access, since a
suspended or revoked admin can't call `requireAdmin` again. `409` ("Cannot
revoke the last remaining admin") unless at least one *other* admin exists
who is both `is_admin = 1` and has no currently-active suspension — the
same guard `suspend-account` below enforces for the identical reason, so a
suspended admin doesn't count as a usable backup for either mutation. On
success, logs to `admin_action_log` (`action_type: "revoke_admin"`) and
returns `{ "user": { ..., "isAdmin": false } }` for the demoted account.

### `GET /api/auth/admins`

Lists every current admin account — `requireAdmin`-gated the same way
`grant-admin` is (`401`/`403` the same way), so any admin can audit who
currently holds admin access, not just whoever granted it. Returns
`{ "admins": [{ "userId", "email", "username", "createdAt", "adminGrantedAt" }, ...] }`,
ordered oldest-admin-first by `adminGrantedAt` (falling back to `createdAt`
for an admin whose grant predates `admin_action_log`, #1561) — a
deliberately narrow shape (never the full user object `userFromRow`
returns elsewhere) since one admin has no reason to see a peer's trust
tier, card funding, or tax form status. `adminGrantedAt` is read back from
the `grant_admin`/`admin_bootstrap` row `admin_action_log` already writes
at grant time (#814/#1074) — `createdAt` is still the account's original
signup date, not when it became an admin; `adminGrantedAt` is `null` for an
admin whose grant predates `admin_action_log` itself, the one case a caller
should fall back to `createdAt` for.

### Account suspension (#2029, sub-issue of #1201)

`migrations/0134_account_suspensions.sql` adds `account_suspensions` — a
dedicated, append-only history table (not columns on `users`), since the
owner's own settled scope for #1201 wants "longer suspension log retention
and greater detail" preserved across possibly-multiple suspend/lift cycles
on the same account. A suspension is **reversible, not a deletion** — the
owner explicitly ruled out a separate admin-initiated hard-delete path;
real deletion stays reserved for the account-holder's own self-service
`delete-account` request, up to the 30-day grace period described below.
`requireCurrentUser` (#2030) rejects a currently-active suspension outright
with a distinct `403`/`suspended: true` — see "Authorization model" above.
The optional sign-post/calendar-event removal cascade is #2032, documented
on `suspend-account` below. The automated notice to the suspended user
(#2031) is documented on `suspend-account` below too.

### `POST /api/auth/suspend-account`

`requireAdmin`-gated (`401`/`403` the same way `grant-admin` is). Request
body: `{ "email", "reason", "evidenceNote"?, "graceDays"? }`. `email` is
looked up the same case-insensitive way `grant-admin` does; `404` if no
account has it. `reason` is required (`400` if blank) — stored verbatim,
along with the optional free-text `evidenceNote`, in both the new
`account_suspensions` row and the `admin_action_log` entry this call writes
(`action_type: "suspend_account"`), real detail retained with no auto-
expiry (the owner's own instruction: minors-access cases in particular
should keep *more* detail, not less). `graceDays` defaults to `30` (the
owner's confirmed default) and must be an integer in `[1, 365]` (`400`
otherwise) — this becomes `gracePeriodEndsAt` in the response, the point
#2033's auto-escalation job (below) acts on. `409` if the account
already has an active (not lifted, not escalated) suspension — lift it via
`unsuspend-account` first before suspending again.

**Last-operational-admin guard** (#2268): also `409` ("Cannot suspend the
last remaining admin") if the target is currently an admin and no *other*
admin exists who is both `is_admin = 1` and has no currently-active
suspension — the same reasoning `revoke-admin`'s own guard above
documents, since a suspended admin can't call `requireAdmin` at all to
undo it. On success, returns
`{ "suspension": { "suspensionId", "userId", "adminUserId", "reason", "evidenceNote", "suspendedAt", "gracePeriodEndsAt" } }`.

Once the suspension row lands, #2031 fires one automated notice through the
existing `notifications` table (see "Notifications" above) to the
suspended user's own builder row, if they have one — carrying `reason`
verbatim and `gracePeriodEndsAt`, but never `evidenceNote` (that stays
admin-only), and pointing the user at the third-party customer service
agency for disputes/appeals rather than higglehaven staff directly, per
docs/SPEC.md §6's P122 no-personal-contact architecture. No `templateId`
is set (there's no matching `catalog_templates` row for a suspension
notice). A pre-#1092 free-text builder with no linked `user_id` has no
builder row to notify and is silently skipped — the same existing
FK-swallow `fireNotification` already relies on elsewhere.

**Buyers with an open order (#4823).** Each buyer with a paid, unshipped, unrefunded, physical order from the suspended
seller gets one notice (one per buyer, however many orders): `The seller of "<product>" cannot ship it right now. We will
tell you what happens next.` for one order, `The seller cannot ship <n> of your orders right now. ...` for several. It
gives no reason and never says suspended. `POST /api/auth/unsuspend-account` sends the same buyers (orders still open)
`The seller of "<product>" can ship it again.` Digital goods, shipped and refunded orders get nothing. What happens to
the money is not decided here (refunds of open orders are #4823's second slice).

An optional `"removeContent": true` in the request body (#2032) also
removes every sign post and calendar event the suspended user themselves
authored, across every landlet/instance — not just the one, if any, the
admin happened to be looking at. This is opt-in per the owner's own
resolved call on #781 ("not a fully separate, easy-to-forget manual step,
but also not unconditionally automatic"), and only runs once the
suspension insert above is confirmed to have actually landed (never on a
`409`). Each removed row goes through the exact same admin-override DELETE
path `DELETE /instances/:id/posts/:postId` / `.../events/:eventId` already
use for a single post/event — one `admin_action_log` entry per row
(`action_type: "delete_sign_post_override"`/`"delete_calendar_event_override"`),
not a single bulk entry. **Known gap**: `calendar_events.user_id`
(`migrations/0135_calendar_events_user_id.sql`) only exists going forward
from that migration — unlike `sign_posts.user_id` (#1830), nothing
previously recorded who authored a calendar event, so this cascade can
only find and remove a long-suspended user's calendar events created
*after* this migration landed; older ones have no attribution to check
against at all and are silently left in place, the same limitation
`sign_posts` already accepted for pre-#1830 posts. On success, the
response also carries
`"removedContent": { "signPostsRemoved", "calendarEventsRemoved" }` with
the counts actually deleted — omitted entirely when `removeContent` isn't
set.

### `POST /api/auth/unsuspend-account`

`requireAdmin`-gated. Rate-limited the same as `suspend-account` above
(#2118: same admin-action shape, same `ACCOUNT_SUSPENSION_RATE_LIMIT_MAX`
bucket — bound per-admin). Request body: `{ "email" }`. `404` if no account has
it, `409` if that account has no currently-active suspension to lift. On
success, sets `liftedAt`/the lifting admin on the active
`account_suspensions` row, logs via `admin_action_log`
(`action_type: "unsuspend_account"`), and returns
`{ "suspension": { "suspensionId", "userId", "liftedAt" } }`. The account
can be suspended again afterward — lifting isn't a one-time, permanent
clearing of the record, just of the currently-active hold.

Once the lift lands, #2297 fires the mirror image of `suspend-account`'s
own #2031 notice, through the same `notifications` table, to the
unsuspended user's own builder row, if they have one — same FK-swallow
skip for a pre-#1092 free-text builder with no linked `user_id`.

### `GET /api/auth/suspension-status?email=...`

`requireAdmin`-gated. `400` with no `email` query parameter, `404` if no
account has it. Returns
`{ "suspension": null }` if the account has no currently-active
suspension, or
`{ "suspension": { "suspensionId", "userId", "adminUserId", "reason", "evidenceNote", "suspendedAt", "gracePeriodEndsAt" } }`
otherwise — the same shape `suspend-account`'s own response returns, so a
caller can check status first without needing two different response
shapes.

### `GET /api/auth/admin-purchase-disputes` (#4651)

The admin dashboard's list of Stripe disputes on orders (`purchase_disputes`, #4648), for the **full admin only**: an
order's seller, product and evidence state are closed to a look-only admin like every other order read (`403`, and the
dashboard answers it itself with "Not shown to a look-only account."). `{ "disputes": [{ "disputeId", "purchaseId",
"productName", "sellerName", "reason", "amountCents", "status", "evidenceDueBy", "outcome", "evidenceSent",
"evidenceError", "openedAt", "shipped", "hasTracking", "isDigitalGood" }], "totalCount", "limit": 200 }`. Open
disputes come first and the soonest due date first, then the rest newest first. Built for today's size: the newest 200,
with `totalCount` saying when there are more; past that it needs paging. `evidenceError` is shown here and never to the
seller. A plain GET, no writes. Each row also carries `paidByBank` (#5141): a bank payment returned by the buyer's bank is
recorded as a dispute too, but it is lost at once, so it does not sort with the open ones, the page shows it as "returned by
the bank" with no evidence needed, and the evidence cron never sends anything for it.

### `GET /api/auth/admin-bank-returns` (#5141)

The owner's view of bank payments returned by the buyer's bank (`bank_returns`), shown under the disputes in the admin
dashboard's Disputes panel. **Full admin only** (it is orders and money; `403` for a look-only admin, pinned in
`worker/admin-viewer.test.js`). `{ "returns": [{ "purchaseId", "productName", "sellerName", "inCart", "returnedCents",
"sellerShareCents", "recoveredCents", "notRecoveredCents", "recoveryState", "disputeFeeCents", "reason", "returnedAt",
"settledAt", "buyerUsername", "bankOff", "fundsCameBack" }], "totals": { "count", "returnedCents", "sellerShareCents", "recoveredCents",
"notRecoveredCents", "disputeFeeCents" }, "sellerBalances": { "standingCents", "sellers": [{ "sellerName", "owedCents" }],
"checked", "unread" }, "unrecorded": [{ "purchaseId", "productName", "sellerName", "amountCents",
"disputeId", "disputeOpenedAt" }], "limit": 200 }`. `sellerBalances` (#5454) answers what "recovered" leaves out: Stripe takes a transfer
back even from a seller whose balance has been paid out (it does not refuse), which leaves their Stripe balance below zero, and
only their later sales make it up. For each seller with a returned payment taken back from them (at most 25, one read of the
connected account's balance each) it reports the part of the available USD balance that is below zero; `standingCents` is their sum,
`unread` counts sellers whose balance could not be read just now, and both are `0` with Stripe not configured. Returns with something not taken back from the seller come first, then
newest first; `totals` are over every row, not only those shown. `notRecoveredCents` is higglehaven's loss on that order
(the seller's share less what was taken back), and `disputeFeeCents` is Stripe's fee, counted once per payment. The buyer is
named by `buyerUsername` and nothing else (null once the account is deleted), and `bankOff` says that this return still holds
paying by bank off for that account; `settledAt` is when the owner turned it back on. `unrecorded` is a bank-paid order whose payment has a dispute on record but which is neither cancelled nor in
`bank_returns`: its webhook has not got through yet (Stripe replays a saved failure for about a day), so the order still
stands and the seller still has the money. `fundsCameBack` is true when Stripe later said the disputed money was returned
(`charge.dispute.funds_reinstated`); Stripe treats a returned bank debit as final, so it should never be, and when it is
**nothing is restored by a rule** (the seller's share was already taken back, so the order must not count as a sale again):
the row says so for a person to put right. Built for today's size: the newest 200. A plain GET, no writes.

### `POST /api/auth/admin-bank-returns-allow-bank` (#5141)

`{ "purchaseId" }` -> `{ "turnedOn", "returnsSettled" }`. The owner's tap ("Turn back on" on a row of the list above, confirmed in
the page's own dialog) that turns paying by bank back on for the buyer of that returned order: every return of that account whose
`settled_at` is null gets it set, in one batch with one `admin_action_log` row (`admin_allow_bank_again`, target the user, with the
order and the count), and the buyer gets one notice, "Paying by bank is back on for your account." **Full admin only** (`403` for a
look-only admin and everyone else). It collects nothing and changes no order: the payment stays returned and the order cancelled.
A second press finds nothing to change: `{ "turnedOn": false, "returnsSettled": 0 }`, no log row, no notice; the same holds for
two presses at the same moment (the log row is written only while a return is still open, inside the batch that closes them). `400` without a
`purchaseId`, `404` for an order with no return on record, `409` when the account no longer exists.

### `GET /api/auth/admin-sales-tax-state-check` (#5617, part of #1402)

"Ask the state now": whether Washington's rate lookup answers **this Worker**. A taxed sale needs that answer (see "Sales tax at checkout"),
and while `SALES_TAX_ENABLED` is off nothing else asks, so this is how the owner sees it before the switch. Admin or look-only admin; it
changes nothing. The Worker asks the state for one fixed public address (416 Sid Snyder Ave SW, Olympia 98504) with the function a sale
uses (two tries of two seconds), stores nothing and touches no order. Limited to 5 asks per 15 minutes for each admin (`429` after).

```json
{ "address": { "line1": "416 Sid Snyder Ave SW", "city": "Olympia", "postalCode": "98504" }, "salesTaxOn": false,
  "answered": true, "ms": 212, "tries": 1, "rateBps": 1000, "locationCode": 3403, "resultCode": 2 }
```

When the state gave nothing usable: `"answered": false`, with `"tries"` (1 or 2) and `"why"`: `timeout`, `http_<status>`, `unreadable`
(a reply that is not an answer, such as a maintenance page), `error` (the request could not be made) or `unplaced` (the state answered
that it does not know the address). The admin dashboard's Sales tax panel puts either into one sentence.

### `GET /api/auth/admin-sales-tax-report?quarter=2026Q4[&format=csv]` (#5117, part of #1402)

The owner's quarterly sales tax report: for one calendar quarter (default: the one now), one row per location code and rate with the number of
orders, `taxableSalesCents` (what the tax was worked out on: price plus a card's charge), `taxCollectedCents` for orders made in the quarter, and
`refundedOrders`, `refundedTaxableSalesCents` and `taxRefundedCents` for orders **refunded** in the quarter (a refund returns all of the tax, so the
order's whole tax comes off in the quarter it was refunded, whenever it was made; a chargeback counts the same way), `netTaxCents` (collected less
refunded: what is left to remit), and `totals`. Only orders that carry a rate appear (a Washington sale; a rate of zero shows with no tax), read from
the amounts each order stored (`tax_cents`, `tax_rate_bps`, `tax_location_code`), never from the rate service. A part-refund made only in
Stripe's dashboard does not mark an order and is not in it. Quarters are cut at midnight UTC. `format=csv` answers the same rows as a download
(`sales-tax-<quarter>.csv`, money in dollars, rate as a percentage, a Total row last). A bad quarter is `400`. **Full admin only**: it is
financial, so a look-only admin is refused (`403`; pinned in `worker/admin-viewer.test.js`). Built for today's size: two grouped queries over the
quarter's orders and one row per code; the `created_at` filter wants an index before a quarter holds hundreds of thousands of orders. Not tax
advice: the owner's CPA confirms which date a sale belongs to before anything is filed. Not yet in the dashboard page. Sales by destination
state has its own report (below); its record: each order keeps `destination_country` and `destination_region` (the country and the
state or region as typed on the order's address, trimmed; never a street, name, city or ZIP), filled by a database trigger from the order's own
address copy (migration 0279, which also fills orders already made from any address they still hold). They survive the address being cleared after
delivery. A digital good has no address and leaves both empty. The trigger runs only when the stored address is valid JSON, so a bad address can
never stop a paid order.

### `GET /api/auth/admin-sales-by-state[?year=2026][&format=csv&window=rolling|year]` (#5117, part of #1402)

Sales by destination state, for the owner to see when a state's threshold for collecting its tax is near. Two windows in one answer, each with
`rows` and `totals`: `rolling12Months` (the last twelve months up to now) and `calendarYear` (UTC; `?year=` picks another, 2020 to 2100, else `400`).
A row is a place with `orders`, `salesCents` (the price before any sales tax: shipping is inside the price, plus a card's charge), and
`refundedOrders` and `refundedCents` (refunded orders are counted and also shown apart, so the owner can read gross or net as a state's rule asks).
A free product is not a sale and is not counted. Each order is filed by its own `destination_country` and `destination_region` (migration 0279; they
survive the address being cleared): a United States state, district or territory in any spelling (`WA`, `wa`, `Washington`, `Wash.`, `State of
Washington`: `shared/us-states.js`) is one two-letter row; a United States address whose state matches nothing is "Unrecognised US state" with the
distinct typed values listed in `typedValues` (a typo is shown, never guessed at); another country is its country text as typed, one row each; an
order with no address (a digital good, or one made before destinations were recorded and already cleared) is "No destination recorded". Largest
dollars first. `format=csv` is the same rows for one window (`window=year` for the calendar year, else the rolling twelve months). **Full admin
only** (financial: a look-only admin is refused, pinned in `worker/admin-viewer.test.js`); nothing personal is read. Built for today's size: two
grouped queries over the window's orders, merged in the Worker, where the groups are the distinct strings people typed. Not tax advice: whether a state
counts gross or net, and which transactions, is that state's rule and the owner's CPA's.

### `GET /api/auth/admin-products` (#5287)

The Admin Dashboard's Products panel: every product listing (`catalog_templates`), delisted ones included, for an admin or a
look-only admin (`requireAdminOrViewer`; a username is shown, never anything of a buyer, and no model URL or metadata).
`{ "products": [{ "templateId", "name", "kind", "priceCents", "sellerLabel", "sellerState": "account|none|no_row|no_account",
"sellerId", "createdAt", "delistedAt", "hiddenForFlag", "isTestModel", "copiesPlaced", "landletsPlacedOn", "orders" }],
"totalCount", "limit": 1000 }`. `sellerLabel` is the seller's username, or "No seller" when `seller_id` is null; `sellerState`
says why when there is no username (`no_row`: the seller row is gone; `no_account`: it has no user). A fixed number of queries
whatever the count; built for today's size, the response saying when rows were left out (`totalCount` above the rows
returned) so the page can say the table needs paging. Remove and Give to a seller are separate routes (#5287, later slices).

### `POST /api/auth/admin-products-remove` (#5287)

Remove, from the Products table. Full admin only (`requireAdmin`; a look-only admin gets `403`). Body `{ "templateIds": [...] }`,
one to 50 ids. For each product: every placed copy is taken off its lándlet the way a closed seller's are (snapshotted, permanent,
listed under the builder's Removed products) and each affected builder is told once, however many products and copies; then the
product is **deleted** when nothing points at it (no order, owned avatar or animation, saved layout, published version, backup or
archived version), otherwise **delisted** (`delisted_at`), so every one of those keeps naming it; a delete the database refuses
falls back to delisting. One `admin_action_log` row per product (`admin_remove_product`, with the outcome and how many copies on how
many lándlets). Answers `{ "removed": [{ "templateId", "name", "outcome": "deleted|delisted|already_delisted|not_found",
"copiesRemoved", "landletsAffected" }], "buildersNotified" }` in the order sent. Model files are not touched: a deleted product
leaves its upload unreferenced and the scheduled cleanup reclaims it.

### `POST /api/auth/admin-products-give` (#5287)

Give to a seller, from the Products table. Full admin only. Body `{ "templateId", "sellerUsername", "clearTestMark"? }` (the username, case-insensitive,
as a person is named everywhere else). Sets the product's `seller_id` to that account's seller profile so a product nobody owns (the
built-ins, or an upload made before its maker had a seller profile) can be priced, sold and edited by them. Placed copies do not
change, past orders keep the seller they were made with, and `products.original_seller_id` stays as the record of who first made it.
Refused with a sentence (`404`) for a product not in the catalog, an unknown username, or an account with no seller profile yet
(it is made when they first open Sell); `409` for a removed (delisted) product or a suspended seller. Answers
`{ "templateId", "name", "outcome": "given|unchanged", "sellerUsername", "clearedTestMark" }`; one `admin_action_log` row
(`admin_give_product`, with the old and new seller and whether the mark was cleared) in the same batch as the change.
`clearTestMark: true` also clears `is_test_model` on the product and its parent `products` record in that batch (the page offers it,
ticked, for a product carrying the mark). The mark is what stops a product being bought (the purchase and cart routes refuse it), puts
"not for sale" on its card and "Testing Model" on its name in Build, and is inherited by every new copy; it gates nothing else. Clearing
it on a product its seller already holds is a change (`given`), not `unchanged`.

### `GET /api/auth/admin-users` (#4060)

The Admin Dashboard's Users table (Accounts tab): every account in one `requireAdmin`-gated read, so the
page can sort, filter, search and choose columns itself (the owner has a handful of accounts today; paging
is its own issue when the count nears the cap). Never rate-limited, same as the other admin `GET`s.

A fixed number of queries whatever the user count (the `users` rows with their one-to-one joins, then a
dozen grouped counts joined in the Worker), capped at 1,000 users (most recent first). Returns:

```json
{
  "columns": [{ "key", "label", "group", "kind": "text|bool|number|money|date|choice", "default": true, "title": "where the value comes from" }],
  "limit": 1000, "total": 6, "truncated": false,
  "users": [{ "userId", "username", "email", "kind": "Person|Fleet account|Assistant|Admin", "createdAt", "trustTier", "...": "one key per column" }]
}
```

`columns` is the one list the page draws from (`worker/lib/admin-users-table.js`, `ADMIN_USER_COLUMNS`);
money fields are cents. Never returned, in any form: `password_hash`, the tax id (only `taxIdOnFile`, yes or
no), session tokens (only `sessionsOpen`), anything from a KYC form. `lastSeenAt` is the latest of builder
activity, avatar presence and latest sign-in. `suspended` is an active, not lifted or escalated suspension.
`truncated` is true when `total` exceeds the rows returned, and the page then says so on one line.
`usernamesBreakingRule` (#5501) counts live accounts whose username has anything but letters and numbers (names from before that rule; they keep working until renamed), each row carries `usernameBreaksRule`, and the page shows one line above the table with the count. It changes nothing about an account.
`idCheckOutOfBalanceAt` (#5257) is when the ID-check provider last refused to start a check because its balance is used up, when that was in the last day, else `null`; the page shows one line above the table while it is set.
`admin-user-search` below stays for API callers; the dashboard no longer uses it (the table's search covers
what it did, and a row's name opens the same detail).

### Look-only admin (#4175)

A second role, `users.is_admin_viewer` (never `is_admin`), for an account that needs to look at the owner's tools
and change nothing. Default deny: every check that reads `is_admin` refuses a viewer; only a handler that calls
`requireAdminOrViewer` (`worker/lib/auth.js`) lets one in, and only for `GET` and `HEAD`. Opted in today: the
users table, `admin-user-search`, `admin-user-detail`, `admin-landlet-search`, the delete-account preview and
`admin-video-jobs` (its re-check is a `POST`, so a viewer is refused). Same routes, masked for a viewer
(`worker/lib/admin-viewer-mask.js`): emails read `j***@g***.com`; card and tax form details come back `null`;
a suspension's free-text `evidenceNote` is `null`; and `admin-user-search` matches usernames only, never emails.
`worker/admin-viewer.test.js` lists every file that may opt a route in.

Also opted in (#4382), each decided on purpose: `GET /api/auth/admins` (names and roles; emails masked),
`GET /api/models/storage` (byte counts), `GET /api/land-candidates` and `/:id`, `GET /api/land-candidate-rings` and
`/:id` (geometry and counts), `GET /api/tax-education` and `/:id` (authored text; `reviewedBy` is `null`). Closed to a
viewer (`403`): `GET /api/models` (it lists the product, video job and Control Room card behind each upload),
`/api/tax/admin-forms`, `/api/purchases`, `/api/product-flags`, `/api/self-dealing-flags`, `/api/ncmec-reports`,
`/api/auth/suspension-status`, `/api/admin-items-outside-landlets` and `/api/admin-action-log`. The two lists are
asserted in `worker/admin-viewer.test.js`, so moving a path between them is a reviewed change. The dashboard says
"Not shown to a look-only account." where a section is closed, and does not draw the controls that could only be
refused.

`POST /api/auth/admin-set-viewer` `{ userId, enabled }` (full admin only; `401`, `403`) is the owner's switch,
used by the dashboard's "Give look-only access" / "Remove look-only access" on a user's detail. It answers
`{ userId, adminViewer, changed }`. Giving the role is refused with `409` and a reason for a person's account
(only fleet accounts), an assistant, an admin and a deleted account; removing it is always allowed. Each change
is written to the admin log in the same batch (`admin_viewer_granted`, `admin_viewer_removed`); a request that
changes nothing writes nothing. `admin-user-detail` carries `adminViewer` and `adminViewerRefusal` so the
dashboard draws the switch only where it can work.

`GET /api/auth/admin-role` answers `{ role: 'admin' }` or `{ role: 'viewer' }` (`403` for anyone else). The
dashboard page asks it once when it opens; for a viewer the page then says it is look-only, lands on Users, disables every
button that changes something with the reason, answers the reads a viewer is not shown without asking the server,
and stops any non-GET request locally (the server refuses it too). Use by a viewer is logged: each ask here is an `admin_viewer_page_open` line, each
fleet sign-in by an account holding the role is `admin_viewer_sign_in`. `/admin/dashboard` lets a viewer
through; `/admin/control-room` and `/admin/action-log` and the Control Room API stay admin-only.

### `GET /api/auth/admin-delete-account-preview?userId=...` and `POST /api/auth/admin-delete-account` (#4077)

Admin only (`401` signed out, `403` non-admin). The dashboard's Delete account: the preview returns
`{ account: { userId, username, email, kind }, counts: { landletsClaimed, productsListed, ordersAsBuyer,
ordersAsSeller, friends }, refusal, needsFleetTick }`; `refusal` is the plain-words reason the account
cannot be deleted, or `null`. The POST takes `{ userId, confirmUsername, includeFleet? }`, runs the same
`cascadeDeleteAccount` a person's own deletion runs, and answers `{ accountDeleted: true, userId }`.
Refused with `409` and a reason: the caller's own account, any admin, an already deleted account, an
account that still owns a lándlet, a fleet account or assistant unless `includeFleet` is `true`, and
money still owed (the cascade's own guards, worded for the admin: "Cannot delete this account while …", #4847, where the person's own deletion says "your account"). `400` when `confirmUsername` is not the exact username.
Recorded in the admin action log as `delete_account` (username, email, kind and the counts) after it succeeds.

### `POST /api/auth/admin-rename-account` (#4407)

Full admin only (`401` signed out, `403` non-admin or a look-only account). The dashboard's Rename on a user,
the owner's tool for an existing name with a space. Takes `{ userId, newUsername }` and answers
`{ renamed: true, userId, oldUsername, username }`. It applies sign-up's rules exactly (letters and numbers only, the reserved
names, the folded uniqueness) and sets the account's username and its builder label together. Refused with a
reason: `404` unknown id, `409` a deleted account, a fleet account or assistant, a reserved name or one
someone else holds, `400` a name with a space or one that is already this account's. The person gets a notice
that their name changed and why; recorded in the admin action log as `rename_account` (old and new name).

### `GET /api/auth/admin-landlet-search?q=...` (#4074)

The Admin Dashboard's lándlet search (Landlet overrides): one `requireAdmin`-gated read that finds a lándlet
by its name, its id or its owner's username. Not rate-limited, like the other admin `GET`s. `q` is up to 100
characters; an empty one returns an empty list. It is split into words after lowercasing and treating any run
of punctuation as one space, so `central-mosaic 2`, `central mosaic 2` and `central_mosaic_2` read the same.
Every word has to match somewhere in the id, the name or the owner's username (a substring for letters; for
a number, the same number whatever its leading zeros, or a longer number that starts with it, so `2` finds
`central-mosaic-002`). Ranked: the exact id, then the exact name, then every word in the name, then in the
id, then anywhere. Returns:

```json
{ "query": "central-mosaic 2", "total": 1, "shown": 1, "scanCapped": false,
  "landlets": [{ "landletId": "central-mosaic-002", "name": "central-mosaic-002", "status": "claimed",
                 "areaM2": 1000, "ownerBuilderId": "...", "ownerUsername": "runbot" }] }
```

At most 25 rows come back (`shown`), `total` is how many matched in what the database returned, and
`scanCapped` is true when it stopped handing rows back before the end (500 rows when a word narrows the
search, 2,000 when the query is only numbers), so `total` may then be higher. `403` for a non-admin.

### `GET /api/auth/admin-user-search?q=...` and `GET /api/auth/admin-user-detail?userId=...` (#2757)

Back the Admin Dashboard's "Find user" workflow: `suspend-account` above
takes only an exact email with no confirmation step, so these two
read-only lookups let an admin search for the right account by partial
name/email and review its full picture before suspending it, rather than
suspending a bare, unconfirmed email. Both `requireAdmin`-gated. Neither is
rate-limited — same established convention as `suspension-status`/`admins`
above: a read-only `requireAdmin` `GET` doesn't get its own
`checkRateLimit` bucket the way a repeatable mutation (`suspend-account`,
`grant-admin`, etc.) does.

`admin-user-search` takes `q` (required, `400` if empty/missing) and
matches it as a case-insensitive substring against both `username` and
`email`, bounded to 25 results (ordered by username) so a short, common
query can't return the entire `users` table. Returns:

```json
{
  "users": [{
    "userId", "username", "email", "trustTier", "createdAt",
    "hasBuilderProfile": true, "hasSellerProfile": false,
    "hasActiveSuspension": false
  }]
}
```

a deliberately narrow shape (no `cardFunding`/`taxFormType`/etc. — same
"don't leak more than this view needs" discipline `admins` above already
follows for a peer-admin roster) meant for a results table, not the full
account record.

Matching uses `instr(lower(col), lower(q)) > 0`, not `LIKE`/`GLOB` —
confirmed directly against a real D1 instance that an ordinary, wildcard-
free `LIKE` comparison (with or without `ESCAPE`/`COLLATE NOCASE`, with or
without `lower()`-wrapping either side) can outright reject a completely
unremarkable query string with `LIKE or GLOB pattern too complex`, for
reasons this investigation couldn't fully pin down beyond "some property
of D1's own pattern-complexity accounting" — triggered by ordinary admin
search input this endpoint can't predict or restrict in advance. `instr()`
has no pattern syntax to misinterpret (so no wildcard-escaping is needed
either), and the same probe confirmed it never hits this rejection.

`admin-user-detail` takes `userId` (required, `400` if empty/missing,
`404` if no account has it) and returns the one account's full picture:

```json
{
  "user": {
    "userId", "username", "email", "trustTier", "createdAt", "emailVerifiedAt",
    "builderId", "builderLabel", "sellerId", "sellerLabel"
  },
  "landlets": [{
    "landletId", "name", "status", "areaM2", "centerXM", "centerYM",
    "publishedVersion", "updatedAt"
  }],
  "suspensions": [{
    "suspensionId", "adminUserId", "reason", "evidenceNote", "suspendedAt",
    "gracePeriodEndsAt", "liftedAt", "liftedByAdminUserId", "escalatedAt"
  }]
}
```

`landlets` (#4135) is every lándlet the account's builder profile owns now,
ordered by id (`[]` for a person with none or no builder profile), with
`publishedVersion` the number of the active version shoppers see (`null`
when nothing is published). Read-only, one query, no paging: a person holds a
handful, and it needs paging only if one account ever holds hundreds.

`builderId`/`sellerId` (and their `label`) are `null` when the account has
no linked profile of that kind — note a `builders` row is always
auto-provisioned at signup (`handleSignup`), so `builderId` is `null` only
for pre-real-accounts legacy data, never for an ordinary account; `sellers`
rows are created lazily (first `GET /sellers/me`), so `sellerId` is
routinely `null`. `suspensions` is every past `account_suspensions` row
for this account, newest first (`ORDER BY suspended_at DESC`) — not just
whichever one is currently active (`suspension-status`'s own job above) —
so an admin reviewing the account can see its whole suspend/lift/escalate
history, not only its present state.

### 30-day grace-period auto-escalation (#2033, sub-issue of #1201)

`escalateExpiredSuspensions` runs on the same Cloudflare Cron Trigger as
every other periodic job described under "Automatic world growth" (World
settings, below) — no HTTP endpoint, no session. Each tick, it finds every
`account_suspensions` row whose `gracePeriodEndsAt` has passed with no
admin ever lifting it (`liftedAt IS NULL`) and not already escalated
(`escalatedAt IS NULL`), then runs the exact same account-deletion cascade
`POST /api/auth/delete-account` uses for a real self-delete (anonymized
email/username, password revoked, every session signed out) — reusing that
same shared cascade function rather than a second, divergent
implementation, per the owner's own reasoning for building suspension on
top of that shape in the first place. Each escalation is recorded in
`admin_action_log` (`action_type: "auto_escalate_suspension"`,
`adminUserId: null` — no human admin acted, it's automated) referencing the
original suspending admin and the suspension itself, so the audit trail
stays complete even though the final step wasn't a person's direct action.
A suspension lifted before its grace period passes is never escalated,
regardless of how long it's been lifted.
A seller with a real-money sale whose money is not yet released cannot be
deleted, so the closure is held back and re-armed (#4927): the first time
for a suspension it writes one `admin_action_log` row
(`action_type: "suspension_closure_held"`, `adminUserId: null`, naming the
suspension and what unblocks it: Refund open orders, or the buyer
confirming delivery), not one per cron run and not an error log line. The
closure runs on a later cron once the money is gone.

## Builders

A shared, cross-device roster of builder profiles. `GET`/`POST` below stay
open to anyone (listing the roster or creating a fresh, unlinked row isn't
an impersonation risk), but renaming or deleting an existing builder now
requires a session logged in as that builder (`403` otherwise — see
"Authorization model" above). `migrations/0054_link_builders_sellers_to_users.sql`
adds a `user_id` column, and **every account is automatically given a
linked builder profile at signup** (docs/SPEC.md §3: "every user is
automatically a builder — no separate account types"), with its `label`
set to the account's username.

**Build mode now requires a real, logged-in account to enter at all.**
`src/main.js`'s `ensureBuilderIdentity()` — previously backed by a
free-text dev-mode picker anyone could type any name into — now blocks on
`#auth-modal` (see "Authentication" above) if nobody's logged in yet, then
calls `GET /api/builders/me` below to resolve *your* builder profile.
Closing the login prompt without signing in/up falls back to Shop mode
rather than proceeding with no identity. Pre-existing dev-mode builders
created before this migration have `user_id = NULL` and are simply
unreachable through the UI going forward (not deleted — their landlets/
placed content stay intact) — an acceptable one-time cost specifically
because this app has no real users yet; see the migration's own comment.

`builders.last_active_at` (migrations/0067) is an internal-only column,
never returned in any Builder object below — `getOrCreateBuilderForUser`
in `worker/index.js` bumps it every time a session resolves *your*
builder profile, whether that's to mutate something (claiming, placing,
bidding, publishing, ...) or just to load it (`GET /api/builders/me`, hit
on entering any mode — see "Build mode now requires a real, logged-in
account" above). Per the owner's #325 decision: "I'm inclined to count
any login as activity — even if only logging in for shopping or selling."
It's the activity signal the inactivity-triggered auction job under "Land
acquisition auctions" below runs on. `NULL` for any builder who hasn't
resolved their profile at all since this column was added, deliberately
not backfilled to any guessed value — the auction job treats `NULL` as
"not yet tracked," not "long inactive."

### `GET /api/builders/me`

Requires a session (`401` without one, the same `requireCurrentUser` gate
"Authentication" above uses). Returns the calling account's own builder
profile, auto-provisioning one if somehow missing (a defensive fallback —
signup already creates it, so this should never actually need to):

```json
{ "builder": { "builderId": "builder-...", "label": "Ada", "higglesBalanceCents": 0, "landCapM2": 1000, "ownedAreaM2": 0, "createdAt": "...", "updatedAt": "..." } }
```

Idempotent — the same profile every call, never a new one.

### Builder object

```json
{
  "builderId": "builder-3c9e9c50-2b10-4ba9-b62c-2abfd48b64f7",
  "label": "Ada",
  "higglesBalanceCents": 0,
  "landCapM2": 1000,
  "ownedAreaM2": 1000,
  "notifySoldOutEmail": false,
  "createdAt": "2026-08-16T00:00:00.000Z",
  "updatedAt": "2026-08-16T00:00:00.000Z"
}
```

`higglesBalanceCents` is docs/SPEC.md §5's land-acquisition-auction
proceeds ledger — see "Land acquisition auctions" below for what can (and
can't yet) change it.
`landCapM2`/`ownedAreaM2` are "Land cap" below's cap itself and the real
ground-plus-levels total counted against it — `ownedAreaM2` is `null`
instead of a number on a response that didn't just recompute both (a
plain create/rename), never a stale or silently-wrong figure.
`notifySoldOutEmail` (#2067, leaf sub-issue of #1973/#1947) is this
account's opt-in for an email alert on top of the dashboard notification
already fired unconditionally when one of their placed products sells
out — see `PUT /api/builders/me/notification-preferences` below and
"Sold-out templates (#1948)"'s own section. `higglesBalanceCents` and
this field are both own-account-only — never returned by `GET
/api/builders` or its `ids=`/`label=` variants.

### `GET /api/builders`

Lists builders, oldest first. Cursor-paginated the same way
`GET /api/auctions` is (#715, sub-issue of #711) — `?limit=` (1-100,
default 100) and an opaque `?cursor=` from a previous page's
`nextCursor`, ascending on `(createdAt, builderId)` so "created after the
last row already seen" is a strict greater-than on both; unlike
`GET /api/notifications`'s newest-first convention, this keeps its
pre-existing oldest-first order. Landed only once every real frontend
caller had its own bounded lookup instead of assuming this list stayed
unbounded — see `ids`/`label` below, and #711's own comment for the full
investigation.

An optional `ids` query param (comma-separated builder IDs, e.g.
`?ids=builder-a,builder-b`) narrows the response to exactly those builders
instead — for a caller (Shop mode's per-landlet owner-label map, #717) that
only needs a bounded, known set of builders rather than the whole roster.
Unknown IDs are silently omitted rather than erroring; an empty/all-blank
`ids` returns `{ builders: [] }` without touching the database. Capped at
200 IDs per request (`400` past that), the same shape this file's
catalog-batch handlers use to cap `templateIds`.

`?label=` (#716) filters to an exact, case-insensitive label match instead
— still every matching row, not just the first: #1187 enforces uniqueness
going forward on create/rename, but doesn't retroactively guarantee it
against whatever already existed before that (or the handful of write
paths #1187 deliberately leaves unchecked — see `POST /api/builders`
above), so this still can't assume at most one match. Used by the "Add
friend" flow to resolve a typed name without pulling the whole roster
client-side; unmatched or ambiguous still surfaces as a status message
the same way it always has, just resolved server-side now. `ids` and
`label` are independent filters — `ids` is checked first, so passing both
would just be ignored down to the `ids` behavior; no caller does that
today.

None of these three branches (unfiltered list, `ids`, `label`) require a
session — anyone can look up any builder this way. Because of that, they
return a narrower shape than `GET /api/builders/me`: `builderId`, `label`,
`landCapM2`, `ownedAreaM2`, `createdAt`, `updatedAt` — but never
`higglesBalanceCents` (#807). That field is a real,
Stripe-redeemable money balance; the others are already visible to any
Shop-mode visitor via landlet ownership, so only the balance needed
stripping out here. `higglesBalanceCents` stays on `GET /api/builders/me`
and any other response scoped to the caller's own session.

Unauthenticated, so rate-limited per client IP across all three branches
(`429` past `BUILDER_LIST_RATE_LIMIT_MAX`, 200 per 15-minute window, #1844)
— the same limit value gates `GET /api/sellers` below in its own, separate
per-IP bucket (#2095).

### `POST /api/builders`

Creates a builder, unlinked to any account (`user_id` stays `NULL`) — the
frontend never calls this directly anymore now that signup provisions a
linked profile automatically (see "Builders" above); it remains for
direct API/test use. `builderId` is optional; if omitted, the Worker
generates one.

Request body:

```json
{
  "builderId": "builder-3c9e9c50-2b10-4ba9-b62c-2abfd48b64f7",
  "label": "Ada"
}
```

`label` is required, capped at 100 characters like every other short
free-text field in this API. Returns `409` if `builderId` is already
taken, or if `label` collides case-insensitively with an existing
builder's (#1187 — "all accounts should be unique even when ignoring
case"; `builders.label` had no uniqueness constraint at all before this).
Rate-limited per client IP (`BUILDER_CREATE_RATE_LIMIT_MAX`, 20 per
window) — unauthenticated and repeatable, the same abuse-cost reasoning as
sign posts/purchases (#362, mirroring #337).

### `PUT /api/builders/:builderId`
### `PATCH /api/builders/:builderId`

Renames a builder. A person has one alias, the account's `username`
(**#3142**, owner decision 2026-11-05, "One alias per person"), and
`builders.label` is only a copy of it: this sets both in one batch, so they
cannot drift apart (a seller profile additionally has its own storefront
name, `sellers.label`, which this does not touch). The new name obeys
signup's 40-character username cap (`400` over it) and must be unique
case-insensitively across every account's username *and* every other
builder's label. `label` is required. Returns `404` if the builder
doesn't exist, `403` if it isn't your own (see "Authorization model"
above) — requires a session logged in as this builder. `409` if `label`
collides case-insensitively with a *different* builder's (#1187) — a
case-only change to your own existing label (e.g. "Ada" → "ADA") is fine,
only another builder already holding it is rejected.

**Where a person's name is shown (#3142).** Sign posts, community-calendar
events, product reviews and seller feedback store the author's name as it was
when they posted (`author_label`), but their public list endpoints
(`GET /api/instances/:id/posts`, `.../events`, `GET /api/catalog/:templateId/reviews`
and the seller-feedback list) return the author's **current** username as
`authorLabel` when the account still exists, so a rename follows the person
everywhere. A row with no account on record (a legacy row, or a deleted
account) keeps the name it was posted under; a name is never lost. The data
export returns the stored name. A purchase's `buyerLabel` is deliberately a
snapshot: it is a financial record, not a person's current alias.

Deliberately an app-level check (an atomic `NOT EXISTS` folded into the
`INSERT`/`UPDATE`'s own `WHERE`, same idiom `PUT /api/landlets/:landletId`'s
own name-uniqueness guard above uses), not a schema-level `COLLATE NOCASE`
unique index on `builders.label` — a real index would also apply to
`getOrCreateBuilderForUser`'s own auto-provisioning `INSERT OR IGNORE`
(label = the signing-up user's already-unique username), where a collision
against some unrelated orphaned/test-created builder label would silently
break signup for an unrelated, legitimate account instead of rejecting the
create/rename this is actually about.

### `DELETE /api/builders/:builderId`

Requires a session logged in as this builder (`403` otherwise). Deletes a
builder. Whatever claimed landlet it currently owns is released
back to `greenbelt` — status, owner, and active version all reset, and its
placed instances and version history are deleted — rather than left
claimed by a builder that no longer exists. The landlet's own shape
(`polygon`/`center`) is untouched, so it's immediately claimable again,
not regenerated.

This is deliberately more destructive than the real inactivity-triggered
reclaim (#325, `autoAuctionInactiveLandlets`) is (#1257, owner-confirmed):
that path's own $0-no-bid resolution clears the *active* build but
archives the builder's own version history instead of deleting it (moved
to `archived_landlet_versions`/`archived_version_instances`, keyed to the
builder rather than the landlet — see `resolveAuction`'s own comment and
migrations/0140), in case they come back and want to recreate it on a
new landlet. Deleting the builder removes the only place that history
could live, so there's nothing left to preserve here.

Any `purchases` row where this builder was the hosting/earning party has
its `builderId` set to `null` rather than being deleted along with the
builder (migrations/0062) — the purchase is a different party's (the
product's seller's) sales-history record too, so it survives; see
"Refunds" below for how a refund handles a null `builderId`.

If this builder is the seller on an active auction that already has at
least one bid, deletion is rejected outright (`409`) — per policy, once an
auction has bids that decision can't be revoked, including by deleting the
account to back out of it. Releasing the land back to `greenbelt`
(re-claimable, including by the same person again under a fresh
auto-provisioned builder profile) at zero cost to the seller would
otherwise let them walk back a listing others have already committed to.
An active auction the builder is selling with **no** bids yet is unaffected
— nothing to protect, so it's explicitly deleted as part of the same
request, with the land released the normal way. Neither
`auctions.seller_builder_id` nor `auction_bids.bidder_builder_id`
(`migrations/0045_auctions.sql`, `0124`/`0123`) is a foreign key anymore —
a *resolved* auction this builder sold, win or lose, is left alone entirely
and simply keeps the now-dangling `sellerBuilderId`/`bidderBuilderId`
string(s) it already had, the same "survive the other party's account
later going away" shape `purchases.sellerId` uses — so a seller
self-deleting after their own auction has already ended no longer destroys
that auction or any bidder's bid history (#1704; before that fix, the
cascading FK did exactly that the moment the payout-pending guard below
cleared).

If this builder currently holds the *highest* bid on someone else's
still-active auction, deletion is likewise rejected (`409`) — a leading bid
actively deters every other bidder from bidding (a new bid must strictly
exceed it) for as long as it stands, so letting it disappear via
self-deletion — at zero cost, since a fresh builder profile is
auto-provisioned for the same logged-in user on their next request — would
let a bidder walk back a commitment that already shaped how others bid.
There's no bid-withdrawal feature, so a placed bid is exactly as binding as
it already implicitly is for a builder who doesn't delete their account. A
bid that's since been outbid, or that was on an auction which has already
ended (whether or not it won), doesn't block deletion (#1691) — same
reasoning as the seller case above.

Friendships, direct messages and conduct reports are keyed on the account
(`users.user_id`), not on this builder profile (#3141), so resetting the
profile does not end any of them; the person simply appears under their new
builder id. Deleting the whole *account* still removes the friendships it is
part of — pending or accepted — silently, with no notification to the other
side and no guard (#1080). Owner's call, 2026-10-01: no notification,
consistent with the silent-unfriend decision on #858 — see "Notifications"
below for the same choice recorded in that catalog.

Response:

```json
{
  "deleted": true,
  "releasedLandletIds": ["some-landlet-id"]
}
```

Returns `404` if the builder doesn't exist.

If this builder has a connected Stripe account (`stripe_account_id` set),
the live Stripe Connect account itself is deliberately left untouched —
owner's call (#1003, 2026-10-06): avoids conflicting with the separate
tax-record-retention requirement, and Stripe may itself refuse a deletion
mid-tax-year if 1099 reporting obligations are still pending. Its
`acct_...` id is instead snapshotted into `retained_stripe_accounts`
(`source: 'builder'`, `sourceId` the now-deleted `builderId`) before the
live reference disappears — the same "keep the record, drop the live
reference" pattern already used for `tax_1099_forms` on full account
deletion (see "Retention through account deletion (#1147..." under 1099
forms below). Actual account deactivation/cleanup is a separate, later
pass once a given tax year's reporting is confirmed settled — not this
endpoint's job.

## Founding/pioneer recognition — removed (#1094)

Previously documented here: a permanent, ranked "Pioneer #N" badge
(`pioneerRank`/`isPioneer` on the builder object, `builders.pioneer_rank`,
granted on a builder's first-ever successful landlet claim up to a
100-builder founding cohort). Removed entirely per direct owner decision
(2026-10-01, via Control Room): the cutoff between "pioneer" and "normal
user" was arbitrary — whichever action a builder happened to take first —
and the platform treats all users equally rather than rewarding early
adopters with a badge. `migrations/0097_remove_pioneer_rank.sql` drops the
column; `migrations/0043_pioneer_recognition.sql` and
`migrations/0044_pioneer_cohort.sql` remain in history as the feature's
original build-out. Can be revisited later if wanted — see #1094 for the
full removal scope.

## Sellers

A genuinely separate roster from builders — `catalog_templates.seller_id`
references these, not a builder's ID. Same shape as Builders above (shared,
cross-device roster, `GET`/`POST` open to anyone, rename/delete gated to a
session logged in as that seller), but a builder
and a seller are independent identities: uploading a product needs a
seller identity chosen, quite apart from whichever builder identity (if
any) is active. The one deliberate asymmetry from Builders:
**a seller profile is lazily provisioned on first entry to Sell mode, not
automatically at signup** — docs/SPEC.md §3 frames selling as the more
opt-in of the two ("uploading a product needs a seller identity chosen,
quite apart from whichever builder identity is active"), and there's no
reason to give every account a seller row it may never use.

### Seller object

```json
{
  "sellerId": "seller-7f3a1c20-9e44-4b7a-8c3d-1a2b3c4d5e6f",
  "label": "Ada's Shop",
  "createdAt": "2026-08-16T00:00:00.000Z",
  "updatedAt": "2026-08-16T00:00:00.000Z"
}
```

### `GET /api/sellers/me`

Requires a session (`401` without one). Returns the calling account's own
seller profile, provisioning one on first call — `label` is set to the
account's username, same as a builder profile. Idempotent afterward, same
profile every time.
**Sell mode now requires a real, logged-in account to enter at all** — the
same login-wall/fallback-to-Shop behavior "Builders" above describes for
`ensureBuilderIdentity()` applies identically to `ensureSellerIdentity()`.

### `PATCH /api/sellers/me/tab`

Requires a session (`401` without one). Body `{ "acceptsTab": true | false }` (anything else is `400`); rate limited like a rename. Sets the
calling seller's own choice about tabs (#5135): whether shoppers may buy their digital products that cost under the card minimum on a tab.
On by default. Answers `{ seller }`, which now carries `acceptsTab` and `tabWriteOffDays` (the days after which an unsettled tab is written off; also on `GET /api/sellers/me`). `GET /api/sellers/me` also says `tabsAvailable`: true only while the Worker variable `TAB_PURCHASES_ENABLED` is the string `"true"` (off; the saved card and the Buy path are not built yet), and Sell's Storefront leaf shows the switch only then. Nothing a shopper sees reads `acceptsTab` yet.

### `GET /api/sellers`

Lists sellers, oldest first. Cursor-paginated the same way
`GET /api/builders` is (#715) — `?limit=`/`?cursor=`, ascending on
`(createdAt, sellerId)`. No frontend caller of the unfiltered list exists
today, so unlike `GET /api/builders` there was no unbounded-response
assumption to fix first.

An optional `ids` query param (comma-separated seller IDs) and an optional
`?label=` (exact, case-insensitive match) filter work exactly like
`GET /api/builders`'s own `ids`/`label` filters above (#1213) — same
200-ID cap, same silent-omission-of-unknown-IDs behavior, same
independent-filters-with-`ids`-checked-first precedence. `?label=` still
returns every matching row, not just the first: #1219 enforces uniqueness
going forward on create/rename (see `POST /api/sellers` below), but
doesn't retroactively guarantee it against whatever already existed
before that, same caveat #1187 left for builders. With `ids`, each row also carries
`ratingAverage` and `ratingCount` (#4375: the seller's all-time feedback summary,
`null`/`0` for none, never any feedback text) for the shopper's product card. Added so a
shopper/builder can look up a specific seller's shop by name — until now
the only discovery paths were browsing catalog items by a `sellerId`
already known, or stumbling on products in-world.

Unauthenticated, so rate-limited per client IP the same way
`GET /api/builders` above is (`429` past 200 per 15-minute window) — its
own, separate bucket from that endpoint's, but gated by the same
`BUILDER_LIST_RATE_LIMIT_MAX` constant (#2095).

### `POST /api/sellers`

Creates a seller, unlinked to any account — same reasoning as
`POST /api/builders`, kept for direct API/test use now that the frontend
provisions one automatically via `/sellers/me`. `sellerId` is optional; if
omitted, the Worker generates one.

Request body:

```json
{
  "label": "Ada's Shop"
}
```

`label` is required, capped at 100 characters. Returns `409` if a
caller-supplied `sellerId` is already taken, or if `label` collides
case-insensitively with an existing seller's (#1219, same reasoning as
`POST /api/builders`'s own #1187 guard — `sellers.label` had no
uniqueness constraint at all before this). Rate-limited per client IP
(`SELLER_CREATE_RATE_LIMIT_MAX`, 20 per window) — same reasoning as
`POST /api/builders` (#362).

### `PUT /api/sellers/:sellerId`
### `PATCH /api/sellers/:sellerId`

Renames a seller. `label` is required. Returns `404` if the seller
doesn't exist, `403` if it isn't your own — requires a session logged in
as this seller. `409` if `label` collides case-insensitively with a
*different* seller's (#1219) — a case-only change to your own existing
label is fine, only another seller already holding it is rejected.
`400` if `label` is shaped like an email address (something, `@`, a host with a dot; #5501: a
storefront name is shown to everyone). The same check applies on `POST /api/sellers`.

### `DELETE /api/sellers/:sellerId`

Requires a session logged in as this seller (`403` otherwise). Deletes a
seller. Unlike deleting a builder, there's no owned-land release
to do — a seller owns no land — so any of its existing catalog templates
just keep their `seller_id` pointing at an ID no longer in the roster, the
same as a template that already has a `null` `seller_id` for an unclaimed
custom upload.

If this seller has any real-money purchase whose proceeds haven't been
paid out yet (`payment_intent_id` set, not `refunded_at`, and either not
yet `paid_out_at` or claimed for payout but not yet Stripe-confirmed — see
`stripe_payout_id` below), deletion is rejected outright (`409`) — same
"don't strand real money" policy `DELETE /api/builders/:builderId` already
applies to a pending auction payout. `paid_out_at` alone isn't a reliable
"already paid" signal: `POST /sellers/me/payouts` stamps it before the
actual Stripe payout call resolves, so requiring `stripe_payout_id` too
(only ever set once that call actually succeeds — #745) closes the window
where a purchase mid-payout would otherwise look done. Without this guard,
the money would become unreachable: `GET
/sellers/me` (`getOrCreateSellerForUser`) is keyed by `user_id`, so a later
call just mints a brand-new `seller_id` with no `stripe_account_id`,
leaving the old `seller_id` — and the unpaid purchases still pointing at
it — with no session that can ever reach them again. Request a payout
first, then delete.

Response (`delisted` is `true` when the template was delisted rather than deleted):

```json
{
  "deleted": true,
  "delisted": false
}
```

Returns `404` if the seller doesn't exist.

Same `retained_stripe_accounts` snapshot as `DELETE
/api/builders/:builderId` above (#1003) if this seller has a connected
Stripe account — `source: 'seller'`, `sourceId` the now-deleted
`sellerId`. See that endpoint's own doc for the full reasoning.

### `GET /api/sellers/me/stripe-account`
### `POST /api/sellers/me/stripe-account`

Stripe Connect (Custom account) payout onboarding (#452) — the owner
confirmed Custom accounts for real-money seller payouts (see issue #347):
Stripe stays entirely invisible to the seller, and higglehaven's own
onboarding form submits the required KYC info directly to Stripe's
Accounts API. Onboarding, and the real-money checkout it unlocks (#453,
below), both need:

```sh
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_PUBLISHABLE_KEY
```

(Worker secrets, never committed — the same pattern `RESEND_API_KEY`
above uses.) `STRIPE_SECRET_KEY` is used server-side only;
`STRIPE_PUBLISHABLE_KEY` is handed to the browser as part of a real-money
checkout's own response (see "Real-money checkout" below) so Stripe.js can
mount a card field — it's meant to be public, the same way it's meant to
be public in any Stripe integration.

Both `GET` and `POST` here require a session (`401` otherwise) and act on
the calling account's own seller profile (lazily created the same way
`GET /sellers/me` does).

No field submitted to `POST` (legal name, DOB, SSN, bank account, etc.) is
ever stored on the seller's own row — only the resulting Stripe account id
and a derived onboarding status are kept.

**What the seller will sell (#5494).** `POST` also takes an optional
`productDescription` (one plain sentence, whitespace collapsed, at most 300
characters, `400` above that). It is sent to Stripe as the account's
`business_profile.product_description`, so Stripe's business review has a
description to read (higglehaven requires sign-in, so a reviewer who follows
the website sees none of a seller's products). Absent or blank, nothing is
sent. The builder route ignores it.

**A business as the seller (#5185).** `POST` also takes `entityType: "company"`
(default `"individual"`, today's body unchanged). Then `company` carries
`legalName`, `taxId` (9 digits, an EIN; dashes allowed), `structure` (one of
`single_member_llc`, `multi_member_llc`, `private_corporation`,
`private_partnership`, `sole_proprietorship`, `unincorporated_association`,
`incorporated_non_profit`), `phone` and `addressLine1`/`addressCity`/
`addressState`/`addressPostalCode`/`addressCountry`, and `individual` describes
the representative (the same fields as a person's body plus `title`, and for a
structure that is not a sole owner `isOwner` and `percentOwnership`). The
representative becomes a person on the Stripe account and is updated, not
duplicated, on a re-submit. Nothing from `company` or the representative is
stored or logged. `entityType: "company"` on the builder route is `400`.

`GET` response:

```json
{
  "configured": true,
  "connected": false,
  "status": "not_started",
  "requirementsCurrentlyDue": [],
  "stripeStepRequirements": [],
  "requirementsEventuallyDue": [],
  "stripeStepEventuallyDue": [],
  "updatedAt": null
}
```

`requirementsEventuallyDue` / `stripeStepEventuallyDue` (#2928) are an early
heads-up: what Stripe's `requirements.eventually_due` lists that is not yet
in `currently_due` (volume or time thresholds), and the part of it only
Stripe may collect. They never affect `status` and block nothing; the
payout panels use them to offer the same Stripe step a little earlier, with
softer copy. Stored per row in `stripe_requirements_eventually_due`
(migration 0193, field names only; `NULL` reads as empty), refreshed by the
same writes as `stripe_requirements_due`.

`stripeStepRequirements` (#2928) is the part of `requirementsCurrentlyDue`
that our own forms never collect and Stripe must, such as
`individual.id_number` (a full SSN/ITIN) or `individual.verification.*`
(ID documents); it is empty when everything due is a field our forms
already send. The platform never collects those itself, not even in
transit, so a non-empty list means the person needs Stripe's own
onboarding step (see `POST .../stripe-onboarding-link` below).
For a business (#5228), `company.name`, `company.tax_id`, `company.structure`, `company.phone` and `company.address.*` are ours
(the business step of the form sends them, and the name and EIN have a short route of their own, `POST .../stripe-account/business`);
`person_<id>.*`, owners and documents are Stripe's.

`requirementProblems` (#5228) is one plain sentence per check Stripe failed
(from `requirements.errors`, by code: an EIN that does not match IRS records,
an identity Stripe could not confirm; an unknown code gives one general
sentence, never Stripe's own reason text). It is present only on a read that
just re-asked Stripe (`?refresh=1`, or the answer to creating or updating the
account) and is never stored; otherwise `[]`.

`GET .../stripe-account?refresh=1` (#2928, "resume") re-reads the account
from Stripe first and stores the fresh status and requirements before
answering, rate-limited with the other Stripe account calls. It is
best-effort: if Stripe cannot be reached the stored status is returned
unchanged rather than an error. The client sends it once after Stripe sends
the person back (the `?stripe=return` marker on the return URL).

### `POST /api/sellers/me/stripe-account/bank`
### `POST /api/builders/me/stripe-account/bank`

#5228 (leaf 5): changes only the bank account a payout goes to, for an account that already exists. Body
`{ externalAccount: { routingNumber, accountNumber } }` (spaces and dashes are dropped; a routing number is nine digits, an account
number 4 to 17). The Worker sends Stripe one account update carrying the bank account and nothing else: the country and currency are
read from the account at Stripe, nothing about the person is sent, and the numbers are neither stored nor logged. Answers the same
payout status as `GET .../stripe-account`, re-read from Stripe after the change.

- `401` signed out; `400` for a number of the wrong shape, said plainly ("The routing number is nine digits.").
- `409` when there is no payout account yet ("Set up your payout account first; then its bank account can be changed here."); Stripe
  is not asked.
- `400` "Stripe could not accept that bank account. Check the routing number and the account number and try again." when Stripe
  refuses what was typed; Stripe's own sentence goes to nobody.
- `503` while Stripe is not configured; `429` on the full form's own allowance (20 per 15 minutes for the account).

### `POST /api/sellers/me/stripe-account/business`

#5228 (leaf 4): corrects only the legal name and the tax number (EIN) of a business's payout account, most often after Stripe could not
match the EIN to the IRS record for the name as typed. Body `{ company: { legalName, taxId } }` (the name is trimmed, at most 200
characters; spaces and dashes are dropped from the EIN, which is nine digits). The Worker sends Stripe one account update carrying
`company[name]` and `company[tax_id]` and nothing else; neither is stored or logged. Answers the same payout status as
`GET .../stripe-account`, re-read from Stripe after the change. Sellers only: a builder's redeem account is a person's.

- `401` signed out; `400` for a blank name or an EIN of the wrong shape, said plainly ("The EIN is nine digits.").
- `409` when there is no payout account yet, or when the account is a person's ("This payout account is in a person's name, so it has
  no business name or EIN to correct."); nothing is changed.
- `400` "Stripe could not accept that change. Check the legal name and the EIN and try again, or continue with Stripe." when Stripe
  refuses what was typed; Stripe's own sentence goes to nobody.
- `503` while Stripe is not configured; `429` on the full form's own allowance (20 per 15 minutes for the account).

### `POST /api/sellers/me/stripe-onboarding-link` (and `/api/builders/me/...`)

#2928, "hand off". Returns `{ "url": "https://connect.stripe.com/...",
"expiresAt": null | "..." }`, a single-use Stripe-hosted onboarding link
(Accounts v2 Account Link, `use_case.account_onboarding`, collecting
`currently_due`, or `eventually_due` when only the early heads-up applies) for whatever Stripe needs that our own forms never collect.
Stored requirements are refreshed from Stripe first. `409` when no payout
account exists yet ("Set up your payout account first.") or when Stripe
needs nothing more that we cannot collect (an account Stripe has flagged, `action_needed`, with anything currently due is the
exception since #5228: its link opens even when every due requirement is one our form sends, because a tax number that did not
match can also be settled on Stripe's page with the IRS letter); `503` when Stripe is not
configured. The return URL is `/?stripe=return&role=seller|builder` and the
refresh URL (expired or already-used link) is `/?stripe=refresh&role=...`.
The `configurations` Account Link parameter is deliberately not sent: Stripe
removed it in API version `2026-09-30.endive` and errors on it from then on.

`configured` is `false` whenever this server has no `STRIPE_SECRET_KEY`
Worker secret set (e.g. local dev, the automated test suite) — same
dev-mode-friendly pattern as `RESEND_API_KEY` elsewhere in this API.
`status` is one of `not_started`, `pending`, `requirements_due` (see
`requirementsCurrentlyDue`, Stripe's own `requirements.currently_due`
field names), `action_needed`, or `complete`. While Stripe is only checking what
it was given (its `disabled_reason` is `requirements.pending_verification` or
`under_review` and nothing is currently due or past due) the status is `pending`,
not `action_needed` (#5228): nothing is asked of the person, and the open panel
asks again a few times over about two minutes and shows the answer.

`POST` body — individual sellers only for now (a `business_type: company`
flow is a fast-follow):

```json
{
  "individual": {
    "firstName": "Ada",
    "lastName": "Seller",
    "dobDay": 12,
    "dobMonth": 6,
    "dobYear": 1990,
    "ssnLast4": "1234",
    "phone": "206-555-0100",
    "addressLine1": "123 Main St",
    "addressCity": "Seattle",
    "addressState": "WA",
    "addressPostalCode": "98101",
    "addressCountry": "US"
  },
  "externalAccount": {
    "routingNumber": "110000000",
    "accountNumber": "000123456789",
    "currency": "usd"
  }
}
```

Validates every field (`400` on any missing/malformed one — e.g.
`ssnLast4` must be exactly 4 digits, `dobMonth` 1-12) before checking
whether Stripe is configured, so a caller always finds out about a bad
payload rather than a `503` masking it. Returns `503` if `STRIPE_SECRET_KEY`
isn't configured. Creates the seller's Stripe Custom account on first call,
or updates the existing one (Stripe's own account id, once assigned, is
never re-created) on every call after — the same shape as `GET`'s response,
reflecting whatever Stripe just returned.

`individual.phone` (#2927) started being required once account creation
moved to Stripe Connect Accounts v2 (#2924) — Stripe's own
`requirements.currently_due` didn't ask for it under the legacy v1 API.
Three further fields Stripe also started requiring at the same time —
`business_profile.mcc`/`business_profile.url`/
`settings.payments.statement_descriptor` — are platform-wide constants
(every connected account is a seller/builder operating inside higglehaven,
not an independent business with its own site/category), not caller-
supplied, so they aren't in this request body at all.

`individual.idNumber` (optional, not shown above) is accepted but
deliberately not collected by either real onboarding form — Stripe can
surface `individual.id_number` (a full SSN/ITIN, not `ssnLast4`) as a
further `currently_due` item once the fields above are satisfied, but
whether to actually collect a full SSN from real sellers/builders is a
privacy/compliance decision left to the owner (see the issue filed
alongside #2927's own fix), not something this endpoint pushes into
production on its own. Today only this suite's own real-Stripe e2e test
supplies it, with a Stripe test-mode-only value.

### `GET /api/builders/me/stripe-account`
### `POST /api/builders/me/stripe-account`

Stripe Connect (Custom account) onboarding for a **builder** (#624,
sub-issue of #349/#324) — the prerequisite for redeeming a higgles balance
for real cash (see `GET`/`POST /api/builders/me/redeem` below). Identical
contract to `GET`/`POST /api/sellers/me/stripe-account` just above in
every respect (same request/response shapes, same KYC validation, same
"no PII persisted on the row itself" property, same `STRIPE_SECRET_KEY`
requirement) — acts on the calling account's own **builder** profile
instead of its seller one. A builder and a seller profile on the same
account have completely independent Stripe Connect accounts; submitting
one's onboarding never touches the other's.

### `POST /api/sellers/:sellerId/stripe-account-reset`
### `POST /api/builders/:builderId/stripe-account-reset`

Admin-gated (#1065, sub-issue of #1404). Once Stripe permanently disables
or closes a connected account (a fraud/compliance rejection, or a
platform-initiated closure), the `POST .../stripe-account` handlers above
only ever *update* the existing `stripe_account_id` — there's no path that
ever clears it, so the affected seller/builder is stuck at `action_needed`
forever with no way to reconnect. This clears `stripe_account_id` back to
`null` and `stripe_onboarding_status` back to `not_started` (clearing
`stripe_requirements_due` too), so a subsequent `POST .../stripe-account`
call creates a fresh Stripe account instead of trying to update the dead
one.

`404` if the seller/builder doesn't exist, `409` if it has no connected
Stripe account to reset (`stripe_account_id` already `null`). Logs the
reset to `admin_action_log` (`stripe_account_reset`, with the cleared
account id in `detail_json`) in the same atomic batch as the clear, same
discipline every other admin mutation in this file follows. Response
shape matches `GET .../stripe-account` above, reflecting the now-cleared
state.

Rate-limited per admin (`STRIPE_ACCOUNT_RESET_RATE_LIMIT_MAX`, 20 — same
bound as `suspend-account`/`unsuspend-account`'s own
`ACCOUNT_SUSPENSION_RATE_LIMIT_MAX`), in a separate bucket for the
builder-side and seller-side call (#2124) — this mutates a live Stripe
linkage the same way those endpoints mutate account standing, and was
otherwise the one consequential admin mutation in this file missing that
guard.

**Deliberately makes no judgment call about whether reconnection should be
allowed** — this is mechanical plumbing only, narrowed down from this
issue's own original, broader "self-service vs. manual intervention" UX
question once that got superseded by a bigger decision (owner, live voice
conversation, 2026-10-06): reinstatement after a fraud/misuse flag is a
judgment call the owner wants an AI session to make directly, backed by a
written rubric, a mandatory audit trail, an escalate-on-ambiguity rule,
and redundant secondary review — see the tracking issue (#1404) for the
full design. This endpoint is the one piece of that framework that was
already safe to build standalone: the actual reinstatement *decision* flow
(#1407) depends on this landing first, then calls this same admin-gated
primitive once the rubric and audit-trail sub-issues are in place.

### `POST /api/sellers/:sellerId/stripe-account-flag`
### `POST /api/builders/:builderId/stripe-account-flag`

Admin-gated (#1407, sub-issue of #1404). Records that this seller's/
builder's Stripe account was flagged, with the rubric-relevant disposition
— the premise the self-service reinstatement-request flow below evaluates
against. Distinct from (and stored in a separate table from) the AI-made
*decision* itself: this is a record of an incident, logged by an admin;
`account_moderation_decisions` (below) is a record of the AI's own
judgment call given that incident. Also writes one `admin_action_log` row
(`stripe_account_flag`, #4515), in the same batch as the flag.

Request body: `{ "disposition": "confirmed_fraud" | "suspected", "reason": "..." }`.
`disposition` must be exactly one of those two strings — anything else
`400`s. `reason` is required, trimmed, capped at 280 characters (same cap
as `suspend-account`'s own `reason`/`evidenceNote`, #2708) — permanently
stored, so unbounded free text isn't accepted. `404` if the seller/builder
doesn't exist.

Response: `{ "flagId": "...", "subjectType": "seller"|"builder", "subjectId": "...", "disposition": "...", "reason": "..." }`,
`201` on success. Rate-limited per admin
(`STRIPE_ACCOUNT_FLAG_RATE_LIMIT_MAX`, 20 — same bound as
`stripe-account-reset`).

### `POST /api/sellers/me/stripe-reinstatement-request`
### `POST /api/builders/me/stripe-reinstatement-request`

Self-service (#1407, sub-issue of #1404) — the actual AI-made
reinstatement decision, applying the owner's own rubric (live voice
conversation, 2026-10-07) deterministically:

1. **Confirmed fraud ever on record** (any flag with
   `disposition: "confirmed_fraud"`) → `outcome: "denied"`, permanent, no
   reinstatement path at all, regardless of elapsed time or new evidence.
2. **3rd-or-later flag of any kind** (confirmed or suspected) →
   `outcome: "denied"`, permanent — repeated flagging is itself treated as
   evidence of a pattern, which is also what structurally caps total
   approvals at 2 across a subject's history (a subject can only ever be
   approved while evaluating their 1st or 2nd flag).
3. Otherwise (1st or 2nd flag, all `suspected`), gated on all of:
   - **90-day cooling-off period** from the most recent flag's own
     `flagged_at` — not yet elapsed → `outcome: "denied"`.
   - **A fresh approved identity re-verification**: an approved
     `didit_verification_sessions` row for this account, created *after*
     the triggering flag (a session already on file before the flag
     doesn't count). Missing → `outcome: "escalated"`, never `"denied"`
     outright, since the subject may simply not have completed one yet —
     per #1404's own design note, the two failure modes aren't symmetric
     for a money/trust decision (a wrongful delay is recoverable, a
     wrongful approval risks real fraud), so genuine ambiguity always
     escalates rather than approves.
   - **New bank account for payouts**: not independently checked — an
     `outcome: "approved"` resets `stripe_account_id` to `null` via the
     same mechanism as the admin `stripe-account-reset` endpoint above, and
     the next onboarding submission necessarily creates a brand-new Stripe
     Custom account (no carried-over payout details from the old, disabled
     one), so completing onboarding again inherently requires fresh bank
     details.

Every call — `approved`, `denied`, or `escalated` alike — is logged to
`account_moderation_decisions` (`decision_type: "stripe_reinstatement"`,
`rubric_version: "1406-v1"`, `decided_by: "ai:stripe-reinstatement-flow"`)
with the full reasoning behind which rubric branch fired. `409` if no flag
is on record at all for this account (nothing to reinstate).

Response: `{ "outcome": "approved"|"denied"|"escalated", "message": "..." }`
— `message` is a short, generic, user-facing string; the detailed
reasoning (which flag count, which rubric clause, exact dates) stays in
the audit-trail row only, never the response body, so a bad actor can't
use the response itself to tune a future attempt. On `"approved"` the
response also includes `"stripeAccount": { ... }`, the same shape
`GET .../stripe-account` returns, reflecting the now-cleared state.

Resolves the caller's own subject from their session, never a
client-supplied id — same discipline every other self-service route in
this file follows. Rate-limited per subject
(`STRIPE_REINSTATEMENT_REQUEST_RATE_LIMIT_MAX`, 10).

### `POST /api/auth/stripe-webhook`

#766: `stripe_onboarding_status`/`stripe_requirements_due` on both the
`sellers`/`builders` GET/POST endpoints above are only ever written when
the account holder actively resubmits their onboarding form — nothing
re-checked Stripe on its own, so a previously-`complete` account that
Stripe later disables (a routine occurrence: re-KYC requests, compliance
holds, fraud review) read as "fully set up" indefinitely, including at
the real-money checkout-eligibility gate in
`POST /api/instances/:id/purchase`.

Stripe's own server-to-server delivery of an `account.updated` event —
unauthenticated (no session cookie to check), verified instead via the
signature scheme Stripe documents
([docs.stripe.com/webhooks#verify-manually](https://docs.stripe.com/webhooks#verify-manually)):
the `Stripe-Signature` header carries `t=<timestamp>,v1=<hex-hmac>`, and
the HMAC-SHA256 (keyed by `STRIPE_WEBHOOK_SECRET`) is computed over
`${timestamp}.${rawBody}` and compared with the same constant-time
`timingSafeEqual` the `didit-webhook` endpoint above uses. `401` on a
missing or wrong signature, `503` if `STRIPE_WEBHOOK_SECRET` isn't
configured.

```sh
npx wrangler secret put STRIPE_WEBHOOK_SECRET
```

(A separate Worker secret from `STRIPE_SECRET_KEY`/`STRIPE_PUBLISHABLE_KEY`
above — the owner still needs to register this endpoint's URL in the
Stripe dashboard and copy the resulting signing secret here before any of
this runs for real; the code itself doesn't need to wait for that.)

Five event types are handled; everything else is a no-op `200`.

`account.updated`: the account id on the event is looked up against both
`sellers` and `builders` — a given Stripe Custom account belongs to
exactly one of the two, never both, and the event payload alone doesn't
say which role created it — and whichever row matches gets its
`stripe_onboarding_status`/`stripe_requirements_due`/`stripe_updated_at`
re-derived from the event the same way the `POST` onboarding handlers
above do (`deriveStripeOnboardingStatus`). An account id matching neither
table is a safe no-op `200`, not an error — a normal outcome for events on
Stripe accounts this app never created (a test event in the dashboard, a
webhook still configured after an account was deleted, etc).

Ordering (#3071): Stripe doesn't guarantee delivery order, so the newest
applied event's `created` time is stored in `stripe_event_created_at` and an
`account.updated` older than it is ignored (a `200` no-op). An event with no
numeric `created` is applied unconditionally, as before.

Payout notice (#4499): when this event (or a v2 thin event's re-read, or the
payout panel's refresh) moves an account that was stored as `complete` to any
other status, the owning builder gets one in-app notice ("Stripe needs more
information before it can pay you out. Open Payouts to finish."). A repeat of
the same event finds the status already moved and says nothing; no Stripe
requirement names appear in it.

Not-on-sale notices (#5160, only while `PAYOUTS_REQUIRED_TO_CHARGE` is on): the same moves also tell a *seller* what they
mean for their priced products. When the account becomes `complete`, a seller with at least one priced product (price above 0,
still listed, not removed for a violation) gets one notice, "Your payouts are set up. N products are now on sale." (kind
`products`; "1 product is now on sale." for one); a repeat finds the status already `complete` and says nothing. When it stops
being `complete`, the notice above gains "Your priced products are not on sale until then." for such a seller.

Cron re-read (#5228): every ten minutes the cron also re-reads from Stripe up to five seller and five builder payout accounts that are not `complete` and were last read more than thirty minutes ago (the one read longest ago first), through the same refresh as the Payouts leaf, so a row follows Stripe when no webhook arrives. Nothing changes for a row already up to date.

**#3237** (`POST /api/auth/stripe-webhook-v2`): our connected accounts are
Accounts v2. Stripe delivers a v2 account's v1 `account.updated` only to an
endpoint registered for *Connected accounts*, while this app's endpoint is
registered for *Your account* (correct for payments, refunds and disputes,
which are platform charges). So account status comes from v2 **thin
events** on a second endpoint with its own signing secret,
`STRIPE_WEBHOOK_SECRET_V2` (same `Stripe-Signature` scheme and replay
window as above; `503` if unset, `401` on a bad signature). Handled types:
`v2.core.account[requirements].updated`,
`v2.core.account[configuration.merchant].capability_status_updated` and
`v2.core.account_link.returned`; any other type is a `200` no-op. A thin
event carries no object snapshot, only `related_object.id` (for
`account_link.returned`, `data.account_id`), so the handler looks the
account up in `sellers`/`builders` and re-reads it from Stripe through the
same refresh the payout panel uses. An event older than the stored
`stripe_event_created_at` is ignored; a failed fetch answers `500` so
Stripe redelivers. A missing `STRIPE_WEBHOOK_SECRET_V2` raises the same
self-clearing Control Room card as the first secret. As a backstop for a
missed delivery, `POST /api/instances/:id/purchase` re-reads a seller's
Stripe status when the stored `complete` is more than an hour old, so a
disabled account cannot stay purchasable (best-effort: an unreachable
Stripe leaves the stored status in place).

**#782**: `payment_intent.succeeded` — backstop for a charge that
succeeded while the buyer's `POST /api/purchases/finalize` never landed
(closed tab, dropped connection). An intent created by our own checkout
(its metadata carries `instanceId`/`templateId`) is finalized through the
same core as the client call (`finalizeSucceededPaymentIntent`): same
purchase row, credit, owned-avatar/animation grant, delivery token and
notifications, no special messaging. Whichever of the client finalize and
the webhook arrives first wins; the other finds the existing row (the
`payment_intent_id` UNIQUE index plus an atomic batch make a concurrent
loser roll back whole) and is a no-op. An unavailable item takes the same
orphan-row path as a client finalize (#472). Other intents are ignored.

**#5140**: `payment_intent.processing` and `payment_intent.payment_failed`,
for a bank payment our checkout made (see "A bank payment while it
settles"). Any other PaymentIntent, a declined card included, is ignored.

**#1086/#2419**: `charge.refunded`, `charge.dispute.funds_withdrawn`, and
`charge.dispute.funds_reinstated` — a charge can be reversed by Stripe's
own initiative (a bank chargeback, or a dashboard-initiated refund)
entirely outside this app's own `POST /api/purchases/:purchaseId/refund`
below. Without handling these, that purchase's row and the builder's
commission credit both go permanently stale: `refunded_at` never gets
set, `higgles_balance_cents` is never clawed back, `unpaidSellerPurchases`
still treats the seller-share as claimable, and the tax-reporting
threshold gate still counts it as legitimate gross income. Each event's
own object (a Charge or a Dispute) carries a top-level `payment_intent`
field, the join key used to look the `purchases` row up. Whichever of a
purchase's possibly-several reversal events lands first (a retried
webhook delivery, say) wins the clawback via the same `refunded_at`-
guarded update `/refund` itself uses — every later event for the same
purchase is a deliberate no-op.

**#2419** (owner decision 2026-10-25, superseding the original #1086
design): this list originally used `charge.dispute.created`/
`charge.dispute.closed` — but per Stripe's own "How disputes work" docs,
`charge.dispute.created` also fires for a pre-dispute *inquiry* (a
"retrieval"/"request for information", `status` prefixed `warning_`),
which never actually withdraws any funds; only an escalation to a real,
formal dispute does. Clawing back the full commission and revoking
ownership on a mere inquiry that later resolves informally — no money
ever moved — was wrong, with nothing that ever reversed it.
`charge.dispute.funds_withdrawn`/`.funds_reinstated` are Stripe's own
dedicated real-money-movement signals for a dispute, so this list now
only ever reacts to events where funds actually changed hands, for a
dispute exactly as much as for a refund. `funds_reinstated` reverses the
money side of an earlier `funds_withdrawn` clawback once the dispute
resolves in the merchant's favor — but deliberately only the money side.
It never attempts to restore `owned_avatar_purchases`/
`owned_animation_purchases` ownership grants the earlier clawback already
destructively deleted (the underlying `catalog_templates` row may not
even exist anymore), or to un-revoke a `commission_holds` row — both
remain a known, accepted residual gap tracked at #2235, since reinstating
money is safe and mechanical while reinstating ownership isn't.
**#4648** (Disputes 1/3): the same two events also keep the dispute itself, one row per Stripe dispute id in
`purchase_disputes` (`migrations/0251_purchase_disputes.sql`: `dispute_id` UNIQUE, `purchase_id`, `reason`,
`amount_cents`, `status`, `evidence_due_by`, `outcome` `open` or `won`, `last_event_at`, and `evidence_submitted_at` /
`evidence_error` for the evidence piece, #4650). `data.object` is Stripe's Dispute, so no new event subscription is
needed. A redelivered event is a no-op, an event older than the one the row holds changes nothing, and a stale event is
dropped by the purchase's own `last_dispute_event_at` guard before it gets here. The write moves no money and a failure
of it is logged and never stops the clawback or its reversal. A lost dispute needs no event: it is the withdrawal
standing. (A basket order's lines share one PaymentIntent, #4614; this record points at the purchase the PaymentIntent
id finds, and per-line disputes are #4616's.)
**#4650** (Disputes 2/3): the cron (`scheduled()`, `worker/lib/dispute-evidence.js`) sends the evidence for each `open`
dispute that has none yet and is still before `evidence_due_by`: `POST /v1/disputes/:id` with `submit: true`, built only
from the order's own record (product name, the order's address copy, carrier, tracking number, shipped date, delivery
confirmation; a digital good sends only the product and that the buyer owns it). The row is claimed first
(`evidence_submitted_at`) so two runs never send twice; a failed send clears the claim and writes `evidence_error` for
the next run; Stripe refusing a second submit counts as done; past the due date the row reads `due date passed...` and
is left alone. It moves no money.
**#2901**: a partial refund that happened *before* the dispute is a
separate, already-settled event the buyer keeps permanently regardless of
how the dispute resolves — `funds_withdrawn`'s own clawback already
excludes whatever that earlier partial refund had already clawed back
(see #2232/#2247 below), so `funds_reinstated` must credit back only that
same remaining portion, not the purchase's full commission (crediting
back the full amount would double-refund the portion the earlier partial
refund already, correctly, recovered). The pre-dispute cumulative
`refunded_amount_cents` is preserved in a new column,
`purchases.pre_dispute_refunded_amount_cents` (migrations/0169, written
by the `funds_withdrawn` branch before it overwrites `refunded_amount_cents`
to the full `total_cents`), so `funds_reinstated` can restore
`refunded_amount_cents` back to that pre-dispute value (not to `0`,
unless there was none) and compute its own credit-back as `creditedCents`
minus the proportional share that pre-dispute value represents — the
same `alreadyClawedBackCents` shape `clawBackPurchaseCommission` already
uses for the withdrawal side.
Unlike `/refund`, this never checks `paid_out_at`: that guard exists on
the endpoint to let it *refuse* a refund it would otherwise have to
initiate itself, but a webhook is reporting money Stripe has already
moved on its own, so there's nothing left to refuse — only a payout-
bookkeeping mismatch left for manual reconciliation separately. The
clawback itself (debit the full `builder_share_cents`, allowed to go
negative, notify the builder, revoke any avatar ownership that purchase
granted) is identical to `/refund`'s own, per the owner's Control Room
decision (2026-10-01, on #1086) to treat a chargeback/dispute/dashboard
refund the same way an ordinary refund already is. **Known residual
gap, accepted rather than solved here**: an ordinary refund caps what
reaches the buyer at `REFUND_PAYOUT_RATE` (99%) specifically to close a
fraud triangle (buy a fake sale, cash out the commission, refund the
purchase) — a real chargeback can't be capped the same way, since the
card network controls the reversed amount, not this app, so that same
fraud shape is still open through a chargeback. See #1109 for a separate,
broader anti-fraud mechanism meant to cover this gap at the cash-out
layer instead.

**#2232/#2247**: `charge.refunded` fires for a refund of ANY size, not
just a full one — the Charge object's own `refunded` boolean (true only
once `amount_refunded` reaches the full charge amount) is the only
signal that distinguishes the two. A partial refund does NOT set
`refunded_at` or run the full clawback above (the buyer kept most of
their payment and the product, so revoking ownership/crediting back the
full commission would be wrong) — but per the owner's decision on
#2247, it does now (a) record the charge's cumulative
`amount_refunded` into `purchases.refunded_amount_cents`
(migrations/0166 — defaults to 0, so an un-refunded purchase is
unaffected), (b) proportionally claw back whatever portion of the
builder's commission was actually credited (not the escrowed part of
an active `commission_holds` row — left untouched as a known residual
gap, same shape as #1109's own) by the newly-refunded fraction, and (c)
notify the builder. The seller's own numbers are never written anywhere
directly — `purchaseSellerShareCents`/`annualGrossIncome`/
`generateTax1099Drafts` (all in `worker/lib/seller-payouts-tax.js`) read
`refunded_amount_cents` back at computation time instead, so the
seller's payout share and 1099-K gross income both reflect the
refunded fraction lazily, with no separate write to keep in sync. A
full refund/dispute also now stamps `refunded_amount_cents = total_cents`
in the same guarded update that sets `refunded_at`, so the column stays
a complete record across every reversal path, not just the partial one.

### `GET /api/builders/me/redeem`
### `POST /api/builders/me/redeem`

Redeems some or all of a builder's `higglesBalanceCents` for a real-money
Stripe payout (#625, sub-issue of #349/#324) — the first real exit from
higgles to cash this codebase has. Per the owner's own Control Room answer
on #349 (2026-09-09): redemption is **not** scoped to "only what's owed in
tax" (that issue's own original framing) — it's unrestricted below the
real regulatory threshold, and blocked once that's crossed without tax
paperwork on file, reusing #615's exact gate.

**#629**: this endpoint was briefly paused after a real exploit was found
here — auction bidding used to credit the seller's higgles balance with
the full bid amount whether or not the bidder ever held it, harmless
before this endpoint existed, unbounded unbacked-cash extraction once it
did. The pause lifted once bidding itself was fixed to require and hold
both higgles balance and land cap until the bidder is outbid or the
auction closes, atomically enforced at resolution — see "Land acquisition
auctions" below.

**#653 (fixed — no longer paused):** `higglesBalanceCents` is one fungible
pool with no provenance tracking back to real money, so the free/simulated
purchase path (no real payment ever collected) used to be able to mint
real-redeemable commission exactly like a genuine sale — a zero-capital
exploit with no auth or capital required at all. Same stopgap-first
precedent as #629 above (`POST` unconditionally `503`d past every other
validation while the fix was pending), but the actual fix shipped a
different shape than #629's: rather than a provenance-tracking design,
the owner's direction ("real-world shoppers should not be able to
purchase from dev sellers") closed the exploit upstream, at its own
source — see `POST /api/instances/:instanceId/purchase`'s "Two paths"
below, now three. The pause is gone; redemption behaves exactly like any
other Stripe-gated flow on this endpoint.

Both require a session (`401` otherwise) and act on the calling account's
own builder profile.

`GET` response — folds in the same fields `GET .../stripe-account` returns,
plus the redemption-specific one:

```json
{
  "configured": true,
  "connected": true,
  "status": "complete",
  "requirementsCurrentlyDue": [],
  "updatedAt": "2026-09-09T23:00:00.000Z",
  "availableCents": 5000
}
```

`availableCents` is the builder's current `higglesBalanceCents` minus
whatever their own currently-leading bid(s) on other active auctions are
holding (#1029) — the same live-computed `heldElsewhere` shape
`POST /api/auctions/:id/bids` already uses for the identical "#629: a bid
holds what it needs until outbid or the auction closes" concept, applied
here so redeeming can't silently pull the rug out from under a bid the
builder believes is still winning. Never negative.

`POST` body — `amountCents` is optional; an empty `{}` body redeems the
full available balance:

```json
{ "amountCents": 2000 }
```

Checked in order: `400` if nothing is available at all, `400` if
`amountCents` exceeds the available balance, then the #615-style
tax-reporting-threshold gate — `403` if this account's combined gross
income for the current calendar year has already crossed
`TAX_REPORTING_THRESHOLD_CENTS` ($20,000, same constant #613/#615 use)
with no W-9/W-8BEN on file (see "Tax reporting" above). Unlike #615's own
gate, this doesn't compute a **partial** redeemable amount once close to
the line — `higglesBalanceCents` is one lifetime running total with no
per-earning-event pool to partially attribute a redemption against the
way #615's own per-purchase gross can, so this is a flat block once the
threshold is already crossed, not a partial cap. `503` if
`STRIPE_SECRET_KEY` isn't configured; `400` if Stripe onboarding
(`GET/POST .../stripe-account` above) isn't complete; `409` if the
balance changed between the request starting and the atomic debit (a
concurrent redemption already claimed some of it — safe to retry).

On success, moves the redeemed amount from the platform's own Stripe
balance into the builder's connected account (a `POST /v1/transfers`
call) and immediately triggers a real payout of it to their bank (a
`POST /v1/payouts` call against that connected account) — unlike a
seller's own sale proceeds, which land directly in their connected
account via `transfer_data` at checkout time, higgles were never sitting
in any per-builder Stripe balance to begin with, so the transfer step is
new here. Records a permanent `higgles_redemptions` row (amount, Stripe
transfer/payout ids) for reconciliation. Response:

```json
{ "redeemedCents": 2000, "stripePayoutId": "po_..." }
```

**`pendingRedemption` (#3077):** the `GET` response also carries
`pendingRedemption: { amountCents }` when the caller has a redemption whose
debit stands but whose payout has not completed (#3068 keeps the debit when
the transfer succeeded and the payout then failed), otherwise `null`. Such a
redemption leaves `availableCents` at 0, so this is what lets the UI offer
"Finish pending redemption" instead of showing a zero balance with no way
forward; a `POST` resumes it.

### Frontend wiring (#723)

`#624`/`#625` shipped this backend, but nothing in `src/main.js` ever
called it until #723 — the same "backend built, frontend never wired" gap
#710 found for avatar-equip. `renderRedeemHigglesField` (Build settings
tab, alongside Land Cap — a builder-account concern, not a landlet one)
shows the available balance, the same Stripe Custom-account onboarding
form `renderSellSettingsSection` already uses for sellers (duplicated
rather than shared, to avoid touching that already-working flow), and a
Redeem button once `availableCents > 0` — whatever `POST` actually
returns, #653's pause message included, is surfaced as-is rather than
special-cased in the UI.

#### Testing note

`worker/stripe-connect.test.js`'s "Higgles redemption (#625)" describe
block covers everything reachable without a real Stripe account (this
suite never configures `STRIPE_SECRET_KEY`, same as every other Stripe
test in this file): the `401`s, `availableCents` reflecting the real
balance, the nothing-available and over-balance `400`s, the tax-threshold
`403`, and the `503` once past validation — confirming the balance stays
untouched in every rejected case. The actual `transfers`/`payouts` Stripe
round trip and the atomic-claim race guard aren't covered by any
automated test in this repo, the same limitation "Real-money checkout"'s
own testing note already documents for Stripe-dependent code paths.
`e2e/redeem-higgles-settings.test.mjs` covers #723's frontend end to end
through the real UI (onboarding submission, balance display, and the
Redeem button surfacing #653's real pause message).

### `GET /api/sellers/me/payouts`
### `POST /api/sellers/me/payouts`

**#5160:** the `GET` answer also carries `payoutsNeededToCharge` (boolean): true when a priced product of this seller is "not on sale yet"

**#5272:** the `GET` answer also carries `heldWaiting` `{ count, cents, stopped }`: the sales made before payouts were set up whose share is still held for this seller (both 0 when nothing is held, always the case while `HELD_SALES_ENABLED` is off). `stopped` is true when nothing more can be held for them, a cap or the longest hold (below), so their priced products are "not on sale yet" until payout set-up is complete; the Payouts leaf then adds "and sell again. Your priced products are not on sale until you do." When the late Transfer pays them, the seller gets one notice ("Your payouts are set up, so $X from N sales made before is on its way to you.") per run that paid something.
for want of payouts, by the rule `onSaleCondition` applies to the catalog reads (the switch is on, the account is not an admin's, the payout
account is not complete). The price step reads it to say so beside the field.

Seller payout/cash-out (#454) — a real-money sale's proceeds
(`totalCents - commissionCents`) already land in the seller's own Stripe
Custom-account balance the instant it's charged, via the real-money
checkout's own `transfer_data` (see "Real-money checkout" below). This is
a policy-driven hold on top of that: higglehaven controls when the seller
is actually allowed to request payout of it, since a Custom account
doesn't get Stripe's own automatic payout scheduling.

Hold policy (owner-confirmed): a digital good (`metadata.digitalGoodDisclaimer`
set, or a product in the `avatar` or `animation` category: one rule,
`isDigitalGoodTemplate`, #4739, also the rule for not asking an address) pays out instantly, no hold at all — it's delivered the moment it's
bought, so there's no chargeback window where non-delivery is plausible. A
physical good holds until whichever comes first: the buyer confirms
delivery (see "Purchase delivery confirmation" below), or 7 days after the
seller marks it shipped (see "Mark purchase shipped" below) — a fallback
for exactly the case where confirmation never happens. A simulated
(higgles) purchase has no real Stripe balance at all and never appears
here.

**#2247**: a purchase mid-way through a partial refund (`refunded_at`
still `NULL`, `refunded_amount_cents > 0` — see `POST /api/auth/stripe-webhook`
above) still appears here, but its own contribution to `availableCents`/
`heldCents` is the proportionally-reduced share (`purchaseSellerShareCents`
in `worker/lib/seller-payouts-tax.js`), not the full pre-refund one — the
real Stripe balance backing it has already shrunk by the same fraction.

Both require a session (`401` otherwise) and act on the calling account's
own seller profile.

`GET` response — folds in the same fields `GET .../stripe-account` returns,
plus the payout-specific ones:

```json
{
  "configured": true,
  "connected": true,
  "status": "complete",
  "requirementsCurrentlyDue": [],
  "updatedAt": "2026-01-01T00:00:00.000Z",
  "availableCents": 4900,
  "heldCents": 9800,
  "holdDays": 7,
  "nextEligibleAt": "2026-01-08T00:00:00.000Z"
}
```

`availableCents` is what a `POST` here would currently try to cash out;
`heldCents` is everything else still on hold, and `holdDays` is how long after shipping a physical sale is held when
the buyer does not confirm delivery sooner (the Payouts leaf says so beside the held amount). `nextEligibleAt` is the
earliest a currently-held, already-shipped purchase becomes eligible via
the 7-day fallback (`null` if nothing held has shipped yet, or nothing is
held at all) — informational only, since a buyer confirming delivery
sooner can always unlock a purchase before this date.

`POST` triggers an actual Stripe payout for whatever's currently
available. Returns `503` if `STRIPE_SECRET_KEY` isn't configured, `400` if
Stripe onboarding isn't `complete` yet, and `400` if nothing is available
(either nothing eligible, or Stripe's own funds-availability delay hasn't
cleared it on their side yet — this endpoint never requests more than
Stripe's own reported available balance for the connected account, to
avoid a payout Stripe would reject outright). Marks every purchase whose
own share fit inside the actual payout amount as paid out; a purchase
whose amount didn't fit stays available for the next request.

If an earlier `POST` here already claimed a set of purchases and its
Stripe payout call succeeded, but the follow-up write recording that
payout's id never landed (#969), the next `POST` resumes that exact
claimed set instead — re-deriving the same idempotency key and re-calling
Stripe, which returns the already-issued payout rather than creating a new
one. This check runs first, ahead of every other check on this endpoint
(availability, tax-reporting gate, onboarding) — a resume only ever hits
its own `503` if `STRIPE_SECRET_KEY` isn't configured, never the ordinary
"nothing available" `400` a caller might otherwise expect, since a stuck
purchase is invisible to the normal availability computation.

**Tax-reporting gate (#615, sub-issue of #350):** once this account's
combined gross income for the calendar year — higgles commissions plus
real-money sales, the same combined total `GET /api/tax/summary` (#612)
reports and `noticeLevel` (#613) warns about — reaches the
`thresholdCents` reporting threshold with no W-9/W-8BEN on file (`POST
/api/tax/id-form`, #614), this endpoint blocks access to the *excess*
above that line rather than the whole balance: a payout is capped to
whatever headroom is still under the threshold (higgles earnings consume
that headroom first, since this gate itself never blocks a higgles
spend/withdrawal — see the next paragraph), and returns `403` once no
headroom is left, checked before the `STRIPE_SECRET_KEY`/onboarding
checks above so a caller already over the line gets this specific error
rather than an unrelated `503`/`400` masking it. Filing paperwork
removes the cap entirely, including retroactively over past-threshold
earnings already sitting unpaid.

This is a real-money-only gate for now — higgles spend/withdrawal isn't
gated here, even though both actions exist elsewhere in this codebase:
an auction win *does* atomically debit the winning bidder's own balance
(`#629`, see "Land acquisition auctions" → "Resolution" above), and
`#349`'s higgle-to-cash redemption *is* built (`#625`,
`GET/POST /api/builders/me/redeem` below) — currently paused via
`REDEMPTION_PAUSED_PENDING_PROVENANCE` (`#653`/`#836`) rather than
unbuilt. `#615`'s own scoping left extending this tax gate to cover
either of those as an explicit open question, not yet resolved.

```json
{
  "payoutCents": 4900,
  "purchaseCount": 1,
  "stripePayoutId": "po_..."
}
```

### `Server-Timing` for D1, on request (#3464)

Any request that sends `x-server-timing: 1` is answered with a `Server-Timing`
header of the form `d1;dur=<ms>;desc="<n> trips"`: how many D1 statements the
request ran (a batch counts once) and the summed time spent waiting on them
(statements run together add up to more than the request's own wall time). It
changes nothing else about the response, and a request without the header gets
no `Server-Timing` at all. `scripts/live-site.mjs --server-timing` sends it for
the same-origin API calls and reports medians per timed route.

### `GET /api/instances/:id/purchase-quote` (#3946)

What Buy would do for this signed-in, verified account, without doing it.
Runs the same checks as `POST /api/instances/:id/purchase` (not for sale, sold
out, suspended seller or lándlet owner, a seller without real payments for a
non-admin, a fleet account while payments are live) through one shared
function, so it refuses with the same status and code, and answers:

```json
{ "paysWithCard": true, "unitPriceCents": 5000, "stockQuantity": null }
```

`paysWithCard` is true exactly when the purchase would create a PaymentIntent.
It creates nothing, charges nothing and never calls Stripe. Rate-limited
separately from the purchase itself.

**`belowCardMinimum` (#5135).** The answer also says `"belowCardMinimum": true` when the buy is a card payment, the product has no shipping to add, and
its price is positive but under `CARD_MINIMUM_CENTS` (50, `shared/card-minimum.js`, Stripe's own minimum), so the client says so before opening the
payment sheet. `POST /api/instances/:id/purchase` refuses such a payment (and the cart's `POST` when its whole total is under the minimum) with `400`,
code `below_card_minimum` and `minimumCents`, before any PaymentIntent exists; nothing is charged. A free product (0) is not covered by this check.
With `SALES_TAX_ENABLED` on, what is compared with the minimum is the price plus the sales tax the buyer would be charged, when it can be worked
out from their saved default address (a 47-cent product with 5 cents of Washington tax is a 52-cent card payment, so it is not "too small"); a buyer
with no address on file is judged on the price alone, as the quote has no ZIP to work from. With the switch off there is no lookup and the answer is as before.

**`tabOffer` (#5135).** While `TAB_PURCHASES_ENABLED` is `true` (off today; with it off the key is never sent and the answer is as above), a
card-paid, no-shipping product priced 1 to 49 cents from a seller who has not turned tabs off (`sellers.accepts_tab`) also carries
`"tabOffer"`, read-only: `{ "action": "add", "hasCard": false, "tabCents": 0, "newTabCents": 30 }` (it would go on the tab, which would then owe
`newTabCents`), `{ "action": "charge", "hasCard": true, "tabCents": 40, "chargeCents": 50 }` (the tab plus this product reaches the minimum, so
it is one card payment of `chargeCents`) or `{ "action": "refuse", "hasCard": true, "reason": "tab_failed" | "tab_charging" | "invalid_tab" }`. A failed tab (its card refused) takes no new line (`tab_failed`) unless the product brings it to the card minimum, which is a `charge` that collects it again. Tabs and sales tax are separate switches and can be on together (until 2026-12 tabs were held off while `SALES_TAX_ENABLED` was on, because a tab order carried no tax line).

**Sales tax on a tab (#5135).** The tax is worked out when the product goes on the tab, by the rule of every digital good (`taxForPurchase`: the buyer's saved default address, else the `taxZip` sent with the Buy; outside Washington there is none), and kept on the line (`purchase_tab_lines.tax_cents`, `tax_rate_bps`, `tax_location_code`, migration 0295). The tab's `amount_cents` is what is owed in all, price plus tax, and the cap (49 cents while open) is on that whole figure; a line's `amount_cents` stays its price. The offer is planned on price plus tax and says `"taxCents"` (this product's tax, inside `newTabCents` or `chargeCents`) when there is any, or `"taxUnknown": true` when the quote could not work it out (no address on file, or the rate could not be had): the plan is then on the price alone and the Buy plans again. A product whose price plus tax reaches the card minimum with nothing owed gets no offer (a card takes it alone). At settlement each line's tax goes onto its cart order line as it was sold, never worked out again, so the order, its purchases, the receipt, the quarterly report and a refund read it as for any taxed cart line; the shares and the seller's transfer are on the price alone. A line sold while sales tax was off has no tax and settles with none.

**Held sales (#5272, leaf 2).** While `HELD_SALES_ENABLED` is `true` (off; the owner's yes), an ordinary buyer (not an admin) can buy a priced product from a real, non-admin seller whose payout set-up is not complete, and this quote, `POST /api/instances/:id/purchase` and the pay-ways route treat it as a card payment (`paysWithCard: true`) instead of refusing `403 seller_not_ready`. The PaymentIntent is a charge on the platform alone: no `application_fee_amount`, no `transfer_data`, metadata `held: 'true'`. At finalize (and in the orphaned-payment fallback) the order is written as always and, in the same batch, one `held_seller_shares` row (`purchase_id`, `seller_id`, `amount_cents` = total less commission, state `held`; `INSERT OR IGNORE`, so a redelivery writes nothing more). A seller whose held sales reach `HELD_CAP_SALES` (10) or whose held amount plus this sale's share passes `HELD_CAP_CENTS` ($300) is refused `403 held_cap_reached` before any PaymentIntent exists ("This seller has reached the most they can sell before setting up payouts."), and `GET /api/catalog` reads that seller's priced products as "not on sale yet" again (the #5160 rule, with the held sales that are not yet capped on sale). A tab purchase is never offered on a held sale, and a held sale is paid by card only (a bank payment is refused `400 bank_not_offered`, and pay-ways says the bank is not offered) until the held ledger also counts payments still on their way; its PaymentIntent uses the idempotency key with `:held` appended. The cart (`/api/basket/*`) does not carry held sales yet: such a line is not buyable there. Adding a product that would be sold as held (the switch is on, Stripe is configured, its seller has no complete payout account, the buyer is not an admin) answers `409` `held_not_in_cart` ("This product is bought on its own for now. Use Buy on the product.") and adds nothing; a line already in the cart when the switch goes on reads the same sentence in the quote (`status: "cannot_buy"`, `code: "held_not_in_cart"`) and the cart is not payable. With the switch off nothing changes. **The late Transfer (leaf 3).** When a seller's payout account becomes complete (the account webhook, the Payouts status re-read, and the ten-minute cron for anything still held) each sale still held for them is paid with one Stripe Transfer from the platform's available balance (`worker/lib/held-sales-transfer.js`): the amount is `purchaseSellerShareCents` of the order as it stands, to the seller's account, `transfer_group` `held-<purchase_id>`, idempotency key `held-transfer:<purchase_id>`, no `source_transaction`. A Transfer already in that group (Stripe forgets a key after a day) is reused rather than made again. The order is read first: a refunded order voids its row (`state voided`, nothing is sent), a part-refunded one is paid its share of what stands. On success the row is `transferred` (`transfer_id`) and the order's `stripe_transfer_id` is set; one sale failing does not stop the others and it is tried again on the next run. A seller closed or suspended is not paid (the rows stay held). It runs whether or not the switch is still on, because money owed is paid either way. Until its Transfer is made a held sale is not part of what the seller can pay out. Refunds and disputes AFTER the Transfer (reversing it), the admin view and the pending-bank count are later leaves. With the switch off, none of this runs.

**The longest hold (#5272).** The Worker variable `HELD_MAX_DAYS` is the longest a hold may last: a whole number of days from 1 to 9999 (`heldMaxDays`, `worker/lib/held-sales-state.js`). It is not in `wrangler.jsonc`: absent or empty, as it ships, a hold has no end by itself. Setting it is one line in `vars` and is the owner's, with the answer to the legal question on #5272. When it is set and a seller's oldest held sale is older than that many days, the same derived rule the caps use takes over (`heldStoppedSql`, `canTakeHeldSale`): the seller's priced products are "not on sale yet" again in every list a shopper or builder reads, a purchase is refused `403 held_cap_reached` before Stripe is asked for anything, and the reminders cron sends the seller one notice, once per run of held sales (`held_share_reminders.stopped_told_at`, migration 0300): "Your priced products are not on sale. $X from N sales has waited more than D days. Set up payouts to receive it and sell again." Nothing is stored about the seller: when they finish payout set-up the late Transfer pays them and they are on sale. Nothing is returned to a buyer by this rule; the action that does that is the owner's own tap (`admin-held-sales-return`, below).

### `GET /api/auth/admin-held-sales` (#5272)

The owner's list of money held for sellers who have not finished payout set-up, shown in the admin dashboard's Payouts panel under the safe-payout figures. Full admin only: it is sellers' money, so a look-only admin is refused `403` and the page says "Not shown to a look-only account." in its place. A plain GET, no writes, and it reads whether or not the switch is on (the table is empty while it is off).

`{ "heldSales": { "enabled", "capCents": 30000, "capSales": 10, "maxDays": null, "totals": { "sellers", "sales", "cents" }, "shown", "sellers": [{ "sellerId", "sellerName", "username", "payoutStatus", "heldCount", "heldCents", "oldestHeldAt", "oldestAgeDays", "atCap", "pastLongestHold", "orders": [{ "purchaseId", "productName", "shareCents", "paidCents", "heldAt" }] }] } }`

Each seller also carries `returnStarted` and `canReturn`: whether the owner's return action (below) has been pressed for them, and whether it would be accepted now, by the same rule that route applies. `enabled`, the two caps and `maxDays` are the rules as the server has them (`maxDays` null when no longest hold is set). `sellers` is every seller with a share in state `held`, the oldest held sale first; `sellerName` and `payoutStatus` are null when the seller profile is gone (what is held for it stays on record). `orders` are that seller's held sales, oldest first: `shareCents` is the seller's part, `paidCents` what the buyer paid on the order with its sales tax (null when the order row is gone). No buyer and no email is in it. Built for today's size: up to 100 sellers (`shown`; `totals.sellers` says when there are more), each with at most ten orders by the cap; past that it needs paging.

### `GET` and `POST /api/auth/admin-held-sales-return` (#5272)

The owner's own tap that returns buyers' money for the sales held for one seller who never finished payout set-up ("Money that goes back to people after a wrong is sent by the owner's own tap, with the count and the total shown first; it is never automatic"). Full admin only on both methods; a look-only admin is refused `403`. The same shape as `refund-buyers` on a counterfeit flag and `refund-open-orders` on a suspended seller, whose batch of refunds it shares.

It is accepted only when a longest hold is set (`HELD_MAX_DAYS`) and that seller's oldest held sale has passed it, or when a return has already been started for that seller (so a second press can finish a batch). Otherwise `409` with the reason: "No longest hold is set, so nothing held is returned to buyers.", "This seller's oldest held sale has not passed the longest hold of N days.", "Nothing is held for this seller.", or, for a seller whose payout set-up is complete, "This seller has finished payout set-up, so what is held is being sent to them." With the setting empty, as it ships, it never does anything.

`GET ?sellerId=…` answers `{ "heldReturn": { "sellerId", "sellerName", "maxDays", "refundCount", "refundCents", "orderTotalCents", "notRefundableCount", "notRefundableCents" } }`: how many of the seller's held orders would be refunded and how much goes back. `refundCents` is what every refund sends: 99% of each order's price and shipping (#651) and all of its sales tax; a card payment's share of the card companies' charge is not in it. An order already refunded in part is left alone and counted in `notRefundable*`.

`POST { sellerId, expectedCount, expectedRefundCents }` names the count and the total that were confirmed; `409` if they have moved, `400` if they are missing. It records the seller in `held_returned_sellers` (migration 0301), then refunds a bounded batch (eight a press): each order goes through `finalizeRefundReversal`, which refunds the buyer from the platform's own charge and voids the held share in the same step, so the late Transfer never goes, and `clawBackPurchaseCommission`, which takes back the commission and the builder's share and tells the buyer ("It was refunded because the seller did not set up payouts in time.") and the seller ("Your sale of "X" was refunded to the buyer because payouts were not set up in time, so $9.80 is no longer waiting for you."). It answers `{ refunded, refundedCents, failed, firstError, heldReturn }` (`heldReturn` is the plan that is left) and writes one admin-log row, `held_sales_returned`.

While a seller is in `held_returned_sellers` nothing more is sold as held for them: `sellerIsHeldEligible` is false and `heldStoppedSql` is true, so their priced products are "not on sale yet" and a purchase is refused `403 seller_not_ready`, until their payout set-up is complete. Rate limit: 20 presses per admin per window.

**Refunding a held sale (leaf 4).** A held sale's charge is the platform's own, so its refund sends the buyer's money back from the charge with no `reverse_transfer`. A share still held is voided; one the late Transfer already sent is pulled back by a reversal of the seller's part (price less commission), found by the stored id or by the `held-<purchase_id>` transfer group. A dispute that is later won (`charge.dispute.funds_reinstated`) puts a voided share back to held, so the seller is still paid for the sale. A held sale is card only, so the returned-bank path never meets one; a card dispute costs the platform as it does for any other sale and takes nothing back from a share that was sent. The counterfeit refund path is not yet changed for held sales (still listed on #5272).

**My purchases shows the tab (#5135).** `GET /api/purchases/mine` (first page only, in the same D1 round trip as the orders) carries
`"tab"` when the account has a tab still owed, in state `open`, `charging` or `failed`:
`{ "state": "open", "owedCents": 43, "minimumCents": 50, "lines": [{ "productName", "sellerName", "priceCents", "taxCents", "createdAt" }] }`,
lines oldest first. `owedCents` is the tab's own figure (each line's price plus its sales tax). A product bought on a tab is not an order
until the tab is collected, so this is where its buyer sees what they owe; a settled tab's lines are ordinary orders and a written-off tab
is owed nothing, so neither is sent. It does not read the switch: a tab that exists is shown. The page draws it above the orders as
"On your tab · $0.43", one line a product, and one sentence saying when the card is charged (`shared/tab-copy.js`, `tabOwedNote`): when
the tab reaches the minimum or when a cart is next paid by card, the two moments the agreement a shopper ticks also names.

**The cart carries the tab (#5135).** With tabs on, `POST /api/basket/checkout` paid by card adds the shopper's tab (state `open` or `failed`, every line with its snapshot) to the order as extra lines, so one payment pays the cart and the tab; the response then carries `tabCents` (the part of `totalCents` that is the tab) and `GET /api/basket/pay-ways` reports it in `card.tabCents`. `tabCents` is what the tab owes in all, the sales tax its lines were sold with included, and the response's `taxCents` is the cart's own lines' tax only, so the two never count the same cents twice. The tab goes `charging` with `charge_mode: interactive` on that order; the same sheet reopened is matched (the tab is never carried twice), a sheet that is closed unpaid sends the tab back to `open`, and the cron never confirms an interactive order with the saved card. A bank payment never carries a tab. A cart that reaches 50 cents only with the tab is allowed.

`POST /api/basket/checkout/cancel { basketOrderId }` (behind the cart switch): the shopper closed the sheet of a cart payment that carries their tab. For an order of the caller's own that is `pending` and holds a tab (`charge_mode: interactive`), it cancels the PaymentIntent at Stripe, closes the order and sends the tab back to `open`: `{ cancelled: true }`. A payment that already succeeded is finalized instead (`{ cancelled: false, paid: true }`), one still `processing` is left alone, and anything else (another shopper's order, an order with no tab, one already closed) answers `{ cancelled: false }` and changes nothing. A refused Stripe cancel is re-read before anything is closed, and an unanswered cancel is left to the pending-order sweep, which frees the tab the same way.
`hasCard` is whether a card the shopper agreed to is saved. Nothing is written or charged by the quote.

**Buy on a tab (#5135): `POST /api/instances/:id/purchase` with `"payOnTab": true`.** `404` while `TAB_PURCHASES_ENABLED` is off. The offer above is advisory: the route
recomputes it. For a plain `add` with a saved, agreed card it answers `201 { "tab": { "onTab": true, "tabId", "tabCents", "productName" } }` (`200` with the same body for a
retry of the same line) and has written exactly two things: a `purchase_tab_lines` row (with the snapshot a real purchase will need) and, for an avatar or animation, the ownership
row with a NULL `purchase_id`. It writes no `purchases` row, makes no Stripe call, credits no one and pays no one: the sale does not exist until the tab settles (a later slice).
With sales tax, the answer's `tab` also says `"taxCents"` (the part of what this product put on the tab, or of the charge, that is its tax) when there is any, and the Buy refuses before anything is written when the tax cannot be worked out: `400 tax_zip_needed` (send `taxZip`), `400 tax_zip_invalid`, `503 tax_unavailable`, the same three as any purchase. A product that cannot go on a tab at all is told so first, without being asked for a ZIP.
Refusals, each with nothing written and the player copy in `src/errorCopy.js`: `400 tab_not_available` (not an avatar or an animation, a stocked product, or a seller who turned tabs off; with `"reason": "card_can_take_it"` when the product's price plus its sales tax reaches the card minimum by itself, so the ordinary card purchase is the way to buy it),
`409 tab_needs_card` (no saved card, or none agreed to), `409 tab_busy` with `reason` (`tab_failed`, `tab_charging`, `invalid_tab`, `tab_full_or_busy`, `no_lines`),
and the usual `409 already_owned`. The tab line's key is the buyer and the product (never a client key), so two Buys at once put one line on the tab. When the tab plus the product reaches the card minimum (the offer's `charge` action) the route collects the whole tab and the product in one off-session payment on the saved card (worker/lib/tab-charge.js) and answers `201 { "tab": { "onTab": false, "charged": true, "productName" } }`; every line becomes a real purchase through the cart finalize. A card that refuses answers `402 tab_card_declined` with nothing bought; the tab is then `failed` (owed, and blocking new lines) with its lines kept. A request of ours that Stripe itself rejects (an error typed anything but `card_error`, a 400 or 404) is not the card: it answers `503 tab_payment_unavailable` with nothing bought and nothing charged, the tab stays as it was (a failed tab stays failed, an open one stays open, and the retry slot is given back), and the owner's admin log gets a `tab_charge_rejected_by_provider` row with Stripe's status, error type and code.

**A removed product comes off tabs (#5638).** When an admin approves a counterfeit flag (`POST /catalog/:id/flags/resolve { action: "approve" }`), every line of that
listing (and of its sibling listings, when the product is shared) on a tab that is `open` or `failed` is taken off by `dropTemplatesFromTabs`
(worker/lib/tab-remove.js): the tab owes the line's price and tax less, the line is deleted, the early ownership grant made for it is removed unless a real
purchase of the same product stands behind it, and a tab left owing nothing is closed (`written_off`, 0 cents) so the account can open one again. A `charging`
tab is left alone: its lines are becoming an order, which "Refund buyers" covers. No money moves. The shopper gets one notice ("... was taken off your tab
because the listing was removed after a confirmed report. You were not charged for it, ...") and the admin log one `tab_lines_removed` row
(`{ templateIds, lines, cents, tabsClosed }`). It does not look at `TAB_PURCHASES_ENABLED`: a line that exists is taken off whether or not new ones can be made.

**`?priceForMe=1` (#4958, the product card's price).** Asked this way the answer also carries `"shippingIncluded": { "totalCents": 2500 }`
when, and only when, the buy would be a card payment (`paysWithCard`; the no-card purchase records the goods price alone), `SHIPPING_COSTS_ENABLED`
is on, the product is shipped (not a digital good), the signed-in buyer has a saved address the product is sent to, and that destination has a
cost. The address is the one the Buy form starts on, from one shared choice (`shared/saved-address-choice.js`): the default if the product is
sent to its country, otherwise the first saved address it is sent to (default first, then oldest first). `totalCents` is
`computePurchaseAmounts(...).listedCents` (the price in the world, before any sales tax) for that address's country and postal code, the same function the card checkout charges with, so
the card, the payment sheet and the order carry one figure for the same address; the sheet's own price is for the address the buyer sends at
Buy, which is that starting one unless they pick another. Anything else (the switch off, a no-card buy, no saved address that fits, a digital
good, a country with no cost) leaves `shippingIncluded` out and the card shows the goods price. The answer never carries the address or any
field of it. It has its own rate limit (`purchase-price`, 120 per window; Buy's own quote keeps its 30), so looking at products does not use up
the allowance of Buy's own quote.

`POST /api/instances/:id/purchase` also takes an optional integer `expectedUnitPriceCents` (#4456): the price the
shopper saw. If the template's live `price_cents` is different, the purchase is refused with `409`, code
`price_changed` and `unitPriceCents` (the live price) before any PaymentIntent is created or any row is written
("The price changed to $7.00. You were not charged..."). The Shop client sends it, and compares the quote's
`unitPriceCents` to the price on the card before opening the payment sheet.

### Payment errors a buyer reads (#4459)

The provider's own error text never reaches a buyer. When creating the payment fails, `POST /api/instances/:id/purchase`
answers with the code `payment_not_started` (nothing was charged); when `POST /api/purchases/finalize` cannot look the
payment up, `payment_unconfirmed` (the card may have been charged; the order appears in My purchases once the payment
webhook records it). The status keeps the provider's class (400, or 502 for a provider outage), the English `error` is a
log sentence, and `src/errorCopy.js` holds what the buyer reads.

### Mark purchase shipped

`POST /api/purchases/:purchaseId/mark-shipped`

Seller-initiated (there's no shipping-carrier integration to detect this
automatically) — starts the 7-day payout-hold fallback clock described
above. Requires a session logged in as this purchase's own seller — or,
if that seller's account has since been deleted (`seller_id` null or
dangling), an admin session instead (same fallback "Refunds" below
documents, and the same `sellerExists` dangling-id check). Returns `400`
if the purchase isn't real-money
(`paymentIntentId` unset), is a digital good (nothing to ship), is
already marked shipped, or has been refunded. On success, notifies the
purchase's buyer (`purchases.buyer_builder_id`) that it has shipped — same
best-effort notification convention as every other transactional event in
this app (#1288), skipped silently if there's no `buyer_builder_id` (a
pre-#1112 purchase, or a buyer who has since self-deleted). Rate-limited to
20 calls per 15 minutes, bucketed by the acting seller's or admin's own
user id (see "Rate limiting" above).

```json
{ "purchase": { "purchaseId": "...", "shippedAt": "2026-01-01T00:00:00.000Z", "...": "..." } }
```

**Carrier and tracking number (#4600, shipping 3/8).** The body is optional JSON `{ "carrier": "Royal Mail",
"trackingNumber": "RM123456789GB" }`; both fields are optional free text, trimmed, `carrier` at most 40 characters
and `trackingNumber` at most 64, with control characters and non-text values refused (`400`); an empty string leaves
one unset. They are stored in `purchases.shipping_carrier` / `tracking_number` (migration 0245) and returned as
`shippingCarrier` / `trackingNumber` (null when not given) by exactly four reads: this route's own response, the
seller's `GET /api/purchases?mine=seller` and `GET /api/purchases?templateId=`, the buyer's `GET /api/purchases/mine`,
and the buyer's account export. They are deliberately not part of the purchase shape the lándlet host's
`GET /api/purchases?builderId=` returns. `PATCH /api/purchases/:purchaseId/tracking` with the same body corrects them
afterwards: the order's own seller (or the admin fallback above, logged as `tracking_override`), `409` before the order
is marked shipped, `400` once refunded, same rate limit as Mark shipped; it sends no second notice.

**Where to send it (#4600, shipping 3/8).** The same two seller reads, `GET /api/purchases?mine=seller` and
`GET /api/purchases?templateId=`, carry each sale's `shippingAddress`: the order's own copy of the address the buyer gave
at checkout (`{ name, line1, line2, city, region, postalCode, country }`), or `null` for a digital good or an order made
before addresses were asked for. Like the carrier and tracking number it is deliberately not part of the shape the host's
`GET /api/purchases?builderId=` returns, because the host of an instance is not the seller of the order. The sale row
shows it as plain selectable text, "Ship to ...", and not once the order is refunded.

**A dispute on the order (#4651, disputes 3/3).** The same two seller reads carry each sale's `dispute`: the newest of
its `purchase_disputes` rows (#4648) as `{ disputeId, reason, amountCents, evidenceDueBy, outcome, evidenceSent,
openedAt }` (`reason` is Stripe's reason code or `null`, `evidenceDueBy` an ISO time or `null`, `outcome` `open` or
`won`, `evidenceSent` a boolean), or `null` for an order that was never disputed. Nothing internal reaches the seller
(no evidence error text) and, like the tracking number, it is not part of the shape the host's
`GET /api/purchases?builderId=` returns. The sale row shows it as one selectable sentence, "Disputed: ...", with the
due date. When a dispute opens (`charge.dispute.funds_withdrawn`) the seller's notice says what it is and when
evidence is due ("A dispute was opened over a sale of ..., so $X is held back from your earnings while it is decided.
Evidence is due Dec 3, 2026. Open Orders to see it.") in place of the generic "refunded or disputed" sentence; a tap
opens Orders. A refund keeps the generic sentence.

### Purchase delivery confirmation

`POST /api/purchases/confirm-delivery`

Unauthenticated on purpose — not because there's no buyer identity to
check against (every purchase does carry a real `buyerBuilderId` FK,
captured from the session at purchase time post-N44; see "Simulated
purchases" below), but for emailed-link convenience: a buyer following a
delivery-confirmation link from their inbox shouldn't have to re-log in
first. A real-money physical purchase gets an unguessable token the
instant it's finalized; only its SHA-256 hash is ever stored (same
discipline as password-reset tokens), and the raw token is handed to the
buyer exactly once, in their own checkout's finalize response (see
"Real-money checkout" below) — there's no way to retrieve it again later,
by design, so losing it just means the purchase falls back to the 7-day
post-shipping hold instead of an early release.

```json
{ "token": "..." }
```

Response: `{ "confirmed": true }`. Idempotent — confirming an
already-confirmed purchase (a second visit to the same link) is a no-op,
not an error. Returns `400` if the token doesn't match any purchase, or if
the purchase has been refunded. On the first confirmation (not a repeat
visit), notifies the seller that delivery was confirmed and their payout
was released early — same best-effort notification convention as every
other transactional event in this app (#1289), skipped if the seller has
since self-deleted. Rate-limited to 20 calls per 15 minutes, bucketed by
client IP since this endpoint is unauthenticated (see "Rate limiting"
above).

## Catalog templates

Catalog templates describe product-like placeholders that can be placed into a
landlet. They are not production commerce listings yet.

### Catalog template object

```json
{
  "templateId": "placeholder-chair",
  "name": "Placeholder chair",
  "category": "placeholder",
  "subcategory": "furniture",
  "color": "#3366cc",
  "dimensions": {
    "width": 0.7,
    "depth": 0.7,
    "height": 1.0
  },
  "priceCents": null,
  "sellerId": "dev-seller",
  "modelUrl": null,
  "imageUrl": null,
  "imageEmbedding": null,
  "metadata": {
    "placeholder": true
  },
  "isTestModel": false,
  "stockQuantity": null,
  "productId": "placeholder-chair",
  "createdAt": "2026-07-29T07:30:06.519Z",
  "updatedAt": "2026-07-29T07:30:06.519Z"
}
```

`productId` (#2745/#2746/#2748) identifies the shared `products` row this
listing is backed by — usable as `POST /api/catalog/listings`'s own
`productId` field to attach a second seller's own listing to the same
product. See that endpoint's own "`productId` on every catalog template
response" note below for why it's non-null for every template from here
on.

`imageUrl` and `imageEmbedding` are `null` until set via `POST
/api/catalog/:templateId/thumbnail` below — every other endpoint on this
object (create, update, batch) leaves them untouched.

`stockQuantity` (#1948) is `null` by default, meaning unlimited stock — the
unchanged behavior for every template unless a seller opts in. A set value
is remaining stock (1 = one-of-a-kind), not a fixed "original quantity": it
decrements by the purchased quantity each time a purchase for this template
is finalized (see `POST /api/instances/:instanceId/purchase` below), and a
`PATCH`/`PUT` that sets it directly overwrites whatever remained, the same
as any other seller-settable field. Unlike `isTestModel`, it **is** an
ordinary, freely seller-settable value through `POST`/`PUT`/`PATCH
/api/catalog` and its batch siblings. Once it reaches `0`, further purchases
of this template are rejected (`400`) and every `placed_instances` row
referencing it is removed — see "Sold-out templates" under the purchase
endpoint below.

`isTestModel` (#1946) marks a downloaded/demo model that isn't a real
for-sale product — a different concept than `category: "placeholder"`
above (that one only means "no real category was ever set"; it's an
ordinary, freely seller-settable value). `isTestModel` is never settable
through `POST`/`PUT`/`PATCH /api/catalog` or its batch siblings — like
`users.is_admin`, it has no ordinary self-service write path. Every
pre-existing row as of migration `0126` was backfilled to `true`; any row
created afterward defaults to `false`. It does **not** affect `GET
/api/catalog`'s own visibility — see that endpoint's own note on why an
attempt to hide these rows there was tried and reverted — only
purchasability (see `POST /api/instances/:instanceId/purchase` below).

### `GET /api/catalog`

Lists catalog templates in stable name order. Results are cursor-paginated to
keep product discovery reads bounded as the catalog grows.

Optional query parameters:

- `category`: filters templates by category, case-insensitively (#2006).
- `subcategory`: filters templates by subcategory, case-insensitively (#2006),
  independently or in combination with `category`.
- `sellerId`: filters templates by exact (case-sensitive) seller ID and can be
  combined with the category, subcategory, and name-search filters — unlike
  `category`/`subcategory`/`color`, this is a machine-generated opaque id, not
  user-typed free text, so case-sensitivity here is intentional.
- `color`: filters templates by the stored color string, case-insensitively
  (#2006).
- `minPriceCents` / `maxPriceCents`: inclusive non-negative integer price bounds.
  Templates without a price are excluded whenever either bound is present.
- `minWidthM` / `maxWidthM`, `minDepthM` / `maxDepthM`, and `minHeightM` /
  `maxHeightM`: inclusive positive dimension bounds in meters, usable together
  to find products within a required size envelope.
- `q`: case-insensitive literal substring search on template names, limited to
  100 characters. SQL wildcard characters in the query are treated literally.
- `sort`: `name` (default), `price-asc`, or `price-desc`. Price sorting excludes
  templates without a price and uses template ID as the stable tie-breaker.
  The `name` sort is case-insensitive (#1015), matching the `q` search
  filter's own case-insensitive matching on this same column.
- `limit`: page size from 1 to 100; defaults to 100.
- `cursor`: opaque `nextCursor` value from the preceding page.

The response includes `nextCursor`, which is `null` after the final page. Keep
the same filters and `sort` mode while following a cursor; cursors are specific
to their sort mode.

The first page (no `cursor`) also includes `totalCount`, how many templates
matched the filters at that moment (#1757). The keyset cursor sorts on `name`
(or `priceCents`), which a template's own seller can edit between two page
requests, so a row renamed from after the cursor to before it can be skipped
by that one fetch. `fetchCatalog` in `src/api.js` compares what it collected
against `totalCount` and, when short, re-runs the pass (at most three passes,
merging by `templateId`), so the gap is filled without any change to the sort
or the UI. Any other caller paging this endpoint should do the same; a
residual miss is possible only if the catalog keeps changing across all
passes, and the next load picks it up.

A row with `isTestModel: true` (#1946) is listed here exactly like any
other row — this endpoint does not filter by it. An earlier version of
this endpoint hid those rows from a non-admin caller, but that broke
ordinary (non-admin) Build mode's own "Add Item" picker (which fetches
this same endpoint via `fetchCatalog()`, with no separate code path):
every pre-existing template — including core, non-commerce feature
fixtures like the community-sign/calendar-event/flooring/basic-furniture
templates, none of which were ever real for-sale products — got
backfilled to `isTestModel: true`, so every ordinary builder lost access
to them in Build mode. There is no separate real shopper-facing
marketplace browse surface to filter instead (Shop mode walks
`placed_instances`, it never lists `catalog_templates` directly), so
`isTestModel` is purchasability-only for now — see `POST
/api/instances/:instanceId/purchase` below.

Response:

```json
{
  "templates": [
    {
      "templateId": "placeholder-chair",
      "name": "Placeholder chair",
      "category": "placeholder",
      "subcategory": "furniture",
      "color": "#3366cc",
      "dimensions": {
        "width": 0.7,
        "depth": 0.7,
        "height": 1.0
      },
      "priceCents": null,
      "sellerId": "dev-seller",
      "modelUrl": null,
      "imageUrl": null,
      "imageEmbedding": null,
      "metadata": {
        "placeholder": true
      },
      "createdAt": "2026-07-29T07:30:06.519Z",
      "updatedAt": "2026-07-29T07:30:06.519Z"
    }
  ],
  "nextCursor": null
}
```

**Not on sale yet (#5160).** While `PAYOUTS_REQUIRED_TO_CHARGE` is on, a priced product (price above 0) whose seller has no
complete payout account (and is not an admin) is left out of this list, for everyone but its own seller. The seller's own copy of
the list still holds it, with `notOnSale: true` on the template, so My products can say so and Build's picker does not offer it.
Free products, products with no seller and an admin seller's products are never left out. It returns by itself the moment the
seller's payout account is complete; nothing is deleted or repriced. The same rule leaves a placed copy of such a product out of
`GET /api/landlets/:id/live` and `GET /api/far-placements` (the tile lags by its cache time), so a shopper never sees one; the
builder's own draft and versions keep it. A signed-in builder's first page of the catalog list also carries, flagged
`notOnSale: true`, each not-on-sale product they have placed on their own lándlets (counted in `totalCount`), so Build draws it
where it stands as a grey see-through ghost; Shop never draws a `notOnSale` product.

### `GET /api/catalog/:templateId`

Fetches one catalog template. No `isTestModel` visibility rule here
either, matching the list endpoint above.

### `POST /api/catalog/batch`
### `PUT /api/catalog/batch`
### `DELETE /api/catalog/batch`

Atomically creates between 1 and 100 catalog templates. The request body wraps
normal catalog-create objects under `templates`. Every template and uploaded
model reference is validated before the D1 batch runs; duplicate IDs within the
request return `400`, while any database conflict returns `409` and rolls back
the entire batch. Responses return persisted templates in request order. `POST`
is create-only and returns `201`. `PUT` atomically replaces existing IDs and
creates missing IDs, returning `200`; it supports idempotently synchronizing a
bounded catalog batch. Both modes avoid one D1 request per product. Any
template in the batch that has (or already has, for a `PUT` that touches an
existing row) a non-null `sellerId` requires a session logged in as that
seller — `403` if any one of them isn't yours. A `PUT` that changes an
existing template's dimensions triggers `notifyBuildersOfDimensionChange`
per template (see "Notifications" above), the same as the single-item
`PATCH /api/catalog/:templateId` — a seller batch-resizing several products
at once still warns every builder hosting a placed instance of one of them.
`PUT` is therefore rate-limited the same way that single-item sibling is
(#1416): `429` past 20 `PUT`s per 15 minutes, keyed per-seller when
session-authenticated or per-client-IP otherwise — protecting the same
notification fan-out, just batched. `POST`/`DELETE` have no such fan-out and
stay unthrottled. Same `priceCents`-required rule as the single-item
`POST /api/catalog` below (#1601, carried over to this batch path by #2242):
any template in the batch with no pre-existing row and a non-null `sellerId`
must also set a non-null `priceCents`, or the whole batch is rejected with
`400`.

`DELETE` accepts 1–100 unique IDs under `templateIds`. Every ID is preflighted
before deletion; a missing ID returns `404`, and a foreign-key conflict returns
`409` with the entire D1 batch rolled back. Every template being deleted that
has a non-null `sellerId` requires a session logged in as that seller (`403`
otherwise). Success returns `deletedTemplateIds` in request order (every id
that left the seller's list) and `delistedTemplateIds`, the subset that was
delisted rather than deleted because shoppers own it (#3279, see the single-item
`DELETE` below). An id that is already delisted reads as missing (`404`).

### Selling needs payouts only to be on sale (#5160)

A seller may add and price products at any time: no save route (`POST /api/catalog`, the batch `POST`/`PUT`, `POST /api/catalog/listings`,
`PATCH /api/catalog/:templateId`) refuses a price. A priced product whose seller's payout account is not `complete` (an admin seller is
exempt, and so are free and seller-less products) is "not on sale yet", derived from the seller's payout status on every read, so it goes on
sale by itself the moment the account is complete: it is left out of `GET /api/catalog` for everyone but its own seller (whose copy carries
`notOnSale: true`; a builder's own placed copies come back flagged the same way, drawn as a ghost in Build), left out of
`GET /api/landlets/:id/live` and `GET /api/far-placements`, and cannot be bought. The earlier rule that refused the save (`403`
`payouts_required_to_charge`) is gone, replaced by this one (owner, 2026-12-08, revised that evening). On unless the Worker variable
`PAYOUTS_REQUIRED_TO_CHARGE` is the string `false`, which the vitest bindings and `e2e/run-all.mjs` set for the fixtures that price
products for unpaid sellers.

### `POST /api/catalog`

**Seller-less products (#4287).** A create with no `sellerId` (a system or placeholder product) needs an **admin session** on a
deployed Worker (`401` with no session, `403` otherwise). It stays open without one only on a local or test Worker (vitest, or
`wrangler dev` with a local `APP_BASE_URL` such as `http://127.0.0.1:8787`), where the fixtures seed them; an unset
`APP_BASE_URL` counts as deployed. Whatever the caller, seller-less creation is limited per address (120 per 15 minutes) and a
batch carries at most 50 of them.

The same rule covers `POST /api/builders` and `POST /api/sellers` (bare, unlinked profile rows with a caller-chosen id and no client
caller; signup provisions the real ones): an admin session on a deployed Worker, open only on a local or test Worker.


Creates a catalog template. `templateId` is optional; if omitted, the Worker
generates one. If `sellerId` is set, requires a session logged in as that
seller (`403` otherwise) — a template with no `sellerId` stays open to
unauthenticated creation (a system/placeholder template with no seller to
attribute it to).

Request body:

```json
{
  "templateId": "placeholder-stool",
  "name": "Placeholder stool",
  "category": "placeholder",
  "subcategory": "furniture",
  "color": "#aa8844",
  "dimensions": {
    "width": 0.5,
    "depth": 0.5,
    "height": 0.6
  },
  "priceCents": null,
  "sellerId": "dev-seller",
  "modelUrl": null,
  "metadata": {
    "placeholder": true
  }
}
```

Required fields:

- `name`
- `color`
- `dimensions.width`
- `dimensions.depth`
- `dimensions.height`

All dimensions must be numbers from 0.001 to 1,000 (metres): outside that range the answer is `400` with
`The <width|depth|height> must be at least 1 mm.` or `... can be at most 1,000 m.` (one definition,
`shared/model-limits.js`, also read by the Confirm dimensions step and the resize panel; create, resize and copy all
go through it, #4702). `priceCents`, when present,
must be a non-negative integer no greater than 100,000,000 (i.e. $1,000,000) —
same cap `startingBidCents` and a bid's `amountCents` share, ruling out a
value large enough to lose precision past `Number.isSafeInteger` once
persisted, or to mint an outsized `higgles_balance_cents` credit through a
self-purchase or auction win. `priceCents` is conditionally required (#1601):
omitting it (or passing `null`) is a `400` whenever `sellerId` is also set on
a genuinely new template (no pre-existing row with that `templateId`) — a
free digital product must set `priceCents: 0` explicitly, since a real
seller listing can't be silently priceless. A template with no `sellerId`
(a system/placeholder template) is unaffected, and the PATCH/PUT sibling
below still allows clearing an existing listing's price back to `null`.
`name`, `category`, `subcategory`, and `color`
are each capped at 100 characters, same as `label` elsewhere in this API.
`stockQuantity` (#1948), when present, must be a non-negative integer no
greater than 1,000,000 (one definition, `worker/stockLimit.js`, which the Sell
screens read too, #4343; a refusal is `400` with the person-facing sentence
"Stock must be a whole number from 0 to 1,000,000, or left blank."); omit it
(or pass `null`) for the default unlimited behavior — see "Catalog template object" above and "Sold-out templates"
below "Commission math".

Deliberately **not** rate-limited (#362 flagged the gap, same as
builders/sellers below, but an IP-keyed limit isn't safe to add here at
any size a real automated flood would actually need to trip on):
unauthenticated catalog creation is this app's own primary way of seeding
ordinary system/placeholder products, and legitimately happens dozens of
times over in normal operation — the same "bootstrapping trap" shape of
problem "Land cap" below documents for why a hard block there got
reverted.

`modelUrl`, when present, must start with `/uploads/` (a real reference
returned by `POST /api/models`) — `400` otherwise. Found via backlog audit
(#375): every placed instance's `modelUrl` is fetched directly by the
browser of anyone who loads that lándlet (`src/main.js`'s model loader), so
an unvalidated arbitrary external URL here let any seller turn every
visitor's browser into an unwitting requester of a URL of their choosing.
Omit the field entirely (or pass `null`) for a plain colored-box template.

### Model tiers (#3414, part of #3412)

A template, and the shared product behind it, can name two simpler versions of
its own model: `modelMidUrl` (about a tenth of the triangles, for middle
distance) and `modelFarUrl` (a few dozen to about two hundred triangles, one
mesh, colour baked into vertex colours, for the horizon). Both are ordinary
`/uploads/models/<hash>.glb` keys from `POST /api/models` (sent as `?tier=mid`
or `?tier=far`, see "Rate limiting"), both are optional, and a response carries
`null` for one that was never generated: the upload wizard generates them in
the seller's browser after the model is reduced, folded into that same step, and
if generation fails the upload and the product still succeed with no tiers. The
viewer falls back to the full model for a missing tier. Every product that
predates this has `null` until it is backfilled.

Validation mirrors `modelUrl`: each must start with `/uploads/`, reference an
existing object under `models/` in the shared bucket (`400` otherwise), and
needs a `modelUrl` to be a reduction of (`400` otherwise). A tier that is not
smaller than the full model is rejected with `400`, since a reduction that is no
smaller is dead weight. They are accepted on `POST /api/catalog`, `PUT /api/catalog/batch` and
`PUT`/`PATCH /api/catalog/:id`; "Sell this too"
(`POST /api/catalog/listings`) copies them from the product (dropping one that
has since disappeared), and the Duplicate button sends the source product's.

The tier objects are protected from the orphan sweep exactly like a full model:
an object named by any template's or product's `model_mid_url`/`model_far_url`
is referenced and is neither swept nor deletable through `DELETE /uploads/:key`.

### Product photos: `/api/catalog/:templateId/photos` (#5286)

A seller's own photos of a product, kept so a shopper can tell a flaw in a generated model from a real defect. Slice 1 is the
server only; the seller's step, the card and Build's catalog follow.

- `GET` lists `{ photos: [{ photoId, imageUrl, position }] }` in the seller's order. Same visibility as the product itself:
  a product the viewer cannot see answers `404`: a delisted product, a suspended seller's product (until the suspension is lifted), a
  permanently closed seller's product, and a priced product not yet on sale (the same rules as the catalog list). The files are stored under an
  unguessable hash, so this list is the only way to find them.
- `POST` `{ imageDataUrl }` adds one (`201`, `{ photo }`). Seller of the product only (`403` otherwise). A JPEG, PNG or WebP
  data URL whose real signature matches its type (`400`), at most 600 KB (`413`), at most 8 per product (`409`, "A product
  can have at most 8 photos. Remove one to add another."). Stored content-addressed at `photos/<sha256>.<ext>` in the models
  bucket and served by `GET /uploads/:key`; counts against the same storage budget as every other upload; rate limited per seller.
- `DELETE /:photoId` removes one (seller only). The stored image stays in the bucket because another product's photo may be the same bytes.
- `PUT` `{ order: [photoId, ...] }` sets the order; every current photo exactly once (`400` otherwise). Seller only.

Deleting a product outright deletes its photos with it (`ON DELETE CASCADE`).

### `POST /api/catalog/listings`

Shared-products (#2745, #2747): lets a seller attach their own listing
(price, stock) to a product someone *else* originally uploaded, without a
model-upload step — the counterpart to `POST /api/catalog` above, which
always creates a brand-new product plus its first listing in one row.
Requires a session logged in as a seller (`requireSessionSeller` —
`401` if not logged in at all, `403` if logged in but not yet age/
payment-verified) — unlike the sibling endpoint above, there's no
unauthenticated/system-template branch here, since attaching to someone
else's product is never a seed action. Rate-limited per seller (20 per
15-minute window, `429` past that, #2789) — same ceiling `PATCH`/`DELETE`
below use, since this endpoint is always authenticated and so has no
unauthenticated-fixture-seeding reason to stay ungated the way the sibling
single-item `POST /api/catalog` above does.

Request body:

```json
{
  "productId": "template-c0ffee00-...",
  "priceCents": 1500,
  "stockQuantity": null
}
```

Required fields:

- `productId` — must reference an existing row in the `products` table
  (`migrations/0153_shared_products.sql`; every pre-existing catalog
  template already has a 1:1 backing row there, keyed by its own
  `templateId`, so any template id visible today is also a valid
  `productId`). `404` if it doesn't.
- `priceCents` — same non-negative-integer-up-to-100,000,000 validation and
  same #1601 "required, not just non-negative" rule as `POST /api/catalog`
  — a free digital listing is an explicit `priceCents: 0`, not an omitted
  field.

`stockQuantity`, when present, follows the same validation as `POST
/api/catalog` above. `400` ("This product is temporarily unavailable
pending review") if the referenced product's own shared moderation state
(`products.flaggedHiddenAt`) is set — an admin-hidden product can't gain a
fresh listing from a new seller.

The response shape is identical to `POST /api/catalog`'s own 201 response
— a full catalog template object, with `name`/`category`/`subcategory`/
`color`/`dimensions`/`modelUrl`/`modelSizeBytes`/`skeletonSignature`/
`imageUrl`/`imageEmbedding`/`isTestModel`/`metadata` all copied from the
referenced product, and `sellerId`/`priceCents`/`stockQuantity` set to this
call's own seller/price/stock. The new row's `templateId` is always freshly
generated — there's no idempotency-key dedup here the way the sibling
model-upload create path has, since this call carries no file upload that
a lost response could leave stranded. Its `productId` is always the same
`productId` this call was given.

#### `productId` on every catalog template response (#2748)

Every catalog template response (not just this endpoint's own) now
includes `productId` — the shared `products` row this listing is backed
by, usable as this endpoint's own `productId` request field to attach a
*second* listing to the same product. `POST /api/catalog` (the plain
model-upload create path above) backs every new template with a fresh,
1:1 `products` row of its own at creation time, the same
`productId = templateId` convention `migrations/0153_shared_products.sql`'s
own historical backfill already used for every row that existed before
this split — so a template created going forward is just as attachable-to
as a backfilled historical one, not a dead end. `productId` is `null`
only for a row from the narrow window between that migration landing
(#2746) and this fix (#2748) actually deploying; nothing in this codebase
produces a `null` `productId` on a newly created template by this point.
The seller-facing "Sell This Too" choice (`src/sell/mode.js`, reached from the bud's Add a product leaf, formerly a Seller
modal) is this endpoint's own UI entry point — browses every product in
the catalog and calls this endpoint to attach the browsing seller's own
listing to whichever one is picked.

### `PUT /api/catalog/:templateId`
### `PATCH /api/catalog/:templateId`

If the existing template has a non-null `sellerId`, requires a session
logged in as that seller (`403` otherwise). Updates a catalog template. The
current implementation merges request fields with the existing template
before validation — but only at the top level: `metadata` is a single
field, so sending it replaces the whole object rather than deep-merging
into it. A caller that wants to change one key inside `metadata` (the
Seller modal's extensibility edit, say) needs to read the existing
`metadata` first and send the whole merged object back — see "Extensible
products (crop)" above. `dimensions` behaves the same way: it is replaced
as a whole, never merged per axis, so a partial object such as
`{ "dimensions": { "width": 5 } }` is rejected with `400`
(`dimensions.depth must be a finite number`) rather than updating only the
width. Always send all three of `width`, `depth` and `height`, as the
Seller modal's size save does. A request-body `sellerId` is ignored — this
endpoint never reassigns a template to a different seller, the same way
`PUT /api/landlets/:id` never reassigns `ownerBuilderId`.

`modelUrl`, `modelSizeBytes` and `skeletonSignature` describe one file and
move together (#1753). A request that changes `modelUrl` must also send
`modelSizeBytes` (`400` otherwise), and if it omits `skeletonSignature` the
stored signature is cleared to `null` rather than left describing the old
model. Re-sending the current `modelUrl`, or any edit that does not touch
it, leaves all three alone.

`modelMidUrl` and `modelFarUrl` (#3414, part of #3412) are the same kind of
thing and move with them: a `PATCH` that changes `modelUrl` and does not send a
fresh `modelMidUrl`/`modelFarUrl` clears whichever it omits, so a reduction of
the old file never keeps standing in for the new one at a distance.

`clipRoles` (#3312, part of #3301) is the seller's own choice of which clip
of an avatar model plays as idle, walk, fly and (#4960, optional) engaged, the
pose other people see while its person holds a product's card open, for a model whose clip names
cannot say (a Mixamo export names every clip `mixamo.com`). On create,
`PUT`/`PATCH` it is `{ "idle": <clip name|null>, "walk": ..., "fly": ..., "engaged": ... }`
(any subset of those four keys; each value a clip name of 1 to 200
characters or `null`; one clip cannot be given to two roles; anything else is
a `400`) and is returned normalised, with all four keys, as `clipRoles`; it
is `null` when nobody chose, in which case clients keep matching clips by
name. A stored value is authoritative: a role set to `null` plays nothing. It
is only accepted for a product in the `avatar` category (`400` otherwise).
Because it names clips of one file, it is cleared to `null` when `modelUrl`
changes without a new `clipRoles` in the same request, and when `category`
changes away from `avatar`. `PATCH` leaves it alone when the field is
omitted, and `"clipRoles": null` clears it. It is stored on the shared
product too, so a second seller attaching their own listing
(`POST /api/catalog/listings`) inherits it.

If the request actually changes `dimensions`, every builder with a placed
instance of this template gets a notification once the update succeeds —
see "Notifications" below.

When the existing template has a null `sellerId` (or a dangling one — see
"unlocks review moderation" above), this endpoint requires no session at
all, and its dimension-change notification fan-out makes it worth throttling
even so: `429` after 20 PATCHes per 15 minutes from one client IP (see
"Rate limiting" above), same shape as sign-post/community-calendar posting.
A seller-owned template's PATCH is not rate-limited — the session
requirement already bounds it.

### `DELETE /api/catalog/:templateId`

If the template has a non-null `sellerId`, requires a session logged in as
that seller (`403` otherwise). Deletes a catalog template. Rejects with `409`
if any live `placed_instances` row still references the template (a generic
"That didn't go through — something it depends on is missing, or something
else still depends on it." from D1's foreign-key behavior), or with a
specific `409` if the template is referenced only by a
`saved_layout_instances` row (a builder's saved layout, possibly one that
isn't visible to the caller at all — see #729) or a `version_instances` row
(a landlet's past published version history) — both of those are layout
snapshot tables (where a template was placed, not the template itself), kept on `ON DELETE RESTRICT` deliberately, so the template
can't be deleted out from under them even after every live instance is gone.

#1291: deleting an avatar/animation template is never blocked by builders
owning or having it equipped (`owned_avatars`/`owned_animations` and
`builders.equipped_*_template_id` aren't foreign keys). Instead, anyone who had
it equipped is unequipped, every owner gets a notification (no `templateId`
attached -- it's gone), and the `owned_*` rows are kept as their purchase
record. `DELETE /api/catalog/batch` does the same.

Response:

```json
{
  "deleted": true
}
```

### `POST /api/catalog/:templateId/thumbnail`

Persists a flat product-image thumbnail for a template, plus an optional
embedding for it (#327 — the owner's direction, after ruling out a second
seller-provided photo upload and server-side 3D rendering, was to build a "3D
Model > Flat image" pathway: the client renders a flat PNG from the seller's
already-uploaded 3D model, using the same canvas render (`renderCatalogThumbnailNow`
in `src/main.js`) the catalog picker already produces for display, and uploads
it here). This is a separate endpoint from the ordinary create/update ones
above — `image_url`/`image_embedding` are not accepted by `POST`/`PUT`/`PATCH
/api/catalog` at all, only ever set through this endpoint.

The template must have a non-null `sellerId` referencing a still-existing
seller, and the request must be a session logged in as that seller — `403`
otherwise (unlike `PATCH` above, this endpoint never falls open for an
unowned/orphaned template, since it writes new bytes to storage rather than
just editing a row). `404` if the template doesn't exist.

**A template with no owner (#4437)** (a seeded placeholder: `brick`, `door`, ...)
needs a full admin session instead (a look-only viewer is refused, `403`), so
Prompt mode can match it; the admin's browser sends it the first time its
picker renders such a tile. The rate limit is per admin.

Rate-limited per seller (20 per 15-minute window, `429` past that — same
window `POST /api/models` and `POST .../concept-image` use) and, like those
two, subject to the same application-level `MAX_TOTAL_STORAGE_BYTES` cap on
the shared `MODELS` bucket, checked immediately before the R2 write (`507`
if there's no headroom left) (#775) — a re-rendered thumbnail hashes
differently from the last one, so nothing here can be deduplicated away
before it counts against either limit.

Request body:

```json
{
  "imageDataUrl": "data:image/png;base64,iVBORw0KGgo...",
  "embedding": [0.12, 0.98, 0.5, "... more numbers ..."]
}
```

- `imageDataUrl`: required. Must start with `data:image/png;base64,`. Decoded
  bytes are capped at 300KB (`400`/`413` otherwise) — comfortably above what
  the client's fixed 128x128 render produces.
- `embedding`: optional. A non-empty array of at most 4096 finite numbers
  (`400` otherwise), or omit/`null` to store no embedding. Opaque to the
  server — today the client computes a cheap stand-in (a downsampled 8x8 grid
  of normalized RGB averages sampled from the same rendered thumbnail, with no
  embedding-model/provider dependency), matching this issue's own "reasonable
  to stub with whatever's cheapest to get the pipeline working end-to-end
  first... swap in a better model later" guidance — a future real embedding
  model can replace it with no shape requirement to honor.

The image is stored content-addressed (a SHA-256 hash of its bytes as the R2
key under `thumbnails/`, deduplicating identical uploads), the same pattern
`POST /api/models` already uses for `.glb` files — not a fixed
`thumbnails/<templateId>.png` key, since `GET /uploads/:key` (see "Model
uploads" below) serves every object with a permanent `immutable` cache-control
header, which a fixed key would fight against on a legitimate re-render (a
seller resizing their product, say).

Response:

```json
{
  "imageUrl": "/uploads/thumbnails/3f2a9c...ab.png"
}
```

`imageUrl` and `imageEmbedding` (`null` if never set) are included on every
catalog template response once set (see "Catalog template object" above).

### `POST /api/catalog/similarity-search`

#329 — depends on both the embedding index (#327, above) and the
prompt→concept-image endpoint (#328, below). The frontend's "Prompt mode"
tab (src/main.js) calls this endpoint to search for candidates from a
generated concept image, then places a chosen result the same way manual
Build-mode placement does (#330).

Given an embedding (the same shape `POST .../thumbnail` above stores), ranks
every catalog template that has one by cosine similarity and returns the
closest matches. Unauthenticated — this only ever reads already-public
catalog data.

Request body:

```json
{
  "embedding": [0.12, 0.98, 0.5, "... more numbers ..."],
  "limit": 10
}
```

- `embedding`: required. Same validation as `POST .../thumbnail`'s own
  `embedding` field — a non-empty array of at most 4096 finite numbers.
- `limit`: optional integer from 1 to 50 (`400` otherwise), defaults to 10 —
  a smaller cap than the ordinary paginated-listing endpoints above, since
  this is a full in-memory scan (see below), not an indexed query.

No Vectorize (or any other vector-search) binding exists in this project
(confirmed via `wrangler.jsonc`) — this is a plain scan over every
`catalog_templates` row with a non-null `image_embedding`, computing cosine
similarity in-Worker rather than querying an index. Fine at this catalog's
current size, matching this codebase's own "get the mechanic working, model
the real thing later" pattern; swapping in a real vector index later doesn't
change this endpoint's request/response shape. A stored embedding whose
length doesn't match the query embedding's is silently excluded (comparing
vectors of different dimensionality is meaningless) rather than erroring the
whole search — relevant once a future embedding-model swap leaves some older
rows with an old vector shape alongside newly-computed ones.

Response:

```json
{
  "templates": [
    { "templateId": "...", "...": "...", "similarity": 0.94 }
  ]
}
```

Each entry is a full catalog template object (see "Catalog template object"
above) plus `similarity` (this query's own cosine similarity score, highest
first) — `similarity` is not itself persisted anywhere, only computed
per-request.

Rate-limited per client IP (`SIMILARITY_SEARCH_RATE_LIMIT_MAX`, 30 per
15-minute window, `429` past that) — this is an unauthenticated, O(rows)
full-table scan, so it gets the same IP-keyed throttling as every other
unauthenticated repeatable endpoint in this file.

### `POST /api/catalog/concept-image`

#328 — given a builder's free-text prompt, generates a concept image via an
external image-generation API and stores it. This endpoint only ever turns
a prompt into a stored image URL — embedding the result and running it
through similarity-search above (#329) and placing a chosen candidate
(#330) are the frontend's own job, both shipped. Provider: OpenAI's `gpt-image-1`,
picked over the cheaper Cloudflare Workers AI option per the owner's own
stated priority (generation quality over minimizing per-call cost).

Requires a session (`requireSessionBuilder`) and is rate-limited per builder
rather than per IP, unlike similarity-search above — this calls out to a
real, non-trivial-cost external image-generation API on every request, so
tying the limit to an authenticated identity (rather than an IP address,
easy to rotate) matters more here than it does for similarity-search's
cheap, local, read-only scan.

Request body:

```json
{ "prompt": "a cozy wooden park bench with wrought-iron armrests" }
```

- `prompt`: required, 1 to 2000 characters (`400` otherwise). Validated
  before the "is this configured" check below, so a malformed request always
  gets a real, specific `400` rather than being masked by a `503`.

Response (`201`):

```json
{ "imageUrl": "/uploads/concept-images/<sha256>.png" }
```

Stored content-addressed in the same `MODELS` R2 bucket as uploaded models
and catalog thumbnails (a hash of the generated image's own bytes as the R2
key) — `GET /uploads/:key` serves every object with a permanent, immutable
cache-control header, so a fixed key wouldn't survive two different prompts
that happen to hash-collide... which in practice never happens; the real
reason for content-addressing here is consistency with the thumbnail
endpoint above, not because two prompts are likely to produce identical
bytes.

Counts against the same `MAX_TOTAL_STORAGE_BYTES` cap `POST /api/models`
enforces (#602) — both are writes into the shared `MODELS` bucket, so both
go through the same atomic reservation (`reserveStorageBudget` in
`worker/index.js`) before their own R2 `put`, closing the same
concurrent-write race #264 already closes for model uploads. The one
difference: a model upload reserves *before* reading the request body (its
size is known upfront), while this endpoint reserves right before its own
`put` instead, since a generated image's size isn't known until generation
actually finishes.

#### Testing note

Same shape as `STRIPE_SECRET_KEY`/`RESEND_API_KEY` elsewhere in this file: a
Worker secret (`OPENAI_API_KEY`) that's never configured in local dev or the
automated test suite, so a real OpenAI call is never attempted during tests
— covered up to the `503` this endpoint returns when unconfigured, not
beyond it. That also means the storage-cap check above (which only runs
after a real generation succeeds) isn't exercised end-to-end by this
endpoint's own tests; its shared `reserveStorageBudget` logic is the same
code path `POST /api/models`'s own storage-cap race test already covers.

### Extensible products (crop)

A template's `metadata` can declare that it may be shortened along one or more
local axes — e.g. a door trimmed narrower to fit a gap, or a length of lumber
cut down like real dimensional lumber. The template is uploaded at its
*maximum* size (its ordinary `dimensions`); the declaration adds a minimum:

```json
{
  "metadata": {
    "extensible": {
      "x": { "minM": 0.4 }
    }
  }
}
```

Axis keys are `x`, `y`, `z`, matching how `dimensions.width` / `.depth` /
`.height` map onto the scene's local axes — validated server-side
(`assertValidExtensible` in `worker/index.js`, called from `validateTemplate`)
on every create/update, not just enforced by the frontend's own Extensibility
panel: an unrecognized axis key, or a `minM` that isn't a finite number
strictly between `0` and that axis's own dimension, is rejected with `400`
(#271 — a bypassed-frontend request that snuck in a non-numeric/missing/
negative `minM` used to defeat the crop-floor check below entirely, since
JS's numeric comparison makes `anything < NaN`/`anything < undefined` both
`false`). A template can declare any subset of the three at once — e.g. a wall resizable in thickness, length, and
height all independently — and the frontend's Trim gizmo shows a separate
handle (and a separate numeric field) for every axis a selected item's
template declares, all active simultaneously; each still crops exactly one
axis per drag (see "Dragging the Trim gizmo" below for the multi-handle
gizmo itself, and "Managing extensibility" for how a seller turns axes on).
(Trim is the per-axis shortening tool described here — not to be confused
with the now-removed Resize tool, a real uniform scale unrelated to
extensibility; see "Legacy per-instance Resize scale" below.)

A builder's per-instance override lives on the placed instance itself, not the
template — see `crop` under Placed instances below. The frontend never
stretches an extensible product's geometry to realize a crop (that would
distort a textured product's UVs); a crop is always a true "cut it shorter,"
never a squash:

- A template with no `modelUrl` (or one whose `metadata.extensible` axis
  fails to load) renders as a plain colored box at the cropped size —
  trivially correct, since there's no texture to distort in the first place.
- A template with a real model (e.g. a photogrammetry scan) is actually
  clipped, and asymmetrically: the crop only ever removes material from the
  local +axis end (`src/meshCrop.js`'s `cropGeometryFromEnd`). The -axis end
  — the "anchor" — is never touched at all, real end cap included. The
  +axis end doesn't get a fabricated flat disc either: the product's own
  real end-cap geometry (whatever triangles were already sitting at its
  true, uncropped +axis extreme) is lifted and translated inward to the new
  boundary, so a crop always looks like a shorter version of the same real
  product — never an artificial-looking patch. How *thick* a slab to lift
  isn't a fixed fraction of the product's length — `pickCapThickness`
  searches for it, starting thin and doubling until the slab's own
  freshly-cut cross-section is actually close to the main body's hole it
  needs to cover, up to a ceiling relative to the kept length. This
  replaced an earlier fixed-thickness version after a real scanned brick
  showed why a fixed thickness isn't safe: real scanned geometry is least
  reliable right at its own true silhouette edge (the shallowest, most
  occluded camera angles), and on that brick this wasn't a gradual taper
  but a sharp transition — a slab barely under 1cm thick measured a
  cross-section only ~60% of the cut boundary's own extent on one axis,
  while a slab just 2cm thick measured within 2%. A single fixed thickness
  can't safely split the difference for every product, since where that
  unreliable edge zone ends varies by scan; a product whose edge is fine at
  the starting thickness (the common case) pays nothing extra by searching,
  while one like the brick above grows only as much as it actually needs
  to, discovered empirically rather than guessed. Because a real scanned
  product can still taper or vary slightly along its length even once
  picked past the unreliable zone, the lifted slab's own cross-section
  isn't guaranteed to *exactly* match the main body's hole — `cropGeometryFromEnd`
  recenters and (only if actually necessary) scales the slab up just
  enough to fully cover that hole, so real geometry only ever stretches to
  fit, never leaves a gap. This is a bounding-box fit, not a true outline
  match, so an irregular (non-rectangular) real cross-section can still
  leave a sliver of the manufactured backing cap exposed even after it.
  That backing — built as an invisible safety net behind the relocated
  real cap, in case the two don't nest perfectly — is rendered with a
  plain material colored from the real texture's own average color
  (downsampled to a single pixel via an offscreen canvas — see
  `averageTextureColor` in `src/main.js`) rather than `template.color`:
  for a real uploaded model, `template.color` is almost always just the
  upload flow's generic gray placeholder, not a color anyone actually
  chose, so any exposed sliver would otherwise read as an obviously-wrong
  flat gray patch rather than blending into the surrounding real surface.
  See `loadCroppedModelInstance` in `src/main.js`, which also recenters the
  result so a placed instance's own position keeps meaning "the object's
  true center" even though the crop itself is one-sided. Each individual
  crop is single-axis-aligned — fine for the roughly-box-shaped products
  (bricks, boards, doors, walls) this exists for. An instance cropped on
  more than one axis at once (only possible when its template declares more
  than one extensible axis) runs `cropGeometryFromEnd` once per cropped
  axis in turn on the same evolving geometry — safe since each pass only
  ever touches its own axis's coordinates, so an already-cropped x range is
  untouched by a following z crop and vice versa. The one real cost of
  chaining rather than cropping fresh geometry per axis: a later pass's
  triangle-normalizing step treats an earlier pass's own fabricated
  backing-cap sliver (see above) as ordinary "real surface," so a small,
  already-meant-to-be-hidden patch near a shared corner can occasionally
  render with the real texture instead of its flat backing color — a minor
  cosmetic wrinkle at a rarely-visible seam, not the always-preserved
  surface a builder actually sees. A genuinely holey source scan (an actual
  gap in the mesh, not something the crop introduces or touches) can still
  show background through that gap regardless — a property of the uploaded
  model itself, not fixable by the crop math, and distinct from the
  backing-sliver case above (that's about a manufactured surface peeking
  through; this is a real hole in the source mesh).
- Dragging the Trim gizmo shows this real crop live, throttled to about
  8 updates/second rather than one per pointer-move frame (a full reload +
  reclip isn't free) — the object being dragged is hidden immediately when
  the drag starts (not only once the first preview finishes loading), and
  a temporary preview mesh takes its place for the span of the drag, so
  nothing about TransformControls' own internal drag-tracking is ever
  touched mid-drag, and a fast drag past the min/max never shows the raw,
  unclamped stretch TransformControls itself would otherwise apply. When a
  template declares more than one extensible axis, every declared axis's
  own single-axis handle is shown on the gizmo at once — which axis a given
  drag actually crops is read fresh from TransformControls' own report of
  which handle was grabbed (`trimControls.axis`), not decided ahead of
  time. The plane and uniform-corner handles TransformControls' scale mode
  would otherwise add once two or three single-axis handles are all
  visible together are deliberately never reachable (see the `trimControls`
  setup in `src/main.js`) — Trim only ever crops one axis per drag; a real
  uniform scale is what the separate Resize tool is for.

### Managing extensibility — the Seller modal

A template's `sellerId` is a genuinely separate identity from whichever
builder uploaded it — see "Sellers" above. Reaching Sell mode (the `#mode-nav`
Sell tab — the only way in; there is deliberately no "My Products" shortcut
from Build mode) ensures a seller identity is active first if one isn't
already (`ensureSellerIdentity` in `src/main.js`, which now just blocks on a
real login and fetches the account's auto-provisioned seller via
`fetchMySeller()` — see "Authentication"/"Sellers" above) — no builder
identity or claimed landlet needed, only a seller one. The Sell modal lists
every template whose
`sellerId` matches the active seller, plus any custom-uploaded template with
a `null` `sellerId` (covers products uploaded before sellers existed as their
own concept). There's no "switch seller identity" control in the modal — a
real account has exactly one auto-provisioned seller profile, not a roster to
pick from.

Each row leads with just the product's name; tapping it (`.seller-row-toggle`)
expands the row to reveal everything else — dimensions, action buttons, and
the Extensibility/Edit Size panels — a collapse-until-tapped pattern. Tapping
a different row's toggle collapses whichever one was open, and a collapsed
row's live preview (if any) is torn down (`disposeAxisPreview`) rather than
left rendering behind a `display:none` panel.

An expanded row shows its dimensions, then four action buttons — Preview,
Rename, Duplicate, Delete — with Edit Size and Extensibility each tucked
behind their own collapsed toggle rather than shown inline. Both are real
features but rare needs; putting their controls behind a deliberate expand
keeps the row itself readable as "a product with some buttons" rather than
a resize-configuration form every seller has to visually parse whether they
need it or not.

- **Preview** renders that product — the real model or placeholder box,
  exactly as Build mode would show it — into a small self-contained Three.js
  scene (`showAxisPreview` in `src/main.js`, the same create/dispose-per-open
  pattern the claim flyover uses), reusing a single shared canvas moved
  between rows rather than one per row (mobile GPUs don't want many WebGL
  contexts open at once, and only one row's preview is ever meaningful at a
  time). It's collapsed until tapped — the modal doesn't reserve space for a
  3D viewport a seller may never open — and defaults to a plain look-it-over
  view with no axis arrows. Expanding a row's Extensibility panel switches
  that row's already-open preview (if any) to show X/Y/Z arrows overlaid at
  the product's own true size instead, so a seller can see which physical
  direction each axis points before picking one; collapsing it switches back
  to the plain view. Picking an axis (or changing it) turns that arrow
  bright yellow and mutes the other two to gray; an orbit-only camera (no
  pan, no auto-rotate) lets the seller drag to look around.
- **Rename** sends just `{ name }` through `PATCH /api/catalog/:templateId`
  (no `metadata` involved, so the merge-vs-replace caveat below doesn't
  apply here).
- **Duplicate** is a plain `POST /api/catalog` carrying the same
  `category`/`subcategory`/`dimensions`/`color`/`modelUrl`/`modelSizeBytes`/
  `skeletonSignature`/`priceCents`/`stockQuantity`/`metadata` under a fresh
  server-generated `templateId`, with `" (copy)"` appended to the name
  (#2107: `stockQuantity` is carried over too, so duplicating a
  one-of-a-kind product doesn't silently produce an unlimited-stock copy).
  The model file itself is never re-uploaded — the copy just references the
  same `modelUrl`, which is why `modelSizeBytes`/`skeletonSignature` (both
  derived from that same file) ride along unchanged too — so this is safe
  to do freely: a builder can try a risky edit (like marking something
  extensible for the first time) on a duplicate without any chance of
  disturbing the original or any instances already placed from it.
- **Delete** is a plain `DELETE /api/catalog/:templateId`, gated only by a
  `confirm()` — deleting a template only ever removes its `catalog_templates`
  row, never the underlying R2 object, so it's recoverable by re-registering
  the same `modelUrl` (just not from this UI). `placed_instances.template_id`
  is a foreign key into `catalog_templates`, so the database itself refuses
  to delete a template still referenced by an instance somewhere (a generic
  409 from `databaseHttpError`, reworded on the frontend into "still placed
  somewhere — remove those instances first, or Duplicate to edit a copy
  instead") rather than silently orphaning that instance's rendering.
  `saved_layout_instances` and `version_instances` reference
  `catalog_templates` the same restrictive way, but are immutable historical
  snapshots rather than something with live instances to remove — the worker
  pre-checks those two (`assertCatalogTemplatesDeletable`, #729) and returns
  a distinct message for each, reworded on the frontend into "still saved in
  someone's layout library" / "used in a landlet's past published version"
  rather than the generic wording above, which would send the seller looking
  for instances to remove that don't exist.

The Extensibility panel itself shows one row per axis (Width/x, Depth/y,
Height/z) — a checkbox plus a minimum-length field each, independent of the
other two, since a template can be extensible on any subset of its three
axes at once (see "Extensible products (crop)" above). Save writes every
checked axis's `{ minM }` in one request, via a plain
`PATCH /api/catalog/:templateId` with the *entire* merged `metadata`
object — the endpoint replaces `metadata` wholesale rather than
deep-merging it, so the frontend reads the existing value first and only
replaces the `extensible` key (built fresh from all three rows' current
state) before sending it back.

### Editing a product's size

A seller can correct a mis-measured (or since-outgrown) real-world size
after the fact from the row's own "Edit Size ▾" toggle — three
proportionally-linked inputs pre-filled with the template's current
`dimensions`, the same proportional-linking behavior as the upload wizard's
own dimensions step (editing one axis rescales the other two off the
template's *current* size, not whatever's mid-edit in the other fields, so
repeated edits can't compound rounding error).

Saving does one of two things depending on whether the template has a real
uploaded model:

- If `modelUrl` starts with `/uploads/` (a real seller-uploaded model, not a
  placeholder box), the actual model file is fetched, rescaled via
  `rescaleModelFile` (the same helper the upload wizard uses when a seller
  adjusts a freshly-measured size before creating the product, so declared
  dimensions always exactly match the model's own rendered size), and
  re-uploaded before the template is patched with both the new `dimensions`
  and the new `modelUrl` in one request.
- If there's no real model (a placeholder-box product), only `dimensions`
  is patched — there's no geometry to rescale.

Either way this is a plain `PATCH /api/catalog/:templateId`, so the same
request that changes the declared size is what triggers
`notifyBuildersOfDimensionChange` server-side (see "Notifications" above) —
the frontend doesn't separately call anything to notify affected builders.

Edit Size's own DOM elements (`.seller-size-panel`, `.seller-size-row`,
`.seller-size-input`, `.seller-size-save-btn`, `.seller-size-status`) are
deliberately not shared with the Extensibility panel's classes above despite
looking identical — several tests select "the" Extensibility row/input/save
button/status by class alone, assuming exactly one (or exactly three) per
row, and a second, earlier-in-DOM panel under the same class would silently
break those assumptions.

## World settings

World settings hold the dev-only singleton state needed to start modeling the
expanding circular world. This is not procedural world generation yet; it is the
small API surface that stores the values future generation code will consume.

### Automatic world growth

The world now grows itself. `worker/index.js`'s `scheduled()` export runs on
a Cloudflare Cron Trigger (`wrangler.jsonc`'s `triggers.crons`, every 10
minutes) and calls `autoGrowWorldIfNeeded`, which checks the same condition
`POST /api/world/expand` gates on — the greenbelt-to-claimable-land ratio
dropping below `greenbeltMinRatio` — and if so, expands the world to enclose any
already-generating land, or (if nothing greenbelt exists at all) generates
and completes a fresh ring of land at the current boundary. It's a second
caller of the same internal primitives the manual endpoints below use
(`expandWorldOnce`, `generateLandletRingCandidates`,
`completeRingGenerationInternal`), not a replacement for them — those stay
available, admin-gated, for manual troubleshooting.

Before this existed, growing the world was a *player*-triggered action: the
claim flow's own "Grow the world" button called these same endpoints
whenever nothing was claimable. That was always a stated dev-mode stand-in
("a real deployment would want this driven by an actual world-building
process") — this is that real process. No request, no session, nothing to
authenticate: `scheduled()` runs as the trusted server itself, so none of
the session/admin gates below apply to it. A Cron Trigger doesn't fire
inside a plain local `wrangler dev` process, which is why the e2e suite
carries its own stand-in (`growWorldAsAdmin` in `e2e/helpers.mjs`) that logs
in as an admin and drives the manual endpoints directly instead.

The same `scheduled()` run also calls `pruneExpiredAuthState`, an unrelated
piece of janitorial cleanup riding the same cron rather than one of its
own: it deletes expired `sessions` rows, expired `email_verification_tokens`/
`password_reset_tokens` rows, and `rate_limit_events` rows older than the
rate limiter's own window. None of these are ever swept otherwise — a
session or token only gets deleted today via an explicit logout or
password-reset flow, and `checkRateLimit` only ever prunes the one bucket
it's currently checking, so a bucket keyed to a target nobody retries (e.g.
one email's signup/reset attempts) would otherwise sit in the table
forever.

The same cron also runs `checkMigrationDrift` (#499, follow-up to #488: a
real 4-day production outage where `wrangler d1 migrations apply --remote`
silently failed partway through a batch and nothing noticed until an owner
bug report). It compares a live `SELECT name FROM d1_migrations` against
`worker/migrations-manifest.json` — a list of `migrations/*.sql` filenames
generated wherever it is consumed (`wrangler dev`/`deploy` via the
`build.command` in `wrangler.jsonc`, vitest via `vitest.config.js`, and
`pretest`; `npm run generate:migrations-manifest` by hand) since
`scheduled()` has no filesystem access to read `migrations/` directly. It is
gitignored (#3210): committing it made every two migration-adding PRs
conflict on the same last line. On finding production missing any
migration the manifest expects, it logs a loud `console.error` (always
visible in `wrangler tail`/the dashboard) and, if the optional `OPS_ALERT_EMAIL`
Worker secret is configured, also emails that address via the existing
`sendEmail`/Resend integration — same dev-mode-friendly "no secret, no
network call" fallback as `RESEND_API_KEY` itself. This is a detection net,
not a replacement for `scripts/check-migration-drift.mjs` (#492), which
still catches the same drift immediately at deploy time; this catches it
within the next 10-minute cron tick even when nobody deploys for a while.

**#805 (phase 1): applied migrations are content-pinned.** Everything above
compares filenames only, so editing an already-applied migration after the
fact left every check green. `scripts/migration-checksums.json` pins each
`migrations/*.sql` file's SHA-256, and `scripts/check-migration-checksums.mjs`
runs as a `pretest` check: it fails on an edited pinned file (put the change
in a new migration), on a migration with no pin yet (`npm run
generate:migration-checksums` adds missing pins and refuses to touch an
existing one), and on a pin whose file is gone. The lock is repo-side, not a
D1 table: deploys run from `main`, so a file that still matches the pin from
the PR that added it is what was applied. Phase 2 (diffing the live D1
schema against a fresh apply, to catch an out-of-band `ALTER TABLE`) is a
separate follow-up.

The same cron also runs `checkWebhookSecrets` (#1793): when a provider is
configured (Stripe: `STRIPE_SECRET_KEY`; Didit: `DIDIT_API_KEY` and
`DIDIT_WORKFLOW_ID`; Tripo: `TRIPO_API_KEY`) but its webhook secret
(`STRIPE_WEBHOOK_SECRET`/`DIDIT_WEBHOOK_SECRET`/`TRIPO_WEBHOOK_SECRET`) is
unset, every delivery gets a `503` and the sender eventually stops retrying.
The handlers keep the `503` (accepting unsigned webhooks would be wrong); the
check logs a `console.error` every tick and raises one Control Room card per
provider (`ops-webhook-secret-<provider>`, `waitingOn: "owner"`, no email).
The card resolves itself once the secret is set, and is not re-opened if the
owner marks it done. Environments with no provider keys (dev, tests) raise
nothing.

The once-daily cron (`0 3 * * *`, the same trigger as the D1 backup) also runs
`checkSchemaDrift` (#3203, Phase 2 of #805). `checkMigrationDrift` only knows
which migration *files* were applied; it cannot see a manual hotfix
`ALTER TABLE`/`CREATE INDEX` run against production outside the migrations
system. This compares production's live schema against
`worker/schema-snapshot.json`, a normalized snapshot of what a fresh apply of
`migrations/` produces (`npm run generate:schema-snapshot`, which applies the
migrations to a scratch in-memory SQLite database via `node:sqlite`; wired into
`deploy`/`deploy:ci`, and kept honest by `scripts/check-schema-snapshot-fresh.mjs`
as a `pretest` check — so **any PR that adds or changes a migration must run
`npm run generate:schema-snapshot` and commit the result**). Tables are compared
structurally (a set of columns: name, declared type, `NOT NULL`, default,
primary-key position; column order is not significant) and indexes, triggers
and views by name plus whitespace-collapsed SQL; `sqlite_*`, `_cf_*` and `d1_*`
objects are ignored. On a difference it logs a `console.error` every run, raises
one Control Room card (`ops-schema-drift`, `waitingOn: "owner"`) that resolves
itself once production matches again, and — only when the card is first raised or
re-opened, and only if `OPS_ALERT_EMAIL` is configured — emails that address.
`worker/schema-drift.test.js` asserts the snapshot built under `node:sqlite` shows
no drift against a migrated D1, which is the guard against false positives.

### World object

```json
{
  "worldId": "default-world",
  "radiusM": 31.6227766017,
  "expansionIncrementM": 10,
  "greenbeltMinRatio": 0.1,
  "coordinateRotationDeg": 210,
  "dayCycleHours": 4,
  "landletCounts": {
    "total": 1,
    "greenbelt": 0,
    "claimed": 1,
    "generating": 0,
    "water": 0,
    "greenbeltRatio": 0
  },
  "metadata": {},
  "createdAt": "2026-07-29T07:30:06.519Z",
  "updatedAt": "2026-07-29T07:30:06.519Z"
}
```

### `GET /api/world`

Fetches the singleton world settings object and aggregate landlet status counts.
`water` counts landlets with `landType: "water"` (#218,
docs/SPEC.md §1's "Water cannot be owned") — included in `total` (it's real,
generated world content) but excluded from both `greenbelt` and
`greenbeltRatio`'s own denominator (#755), since a water landlet can never
become greenbelt or be claimed. `greenbeltRatio` means "greenbelt as a
fraction of claimable land," not "as a fraction of every tile including
permanently-unclaimable ones," so counting water against the denominator
without it ever being able to satisfy the numerator would understate real
greenbelt availability as the map grows to enclose more water.

### `PUT /api/world`
### `PATCH /api/world`

Requires a session logged in as an admin (`403` otherwise — see "Admin
role" under "Authorization model" above). Updates world settings. The
current implementation merges request fields with the existing world
settings before validation.

Rate-limited to 20 attempts per 15-minute window, bucketed by the calling
admin's own user id (#2657) — same generous-but-bounded-burst convention as
every other admin mutation in this section.

Request body example:

```json
{
  "radiusM": 41.6227766017,
  "expansionIncrementM": 10,
  "greenbeltMinRatio": 0.1,
  "coordinateRotationDeg": 210,
  "dayCycleHours": 4,
  "metadata": {
    "note": "dev-only world settings"
  }
}
```

Validation notes:

- `radiusM` must be zero or greater.
- `expansionIncrementM` and `dayCycleHours` must be greater than zero.
- `greenbeltMinRatio` must be between `0` and `1`.

`dayCycleHours` is retained but currently unused by the frontend — see
"Day-night cycle — removed" below.

### `POST /api/world/expand`

Requires a session logged in as an admin (`403` otherwise). Rate-limited to
20 attempts per 15-minute window, bucketed by the calling admin's own user
id (#2657). This is the
manual/troubleshooting path now — see "Automatic world growth" above for
the mechanism that calls it (well, its internals) day to day. Expands the
circular world boundary by exactly one configured
`expansionIncrementM` when the current greenbelt-to-claimable-land ratio
(see `greenbeltRatio` under `GET /api/world` above — water landlets count
toward neither side of it) is below `greenbeltMinRatio`. If the reserve is
already at or above the threshold, the
endpoint returns `409` and does not change the radius.

After expanding, generation-complete landlets that are fully enclosed by the
new circle become greenbelt and receive a `claimableAt` timestamp. Incomplete
landlets remain generating even when the boundary fully encloses them. Polygon
points are interpreted as plot-local meter coordinates relative to `center`.
For placeholder landlets without a polygon, the enclosure calculation uses a
same-area circle as a temporary approximation.

The same expansion also materializes queued land candidates the moment the new
circle first overlaps any part of their polygon. They enter the `generating`
state with no claimability timestamp; generation completion remains a separate
operation.

The response contains the updated world plus an expansion summary:

```json
{
  "expansion": {
    "previousRadiusM": 31.6227766017,
    "newRadiusM": 41.6227766017,
    "incrementM": 10,
    "promotedLandletIds": ["edge-candidate"],
    "startedGeneratingLandletIds": ["queued-edge-candidate"],
    "readyRingIds": []
  }
}
```

`readyRingIds` contains rings whose final pending candidate materialized during
this expansion, so generation workers do not need to poll every ring member.

## Land candidates

Land candidates are lightweight records for planned puzzle pieces outside the
current world boundary. They avoid creating full landlet records before those
pieces are needed.

Every mutating endpoint below requires a session logged in as an admin
(`403` otherwise) — see "Admin role" under "Authorization model" above.
`generate-ring` specifically is also called internally (bypassing HTTP
entirely, so no session applies) by the automatic world-growth job — see
"Automatic world growth" under "World settings" above.

Every mutating endpoint below is also rate-limited, bucketed by the calling
admin's own user id, 15-minute fixed window (#2657) — see each endpoint
below for its specific limit. The internal `generate-ring` call path above
bypasses this too, same as it bypasses the session check, since there's no
admin user id to bucket on outside an HTTP request.

### `POST /api/land-candidates/generate-mosaic`

Creates a deterministic, water-aware mosaic of `count` land candidates
centered on the world origin (#2806/#2810/#2811/#2812, replacing the
original fixed-16x1,000m² Eroded Mosaic template — see "Water-aware,
variable-size mosaic generator" below for how it actually works). The
request contains `prefix` (also seeds site placement and stable IDs),
`count` (between 3 and 100, like `generate-ring` below), and optionally
`radiusM` (the boundary disc's own radius; defaults to an estimate sized
so `count` cells' power-law target areas exactly fill the disc when no
real water falls inside it — see `defaultMosaicBoundaryRadiusM`,
`worker/lib/water-aware-mosaic.js`). Each cell's target area is drawn
from `powerLawPlots` (`worker/landGenerator.js`) — the same authoritative
power-law size tiers `generate-ring`'s own `distribution: 'power-law'`
option below uses — so most cells are exactly 1,000 m² (class 1) with a
shrinking share of larger classes, not a fixed single size.

One of the generated cells always covers the world origin — the same
point `starter-landlet` sits on, since the boundary disc is always
centered there. Rather than inserting a competing candidate there, that
cell's polygon is written onto `starter-landlet` directly (its `center`,
`polygon`, and `metadata` update in place). Unlike its siblings,
`starter-landlet` already exists as a landlet row rather than a fresh
candidate, so it skips the normal materialize-then-generation-complete
pipeline — this call promotes it straight to `greenbelt`/claimable (the
same end state the other cells eventually reach) whenever it's currently
unowned, so it claims and releases exactly like any other land. A landlet
already genuinely claimed by a real builder is left alone. The response's
`candidates` array therefore contains the other `count - 1` cells, and
`starterLandletId` names the landlet that received the origin cell.
Candidates that intersect the current availability circle materialize as
generating landlets immediately; remaining complete shapes stay queued
and non-selectable until a later expansion reaches them. The response
contains `candidates`, `materializedLandletIds`, and `starterLandletId`.

Reusing a prefix returns `409`. So does any generated cell overlapping an
existing landlet or candidate — checked by real polygon intersection, not
just a radial band like `generate-ring` uses, since this generator has no
radial structure for a band check to work with (every call covers a disc
around the origin, only rotated/resized). In practice this means the
endpoint is only callable once per world at a given `radiusM`: a second
call, with any prefix, still covers overlapping land and will conflict
with the first call's.

Each generated cell's `landType` is `water` either because the
water-aware generator itself classified it that way (a real water body
within the boundary, #2811) or — a safety-net upgrade pass kept
unconditionally, same as before — its center falls near a real pre-1916
water cell ingested into the older, coarser `geo_water_cells`
(`scripts/ingest-geo-data.mjs`, migrations/0128). Forward-generation
only, never retroactive.

Each generated cell's `biome` (#2371) is similarly set from real ingested
data in `geo_biome_cells` (migrations/0149) when its center falls near a
classified cell — `near_water`, `lowland`, `upland`, or `alpine` — rather
than staying `null`. Same forward-generation-only scope as `landType`
above, and never overwrites a `biome` a cell was already generated with.

Rate-limited to 20 attempts per 15-minute window, bucketed by the calling
admin's own user id (#2657).

### `POST /api/land-candidates/generate-ring`

Procedurally creates one gap-free band of class-1, 1,000 m² land candidates.
The generated wedge-shaped polygons use shared sampled edges, are centered on
their polygon centroids, and are deterministic for the same inputs. This is a
bounded dev-only generation primitive rather than a background job: `count`
must be between 3 and 100, and the complete ring is inserted atomically. Real
water along the ring's own circumference (#2821, below) can narrow a plot's
own polygon or split it into fragments around a water arc — each candidate's
own `areaM2` is always the shape's real computed area, so it's only ever
very close to the requested target, not bit-exact, once that happens — real
data in `geo_water_cells_fine` (#2805's real seed data, migrations/0167)
now actually triggers this for a ring whose circumference passes near
real water.

```json
{
  "prefix": "north-ring",
  "count": 12,
  "innerRadiusM": 100,
  "startAngleRad": 0,
  "distribution": "power-law"
}
```

`prefix` is required and supplies stable IDs such as `north-ring-001`.
`innerRadiusM` defaults to the current world radius and cannot be smaller than
it; `startAngleRad` defaults to zero. By default every candidate is a 1,000 m²
class-1 landlet. Set `distribution` to `power-law` to apply the specification's
authoritative class ratios: each larger class count is rounded down, leftovers
are assigned to class 1, and larger plot sizes are drawn uniformly within their
class. The prefix seeds those draws, making retries reproducible. Variable-area
wedges retain shared edges and exact requested polygon areas.

Candidates touching the current boundary materialize immediately. The response contains the candidates,
`materializedLandletIds`, `readyForGenerationCompletion`, and the calculated
inner and outer radii. The readiness flag is true when every ring candidate has
materialized and ring-wide completion can begin. Reusing a
prefix fails atomically with `409` rather than partially duplicating a ring.
Generation also returns `409` when the requested annular band would overlap an
existing land candidate. Exactly adjacent rings may share a boundary.
Because boundaries are polygonal samples rather than mathematical arcs,
adjacent rings must also use matching angular seams (the same fixed-size count
and start angle). A mismatched adjacent request returns `409` instead of
creating small geometric gaps or overlaps. Power-law rings generally require a
non-adjacent buffer because their seeded variable sizes change those seams.
To extend any existing ring without a buffer, set `adjacentToRingId` and keep
`count` equal to that ring's count. The backend derives the new inner radius,
start angle, distribution, and per-plot areas from the referenced ring, so even
power-law boundaries match exactly. Do not send `innerRadiusM` or
`startAngleRad` with this option. A missing adjacent ring returns `404`.
Each accepted band is also stored as a single ring reservation. A D1 trigger
enforces the same exclusion rule atomically, so concurrent requests cannot both
create overlapping rings after passing their application-level preflight.

Same real water-cell classification as `generate-mosaic` above (#2014): a
plot's `landType` becomes `water` instead of `buildable` when its center
falls near a real ingested water cell, regardless of `distribution` or any
explicit `landType` already set via `adjacentToRingId`-derived plots (this
only ever upgrades toward `water`, never downgrades one already requested).

Same real biome classification as `generate-mosaic` above (#2371): a
plot's `biome` is set from real ingested `geo_biome_cells` data when its
center falls near a classified cell, unless the plot was already generated
with an explicit `biome` (never overwritten).

Rate-limited to 20 attempts per 15-minute window, bucketed by the calling
admin's own user id (#2657) — not applied to the internal auto-growth call
path above, which has no admin user id to bucket on.

#### Higher-granularity water/river data (#2805)

`scripts/ingest-geo-data.mjs` also runs a second, finer-grained ingestion
pass (lakes at a higher sampling resolution than the coarse pass just
above, plus real USGS NHD river/stream flowlines — a water feature the
coarse pass never ingests at all) into a separate table,
`geo_water_cells_fine` (migrations/0156). `worker/lib/world-generation.js`
exposes two query helpers against it: `isWaterAtFinePoint(db, x, y)` (a
point-level lookup, same shape as `isNearWaterCell` above but at the fine
table's own sampling spacing — `worker/geoData.js`'s
`GEO_WATER_FINE_GRID_SPACING_M`, currently 5m) and
`fractionOfRegionWater(db, polygon)` (what fraction of a candidate
landlet polygon's own sampled area is water — the primitive a
"predominantly water" decision needs). `generate-mosaic` above now uses
both, via the water-aware generator described next — as does `generate-ring`
below, via the water-aware *ring* generator described further down
(#2821). Both still also run the coarse `isNearWaterCell`/
`applyRealWaterClassification` path as a safety net on top.

#### Water-aware, variable-size mosaic generator (#2806/#2810/#2811/#2812)

The actual replacement for `generateOrganicMosaic`'s old fixed equal-area
template, wired into `generate-mosaic` above. `worker/
weightedVoronoiGenerator.js` (`generateWeightedVoronoiTiling`, #2810) is
a pure, network/DB-free power diagram (weighted Voronoi) that tiles a
boundary into polygons converging on a list of target areas — e.g. from
`powerLawPlots` (`worker/landGenerator.js`), which already implements
#2806's own power-law size tiers. `worker/lib/water-aware-mosaic.js`
(`generateWaterAwareMosaic`, #2811) wraps it with real water data: it
clusters `geo_water_cells_fine` sample points within a boundary into
contiguous blobs (`fetchWaterBlobs`), feeds each blob in as its own
fixed, non-relaxing site in the same tessellation as the ordinary land
sites (so land cells genuinely relax away from real water through the
same power-bisector math that already keeps land cells from overlapping
each other, not just a classification pass after the fact), then flags
each finished cell `water` or `buildable` via `fractionOfRegionWater` (a
fixed water-blob cell is always `water`). A cell's stored polygon is
never reshaped against the real water boundary — only its `landType`
changes, the same coarse-path binary classification
`applyRealWaterClassification` already uses; genuine shoreline-following
polygon edges would need real water *polygon* geometry, not just the
sample-point grid this data is, and isn't attempted here.
`worker/lib/world-generation.js`'s `generateLandletMosaicCandidates`
(#2812) is the actual call site: it sizes a boundary disc via
`defaultMosaicBoundaryRadiusM` (or a caller-supplied `radiusM`), calls
`generateWaterAwareMosaic`, then shapes each cell into the same
candidate-row format `generateOrganicMosaic`'s own cells always had —
every other generator, and everything downstream of
`candidateRowFromLandlet`, never needs to know which generator actually
produced a candidate. `geo_water_cells_fine` now carries real seed data
(#2805's own NHD-service-outage follow-up, migrations/0167 — 300m radius,
matching `geo_water_cells`' own migration 0128 radius choice), so a real
`generate-mosaic` call near that area gets genuine water-aware shaping,
not just the coarse safety-net pass.

#### Water-aware ring generator (#2821)

The disc-tiling approach above (`generateWeightedVoronoiTiling`) can't be
reused directly for a ring: it clips a boundary by half-plane bisectors,
which only stays correct because clipping a convex region by any number
of half-planes is still convex. An annulus (a ring has a hole) is
fundamentally not convex — the straight line between two points on its
own inner edge passes outside the ring, through the hole — so forcing
the Voronoi core onto it risks a clip corrupting a cell into something
self-intersecting, and even a version that avoided that specific risk
couldn't guarantee its cell boundary lands exactly on the true inner
radius (a power-diagram cell edge is a polygon from half-plane
intersections, never a literal circle) — fine for water, where only the
*classification* matters, not fine for the ring's own inner edge, which
has to exactly abut already-materialized, already-owned land from an
earlier growth cycle.

`worker/lib/water-aware-ring.js` (`generateWaterAwareLandletRing`) solves
this a different way, keeping `generateLandletRing`'s own much simpler
1D angular-partition structure (every plot already shares one radial
band by construction, with only its angular width varying — no clipping,
no hole-topology risk at all) rather than forcing a 2D tessellation onto
it. `detectWaterArcs` scans the ring's circumference in fixed angular
slices (sampling real `geo_water_cells_fine` data, same "predominantly
water" threshold as the mosaic path) and merges adjacent water slices
into real fixed-position arcs; the land plots' own shared scale/outer
radius (via `ringAreaScale`'s now-generalized `angleBudget` parameter)
is then solved against whatever angular room is left once those arcs
are excluded, iterating (detect water in the current band → shrink
land's angular budget → grow the radius to compensate → re-detect
against the now-wider band) until the radius stops moving. Placement
then walks the circle once, inserting each water arc at its own fixed
position; a land plot whose own fixed width would straddle one gets
split into two or more smaller fragments around it (losing its exact
target-area match, an accepted approximation mirroring the mosaic
path's own "cell polygon never reshaped to the real shoreline" scope
decision) — the ring stays gap-free and non-overlapping regardless,
since every unit of angle around the full circle is always accounted
for by exactly one placed shape.

`generateLandletRingCandidates` (`worker/lib/world-generation.js`) is the
call site — the same function both `generate-ring` above and the
automatic growth path (`generateRingAtWorldBoundary`/
`maintainPrecomputeBuffer`, both via the shared `generateNextAutoRing`)
funnel through, so this one call-site swap covers all three at once. It
only takes this path for a *fresh* ring (`adjacentToRingId` unset) — the
`adjacentToRingId` reuse feature still calls the plain `generateLandletRing`
with the earlier ring's own exact per-plot areas/landTypes, since that
feature's whole point is reproducing another ring's own sequence
verbatim (for matching angular seams), which `generateWaterAwareLandletRing`'s
independent water-arc placement isn't built to preserve.

## Land candidate rings

### `GET /api/land-candidate-rings`

Requires a session logged in as an admin (`403` otherwise; `401` with no
session at all) — world-generation tooling, not public data, same as every
other `/api/land-candidates*`/`/api/land-candidate-rings*` endpoint (#1867).

Lists generated ring reservations in stable creation order. `limit` accepts 1
to 100 and defaults to 100. Follow the opaque `nextCursor` to fetch subsequent
pages without changing the page size requirements.

Set `adjacentToRingId` to list the derived outward child of one reservation.
Keep this filter unchanged while following `nextCursor`.

Each listed ring contains `ringId`, `innerRadiusM`, `outerRadiusM`, `candidateCount`,
`distribution`, `startAngleRad`, `adjacentToRingId`, and `createdAt`.
`adjacentToRingId` records the parent reservation when the ring was derived via
the adjacency option. This endpoint exposes the
reservation rather than repeating its potentially large candidate collection;
use the land-candidate listing to inspect individual plots.

### `GET /api/land-candidate-rings/:ringId`

Requires a session logged in as an admin (`403` otherwise; `401` with no
session at all), checked before the lookup — same as the listing above.

Fetches one generated ring reservation or returns `404`. The detail response
also includes `lifecycle` counts for stored, pending, and materialized
candidates plus generation-complete and greenbelt landlets. These counts make
it possible to determine whether ring-wide generation completion is ready
without loading every candidate. The detail response additionally includes
`adjacentChildRingId`, allowing a
ring chain to be traversed in either direction without scanning the listing.
Reservations are
read-only because deleting one independently of its candidate geometry would
make overlap protection incorrect.

Generated ring candidates are likewise immutable through the individual
candidate `PUT`, `PATCH`, and `DELETE` routes. D1 triggers also protect their
geometry from direct writes while still allowing lifecycle fields such as
`materializedAt` to advance normally. Generate a replacement ring under a new
prefix instead of editing or removing one member of a reserved band.

### `POST /api/land-candidate-rings/:ringId/generation-complete`

Requires a session logged in as an admin (`403` otherwise) — also called
internally, bypassing HTTP, by the automatic world-growth job (see
"Automatic world growth" under "World settings" above). Rate-limited to 20
attempts per 15-minute window, bucketed by the calling admin's own user id
(#2657) — like the session check, not applied to the internal call path,
which has no admin user id to bucket on. Marks every
materialized landlet in a generated ring complete with one bounded
D1 update. All candidates in the ring must already be materialized; otherwise
the endpoint returns `409` without changing any landlet. The operation is
idempotent, preserving existing `generatedAt` timestamps on retry. Completed
landlets remain `generating` until fully enclosed by the current world circle,
or become greenbelt and claimable immediately when already enclosed.

The response contains the ring reservation with updated lifecycle counts and
its complete landlet array.

### `GET /api/land-candidates`

Requires a session logged in as an admin (`403` otherwise; `401` with no
session at all) — same as every other `/api/land-candidates*`/
`/api/land-candidate-rings*` endpoint (#1867). Pre-release land data (a
candidate's exact polygon/center/area/class/metadata before it's released
into the world as a real landlet) is not public.

Lists candidates in stable creation order. `materializedAt` is null while a
candidate is waiting and is set once its landlet begins generating.

Optional query parameters:

- `state`: filters to `pending` candidates that have not started generation or
  `materialized` candidates whose landlets are generating.
- `ringId`: filters to candidates belonging to one procedurally generated ring.
  Manually queued candidates have a null `ringId` in their response.
- `limit`: page size from 1 to 100; defaults to 100.
- `cursor`: opaque `nextCursor` value from the preceding page.

The response includes `nextCursor`, which is `null` after the final page. Keep
the same `state` and `ringId` filters while following a cursor.

```json
{
  "candidates": [],
  "nextCursor": null
}
```

### `GET /api/land-candidates/:landletId`

Requires a session logged in as an admin (`403` otherwise; `401` with no
session at all), checked before the lookup — same as the listing above.

Fetches one candidate or returns `404`.

### `DELETE /api/land-candidates/:landletId`

Removes a pending candidate that has not started generation. This supports
correcting or replacing queued procedural-generation output before the world
circle reaches it. Materialized candidates already have a corresponding
generating landlet and return `409` instead of deleting either record.

Rate-limited to 20 attempts per 15-minute window, bucketed by the calling
admin's own user id (#2657).

Response:

```json
{
  "deleted": true
}
```

### `PUT /api/land-candidates/:landletId`
### `PATCH /api/land-candidates/:landletId`

Corrects a pending candidate's `name`, `areaM2`, `center`, `landClass`,
`landType`, `biome`, `polygon`, or `metadata` before generation begins. The current
implementation merges request fields with the existing candidate before
validation. The route ID cannot be changed. Materialized candidates return
`409`; their geometry is already represented by the corresponding generating
landlet.

As with candidate creation, moving or reshaping a pending candidate so it now
overlaps the current world circle immediately materializes it. The response
contains both `candidate` and `landlet`; `landlet` is null if it remains queued.

Rate-limited to 20 attempts per 15-minute window, bucketed by the calling
admin's own user id (#2657).

### `POST /api/land-candidates`

Queues a candidate using the same `name`, `areaM2`, `center`, `landClass`,
`landType`, `biome`, `polygon`, and `metadata` fields as a landlet. `landType`
defaults to `buildable` and must be `buildable` or `water` (same
`landletLandType` validation as the landlet endpoint above). `biome` (#2369)
defaults to `null` and must be a string or `null` — no fixed enum yet, same
as the landlet endpoint's own `biome` field. Unlike
`generate-ring`/`generate-mosaic` above (#2014), this endpoint never
auto-classifies anything from real geo data — it only ever stores whatever
`landType`/`biome` the caller explicitly passes, since it takes arbitrary
admin input rather than a self-consistent generator's own output. If it
already overlaps the current world circle, the API immediately creates its
generating landlet,
carrying the candidate's own `landType`/`biome` into it rather than
defaulting the materialized landlet to `buildable`/`null` regardless of the
candidate's own values. Otherwise it remains lightweight until a later
expansion first overlaps it.

The `201` response contains both `candidate` and `landlet`; `landlet` is null
while the candidate remains queued.

Rejects with `409` if the candidate's footprint would overlap any existing
landlet or land candidate (#570) — the same check `generate-mosaic` already
applies to its own generated cells, extended here since this endpoint takes
arbitrary admin input rather than a self-consistent generator's output. A
candidate with no explicit `polygon` is treated as a circle of radius
`sqrt(areaM2 / π)` around its `center`, matching how the rest of the backend
(`landletMinWorldRadius`/`landletMaxWorldRadius`) already reads such a row —
not an unchecked zero-area point.

Rate-limited to 30 attempts per 15-minute window, bucketed by the calling
admin's own user id (#2657) — higher than this section's other buckets
since `worker/worker-api.test.js`'s own land-candidate test suite exercises
this specific endpoint most heavily.

### `POST /api/land-candidates/batch`

Atomically queues between 1 and 100 candidates for efficient world-generation
work. The request wraps candidate objects matching the single-create endpoint:

```json
{
  "candidates": [
    {
      "landletId": "generated-001",
      "name": "Generated 001",
      "areaM2": 1000,
      "center": { "x": 50, "y": 0 },
      "polygon": []
    }
  ]
}
```

All candidates are validated before the D1 batch executes. IDs must be unique
within the request, and any database conflict rolls back the complete batch.
Candidates already overlapping the current world circle are materialized as
generating landlets in the same batch. The `201` response returns all created
`candidates` and a `landlets` array containing only those materialized
immediately.

Rejects the whole batch with `409` (#570) under the same overlap rule as the
single-create endpoint above — checked against existing land *and* against
the other candidates in the same batch request, since a manually-submitted
batch (unlike `generate-mosaic`'s own output) isn't guaranteed internally
non-overlapping.

Rate-limited to 20 attempts per 15-minute window, bucketed by the calling
admin's own user id (#2657).

## Landlets

Landlets are the first persistent world/plot records. They currently support
dev-only CRUD so future plot selection, greenbelt availability, and generation
state can build on a stable backend shape.

### Landlet object

```json
{
  "landletId": "starter-landlet",
  "name": "Starter landlet",
  "areaM2": 1000,
  "center": {
    "x": 0,
    "y": 0
  },
  "status": "claimed",
  "ownerBuilderId": null,
  "landClass": 1,
  "landType": "buildable",
  "biome": null,
  "polygon": [],
  "generatedAt": null,
  "claimableAt": null,
  "activeVersionId": null,
  "metadata": {},
  "createdAt": "2026-07-29T07:30:06.519Z",
  "updatedAt": "2026-07-29T07:30:06.519Z"
}
```

### `GET /api/landlets`

Lists landlets in stable creation order. Results are cursor-paginated so the
growing world does not require an unbounded D1 read.

Optional query parameters:

- `status`: filters by exact status (`greenbelt`, `claimed`, or `generating`).
- `ownerBuilderId`: filters by placeholder builder owner ID. The value `me` means the signed-in builder's own
  id, read from the session (`401` without a session, `403` with `verificationRequired` before age
  attestation and card or ID verification, like every builder-owned call), so a client can ask for its own
  lándlets without first reading `GET /api/builders/me` (#3873).
- `limit`: page size from 1 to 100; defaults to 100.
- `cursor`: opaque `nextCursor` value from the preceding page.

The response includes `nextCursor`, which is `null` after the final page. Keep
the same `status` and `ownerBuilderId` filters while following a cursor.

```json
{
  "landlets": [],
  "nextCursor": null
}
```

### `GET /api/landlets/:landletId`

Fetches one landlet.

Every landlet record (this route, the list, and `PUT`/`PATCH`) carries
`wordmarkStyle` and `wordmarkColors` (#3781): the builder's chosen lettering and
colour pair for the lándlet's name, as ids from `shared/wordmark-set.js`, the one
definition the Worker and the client both read. Both default to `"default"`.
The owner sets them with `PATCH /api/landlets/:id`; an id outside the set is
refused with `400` and a plain message. They ride on the record shoppers already
fetch, so there is no extra request.

### `GET /api/far-placements?tile=x,y`

Public, read-only (#3417). Every placement on every landlet whose centre lies in
one 512 m world tile (`tile` = whole-number indices; landlet centre / 512,
floored), in a compact form for drawing distant landlets from the shared far
product models. Responds `{ tile: {x, y, sizeM}, templates: [productId, ...],
landlets: [{ id, cx, cy, items: [[templateIndex, x, y, z, rotX, rotY, rotZ,
scale, crop?], ...] }] }`; positions are landlet-local (add `cx`, `cy`), and
`crop` appears only when set. Published versions are used, falling back to the
draft; suspended builders' landlets and delisted or suspended-seller products
are left out. `400` for a malformed or out-of-world tile. Cached at the edge
for 60 s (`x-far-placements-cache: hit|miss`); activating a landlet version,
Make greenbelt, admin reassign-owner, builder or account deletion, an auction
resolving, an account suspension and its lifting, a seller's placements removed at
suspension or closure, a delisted product and a flagged product's placements
removed everywhere drop the tile's entry in the same data centre (#4147), other changes
show within the TTL. A Shop that is open reads each tile in range again every two
minutes (src/shop/farView.js `TILE_REFRESH_MS`), so an emptied landlet leaves its
far view without a reload.

Decisions recorded for this read (#3417):

- **Freshness.** Draft edits (and restoring an archived version or a draft) are
  not wired to invalidate the cache; they reach far view within the 60 s TTL.
  (Suspensions, closures, delistings and moderation removals are, since #4147.) The cache (`caches.default`) is per data
  centre, so an explicit drop could only ever help the one data centre that
  handled the write and every other one would wait out the TTL anyway; more than
  twenty write paths (every placement edit, plus the suspension and delist
  cascades) would carry that call for no change in the worst case. Anyone near
  the content reads the uncached per-landlet lists, which change immediately, so
  the lag only affects a distant silhouette.
- **No rate limit.** The sibling public landlet reads have none, and the limiter
  itself is a D1 write per call, which costs more than the one indexed read it
  would protect. A repeat read is a cache hit and costs no query, and a tile
  index beyond 1,000 either way is refused with `400` before any query.
- **Size.** An 829-item landlet of one product is about 22.8 KB of JSON (27.5
  bytes per item) and about 3.3 KB gzipped.
- **Cost on the free tier.** Edge cache: no KV or R2 reads or writes. A miss is
  one D1 query reading the tile's placements (plus index lookups for the product
  visibility check); a hit reads nothing. With one miss per tile per data centre
  per TTL at most, a continuously requested, dense tile costs roughly its row
  count times 1,440 reads per day per data centre. Clients should therefore read
  a tile when it comes into range, not poll it. Raise
  `FAR_PLACEMENT_CACHE_TTL_S` if real traffic ever approaches the daily D1 read
  allowance.

Client side (#3477, #3418): `src/shop/farViewPlan.js` chooses what the far view
draws from these tiles. Landlets the normal loader has loaded are left out (no
double draw); an item narrower than 1 CSS pixel on screen is dropped
(`FAR_VIEW_MIN_PX`); and a phone-class device keeps at most 4,000 far instances
and 400,000 far triangles in view, the smallest on screen dropped first. Tiles
within 2,500 m of the avatar are read, nearest first, once when they come into
range.

Drawing (#3478): `src/shop/farView.js` loads each product's far model once
(`loadFarViewSource`: far, else mid, else the full model of a product with no
reduced version) and draws every distant placement of it with one
`InstancedMesh` per part, across all landlets in view, built through the
frame-budgeted world queue, largest on screen first. Placements use the
landlet's centre plus its `elevationM`, the same transform the loaded landlet's
group applies. A landlet the normal loader has started loading is left out of
the far draw; the smooth hand-over is #3479.

### `POST /api/landlets`

Creates a landlet. `landletId` is optional; if omitted, the Worker generates
one. Creating an unowned landlet (`ownerBuilderId` omitted or `null` —
`status: greenbelt`/`generating`) stays unauthenticated dev/world-generation
tooling, same as `PUT`/`PATCH` on one (see that endpoint's own notes).
Creating one with a non-null `ownerBuilderId` requires a session (`401`
without one) and only ever as *yourself* — `403` unless `ownerBuilderId`
matches the calling account's own builder id. This mirrors `PUT`/`PATCH`'s
existing ownership gate rather than introducing a new one: without it,
anyone could fabricate an already-claimed landlet (any polygon, any
location) under any builder's id straight from the request body, bypassing
every invariant `POST .../claim` enforces.

On this self-claim path (`ownerBuilderId` set to yourself, `status:
"claimed"`) the request's own `areaM2` is ignored and always overwritten
with the real fixed buildable-footprint constant (1000) before the
landlet is stored (#825) — the real buildable interior always comes from
that same fixed constant regardless of a landlet's own stored `area_m2`
(see "Vertical construction" below), so trusting a client-supplied value
here let it be set arbitrarily low, making every subsequent level add
(billed against the landlet's own `area_m2`) cost almost nothing against
the land cap. `POST .../claim` (the real player-facing claim flow) never
accepted a client-supplied area at all, so this only closes a gap in this
lower-level creation path, not a change to normal claiming.

Request body example:

```json
{
  "landletId": "dev-greenbelt-001",
  "name": "Dev greenbelt 001",
  "areaM2": 1000,
  "center": {
    "x": 20,
    "y": 0
  },
  "status": "greenbelt",
  "ownerBuilderId": null,
  "landClass": 1,
  "landType": "buildable",
  "polygon": [
    { "x": -15.811, "y": -15.811 },
    { "x": 15.811, "y": -15.811 },
    { "x": 15.811, "y": 15.811 },
    { "x": -15.811, "y": 15.811 }
  ],
  "generatedAt": null,
  "claimableAt": null,
  "metadata": {}
}
```

Required fields:

- `name`
- `areaM2`

Validation notes:

- `name` must be 100 characters or fewer (#964).
- `areaM2` must be greater than zero.
- `center.x` and `center.y` default to `0` and must be finite numbers.
- `status` defaults to `greenbelt` and must be `greenbelt`, `claimed`, or
  `generating`.
- `landClass` defaults to `1` and must be a positive integer.
- `landType` defaults to `buildable` and must be `buildable` or `water`.
  Deliberately a separate field from `status` (see migrations/0064's own
  comment for why) — a `'water'` landlet still goes through the ordinary
  `generating` -> `greenbelt` lifecycle for rendering/geometry purposes
  (docs/SPEC.md §1's "Macro-geography"), it just can never become `claimed`
  (`POST .../claim` rejects it with `409`, see below). Nothing in world
  generation produces a `'water'` landlet yet — this field exists so the
  claim system and data model are ready for whenever it does.
- `biome` (#2369, sub-issue of #2368's macro-geography follow-up) defaults
  to `null` and must be a string or `null` — deliberately no fixed enum
  yet, unlike `landType`'s closed `buildable`/`water` set, since the real
  classification values are a separate, not-yet-built sub-issue's own
  design call. Nothing produces a real value yet either; this field exists
  so the data model is ready for whenever it does, the same scope cut
  `landType` made before #219/#220 shipped its own consumers.
- `polygon` defaults to an empty array and holds at most 100 points (#964).
  When present, each point must contain finite `x` and `y` values in meters.

Rate limits: the unowned/greenbelt creation path (unauthenticated) is
throttled per client IP; the self-claim path (`ownerBuilderId` set to
yourself) is throttled per builder (#964, #799).

### `POST /api/landlets/:landletId/claim`

Requires a session (`401` without one). Claims an available greenbelt landlet
for the calling account's own builder profile — no body needed at all;
`builderId` is derived entirely from the session, never from a
client-supplied field (see "Authorization model" above), since claiming "as"
a builderId the caller merely typed in would let anyone claim land on
another builder's behalf just from their publicly-visible ID. This is the
preferred way to perform the initial ownership transition instead of
changing `status` and `ownerBuilderId` independently with the generic update
endpoint.

The claim is a conditional database update: the landlet must still have
`status: "greenbelt"`, must have no owner, must have `landType: "buildable"`
(a `"water"` landlet — docs/SPEC.md §1's "Water cannot be owned" — always
`409`s with a dedicated message, checked before the generic conflict
reasons), and the builder must not already own a claimed landlet. This
preserves the MVP rule that each builder can claim one
free *starter* landlet even when two requests arrive close together — it's
purely an application-level check now (migration 0058 dropped the partial
unique D1 index that used to enforce it for every write path), because a
builder legitimately ends up owning more than one claimed landlet once they
win a land-acquisition auction (docs/SPEC.md §0/§5) on top of their starter
one, and the DB-level version blocked that too.

A claimed landlet with its own **active** auction on it doesn't count
against this lock once the seller has committed to giving it up (#199): a
`startingBidCents: 0` auction is that commitment from the instant it
starts (see "Land acquisition auctions" below), so it stops locking
immediately; any other starting bid becomes the same commitment as soon as
the auction's first bid lands, since a bid guarantees the land eventually
transfers either way. The seller keeps nominal ownership (and the landlet
stays `status: "claimed"`, owned by them) for build/display purposes until
the auction actually resolves — this only changes *claim eligibility*, computed
live from the auction/bid data already on hand (`LANDLET_RELEASED_VIA_AUCTION_SQL`
in `worker/index.js`), not anything stored on the landlet itself.

Returns the newly claimed landlet. Errors are:

- `401` when nobody is logged in.
- `404` when the landlet does not exist.
- `409` when the landlet is unavailable or the builder already owns a claimed
  landlet.

### `POST /api/landlets/:landletId/make-greenbelt`

Admin-only (`403` otherwise), rate-limited with reassign-owner's budget (#4075).
Returns a **claimed** lándlet to the greenbelt (`409` if it is already greenbelt, or
if an auction is active on it: let it end or cancel it first). Unlike the release in
builder deletion, nothing is lost silently: every placed item (with community sign
posts and calendar events) is copied into a saved layout in the previous owner's
account, then items, versions, levels and sold-out markers are cleared, the land cap
is recomputed, the previous owner gets a notification, and `landlet_made_greenbelt`
is written to the admin log. Response: `{ landlet, savedLayoutId (null when nothing
was placed), savedInstanceCount }`.

### `POST /api/landlets/:landletId/reassign-owner`

Admin-only (`403` without an admin session — see "Admin role" under
"Authorization model" above). Rate-limited to 20 attempts per 15-minute
window, bucketed by the calling admin's own user id (#2669). Moves a
**currently claimed** landlet directly to a different builder, bypassing
the normal claim/auction flow (#1177) — e.g. to correct a mistaken claim
or handle a support request.
Request body: `{ "ownerBuilderId": "<target builder id>", "cancelActiveAuction"?: boolean }`.

An **active auction on the landlet blocks the reassignment** by default
(#1711, owner decision 2026-10-13) — without this, `resolveAuction` could
later transfer the landlet again (to a winning bidder) or release it to
greenbelt (on an unsold `$0` auction), silently undoing the admin's
reassignment hours or days later while still crediting the stale previous
owner. The `409` response in this case carries the conflict's own details
so a caller can decide what to do next: `{ "error": "...", "activeAuction":
{ "auctionId", "startingBidCents", "highBidCents" (`null` with no bids),
"bidderCount" (distinct bidders), "endsAt" } }`. Passing
`cancelActiveAuction: true` cancels that auction (`status: "ended"`,
`winningBidId` left `null` — the same shape as an auction that ended with
no winner) and performs the reassignment in the same write, rather than
requiring two separate, independently-racy calls. No bid ever actually
debits a bidder's `higglesBalanceCents` up front (`POST /auctions/:id/bids`
only holds a live-computed amount against their balance/land cap —
`resolveAuction` is what actually debits, at settlement time), so there is
no currency to refund on cancellation — bidders are only notified that
their bid no longer stands. `cancelActiveAuction: true` is a harmless no-op
when the landlet has no active auction.

The transfer is the same conditional-update idiom `POST .../claim` uses:
it only lands if the landlet is still `status: "claimed"` and still owned
by the builder this request read, the target builder doesn't already own
a claimed landlet (the same one-claimed-landlet-per-builder invariant
`POST .../claim` enforces — an admin can move ownership around, but not
past this), **and** the target builder's land cap can actually cover the
landlet's area (`409 "Target builder's land cap can't cover this
landlet"` otherwise), **and** there's no active auction on the landlet
unless `cancelActiveAuction: true` was passed. Land cap is a hard rule
with no admin override, including here (#1281, owner decision
2026-10-13) — the same atomic "fold a live land-cap check into the
transfer's own `WHERE`" idiom `resolveAuction`'s winner-transfer already
uses, so two concurrent reassignments onto the same new owner can't both
pass against a stale snapshot. Only the transferred landlet's own area
counts against the cap, never any `landlet_levels.cap_consumed_m2` it had
under the previous owner — those levels are always deleted as part of
this same write (see below), so they never reach the new owner to begin
with. The active-auction check is folded into the same `WHERE` for the
same reason: a new auction starting in the gap between this request's
own pre-check and the write must still block (or get cancelled, if
`cancelActiveAuction` was set) rather than slip through on a stale read.

Same as every other ownership-change path (see "Ownership-change cleanup"
below), this clears the landlet's `placed_instances`, `landlet_versions`,
and `landlet_levels` as part of the same write, so the new owner starts
with an empty landlet rather than inheriting the previous owner's build —
and recomputes the new owner's land cap/owned-area immediately afterward
(non-blocking — the transfer itself is already blocked above when it
would put the new owner over cap; this just keeps `GET /api/builders`'s
own displayed numbers accurate right away).

Notifies both affected builders once the transfer lands (#1494) — the
previous owner that the landlet was reassigned away from them (noting the
auction cancellation too, when one happened), the new owner that it's now
theirs to build on — fired via `fireNotifications` after the write
commits, same as `resolveAuction`'s own `auctionWinnerNotifications`
(#1122). When an auction was cancelled, every distinct bidder on it is
notified too that their bid no longer stands.

Errors are:

- `403` without an admin session.
- `404` when the landlet or the target builder does not exist.
- `409` when the landlet isn't currently claimed, the target already owns
  it, the target already owns a different claimed landlet, the target's
  land cap can't cover the landlet, the landlet has an active auction and
  `cancelActiveAuction` wasn't set, or the landlet changed concurrently
  since this request's own read of it.

### `POST /api/landlets/:landletId/generation-complete`

Admin-only (`401`/`403` otherwise) — same as its ring-level sibling,
`POST /api/land-candidate-rings/:ringId/generation-complete`. Rate-limited
to 20 attempts per 15-minute window, bucketed by the calling admin's own
user id (#2669). Records that asynchronous generation work has completed.
The endpoint is idempotent: retries return the existing landlet once
`generatedAt` is set.

Generation completion and geometric enclosure are independent requirements. If
the world circle already fully encloses the landlet, completion immediately
makes it greenbelt and claimable. Otherwise it remains `generating` with a
`generatedAt` timestamp until a later world expansion encloses it. Calling this
endpoint for a landlet that is neither generating nor already complete returns
`409`.

### `PUT /api/landlets/:landletId`
### `PATCH /api/landlets/:landletId`

Once a landlet has an owner, requires a session logged in as that owner
(`403` otherwise) — an unowned (greenbelt/generating) landlet stays open to
unauthenticated requests, since this generic endpoint's real usage is
admin/world-gen tooling, not the player-facing claim/build flow. Updates a
landlet. The current implementation merges request fields with the existing
landlet before validation, except `ownerBuilderId`: that field is always
force-preserved at its existing value regardless of what the request body
sends, the same way `PUT /api/catalog/:templateId` never reassigns
`sellerId` — reassigning ownership only happens through claim or auction
resolution. For the same reason, on an unowned landlet `status` is also
force-preserved at its existing value regardless of what the request body
sends — otherwise an unauthenticated caller could flip a landlet to
`status: "claimed"` with no owner ever assigned, permanently removing it
from the claimable pool with no way back. Claimed-state transitions only
ever happen through claim or auction resolution too.

The write itself is guarded on `status`/`ownerBuilderId` still matching what
this request originally read, so a claim (or auction resolution) landing
concurrently can't be silently clobbered back to the stale unowned values
this request pinned them to — a lost race returns `409` instead of the `200`
it would otherwise report despite having reverted the claim underneath it.

`name` must be unique across every landlet in Higglehaven, case-insensitively
(not just unique within one builder's own holdings) — a rename that collides
with another landlet's name returns `409` with a message explaining why.
On the owned branch, this endpoint is now rate-limited per owning builder
(the "My Lands" rename UI, #1150, gave it a real, repeatable, owner-facing
write affordance it never had before). The unowned/world-gen branch is
separately rate-limited per client IP (`LANDLET_UNOWNED_PATCH_RATE_LIMIT_MAX`,
#1478) — the same unauthenticated-flood gap #964 closed for
`POST /api/landlets`.

### `DELETE /api/landlets/:landletId`

Once a landlet has an owner, this always fails with `409` — this raw delete
has no cascade cleanup for placed instances/version history (unlike
`DELETE /api/builders/:builderId`'s careful release path), so even the true
owner using it would corrupt data; release land via deleting the builder or
losing an auction instead. Deletes an unowned landlet outright, with no
session required (see the note on `PUT`/`PATCH` above for why) — guarded the
same way against a concurrent claim landing first, returning `409` instead
of deleting land out from under its brand-new owner.

Response:

```json
{
  "deleted": true
}
```

## Live landlet layout

### `GET /api/landlets/:landletId/live`

Returns the layout selected for the shopper-facing landlet without exposing the
builder's mutable draft. The response includes the landlet, a `published`
boolean, active version metadata, and the snapshotted instances (their
position/rotation are fixed; each product itself is the seller's live template,
so a seller's later edit shows here too, #797).

When no version has been activated yet, the endpoint still returns `200` with
`published: false`, `version: null`, and an empty `instances` array. Once a
version is active, draft edits do not affect this response until the builder
explicitly activates another saved version.

```json
{
  "published": true,
  "version": {
    "versionId": "7f49dfe8-3a5d-4a40-8d0e-a8fabfbddc92",
    "versionNumber": 1,
    "name": "Tree by the entrance",
    "instanceCount": 1
  },
  "instances": [
    {
      "instanceId": "versioned-tree",
      "templateId": "placeholder-tree",
      "x": 3,
      "y": 4,
      "z": 0,
      "rotationZ": 0.5
    }
  ]
}
```

## Landlet drafts

The draft endpoints provide a landlet-scoped alternative to issuing one request
per placed instance. They operate on the same mutable `placed_instances` rows
used by the individual instance CRUD endpoints.

### `GET /api/landlets/:landletId/draft`

Returns all mutable draft instances for the landlet.

### `PUT /api/landlets/:landletId/draft`

Requires a session logged in as the landlet's owner (`403` otherwise) —
there's no `builderId` field on this endpoint to spoof in the first place,
so ownership is resolved through the landlet itself. Atomically replaces
the complete mutable draft. The request body is:

```json
{
  "versionName": "Initial furnished draft",
  "versionMetadata": {},
  "instances": [
    {
      "instanceId": "draft-tree",
      "templateId": "placeholder-tree",
      "x": 1,
      "y": 2,
      "z": 0,
      "rotationZ": 0.25
    }
  ]
}
```

`landletId` values supplied on individual entries are ignored in favor of the
route landlet. Instance IDs must be unique within the request, and a request may
contain at most 250 instances. An empty array clears the draft. D1 applies the
draft replacement and version layout snapshot as one batch, so a validation
or foreign-key failure leaves both the previous draft and version history
intact. `versionName` and `versionMetadata` are optional; the default name is
`Version N`. `versionName` is capped at 100 characters (`400` past that,
#480 — see the versions endpoint below for why). Rate-limited per builder
(20 per 15-minute window, `429` past that, #796) — every call creates a new
version snapshot as a side effect (see "Landlet versions" below), the same
per-owner ceiling `POST .../versions` itself uses, since both write paths
share one `landlet-version:<builderId>` bucket.

**Suspended sellers' products (#3034):** an instance that is new to the draft
(or switches template) and whose template belongs to a seller under an active
suspension is skipped rather than failing the whole save, so "Restore to
Editor" of an older version still works. Skipped items are not written to the
draft or the version snapshot, and are listed in the response's
`skippedInstances` (`[{ instanceId, templateId }]`, empty when none) so the
client can tell the builder. `POST /api/instances`, `POST/PUT
/api/instances/batch`, and a template swap via `PUT/PATCH /api/instances/:id`
reject the same case with `400` ("...its seller is suspended.").

**Upsert, not delete-then-recreate:** the replacement is an upsert keyed on
`instanceId` (an `INSERT ... ON CONFLICT(instance_id) DO UPDATE`), with a
real `DELETE` only for instance IDs genuinely absent from the new array —
not a blanket delete-everything-then-reinsert. This matters because
`sign_posts`/`calendar_events` both cascade-delete on their own
`instance_id` ("Community signs"/"Community calendar" below): a plain
delete-all would silently wipe every post and event on the landlet on
*every* draft save, even for an instance that kept the exact same
`instanceId` across the save (the common case — a builder nudging an
existing sign's position, say) and so looked untouched in the response.
Resending an unchanged `instanceId` now updates that row in place instead,
leaving its posts/events alone; only actually dropping an `instanceId`
from the array deletes it (and, correctly, cascades away whatever was
posted to it). The request's `isCommunitySign`/`isCommunityCalendar` per
instance are written through on both the insert and the update path — an
earlier version of this endpoint dropped both back to `false` on every
save regardless of what a prior `PATCH /api/instances/:id` had set.

`groupId` (#2968) follows the exact same ownership-verified rule `POST`/
`PUT /api/instances/batch` already documents above: honored only on a
fresh insert (never on the update path — an existing row's `groupId` stays
changeable only via `POST /api/instances/group`/`ungroup`, per #2764), and
only when the caller already owns at least one other instance currently
carrying that same `groupId`; any other value is silently treated as
`null`. This is what lets "Restore to Editor" (below) bring back an old
version's own grouping instead of ungrouping everything on restore,
without letting a crafted request attach a recreated instance to a group
it was never part of.

Every successful save creates a version, including a save with an empty array.
The response contains both the replacement `instances` and new `version`
metadata. SQLite JSON expansion inserts the validated instance array in one
statement, keeping the atomic draft-and-snapshot batch to five D1 statements
(the first being #415's own leading ownership/concurrency guard) regardless
of draft size for free-tier efficiency. Separately, #1695 adds up to two more
individual `DELETE` statements per instance whose `isCommunitySign`/
`isCommunityCalendar` flips `true` → `false` in the same save (the #1022
unflag-cleanup, applied here same as the single-instance and batch instance
endpoints) — not part of the atomic batch above, and scaling with how many
instances flip those flags in one save.

Individual instance CRUD calls remain low-level editing operations; this draft
replacement endpoint is the explicit save boundary that guarantees version
history.

## Landlet versions

Landlet versions are layout snapshots of a landlet's placed instances: where each
product sits and how it is rotated is fixed once saved, but the product itself
stays the seller's live template (#797): a seller may change it at any time, and
the builder is notified (`notifyBuildersOfDimensionChange` covers both the draft
and the landlet's active version, one notification per builder with the larger
of the two copy counts per landlet). The
mutable `placed_instances` rows remain the builder's current draft, while a
landlet's `activeVersionId` points at the snapshot intended for shoppers.

**Frontend wiring:** the Settings modal's Build tab (`renderBuildSettingsSection`
in `src/build/scene.js`) is the only UI surface for any of this. "Publish" saves the
current draft as a new version and activates it in one step (the common
case); each history row also offers "Set Live" (activate that version alone,
`POST .../activate`, current draft untouched) and "Restore to Editor"
(`PUT .../draft` with that version's own `instances`, replacing the live
draft — confirmed first, since it replaces what is in the editor; the client first saves
that layout as a version of its own (`Before restoring "<name>"`, #4675, because the version the draft
replacement writes is the restored layout, not the one it replaced), so nothing is lost).
Shop mode (`loadShopLandletInstances`) renders a landlet's active version
when `activeVersionId` is set, and falls back to the live draft
(`GET /api/instances`) when it's `null` — i.e. a landlet that's never been
published shows shoppers the same thing a builder currently sees, which is
also what every landlet did before this feature existed.

### `GET /api/landlets/:landletId/versions`

Lists snapshot metadata newest-first. Each record includes `versionId`,
`versionNumber`, `name`, `instanceCount`, `metadata`, and `createdAt`.

Optional query parameters:

- `limit`: page size from 1 to 100; defaults to 100.
- `cursor`: opaque `nextCursor` value from the preceding page.

The response includes `nextCursor`, which is `null` after the oldest version.

### `POST /api/landlets/:landletId/versions`

Requires a session logged in as the landlet's owner (`403` otherwise).
Saves the landlet's current placed instances as a new layout snapshot.
Rate-limited per builder (20 per 15-minute window, `429` past that, #796),
sharing the same `landlet-version:<builderId>` bucket as `PUT .../draft`
above — each save duplicates every placed instance into a new
`version_instances` snapshot, so an unthrottled caller could otherwise grow
storage without bound.
`name` and `metadata` are optional; omitted names default to `Version N`.
`name` is capped at 100 characters (`400` past that, #480) — the same
`labelValue`/`optionalLabelValue` short-label cap already applied to
`authorLabel`/`buyerLabel` (#337) and bundle `name` (#358); a version's
`name` is echoed straight into the Version History panel and the live
landlet's own UI, same exposure those fixes closed off elsewhere. The
draft-save endpoint's own `versionName` (above) gets the identical cap.

```json
{
  "name": "Tree by the entrance",
  "metadata": {}
}
```

Returns `201` with the newly created version metadata.

Version numbers are allocated inside the same atomic D1 batch that creates the
snapshot. Concurrent saves for one landlet therefore receive distinct,
sequential numbers rather than racing on a number calculated by an earlier
standalone read.

### `GET /api/landlets/:landletId/versions/:versionId`

Returns version metadata plus its snapshotted `instances` array. Later edits or
deletions in the mutable draft do not alter this array. Each instance's
`isCommunitySign`/`isCommunityCalendar` are captured in the snapshot too
(`migrations/0060`, mirroring how `0034`/`0036` carried `crop`/`scale` into
`version_instances` alongside `placed_instances` — `0041`/`0042` had added
the two flag columns only to `placed_instances`, so every published/live
landlet lost its community signs and calendars entirely until this closed
the gap) — a sign flagged in the draft stays flagged once published, and
`GET /api/landlets/:landletId/live` (above) reflects it. `groupId` is
captured the same way (`migrations/0171`) — a version snapshot, and the
archived-version mirror `0140` established for a reclaimed landlet, now
remember which instances were grouped together at save time, instead of
every restore silently ungrouping everything (#2968).

### `POST /api/landlets/:landletId/versions/:versionId/activate`

Requires a session logged in as the landlet's owner (`403` otherwise).
Moves the landlet's active-version pointer to an existing snapshot belonging to
that landlet. This endpoint does not overwrite the builder's current draft.
The response includes both the updated landlet and selected version metadata.

**Frontend wiring (#4094):** Settings > Build draws a closed "From an earlier lándlet" row under Version history, only when the builder has an archived version; each row's "Add to my versions" calls the restore route for the lándlet being built on, then redraws Version history.

### `GET /api/builders/me/archived-versions`

The signed-in builder's own archived lándlet versions (#4094): the versions the no-bid inactivity
release moved off a lándlet instead of deleting (`archived_landlet_versions`, migrations/0140). Newest
first; `limit` 1 to 100, default 100. Each record has `versionId`, `sourceLandletId` (informational, may be
`null`), `versionNumber`, `name`, `instanceCount`, `metadata` and `createdAt`. Only the caller's own
versions are listed. `401` without a session.

### `POST /api/builders/me/archived-versions/:versionId/restore`

Body `{ "landletId": "..." }`: copies the archived version's items onto a lándlet the caller owns, as a
**new saved version** (`201`, `{ version }`, named `Restored: <name>`, its `metadata` carrying
`restoredFromArchivedVersionId`). It never changes the lándlet's live draft or its active version: the
builder then uses that lándlet's own version history ("Restore to Editor", "Set Live", each with its own
confirmation). `404` for an archived version that is not the caller's (the same answer as one that does not
exist), `403` for a lándlet the caller does not own. Rate-limited in the same per-builder bucket as
`POST .../versions`.

## Placed instances

Placed instances represent objects placed into a landlet from catalog templates.
Their response shape intentionally includes both `instanceId` and `id` so the
frontend can bridge from the original localStorage instance shape during the
migration.

### Placed instance object

```json
{
  "instanceId": "2ddc1202-30d5-48fe-9ba3-8a8a7d9d9c8a",
  "id": "2ddc1202-30d5-48fe-9ba3-8a8a7d9d9c8a",
  "landletId": "starter-landlet",
  "templateId": "placeholder-tree",
  "x": 1.25,
  "y": -2.0,
  "z": 0.0,
  "rotationZ": 0.5,
  "label": null,
  "crop": {},
  "scale": 1,
  "isCommunitySign": false,
  "isCommunityCalendar": false,
  "groupId": null,
  "createdAt": "2026-07-29T07:30:06.519Z",
  "updatedAt": "2026-07-29T07:30:06.519Z"
}
```

`crop` holds per-axis length overrides (e.g. `{ "x": 0.6 }`) for a template
that declares itself extensible — see "Extensible products (crop)" under
Catalog templates. An axis missing from `crop` renders at the template's full
declared size. Every write endpoint below (single and batch create/update, and
the draft-replace `PUT`) validates `crop` against the referenced template's
declared extensible axes and `minM`/max-dimension bounds, rejecting anything
outside them or naming an axis the template didn't declare extensible.
`PATCH`/`PUT` on an existing single instance only re-runs this check when the
request's `crop` and/or `templateId` actually differ from the instance's
stored values, not merely whether the request body includes those keys —
the frontend always resends an instance's full current state (crop
included) on every edit, so a presence check alone would re-validate on
every request. If a seller shrinks a template (or raises its `minM`) after
an instance's crop was already validly set, that instance's carried-over
crop is not re-validated against the template's new bounds on some later,
unrelated field-only edit (moving it, renaming its label) that resends the
same crop unchanged; only a request that actually changes `crop` to a new
value, or switches `templateId` (even while reusing the same crop values,
now measured against different bounds), is checked against the template's
current bounds.

`scale` is a real uniform scale factor, unrelated to `crop` — see "Legacy
per-instance Resize scale" for why this field exists and why it's read-only
from the frontend's perspective now. `1` (the default) means "rendered at
the template's own declared size." Validated only loosely server-side (must
be a positive finite number); no UI writes a new value anymore, only the
now-removed Resize gizmo ever did, bounded then to `[0.001, 1000]`.

`isCommunitySign` flags this one specific placement as a "community sign"
— see "Community signs" below for the posts API it unlocks and the
Shop-mode rendering it drives. `isCommunityCalendar` is the same idea for
a "community calendar" (see "Community calendar" below) — the two flags
are independent, and an instance can be both at once.

`groupId` (#2764) is `null` for an ordinary, independent instance, or a
shared opaque string for every instance that was grouped together via
`POST /api/instances/group` — see that endpoint below. It's read-only from
every *update*: a `groupId` in the request body is always ignored for an
instance that already exists, whether via `PUT`/`PATCH /api/instances/batch`
or `PUT`/`PATCH /api/instances/:instanceId` — the same "not ordinary-
self-service-settable" treatment catalog templates' own
`isTestModel`/`flaggedHiddenAt` get. Normally `POST /api/instances/group`
and `POST /api/instances/ungroup` are the only way to change it.

`bundleId` (#3327, leaf 4/7 of #3323) is `null` for an ordinary, unsaved or
pasted bundle instance, or the id of the saved bundle (template) the
placement is **linked** to. Only members of a group are ever linked, and every
member of one group shares one `bundleId` (stored in
`placed_instances.bundle_id`, migration 0210; `ON DELETE SET NULL`, so
deleting the template leaves the placements in the world as ordinary unlinked
bundle instances). It is set by Save Bundle (the saved-from instance) and by
placing a bundle from the picker, both through `POST /api/instances/group`'s
optional `bundleId`; a plain Group, an Ungroup and a copy/paste never link.
Like `groupId` it is ignored on every update of an existing instance, and on
create it is honored only when the caller already owns a live member of the
named `groupId` and that group is itself linked to exactly that bundle (so a
Delete+Undo restores it, and a crafted create cannot claim a link). Version
snapshots and archived versions carry it too (`GET` of a version's instances
returns `bundleId`), and Restore-to-Editor re-verifies it against the live
group the same way, so a restore never leaves a dangling or wrong link; a
suspended seller's removed-and-restored placements (#2305) keep their link
while the bundle still exists.

The one exception (#2959): creating a brand-new instance — `POST
/api/instances` or `POST`/`PUT /api/instances/batch` for an `instanceId`
that doesn't already exist — *does* accept a client-supplied `groupId`, but
only honors it when the caller already owns at least one other instance
currently carrying that same `groupId` (checked server-side against
`placed_instances`/`landlets`, not trusted as-is); any other value
(including one naming a group the caller has no member of) is silently
treated as `null`. This exists purely so a Delete+Undo cycle in Build mode
(which recreates a deleted instance via a fresh `POST /api/instances/batch`
call) can restore the `groupId` it had before the delete, without letting a
crafted create attach a new instance to a group it was never part of —
`groupId` is visible on any `GET /api/instances`/`GET
/api/instances/:instanceId` response, so it can't be trusted unverified.

### `GET /api/instances`

Lists placed instances for one landlet in stable creation order. Results are
cursor-paginated to keep draft reads bounded.

Optional query parameters:

- `landletId`: filters instances by landlet. Defaults to `starter-landlet`.
- `templateId`: optionally filters the selected landlet to instances of one
  exact catalog template.
- `limit`: page size from 1 to 100; defaults to 100.
- `cursor`: opaque `nextCursor` value from the preceding page.

The response includes `nextCursor`, which is `null` after the final page. Keep
the same `landletId` and `templateId` while following a cursor.

Response:

```json
{
  "instances": [
    {
      "instanceId": "2ddc1202-30d5-48fe-9ba3-8a8a7d9d9c8a",
      "id": "2ddc1202-30d5-48fe-9ba3-8a8a7d9d9c8a",
      "landletId": "starter-landlet",
      "templateId": "placeholder-tree",
      "x": 1.25,
      "y": -2.0,
      "z": 0.0,
      "rotationZ": 0.5,
      "label": null,
      "createdAt": "2026-07-29T07:30:06.519Z",
      "updatedAt": "2026-07-29T07:30:06.519Z"
    }
  ],
  "nextCursor": null
}
```

### `GET /api/instances/:instanceId`

Fetches one placed instance.

### `POST /api/instances/batch`
### `PUT /api/instances/batch`
### `DELETE /api/instances/batch`

Writes between 1 and 100 placed instances. Requires a session, and every
landlet touched — each instance's target `landletId`, plus (for `PUT`) any
existing instance's current `landletId`, since it can move an instance
between landlets — must belong to the calling session's builder (`403`
otherwise, checked up front before any write). Instances have no
`builderId` field of their own to check; ownership is always resolved
through the landlet they sit on, the same as every other instance endpoint
below. The request body wraps normal instance-create objects under
`instances`. Instance IDs must be unique within the request, and every
referenced catalog template and landlet is validated with bounded set
queries before insertion. `POST` is create-only and returns `201`; a
duplicate stored ID returns `409`. `PUT` replaces stored IDs, creates
missing IDs, and returns `200`, making bounded draft synchronization
idempotent. **`restoreContentFrom` (#1756).** A `POST` item may carry
`"restoreContentFrom": { "savedLayoutId", "sourceInstanceId" }` (what a
saved-layout paste sends, see `GET /api/saved-layouts/:id`): once the
instance is created, the sign posts / calendar events snapshotted for that
saved instance are copied onto it. Each copy re-checks live that the saved
layout belongs to the caller, that the new instance carries the matching
community flag, and that it has no content yet; otherwise it is silently a
no-op (the instance itself is created either way). **`updateOnly` (#3101).** A `PUT` body may also carry
`"updateOnly": true` (only meaningful on `PUT`): any `instanceId` with no
stored row is then skipped instead of created, and the response adds
`missingInstanceIds` listing them (every other item is written as usual; if
all are missing nothing is written and the response is `200` with empty
`instances`). Build mode sends it when saving moves of items its scene
believes exist, so a stale tab cannot silently recreate an item another tab
deleted; a deliberate recreate (Undo of a delete) uses `POST`. Without the
flag `PUT` behaves exactly as described above. An invalid reference, or the caller never owning a touched
landlet at all, returns `400`/`403` and leaves the entire batch unchanged.

**`expectedUpdatedAt` (#1062, server half).** On `PUT`, each item may carry
`"expectedUpdatedAt"`, the `updatedAt` the caller last saw for that instance.
An instance whose stored `updatedAt` differs is **not** overwritten: it is
skipped, and the response adds `staleInstanceIds` plus `staleInstances` (each
one's current stored state) so the caller can reconcile instead of clobbering
a newer edit (another tab, another request). The check is repeated inside the
write itself, so a write landing in between is reported through
`rejectedInstanceIds` as described below. An id with no stored row is a create
and has nothing to be stale against; the field is ignored on `POST`. Without
the field `PUT` is last-write-wins exactly as before, and the response gains
no new fields (`staleInstanceIds`/`staleInstances` appear only when at least
one item sent the field). A non-string or empty value is `400`. Combines with
`updateOnly`.

**Partial rejection (#1772).** The batch spans an arbitrary set of distinct
landlets, each independently re-guarded at write time against the
possibility that its ownership changed in the moment between the up-front
check above and this request's own write (a landlet transfer, an auction
resolving, landing in that exact window). Since those per-landlet guards
are evaluated independently, one landlet's instances can fail that guard
while another's, in the very same request, still land. When every instance
in the batch is rejected this way, the whole request fails cleanly with
`409` (nothing was written — safe to refetch and retry as before). When
only *some* are, the response still succeeds (`201`/`200`) and reports
both halves: `instances` (only the ones that actually landed, read back
from D1 with their `createdAt`/`updatedAt`) and `rejectedInstanceIds` (the
ones a since-changed landlet ownership rejected). A caller must treat a
listed id as never having been written this request, same as before this
fix existed — `src/api.js`'s `createInstancesRemote`/`upsertInstancesRemote`
surface a non-empty `rejectedInstanceIds` as a thrown error carrying
`succeededCount`, the same convention `#903`'s chunk-level accounting
already uses, so a caller already handling that field needs no further
change.

`DELETE` accepts 1–100 unique IDs under `instanceIds`. Every ID is preflighted
before deletion (a missing ID returns `404` and leaves the entire batch
unchanged), and requires a session where every one of the deleted
instances' `landletId`s belongs to the calling session's builder (`403`
otherwise, checked up front). Success returns `deletedInstanceIds` in
request order, plus `rejectedInstanceIds` (**#1773**, the `DELETE` sibling
of `#1772` just above) for any instance a since-changed landlet ownership
protected from deletion rather than silently losing it from a blanket
failure — `deleteInstancesRemote` treats a non-empty `rejectedInstanceIds`
the same way, via the same `succeededCount` convention.

### `POST /api/instances`

Requires a session logged in as the target landlet's owner (`403`
otherwise). Creates a placed instance. `instanceId`/`id` is optional; if
omitted, the Worker generates one. `landletId` defaults to `starter-landlet`.
The response is read back from D1 and includes database-managed timestamps.

Request body:

```json
{
  "landletId": "starter-landlet",
  "templateId": "placeholder-tree",
  "x": 1.25,
  "y": -2.0,
  "z": 0.0,
  "rotationZ": 0.5,
  "label": null
}
```

Required fields:

- `templateId`
- `x`
- `y`

`z` defaults to `0`. `rotationZ` defaults to `0`. Position and rotation fields
must be finite numbers. `label` is optional and, when present, must be a
string of 100 characters or fewer (#971).

### `PUT /api/instances/:instanceId`
### `PATCH /api/instances/:instanceId`

Requires a session logged in as the owner of the instance's current
landlet, and (if the update moves it) its new target landlet too (`403`
otherwise). Updates a placed instance. The current implementation merges
request fields with the existing instance before validation.

**`expectedUpdatedAt` (#1062, server half).** The body may carry
`"expectedUpdatedAt"`, the `updatedAt` the caller last saw. If the stored
`updatedAt` differs the write is refused with `409`, nothing is changed, and
the body carries `staleInstanceId` and `instance` (the current stored state)
next to `error` (`"This product was changed somewhere else."`), so the caller can reconcile. Absent the field the write is
last-write-wins as before. A non-string or empty value is `400`.

### `DELETE /api/instances/:instanceId`

Requires a session logged in as the owner of the instance's landlet (`403`
otherwise). Deletes a placed instance.

Response:

```json
{
  "deleted": true
}
```

### `POST /api/instances/group`

(#3326: the app calls this feature **Bundle** / **Unbundle**; the route and `groupId` names are internal and unchanged.)

#2764 (sub-issue of #2763, owner-requested). Requires a session; every
referenced instance's `landletId` must belong to the calling session's
builder (`403` otherwise). Groups 2–5,000 placed instances together under a
freshly minted, shared `groupId` — persists across save/reload, unlike the
transient multi-select group-move (`groupMovePivot`, `src/build/scene.js`)
that only ever lives for the duration of one drag.

There's no separate "create a group first" step — grouping a selection
that already includes members of one or more existing groups simply
overwrites every referenced instance's `groupId` with the one freshly
minted here, merging whatever prior groups happened to be in the
selection. The frontend's own selection logic always expands a selection
to whole groups before this is ever called (see "Group/Ungroup (#2764)"
below), so in ordinary use this never splits a group — but the server
doesn't rely on that itself.

Request body:

```json
{ "instanceIds": ["2ddc1202-...", "91fa0cc3-..."], "bundleId": "bundle-..." }
```

`bundleId` is optional (#3327). Omitted, the new group is an unlinked bundle
instance, and any link the members had before is cleared (grouping is "make a
new bundle instance", so members of a linked group that are grouped again with
other items are no longer linked). When present it must name the caller's own
bundle or a shared one (`404 Bundle not found` otherwise, so another builder's
private bundle ids cannot be probed), and the new group is linked to it. The
link is evaluated at the write itself: a bundle deleted in between leaves the
group unlinked rather than failing.

`instanceIds` must have 2–5,000 unique entries, each an existing instance
(`400` otherwise, with a message that states the limit: "You can group up to
5,000 items at once."). A missing id returns `404` and leaves nothing changed.
The lookup and the writes run in chunks under D1's 100-bound-parameter limit
(#3304), the writes in one transaction, and a request counts as
`ceil(n / 100)` writes against the shared per-builder instance-write rate
limit.

Response (`201`):

```json
{
  "groupId": "c9f6e9b2-...",
  "bundleId": "bundle-...",
  "instances": [ /* placed instance objects, each now carrying groupId and bundleId */ ]
}
```

`bundleId` is the link actually stored: `null` when none was requested or the
bundle vanished before the write.

**All-or-nothing, unlike the batch endpoints' own partial-success
convention above.** A since-changed landlet ownership racing this request
(same point-in-time-check gap `#929`'s idiom guards everywhere else in
this file) could in principle let some referenced instances' writes land
and others' not — but since this call mints one brand-new shared id,
"most members report it, a few don't" is an actively broken, half-formed
group, not a partially-applied write the way the `batch` endpoints'
own pre-existing-row updates are. If any referenced instance's write is
rejected this way, the ones that did land are rolled back (`groupId` and
`bundleId` reset to what each member had before) and the whole request fails
with `409` — safe to refetch and
retry, same as a `batch` endpoint's own full-rejection case.

### `POST /api/instances/ungroup`

#2764. Requires a session; every instance currently in the target group
must belong to a landlet the calling session's builder owns (`403`
otherwise). Fully dissolves a group back to independent items — there is
no partial/nested ungroup (splitting a group into two smaller groups, or
peeling off just one member while the rest stay grouped); every member's
`groupId` is cleared to `null`, and so is its `bundleId` (#3327: a link
without a group would leave loose items that a template edit could still
rewrite).

Request body:

```json
{ "groupId": "c9f6e9b2-..." }
```

A `groupId` naming no current members returns `404`.

Response:

```json
{
  "ungroupedInstanceIds": ["2ddc1202-...", "91fa0cc3-..."],
  "rejectedInstanceIds": []
}
```

Unlike `POST /api/instances/group` above, this follows the ordinary
`#1772`/`#1773` partial-success convention: dissolving is independent per
member (a member left behind mid-dissolve is just "still grouped," not a
broken shared-id state), so only a total failure (every member's write
rejected) returns a clean `409`; a partial success still returns `200`
with both halves reported.

## Notifications

Builder-facing notifications. The table is deliberately generic (a plain
`message` string, not a typed event per notification kind) so new sources
can be added without their own table or endpoints. A row also carries a nullable
`kind` (#4498, migration 0240): where a tap on the notice goes in the app
(`friends`, `messages`, `purchases`, `assistant` or `order-thread` so far; `null` for older rows and for notices with nothing to open,
such as moderation and admin ones). `GET /api/notifications` returns it as `kind`. A second nullable column, `ref_id` (#5601, migration 0297), names which one a tap opens, returned as `refId`: the thread's id for `order-thread`, `null` otherwise. Current sources are:

- A seller changing a placed template's real-world dimensions (see "Editing
  a product's size" under "Managing extensibility — the Seller modal"
  above) — the original and only source with a `templateId` set (below).
- Land acquisition auctions (see "Land acquisition auctions" below): a new
  bid (seller notified), being outbid (previous highest bidder notified),
  an auction selling (seller and winning bidder both notified), and an
  auction ending with no bids (seller notified either way — kept the land,
  or released to greenbelt if it had a $0 starting bid). If the seller
  deletes their account mid-auction, the auction row (and its bids) are
  removed outright by a DB-level cascade instead — see "Land acquisition
  auctions" below for why there's no one left to notify in that case.
  Also covers the inactivity-triggered side of the same feature (#783,
  see that section's own "Notifications" below): the owner is warned once
  their claimed landlet nears the inactivity cutoff, and notified again
  once it's actually auto-listed for a $0 starting-bid auction.
- A product sale or its refund (see "Simulated purchases" below): the
  builder hosting the sold instance is notified of the commission earned,
  or clawed back on refund.
- A physical order waiting to ship (#4980): when one is bought, the seller's builder gets one notice, kind `orders` (a tap
  opens Orders): `"<product>" (<n>x) was bought and is ready to ship. Open Orders to see where it goes.` The name is the
  order's own recorded name; it carries no amount and no address (the address is read in Orders only). It is sent after the
  purchase has committed and never affects it, once per order line (a retried or repeated finalize sends nothing new), and
  not for a digital good, an avatar or an animation. When the seller is also the hosting builder they get only the sale
  notice above, which also opens Orders. A basket across several sellers tells each seller, one notice per line.
- Land cap and refunds (#836): a full refund or chargeback also removes the
  sale's `higgles_earnings_events` rows (linked by `purchase_id`, migration
  0189), so a refunded sale no longer counts toward the trailing-window
  land-cap recomputation. `land_cap_m2` itself is never lowered: the ratchet
  keeps an already-granted cap, and growth resumes only once the adjusted
  ledger's candidate cap exceeds it. A dispute resolved in the builder's
  favor re-adds the credited amount. Sales recorded before the migration
  have no link and are unaffected.
- A friend request, its acceptance, or its decline (see "Friendship object"
  below): the recipient is notified of a new request, and the requester is
  notified once it's accepted or, if it's still pending when the recipient
  declines it, once it's declined. Canceling your own pending request and
  unfriending an already-accepted friendship do not notify the other side —
  deliberate, per #858: matches the silent-unfriend convention most
  mainstream social platforms use, and avoids the awkwardness an explicit
  "so-and-so unfriended you" notification would carry. Deleting your own
  builder account does not notify the other side of any friendship it
  cascades away either — pending or accepted alike (see `DELETE
  /api/builders/:builderId` above, #1080) — the owner's call there was to
  leave this silent too, matching the unfriend decision rather than
  treating account deletion as a separate case worth notifying on.
- A product review (#1043, see "Product reviews" below): the builder
  hosting the reviewed template is notified.
- Seller feedback on a purchase (see "Seller feedback" below): the seller
  is notified.
- A physical purchase marked shipped (#1288, see "Mark purchase shipped"
  above): the buyer is notified.
- A buyer confirming delivery (#1289, see "Purchase delivery confirmation"
  above): the seller is notified.

It's cursor-paginated (#320, see `GET /api/notifications` below), but has
no `DELETE`, since a read notification is still useful history ("wait,
when did that change?").

### Notification object

```json
{
  "notificationId": "notification-3f1a9c20-9e44-4b7a-8c3d-1a2b3c4d5e6f",
  "builderId": "builder-7f3a1c20-9e44-4b7a-8c3d-1a2b3c4d5e6f",
  "message": "\"Oak Table\" was resized by its seller to 1.20m x 0.80m x 0.75m — you have one placed. Check that it still fits where you put it.",
  "templateId": "3c2b1a90-...",
  "createdAt": "2026-08-24T00:00:00.000Z",
  "readAt": null
}
```

`templateId` is set null (not cascaded) if the referenced template is later
deleted — the message text already names the product, so the notification
stays meaningful without a live template to point back at.

### `GET /api/notifications`

Requires a session. Lists the calling account's own notifications, newest
first, cursor-paginated (issue #320) the same way as this API's other
paginated lists (e.g. `/catalog`, `/auctions`) — `limit` (default and max
100) and `cursor`/`nextCursor`, ordered `created_at DESC, notification_id
DESC` (the tiebreak matters here since several notifications can share the
same `created_at`, unlike this API's ascending-ordered lists). `builderId`
is an optional query parameter — omitted, it defaults to the session's own
builder; if present, it must equal the session's own builder ID (`403`
otherwise — this was a spoofable "whose notifications" field before
session-based authorization, see "Authorization model" above).
`unreadOnly=true` narrows the list to `readAt IS NULL` server-side, for the
frontend's full history list (the unread badge count uses
`GET /api/notifications/unread-count` below instead, which has no page
cap at all, rather than paging through this list just to count).

### `GET /api/notifications/unread-count`

Requires a session. Returns `{ "count": N }` — the calling account's own
unread notification count via a plain `SELECT COUNT(*)`, with no cap.
Exists because reading `GET /api/notifications?unreadOnly=true`'s own
list — even now that it's paginated — would mean paging through
potentially many requests just to count "how many unread" (e.g. a popular
auction generating one bid notification per bid); the frontend's
notification badge uses this endpoint instead, never that list's length.

### `PATCH /api/notifications/:notificationId`

Requires a session logged in as the notification's own builder (`403`
otherwise). Marks one notification read. Request body: `{ "read": true }`.
Returns `404` if the notification doesn't exist.

### `POST /api/notifications/mark-all-read`

Requires a session. Marks every one of the calling account's own unread
notifications read at once. No body — `builderId` is derived from the
session, never a client-supplied field.

### `DELETE /api/notifications/:notificationId`

#3280 (owner request: delete a notification, not only mark it read). Requires
a session and removes the caller's own notification outright (the row is
deleted, not flagged: it is the user's own copy of a message and nothing else
depends on it). `200 { "ok": true }`; `403` for another account's
notification (the row stays); `404` if it does not exist, which includes a
second delete of the same id. Rate-limited with the same bucket as marking
read. The Notices panel shows a Delete button on each row (no confirmation for
a single notice).

### `POST /api/notifications/clear-read`

#3280. Requires a session. Removes every notification the caller has already
read (`readAt` set); unread ones are never touched. No body. `200 { "ok": true,
"deleted": N }` (`N` may be `0`). Rate-limited with the same bucket as marking
read, one hit however many rows go. The Notices panel's "Clear read" button
calls it after confirming in the in-app confirmation modal.

### How a notification gets created

`PATCH /api/catalog/:templateId` (see "Catalog templates" above) compares
the request's `dimensions` against the template's stored values before
applying the update. If any axis actually changed (beyond float rounding
noise), it looks up every distinct builder who owns a landlet with a placed
instance of that template (`placed_instances` joined to `landlets` on
`owner_builder_id`), and inserts one notification per affected builder in a
single `db.batch()` alongside the update — so a pure rename, price change,
or extensibility edit creates no notifications at all, only an actual size
change does.

## Moving a table from builder ids to user ids (#3141)

Owner decision (2026-11-05, AGENTS.md): anything about a person as a person keys on the account (`users.user_id`); role-scoped data keeps its role id. A builder profile can be reset to a brand-new `builder_id` through ordinary self-service, so a table keyed by `builder_id` loses its link to the person when that happens. The social tables (friendships, direct messages, presence, nearby chat, voice signaling, friend voice channels, conduct reports) therefore move to `*_user_id` columns, one table per sub-issue of #3141. Each of those sub-issues follows this pattern rather than re-deriving it.

**Resolvers** (`worker/lib/auth.js`): `userIdForBuilder(db, builderId)` and `builderIdForUser(db, userId)` return the id or `null`; `userIdsForBuilders(db, builderIds)` and `builderIdsForUsers(db, userIds)` take a list, chunk it under D1's 100-bound-parameter limit, and return a `Map`, omitting what they cannot resolve. A builder created before accounts existed has `user_id` NULL (migrations/0054) and resolves to `null`; never guess a mapping, and never accept a client-supplied one.

**Per-table steps**
1. Migration: add the new `*_user_id` TEXT columns beside the old ones. Plain TEXT with no foreign key and no cascade (same reasoning as `direct_messages`' 0122 and the conduct reports' 0182: the record must outlive the other party's profile reset; account deletion cleans it up explicitly in `cascadeDeleteAccount`). Index the new columns for the queries that used the old indexes.
2. Backfill in the same migration: `UPDATE t SET x_user_id = (SELECT user_id FROM builders WHERE builder_id = t.x_builder_id) WHERE x_user_id IS NULL`. A row whose user id cannot be recovered (its builder was already reset, or has no account) keeps its builder-id value in place and is not dropped: no silent loss. The migration must not fail on such rows.
3. Cut over fully in the same PR (One model, not a hybrid): every writer writes the user id, every reader reads it, and the wire shape of the API and the client switch together. The old columns are left in place but unwritten until the last sub-issue (6/6) drops them. The only exception is the rows from step 2 that have no recoverable user id; say in the PR how readers treat them.
4. Re-express the old indexes and any `UNIQUE` rules on the new columns. A `UNIQUE` over a nullable column treats NULLs as distinct, so check what the rule means for the unrecoverable rows.
5. Account deletion removes the rows for the deleted `user_id` explicitly.
6. Tests: the feature survives a builder-profile reset on either side; an unrecoverable (pre-auth) row neither breaks a list nor disappears; counts and ordering are unchanged.

**Ephemeral tables (#3147, 4 of 6).** `avatar_presence`, `nearby_chat_messages`, `voice_signaling_messages` and `friend_voice_channel_members` hold rows that live seconds to minutes (the prune crons in `worker/index.js`), so they follow this pattern with two differences: the migration (`0201_social_ephemeral_user_id.sql`) rebuilds each table without the retired builder-id columns instead of leaving them behind for 6/6 (every reader is switched, and there is no history in them worth keeping), and a row whose builder has no account is not carried over (such a builder cannot have written one through a session, and it would be pruned within minutes anyway). Rate-limit buckets for these endpoints are keyed on the account. A person whose builder profile was just reset has no builder id to be shown under, so their presence, chat lines, signals and channel membership are hidden from other people's reads until they have a profile again (the rows themselves are kept; a reset used to delete them through the foreign-key cascade).

## Friend requests

docs/SPEC.md §6: "Friend/group systems": standard friend requests; social
map shows an accepted friend's location." One `friendships` row (see
`migrations/0049_friendships.sql`) per relationship, shared by both
people — direction preserved (`requesterUserId`/`recipientUserId`; the
`*BuilderId` fields below are each side's current builder profile)
so the frontend can tell "I sent this" from "I received this" without a
second table, and `status` flips from `pending` to `accepted` in place
rather than deleting and recreating the row on accept. `PATCH` (accept) is
gated to the recipient's own session, and `DELETE` to either party's — see
each endpoint's own note below.

**"Social map" is deliberately simplified** to each accepted friend's own
claimed lándlet center — exact coordinates, not fuzzed (owner decision,
#1195: a mutual accept is a real consent step, so there's no reason to
withhold precision once it's happened; a still-*pending* request shows no
location at all, see `otherLandlet`'s own note below) — and not a live
position either. This predates #1095's own `avatar_presence` table
("Avatar presence" below) — now that live position tracking exists, this
could in principle be upgraded to a friend's actual current position, but
that's #1044's own remit (friend "follow"/"stay with"), not a change made
here. A builder's claimed lándlet remains the one stable, already-known
location the backend reports for this feature.
The frontend renders this as plain text per friend in the Friends modal
(`friendLocationText`). **#1205** adds a graphical view on top of that —
a "Show Map" button opens a separate modal plotting every accepted
friend's lándlet at once (`drawFriendsMap`, `src/main.js`). Deliberately a
plain 2D `<canvas>`, not the claim flyover's three.js/WebGL scene: that
renderer draws every landlet's real polygon with click-to-select/confirm
wiring because claiming genuinely needs that, where this only needs to
plot a handful of already-known `(x, y)` points with labels — a 2D
context does that directly, with a linear world-radius-scaled transform
in place of a 3D camera. A friend with no claimed lándlet (`otherLandlet`
null) is simply omitted, same as `friendLocationText`'s own "hasn't
claimed a lándlet yet" case. View-only in this first pass — no
tap-a-pin-to-jump-there (that implies real in-world navigation, a bigger
piece on its own).

### Friendship object

A friendship is a fact about two **accounts** (`users.user_id`), not their
builder profiles (#3145, 2 of 6 under #3141; AGENTS.md, "Anything about a
person as a person keys on the account"). A builder profile can be reset to a
brand-new `builder_id` through ordinary self-service, and doing that no longer
ends a friendship: the row is stored against `requester_user_id` /
`recipient_user_id` (migration 0188; the old builder-id columns are kept
unwritten until 6/6 drops them) and goes away only when the account is deleted
(`cascadeDeleteAccount`) or a party ends it. The `*BuilderId` fields in the
response are each person's *current* builder profile (the id the rest of the
client still names people by); they are `null` for a person who has no builder profile at the moment, in
which case `otherLabel` falls back to their username. `POST` still takes
`recipientBuilderId` (the thing a client can see) and the server resolves it to
the owner's account; a builder with no account cannot be befriended.

```json
{
  "friendshipId": "friendship-3f1a9c20-9e44-4b7a-8c3d-1a2b3c4d5e6f",
  "requesterBuilderId": "builder-alice",
  "recipientBuilderId": "builder-bob",
  "requesterUserId": "user-alice",
  "recipientUserId": "user-bob",
  "status": "accepted",
  "createdAt": "2026-08-25T00:00:00.000Z",
  "otherBuilderId": "builder-bob",
  "otherUserId": "user-bob",
  "otherLabel": "Bob",
  "direction": "outgoing",
  "otherLandlet": { "landletId": "starter-landlet", "name": "Starter landlet", "center": { "x": 0, "y": 0 } }
}
```

The `other*` fields, `direction` and `otherLandlet` are computed relative to
whichever account the request was made as — the same row looks different depending on who's asking (see
`GET` below). `otherLandlet` is `null` if that builder hasn't claimed a
lándlet yet, and picks the first one found if they somehow own more than
one (auctions can transfer extra ones in) — good enough for this feature's
"where do my friends live" purpose, not a claim about which one is their
"real" home.

**`otherLandlet` is also `null` while `status` is still `pending`**
(owner, #610): a lándlet's owner is discoverable in-world just by walking
up to it, but a pending request — before either side has actually agreed
to connect — shouldn't hand either party a shortcut straight to a
stranger's home. It only populates once `status` becomes `accepted`.

### `GET /api/friendships?builderId=X`

Requires a session. Lists every friendship involving `X`, both directions,
both `pending` and `accepted`, newest first, cursor-paginated (#728) the
same way as `GET /api/notifications` — `limit` (default and max 100) and
`cursor`/`nextCursor`, ordered `created_at DESC, friendship_id DESC` (the
tiebreak matters here for the same reason it does for notifications:
several friendships can share the same `created_at`). `builderId` is
optional — omitted, it defaults to the session's own builder; if present,
it must equal the session's own builder ID (`403` otherwise).

### `POST /api/friendships`

Requires a session. Sends a friend request as the calling account's own
builder — `requesterBuilderId` is never read from the request body (a
spoofable "who's sending this" field before session-based authorization);
`recipientBuilderId` stays a genuine request field, since naming a target
isn't a claim of identity.

```json
{ "recipientBuilderId": "..." }
```

`400` if `recipientBuilderId` is the caller's own builder, or doesn't
reference an existing builder. `409` if a friendship or pending request
already exists between the two builders **in either direction** — sending
B→A when A→B is already pending doesn't create a second row; the existing
one has to be accepted or declined first. Returns `201` with the new
`pending` friendship. Notifies `recipientBuilderId` (the generic
notification system below, not a dedicated channel). `429` after 20
requests per 15 minutes from the same calling builder (see "Rate limiting"
above) — the 409 above only guards a repeat against the same recipient, so
this is what stops one account cycling through fresh recipients to spam
notifications.

### `PATCH /api/friendships/:friendshipId`

Requires a session logged in as the friendship's `recipientBuilderId`
(`403` otherwise — only the recipient can accept a request; the requester
accepting their own would skip the other side's consent entirely). Accepts
a request: `{ "status": "accepted" }` is the only valid body — `400` on
anything else. `404` if the friendship doesn't exist. There is no
"decline" status; declining a pending request or removing an accepted
friendship are both just `DELETE`. Notifies the `requesterBuilderId`.

### `DELETE /api/friendships/:friendshipId`

Requires a session logged in as either the `requesterBuilderId` or the
`recipientBuilderId` on this friendship (`403` otherwise). Removes a
friendship outright — covers declining a still-pending request, canceling
one you sent, and unfriending an accepted one, all the same way. `404` if
it doesn't exist. If the friendship is still pending and the caller is the
`recipientBuilderId` (i.e. an actual decline, not a cancel or an unfriend),
notifies the `requesterBuilderId`.

#1197: a decline (the conditional-on-`status = 'pending'` branch above)
that loses a race to a concurrent `PATCH` accept from the same recipient
now gets `409` ("Friendship was accepted before this decline could take
effect") instead of a false `{ "deleted": true }` — the response used to
be unconditional, never checking whether the decline's own conditional
`DELETE` actually removed a row, the same gap #353/#1006 already closed
for the sibling `PATCH`/accept branch and the notification-firing decision
right next to this response. A cancel/unfriend (the unconditional branch)
is unaffected — nothing races it the same way, since it has no `WHERE
status = ...` guard to lose against.

### Frontend wiring

`#friends-btn` sits in a second row under Identity/Notices/Settings (a
measured layout check found only ~38px of clearance between `#settings-btn`
and `#mode-nav` on a narrow viewport — not room for a fourth pill there),
badged with the pending-incoming count exactly like `#notifications-btn`.
`#friends-modal` has three sections — Requests (incoming pending, Accept/
Decline), Sent (outgoing pending, Cancel), and Friends (accepted, with the
exact-location text and a Remove button) — all sharing one
`.friend-row` look with different actions per section. (#3555: in Shop, a tap on
another person's avatar offers friendship through the shared in-app confirmation
in `src/friends.js`, which posts the same `POST /api/friendships` with that
avatar's `builderId` and answers a refusal in the server's own words; the typed
name below stays as the fallback for someone not nearby. An assistant's avatar
answers a tap with its chat instead.) "+ Add Friend"
`prompt()`s for the other builder's exact label, resolves it against the
full builder roster (`fetchBuilders()`, case-insensitive exact match), and
sends the request — an unmatched or ambiguous label surfaces as a status
message rather than a dead end. The badge (like Notices' own) only
refreshes on bootstrap and on modal close, not while a request arrives with
the modal already open or the app otherwise idle — no live updates
anywhere else in this app either.

### Testing note

`worker/profiles.test.js`'s "Friendships" describe block owns the full
contract: self-request rejection, unknown-builder rejection, the send/
list/accept lifecycle with direction and `otherLandlet` verified from both
sides, duplicate-request rejection in either direction, decline (`DELETE`
while pending) freeing the pair to request again, removing an accepted
friendship, the invalid-status-transition `400`, and (#1197) a concurrent
`PATCH`-accept-vs-`DELETE`-decline race never reporting the decline as
successful unless the row is actually gone afterward — more than the two
outcomes the DELETE-vs-DELETE race test above has to account for, since
`isDecline` is decided by each request's own read of the row's status, not
atomically with the other request's write. `e2e/friends.test.mjs`
drives two real browser sessions (mirroring `e2e/land-auctions.test.mjs`'s
own two-party pattern) through the actual UI: Alice sends Bob a request via
the real "+ Add Friend" prompt, Bob sees and accepts it, both sides then
show each other with their lándlet's location, and a separate pending
request to a third builder is canceled from the sender's own Sent list.
Answering the "+ Add Friend" prompt with a different name than the
session's own identity name needed `page.removeAllListeners('dialog')` to
swap in a one-off handler, since `helpers.mjs`'s own dialog handler answers
every prompt in a session with one fixed string.

## Order threads (#5600, leaf 1 of #5596)

A thread per order between that order's buyer and that order's seller, so whoever fulfils an order can ask about an address, a delay or a damaged parcel. A cart order has one thread per seller (the lines of one seller share it); a single purchase has one. It is created lazily by the first open, never by a purchase. Text only, up to 1,000 characters, no markup. Anyone who is not the thread's buyer or seller gets the same `404` as for a thread that does not exist; nothing lists threads. No government ID is needed (both people are past the card-or-ID door and are parties to one sale; undo is one check in `sendMessage` requiring `id_verified` on both sides, as direct messages do). Nothing here moves money, raises a notice (#5601) or lets an admin read a thread (#5603).

- `POST /api/order-threads { purchaseId }` or `{ basketOrderId, sellerId }`: opens (or finds) the thread. `404` for a caller who is not the order's buyer or seller, and for an order that does not exist. `409` for an order that moved no money (no payment behind it, or a zero total) and for an order whose buyer is its seller. Answers `{ thread: { threadId, role: "buyer"|"seller", otherPartyName, otherPartyGone, productName, lineCount, openedAt, lastMessageAt, unreadCount, closesAt, closed } }`. The buyer sees the seller's storefront name from the order, the seller sees the buyer's username, never more than the order already shows.
- `GET /api/order-threads/:id/messages?limit&cursor`: newest first, `{ thread, messages: [{ messageId, fromMe, text, createdAt, readAt }], nextCursor }`. Readable by both people after the thread closes.
- `POST /api/order-threads/:id/messages { text, idempotencyKey? }`: `201 { message }`. Refusals: `400` for empty or over-long text; `429` per sender (20) and per thread (60) with `{ limit, windowSeconds, retryAfterSeconds }` from the server; `403` with `code: "order_thread_closed"` and `closedOn` after the order's closing date (60 days after every line is refunded or delivered; `closes_at` on the thread, written by #5604, wins when set); `403` for a closed seller account; `403` "You can't message this person." for a block either way (silent: the same sentence a stranger gets, nothing about the order; checked again inside the write); `409` when the other person has left; a suspended account is refused by its session. A retry under the same `idempotencyKey` (8 to 100 letters, digits, `-`, `_`) with the same text returns the first message.
- `POST /api/order-threads/:id/read`: marks what the other person sent as read, and clears that thread's notice for the reader.
- `POST /api/order-threads/:id/report` (#5603) `{ messageId, reason? }`: reports a message the other person wrote in this thread. The report copies that message and up to five around it (three before, two after) as they stand now into `order_message_reports.copy` (one entry per report of the pair, oldest first). The Control Room card (`kind: "order-message-report"`) holds **no message text** (every coding session reads that table); it carries the ids, the reason and the route a full admin reads the copy at. The reported person is told nothing. Allowed after the thread has closed and by someone who has blocked the other person. `404` for a message that is not the other person's in this thread; `reason` is up to 280 characters; 20 reports per sender per window. Returns `{ reportId }`.
- `GET /api/auth/admin-order-message-report?reportId=` (#5603): a full admin reads the stored copy(ies) and the two account ids. Closed to the look-only role; there is no route that serves a live thread to an admin.
- `POST /api/order-threads/:id/block` (#5603): blocks the other person (the same block as `POST /api/blocks`, one function), silently, without the page being handed their account id. Returns `{ blocked: true }`.
- **The notice (#5601).** A message raises one notice for the other person, `kind: "order-thread"`, `refId` the thread's id, text "A message about your order of <product>." (never the words of the message). While that notice is unread no further one is raised for the thread; reading the thread (the call above) clears it, so the next message raises a new one. It is raised after the message is stored and never fails the send; a person with no builder profile gets none.
- **Deleting an account (#5604)** removes what that person wrote in any thread (their `order_messages`) and any thread left with nothing in it; what the other person wrote stays, as direct messages do. The order itself is kept as its own record. The Privacy page says so.
- `GET /api/auth/export-data` lists a person's own threads with every message under `communication.orderThreads` (role, other party, product, `you`/`them`, text, time).

## Direct messages

docs/SPEC.md's "Voice" bullet: "Direct messaging requires the higher
(ID-verified) trust tier on both sides, plus an existing accepted
friendship between them (#1637)." #1002's own go-ahead, 2026-10-11. One
`direct_messages` row (see `migrations/0120_direct_messages.sql`) per
message, not per thread — a "thread" is just every row between the same
two `builderId`s, computed on read the same way "Friend requests" above
computes its own per-caller fields. Gated on two independent conditions,
both re-checked on every send (never just read once and trusted):
`trust_tier === 'id_verified'` for the calling builder's own account
(`requireIdVerifiedSessionBuilder`/`assertIdVerified`, `403` with
`{ idVerificationRequired: true }`) and for the recipient's (`403`, a
different message, no `idVerificationRequired` flag since there's
nothing the caller's own account can do about someone else's
verification), and an existing `accepted` friendship between the two
(`assertAcceptedFriendship`, `403` — the same unordered-pair friendship
check "Friend requests" above describes for its own duplicate-request
guard). Unlike the one-time verified-builder-list check "Friend
requests" never needed, the ID-verification check here is deliberately
its own assert (`assertIdVerified`, not the laxer `trust_tier !== 'none'`
`assertVerified` used elsewhere) — #1002's own requirement is the
higher, government-ID tier specifically for both sides, not just any
verification.

### Message object

```json
{
  "messageId": "message-3f1a9c20-9e44-4b7a-8c3d-1a2b3c4d5e6f",
  "senderUserId": "user-alice",
  "recipientUserId": "user-bob",
  "senderBuilderId": "builder-alice",
  "recipientBuilderId": "builder-bob",
  "text": "hey!",
  "createdAt": "2026-10-11T00:00:00.000Z",
  "readAt": null
}
```

Messages are stored against the two **accounts** (`direct_messages.sender_user_id`
/ `recipient_user_id`, migrations/0191, #3146), not the builder profiles, so a
thread and its unread counts survive either person resetting their builder
profile. `senderUserId`/`recipientUserId` are the stable ids.
`senderBuilderId`/`recipientBuilderId` stay in the shape because the friends
list, the thread query and the send body still address people by builder id;
each is that person's **current** builder profile, or `null` if they have none
(account deleted, or profile reset and not yet recreated). The columns
`sender_builder_id`/`recipient_builder_id` were dropped by 6/6 (#3149). A legacy row whose accounts could not be recovered
by the migration (its builder was already reset, or had no account) is left in
place but belongs to no thread. Account deletion does not delete messages, so
the other person's history survives, as it did before.

### `GET /api/direct-messages?withBuilderId=X`

Requires an ID-verified session. Lists every message either sent to or
received from `withBuilderId`, newest first, cursor-paginated the same
way as `GET /api/friendships` — `limit` (default and max 100) and
`cursor`/`nextCursor`, ordered `created_at DESC, message_id DESC`. No
friendship check on read — once sent, a message stays visible in history
the same way email/chat history survives an unfriend; only a new send
(`POST` below) is gated on a *currently* accepted friendship.
`withBuilderId` is resolved to its account; an id that names no current
builder (that person reset their profile or deleted their account since the
client loaded it) returns an empty thread, not an error.

### `GET /api/direct-messages/unread-count`

Requires an ID-verified session. Returns `{ "count": N }`, the number of
the caller's own received messages with `readAt` still `null` — the
badge count behind `#dm-badge` (#1661). A message whose sender's account was deleted is not counted
(#4836): it stays in the history but its thread can no longer be opened, so it could never be read to clear the badge.

### `POST /api/direct-messages`

Requires an ID-verified session.

```json
{ "recipientBuilderId": "...", "text": "..." }
```

`400` if `recipientBuilderId` is the caller's own builder, doesn't
reference an existing builder, or `text` is missing or over 280
characters. `403` if the recipient isn't ID-verified, or if no accepted
friendship exists between the two builders. `429` after 20 requests per
15 minutes from the same calling account (see "Rate limiting" above; the bucket
is keyed on the account, so resetting a builder profile does not reset it).
Returns `201` with the new message. Notifies `recipientBuilderId` (the
generic notification system above, the same "no passive way to find out"
fix #319 already applied to friend requests) — there's no dedicated
"new DM" push channel, so the existing Notices panel is what actually
tells the recipient a message arrived.

### `POST /api/direct-messages/mark-read`

Requires an ID-verified session.

```json
{ "withBuilderId": "..." }
```

Marks every one of the caller's own received-and-unread messages from
`withBuilderId` as read in one call (`withBuilderId` always comes from
the request body here, unlike a single-row `PATCH` by id, since this
marks a whole thread at once) — mirrors `POST
/api/notifications/mark-all-read`'s own bulk shape. Always returns
`{ "ok": true }`, even if nothing was unread. `429` after 200 calls per
15 minutes from the same calling account, under its own bucket separate
from the send endpoint's — a much higher ceiling than most mutate
buckets (#2260) because the frontend auto-fires this on every render of
an open DM thread (on open, and again after every message sent), not
just on a deliberate user action the way notification mark-read's own
20/15min limit is.

### `POST /api/direct-messages/reports` (#4169)

A conduct report about someone the caller has a conversation with, the third of its kind beside
`POST /api/nearby-chat/report` and `POST /api/voice/report` ("Parity across sibling surfaces"). ID-verified
callers only. Body `{ reportedBuilderId, reason? }` (reason at most 280 characters). Answers `201 { reportId }`
and nothing more, the same whether the report is new or a repeat.

The caller must have exchanged at least one message with the person, in either direction: otherwise `403`; the
caller themselves or an unknown id is `400`. It writes one `direct_message_reports` row per reporter and reported
account pair and one Control Room card of kind `direct-message-report` (repeats append to the card and re-queue it
if closed, through the shared `fileConductReport`). The report holds who reported whom and the reason, never any
message text, and an admin does not read the thread; the reported person is told nothing (a conduct report is
invisible to them, like the other two). Deleting the reporter's account removes their reports.


### Frontend wiring

Reached only from an accepted friend's own row in the Friends modal (no
top-level nav entry of its own) — a "Message" button next to Remove
opens `#dm-modal` (`openDmModal`), which lists the thread and lets the
caller compose a reply, and carries "Report this person" and "Block this person" side by side in its header
(#4169, #3140); Report asks for an optional reason in the shared report dialog and says the outcome in the thread's
own status line. `#dm-badge`, next to `#friends-badge` on the
account-menu toggle, shows the unread count from `GET
/api/direct-messages/unread-count` (#1661).

### Testing note

`worker/direct-messages.test.js` owns the backend contract: both
verification-tier gates (sender and recipient, independently), the
friendship gate, self-send rejection, unknown-recipient rejection, the
280-character cap, the send/notify/appears-on-both-sides/mark-read-
clears-unread happy path, and that message history survives the
friendship ending (a new send no longer allowed, but nothing already
sent disappears) or either side resetting their builder profile (#1690
— messages are keyed on the two accounts (`sender_user_id`/
`recipient_user_id`, no foreign key), specifically so the surviving
party's own copy of a thread is never destroyed by an action only the
other party took). `e2e/direct-messages-gating.test.mjs` covers what only
a real browser can show: since this deployment never configures
`DIDIT_API_KEY` (same constraint `e2e/didit-verification.test.mjs`
documents for itself), no e2e session can actually reach
`trust_tier === 'id_verified'` — so this test instead confirms the
"Message" button stays hidden for two accepted, credit-card-only
(not id-verified) friends, and that a direct `POST
/api/direct-messages` against the real dev server still gets rejected
even bypassing that button entirely.

## Addresses (#4598)

The addresses a person ships to, kept on the account (`migrations/0244_user_addresses.sql`, keyed on `user_id`).
Personal data of a new kind: every route needs a current (not suspended) session and reads and writes only the
caller's own rows. Another person's address answers `404 Address not found`, exactly like one that does not exist.
No admin page reads them (the look-only role will see them masked when one does). Writes share an
`address-mutate` rate limit (30 per window). Later shipping pieces copy an address onto an order for that
order's buyer and seller; nothing else reads one.

An address is `{ recipientName, line1, line2, city, region, postalCode, country, phone }`. Required: recipient
name, line 1, city, postal code, country (an ISO 3166-1 alpha-2 code, upper-cased); a state or region is also
required for `US`, `CA` and `AU`. Postal codes get a light check by country (5 digits or ZIP+4 for `US`, `A1A 1A1`
for `CA`, 3 to 12 letters, digits, spaces or hyphens elsewhere). Phone is optional (digits, spaces, `+ ( ) -`).
A refusal is `400 { error, field }` naming the field and saying why.

### `GET /api/addresses`

`{ "addresses": [{ "addressId", "recipientName", "line1", "line2", "city", "region", "postalCode", "country",
"phone", "isDefault", "createdAt", "updatedAt" }], "maxAddresses": 10, "regionRequiredFor": ["US", "CA", "AU"],
"countries": [{ "code": "US", "name": "United States" }, ...] }`, the default first, then oldest first. The last two
let a client say what is needed and offer the countries without a second copy of either.

### `POST /api/addresses`

Body: an address. `201 { "address": {...} }`. The first address a person adds is their default. At most 10:
the eleventh answers `409 { error: "You can keep up to 10 addresses. Remove one to add another.", limit: 10 }`
(the cap is decided by the INSERT itself, so two requests at once cannot both slip under it).

### `PATCH /api/addresses/:addressId`

Body: the whole address (the same rules as a new one). `200 { "address": {...} }`.

### `DELETE /api/addresses/:addressId`

`200 { "removed": true }`. Removing the default hands the default to the oldest address left.

### `POST /api/addresses/:addressId/default`

Makes that address the one default (a unique partial index guarantees at most one per account).
`200 { "addresses": [...] }`.

Account deletion removes a person's addresses (gated like the rest of the deletion), and the data export lists
them as `communication.addresses`.

## Basket (#4611)

The lines of a person's basket, kept on the account (`migrations/0249_basket_lines.sql`, keyed on `user_id`). This
piece only stores lines; pricing a basket and paying it come in later pieces (#4613, #4614). Every route needs a
current (not suspended) session and reads and writes only the caller's own lines. A line is a **placed item**
(`instanceId`), not a product, because the builder's commission follows the lándlet the item stands on; there is one
line per item and `quantity` says how many. **The price is never stored on a line.** Writes share a `basket-mutate`
rate limit (60 per window).

### `GET /api/basket`

`{ "lines": [{ "instanceId", "quantity", "addedAt", "updatedAt", "templateId", "productName", "sellerId", "sellerName", "onceOnly" }], "maxLines": 20,
"maxQuantity": 1000 }`, oldest first. `templateId`, `productName`, `sellerId` and `sellerName` only name the line in a list (the leaf groups by seller);
they are `null` when the item, its product or its seller is gone (the line is kept, never dropped silently).

### `POST /api/basket`

Body: `{ "instanceId", "quantity"? }` (quantity defaults to 1). `201 { "line": {...} }`. An item already in the basket
has its quantity added to (stopping at `maxQuantity`), never a second line. At most 20 different items: the
twenty-first answers `409 { error: "A basket holds up to 20 different products. Remove one to add another.", limit: 20 }`
(the cap is decided by the INSERT itself, so two requests at once cannot both slip under it). `404` when the item is
not on a lándlet any more; `400` when its product has no price, is a test model, is delisted or is hidden pending
review; `400 { error, field: "quantity" }` for a quantity that is not a whole number from 1 to 1000. Whether the item
can be bought right now (stock, seller, price changed) is not checked here: the quote says so per line.

**An avatar or an animation (#5256)** goes in the cart too, one of each: the quantity is always 1 (`400 { field: "quantity", limit: 1 }`
for more), adding it again changes nothing, a second copy of the same product placed elsewhere answers
`409 { code: "already_in_cart", error: "This is already in your cart." }`, and one the buyer already owns answers
`409 { code: "already_owned" }` as Buy does. The quote also marks a line of quantity above one, or a second line of the same product (rows
an older cart could hold), `cannot_buy` with the same sentence, so the checkout (which prices through the quote) never charges for one twice.
Each listed line carries `onceOnly` (`true` for an avatar or an animation): the leaf draws no quantity control for such a line, only Remove.

### `PATCH /api/basket/:instanceId`

Body: `{ "quantity" }`, the new quantity. `200 { "line": {...} }`; `404` when that item is not in the caller's basket
(another person's line answers exactly like one that does not exist); `400` for a quantity above 1 on an avatar or an animation (#5256).

### `DELETE /api/basket/:instanceId`

`200 { "removed": true }`, also when there was nothing to remove.

Account deletion removes a person's basket lines (gated like the rest of the deletion), and the data export lists
them as `communication.basketLines`.

### `GET /api/basket-config` (#4664)

Public, no session: `{ "checkoutEnabled": true|false, "paymentChoice": true|false }`, `checkoutEnabled` true only when `BASKET_CHECKOUT_ENABLED` is the string `true`,
the same switch `POST /api/basket/checkout` reads. The client reads it once per page and draws **Add to basket** on a
product card and the **Basket** petal in Shop's stem only while it is true, so a shopper is never offered a basket that
nothing can pay for ("a control is not drawn for a person it can only refuse"). Lines already in the table stay there.
The variable is the plain `vars` entry in `wrangler.jsonc` (#4666 step 3; on since 2026-12-11 by the owner's yes), so it is read
there and switched off by reverting it; the test suite starts with it off (`vitest.config.js`). Flipping the variable is the
whole release of the basket's buttons; while it is off the routes above still answer, they are just not reached from the app.

The answer also carries `"paymentChoice": true|false` (#5143): whether `PAYMENT_CHOICE_ENABLED` is the string `true`. The app
reads it from this same request and words what a refund returns for the state in force (see "The app's refund wording follows
the payment switch" under the Terms and Privacy pages).

### `GET /api/seller-receives?priceCents=1000` (#5142)

What a seller receives from one sale at a price, for the line under a price field in Sell (the Add a product price and Edit
price). Signed in and past the adult step, like the rest of the world; no seller profile is needed, it is arithmetic.

- While `PAYMENT_CHOICE_ENABLED` is off: `{ "shown": false }`, whatever is asked. No line is drawn, and the page remembers the
  answer and does not ask again. What is live today is as it was.
- With it on: `{ "shown": true, "priceCents": 1000, "cardChargeCents": 59, "netPriceCents": 941, "commissionCents": 28,
  "commissionPercent": 3, "receiveCents": 913 }`. The figures come from `computePurchaseAmounts`, the function the checkout
  itself uses, with the same rates and way of paying, so the line cannot disagree with a charge (`worker/seller-receives.test.js`
  holds it to a card and a bank checkout for a spread of prices). `cardChargeCents` is what the card companies charge on a
  card payment of that price, `netPriceCents` the price net of it (what a bank payment pays, and what the commission is taken
  on), and `receiveCents` is the same whichever way the shopper pays.
- `priceCents` must be a whole number of cents from 1 up to the ceiling a checkout accepts; anything else is `400`.

It is the product's own price bought on its own. Shipping a seller charges is added to what the shopper pays and the shares
are taken on it too; a cart is one payment, so the fixed part of the card companies' charge is shared between its products
and a seller receives a little more there. The sentence the line shows is `sellerReceivesLine` in `shared/payment-copy.js`:
"You receive $9.13 when this is bought on its own at $10.00. The card companies' charge on that payment is $0.59, which a
shopper who pays by bank does not pay. Of the other $9.41, 3% goes to three equal partners: the builder whose lándlet it
came from, higglehaven, and the bank that moves the money."

### `GET /api/seller-stock-holds` (#5142)

How much of the signed-in person's own stock is held for bank payments that are on their way, so the seller's card in the
showroom can say why a count is lower. A bank payment takes what it pays for out of `catalog_templates.stock_quantity` when it
is first known to be on its way (`bank_stock_holds`, #5141), up to four business days before any order exists; the card
otherwise read a lower number, or "Sold out", with nothing in Orders to explain it.

`{ "shown": true, "holds": [{ "templateId": "...", "quantity": 1, "stockQuantity": 4 }] }`: one row per product with something held (`stockQuantity` is the product's stock as it is now, lowered by the hold, so the card draws both numbers from one answer, #5542), the sum over
every payment holding it, ordered by `templateId`. Only applied holds with a quantity above zero; a product with no stock
count never has one. It names no buyer and no payment.

- For the session's own products only (the seller is resolved from the session, never from the request). A person who has
  never sold is answered with no holds, and no seller profile is made for them. Not signed in: `401`.
- `shown` is `false` only while `PAYMENT_CHOICE_ENABLED` is off and nothing is held; the page then remembers the answer and
  does not ask again. A hold that outlives the switch being turned off is still told.
- A plain GET, no writes.

The card (`src/sell/productCard.js`, with `src/sell/stockHolds.js`) asks when it opens on a product that has a stock number,
keeps the answer for 30 seconds, and reads "2 in stock. 1 more is held for a bank payment on its way." or, when the last one is
held, "None in stock. 1 is held for a bank payment on its way." in place of "Sold out". The hint under the stock field adds
"1 held for a bank payment is not counted in this number. It comes back if the payment does not arrive.", because a seller who
corrects the count upward would have one too many when the order arrives. The sentences are `stockHeldForBankLine` and
`stockHeldForBankHint` in `shared/payment-copy.js`.

### `GET /api/shipping-config` (#4603, slice 5)

Public, no session: `{ "costsEnabled": true|false }`, true only when `SHIPPING_COSTS_ENABLED` is the string `true`, the same
switch the card purchase and the basket read before they add a stored shipping cost. The client reads it once per page and
draws a seller's shipping-cost fields (a cost and an each-additional amount per zone, and the opt-in regional amounts under the
United States row) only while it is true, so a seller is never offered a field nothing will charge ("a control is not drawn
for a person it can only refuse"); until the answer is in, or when it cannot be read, nothing is drawn. It replaces the
`?shipcost=included` address the fields were tried behind. A seller's stored costs are kept whatever it says. Turning the
variable on is the owner's own yes: it is the plain `vars` entry in `wrangler.jsonc`, switched off by reverting it, and the test suite starts with it off (`vitest.config.js`).

### `GET /api/basket/quote` (#4613)

What paying the basket would do, without doing it: nothing is created and no card is touched. Needs a verified session
(the same gate as `GET /api/instances/:id/purchase-quote`) and shares its `basket-quote` rate limit (60 per window).
Every line is judged by the same function Buy uses (`resolvePurchaseTarget`), so a basket and a Buy cannot disagree,
and each comes back with a `status` of its own; **no line is ever dropped silently**:

```json
{
  "lines": [{ "instanceId", "quantity", "productName", "sellerId", "unitPriceCents", "lineTotalCents",
              "commissionCents", "paysWithCard", "requiresShippingAddress", "status": "ok",
              "lineShippingCents" /* only when the line carries shipping (#5138); display only */ }],
  "sellers": [{ "sellerId", "goodsCents", "commissionCents", "shippingCents", "lineCount" }],
  "totals": { "goodsCents", "shippingCents", "totalCents" },
  "payable": true
}
```

`status` is `ok`, `price_changed` (with `previousUnitPriceCents` and the new `unitPriceCents`), `sold_out`,
`seller_not_selling` (the seller is suspended), `not_for_sale` (delisted, hidden pending review, no price, a test model,
or its lándlet owner is suspended), `seller_not_ready` (the seller cannot be paid yet), `already_owned` (an avatar or an
animation the person has), `item_gone` (no longer on a lándlet) or `cannot_buy`; a line that cannot be bought carries the
refusal's `code` and `message` instead of prices. `?expected=<instanceId>:<unitPriceCents>` (repeatable, up to 20) says
what price the person last saw, so a line whose live price differs is `price_changed`, as in Buy's own check (#4456).
Totals, `sellers` and commission cover only the `ok` lines; `payable` is true when the basket has lines and every one is
`ok`. Commission is the single purchase's own math (`computePurchaseAmounts`), per line, so a basket is the sum of the
purchases it replaces.

`?priceForMe=1` (#4970, part of #4603; the Basket leaf asks this way, and only while shipping costs are switched on): with
`SHIPPING_COSTS_ENABLED` on, the quote is priced for the signed-in buyer's own saved address, the one the address step of a
basket starts on (the default, else the first saved one: the same shared choice as the product card's price, #4958), so
`totals.totalCents` is the one price, shipping included, that the payment sheet and the order carry for that address (the
same `basketShippingShares` and `computePurchaseAmounts` the checkout runs). The answer adds two booleans: `shippingIncluded`
(shipping is part of the figures) and `needsDestination` (something in the basket is shipped and there is no usable
destination: the buyer has no saved address, or a shipped line is not sent to the one the address step starts on, which the
checkout would refuse; the figures are then not a final amount, and the leaf draws no Total and Pay names no amount).
It never carries the address or any field of it, and only the signed-in buyer's own addresses are read. A `country=` in
the query (the older way to ask for a destination) still wins over the saved address. With the switch off, or without
`priceForMe`, the answer is exactly what it was and carries neither boolean.

**Shipping** is per seller, never netted across sellers: each item pays its per-item amount, except that every item after
the first pays its "each additional product" amount when the seller set one; the first item is the one with the largest
per-item amount, so the order things were added never changes the price (`combinedShippingCents`, with the three worked
examples of #4604's design as tests). Each line carries its own share of its seller's one amount (`shippingSharesCents`),
so a refund of one line returns what that line was charged; when two lines tie exactly (the same per-item and additional
amounts), the placed item with the smaller id carries the first-item amount, so the split never depends on which was added
to the basket first (#4982). Until a seller can set a cost per zone (#4603) every amount is zero, so
`shippingCents` is `0` today.

### `POST /api/basket/checkout` (#4614)

Pays the signed-in person's whole basket with one card payment. **Off unless the environment variable
`BASKET_CHECKOUT_ENABLED` is the string `true`** (answers 404 otherwise). It is on in `wrangler.jsonc` since 2026-12-11;
refunds, disputes and payout requests handle a basket line (#4616) and the Cart leaf calls it (#4664).

Body: `{ shippingAddress?, expected?: { "<instanceId>": <unitPriceCents> } }`. Every line is judged by the same function
as the basket quote; if any line cannot be bought, or one cannot be paid by card, nothing is charged and the answer is
`409` with `lines` (each with its own `status`). Otherwise one PaymentIntent is created on the platform's own account
(`transfer_group` = the order id; its metadata is only `basketOrderId` and the address) and the answer is
`{ requiresPayment, basketOrderId, totalCents, clientSecret, paymentIntentId, publishableKey }`.

**A repeat is handed the same payment (#4789).** If this person already has a `pending` order, started in the last 15
minutes, for exactly the same lines (same products, quantities and line totals, in order) and the same address, and its
PaymentIntent is still payable at Stripe (`requires_payment_method`, `requires_confirmation` or `requires_action`, for the
same amount), the answer is that order's own fields (same `basketOrderId`, `paymentIntentId` and `clientSecret`) and no
second order or PaymentIntent is made. A double tap, or a retry after a response that never arrived, therefore cannot leave
two payments the person could confirm. Any trouble finding or reading the earlier payment starts a new one, as before.
Two requests that arrive at the same instant, before the first has its PaymentIntent, can still make two orders.

Finalize is the existing `POST /api/purchases/finalize` and the `payment_intent.succeeded` webhook (both reach
`finalizeSucceededPaymentIntent`, which branches on `metadata.basketOrderId`). It records each line as an ordinary
purchase (`purchases.basket_order_id`, `basket_line_no`), once per line however often it runs, then makes one Stripe
Transfer per seller for the price minus the commission (`purchases.stripe_transfer_id`), then marks the order `paid`
and removes the bought items from the basket. A basket line is not payout-eligible until its Transfer exists. A failure
throws so the webhook is redelivered, except in the buyer's own `POST /api/purchases/finalize`: once the order is recorded
the buyer is answered with it whatever happened to a seller's Transfer, which stays ours to make (the webhook's
redelivery, and `retryMissingBasketTransfers` on the cron), and the provider's reason is logged, never sent (#5140). For a
cart paid by bank the Transfer comes out of the platform's available Stripe balance (found in Stripe's test mode: tying it
to the charge does not exempt it, as it does for a card whose money is still pending), so it can be refused while the
order is good. The call that marks the order `paid` (once, however often finalize runs) also sends
the buyer one receipt email, a part per seller and the total, best effort: a mail failure never fails the payment (#4617).
`GET /api/purchases/mine` carries `basketOrderId` on each line of a basket order (null otherwise), so My purchases shows
the lines as one order.

`GET /api/purchases/mine` also carries `sellerCannotShip` on each order (#4823): true for a paid, unshipped, unrefunded, physical order whose seller has an unlifted suspension, so My purchases can say "The seller cannot ship it right now" in plain words (no reason, never the word suspended); it clears by itself when the suspension is lifted.

`GET /api/purchases/mine` also carries `testPurchase` on each order (#5534): true for an order with a price and no payment on
record, which is the no-card path only (an admin buying from a seller without finished payouts, #653); false for a card
payment, a bank payment, each line of a cart order and a free product. My purchases shows "Test purchase: no card was asked
for and nothing was charged." on those and no others (#5120). The payment's own id is not sent. Before #5534 the page decided
this from a `paymentIntentId` the route never sent, so every paid order carried the line.

Refunds and disputes (#4616) work per line. `POST /api/purchases/:id/refund` on a basket line refunds the buyer's 99% from
the shared payment and pulls that line's seller part (price minus commission) back out of the order's Transfer; the
commission share is not reversed. A `charge.dispute.*` event on the shared charge applies to every line of the order; a
`charge.refunded` event for a basket payment is only logged, because this app records each refund itself. A seller who is
suspended or closed before the Transfer has their lines refunded whole to the buyer and receives no Transfer.

**Sweeps on the cron (#4615, `worker/lib/basket-sweeps.js`).** Two jobs keep a paid basket from being lost; both only
finish or close what Stripe already says and both are idempotent. (1) A `pending` order older than 15 minutes is looked up
at Stripe: a succeeded payment is finalized now (a lost webhook, or a Transfer that failed and was never retried); a
cancelled one closes the order; one nobody paid within a day is cancelled at Stripe and the order set to `cancelled`, as is
an order whose payment was never created. A payment that succeeded is never cancelled, however old. A Stripe failure
leaves the order pending for the next run, and one order's failure never stops the others (25 per run). (2) A paid
order's line whose seller's share has no Transfer yet (the seller had no payout account when it was paid) is retried
once the seller has one, and the seller gets the notice "The payment for one of your sales has now been sent to your
payout account." once, for the lines whose Transfer it made. A refunded line does not trigger a retry, and a seller suspended or closed
in the meantime has the line refunded whole by the same transfer step (#4616) and is not told it was sent.

## Shipping destination (#4602)

`GET /api/shipping-destination` (session) answers `{ destination: { country, source, chosenCountry, dimUnshippable }, countries }`.
`country` is where "ships to me" is judged from: the country of the default address (`source: "address"`), else the
country the person chose (`source: "chosen"`), else `null` (nothing is dimmed). `PUT /api/shipping-destination` takes
`{ dimUnshippable?: boolean, country?: <ISO code> | null }` (at least one) and answers `{ destination }`; a bad country is
`400 { error, field: "country" }`. Both are the caller's own account only and share the `address-mutate` rate limit.

## Blocks (#3140)

A durable, **silent** block between two people, keyed on the account
(`user_id`), not the resettable builder profile (`migrations/0188_user_blocks.sql`).
The blocked person is never notified and nothing in any response they get
differs from a stranger's. All three routes need a signed-in, non-suspended account; blocking does
**not** require ID verification. Writes share a `block-mutate` rate limit
(20 per window).

### `POST /api/blocks`

Body: `{ "builderId": "..." }` or `{ "userId": "..." }` (a builder id is
resolved to its account by the server; a client-supplied mapping is never
trusted). Idempotent: blocking someone already blocked is the same `201`.
In one atomic batch it also silently deletes any friendship or pending friend
request between the two people, in either direction. Response:
`201 { "blocked": true, "userId": "..." }`. `400` for blocking yourself or no
target, `404` when no live account matches.

### `DELETE /api/blocks/:userId`

Idempotent: unblocking someone who is not blocked is the same `200
{ "blocked": false, "userId": "..." }`.

### `GET /api/blocks`

The caller's own list only, newest first, up to 200:
`{ "blocks": [{ "userId": "...", "username": "...", "blockedAt": "..." }] }`.
Nothing here ever reveals that the caller has been blocked by someone else.
Account deletion removes a person's rows in both directions.

### What a block does (#3143)

One shared predicate (`notBlockedEitherWaySql`/`notBlockedBySql` in
`worker/lib/auth.js`) applies a block to every person-to-person surface, for
a block from A against B. Nothing ever changes for B.

- **Presence** (`GET /api/presence`): A's list omits B and B's omits A.
- **Nearby chat** (`GET /api/nearby-chat`): each omits the other's messages.
  Sending is unchanged.
- **Voice signaling**: `POST /api/voice/signal` between the two is accepted
  with the usual `201` but never stored; `GET` also withholds anything queued
  earlier (it reappears after an unblock). Blocking removes the pair's
  friend voice channel memberships (the blocked person leaves the blocker's
  channel, the blocker leaves theirs), and the channel listing omits the
  other person.
- **Direct messages**: the friendship is already severed, so B's send gets
  the same `403` a non-friend gets. A's `unread-count` excludes B; A can
  still read the history.
- **Friend requests**: B's request to A is stored and answered like any other
  (B still sees it pending) but sends A no notification, is omitted from A's
  `GET /api/friendships`, and cannot be accepted (`404`). A requesting B
  while blocking them gets `400` ("Unblock this person before sending a
  friend request.").
- **Conduct reports** are unaffected: A can still report B.

## Nearby chat

Tracking issue #2777 (docs/SPEC.md §2's "Text chat available as an
alternative [to voice]"). A nearby-avatars-only text channel — not
friend-only, not DM — scoped to whichever landlet/region the caller is
currently standing in. `nearby_chat_messages`
(`migrations/0155_nearby_chat_messages.sql`) is deliberately ephemeral
live state, same shape as `avatar_presence` above, not a persistent chat
log: pruned by its own cron sweep (`pruneStaleNearbyChatMessages`, a
30-minute window — longer than presence's own 5-minute cleanup, since a
chat message someone's still reading needs to survive longer than a
position report's own much shorter "are they even still online" check).

**Gating**: requires `trust_tier === 'id_verified'` specifically
(`requireIdVerifiedSessionBuilder`), the same higher bar direct messages
require per SPEC §6 — not presence/avatar-visibility's own looser
`trust_tier !== 'none'` bar.

**Landlet scoping**: never a client-supplied parameter — derived from the
caller's own last-reported, not-yet-stale `avatar_presence` row
(`callersCurrentLandletId`), the exact same anti-spoof reasoning #2269
already established for `GET /api/presence`. A caller with no recent
presence row at all gets an empty read (`GET`) or a `400` (`POST`, since
there's nowhere to scope the message to) rather than a message landing in
an undefined or global scope.

### Message object

```json
{
  "messageId": "nearby-chat-3f1a9c20-9e44-4b7a-8c3d-1a2b3c4d5e6f",
  "userId": "user-alice",
  "builderId": "builder-alice",
  "text": "hi!",
  "createdAt": "2026-10-25T00:00:00.000Z"
}
```

A message is stored against the author's account (`userId`, #3147);
`builderId` is that person's *current* builder profile, which is what the
client keys mutes and labels on. A message whose author has no builder
profile at the moment (they just reset it) is left out of the read.

### `GET /api/nearby-chat`

Requires an ID-verified session. Returns every message in the caller's
current landlet, polled *forward* from a cursor — `{ "messages": [...],
"nextCursor": "...", "landletId": "..." }`, ordered `created_at ASC,
message_id ASC` (unlike direct messages' own descending "most recent page"
cursor, this is a live feed a client tails forward in time, not a history
paged backward through). `limit` (default and max 100 — see `queryLimit`'s
own shared cap). When there are no new messages since the given cursor,
`nextCursor` echoes the same cursor back rather than returning `null`, so a
quiet stretch doesn't make the client lose its place and re-fetch history
it already has. Returns `{ "messages": [], "nextCursor": null, "landletId":
null }` when the caller has no recent-enough presence row — nowhere to
scope the read to. `landletId` (#2802) is the landlet this response was
actually computed for — a client whose own cursor/log state is scoped to
whichever landlet it last polled must compare this against what it saw
last time and reset (cursor, dedup set, and the rendered log) on a change,
since a cursor computed against one landlet is meaningless applied to
another's messages. `429` after 600 requests per 15 minutes from the same
calling builder (the same cadence/budget `GET /api/presence`'s own
nearby-avatars poll shares, since the client polls both at a comparable
rate while the chat panel is open).

### `POST /api/nearby-chat`

Requires an ID-verified session.

```json
{ "text": "..." }
```

`400` if the caller has no recent-enough presence row to scope the
message to, or if `text` is missing or over 280 characters. `429` after
60 requests per 15 minutes from the same calling builder — a higher
ceiling than direct messages' own 20/15min, since an active nearby
conversation between several people plausibly sends far more than DMs'
own "occasional message to one specific friend" pattern. Returns `201`
with the new message.

### Frontend wiring

`src/shop/nearbyChat.js` — a fully self-contained Shop-mode leaf (no
`main.js`/`presenceAndContent.js` legacy to respect, same shape
`src/feedback/submitFeedbackUI.js` already established). The
Chat petal of the flower (`#bud-petal-shop-chat`, #3556) opens a leaf that borrows
`#shop-nearby-chat-panel`'s log + input while it is open (a person who is not
ID-verified is told so there instead), so nothing stands on the world, per docs/SPEC.md
§1's "leave plenty of screen space open." Polled every 2 seconds
(`NEARBY_CHAT_POLL_INTERVAL_MS`) from `pollNearbyChatIfNeeded`, called
every Shop-mode render tick from `src/shop/flightMovement.js`'s movement
loop alongside `pollNearbyPresenceIfNeeded` — never awaited by its caller,
same "don't stall the render loop on a slow/failed request" shape that
function already uses.

### Testing note

`worker/nearby-chat.test.js` owns the backend contract: the id_verified
gate, the no-presence/stale-presence `400`s on send, the 280-character
cap, landlet scoping (two builders in different landlets each only see
their own), seeing another builder's message when sharing the same
landlet, forward-cursor polling (including the same-cursor-echoed-back-
when-quiet behavior and a malformed cursor's `400`), and the covering
index. `worker/nearby-chat-cleanup.test.js` covers
`pruneStaleNearbyChatMessages` directly, the same shape
`avatar-presence-cleanup.test.js` already established for its own sweep.

## Proximity voice signaling (#2817)

Sub-issue of #2780 (itself sub-issue of #2777, docs/SPEC.md §2's "100 feet
(~30m) of complete silence as the outer range, with volume ramping up
gradually as avatars get closer"). This is the backend half only — a
point-to-point WebRTC signaling relay (SDP offer/answer, ICE candidates)
between two nearby avatars' browsers, mirroring Nearby chat's own gating
and landlet-scoping conventions above as closely as possible. The actual
`RTCPeerConnection` client code, mic permission UX, distance-based gain
curve, and flying-avatar exclusion are a separate, not-yet-landed
sub-issue (#2818) that consumes these endpoints; per-shopper mute/report
is a further sub-issue (#2819) on top of that. #2778's owner resolution
(closed 2026-10-27) settled the three judgment calls these sub-issues
depend on: mic muted by default every session (no auto-activate), a
report+mute mechanism beyond the trust-tier gate is required, and TURN
relay is self-hosted (a GCP VM running coturn) — the
signaling relay below is agnostic to which TURN server backs it.

**Gating**: requires `trust_tier === 'id_verified'`
(`requireIdVerifiedSessionBuilder`), same bar as Nearby chat and direct
messages, per SPEC §6.

**Landlet scoping, point-to-point**: unlike Nearby chat's landlet-wide
broadcast, each `voice_signaling_messages`
(`migrations/0157_voice_signaling_messages.sql`) row is addressed to one
specific `toBuilderId` — `GET` only ever returns messages where the
caller is the recipient. The server independently derives *both* the
caller's and the named recipient's current landlet via
`callersCurrentLandletId` (never trusting either side's own claim, the
same #2269 anti-spoof reasoning) and rejects (`400`) unless they match —
this is what makes the 100ft voice range a real, server-enforced boundary
on who a connection can be set up with, not just a client-side rendering
choice. Like Nearby chat, this is deliberately ephemeral live state —
`pruneStaleVoiceSignalingMessages` sweeps rows older than 2 minutes (much
tighter than chat's 30-minute window, since a signaling message is only
useful for the few seconds a connection is actually being negotiated).

### Signal message object

```json
{
  "messageId": "voice-signal-3f1a9c20-9e44-4b7a-8c3d-1a2b3c4d5e6f",
  "fromUserId": "user-alice",
  "fromBuilderId": "builder-alice",
  "channelOwnerBuilderId": null,
  "channelOwnerUserId": null,
  "kind": "offer",
  "payload": { "sdp": "..." },
  "createdAt": "2026-10-27T00:00:00.000Z"
}
```

Signals are stored against the two accounts (#3147): `POST` still takes
`toBuilderId` (and `channelOwnerBuilderId`) and resolves them to accounts on
the server, and a builder id that resolves to nobody is refused exactly like
one that is not in range. `fromBuilderId` / `channelOwnerBuilderId` are those
people's *current* builder profiles; a signal whose sender has none right now
is not delivered. `channelOwnerBuilderId` / `channelOwnerUserId` are set only
for a signal relayed under a friend voice channel (below).

`kind` is one of `"offer"`, `"answer"`, `"ice-candidate"`. `payload` is an
opaque JSON value (an SDP string/object or an ICE candidate object) — the
server stores and relays it verbatim without inspecting its shape; the
client-side WebRTC stack is the actual producer/consumer.

### `GET /api/voice/ice-config`

Same `id_verified` gate and a per-builder rate limit. Returns
`{ iceServers }`: a public STUN entry always, plus a TURN entry once
`TURN_SERVER_URL` is set. The TURN secrets are Worker secrets, never
committed:

- `TURN_SERVER_URL` — the relay's `turn:` URL.
- `TURN_SHARED_SECRET` — coturn's `static-auth-secret` (`use-auth-secret`),
  required for the TURN entry. Each response carries a fresh credential with
  a one-hour lifetime: `username = "<expiryUnixSeconds>:<builderId>"`,
  `credential = base64(HMAC-SHA1(TURN_SHARED_SECRET, username))`. The client
  re-fetches it before it expires (`src/shop/voiceChat.js`). If
  `TURN_SERVER_URL` is set but this secret is not, the response is STUN only
  (and one error is logged per isolate); there is no static-credential
  fallback (#3134).

### `GET /api/voice/signal`

Requires an ID-verified session. Same forward-cursor poll shape as `GET
/api/nearby-chat` (`{ "messages": [...], "nextCursor": "...", "landletId":
"..." }`, `created_at ASC, message_id ASC`, same-cursor-echoed-back when
quiet, `landletId` reflecting whichever landlet the response was computed
for) — except `messages` here is only ever the caller's own inbox
(`to_builder_id = caller`), not a landlet-wide feed. **A proximity row is
delivered to its addressee wherever they stand now (`#2955`)**: it was
authorized when sent (sender and recipient in the same landlet), so two
avatars walking across a landlet boundary mid-negotiation don't lose the
signals already in flight. `landletId` is `null`
when the caller has no recent-enough presence row — but unlike `GET
/api/nearby-chat` (which really does return nothing in that case,
`nearby-chat` being inherently landlet-scoped), this still returns any
pending friend-channel-tagged message (see `channelOwnerBuilderId` below)
regardless: a null `landletId` only ever suppresses the proximity half of
this poll, never channel-tagged delivery (`#2897` — "regardless of
proximity" has to mean regardless of the *recipient's* own live position
too, not just the sender's, since `src/shop/voiceChat.js`'s own
friend-channel poll deliberately keeps running outside Shop mode's render
tick so a call can survive the recipient leaving Shop mode mid-
conversation). `429` after 600 requests per 15 minutes from the same
calling builder (same budget as `GET /api/presence`/`GET
/api/nearby-chat`'s own polls).

### `POST /api/voice/signal`

Requires an ID-verified session.

```json
{ "toBuilderId": "...", "kind": "offer", "payload": { "sdp": "..." } }
```

`400` if: the caller has no recent-enough presence row; `toBuilderId` is
the caller themselves; `kind` isn't one of the three recognized values;
`payload` is missing; `payload` serializes to over 20,000 characters (a
generous abuse cap, not real SDP/ICE validation); or `toBuilderId` isn't
*currently* reporting presence in the caller's own current landlet (the
server-enforced proximity check described above — covers both "no
presence row at all" and "presence row, but a different landlet").
`429` after 300 requests per 15 minutes from the same calling builder
(#2824 — bumped from an initial 60, sized for occasional chat sends, once
real WebRTC negotiation's own offer+answer+several-trickle-ICE-candidates
burst, often for several concurrent peers at once, turned out to burn
through that in seconds). Returns `201` with the new message.

### `POST /api/voice/report`

Sub-issue #2819's half of "per-shopper mute + report" (#2778's own
resolution: moderation beyond the id_verified gate alone requires both).
Mute itself is purely local/client-side (`src/shop/voiceChat.js`'s own
`mutedPeers`) and never calls this or any other endpoint — this is only
the report path. Requires an ID-verified session.

```json
{ "reportedBuilderId": "...", "reason": "..." }
```

`reason` is optional, capped at 280 characters. `400` if:
`reportedBuilderId` is the caller themselves, `reason` is over 280
characters once trimmed, or `reportedBuilderId` doesn't name a real
builder. `429` after 20 requests per 15 minutes from the same calling
builder (an ordinary anti-spam ceiling, not sized for real-time traffic
the way the signaling endpoints above are). Returns `201` with the new
`reportId`.

Deliberately zero-cost/consequence-free for the reporter, same philosophy
`POST /api/catalog/:templateId/flags` (see "Product flags" below) already
states for its own structurally similar report — no visible penalty to
the reporter's own account regardless of outcome, and nothing here
automatically actions the reported builder either (unlike that endpoint's
own strike ladder): a report lands as a `voice_conduct_reports`
(`migrations/0159_voice_conduct_reports.sql`) row and, in the same write,
a `kind: "voice-report"` Control Room card (direct `control_room_tasks`
write, same same-process-trusted-caller pattern `POST
/api/feedback/bug-report`'s own Control Room card uses — see "Control Room
API" below) for a human to review. Deliberately its own table rather than
reusing `product_flags`: that table's unit is a listing with a seller
strike-ladder consequence, the wrong shape for "a builder said something
inappropriate over voice chat."

One report per (reporter, reported) pair (#3122), keyed on the two
accounts (#3148): a repeat from the same reporter against the same person
is collapsed rather than rejected, including after either side has reset
their builder profile (a reset changes the builder id, not the person). A
builder with no account cannot be reported (`400`, like an unknown
builder). The rows store `reporter_user_id` / `reported_user_id`; the
reporter's report no longer cascades from their builder profile, and
deleting the reporter's whole account removes the reports they filed
(reports against an account are kept). It
returns the same `201` and the same `reportId` as the first report, so
the reporter never learns it was a repeat, and instead of a new row and a
new card it appends a dated line (with the repeat's `reason`, if any) to
the existing card, re-queuing that card if an admin had already marked it
done. A card stops accepting appended lines once its note passes 4000
characters. The same rule applies to `POST /api/nearby-chat/report`
(`nearby_chat_reports`, `kind: "nearby-chat-report"`), which otherwise
mirrors this endpoint; both go through `fileConductReport` in
`worker/lib/social.js`. `worker/conduct-report-dedupe.test.js` owns that
contract.

### Testing note

`worker/voice-signal.test.js` owns the signaling-relay backend contract:
the id_verified gate, the no-presence/different-landlet/nonexistent-
recipient/self-signal `400`s on send, the unrecognized-`kind`/missing-
payload/oversized-payload `400`s, point-to-point scoping (two recipients
in the same landlet each only see messages addressed to themselves), a
landlet change between send and poll hiding the now-stale message,
forward-cursor polling, and the covering index. `worker/voice-report.
test.js` owns `POST /api/voice/report`'s own contract: the id_verified
gate, the self-report/over-length-reason/nonexistent-recipient `400`s,
the rate limit, and that both the `voice_conduct_reports` row and the
paired Control Room card land in the same write.

## Friend group voice channels (#2781)

Sub-issue of #2777 (docs/SPEC.md §2: "Group voice channels for friends
regardless of proximity"). Extends the proximity voice signaling relay
above with a second, independent authorization path keyed by accepted
friendship (the `friendships` table, "Friendships" above) instead of
landlet/distance proximity — the WebRTC/signaling mechanism itself
(`voice_signaling_messages`, `POST`/`GET /api/voice/signal`) is unchanged
and fully reused.

**Model**: `friend_voice_channel_members`
(`migrations/0159_friend_voice_channel_members.sql`) — one channel per
owner, keyed by the owner's account (`owner_user_id`, #3147; no separate channel id,
and a profile reset no longer closes it).
Any number of that owner's accepted friends can be members; a member only
needs to be an accepted friend of the *owner*, not of every other member
— the same "anyone the host invited talks to everyone else the host
invited" shape an ordinary group call uses, not a stricter "everyone must
be mutual friends with everyone" requirement. The owner's own row
(`member_user_id = owner_user_id`) is what marks a channel
*active* — joining always inserts it (even when some other accepted
friend is the one joining), so the first join is what opens the channel;
there is no separate "start" endpoint. The owner leaving deletes every
row under their `owner_user_id` at once, closing the channel for
everyone (mirrors a host hanging up a group call); anyone else leaving
only removes their own row.

**Gating**: every endpoint below requires `trust_tier === 'id_verified'`
(`requireIdVerifiedSessionBuilder`), same bar as the signaling relay
itself.

### `GET /api/voice/friend-channels`

Returns every channel the caller is currently a member of, including one
they themselves own:

```json
{ "channels": [{
  "ownerBuilderId": "builder-alice", "ownerUserId": "user-alice",
  "members": ["builder-alice", "builder-bob"], "memberUserIds": ["user-alice", "user-bob"]
}] }
```

`ownerBuilderId` / `members` are each person's current builder profile (the
client's key); `ownerUserId` / `memberUserIds` are the stable account ids, in
the same order. A suspended or blocked (either direction) person is left out,
and a person with no builder profile at the moment is left out (for the owner,
the whole channel).

`429` after 600 requests per 15 minutes from the same calling builder
(same budget as the signaling relay's own poll).

This poll is also the member's liveness signal (#3120): it refreshes the
caller's `last_seen_at` about once a minute, and the cron removes any member
not seen for 5 minutes (a closed tab never sends a leave). When every row
of a channel has expired, the next join re-opens it and notifies the owner
again.

### `POST /api/voice/friend-channels/:ownerBuilderId/join`

No body. Joining your own channel (`ownerBuilderId` is the caller's own
`builderId`) needs no friendship check — this is also how a channel gets
started in the first place. Joining anyone else's requires an existing
*accepted* friendship with that owner (`403` otherwise, including when
only a pending request exists). Idempotent — joining twice is a no-op,
still `201`. `429` after 40 requests per 15 minutes from the same calling
builder (an ordinary low-frequency user click, not a high-volume poll).

### `POST /api/voice/friend-channels/:ownerBuilderId/leave`

No body. The owner leaving removes every member (closes the channel for
everyone); anyone else leaving only removes themselves. A quiet no-op
(`200`) if the caller was never a member. Same `429` budget as join.

### `POST /api/voice/signal` with `channelOwnerBuilderId`

The signaling relay's own `POST` body (above) takes one additional
optional field:

```json
{ "toBuilderId": "...", "kind": "offer", "payload": { "sdp": "..." }, "channelOwnerBuilderId": "builder-alice" }
```

When present, authorization is "are `toBuilderId` and the caller both
*currently* members of the friend channel owned by
`channelOwnerBuilderId` (and is that channel active, i.e. does the
owner's own row still exist)" — `sharedActiveFriendVoiceChannelExists`,
worker/lib/social.js — instead of the ordinary landlet-proximity match.
`400` if they aren't (covers "never a member," "left since joining," and
"named a channel nobody has ever opened"). The sender still needs a
recent presence row (unchanged — stored on the row the same as any other
signal), just not one that matches the recipient's. The stored message
(and `GET /api/voice/signal`'s own response shape) carries
`channelOwnerBuilderId` back — `null` for an ordinary proximity signal —
so the client can skip its distance-based gain ramp for that connection,
per SPEC's "no distance-based volume ramp here (unlike proximity voice)."
`GET /api/voice/signal` itself returns a channel-tagged row to its
recipient regardless of landlet match, since it was authorized by shared
channel membership at send time, not by a landlet in common — including
when the recipient's own landlet lookup comes back `null` entirely (`#2897`;
see `GET /api/voice/signal`'s own section above).

### Testing note

`worker/friend-voice-channels.test.js` owns this contract: join/leave's
own id_verified gate, the no-friendship/pending-only `403`s on join,
self-join-starts-a-channel, idempotent join, a third friend joining the
same already-open channel, owner-leave-closes-it-for-everyone vs.
member-leave-removes-only-themselves, the quiet no-op leave, `GET`
listing, and `POST /voice/signal`'s own `channelOwnerBuilderId` branch
(the cross-landlet bypass itself, rejecting a non-member or a
never-opened channel, the still-required sender presence row, a plain
signal's `channelOwnerBuilderId: null`, a signal rejected right after the
recipient leaves, and `#2897`'s own regression: a channel signal still
delivered on `GET /voice/signal` once the recipient's own presence row
has gone stale).

## Avatar presence

Tracking issue #1095 (docs/SPEC.md §9 phase 4: "seeing other avatars
moving around the same shared world in real time"). `avatar_presence`
(`migrations/0100_avatar_presence.sql`) holds one row per currently-online
builder's live position — ephemeral state, not a history log, upserted on
every position report. This covers the foundation sub-issue (#1097), the
write side (`POST /api/presence`, #1098), the read side (`GET
/api/presence`, #1099), and the stale-row cleanup sweep (#1101); the
client-side report/poll/interpolate loop (#1100) is a separate,
not-yet-landed sub-issue of the same tracking issue.

**Transport**: a polling-based position broadcast on the existing D1/
Workers free-tier stack, not a Durable-Objects/WebSocket push — see #1095's
own tracking-issue body and #1102 (the explicitly-flagged, not-yet-decided
real-time upgrade path, which would require moving off the Workers Free
plan). `landlet_id` is a free-form scoping key, not a foreign key — a
builder can be anywhere in the shared world, not just standing on a
landlet a `landlets` row models.

### Avatar presence object

One row per account (`avatar_presence.user_id`, #3147), so a builder-profile
reset neither deletes the last position nor hands out a new row. `builderId` is
the account's *current* builder profile (what the client keys avatars on) and
`userId` the stable id; someone with no builder profile at the moment is not
returned by `GET /api/presence`.

```json
{
  "userId": "user-3c2b1a90-...",
  "builderId": "builder-3c2b1a90-...",
  "landletId": "landlet-7f3a1c20-...",
  "x": 12.5,
  "y": 0,
  "z": -4.25,
  "heading": 1.57,
  "flying": false,
  "afk": false,
  "engaged": false,
  "updatedAt": "2026-10-01T00:00:00.000Z"
}
```

`GET /api/presence` adds two fields to each avatar it returns (**#2045**):
`equippedAvatar`, `{ "templateId", "modelUrl", "skeletonSignature", "clipRoles" }`
for the custom avatar that builder has equipped (#680; `clipRoles` is the
seller's chosen idle/walk/fly clips or `null`, #3313, so another player's body
plays the same clips the owner's does), or `null` for the default
body, and `equippedAnimation`, the same shape for the animation they have
applied (#1164), or `null` for the avatar's own clips (`skeletonSignature`
lets a client run the same compatibility check as for its own avatar, #1162,
without another request; it is itself `null` when the template has none). Both are resolved
server-side from the builder's own equipped template, never reported by the
client, so nobody can claim another player's model. Either is `null` as well when
the equipped template has since been deleted, has no model, or belongs to a
suspended or closed seller (hidden exactly like that seller's other
listings, and back as soon as a suspension is lifted). `GET /api/presence/me`
and the POST response are unchanged. Rendering the avatar models (cached by
`templateId`, with a cap on distinct custom models drawn at once) shipped as
the client half of #2045; playing the animation on other players is the
remaining client piece.

### `GET /api/presence`

Requires a session. Returns every *other* builder's current position
reported for whichever landlet/region the caller's own most recent
`avatar_presence` row says they're in — never the whole world's positions
in one response, both for payload size and so a shopper elsewhere isn't
visibly tracking someone's live position for no reason. The caller's own
row is always excluded (they already know where they are).

**#2269**: the landlet queried is derived entirely from the caller's own
last-reported position (the same row `GET /api/presence/me` below reads),
never a client-supplied parameter — an earlier version took a `landletId`
query parameter at face value, which let any verified account enumerate
landlet ids via the public `GET /api/landlets` and then poll this endpoint
for any of them, continuously reading everyone else's live position there
with no proximity or consent requirement at all. `{ "avatars": [] }` if the
caller has no presence row of their own, or their own row is itself stale
(see below) — there is no "whose position to report" without a fresh
anchor of the caller's own.

A row whose `flying` is true is also excluded here (#2043, docs/SPEC.md's
"Flying avatars are invisible to other users" — explicitly deferred by #99
until live presence existed to apply it to) — withheld server-side rather
than left to the client's own discretion to hide, so a flying builder's
position is never even sent to anyone else. `GET /api/presence/me` below
is unaffected — it's always the caller's own row, flying or not.

A row whose `updated_at` is more than 10 seconds old is excluded as stale
— treated as "this builder is no longer actually present" rather than a
genuinely live position. `POST /api/presence` (below) rate-limits a given
builder to roughly one write per 1-2 seconds, so a handful of missed
reports (a dropped request, a brief network hiccup) shouldn't make them
flicker out of other builders' views, but someone who closed the tab or
lost connectivity entirely disappears within a few seconds rather than
lingering indefinitely. This is read-time filtering only — the physical
cleanup sweep that actually deletes a long-stale row (so the table itself
doesn't grow unbounded) is `pruneStaleAvatarPresence` (#1101, below),
run from the existing `scheduled()` cron on a longer (5-minute) threshold,
since its job is table hygiene, not hiding a briefly-stale builder.

Capped at 200 rows, most-recently-updated first (#1438) — a live snapshot
rather than something a caller would paginate through, same flat-cap
convention this doc already uses for sign_posts/calendar_events/
seller_feedback. Without it, a landlet with many concurrent visitors would
return every one of them in one response, and the client spawns a real
avatar mesh group per entry on every poll tick.

### `GET /api/presence/me` — your own last-reported position (#1176)

Requires a session. Unlike `GET /api/presence` above, this returns the
*caller's own* row with no staleness filter — since "wherever I was last"
is exactly what spawn flow's "Go to Last Location" button (below) needs,
however long ago that
report actually was. Response: `{ "presence": null }` when the caller has
never reported a position at all (a brand-new account, or one that's
never entered Shop mode before), otherwise `{ "presence": <avatar
presence object, above> }`.

### `POST /api/presence` — report your own position (#1098)

Requires a real, verified session (`requireSessionBuilder`). Upserts the
caller's own row — there is exactly one `avatar_presence` row per
`builder_id` at any time, never a growing log.

Request body:

```json
{ "x": 12.5, "y": -3.2, "z": 0, "heading": 1.57, "landletId": "some-landlet-id", "flying": false }
```

- `x`/`y`/`z` are required finite numbers.
- `heading` is optional (omit or pass `null` for "unknown"); when given,
  must be a finite number.
- `landletId` is optional free-form scoping (no foreign key — a builder
  can be anywhere in the shared world, not just on a landlet a `landlets`
  row models). When given, it must name a landlet that actually exists —
  this is a deliberately cheap spoof guard, not a claim that the caller
  is actually near it; an unrecognized id 404s rather than being stored,
  since the `GET` endpoint above scopes its query by this column and
  would otherwise be silently poisoned by a bogus value.
  **The area (#5500).** The client reports where a person is present as one id: the lándlet they stand on of any status
  (claimed, greenbelt, still being made) or, off every lándlet, a coarse square of the ground named `cell:<column>:<row>`
  (`shared/presence-area.js`, 64 m a side). A well-formed cell id needs no `landlets` row; anything else that is not a real
  lándlet is still `404`. Everyone who reports the same area sees, chats with and hears each other, so people meet on open ground,
  the edge of the world and unclaimed lándlets as on a claimed one. A block hides both people from each other here as everywhere
  (silently). The read side scopes by the caller's own last area exactly as before, so nothing a client sends can widen it.
  For someone standing on a cell, `GET /api/presence` also lists people in the eight cells around it, so two people either side of a
  cell edge see each other, and `GET /api/nearby-chat` reads lines sent from those same nine cells (a line is still stored under its
  sender's own area; sending is unchanged; voice signalling is not scoped to an area). A lándlet reads only itself.
- `flying` is optional (#2043), defaults to `false` when omitted — anything
  other than the literal `true` is treated as not-flying, so an older
  client that never sends this field simply keeps reporting as grounded.
- `afk` is optional (#4390), defaults to `false`, same literal-`true` rule: whether the
  person has stepped away (#4441: no label is drawn for it any more; it is the state behind the idle pose). It rides every nearby row so the
  other avatar can idle too; where someone is looking is not carried. The
  client reports a change of it at once (a person standing still sends nothing else).
- `engaged` is optional (#4390), defaults to `false`, same literal-`true` rule: whether the person has had a
  product's card open for a few seconds. One bit: **which product is never sent, stored or returned**, so an
  onlooker learns only that they are looking at something. It rides every nearby row and is drawn as a pose
  on the other avatar (a lean and a bowed head), never a label.

Response: `{ "presence": { "landletId", "x", "y", "z", "heading", "flying", "afk", "engaged",
"updatedAt" } }` — the row as stored, after the upsert.

Rate-limited server-side (`presence-report:<userId>`, 1500 per the
shared 15-minute rate-limit window — above the busiest poll the shop sends
(the nearby read, 900 a window). Presence, nearby chat, voice signalling and
the friend voice channel poll buckets count in one `rate_limit_counters` row
per bucket in a fixed window (#4542) instead of the sliding event rows, so a
check reads one row whatever the limit; the 429 carries the same `limit`,
`windowSeconds` and `retryAfterSeconds`) — this is
the only thing bounding write frequency; client-side throttling (only
reporting on meaningful movement) is the client-integration sub-issue's
own scope (#1100), not this endpoint's. Never trust a client to self-
throttle: this endpoint stays safe to call as often as any client
actually does.

### Testing note

`worker/avatar-presence.test.js` owns the `POST` contract (session
gating, validation, the upsert-not-duplicate behavior, the landlet spoof
guard, and the rate limit) and `worker/presence.test.js` owns the `GET`
contract (the anonymous-session `401`, the missing-`landletId` `400`, a
same-landlet position being returned while the caller's own and a
different-landlet builder's are excluded, and a stale report being
excluded) along with `GET /api/presence/me`'s own (the anonymous-session
`401`, `null` with no row at all, a long-stale row still being returned,
and never leaking another builder's row). `worker/avatar-presence-cleanup.test.js`
covers `pruneStaleAvatarPresence` directly, seeding a long-stale and a
fresh row via `env.DB` rather than through a real write path.

## Bundles

A bundle is a named, persisted group of placed items a builder can stamp
down together again later — a durable version of the same relative-offset
shape the frontend's own Copy/Paste already builds in memory for one
session (`relativeItemsForMeshes`/`placeClipboardItems` in `src/main.js`;
see docs/SPEC.md §3's "group items to move together"). Private by default;
`shared` is the spec's own "explicit opt-in sharing to a community bundle
tab" — see `migrations/0040_bundle_sharing.sql`. A shared bundle is still
owned by whoever created it: `shared` only controls whether *other*
builders can see and place it, never whether they can rename/reshare/delete
it: `GET`/`POST`/`PATCH`/`DELETE` are all gated to the calling session's
own builder (see "Authorization model" above) — sharing never transfers
ownership.

### Bundle object

```json
{
  "bundleId": "bundle-7f3a1c20-9e44-4b7a-8c3d-1a2b3c4d5e6f",
  "builderId": "builder-3c2b1a90-...",
  "name": "Brick Pair",
  "items": [
    { "templateId": "brick", "dx": -0.1, "dy": 0, "dz": 0, "rotationX": 0, "rotationY": 0, "rotationZ": 0, "crop": {}, "scale": 1 },
    { "templateId": "brick", "dx": 0.1, "dy": 0, "dz": 0, "rotationX": 0, "rotationY": 0, "rotationZ": 1.57, "crop": {}, "scale": 1 }
  ],
  "shared": false,
  "createdAt": "2026-08-24T00:00:00.000Z",
  "updatedAt": "2026-08-24T00:00:00.000Z"
}
```

Each item's `dx`/`dy` are offsets from the group's centroid and `dz` is
height above the group's lowest bottom surface (its "base") — not absolute
coordinates — so the same bundle can be re-anchored anywhere a builder taps
next. `rotationX`/`rotationY`/`rotationZ`, `crop`, and `scale` carry each
item's own orientation/crop/uniform-scale through unchanged. This is
exactly the shape `POST /api/instances/batch` and the frontend's own
`placeClipboardItems` already expect for "here's a group, anchor it here" —
loading a bundle needs no translation before it can be placed.

### `GET /api/bundles`

Two independent listings, not one filtered by both:

- `?builderId=X` (or no query at all) — requires a session; `X` must equal
  the session's own builder ID if present (`403` otherwise), and defaults
  to it if omitted. That builder's own bundles, newest first (shared or
  not — a builder's own shared bundles keep showing here too, they just
  *additionally* surface in the community listing below).
- `?shared=true` — the community tab: every builder's shared bundles,
  newest first, no session required. `builderId` is ignored/not required
  here.

Exactly one of the two query parameters is expected per call; there's no
mode that combines "this builder's bundles, restricted to shared ones."

Both branches are cursor-paginated the same way `GET /api/catalog`/
`GET /api/notifications` already are: `limit` (default/max 100) and
`cursor` (from a previous response's own `nextCursor`), with the response
carrying `nextCursor` (`null` once nothing older is left). Found via a
backlog audit — this endpoint previously had a bare, unpaginated
`LIMIT 100` with no way to see anything past it once a builder's own
bundles (or the platform-wide shared pool) grew past that cap.

### `POST /api/bundles`

Requires a session. Creates a bundle owned by the calling account's own
builder — `builderId` is derived from the session, never a client-supplied
field. Request body: `{ "name", "items", "shared"? }`.
`shared` defaults to `false` (private) if omitted or not literally `true`.
Each item's `templateId` must reference an existing catalog template
(checked in one batched query, same pattern as the instance batch
endpoints); `items` must be a non-empty array, capped at 2000 entries (#1974
raised this from an original 250, which was blocking legitimate large
builds — the whole bundle is stored as one `items_json` blob in a single
row write, so the real ceiling is D1's own max row size, not a per-item
batch-insert count like the instance batch endpoints below still have).
`dx`/`dy`/`dz` and the rotation fields may be negative
or zero — only `crop`/`scale` reuse the stricter validation a placed
instance itself gets (`validateCropShape`/`validateScale`), since those two
are genuinely sign-constrained. **#921:** `name` gets the same baseline
prohibited-content phrase check catalog templates use (`400`, "This bundle
appears to violate ... (matched \"...\")"); the phrase list lives in
`worker/lib/prohibited-content.js`, shared by both surfaces.

### `PATCH /api/bundles/:bundleId`

Requires a session logged in as the bundle's own builder (`403`
otherwise). Updates `name`, `shared` and/or `items` — all optional and independent;
omitting one leaves it at its current value rather than requiring the full
object back — the frontend's Rename button only ever sends `{ name }`.
**#3327:** `items` (the bundle's members, same shape and validation as `POST`,
including that every `templateId` must exist) is creator-only like the rest of
this endpoint, so another builder is refused with `403` even for a shared
bundle. **#3328 (5/7):** Build mode's Edit button opens a selected bundle for
member-by-member editing; for a linked bundle it is creator-only (the client
decides "creator" by the bundle id being in its own `GET /api/bundles` list)
and asks for confirmation first. **#3329 (6/7):** leaving Edit mode sends the
edited members here, and the server lays every other linked placement out
again:

- Body: `{ items, placement?: { groupId, baselineItems } }`. `placement` says
  "`items` is what the copy with this `groupId` looks like now, and
  `baselineItems` is what it looked like when Edit opened". The copy may have
  been turned as a unit, so the server recovers that yaw by matching
  `baselineItems` to the bundle's current members and undoes it, storing the
  template in its own frame. The copy itself is not re-laid (it already shows
  the edit). `409` if the group is not the caller's or not linked to this
  bundle, or if the baseline does not match the saved members (a copy that was
  turned about a horizontal axis or rearranged by hand): unbundle it to keep
  those changes. Without `placement`, `items` is taken as the template's own
  frame, as in 4/7.
- The write is a compare-and-swap on the members the request read, so two
  edits from the same starting point are serialized: the second gets `409`
  ("reopen it and try again") instead of laying out over the first.
- Every other placement (`placed_instances.bundle_id` = this bundle, draft
  state only; published versions are history and are not rewritten) is
  recovered as a yaw plus a translation of the old members and laid out again
  from the new ones, keeping its own anchor and yaw. A member at the same list
  position that is the same product keeps its instance id; the rest are added
  or removed. One transactional batch per landlet, each statement guarded on
  the template still holding these members.
- A copy that no longer matches (a member nudged by hand, deleted, tilted,
  carrying its own label or community flag) or whose new layout would not fit
  its landlet is **detached**: nothing is changed on it, it simply stops being
  linked and becomes that builder's own bundle. No placement is ever deleted
  because it failed to match.
- Every builder other than the editor who had a linked placement gets a
  notification naming the editor, the bundle and the landlet(s) ("Unbundle it
  if you want to keep your own copy."). Rapid successive edits coalesce to one
  such notice per bundle per builder per 10 minutes; a detach notice is never
  coalesced.
- Bounded work: more than 25 landlets or 20,000 placed rows linked to one
  bundle is refused up front with `409`, before anything is written. A
  members edit costs one `bundle-mutate` rate-limit hit.
- Response: `{ bundle, relayout? }` with `relayout` =
  `{ relaidCount, detachedCount, notifiedBuilders, ownLandletIds }`
  (`ownLandletIds`: the caller's own landlets whose copies were re-laid, so an
  open Build tab can refetch them).

**#921:** a
`name` in the body gets the same prohibited-content check as `POST` (a
request that omits `name` is not re-checked).

### `POST /api/bundles/:bundleId/reports`

**New in #4769.** A reader's report of another builder's shared bundle, by its name (the one piece of free text a
saved bundle shows the community): the conduct-report shape sign-posts, nearby chat, voice and direct messages
already have (`bundle_reports`, migration 0257, `kind: "bundle-report"`). Body `{ "reason"?: string }` (at most
280 characters). Requires a verified session (`401` with none); `404` if the bundle does not exist or is not
shared and the caller is not its author (a bundle a reader cannot see does not exist for them); `400` for the
caller's own bundle, for a bundle whose author is not on record, or a reason over 280 characters.
Rate-limited per reporting account (20 per window). It files one row and one Control Room card per reporter and
reported author (`fileConductReport` in `worker/lib/social.js`): the card's note names the bundle and quotes its
name as it read when reported, a repeat from the same reporter appends a dated line naming the other bundle and
re-queues a done card, and the author is told nothing. A report alone hides or removes nothing (whether a
weighted threshold should ever hide a bundle is undecided); removing a bundle stays the admin route below.
Answers `201 { reportId }`. `worker/bundle-report.test.js` owns the contract.

### `DELETE /api/bundles/:bundleId`

Requires a session logged in as the bundle's own builder (`403`
otherwise). Deletes a bundle. Response: `{ "deleted": true }`. Returns `404` if it
doesn't exist.

**#921: admin removal.** An admin in good standing can delete any bundle
that is not their own (shared bundles carry community-visible text, and
before this only the author could remove one). The body must be
`{ "category" }`, one of `harassment`/`spam`/`scam`/`sexual_content`/`other`
(`400` otherwise); the removal leaves a `moderation_removal_snapshots` row
(`source_table: 'bundles'`, nothing retained for `sexual_content`, #2388) and
an `admin_action_log` row (`action_type: 'delete_bundle_override'`), and is
rate-limited per admin. An admin deleting their own bundle is an ordinary
self-delete: no body, no category, no snapshot.

### Frontend wiring

A "Save Bundle" button sits next to Copy in `#gizmo-mode-controls`,
available under the same conditions Copy is (≥1 item selected, single- or
multi-select). Naming the bundle (a plain `prompt()`, same as every other
dev-mode rename in this app) is followed by a `confirm()` asking whether to
share it — private stays the one-tap default, sharing is the explicit extra
step the spec calls for.

Add Item's catalog picker gets a bundle section below the ordinary product
grid, with "My Bundles" / "Community" tabs (`renderBundlePicker` in
`src/main.js`) — hidden entirely only when *both* lists are empty (or the
search scope below is narrowed to Products), so a builder who's never
saved a bundle themselves still gets to discover Community if a neighbor
has shared one. Tapping a tile arms placement with
`enterPlacementMode({ type: 'clipboard', items: bundle.items })`, the exact
same pending-placement shape a Paste uses, so `handlePlacementClick`'s
existing clipboard-placement path needs no changes to place a bundle.

A tile only shows its rename (✎), share-toggle (a pill that says "Share" or "Stop sharing", #4935), and delete (×)
buttons when `bundle.builderId` matches the active builder — the one place
the frontend actually enforces the ownership the backend doesn't (see this
section's own opening paragraph). All three use separate CSS classes
(`.bundle-tile-rename` / `.bundle-tile-share` / `.bundle-tile-delete`)
despite an identical look, not a shared one — a selector meant for one must
never accidentally hit another (this bit a test once already — see the
share-toggle's own comment in `src/main.js`).

### Unified catalog/bundle search (#1082)

`#catalog-search-input` (placeholder "Search…", no longer "Search
products…") is shared by the product grid above and the bundle section
below it, rather than each getting its own search box — the owner's own
call, over giving bundles a separate control. A three-way scope toggle
(`#catalog-search-scope-tabs` — All / Products / Bundles) sits directly
under the input and picks which section(s) the query actually applies to;
it also drives which section(s) show at all, so narrowing to Bundles
hides the product grid outright (and vice versa) rather than leaving an
unfiltered, scope-irrelevant section visible underneath. `filterCatalogTiles`
and the new `filterBundleTiles` (`src/main.js`) apply the same
toggle-`hidden`-per-tile idiom independently to each grid; `bundlePickerEmptyEl`
shows "No bundles match…" on a filtered-to-nothing query, distinct from
its existing "you haven't saved any yet"/"no one has shared one yet"
empty-tab messages, which a query never overwrites since `filterBundleTiles`
only runs once `renderBundlePicker` has already confirmed the active tab
has at least one bundle to filter. Reopening the picker resets both the
query and the scope back to "All," the same "fresh search on open"
treatment the query alone already had.

## Community signs

docs/SPEC.md §6's in-world social feed: "Builders flag any placed object as
a 'community sign' — becomes a content-bearing slot. Shopper-authored posts
fade in/out based on proximity — zero explicit clicking required" (the
"no flat 2D UI layer, ever" rule the spec states right above that). Unlike
flooring (`metadata.flooring` on a catalog *template*, migrations/0035),
`isCommunitySign` lives on the placed *instance* itself
(`migrations/0041_community_signs.sql`) — any single placement of any
product can become a sign independently of every other copy of it, since
flagging is a builder decision about one specific spot, not about the
product.

### Instance shape

`isCommunitySign` (boolean, defaults `false`) is just another field on the
ordinary placed-instance object (see "Placed instances" above) —
set/cleared through the same `PATCH /api/instances/:id` every other
per-instance change already goes through, nothing new on that endpoint
itself.

`signStyle` (object, optional; #5026) is how the sign's words are written on
the item, set through the same `POST`/`PATCH` as `isCommunitySign`: any of
`surface` (`auto`, `pos-x`, `neg-x`, `pos-y`, `neg-y`), `lettering`, `size`
(`small`, `medium`, `large`) and `colour`, with the ids defined once in
`shared/sign-style.js`. `lettering` and `colour` are the lándlet wordmark's set
(`shared/wordmark-set.js`): `default`, then every candidate (`round`, `airy`,
`serif`, `slab`, `script`, `stencil`, `hand`; `meadow`, `ink`, `berry`, `sky`,
`clay`, `bark`) until the owner's pick narrows both lists together. A missing choice is its default, and the instance
answers with a `signStyle` (all four choices, filled in) only when the sign
has been styled; nothing is stored, and the field is absent, while every choice
is the default. An unknown id, an unknown key or a non-object is refused with a
`400` whose message names the choice ("That size is not one of the choices.").
Only a community sign keeps one: it is dropped when the item is not a sign or
stops being one, and `null` resets it. An edit that does not mention it keeps
what is stored. (Carrying it into published versions, saved layouts and
archives is the next slice, so a published snapshot does not have it yet.)

### `GET /api/instances/:instanceId/posts`

Lists the newest 200 posts on that sign, oldest first (within that window),
plus a real `totalCount` (uncapped `COUNT(*)`) so a client can tell the
list is truncated — `#356` fixed this from an earlier uncounted `LIMIT 200`
with no `DESC`, which always selected the *oldest* 200 posts overall once a
sign passed 200, silently hiding every post made after that (the newest
ones always fell outside that window and could never appear). The response
array's own order is unchanged (oldest first) — only which 200 rows the
`LIMIT` window selects changed — since `rebuildSignSprites` (`src/main.js`)
depends on that ordering to grab the *most recent* posts via
`.slice(-SIGN_MAX_VISIBLE_POSTS)`. `404` if the instance doesn't exist.
Returns `{ "posts": [...], "totalCount": <number> }` where each post is:

```json
{
  "postId": "post-...",
  "instanceId": "placeholder-tree-...",
  "authorLabel": "a-real-username",
  "text": "Great little shop!",
  "userId": "user-...",
  "createdAt": "2026-08-24T00:00:00.000Z"
}
```

`userId` (added by #1830) is the posting account's real id, present on
every post created since that change — `null` for a pre-#1830 row. The
frontend uses it to tell "my own post" apart from everyone else's (see
"Frontend wiring — Shop mode" below); there's no reason to hide it behind
an authenticated-only response, since `authorLabel` already names the same
account in plain text.

### `POST /api/instances/:instanceId/posts`

**#1830 (owner correction, 2026-10-13):** this used to be open to any
shopper with a free-text `authorLabel` and no account behind it — true
before #678/N44, stale since: Shop mode's own entry gate
(`ensureShopperIdentity`, `src/main.js`) has required a real logged-in,
verified account for a while now, and this endpoint was simply never
updated once that changed underneath it.

Requires a verified session (`requireVerifiedSession` — the same bar
Shop mode's own entry gate already clears, so this never actually fails
in practice once Shop mode has loaded; `401` otherwise). Body:
`{ "text" }`, required, capped at 280 characters. `authorLabel` is no
longer a request field at all — always the posting user's own `username`,
derived server-side, and `userId` is stamped onto the row from that same
session. `400` if the target instance isn't currently flagged
`isCommunitySign` — a post can't outlive or predate the flag that makes it
visible at all (checked before the auth requirement above, so a request
against the wrong kind of instance still gets this specific `400` rather
than an unrelated `401` — same ordering as the structurally identical
`POST /api/instances/:instanceId/events` below). `404` if the instance
doesn't exist. Rate-limited per the posting account's own id (moved from
per-client-IP once posting started requiring a session).

### `PATCH /api/instances/:instanceId/posts/:postId`

**New in #1830.** Lets a post's own author edit its `text` (same 280-
character cap as `POST`). Requires a verified session whose `userId`
matches the post's own `userId` exactly — `403` ("Not your post")
otherwise, including for the sign's own hosting landlet's owner: unlike
`DELETE` below, editing has no moderation equivalent (rewriting someone
else's words under their own name isn't the same kind of action as simply
removing unwanted content). A pre-#1830 post with `userId: null` can never
match here, since there's nobody on record to own it. `401` with no
session at all. `404` if the post doesn't exist (or belongs to a different
instance). Rate-limited per editing account, the same shape as `POST`/
`DELETE`'s own limits. **#2041:** a successful edit snapshots the pre-edit
row into `user_content_edit_history` (`source_table: 'sign_posts'`,
`action: 'edit'`), and the author's own self-delete (below) snapshots it
with `action: 'delete'` -- the same retained dispute history product
reviews and calendar events already keep.

### `POST /api/instances/:instanceId/posts/:postId/reports`

**New in #4722.** A reader's report of a sign-post, the conduct-report shape nearby chat, voice and direct
messages already have (`sign_post_reports`, migration 0253, `kind: "sign-post-report"`). Body `{ "reason"?: string }`
(at most 280 characters). Requires a verified session (`401` with none); `404` if the post does not exist on that
instance; `400` for the author's own post, for a post with no author on record, or a reason over 280 characters.
Rate-limited per reporting account. It files one row and one Control Room card per reporter and reported author
(`fileConductReport` in `worker/lib/social.js`): the card's note names the post and quotes it as it read when
reported, a repeat from the same reporter appends a dated line naming the other post and re-queues a done card,
and the author is told nothing. A report alone hides or removes nothing; removing a post stays the moderation
route below. Answers `201 { reportId }`. `worker/sign-post-report.test.js` owns the contract.

### `POST /api/catalog/:templateId/reviews/:reviewId/reports`

**New in #4767.** A reader's report of a product review, the same conduct-report shape sign-posts, nearby chat, voice
and direct messages have (`product_review_reports`, migration 0255, `kind: "product-review-report"`). Body
`{ "reason"?: string }` (at most 280 characters). Requires a verified session; `404` if the review does not exist on
that product; `400` for the author's own review, a review with no author on record, or a reason over 280 characters.
Rate-limited per reporting account. One row and one Control Room card per reporter and reported author
(`fileConductReport`): the card's note names the review and quotes it as it read when reported, a repeat appends a
dated line, and the author is told nothing. A report alone hides or removes nothing; removal stays the moderation
route in "Product reviews". Answers `201 { reportId }`. `worker/product-review-report.test.js` owns the contract.

### `POST /api/instances/:instanceId/events/:eventId/reports`

**New in #4768.** A reader's report of a community calendar event, the same conduct-report shape as the sign-post
report above (`calendar_event_reports`, migration 0256, `kind: "calendar-event-report"`). Body `{ "reason"?: string }`
(at most 280 characters). Requires a verified session (`401` with none); `404` if the event does not exist on that
instance; `400` for the organiser's own event, for an event with no organiser on record, or a reason over 280
characters. Rate-limited per reporting account. It files one row and one Control Room card per reporter and reported
organiser (`fileConductReport` in `worker/lib/social.js`): the card's note names the event and quotes it as it read
when reported, a repeat from the same reporter appends a dated line naming the other event and re-queues a done card,
and the organiser is told nothing. A report alone hides or removes nothing. Answers `201 { reportId }`.
`worker/calendar-event-report.test.js` owns the contract.

### `DELETE /api/instances/:instanceId/posts/:postId`

Three independent ways in, either sufficient on its own:

- **An admin**, outright — checked first (`#781`), regardless of who posted
  it or who owns the hosting landlet, except for a note the admin wrote
  themselves: that is the author's own delete below (no body; #4442). The
  same holds for calendar events, product reviews and seller feedback.
  (An admin who is not the note's author is moderating it.) Rate-limited per admin (same
  `SIGN_POST_DELETE_RATE_LIMIT_MAX` bucket as the other two paths) and
  logged via `admin_action_log` (`action_type: 'delete_sign_post_override'`),
  the same shape as the product-review (`#1712`) admin override.
- **The post's own author**, directly — a verified session whose `userId`
  matches the post's `userId`. Added by #1830; a pre-#1830 post with
  `userId: null` can never match this path, so it falls through to
  moderation below exactly as it always has.
- **Moderation** — "Builder controls the sign's physical form and
  moderates." A session logged in as the owner of the sign's own hosting
  landlet (`403` otherwise), regardless of who the post's own author is.

**#2388:** both moderation paths above (admin and the landlet owner) now
require a body `{ "category" }`, one of `harassment`/`spam`/`scam`/
`sexual_content`/`other` — `400` for anything else, including a missing
field. The author's own self-delete path above takes no body at all (the
server never reads one on that branch). On a successful moderation delete,
the category plus a snapshot of the row as it existed right before removal
is recorded in `moderation_removal_snapshots` (see "Moderation removal
snapshots" below) — except for `sexual_content`, where nothing at all is
retained, not even the post's own text, per the owner's own decision
(2026-10-20).

`401` with no session at all. `404` if the post doesn't exist (or belongs
to a different instance). Deleting the sign instance itself cascades to
every post on it (`ON DELETE CASCADE`, migrations/0041) — no orphaned
posts left behind.

`GET` above stays open to anyone — reading what's already posted needs no
identity; writing to a sign (`POST`/`PATCH`/`DELETE`) now always does.

### Frontend wiring — Build mode

A "Community Sign" toggle sits in `#gizmo-mode-controls` next to Save
Bundle, enabled only for a single-item selection (same reasoning as Trim —
"which one sign" has no group answer). The first click flips
`mesh.userData.isCommunitySign` to `true` and re-syncs the mesh through
the ordinary `syncUpdate` path (see `instanceFromMesh`) — no dedicated
endpoint call, identical to how an ordinary move/rotate persists. Once
already flagged, clicking the *same* button again opens `#sign-posts-modal`
(below) instead of un-flagging directly — un-flagging moved inside that
modal's own "Remove Community Sign" button.

This two-purposes-one-button design replaced an earlier version with a
separate, always-present "Manage Posts" button next to it. That version
shipped a real layout bug: on a phone-width viewport, `#gizmo-mode-controls`
wraps its buttons across several rows, and one more button was enough to
push the row's total height down far enough to physically overlap the 3D
canvas beneath it — silently swallowing taps meant for a placed item
(caught by `e2e/bundles.test.mjs`, an unrelated test, suddenly failing to
select a placed tree). Folding the two actions into one button removes
that extra row. The container was also given an explicit `width: 94vw`
alongside its existing `max-width: 94vw` for the same reason: a wrapping
flex row with only `max-width` set shrinks to whatever *narrower* "optimal
line-breaking" width the browser picks (it minimizes line count, not
row width), which packs noticeably fewer buttons per row — and therefore
grows noticeably taller — than the actual space budget allows.

`#sign-posts-modal` is the same modal shell `#notifications-modal` already
establishes, reused for its shape but not its classes (`.sign-post-row`,
not `.notification-row` — see that CSS rule's own comment on why this
project keeps a class per genuinely different element even when the look
is identical). Build mode itself never renders a sign's post sprites
(those are Shop-mode-only, see below), so this modal is the only place a
builder ever sees what's actually been posted. Each row's only action is
a delete (×) button; since #2388, clicking it opens the themed
`#moderation-category-modal` (`src/ui/moderationCategoryModal.js`, the
same reusable Promise-based pattern #2761 established) to collect the
required removal category before calling `DELETE .../posts/:postId` with
it and re-rendering the list. The modal's own "Remove Community Sign"
button un-flags the instance (`isCommunitySign = false`, synced the same
way the initial flag was set) and closes the modal.

### Frontend wiring — Shop mode

Every loaded sign gets its posts fetched once as it enters the scene
(`registerShopSign` in `src/main.js`) and rendered as one canvas-texture
`THREE.Sprite` per post (`makeSignPostSprite`), stacked vertically above
the sign's own footprint (using `meshDimensions` for the base height, the
same shared function flooring's own fix keeps consistent — see "Ground/
flooring products" above). Sprites always face the camera on their own
(a `THREE.Sprite` built-in), so no manual billboarding is needed.

`updateSignFade`, called every Shop-mode frame (not throttled like
`updateShopProximity`, so the fade itself reads smoothly rather than in
400ms steps), does two things: sets every visible sign's post-sprite
opacity from a linear falloff between `SIGN_FADE_NEAR_M` (4m, fully
opaque) and `SIGN_FADE_FAR_M` (20m, fully transparent) — the spec's own
"size/opacity as a function of distance" — and tracks whichever single
sign (if any) is within the much tighter `SIGN_INTERACT_RADIUS_M` (8m),
showing `#shop-sign-hint` ("Leave a Note") only for that one.

Leaving a note is one `prompt()` call for the note text — unlike before
#1830, no separate name prompt: `currentAuthUser` already holds a real,
verified identity by the time `#shop-sign-hint` can be clicked at all
(Shop mode's own entry gate guarantees it), so there's nothing left to
ask. `createSignPost` no longer takes an `authorLabel` param either —
the server derives it from that same session. A successful post is
appended to `sign.posts` and `rebuildSignSprites` runs, rather than
re-fetching the whole list.

If the shopper already has a post on *this* sign (`sign.posts.find` by
`userId === currentAuthUser.userId`), the button instead offers to edit
or delete it — a second `prompt()` showing the existing text and asking
for `"edit"`/`"delete"`/blank-to-cancel, with a third `prompt()` (edit
only) for the replacement text, calling the new `editSignPost`/
`deleteSignPost` and updating `sign.posts` in place rather than offering
an unrelated second slot. This is the one place in Shop mode that's a
plain browser dialog rather than in-world geometry; the spec's "no flat
2D UI, ever" rule reads as being about the persistent *feed itself*
(which this fully honors — no panel, no list, no scrollable UI), not
about a one-shot text-entry prompt, and every other dev-mode naming flow
in this app already uses the identical pattern.

Signs and their sprites are torn down alongside the rest of their
landlet's objects in `unloadShopLandletInstances` — a sign is exactly as
"loaded" as anything else on its landlet, not tracked on its own load
radius.

### Testing note

`e2e/community-signs.test.mjs` covers the Build-mode toggle-then-manage
button (flag on, second click opens the panel), the Manage Posts panel
itself (row count/content, deleting a post through its own × button and
confirming that persists server-side, and un-flagging via "Remove
Community Sign"), and the full posts API end to end through the browser,
including the now-required session on every write (posting carries the
builder's own already-logged-in session automatically, the same way the
real `#shop-sign-hint` flow would).

`worker/land.test.js`'s own "Community signs" describe block covers the
API in much more depth, including cases deliberately not exercised
through the browser suite (triggering a non-2xx `fetch` there logs a
console error the browser suite's own errors-must-be-empty convention
would misread as a real bug): create/list/edit/delete/cascade-on-
instance-delete, the "can't post to a non-sign" `400`, every rate limit
(`POST`/`PATCH`/`DELETE` each have their own), both idempotency-key fixes
(#1718/#1778), and #1830's own new surface specifically — a post's own
author deleting or editing it directly without owning the hosting
landlet, that same author-only `PATCH` rejecting both the landlet's owner
and an unrelated third account (no moderation equivalent for edits), and
an unauthenticated `POST`/`PATCH` each getting a `401`.

The Shop-mode camera-distance fade and the `prompt()`-driven "Leave a
Note"/edit/delete flow are **not** covered by the automated suite, for
the same reason raw TransformControls drags aren't (see "Frontend-only
alignment assist" above) — real camera movement and native browser
dialogs are exactly the kind of interaction this project's e2e suite has
consistently avoided automating, in favor of an equivalent non-drag write
path where one exists (here, the same `POST`/`PATCH`/`DELETE .../posts`
calls the buttons themselves make). Verified manually instead (pre-#1830
pass, still accurate for the fade/hint-visibility mechanics #1830 didn't
touch): a temporary `window.__debugAlign.camera` hook (removed before
committing) let a script set the shopper's position directly, confirming
sprite opacity reads ~0 far away and ~1 up close, `#shop-sign-hint` shows/
hides exactly at `SIGN_INTERACT_RADIUS_M`, and posts fetch and render
correctly. That same manual pass caught a real bug before it shipped:
`#shop-sign-hint`'s first CSS placement (`bottom: 68px`, centered)
directly overlapped `#shop-vertical-controls` (`bottom: 78px`, also
centered) — the up/down flight buttons' own invisible-when-inactive
hit area silently ate every tap intended for the note button. Fixed by
moving it to `bottom: 180px`, clear of that column entirely.

## Community calendar

docs/SPEC.md §6: "Community calendar reuses the identical pattern
[as community signs], **builder-authored** (event postings, creative-tool
support like a scheduled confetti-cannon trigger)." A near-twin of
"Community signs" just above — same per-instance opt-in flag
(`isCommunityCalendar`, `migrations/0042_community_calendar.sql`), same
nested-under-the-instance events collection (`calendar_events`, a separate
table from `sign_posts`), same toggle-then-manage Build-mode button — but
**not** identical on POST: the spec's own wording explicitly distinguishes
calendar events (builder-authored) from sign posts (shopper-authored), and
`POST .../events` enforces that distinction, unlike `POST .../posts`
above. Deliberately kept as its own independent flag/table rather than
merged into one generic "community board" concept — see migrations/0042's
own comment: calendar events are the more likely of the two to grow real
fielded data later (an actual date/time, RSVPs), at which point a shared
abstraction would need reworking anyway, so duplicating a small,
well-understood pattern now is cheaper than guessing at that shared shape
today. The "creative-tool support like a scheduled confetti-cannon
trigger" half of the spec sentence is explicitly out of scope here — a
stated example of where the feature *could* grow, not a requirement of it.

An instance can be a sign and a calendar at once (independent flags,
independently toggled and moderated) — nothing in the spec says a builder
must choose one or the other for a given placed object.

### `GET /api/instances/:instanceId/events`, `POST .../events`, `PATCH`/`DELETE .../events/:eventId`

Same shape as the sign posts endpoints above, with `event`/`events` in
place of `post`/`posts` and `eventId` in place of `postId`:
`{ eventId, instanceId, authorLabel, text, scheduledAt, triggeredAt,
createdAt, userId }`, `text` capped at 280 characters, `GET`
newest-200-plus-`totalCount` the same way (`#356`), `POST` rejected with
`400` unless the target instance is currently flagged `isCommunityCalendar`,
deletion cascades when the instance itself is deleted. `POST`, `PATCH`, and
`DELETE` are all rate-limited per builder/user (20 per 15-minute window,
`429` past that, `#944`/`#1975`) — the same bucket shape as other
per-account mutation limits in this file.

`DELETE` has the same admin-override path sign posts gained (`#781`): an
admin can remove any calendar event outright, checked first, rate-limited
per admin (same `CALENDAR_EVENT_DELETE_RATE_LIMIT_MAX` bucket), and logged
via `admin_action_log` (`action_type: 'delete_calendar_event_override'`).

**`#1975` (owner decision, 2026-10-13): an event's own author can also edit
or delete it directly, independent of who currently owns the hosting
landlet.** `userId` (new, `migrations/0135`) records the session that
created the event — populated server-side at `POST` time from
`requireSessionBuilder`'s own resolved user, the same "derive authorship
server-side" discipline this endpoint's `authorLabel` already uses. Unlike
the original design (calendar events are builder-authored, so the hosting
landlet's own owner used to be the *only* way to manage one, making an
explicit author-delete path redundant with moderation in the ordinary
case), tracking the real author separately means it keeps working even
after the landlet changes hands (auction, admin reassignment) — the same
guarantee sign posts (`#1830`) and product reviews give their own authors.

- `PATCH /api/instances/:instanceId/events/:eventId` — author-only, `403`
  `"Not your event"` for anyone else (including the landlet's *current*
  owner, if that's no longer the same account); there's no moderation
  equivalent for `PATCH`, same as sign posts. Body accepts `text` and/or
  `scheduledAt` (either field omitted keeps its existing value; `scheduledAt:
  null` clears a previously-set schedule). Changing `scheduledAt` to a
  genuinely different value re-arms `triggeredAt` back to `null` — the
  same "is this actually a different event" distinction `#1751`'s own
  idempotency-key content-match already draws — so editing a past-due,
  already-triggered event's schedule doesn't leave it permanently inert.
  A pre-`#1975` event with no `userId` at all can never be claimed via
  this path. Rate-limited per user (`CALENDAR_EVENT_EDIT_RATE_LIMIT_MAX`).
- `DELETE`'s author-direct path sits between the admin-override check and
  the pre-existing landlet-owner moderation fallback: the event's own
  author (by `userId`) can remove it directly; a pre-`#1975` event with no
  `userId` falls through to the moderation path exactly as it always has.

Both the `PATCH` and the author-direct `DELETE` write a full snapshot of
the event (as it existed just before the change) into the same shared
`user_content_edit_history` table product reviews use (`#1975`,
`recordContentEditHistory`) — "in case of disputes," per the owner's own
framing. The admin-override and landlet-owner moderation `DELETE` paths
deliberately do **not** write to it; that table is for a genuine author's
own edit/delete of their own content, not moderation.

**#2388:** those same two moderation `DELETE` paths (admin override and
landlet-owner moderation) instead require a body `{ "category" }` — same
required field, same five-value enum, same `400` on anything else, same
`moderation_removal_snapshots` write (sexual_content retaining nothing) as
sign posts' `DELETE` above. The author-direct `DELETE` path takes no body.

**`POST` requires a real session either way (since #1830, sign posts too)
— the distinction is *whose*.** This endpoint requires a session logged
in as the hosting landlet's own owning builder specifically (`401`/`403`
otherwise, via `requireSessionBuilder` + `requireOwnedLandlet` — the same
ownership gate `DELETE` on either endpoint already uses), not just any
verified shopper the way sign posts' `POST` accepts — the client no
longer sends `authorLabel` at all; it's derived server-side from that
builder's own `label`. Without this landlet-owner restriction, any
shopper could post an event under an arbitrary/spoofed `authorLabel` —
including a real builder's own name — directly contradicting
docs/SPEC.md §6's "builder-authored" distinction from sign posts' own
shopper-authored `authorLabel`.

### Frontend wiring

"Community Calendar" sits in `#gizmo-mode-controls` right after Community
Sign, with the identical toggle-then-manage design (first click flags it,
a second click while already flagged opens `#calendar-events-modal`
instead of un-flagging — moderation and un-flagging both live inside that
modal, mirroring `#sign-posts-modal`). Since #2388, that modal's own
per-row delete button opens the same `#moderation-category-modal` sign
posts' own delete button does, collecting the required removal category
before calling `DELETE .../events/:eventId` with it. In Shop mode, `registerShopCalendar`/
`rebuildCalendarSprites`/`updateCalendarFade` mirror their sign
counterparts exactly: since #5026 (leaves e and f) a calendar's events are
written on a face of the item itself, through `makeSignSurface` (the same
surface a sign's notes use, with the default writing choices), and the old
floating text is gone; the same `SIGN_FADE_NEAR_M`/`SIGN_FADE_FAR_M`/
`SIGN_INTERACT_RADIUS_M`/`SIGN_MAX_VISIBLE_POSTS` constants — these are
generic "how far can you read floating in-world text" thresholds, not
anything sign-specific, so there was nothing calendar-specific to tune
separately. `#shop-calendar-hint` ("Add an Event") sits at a different
fixed vertical offset (`bottom: 230px`) than `#shop-sign-hint`
(`bottom: 180px`) so both can show at once near an overlapping sign and
calendar without colliding — each is a plain fixed-offset placement rather
than the dynamic flex-wrap layout that caused the overlap bug described
in "Community signs" above, so this pairing doesn't share that risk.

One deliberate divergence from the sign flow: `#shop-sign-hint`'s click
handler calls the anonymous `shopperLabel()` prompt, but `#shop-calendar-
hint`'s calls `ensureBuilderIdentity()` instead (the same sign-up/log-in
flow Build/Sell mode entry already uses) — matching the POST endpoint's
own builder-only enforcement above. A logged-in builder who isn't that
landlet's owner still sees the hint (Shop mode has no per-instance
ownership context to gate the hint's visibility on) and gets a clear `403`
surfaced through the existing `alert(err.message)` on attempting to post —
a known, deliberately out-of-scope gap (hiding the hint itself for
non-owners) rather than a silent failure.

### Testing note

`e2e/community-calendar.test.mjs` mirrors `e2e/community-signs.test.mjs`
exactly (see that file's own testing note for what it covers and why the
Shop-mode fade/posting flow is verified manually instead of automated).
The manual pass here also confirmed `#shop-calendar-hint` shows/hides
correctly at `SIGN_INTERACT_RADIUS_M` and that adding an event via the
button appends both a real event and a matching new sprite, using the
same temporary `window.__debugAlign.camera` hook (removed before
committing).

## Product reviews

docs/SPEC.md §5's "Review incentives: small higgle bonus for genuine,
substantive reviews, capped per account/period." The higgle-bonus half is
explicitly out of scope here, same reasoning "Community calendar" gave for
carving out its own out-of-scope half: there is no shopper account/balance
concept anywhere in this app to credit a bonus to — only builders ever hold
higgles, and only for their own commission earnings. This covers the
reviewable-content half only.

**Purchase-gated, tied to a real purchase (#1113, closing #893's spoofing
gap):** only a shopper who has actually bought the product can review it,
and — unlike the original design below — eligibility is now a real foreign
key, not a free-text label match. `POST .../reviews` requires a session
(`401` without one); `authorLabel` is no longer client-supplied at all —
it's taken from the session builder's own `label` at write time, the same
"derive authorship server-side" discipline calendar events already use.
The handler looks up the caller's own oldest unreviewed, unrefunded
purchase of this template (`purchases.buyer_builder_id = sessionBuilder.builder_id`,
`migrations/0099` — populated at purchase time now that every real
purchase already requires a verified session, N44) and stores its
`purchase_id` on the new review (`migrations/0100`); `400` if no such
purchase exists ("you haven't bought this, or you've already reviewed
every purchase you have"). A refunded purchase does **not** count
(`AND refunded_at IS NULL`, #357 — a shopper who was made whole by a
refund can't also back a "verified purchase" review on that same
transaction). A `purchase_id` can only ever back **one** review
(`migrations/0100`'s `UNIQUE INDEX`, replacing `migrations/0059`'s
per-label one) — the eligibility lookup above is a point-in-time read, not
a consumption check, so without this cap the same purchase could otherwise
back an unbounded number of reviews. The existence check and the `INSERT`
are folded into one atomic statement (`INSERT ... SELECT ... WHERE NOT
EXISTS (...)`, same idiom `checkRateLimit` uses) rather than a separate
`SELECT` then `INSERT`, which would be a check-then-act race between two
concurrent submits against the same purchase — `409` either way, never a
raw constraint error. Deleting the existing review frees that purchase to
back a new one. Unlike the old label-matched design, a buyer with several
separate eligible purchases of the same product now gets one review slot
**per purchase**, not one per product overall — a deliberate tightening
matching the "strict one to one with a purchase" direction this redesign
follows, not just a side effect — a purchase is this app's real
stand-in for "one transaction," now backed by an actual account rather
than a label. (docs/SPEC.md §5 v20 removed the review-incentive higgles
bonus this one-review-per-purchase cap originally also supported; the
cap itself stays, since it still prevents one purchase from backing an
unbounded number of reviews regardless of whether a review ever paid
out.)

**Original design (superseded by #1113 above, kept for history):** before
this redesign, there was no real account system to check purchase history
against, so eligibility was matched the same free-text-label way a
purchase's own optional `buyerLabel` already was elsewhere
(`migrations/0051_purchases.sql`) — a real row in `purchases` for this
`template_id` whose `buyer_label` matched the review's client-supplied
`authorLabel`, case-insensitively. This was flagged (#893) as spoofable:
builder labels are public, not unique, and mutable at will, so anyone
could `POST` a review claiming to be any past purchaser's label with no
session or authentication at all.

**Corrected design (this section originally attached reviews to a
builder-flagged placed instance, cloning the community sign/calendar
pattern — see `migrations/0048_product_reviews_on_template.sql` for the
fix):** a review is inherently about the *product*, not about wherever a
particular placed copy of it happens to be displayed. Reviews attach to the
catalog **template** — `product_reviews.template_id` references
`catalog_templates`, not `placed_instances` — with **no opt-in flag at
all**: every catalog template is already product-like by definition (see
"Catalog templates" above), so every one of them is reviewable, the same
way any real marketplace listing can be reviewed regardless of who displays
it. This also means the same review list is shared by every placement of a
given product, and moderation lives with the **seller** in the Seller
modal, not with whichever builder happens to have placed a copy of it — the
seller is the one with an actual stake in the product's reputation, and
(unlike community signs/calendar, which really are about a builder's own
curated space) there's no reason a review would belong to a builder who
merely bought/placed the item.

### `GET /api/catalog/:templateId/reviews`, `POST .../reviews`, `PATCH .../reviews/:reviewId`, `DELETE .../reviews/:reviewId`

Nested under the catalog template, same shape as sign posts/calendar
events, with one addition: `rating`, a required integer from 1 to 5 (`400`
outside that range or non-integer). `text` is genuinely optional here — a
bare star rating is already a complete, useful review — capped at 280
characters when present. `POST`/`PATCH`/`DELETE` return `404` for a
template or review that doesn't exist. `POST` requires a session and an
eligible purchase (see the purchase-gating paragraph above) — `401` with
no session, `400` with no eligible purchase, `409` if that purchase has
already been reviewed.

**`PATCH .../reviews/:reviewId` (#1975, owner decision — author self-edit,
mirroring sign posts' own `PATCH`, #1830):** author-only, no moderation
equivalent — `403` ("Not your review") for anyone but the review's own
`user_id` (`migrations/0130`, populated from the posting session the same
way `sign_posts.user_id` is), including `403` for a pre-#1975 review with
`user_id IS NULL` (nobody on record to own it). Accepts `rating` and/or
`text`; an omitted field keeps its existing value, an explicitly present
`text` (including an empty string) clears it — the same "distinguish
omitted from explicitly cleared" contract `PATCH /api/bundles/:id` already
uses, just resolved in application code here since `text`'s own
null-vs-empty-string rule doesn't map onto a plain SQL `COALESCE`
directly. Rate-limited like `POST` (`product-review-edit:<userId>`).

`DELETE`
is gated, in order: (1) an admin session (`is_admin`) can delete any
review outright regardless of the template's own seller (#1712,
owner-confirmed) — for harassment, doxxing, or other policy-violating
text the seller is unreachable or unwilling to act on; logged to
`admin_action_log` (`delete_review_override`, target type
`product_review`), the same accountability convention as the purchase
refund/mark-shipped admin overrides; (2) **the review's own author
(#1975)** — the same real-ownership direct-delete path sign posts already
have, alongside this endpoint's pre-existing moderation path, not
replacing it; (3) the template's own seller once it has one — `403` for
anyone else — the same `if (existing.seller_id)` ownership check the
catalog template's own `PATCH`/`DELETE` handler uses; a template with no
seller stays unrestricted, since there's no owner to check against.

Both `POST`/`PATCH`/`DELETE` are rate-limited (20 per 15-minute window,
`429` past that) — `POST`/`PATCH` per builder/user
(`product-review-create:<builderId>`/`product-review-edit:<userId>`),
`DELETE` per user when the author is deleting their own review, per seller
when the template has one, per admin user when an admin is acting, or per
client IP otherwise
(`product-review-delete:<userId|sellerId|adminUserId|IP>`), same bucket
shape as other per-account/per-IP mutation limits in this file.

**Retention for disputes (#1975, owner decision): "I want all users to be
able to modify or delete any of their previous posts, comments, or
feedback. Maybe we should keep a record of the original content internally
in case of disputes."** Every author-initiated `PATCH`/`DELETE` above
snapshots the review's pre-change row into `user_content_edit_history`
(`migrations/0129`) first — a single table shared across every content
type this same self-edit/delete pattern is extended to (not a bespoke
history table per type), keyed by `(source_table, source_id)` with the
full row JSON-serialized as `snapshot_json`, the mutation's own `action`
(`'edit'`/`'delete'`), and `actor_user_id`. Nothing in this app currently
reads this table back through any API — it exists purely as an internal
record the owner can query directly if a dispute ever needs it, the same
posture `admin_action_log` already has for admin actions. Moderation
deletes (admin override, seller) do **not** write to this table — the
owner's own framing was specifically about a user's edit/delete of *their
own* entry, not every removal of that content.

**#2388 (owner decision, 2026-10-20): every moderation `DELETE` path —
admin, the template's own seller, and the anonymous/orphaned-template
fallback alike — now requires a body `{ "category" }`**, one of
`harassment`/`spam`/`scam`/`sexual_content`/`other` (`400` for anything
else, including a missing field; validated and rejected *before* the
`DELETE` runs). The review's own author-direct delete path above takes no
body at all. On a successful moderation delete, the category plus a
snapshot of the review's row right before removal lands in
`moderation_removal_snapshots` (see "Moderation removal snapshots" below)
— a separate, admin-only table from `user_content_edit_history` above,
since this is a moderator/admin/seller acting on someone else's content,
not an author's own self-service edit/delete: different actor/intent,
different visibility (this must never surface back to the review's own
author), different retention (`sexual_content` retains nothing at all, not
even a text fragment — the one category exempt from getting a snapshot).
The anonymous/orphaned-template fallback has no authenticated caller at
all, so its snapshot's `removedByUserId` is `null`.

`POST` also notifies the template's own seller (#1043) — best-effort,
fired after the insert succeeds, same "informational, never worth failing
the write over" convention every other notification source in this file
follows (see "Notifications" above). Since `notifications.builder_id`
references `builders`, not `sellers` (a genuinely separate table), the
seller is resolved to their own builder profile via the shared `user_id`
both tables carry — every real seller is a real logged-in user, and every
user is automatically a builder too. A seller-less or dangling
`seller_id` (same fallback the `DELETE` ownership check above uses) has
nobody to notify and is silently skipped.

```json
POST /api/catalog/:templateId/reviews
{ "rating": 5, "text": "Lovely product!" }
```

`GET`'s response carries the raw list plus a computed summary, so no caller
needs to re-derive it from the list itself:

```json
{ "reviews": [ { "reviewId": "review-...", "templateId": "...", "authorLabel": "...", "rating": 5, "text": "Lovely product!", "purchaseId": "purchase-...", "userId": "user-...", "createdAt": "..." } ], "averageRating": 4, "count": 2 }
```

`purchaseId` is `null` for a review created before `migrations/0100` (the
old label-matched design above). `userId` (#1975) is likewise `null` for a
review created before `migrations/0130`.

`averageRating` is `null` when there are no reviews yet (never `0`, which
would misleadingly read as "rated, and rated at the bottom"). `reviews`
itself is capped at 200 (oldest first), but `averageRating`/`count` are
computed via a separate, unlimited aggregate query — the product's real,
all-time summary regardless of how many reviews it has, not just the
returned page's. Deleting a catalog template cascades its reviews.

### Frontend wiring

Moderation lives in the Seller modal's own per-product row (`#seller-list`,
see "Sellers" above for how that row itself is built): a collapsed "Reviews"
panel, the same idiom as that row's existing Extensibility panel — fetched
lazily on first open, showing the averaged star summary plus each review
with its own delete button. There is no Build-mode toggle or modal for
this at all; a builder placing a copy of a reviewable product has nothing
to opt in or moderate. Since #2388, that delete button opens the same
`#moderation-category-modal` the sign-posts/calendar-events moderation
panels use, collecting the required removal category before calling
`DELETE .../reviews/:reviewId` with it.

In Shop mode, every loaded placed instance registers into `shopReviews`
unconditionally (`registerShopReview`, keyed by the instance's underlying
`templateId` rather than its own `instanceId`) — no flag gates this the way
`isCommunitySign`/`isCommunityCalendar` gate their own registration.
`rebuildReviewSprites` mirrors the sign/calendar machinery exactly, reusing
`makeSignPostSprite`/`SIGN_FADE_NEAR_M`/`SIGN_FADE_FAR_M`/
`SIGN_MAX_VISIBLE_POSTS` for the sprite fade. The "Rate this Product"
action lives as a button inside the tapped product's card
(`#product-card-review-btn`, under the card's "More" petal; see "Shop-side:
seeing a price" below and #3651, which replaced the isolated product preview
modal of #1809/#1811-#1813 with a card that blooms beside the product)
rather than its own floating pill — #1813 removed the original
`#shop-review-hint` element once the modal covered everything it did.
`#product-card-review-btn` is NOT proximity-driven — an earlier
version was, but the owner flagged that as noisy (N42): since every
instance is reviewable, a purely-proximity hint would show near almost
anything a shopper walks up to. `updateReviewFade` gates its visibility
(and the card's Buy button, below) on `shopTappedProduct`
instead — the same tap-to-inspect state that opens the card in
the first place — so a shopper has to deliberately tap the product first,
still re-checking `SIGN_INTERACT_RADIUS_M` every frame so walking away
from a tapped product hides the card's action buttons again.

Each placement fetches its product's review list independently rather than
sharing a per-template cache across every loaded instance of the same
product — a shopper posting a review near one placement won't instantly
update another loaded instance of the same product elsewhere, an edge case
rare and purely cosmetic enough that the added bookkeeping isn't worth it.

The review button's click handler (`handleShopProductReviewClick`)
requires a real session (`ensureBuilderIdentity()`, #1113 — the same gate
the checkout flow already uses) before prompting at all, replacing the
old `shopperLabel()`
`localStorage`-backed free-text name prompt that used to supply
`authorLabel` client-side (the actual client-side manifestation of #893's
spoofing gap — the server now derives it from the session instead, and no
longer accepts it in the request body). Rating is then collected via a
`prompt()` asking for a whole number 1-5 (re-prompted with an `alert()` on
anything else), then an optional second `prompt()` for a text comment —
mirroring the calendar hint's own optional third step for scheduling.
In-world, each review renders as floating fading text reading `"<author>
★★★☆☆: <text>"` (or just the author/stars when no text was left), stacked
the same way sign posts/calendar events are.

### Testing note

`worker/reviews-auth.test.js`'s "Product reviews" describe block owns the full
contract against freshly-created catalog templates (empty list, validation,
rating bounds, optional text, averaged summary, averageRating/count staying
correct past the list's own 200-row cap, moderation delete (both an
unowned template's unrestricted delete and a seller-owned template's
`401`/`403`/owning-seller-succeeds gate), independence between two
different templates' review lists, cascade delete
when the template itself is deleted, and the `purchase_id`-based eligibility
gate itself (#1113) — no session, no purchase, a purchase with no
`buyer_builder_id` (a pre-#1113 or otherwise legacy row), a purchase made
by a *different* builder than the caller, a refunded purchase, a real
matching purchase (confirming `authorLabel`/`purchaseId` are both derived
server-side, never from the request body), and one review per purchase
(not per account) once that purchase's own review is deleted and
re-reviewed — including the `404` for posting to a template that doesn't
exist. `e2e/product-reviews.test.mjs` uploads a real seller-owned priced
product (same flow as `e2e/flooring.test.mjs`), "buys" it via the same API
the in-world "Purchase" hint calls (twice, under the one logged-in
session the whole test runs as — two purchases still grant two independent
review slots for the same buyer), posts reviews directly via the API, and
confirms the Seller modal's own "Reviews" row panel displays and moderates
them correctly. The in-world
Shop-mode "Rate this Product" hint isn't reachable without real camera
movement (same limitation as signs/calendar), so its visibility and the
actual on-screen star-rating sprite rendering were verified manually
instead, using a temporary `window.__debugReviews` hook (removed before
committing, confirmed via `grep`) to reposition the camera and screenshot
the sprite close-up — including confirming a plain, un-flagged placed
instance is reviewable with no builder action needed at all. The purchase
gate's own rejection path (a shopper who hasn't bought the product tapping
"Rate this Product") isn't covered in the e2e suite for the same reason
prohibited-content/no-returns rejections aren't — a real 400 trips the
shared `errors.length === 0` check — and instead relies on the frontend's
existing generic `catch (err) { alert(err.message) }` around every review
submission, which needed no new code to surface this specific rejection.

## Seller feedback

Owner decision via Control Room, 2026-10-01 (issue #1096), filed alongside
a refinement of #893: a product can be sold by multiple sellers, and
"Product reviews" above stays scoped to the product itself — one shared
review list across every seller who lists it. Seller feedback is the
separate, eBay-style concept the owner asked for on top of that: rating a
specific seller's own service (listing accuracy, timeliness,
communication) for one specific purchase from them, independent of
whatever the product itself gets rated.

**One to one with a purchase (the owner's own ask), not with a
template/author-label pair:** `seller_feedback.purchase_id` is a real
foreign key into `purchases` with a `UNIQUE` constraint
(`migrations/0098_seller_feedback.sql`) — simpler than product reviews'
own template_id+author_label uniqueness, since a purchase already *is* the
one-per-transaction unit the owner described. Unlike `purchases.instance_id`/
`template_id`/`seller_id` (deliberately NOT FKs — see "Product reviews"
above and `migrations/0051_purchases.sql`'s own comment), `purchase_id`
here is a genuine `ON DELETE CASCADE` FK: feedback has no existence
independent of the one purchase it's about, so there's nothing left worth
keeping once that purchase row itself is gone. `seller_id` is still
deliberately NOT a FK, same reasoning as `purchases.seller_id` itself — a
permanent record that must survive the seller later self-deleting.

**Eligibility gate, mirroring "Product reviews"' current (post-#1113)
design — #1123 closed a gap where this had instead drifted to mirror its
original, pre-#1113 shape:** `POST /api/purchases/:purchaseId/feedback`
requires a session (`401` without one) and the purchase to exist (`404`)
and have a non-null `seller_id` (`400` — nobody to rate). `authorLabel` is
no longer client-supplied — it's taken from the session builder's own
`label`, the same "derive authorship server-side" discipline reviews and
calendar events already use — and eligibility is a real foreign-key match,
`purchases.buyer_builder_id = sessionBuilder.builder_id` (`migrations/0099`),
not a caller-supplied label matched against free-text `buyer_label`
(`400` when the session isn't the purchase's own buyer, or the purchase
predates `buyer_builder_id` entirely). The same #357 refund exclusion
applies (`refunded_at IS NULL` — a shopper made whole by a refund has no
standing to also rate the service on that transaction). `rating` is a
required integer 1-5 (`400` outside that range); `text` is optional,
capped at 280 characters when present, same as reviews. The existence
check and the `INSERT` are folded into one atomic `INSERT ... SELECT ...
WHERE NOT EXISTS (...)` statement, same check-then-act-race-avoiding idiom
"Product reviews" above explains in full — `409` on a second attempt for
the same purchase, never a raw constraint error. Creation is rate-limited
per builder (20 attempts per 15 minutes, the same shared-window bucket
shape as every other per-account mutation limit in this file) — the same
eligibility-gate rate limit `#1113`/`#1116` brought to product reviews,
carried over here.

**Original design (superseded by #1123 above, kept for history):** this
endpoint originally mirrored "Product reviews"' own pre-#1113 shape —
unauthenticated, with a client-supplied `authorLabel` matched
case-insensitively against the purchase's free-text `buyer_label`. That
shape had already been flagged and fixed for product reviews (#893) by
the time this endpoint was written to deliberately mirror it, but the
fix never carried over to this sibling — #1123 found and closed the same
spoofing gap here: anyone who knew a `purchaseId` and the buyer's public
display label, neither requiring a session or an account, could `POST`
feedback as if they were that buyer.

### `GET /api/sellers/:sellerId/feedback`, `POST /api/purchases/:purchaseId/feedback`, `PATCH /api/purchases/:purchaseId/feedback`, `DELETE /api/purchases/:purchaseId/feedback`

```json
POST /api/purchases/:purchaseId/feedback
{ "rating": 5, "text": "Shipped fast, exactly as described!" }
```

`GET`'s response shape mirrors `GET .../reviews` exactly — the raw list
(capped at 200, newest-200 window) plus an unlimited, all-time
`averageRating`/`count` aggregate so no caller needs to recompute it:

```json
{ "feedback": [ { "feedbackId": "seller-feedback-...", "purchaseId": "...", "sellerId": "...", "authorLabel": "...", "rating": 5, "text": "...", "createdAt": "...", "userId": "..." } ], "averageRating": 4.5, "count": 2 }
```

`averageRating` is `null` with zero feedback, never `0`, same reasoning as
reviews. `GET` is intentionally public/unauthenticated, same as
`GET .../reviews` — a rating is meant to be seen, not gated to the seller
themself; the only UI surfacing it today (below) happens to be the
Seller modal, which reads as "seller-facing" in practice without the API
itself needing to restrict who can ask.

**Buyer standing is decided on the account (#3214):** `POST`/`PATCH`/`DELETE`
`.../feedback` treat the session as the buyer when its `user_id` equals
`purchases.buyer_user_id` (migration 0194), so a buyer whose builder profile
was reset (`buyer_builder_id` NULL) keeps the right to leave, edit and delete
their feedback; only a purchase with no `buyer_user_id` falls back to the old
`buyer_builder_id` match (`worker/lib/purchase-buyer.js`). The read-time join
below resolves the author the same way (`buyer_user_id`, else via the builder).

**`userId` (#1975) and why it's a join, not a column:** unlike sign posts/
product reviews/calendar events, `seller_feedback` got no new `user_id`
column of its own — the feedback's real author (the purchase's buyer) was
already permanently on record via `purchases.buyer_builder_id`
(`migrations/0099`), the same column the `POST` eligibility check above
already matches against, and that column is 1:1 with a `user_id` via
`builders`' own unique index on `builders.user_id`. So `userId` here is
resolved with a `LEFT JOIN` through `purchases`/`builders` at read time
(`SELLER_FEEDBACK_SELECT_WITH_BUYER`, `worker/index.js`) instead of a
migration — `null` for a purchase whose `buyer_builder_id` is itself
`null` (predates `#1123`, or the buyer's account has since been
self-deleted — `ON DELETE SET NULL`), the same "legacy content, nobody on
record to own it" case the other three resources' own `user_id IS NULL`
represents.

**`PATCH` (#1975/#1738) is author-only** — the feedback's own author (the
purchase's buyer, matched via `userId` above against the session's own
`user_id`) can edit `rating`/`text` directly (`403 Not your feedback` for
anyone else, including the rated seller themself — see below). Partial-
field semantics mirror `PATCH .../reviews` exactly: an omitted key keeps
the existing value, `text` explicitly set to `null`/`""` clears it. There
is no moderation equivalent for `PATCH`, same reasoning as reviews/
calendar events — rewriting someone else's feedback under their own name
isn't a kind of moderation action this app has anywhere else. Rate-limited
20 per 15 minutes (`seller-feedback-edit:<userId>`), and the pre-edit row
is snapshotted into `user_content_edit_history` (`migrations/0129`, see
"Product reviews"' own `#1975` writeup) before the `UPDATE`, atomically
re-verified against the same buyer join so a buyer whose account is
deleted mid-request can't still win the race (`409` on zero rows changed,
same "changed concurrently — refetch and retry" shape every other
author-direct mutation in this file uses).

`DELETE` keeps its pre-#1975 **admin-only** path for the rated seller's
own side — `#1738` (owner-confirmed) drew a hard, deliberate line here
unlike product reviews' own `DELETE`: the product's own seller has a
legitimate stake in moderating what's said about their *listing*, but
letting the rated seller delete feedback about their own *conduct* would
let them scrub legitimate negative feedback, a materially different risk.
That path is unchanged (`401` with no session, `403` for anyone else who
isn't the feedback's own author either, `404` for a purchase with no
feedback, rate-limited per admin user, logs `delete_seller_feedback` to
`admin_action_log`). **New alongside it (#1975):** the feedback's own
author — the buyer who actually wrote it, a different person from the
rated seller — gets the ordinary author-direct removal every other
self-authored content type in this file already has, checked before the
admin-only fallback (so the author never needs to *be* an admin), rate-
limited on the same shared `seller-feedback-delete:<userId>`-shaped bucket,
and snapshotted into `user_content_edit_history` before the delete
(moderation deletes deliberately are not). Keyed by `purchaseId` rather
than a separate `feedbackId`, since `migrations/0098_seller_feedback.sql`'s
own `UNIQUE` constraint on `purchase_id` already makes it a 1-to-1
resource — the same path `POST`/`PATCH` use. Whether sellers should also
get a self-delete/appeal path of their own remains the one explicitly
still-open question from `#1738` — not resolved by this (and, per that
issue's own resolution, not going to be: the owner confirmed the rated
seller gets none, ever).

### Frontend wiring

Scoped deliberately narrow: the owner's own ask was schema + API + "a
seller-facing display of their aggregate rating, similar to how product
review averages are already shown" — a full shopper-facing "my orders"
history to leave feedback from later doesn't exist in this app at all
(see "Product reviews"' own `#454` comment on why — the server never
stores a raw token/receipt a shopper could come back to), so submission
originally happened immediately after the product's Buy button
completed a purchase. **#3256 removed that immediate prompt** (too early
to judge accuracy, timeliness or communication); feedback is now left
only from My Purchases' per-row "Rate this seller" action (#3198). The seller's
own aggregate — `#seller-feedback-summary` in the Seller modal, right
below `#seller-hint` — is fetched fresh on every modal open
(`renderSellerFeedbackSummary`) and stays hidden entirely until that
seller has at least one real rating, same "nothing to show yet stays
invisible" convention the product card's own notes document.

**#1975's `PATCH`/author-`DELETE` above are API-only for the same reason —
no frontend wiring in this PR.** The structural gap this section's own
first paragraph already describes (no "my orders" page, no receipt to come
back to) applies just as much to editing/deleting feedback already left as
it does to leaving it in the first place (historical: the then-only
entry point fired exactly once, immediately after a purchase, with no
later re-entry point the way the product card's Rate this Product petal offers for product reviews
(tap the same in-world product again any time)). That gap is closed: My
Purchases (#3198) now offers leave/edit/delete per purchase.

## Scheduled calendar events + creative-tool trigger

docs/SPEC.md §6's own example of where "Community calendar" could grow —
"creative-tool support like a scheduled confetti-cannon trigger" — explicitly
called out of scope in "Community calendar" above at the time that feature
shipped. `migrations/0046_calendar_scheduled_events.sql` adds it: every
calendar event can now optionally carry a real scheduled instant instead of
just freeform text. `scheduled_at` stays `NULL` for a plain announcement
("Market day Saturday!" typed as text, same as before this migration) and is
only set when the author actually wants a real one-shot visual moment tied to
a specific time. `triggered_at` records that the effect has fired for real,
once, ever.

Posting an event now accepts an optional `scheduledAt` (any string
`Date.parse` can read; validated and normalized to ISO-8601, `400` on an
unparseable value):

```json
POST /api/instances/:instanceId/events
{ "text": "...", "scheduledAt": "2026-08-26T20:00:00.000Z" }
```

The response's `event` object gains `scheduledAt`/`triggeredAt` (both `null`
unless set/fired) alongside the existing `eventId`/`instanceId`/
`authorLabel`/`text`/`createdAt`.

### `POST /api/instances/:instanceId/events/:eventId/trigger`

The lazy-resolution pattern auction resolution used to rely on exclusively
(see "Land acquisition auctions" below — that one is now also cron-driven,
#770), applied here too: this event's own firing isn't on the Cloudflare
Cron Trigger the app does have (`scheduled()`, `worker/index.js`), so
nothing fires a scheduled event on a schedule. Instead, any Shop-mode
session that happens to have the event loaded polls this endpoint
periodically, and whichever caller happens to hit it first, after
`scheduled_at` has passed, is the one that fires it:

- Not found → `404`.
- Not yet due (`scheduled_at` is `NULL`, in the future, or already
  triggered) → `200` with `{ event, triggered: false }`, a pure no-op.
- Due and not yet triggered → sets `triggered_at` to the current time via a
  `WHERE ... AND triggered_at IS NULL` guard, then returns
  `{ event, triggered: true }`.

That `IS NULL` guard is what makes concurrent calls safe: if two sessions
both notice the same event is due at once, only one `UPDATE` actually lands
first and flips the row, so only one of the two calls ever gets
`triggered: true` back. This is a deliberate, honest simplification, not an
oversight — this app has no live multiplayer presence at all (no
sockets, no shared session state between concurrent shoppers), so there is
no way to synchronize a shared live moment across simultaneous viewers
regardless of how the trigger is implemented. Whoever's client notices it's
due first triggers it for good; every visitor afterward, including the one
who lost the race, just sees an ordinary past event with `triggeredAt` set
and no replay.

Rate-limited per client IP (20 attempts per 15-minute window, #1023) — this
endpoint is deliberately unauthenticated (any shopper can trigger it), the
one remaining public repeatable mutation that used to have no rate limit at
all, so the limit matters precisely because of that same unauthenticated
design.

### Frontend wiring

The in-world "Add an Event" flow (`#shop-calendar-hint`'s click handler) now
asks a third, optional `prompt()` after the existing author/text ones:
"Schedule a special moment? Enter a date/time ..., or leave blank for just a
note." Left blank, posting behaves exactly as it did before this feature. An
unparseable date/time posts as a plain note instead of failing, with an
`alert()` explaining why — a mistyped schedule shouldn't cost the shopper
their whole post.

Every loaded calendar's already-fetched events are checked once every
`SCHEDULED_EVENT_CHECK_INTERVAL_MS` (10s), inside the same per-frame
`updateShopMovement` loop signs/calendars/alignment already hook into
(`checkScheduledCalendarEvents`). This checks local, already-cached
event data rather than re-fetching the events list — a stale local cache
missing a brand-new event from another session is an acceptable gap for a
purely cosmetic effect, and a network round trip per calendar every 10
seconds regardless of whether anything's due would not be. Any event whose
`scheduledAt` has passed and isn't yet `triggeredAt` calls the trigger
endpoint above; when the response says `triggered: true`, a confetti burst
spawns at that calendar's position.

The confetti itself (`spawnConfettiBurst`/`updateConfettiBursts`/
`disposeConfettiBurst`) is a small, dependency-free particle system: 24
flat `THREE.PlaneGeometry` squares in random bright colors, launched
outward and upward from the calendar with random per-particle velocity and
spin, integrated by hand (gravity, position, rotation, fade-out opacity)
inside the same per-frame loop, and disposed once their ~2.5s lifespan ends
or their landlet unloads. This is not a literal "confetti cannon" — the
spec's own phrase is one illustrative example of "creative-tool support,"
not a specific effect to replicate pixel-for-pixel — just the same idea in
the simplest form this app's existing rendering toolkit (plain
`THREE.Mesh`, no particle-system library) can produce cheaply. Particles are
added as children of the calendar's own Shop-mode group and positioned
using the calendar mesh's local (not world) position, since both are
siblings under that same group.

The Build-mode "Manage Events" panel (`renderCalendarEvents`) shows a
scheduled-but-not-yet-due event as "⏳ Scheduled for <date>", and a fired
one as "🎉 Fired at <date>" once `triggeredAt` is set — giving a builder a
way to see the state of a scheduled event without needing to be present in
Shop mode when it fires.

### Testing note

The due→fires→one-shot lifecycle needs a timestamp forced into the past,
which `worker/land.test.js` can do directly via `env.DB` (D1's own test
binding) but `e2e/community-calendar.test.mjs` cannot — there is no public
API for rewriting an event's `scheduled_at`, by design. The split this
produces mirrors the auction lazy-resolution tests: `worker/land.test.js`'s
"Community calendar" describe block owns the full contract (accepting and
validating `scheduledAt`, a future-scheduled event triggering as a no-op,
forcing `scheduled_at` into the past via direct `env.DB.prepare(...)` and
confirming triggering it then fires it exactly once — a second trigger
attempt returns the same `triggeredAt` unchanged — and a 404 for a
nonexistent event id), while `e2e/community-calendar.test.mjs` covers what's
actually reachable through the real UI/HTTP surface without D1 access:
posting a far-future (`2099`) scheduled event, confirming the Manage Events
panel renders it as "Scheduled for," and confirming the trigger endpoint is
a real no-op before it's due.

The confetti particle system itself and the full scheduled→due→trigger→
spawn pipeline (including the actual on-screen visual result) were verified
manually: a temporary `window.__debugConfetti` hook (removed before
committing, confirmed via `grep`) exposed `spawnConfettiBurst`,
`checkScheduledCalendarEvents`, `shopCalendars`, and `confettiBursts` to a
Playwright script that posted a near-future scheduled event, entered Shop
mode, invoked the check once the schedule had passed, confirmed the server
returned `triggered: true` exactly once, confirmed a burst appeared in
`confettiBursts` and cleared itself after its lifespan, and repositioned the
camera to screenshot the burst mid-flight — visually confirming colored
tumbling squares actually render, rather than just confirming the
data/state changes a DOM-only assertion could see.

## Land acquisition auctions

docs/SPEC.md §5's "simplified auction system" — the mechanism only, not
the full cash economy around it (see "Deliberate scope boundary" below).
`migrations/0045_auctions.sql` adds `auctions` and `auction_bids` tables
plus a `builders.higgles_balance_cents` ledger.

### Deliberate scope boundary

Two things the spec ties to auctions are **not** implemented, because
neither has anywhere to attach to in this dev-mode backend yet:

- **Land cap** (a per-builder max-total-area limit that grows only via
  demonstrated commission earnings) is real and live — see "Land cap"
  below (`migrations/0050_land_cap.sql`, `recomputeLandCap`) — but is
  deliberately tracking-only, never enforced against starting or winning
  an auction. That section covers why: a hard block was implemented,
  tested, and reverted after e2e testing surfaced a bootstrapping trap
  (every builder starts at exactly 100% of their cap, and auction sale
  proceeds are the only higgle-earning path this dev-mode backend actually
  has).
- **Balance-gated bidding.** Every builder starts at `higglesBalanceCents:
  0` with no way to earn any except winning an auction as the *seller* —
  requiring a sufficient balance to *bid* would make the feature
  untestable today (nobody could ever place a first bid). Bids are
  validated only against the minimum-increment rule below, never against
  the bidder's balance. `higglesBalanceCents` is still a real, persisted
  ledger (not a UI-only number) so a winning seller's proceeds land
  somewhere meaningful, ready for balance-gating to be added later without
  a schema change.
- ~~Inactivity-triggered auto-listing~~ — implemented (#325):
  `autoAuctionInactiveLandlets` runs on the same Cloudflare Cron Trigger
  as automatic world growth (see `scheduled()` near the top of
  `worker/index.js`) and auto-starts a `startingBidCents: 0` auction
  (same immediate land-cap release as a voluntary `$0` start, per "Land
  cap" below) on any claimed landlet whose owner's `builders.last_active_at`
  is more than `INACTIVITY_AUCTION_DAYS` (30, the owner's own call) in the
  past — skipping any builder whose `last_active_at` is still `NULL`
  (never tracked, not "long inactive" — see that column's own note
  above). The spec's "default 24-hour duration for inactivity-triggered
  listings" still just applies as the uniform default for every auction,
  voluntary or not — there's no separate duration for this path.
  #783 added two owner-facing notifications around this path — a warning
  sent while there's still time to act, not just a report after the land
  is already gone — see "Notifications" below. `auctions.inactivity_triggered`
  (set here, never by `POST .../auctions`) is what `resolveAuction`'s own
  no-bid-$0 release branch checks to give this path a gentler cleanup than
  a voluntary $0 auction's own no-bid release gets (#1257, owner-confirmed)
  — see "Resolution" below.
- ~~No scheduled resolution job~~ — implemented (#770): `resolveDueAuctions`
  now also runs on the same Cloudflare Cron Trigger as `autoAuctionInactiveLandlets`
  above (see `scheduled()` near the top of `worker/index.js`), so an auction
  that expires with nobody viewing auctions still resolves within the next
  10-minute cycle — this mattered in particular for `autoAuctionInactiveLandlets`'s
  own auctions, started on landlets whose owner has been inactive 30+ days
  and so is unlikely to generate the view traffic lazy resolution alone
  depends on. `GET /api/auctions` still also sweeps and resolves due
  auctions before returning results (`resolveDueAuctions` in
  `worker/index.js`), capped at `AUCTION_SWEEP_LIMIT` (25) oldest-due-first
  per call so one request can't be forced into unbounded sequential
  resolution work — a backlog larger than that clears over a few calls
  instead of blocking any single one, and this fast path still resolves an
  auction immediately rather than waiting for the next cron cycle. Any
  single-auction read or bid attempt resolves that one auction first if
  it's due (`resolveAuctionIfDue`). An explicit `POST .../resolve` exists
  for a frontend "time's up, finalize it" action without waiting for a
  future read to trigger it as a side effect.

### Auction object

```json
{
  "auctionId": "auction-7f3a1c20-...",
  "landletId": "starter-landlet",
  "sellerBuilderId": "builder-3c2b1a90-...",
  "startingBidCents": 0,
  "status": "active",
  "endsAt": "2026-08-26T00:00:00.000Z",
  "winningBidId": null,
  "highestBidCents": null,
  "bidCount": 0,
  "createdAt": "2026-08-25T00:00:00.000Z",
  "updatedAt": "2026-08-25T00:00:00.000Z"
}
```

`highestBidCents`/`bidCount` are computed on every read from
`auction_bids`, not stored columns — cheap at dev scale, and guarantees
they can never drift out of sync with the actual bid rows the way a
denormalized counter could. `status` is `active` or `ended`; there's no
`cancelled` state — a voluntary auction, once started, always runs its
full course. The one exception isn't a status at all: if the seller
deletes their account mid-auction, the auction row (and its bids) are
removed outright by a DB-level cascade, not transitioned to `ended` — see
`DELETE /api/builders/:builderId` above.

### `POST /api/landlets/:landletId/auction`

Requires a session (`401` without one). Rate-limited per builder (`429`
past `AUCTION_START_RATE_LIMIT_MAX`, 20 per window — #886: a safety net
against a compromised session or a runaway script, not a restriction on
deliberate action, same limit as this file's other per-builder mutation
rate limits). Starts a voluntary auction as the calling account's own
builder — `builderId` is derived from the session, never a client-supplied
field. Body: `{ "startingBidCents"?, "durationHours"? }`.
`startingBidCents` defaults to `0`, capped at 100,000,000 (the same
money-field sanity bound as `priceCents` above); `durationHours` defaults
to `24` (docs/SPEC.md §5's own default), capped at `8760` (one year) as a
sanity bound against a malformed request, not a spec requirement. `400`
unless the calling builder is the landlet's current owner and the landlet
is `claimed`. `409` if that landlet already has an active auction — one at
a time per landlet.

Per docs/SPEC.md §5, what `startingBidCents` is decides the unsold
outcome, read directly off the stored value at resolution time rather
than a separate flag: **"$0 = explicit willingness to relinquish for free
if no bids arrive. ≥$0.01 = wants to retain if unsold."**

Starting a `$0` auction also frees the seller's own "one claimed landlet"
claim-eligibility lock immediately, rather than waiting for resolution —
see `POST /api/landlets/:landletId/claim` above and "Claim-lock release
timing" below (#199).

### `GET /api/auctions`

Lists auctions, cursor-paginated like every other list endpoint in this
API. Optional `status` (`active`/`ended`) and `landletId` filters. Sweeps
and resolves every due auction first (see "Deliberate scope boundary"
above), so an expired-but-not-yet-resolved auction never appears in an
`active` listing.

**`youLead` (#4897).** For a signed-in caller each auction in the list also carries
`youLead: boolean`, true only when the caller's own bid is the leading one (the highest
amount, the earliest among equal ones, the order resolution uses). It says nothing about who
else leads, and a caller with no session gets no `youLead` field at all. The Build settings
row reads "your bid leads at $X" for it. The single-auction read does not carry it.

### `GET /api/auctions/:auctionId`

A single auction, resolving it first if it's due. `404` if it doesn't
exist. Unauthenticated, so rate-limited per IP (`429` past
`AUCTION_RESOLVE_RATE_LIMIT_MAX`, 20 per window — #1741: resolving can
credit a real higgles balance, transfer land ownership, and fire
notifications to both parties the first time an ended auction is observed,
the same risk class `POST .../resolve` below shares; repeated calls after
that first resolution are harmless no-ops, but the endpoint itself had no
limit at all before this). Shares its rate-limit bucket with `POST
.../resolve` below — both ultimately call the same `resolveAuctionIfDue`.

### `GET /api/auctions/:auctionId/bids`

Every bid on this auction, highest first (ties broken by earliest),
capped at 200, plus a real `totalCount` (uncapped `COUNT(*)`) so a client
can tell the list is truncated (`#1275`, same fix as `#356`). Returns
`{ "bids": [...], "totalCount": <number> }`. `404` if the auction doesn't
exist.

### `POST /api/auctions/:auctionId/bids`

Requires a session (`401` without one). Places a bid as the calling
account's own builder — `builderId` is derived from the session, never a
client-supplied field. Body: `{ "amountCents" }`, capped at 100,000,000
(the same money-field sanity bound as `priceCents` above). Resolves the
auction first if it's due, then `409` if it's not (or is no longer)
`active`. `400` if the bidder is the seller, or if `amountCents` is below
the minimum acceptable amount:

- No bids yet: must be `>= startingBidCents` (so a `$0`-starting auction
  accepts a `$0` first bid — a real bid, not "no bid," and per the spec's
  own "any bid guarantees eventual transfer," it wins the land for free
  rather than releasing it to greenbelt).
- At least one bid already: must be strictly greater than the current
  highest.

**#629 (owner-confirmed, 2026-09-10): a bid must be affordable, and holds
what it needs until outbid or the auction closes.** A winning bid used to
credit the seller's `higglesBalanceCents` with the full amount regardless
of whether the bidder ever held it — harmless before #625 gave a higgles
balance a real Stripe cash-out, a real unbacked-money exploit after.
Placing a bid now checks the bidder's `higglesBalanceCents` and land cap
**net of what their own currently-highest bid on every other active
auction is already holding** (computed live from `auction_bids` — nothing
is stored as a separate escrow/hold column, so a hold releases itself the
instant a higher bid supersedes it):

- `400` if `heldElsewhere + amountCents` exceeds the bidder's
  `higglesBalanceCents`.
- `409` if the bidder's owned area + `heldElsewhere` area + this
  landlet's area would exceed their land cap (the existing land-cap gate,
  extended the same way).

This is a best-effort, non-atomic-across-different-auctions check (unlike
the same-auction "must beat the current highest" guard, which stays fully
atomic) — see "Resolution" below for the real, atomic enforcement.

A fresh builder starts at `0` `higglesBalanceCents`, so any test placing a
real bid needs to fund one first — `POST /api/builders/:builderId/higgles-
grants` (admin-gated, `{ "amountCents" }`, additive) is the balance-side
counterpart to the existing land-cap-grants fixture above: it never
touches the earnings ledger (it's not standing in for real income, just a
balance top-up), the same deliberate independence `annualGrossIncome`'s
own gross-vs-net split holds elsewhere in this doc.

A reserved (`> $0` starting bid) auction's first accepted bid also frees
the seller's claim-eligibility lock immediately — see "Claim-lock release
timing" below (#199).

Rate-limited per builder (`429` past `AUCTION_BID_RATE_LIMIT_MAX`, 20 per
window — #1290: this endpoint fires a notification to the seller, and to
the previous high bidder on an outbid, on every successful call, the same
"notification fan-out on an unthrottled write" shape this file's other
per-builder mutation rate limits — e.g. `FRIENDSHIP_MUTATE_RATE_LIMIT_MAX`,
`AUCTION_START_RATE_LIMIT_MAX` above — already guard against).

### `POST /api/auctions/:auctionId/resolve`

Resolves this auction if it's currently due (`ends_at` has passed);
otherwise `409`. Calling it again on an already-ended auction is a
harmless no-op — `200` with the same (unchanged) already-ended state, not
an error, matching ordinary idempotent-action expectations rather than
penalizing a redundant call. Unauthenticated, so rate-limited per IP the
same way as the single-item `GET` above (`429` past
`AUCTION_RESOLVE_RATE_LIMIT_MAX`, 20 per window, shared bucket — #1741).

### Resolution

`resolveAuction` in `worker/index.js` — the same logic whether triggered
lazily or via the explicit endpoint:

**#629: the highest bid isn't automatically the winner anymore.** Bids are
walked highest-first; each candidate's `higglesBalanceCents` is atomically
debited (`UPDATE ... WHERE higgles_balance_cents >= amount`, guarded on
`meta.changes`) and their land cap re-checked before they're accepted as
the winner — the first candidate who actually clears both is the winner.
This is the real, atomic enforcement behind bid-time's own best-effort
check above: a candidate whose balance or land cap no longer covers their
bid by resolution time (e.g. another of their own auctions resolved first
in the same sweep) is skipped with zero side effects — the debit attempt
itself is a no-op if it fails, and a land-cap failure explicitly refunds
the just-taken debit — never crediting a seller with money nobody actually
had. If no candidate can cover their bid, the outcome is the same as no
bids at all.

- **A winning bid clears both checks:** ownership transfers to that
  bidder (`landlets.owner_builder_id`), the landlet's build is cleared
  (placed instances, versions, `active_version_id`) exactly like `DELETE
  /api/builders/:id` already clears a reclaimed landlet's build — a new
  owner gets the land, not the previous owner's stuff on it — and the
  seller's `higglesBalanceCents` is credited the winning bid amount
  (docs/SPEC.md §5: "Higgles raised in a successful auction go to the
  previously-inactive builder's account"). `auctions.status` becomes
  `ended`, `winningBidId` records which bid won.
- **No bids, or no bidder could actually cover their bid, and
  `startingBidCents` was `0`:** the landlet releases to `greenbelt` (owner
  cleared, build cleared, `claimable_at` refreshed) — the seller's own
  explicit "relinquish for free" choice. (A non-empty bid list where every
  bidder failed the resolution-time check is treated the same as the
  seller keeping the land below, not greenbelt — see the next bullet.)
  "Build cleared" means something different depending on
  `auctions.inactivity_triggered` (#1257, owner-confirmed): a voluntary
  `$0` auction is the seller's own deliberate choice, so `landlet_versions`
  is wiped outright along with `placed_instances`/`landlet_levels`, same
  as always; an inactivity-triggered release wasn't the seller's choice,
  so their version history is archived instead — copied into
  `archived_landlet_versions`/`archived_version_instances` (keyed to the
  builder, not the landlet — same "outlive the source landlet" shape
  `saved_level_layouts` already uses for #633) before the originals are
  deleted. Either way `landlet_versions` itself ends up empty on the
  landlet; only whether the content survives elsewhere differs.
- **No bids, `startingBidCents` was `> 0`, or bids existed but none could
  be covered:** the landlet stays exactly as it was — the seller wanted to
  retain it if unsold (or nobody could actually pay), so nothing about
  ownership or the build changes, only `auctions.status` becomes `ended`.

### Claim-lock release timing

Project-owner design decision (#199), replacing an earlier idea of a
separate "relinquish land" action: starting a voluntary auction is itself
that relinquish action, so the seller's "one claimed landlet" claim-
eligibility lock (`POST /api/landlets/:landletId/claim`'s `NOT EXISTS`
check) frees up the moment they've genuinely committed to giving the land
up, not only once the auction actually resolves:

- **`startingBidCents: 0`** — freed the instant the auction starts. A `$0`
  starting bid is itself "willing to give this up for nothing," so there's
  nothing left to wait for.
- **Any other starting bid** — freed the instant the first bid lands
  (`POST /api/auctions/:auctionId/bids`). A bid guarantees the land
  eventually transfers to *someone* either way (a higher bid, or this one
  if it stands), so the same commitment exists from that point on.

The landlet itself doesn't change at all — it keeps `status: "claimed"`
and its current `ownerBuilderId` for build/display purposes exactly as
before, right up until `resolveAuction` actually runs. Only claim
*eligibility* changes, computed live rather than stored: the claim
endpoint's lock query excludes any of the builder's claimed landlets that
have an active auction meeting either condition above
(`LANDLET_RELEASED_VIA_AUCTION_SQL` in `worker/index.js`, shared with
`explainClaimConflict`'s error-message check so the two stay in sync). No
new landlet status or column — deliberately, since both conditions are
fully derivable from `auctions`/`auction_bids` rows that already exist,
and the landlet's real state genuinely doesn't change yet.

One consequence: a builder can end up owning several claimed landlets at
once this way (their original one, mid-auction-and-released, plus a newly
claimed one) — already possible via winning an auction (`migrations/
0058`), just reachable now from the seller side too. Land cap (see "Land
cap" below) is the long-run check on this kind of accumulation — #489
made it a real enforced gate, and #706 made it exclude a landlet already
committed to release the same way this claim-eligibility check does.

### Notifications

Bidding and resolution both feed the existing builder-facing notifications
system (see "Notifications" above) wholesale — a plain message, no new
type or schema, since it was already built generic for exactly this
("future notification kinds don't need their own table," per that
table's own migration comment). No frontend changes were needed either:
`renderNotifications` only ever reads `notification.message`, so these
just show up.

- **`notifyOfNewBid`** (called right after a bid is recorded, not batched
  atomically with it — best-effort, the same convention
  `notifyBuildersOfDimensionChange` already follows): notifies the
  seller of every new bid, and separately notifies the *previous* highest
  bidder that they've been outbid — skipped if the same builder just
  raised their own bid, since there's no one to notify in that case.
- **`resolveAuction`** notifies, batched atomically with the rest of
  resolution: on a win, the seller ("sold for $X") and the winner
  ("you won"); on an unsold `$0` auction, the seller that it released to
  greenbelt; on an unsold reserved auction, the seller that they keep the
  land.
- **`autoAuctionInactiveLandlets`** (#783) notifies the landlet owner at
  the moment their land is auto-listed for inactivity, not just at
  resolution — since resolution can happen up to 24 hours later, a
  builder who logs back in during that window would otherwise get no
  signal their land is at risk until it's already too late.
- **`warnInactiveLandletOwners`** (#783's own further scope expansion,
  `INACTIVITY_WARNING_DAYS` = 3) runs on the same cron cycle and warns an
  owner `INACTIVITY_AUCTION_DAYS - INACTIVITY_WARNING_DAYS` days into
  their inactivity window — while there's still time to log back in and
  avoid the auto-auction outright, not merely a report after the fact.
  Guarded by `builders.inactivity_warning_sent_at` (migrations/0109,
  `IS NULL` in the query) so the same builder isn't re-notified on every
  10-minute tick for the whole warning window; cleared back to `NULL` by
  `getOrCreateBuilderForUser` the moment the builder is active again (the
  same statement that bumps `last_active_at`), so a later inactivity
  cycle warns again rather than staying permanently silenced by one stale
  row.

Covered by `worker/commerce.test.js` (a notification-content assertion added
to each existing resolution-outcome test, a dedicated case for the
new-bid/outbid pair, and #783's own "Inactivity-triggered auctions"
describe block for both new notifications) and
`e2e/land-auctions.test.mjs` (the seller's real notification, read through
the actual Notifications modal after the bidder's bid — confirms the whole
path works end to end, not just that a row landed in the table).

### Frontend wiring

Settings' Build tab, alongside Land Cap (`renderAuctionSection` in
`src/build/scene.js`, called from `renderBuildSettingsSection` — #197: auctioning
a landlet is a Build-mode concern, not a Sell one, per the project owner
directly, so it moved out of a standalone "Auctions" tab rather than
staying separate on the theory that bidding on someone *else's* landlet
isn't a "your own Build session" action the way publishing is). Neither
section is gated on `currentLandletId`, so both still render even outside
an active Build session — same as Land Cap above them. Two independent
sections:

- **Sell Your Land** — a landlet picker (#249) when the active identity
  currently owns more than one claimed landlet at once (a normal state
  since #199 lets a seller claim a second landlet the moment they start
  a $0 auction, or get a first bid on any starting amount, on their
  current one — before that auction even resolves), defaulting to
  whichever landlet the builder is currently in Build mode on. Below the
  picker (or standing alone, with no picker, for the common one-landlet
  case): if the selected landlet has no active auction on it, a small
  form (starting bid in dollars, duration in hours) and a Start Auction
  button; once it has an active auction, this collapses to a one-line
  summary instead of offering a second start form. Switching the picker
  re-renders this status/form for whichever landlet is newly selected.
- **Active Auctions** — every currently-active auction world-wide, each
  row showing the landlet, current high bid (or the starting bid if none
  yet), time remaining, and the unsold outcome in plain language. A
  bid input + Place Bid button appears on every row except the viewer's
  own listing (nothing useful to bid on your own auction). A "Resolve
  Now" button appears instead, on any row already past its end time but
  not yet resolved — a narrow gap that can only happen between one
  client's fetch and another's, since `GET /api/auctions` itself already
  resolves anything due before this list is ever built. Each row also
  has its own "Refresh" button, calling `GET /api/auctions/:id`
  (`fetchAuction`) to re-fetch just that one auction's current status
  and swap the row in place, rather than re-fetching and re-rendering
  the entire list (which would also re-collapse any row's already-open
  bid history).

### Testing note

`worker/commerce.test.js`'s own `Auctions` describe block covers the full
mechanism, including resolution in all three outcomes (win transfers
land + build clears + seller paid; `$0` unsold releases to greenbelt;
reserved unsold stays with the seller) and the lazy-resolution paths —
each forces an auction into the past by setting `ends_at` directly via
the D1 test binding, the same test-only escape hatch used elsewhere in
that file, rather than waiting a real hour or mocking `Date` globally.
`e2e/land-auctions.test.mjs` covers starting an auction and placing a bid
through the real two-party UI (two independent browser pages, the same
pattern `e2e/bundle-sharing.test.mjs` already uses) — but deliberately
**not** resolution itself: every resolution path requires the auction to
actually be past its end time, and the shortest duration the API accepts
is 1 hour, so waiting for a real one isn't practical in an e2e run.

## Land cap

docs/SPEC.md §3: "Land cap — the growth-gating mechanic (distinct from
land acquisition, §5): Per-builder max total m², gating hosting burden.
Grows via a formula converting trailing-30-day higgle earnings per
1,000 m² owned into cap increases. Ratcheting: once increased, never
decreases." Also: "Two independent constraints (do not conflate): 1. Land
cap — how much total area, grows only via earnings formula. 2. Higgle
balance — which specific already-claimed lands can be acquired via auction
(§5)." This section (`migrations/0050_land_cap.sql`) had no implementation
at all before it — `builders.land_cap_m2` (defaults to `1000`, matching the
free starter lándlet exactly) and a per-event `higgles_earnings_events`
ledger (needed for a genuine trailing-30-day *window*, which the existing
lifetime `higgles_balance_cents` total, migrations/0045, can't answer on
its own).

**Was deliberately tracking-only for a long stretch — now a real enforced
gate (#489, owner-confirmed).** A hard block ("reject a bid/level-add that
would push the builder over their cap") was originally implemented, then
reverted after real e2e testing (not speculation) surfaced a genuine
bootstrapping trap:

- Claiming a lándlet is mandatory to use Build mode at all —
  `resolveLandletId` in `src/main.js` forces the claim flow for any
  builder who doesn't already own one. There is no "skip claiming" path.
- The default cap (`1000`) exactly equals the mandatory starter lándlet's
  own size. So every builder, the moment they exist, is already at 100% of
  their cap.
- Back when this was reverted, auction sale proceeds were the *only*
  higgles source actually implemented (no real checkout/commerce system
  existed yet) — hard-enforcing the cap against that one lone source would
  have made growing past your starter lándlet structurally impossible for
  *every* builder: nobody can ever earn without first having cap headroom
  to acquire something to resell, and nobody has headroom without having
  already earned. That's not a faithful implementation of "growth is
  earned through demonstrated performance" (docs/SPEC.md §0) — it's a dead
  end that would make the auction system (shipped and working)
  self-defeating.

#489 lifted this once real checkout existed (#452/#453) — a builder now has
a real way to earn higgles before ever needing more land cap, so the
bootstrapping trap's original premise no longer holds. Land cap now
actually gates both `handleAuctionBids` (a winning bid would take the
bidder over cap) and `handleLandletLevels` (a new level would). #706
additionally excludes, from the owned-area sum both checks are computed
against, any landlet the builder has already committed to release via an
active auction (see "Lándlet acquisition" above's "Deliberate scope
boundary" note on `LANDLET_RELEASED_VIA_AUCTION_SQL`) — matching
docs/SPEC.md §5's "land cap frees once a bid occurs... or immediately for
a $0 starting bid" promise, which #489 had otherwise silently broken by
still counting that committed-away area against the seller's own cap.

The formula, the ratchet, and the per-event ledger are all real and
correctly implemented — `recomputeLandCap` in `worker/index.js` runs
lazily (the same pattern scheduled calendar events still use, and auction
resolution used exclusively before #770 added it to `scheduled()` too) on
every `GET /api/builders`, so `landCapM2` on the builder object (see
"Builders" above) is always current.

### The formula (placeholder pending real validation)

```
normalizedThousands = max(ownedAreaM2, 1000) / 1000
trailingEarningsDollars = SUM(higgles_earnings_events.amount_cents WHERE created_at >= now - 30 days) / 100
earningsPerThousandM2Owned = trailingEarningsDollars / normalizedThousands
increaseM2 = floor(earningsPerThousandM2Owned * 100)
candidateCap = 1000 + increaseM2
landCapM2 = max(landCapM2, candidateCap)  // ratchet — never decreases
```

The `100` (m² of cap per dollar of trailing earnings per 1,000 m² owned)
is exactly the kind of number docs/SPEC.md §10's own open item —
"Lándlet hosting cost validation ... needs validation against real
measured costs once live" — flags as not yet settled. This is a
placeholder pending that, not a claimed-final ratio. Spec's own "adjusts
at most once/month, small increments" describes an *operator* tuning this
constant over time; there is no mechanism here (or need for one) for the
backend to change it on its own.

`higgles_earnings_events` gains one row whenever `resolveAuction` credits a
seller's `higgles_balance_cents` on a successful sale — same event, same
amount, recorded twice for two different purposes (a lifetime running
total vs. a queryable time-windowed ledger).

### Frontend wiring

Settings' Build tab shows a "Land Cap" field (`renderLandCapField` in
`src/build/scene.js`) above Publish/Version History — a builder-account fact, not
tied to the currently-active landlet, so it renders whenever a builder
identity is active regardless of `currentMode`/`currentLandletId` (unlike
Publish, which needs an active Build-mode landlet). It shows `ownedAreaM2`
against `landCapM2`, both read straight off the builder object from
`GET /api/builders` — not, as an earlier version of this panel did, a
frontend-side sum over `GET /api/landlets?status=claimed&...` alone, which
silently missed every level's own `cap_consumed_m2` once vertical
construction shipped (#312). `ownedAreaM2` is the exact same
ground-plus-levels total `recomputeLandCapsBatch` already computes
server-side to grow `landCapM2` itself (see "The formula" above) — read
back here rather than re-derived, so the two numbers can never drift out
of sync with each other.

### Testing note

`worker/land.test.js`'s "Land cap" describe block covers the default, the
formula's own math, the ratchet surviving earnings aging out of the
trailing window, the per-event ledger actually being credited on a real
auction sale, the starter claim being unaffected, and — since #489 — that
a bid or level-add exceeding cap **is** rejected (and that headroom
already held by another of the builder's own active bids counts against
a new one). Since #706, it also covers a committed-via-auction landlet's
area being excluded from both the bid and level-add cap checks.
`e2e/land-cap.test.mjs` covers the Settings display through the real UI.

## Vertical construction — levels

docs/SPEC.md §1: vertical construction is "tied to land cap, not a
separate resource," with asymmetric per-level cost — "a fixed-angular-
footprint lándlet extended radially through the Earth is a cone
converging on Earth's center, not a cylinder... each level above ground
consumes increasingly more land cap per level (cross-sectional area grows
moving away from Earth's center); each level below ground consumes
increasingly less (area shrinks toward the center)." This is the data
model + API for that, plus the two hard limits on digging down §3 also
specifies (issues #168/#164, sub-issues of #167's tracking issue) — the
Build-mode UI and cross-lándlet cone boundary continuity are deliberately
separate, still-open sub-issues.

`migrations/0063_landlet_levels.sql` adds a `landlet_levels` table.
Level `0` (the ground level every lándlet already has, accounted for by
its own `areaM2`) never gets a row — this table only tracks *additional*
levels beyond that baseline. Positive `levelIndex` is above ground,
negative is below. Levels stack with no gaps: level 2 can't exist without
level 1 already existing in the same direction, so `POST` always extends
the current range by exactly one and `DELETE` always removes the
outermost level still standing (`409` otherwise) — a builder can't leave
a floating, disconnected level partway up or down.

Each level's `capConsumedM2` is computed once at creation (not
recomputed live) via `worker/earthCurvature.js`'s `footprintScaleAtHeight`,
sampled at the level's own boundary nearest ground (`levelIndex *
LEVEL_HEIGHT_M`, matching `LANDLET_HEIGHT_M` in `src/main.js` — the
height of the one buildable level that exists today), not its outer one.
For a below-ground level that near-ground boundary is also the deepest,
smallest-cross-section point within it — the strictest point, matching
the dig-limit check below. For an above-ground level it's the opposite:
the cheaper edge shared with the level below, not the pricier far edge
the cone-widening formula would give at that level's true outer
boundary — a small, deliberate undercharge (~1e-6 relative error) left
as-is rather than changed, since re-pricing a live land-cap formula
isn't a call to make unilaterally (see `levelCapConsumedM2`'s own
comment in `worker/index.js`). `recomputeLandCap`/
`recomputeLandCapsBatch` now fold every owned lándlet's levels into the
same "owned area" figure the land-cap growth formula already normalizes
against, so building up or down genuinely counts as more area owned, the
same as claiming more lándlets horizontally does.

### `GET /api/landlets/:landletId/levels`

Public, no session required (matches `GET /api/landlets/:landletId`'s own
unauthenticated read access). Returns every level on the lándlet, ordered
ground-outward in both directions.

### `POST /api/landlets/:landletId/levels`

Requires the session-authenticated owner of the lándlet. Body:
`{ "direction": "up" | "down" }` — adds exactly one new level extending
the current range in that direction (from `0` if none exist yet) and
recomputes the owning builder's land cap. Errors: `401` no session, `403`
not the owner, `400` invalid/missing `direction`, `404` lándlet not found.
Rate-limited per owning builder to 40 calls per 15 minutes (`landlet-level-add:<builderId>`,
see "Rate limiting" above).

Digging down (never up — the cone only narrows in that direction) is
capped by docs/SPEC.md §3's two hard limits, both `409`: the new level's
own cross-sectional area (the same `capConsumedM2` calculation above)
falling below a 10 m² minimum footprint, and reaching Earth's center
(`levelIndex * LEVEL_HEIGHT_M <= -earthRadiusM`) — in practice the 10 m²
floor always binds first for any lándlet with a positive area, so the
center-of-Earth check exists mainly to satisfy the spec's literal "hard
depth limit: Earth's radius" requirement as its own explicit guard.

Found via backlog audit (#395): the `INSERT` is guarded atomically against
the lándlet's *current* extent in this direction (not just a plain insert
off the request-time read) — a second, genuinely concurrent add in the
same direction gets a clean `409` ("This lándlet's levels changed —
please retry") instead of a raw D1 constraint-violation `500`.

### `DELETE /api/landlets/:landletId/levels/:levelIndex`

Requires the session-authenticated owner. Only the outermost existing
level (in whichever direction `levelIndex` is on) can be removed —
`409` otherwise, or if `levelIndex` is `0` (never a real row) or the
lándlet has no levels at all. Frees the level's `capConsumedM2`
immediately by recomputing the owning builder's land cap afterward.
Rate-limited per owning builder to 40 calls per 15 minutes
(`landlet-level-remove:<builderId>`, a separate bucket from the add
endpoint above, see "Rate limiting" above).

Found via backlog audit (#395): "still the outermost" is re-checked as
part of the `DELETE`'s own atomic guard, not just the initial read, so a
concurrent add extending past this level between the read and the delete
can't leave a gap in the level sequence.

#522 (owner-confirmed, 2026-09-09): any `placed_instances` row left
sitting in the z-range this level was providing is removed from active
shoppable space along with it — nothing else ever re-checks an
already-placed instance's z once a level it depended on is removed
(`assertInstanceZWithinLevels` only runs on that instance's own
create/move). Uses the same allowed-range formula (and half-level-height
slack) as that function, computed against the levels that remain after
the delete, so an instance already within tolerance of the new boundary
isn't swept up unnecessarily.

#633 (sub-issue of #631, owner-confirmed): this isn't a bare delete —
every instance swept out this way is snapshotted first into a new
`saved_level_layouts` row (one per removal that actually sweeps at least
one instance; nothing is created if there's nothing to sweep) plus a
`saved_layout_instances` row per instance, mirroring `version_instances`'
own snapshot column shape (`template_id`, `x_m`/`y_m`/`z_m`, rotation,
`label`, `crop_json`, `scale`, community-sign/calendar flags). Unlike
`landlet_versions`/`version_instances` (parented to a landlet),
`saved_level_layouts` is parented to the **builder** — a saved layout is
meant to outlive its source landlet, since the whole point (per the
owner's own framing) is later reusing it on a *different* landlet.

**#1756** (*No silent loss*): `sign_posts` and `calendar_events` cascade-
delete with their instance, so a swept community sign's posts and a swept
community calendar's events are copied into `saved_layout_sign_posts` /
`saved_layout_calendar_events` (migration 0195; author, text, created-at,
and for events the schedule and triggered state) in the same batch, before
the instances go. The response is `{ deleted, sweptInstanceIds,
savedSignPostCount, savedCalendarEventCount }` so the client can tell the
builder what was kept. Pasting restores them: see `restoreContentFrom`
under `POST /api/instances/batch`.

### `GET /api/builders/me/saved-layouts`

#634 (sub-issue of #631): lists the session-authenticated builder's own
`saved_level_layouts` rows, newest first, each with an `instanceCount`
(a `LEFT JOIN`/`COUNT` against `saved_layout_instances`, the same shape
`GET /api/landlets/:landletId/versions` already uses for its own
per-version instance counts). Cursor-paginated the same way
`GET /api/notifications` is — `?limit=` (1-100, default 100) and an
opaque `?cursor=` from a previous page's `nextCursor`, descending on
`(createdAt, savedLayoutId)` so "older than the last row already seen"
is a strict less-than on both. Never returns another builder's saved
layouts — always scoped to the caller's own `builder_id`.

```json
{
  "savedLayouts": [
    {
      "savedLayoutId": "saved-layout-...",
      "sourceLandletId": "landlet-...",
      "sourceLevelIndex": 1,
      "name": "Level 1 from My Landlet, removed 2026-09-10",
      "createdAt": "2026-09-10T00:00:00.000Z",
      "instanceCount": 3
    }
  ],
  "nextCursor": null
}
```

### `GET /api/saved-layouts/:savedLayoutId`

#635 (sub-issue of #631): fetches one saved layout's full detail —
the same summary fields `GET /api/builders/me/saved-layouts` already
returns, plus every one of its `saved_layout_instances` rows in full
(the shape the faux-layout preview needs to actually render them: each
instance's `templateId`, `x`/`y`/`z`, rotation, `label`, `crop`, `scale`,
and community-sign/calendar flags — mirroring `GET
/api/landlets/:landletId/versions/:versionId`'s own per-instance shape).
`404` if it doesn't exist, `403` if the caller isn't the builder it's
parented to (`401` with no session) — same ownership check as the
`DELETE` below.

```json
{
  "savedLayout": {
    "savedLayoutId": "saved-layout-...",
    "sourceLandletId": "landlet-...",
    "sourceLevelIndex": 1,
    "name": "Level 1 from My Landlet, removed 2026-09-10",
    "createdAt": "2026-09-10T00:00:00.000Z",
    "instanceCount": 1,
    "instances": [
      {
        "instanceId": "instance-...",
        "templateId": "placeholder-tree",
        "x": 1, "y": 1, "z": 15,
        "rotationX": 0, "rotationY": 0, "rotationZ": 0,
        "label": null,
        "crop": {},
        "scale": 1,
        "isCommunitySign": false,
        "isCommunityCalendar": false
      }
    ]
  }
}
```

A community sign or calendar instance also carries
`restoreContentFrom: { savedLayoutId, sourceInstanceId }` (#1756). The
paste spreads each saved instance straight into its `POST
/api/instances/batch` body, so that field is what tells the server to copy
the snapshotted posts/events back onto the newly created instance.

### `DELETE /api/saved-layouts/:savedLayoutId`

#634: permanently deletes one saved layout. `404` if it doesn't exist,
`403` if the caller isn't the builder it's parented to (`401` with no
session). `saved_layout_instances` rows cascade via their own
`FOREIGN KEY ... ON DELETE CASCADE` (migration 0080) — nothing else to
clean up.

Listing/managing above, single-layout detail, and deletion together
cover everything up through the faux-lándlet preview + rectangle-select
UI (#635, built on top of the detail endpoint above — see
`src/savedLayoutPreview.js` for its ground-sizing/selection math).

### Pasting saved-layout instances onto a landlet (#636)

No dedicated endpoint — the preview's "Paste onto Land" button (shown
once the marquee-select above has a nonempty selection) sends the
selected instances' `templateId`/`x`/`y`/`z`/rotation/`crop`/`scale`/
community-sign-and-calendar flags straight through the existing `POST
/api/instances/batch` (the same bulk-create every other multi-instance
change already goes through — see `createInstancesRemote` in
`src/api.js`). `instanceId` is deliberately omitted from each pasted
entry so the batch endpoint assigns a fresh one, rather than
resurrecting the original id a now long-gone `placed_instances` row once
had.

#648: the target landlet is resolved via `populateLayoutPreviewPasteTarget`
(`src/main.js`) — every claimed landlet the builder owns (`GET
/api/landlets?status=claimed&ownerBuilderId=...`, not just the first),
defaulting to `currentLandletId` when it's among them (same "whichever
one Build mode was last on" convention the auction-start landlet picker,
`renderStartSection`, already established for the same underlying fact:
`#199`/`#249` mean a builder can genuinely hold two simultaneously-claimed
landlets, not just one). A picker (`<select id="layout-preview-paste-
target">`) only actually renders once there's more than one to choose
from.

Routing through the normal create path means a paste gets the exact same
validation any other instance-create does, with no "already paid for"
special case: `assertInstanceZWithinLevels` rejects a saved instance's
`z` just as readily as it would a brand-new one if the target landlet
hasn't (yet, or anymore) purchased the level that height needs. Pasting
is a copy, not a move — the saved layout itself is untouched and can be
pasted again.

Tracking issue #631's four sub-issues (#633 schema/save-on-removal, #634
list/manage, #635 preview/select, #636 paste) are now all shipped.

### Ownership-change cleanup

A lándlet's levels are reset (`DELETE FROM landlet_levels`) everywhere
its build already gets cleared on an ownership change — the builder-
deletion release-to-greenbelt path, both `resolveAuction` branches
(transfer to a winning bidder, release to greenbelt on an unsold `$0`
auction), and admin `POST .../reassign-owner` (#1280) — matching the
existing "a new owner gets the land, not the previous owner's stuff on
it" reasoning already applied to `placed_instances`/`landlet_versions`
there. `sold_out_markers` (#2068) joined this same cleanup at all four
sites as of #2508 — it had been left out when that table was introduced,
so a new owner briefly saw the previous owner's undismissed "sold out,
removed" markers on a landlet that changed hands.

### Instance placement is bounded by purchased levels (#394)

Every instance create/update path (`POST/PUT/PATCH /api/instances*`,
including the batch and draft-save endpoints) rejects a `z` outside the
lándlet's currently *purchased* vertical extent — `400` if `z` falls
outside `[min(0, ...levelIndices) * LEVEL_HEIGHT_M - LEVEL_HEIGHT_M / 2,
max(0, ...levelIndices) * LEVEL_HEIGHT_M + LEVEL_HEIGHT_M / 2]` (the half-
level slack accounts for an instance's own thickness carrying it slightly
past a level's exact boundary). A lándlet with no `landlet_levels` rows
still has the implicit ground level at index `0`, so its instances must
sit within one level's height of the ground. This closes a gap where
placing an instance directly could build arbitrarily high or deep without
ever calling `POST /api/landlets/:landletId/levels` — the only place land
cap is actually charged for going vertical.

The refusal is `400` with `code: "out_of_level_range"` and the range as
fields (`minZ`, `maxZ`), and a one-sentence `error` with no coordinate, id or
route in it (#3372). The range is defined once, in `shared/level-range.js`
(`landletLevelZRange`), and read by the Worker and by the Build client: a
move, bundle move, rotation or paste stops at the top or bottom level while
it happens, the status line says "That's as high as this lándlet goes…", and
the save that follows is accepted. A refusal that still happens (stale level
data, another tab) puts the items back where they were saved and says so.

## Purchases

Land cap's own commentary above flags the actual gap directly: this
backend originally had no real commerce/checkout system at all, only
auction sale proceeds as a higgle source, even though docs/SPEC.md §5's
*intended primary* earning path is "Higgles credit instantly to builders
on sale completion" of a *product*. `POST
/api/instances/:instanceId/purchase` (`migrations/0051_purchases.sql`)
lets a shopper "buy" a priced, placed product. Requires a real, verified
session as of N44 (see "Session and verification requirement" below) —
no longer reachable anonymously, either path.

**Two paths, chosen automatically per product, per the owner's #331
answer — but as of #653, the simulated one is admin-only:**

- **Dev-mode simulation** (the original path, still the default for the
  vast majority of products — no seller here has completed Stripe Connect
  onboarding yet): no real payment is ever processed and the caller is
  charged nothing. What *is* real is the commission math: a successful
  purchase credits an actual builder's `higgles_balance_cents` and
  `higgles_earnings_events` ledger (migrations/0050), so it feeds land
  cap's own formula for real. **#653 (owner, 2026-09-11): "real-world
  shoppers should not be able to purchase from dev sellers"** — any
  seller who hasn't (yet) fully completed Stripe Connect onboarding is,
  for this purpose, a dev seller, so this path now requires the caller to
  be an admin (`403` otherwise — see "Session and verification
  requirement" below). This isn't a new restriction on *admins*: it's the
  owner's own framing of the dev/real-world split — the simulated path
  stays available, in parallel with real-money checkout, for exercising
  the real-world code against ("the whole point of simulating is to test
  the real-world code"), just no longer reachable by an ordinary real
  shopper. Before a seller ever connects Stripe, this means ordinary
  shoppers simply can't buy from them yet — an accepted tradeoff, not an
  oversight.
  **One exception (#5160, owner 2026-12-08, "charging needs payouts, giving
  away does not"):** a real seller's product priced at 0 can be taken by any
  verified buyer, whether or not the seller has set up payouts, through this
  same no-card write (a total of 0: no charge, no commission). A product with
  no seller (the built-ins, which are scenery) is still refused at any
  price. `worker/free-product-purchase.test.js` owns the contract.
- **Real-money checkout** (#453, sub-issue of #347/#324): once a
  product's seller has *fully completed* Stripe Connect Custom onboarding
  (`stripe_onboarding_status = 'complete'`, see "Stripe Connect" above)
  and this server has `STRIPE_SECRET_KEY` configured, this same endpoint
  instead creates a real Stripe PaymentIntent — see "Real-money checkout"
  below. Open to any verified caller, admin or not — the dev/real-world
  split above only ever restricts the simulated path.

Which path a given call takes is entirely server-side, based on the
product's own seller — nothing in the request body selects one or the
other, and a seller who hasn't connected (or hasn't finished onboarding)
falls to the simulated path, same as this endpoint always has, now
gated to admins per #653 above.

### Request/response

```
POST /api/instances/:instanceId/purchase
{ "quantity": 2, "buyerLabel": "A Shopper" }   // both optional
```

**Shipping address (#4599).** A product that ships (anything that is not a digital
good, an avatar or an animation) is bought with a `shippingAddress`:
`{ "name", "line1", "line2"?, "city", "region", "postalCode", "country" }`
(`country` is an ISO 3166-1 alpha-2 code; `region` is required for `US`, `CA` and `AU`, and the postal code is checked by country, both by the same rule as `/api/addresses` (#4674, `shared/address-rules.js`); field
lengths are capped at 60/80/60/40/40/20). Without one, or with an incomplete one,
the purchase is refused with `400` `shipping_address_required` or
`shipping_address_invalid`; a product whose seller does not ship to the buyer's country (outside the zones in
`metadata.shippingZones`, or the United States only for a product still carrying the old flag) is
refused `409` `not_shippable_there` (#4631). All
three are answered before any payment is created, and the message says nothing was
charged. A digital good ignores the field. The order keeps its own copy
(`purchases.shipping_address_json`), carried to the finalize step in the
PaymentIntent's metadata on the card path, and `GET /api/purchases/mine` returns it
to the buyer as `shippingAddress` (null for a digital good or an order made before
this). `GET /api/instances/:instanceId/purchase-quote` adds `requiresShippingAddress`,
`shippingCountries` (the country codes it ships to, or `null` for everywhere) and `shippingPlaces`
(the same in words) so the client asks, and offers only those countries, before it sends. Only the buyer reads it here;
the seller's own view of it is #4600.

Both fields are genuinely optional (unlike every other POST body in this
API) — a missing or empty body just means "buy one," not a 400, since a
purchase has no other required input beyond which instance is being
bought. When present, `buyerLabel` is capped at 100 characters, same
as sign-post/review `authorLabel`. When absent, `buyerLabel` defaults to
the caller's own session builder's label (#761) — not left anonymous —
since the in-world "Purchase" button (the only real purchase
path this app ships) never sends an explicit `buyerLabel` at all;
defaulting to blank there meant no real purchase could ever back a
product review (see "Product reviews" above's exact-`buyer_label`-match
eligibility check). On the simulated path, returns `201`
with the created `purchase`; on the real-money path, returns `200` with
`requiresPayment: true` instead — see "Real-money checkout" below.

```json
{
  "purchase": {
    "purchaseId": "purchase-...",
    "instanceId": "...",
    "templateId": "...",
    "builderId": "...",
    "sellerId": "...",
    "buyerLabel": "A Shopper",
    "buyerBuilderId": "builder-...",
    "unitPriceCents": 2500,
    "quantity": 2,
    "totalCents": 5000,
    "commissionCents": 100,
    "builderShareCents": 50,
    "builderShareUnits": 50000000,
    "platformShareCents": 50,
    "taxCents": 0,
    "taxRateBps": null,
    "taxLocationCode": null,
    "createdAt": "...",
    "refundedAt": null,
    "paymentIntentId": null
  }
}
```

`taxCents` (#5112, part of #1402) is the sales tax charged on top of `totalCents`
(goods plus shipping), `taxRateBps` the combined rate it was worked out at in
basis points and `taxLocationCode` the state's location code for the delivery
address. They read `0`, `null`, `null` while `SALES_TAX_ENABLED` is off (nothing
writes a tax yet) and for every order made before it. The commission, the
builder's and the platform's shares, the seller's earnings and their yearly
gross are taken on `totalCents`, never on the tax. The three figures are fixed
when the order is made (a database trigger refuses any later change), and the
cart's lines (`basket_order_lines`) carry the same three, locked at checkout.
The tax is rounded to the nearest cent, a half cent up, on the whole sale
(`worker/lib/sales-tax-amount.js`).

`paymentIntentId` is only ever non-null for a purchase that went through
the real-money path below.

`refundCents` (#4340) is what refunding the order sends back to the buyer: 99% of
`totalCents` for a card order (`paymentIntentId` set), `null` otherwise. The
Sell > Orders refund confirmation shows it. (#4982) For a line of a basket that
holds more than one line of the same seller, with the shipping-cost switch on, it
is 99% of the line's price plus the part of the seller's combined shipping that
the lines still standing would no longer need (`worker/lib/refund-amounts.js`):
after a refund the buyer has paid what the items they kept would have cost on
their own, whichever line carried the first-item amount, and refunds taken one
after another add up to the whole shipping charged. The seller's Transfer is
reversed, and the builder's share taken back, in proportion to that refunded
amount. Each line's own `shipping_first_cents` / `shipping_additional_cents`
(migration 0263) are what that needs; a line without them keeps 99% of its own
total. The seller's order lists show the figure for each line as if it were
refunded on its own now; the admin "Refund buyers" plans work through the lines in the order
they will be taken.

`noReturns` (#4341) is added to the rows of `GET /api/purchases?mine=seller` and
`?templateId=`: true when the product is set to not accept returns, so the sale
row shows that instead of a Refund button the server would refuse.

`buyerBuilderId` (#1112) is the buyer's own `builder_id`, captured at
purchase time now that every real purchase already requires a verified
session (N44) — distinct from `builderId` above, which is the *host*
builder whose landlet the instance sits on (who earns the commission).
Unlike `buyerLabel` (free text, unauthenticated, spoofable — see "Product
reviews" above), `buyerBuilderId` is a real foreign key, set from the
session's own resolved builder on both the simulated and real-money paths.
`null` for a purchase made before this column existed, or whose buyer has
since self-deleted their account (`ON DELETE SET NULL`, same pattern
`builderId` itself already uses).

**Session and verification requirement (N44, owner direction 2026-09-12):**
`401` with no session (`Not authenticated`), `403` if the session hasn't
cleared #556's age-attestation + credit-card-or-ID gate (`assertVerified` —
same requirement Build/Sell already enforce; see "Age verification" above).
Per the owner's own reasoning ("restrict minors from using any part of the
application"), this now applies to Shop mode's own entry/browsing too, not
just this endpoint — see `src/main.js`'s `ensureShopperIdentity`.

`404` if the instance or its underlying catalog template doesn't exist,
`400` if the template has no price set (`priceCents == null` — nothing to
buy), the template is marked `isTestModel` (#1946 — a downloaded/demo
model, never a real listing, placeable in Build mode by an admin account
but never purchasable, real money or simulated alike), the template's
`stockQuantity` is `0` (#1948 — sold out; see "Sold-out templates" below),
the instance sits on an unclaimed lándlet (no builder to credit), or
`quantity` exceeds `1000` — a sanity bound (not a spec requirement, same
reasoning as auctions' `durationHours` cap above) against one request
turning into an unbounded `higgles_balance_cents`/land-cap credit.

A second `403`, distinct from the verification one above: **#653** — the
target product's seller hasn't fully completed Stripe Connect onboarding
(the condition that would otherwise fall to the simulated path above) and
the calling account isn't an admin (`isAdmin` — see "Authentication"
above). Checked after every `400` case, right before this endpoint would
otherwise write the simulated purchase — a connected seller's real-money
path (above) never hits this check at all.

`429` past 30 calls per 15 minutes from one account (see "Rate limiting"
above) closes the other half of the unbounded-credit gap — repeated
smaller requests instead of one large one.

### Sold-out templates (#1948)

A template's `stockQuantity` (see "Catalog template object" above) is
`null` by default (unlimited, unaffected by any of this). When a seller
sets a finite quantity, each purchase of that template — simulated or
real-money, decided at the same point both paths already share
(`writePurchaseRow` in `worker/index.js`) — atomically decrements it by
the purchased quantity, using the same claim-before-act, guarded-`UPDATE`
idiom (`WHERE stock_quantity >= ?`, checked via the write's own
`meta.changes`) this file already uses for `higgles_balance_cents` debits
elsewhere, so two near-simultaneous buyers of the last unit can't both
succeed.

- On the **simulated** path, a request that would take `stockQuantity`
  below zero is rejected outright with `400` ("This product is sold out")
  — no purchase is written, nothing is charged (simulated purchases never
  charge real money regardless).
- On the **real-money** path, the same oversell case cannot be rejected at
  finalize time: the buyer has already been charged and the seller's
  connected Stripe account has already received its transfer by the time
  `POST /api/purchases/finalize` runs (same reasoning as the orphaned-
  purchase fallback below). Instead, remaining stock is floored at zero
  and the purchase is completed and recorded normally.
- Either way, the moment `stockQuantity` reaches exactly `0`, every
  affected `placed_instances` row first gets a chance to survive via its
  own configured backup chain (#2050 — see "Placed instance backup chains"
  below): the first chain entry that isn't *also* already sold out is
  activated in the instance's place, and the entries up to and including
  it are removed from the chain. Only once an instance's own chain is
  exhausted (or was never configured) is it removed outright — no
  archive, no "flagged sold-out but still placed" state — with the
  affected landlet owner getting one notification naming how many of
  their placed instances were removed. This is the same hard-delete-no-
  archive treatment an owning builder's own self-deletion already gives
  every instance on their landlets, now reserved for instances that had
  no viable backup to fall back on.
- A `PATCH`/`PUT /api/catalog/:templateId` (or its batch sibling) that sets
  a fresh `stockQuantity` directly overwrites whatever remained — restocking
  a sold-out template, for instance, is just a normal update setting it back
  above zero.
- A simple non-atomic pre-check (not the race-safe enforcement above, just
  a quick rejection for an obviously sold-out item) also runs earlier, in
  `POST /api/instances/:instanceId/purchase` itself, before a real-money
  purchase is even sent to checkout.

### Placed instance backup chains (#2050)

A sub-issue of #1952 (itself under #1947's tracking issue). Lets a
builder configure an ordered list of backup/replacement products for one
specific placed instance — per-*instance*, not per-template, so two
different builders' placed instances of the same product each get their
own independent chain. There's no footprint/dimension-matching
requirement: a backup with different dimensions than the original is the
builder's own problem to notice and fix (resolved on #1952's own comment
thread). Every op below is gated to the instance's own hosting landlet's
owner — `403` ("Not your landlet") for anyone else, `404` if the instance
itself doesn't exist.

- `GET /api/instances/:instanceId/backups` — lists the chain in order.
  Returns `{ backups: [...] }`, each `{ backupId, instanceId, position,
  templateId, createdAt }`.
- `POST /api/instances/:instanceId/backups` — appends one entry. Body:
  `{ templateId }`. `400` if `templateId` doesn't reference a real
  catalog template. Always lands at the end of the chain — position is
  never client-supplied. A chain can hold at most 20 entries (`400` once
  full).
- `PUT /api/instances/:instanceId/backups` — reorders the whole chain in
  one call. Body: `{ order: [backupId, ...] }`, which must contain
  exactly the instance's current backup ids, each exactly once (`400`
  otherwise — a partial reorder is rejected rather than guessing what to
  do with the ids it omits).
- `DELETE /api/instances/:instanceId/backups/:backupId` — removes one
  entry and compacts every later entry's `position` down by one, so the
  chain stays contiguous (the next `POST`'s own tail position is a plain
  count of the chain, not a max).

A product that anyone has bought (an owned avatar or animation, or any order) is delisted, not deleted, when its seller
removes it (#3279, #3776), so the delete-time reference checks below (placed instances, saved layouts, version history,
backups) do not apply to it: being still placed on a builder's lándlet, which is how it was bought, does not stop its seller
removing it (#4887). A product nobody has bought is still refused with the reason when something references it.

A catalog template still referenced by any `placed_instance_backups` row
cannot be deleted (`409`, same `assertCatalogTemplatesDeletable` guard
`saved_layout_instances`/`version_instances`/`placed_instances` already
use) until it's removed from every chain that references it.

See "Sold-out templates" above for how `sweepSoldOutTemplateInstances`
consults this chain the moment a template it's placed against hits zero
stock.

### Suspended-seller placements: removal, snapshot, restore, and the builder's pending-restoration view (#2986, #2987)

Part of #2305's owner decision that suspension is a hard removal from the
world with a snapshot that restores on unsuspension. `POST
/api/auth/suspend-account` removes every placed instance of the suspended
account's seller products from every builder's landlet and snapshots each
into `suspended_seller_instance_snapshots`; its response gains
`instancesRemoved` (a count, `0` for an account with no seller profile).
`POST /api/auth/unsuspend-account` restores every still-pending snapshot
(fresh `instanceId`, otherwise identical placement including `groupId`) and
its response gains `instancesRestored`. A snapshot whose landlet has since
changed owner, or whose template has since been deleted, is left pending
rather than restored; a snapshot the builder has cleared (below) is never
restored.

- `GET /api/instances/pending-restoration` — the signed-in builder's own
  still-pending slots on land they currently own (`401` without a builder
  session; never another builder's, never visible to shoppers). Returns
  `{ pendingRestorations: [...] }`, newest removal first, each
  `{ snapshotId, landletId, templateId, templateName, category, imageUrl,
  position: { x, y, z }, rotation: { x, y, z }, scale, crop, label, template, removedAt,
  removedInstanceId, sellerSuspended, permanentAt, productRemoved }`. `rotation`, `scale`, `crop`
  and `label` are the saved pose (#4201), so Build can draw a ghost where the
  item stood. `template` is `{ templateId, name, color, dimensions, modelUrl,
  metadata }` from the live template row (the builder's catalog hides a removed
  product, so the client cannot look it up), or `null` once the template is
  gone; Build draws the item's own model translucent from it, an outline when
  it is `null`. `removedInstanceId` is the placement's original id (#3095): a
  Build tab that was open during the removal drops exactly those meshes when
  it regains focus, never an item the builder just placed. The
  template fields come from the live template while it exists and otherwise
  from a copy taken on the snapshot at removal time (#2988), so they
  survive the template — or the seller's whole account — being deleted.
  `sellerSuspended` is `false` for a slot that outlived its suspension
  without being restored. `permanentAt` is set once the seller's suspension
  escalated into a permanent account closure (`escalateExpiredSuspensions`,
  #2988): restoration is no longer coming, every affected builder gets an
  in-app notification (one per builder, naming up to three products), and
  the slot is never auto-restored — but it stays listed, with its product
  info, until the builder clears it themselves.
  `productRemoved` (#5265) is `true` when the product itself was removed (its seller's own delete, or the admin's
  Remove): it is kept as a permanent slot like a closed account's, but the row says the product was removed and does not
  claim an account was closed; `false` for a suspension or a closure.
- `DELETE /api/instances/pending-restoration/:snapshotId` — the builder
  permanently clears one slot (soft: `cleared_at` is set and the row, with
  its product-identifying info, is retained). Rate-limited per builder.
  `404` for an unknown, foreign, already-restored, or already-cleared id —
  indistinguishable by design. Returns `{ clearedSnapshotId }`.

In Build mode (`src/build/pendingRestoration.js`, #2987) this surfaces as a
"Removed Items (N)" button in the top-right panel next to Undo/Redo, shown
only while at least one slot is pending; it opens a list naming each removed
product (name, category, image, position, whether the seller is still
suspended) with a per-row "Clear" action behind a confirm prompt. Covered by
`e2e/build-pending-restoration.test.mjs`.

### Bundle instances: Bundle / Unbundle (#2764, #3323)

Groups and bundles are one feature, called bundles (#3323). A placed bundle
is "the rows sharing one `group_id`" and behaves as one item; it may also be
*linked* to a saved bundle (a live template, `placed_instances.bundle_id`,
see `POST /api/instances/group`). The Build-mode behaviour
(`src/build/scene.js`, `#group-item` "Bundle" / `#ungroup-item` "Unbundle"
toolbar buttons) wired to `POST /api/instances/group`/`ungroup`:

- **Selection always expands to whole bundles.** Tapping any one placed
  item (`selectOnly`) or adding one to a multi-select (`toggleInSelection`)
  selects/deselects every currently-loaded instance sharing its `groupId`
  (`mesh.userData.groupId`, set in `createMeshForInstance`,
  `src/world/models.js`). An unbundled item behaves as a bundle of one.
- **Bundle** (enabled whenever 2+ items are selected) calls
  `POST /api/instances/group` with the selection's instance ids. The result
  is an unsaved, unlinked bundle.
- **Unbundle** (enabled whenever the selection includes any bundled item)
  calls `POST /api/instances/ungroup` with that bundle's `groupId`. It
  clears `group_id` and `bundle_id` together, so on a linked placement it
  detaches the placement from its template for *any* builder, the creator
  included, and the members stay selected as loose items. The template and
  every other placement are untouched. To make an editable copy of someone
  else's bundle: Unbundle, then Bundle, then Save Bundle (two taps after
  Unbundle; the owner chose this two-step path over a one-step copy).
- **Deleting a saved bundle** unlinks its placements (`ON DELETE SET NULL`);
  every placed instance stays in the world ("No silent loss"). The
  creator's own `GET /api/bundles` list carries `placementCount`, the number
  of linked placements on anyone's landlet (an aggregate; no landlet is
  identified), and the Delete confirmation modal states it before the
  creator confirms. The community listing never includes it.
- **Moving any member moves the whole bundle**: Move mode attaches the
  shared `groupMovePivot` whenever `selectedMeshes.size > 1`, so selection
  expansion is all it needed.
- The questions #2763 listed as open owner-judgment items (what a selected
  bundle looks like, how Bundle relates to Save Bundle, whether Unbundle is
  ever partial) are resolved by #3323: one selection box, a saved bundle is
  a live template, Unbundle is never partial.

#### Stock indicator in the catalog picker (#1951)

The Add Item catalog picker (`src/main.js`'s `buildCatalogTemplateTile` —
shared with Prompt mode's own result grid) shows each tile's already-
present `stockQuantity` so a builder can weigh risk before placing, not
just before buying: `null` (unlimited, the common/default case) shows no
indicator at all; `0` shows "Sold out" in `--danger`; any other value
shows "`N` left" in a muted tone. Placement itself is never blocked by a
sold-out template (only purchase is — see above), so this is purely
informational. Deliberately does not attempt a sales-velocity/"days
remaining" estimate — no such computation exists anywhere in this
codebase yet, and #1947's own tracking issue flags the shape of that
math (trailing window, no-sales-history behavior) as still undecided by
the owner.

#### Sold-out notifications: dashboard + opt-in email (#2067)

Leaf sub-issue of #1973 (itself part of #1947). Every affected builder
gets a dashboard notification (see "Notifications" above) unconditionally
when `sweepSoldOutTemplateInstances` removes their placed instances of a
newly-sold-out template — this was already true since #1948 and is
unchanged. On top of that, a builder can opt in to *also* get an email
for the same event:

### `GET /api/builders/me/notification-preferences`
### `PUT /api/builders/me/notification-preferences`

```json
{ "notifySoldOutEmail": false }
```

`GET` returns the calling account's current preference (also mirrored on
the builder object itself — see "Builder object" above). `PUT` takes the
same shape; `notifySoldOutEmail` must be a boolean (`400` otherwise).
Both require a session (`401` otherwise) and act on the caller's own
builder profile only — same `requireCurrentUser`-only bar as
`GET`/`PUT /api/builders/me/avatar`.

When a builder has `notifySoldOutEmail: true` and their account has a
linked user with an email on file, `sweepSoldOutTemplateInstances` also
calls the existing `sendEmail` (Resend-backed — see `POST
/api/auth/request-password-reset` above for the same `RESEND_API_KEY`-
gated, best-effort, never-throws behavior) with the same message as the
dashboard notification. Off by default, so no existing builder's
behavior changes until they opt in.
Deliberately independent toggles rather than a single exclusive channel
picker: the dashboard notification is the always-on baseline (matching
the owner's "dashboard-only" being one of the three named options), and
email (and, once built, text — see #2069) are additive opt-ins on top of
it, not a replacement for it.

`GET /api/purchases?builderId=...` requires a session logged in as that
builder (`403` otherwise); lists everything hosted on that builder's own
land, most recent first — their "did I earn commission" view.
`GET /api/purchases?templateId=...` lists every sale of one product
instead, across every builder who happens to host an instance of it — a
seller's own "did my product sell" view, used by the Seller modal's "Sales"
panel (see "Refunds" below). If the template has a `sellerId`, this
requires a session logged in as that seller (`403` otherwise). A
template with no seller (a seeded or fixture product), or one whose seller account is gone,
needs an admin session (#4673: it used to be open to anyone, and each sale carries the buyer's
address and payment reference).
`GET /api/purchases?mine=seller` (#3704) lists every sale of every product the
signed-in seller owns, newest first, for the bud's Orders leaf. It pages like
`/api/purchases/mine`: `limit` (1 to 100, default 100) and `cursor`, answering
`nextCursor` (`null` on the last page) with the real `totalCount` (#4541: it used
to stop at the newest 100, which left older orders out of reach of Mark shipped
and Refund). It needs a session logged in as a seller (`401`
otherwise) and takes no id: the seller is the session's own, so one seller can
never read another's sales. Each row is the same purchase object plus
`productName`, taken from the order's own record first (#3776) and the live
product second, so a delisted product is still named. Mark shipped and Refund
are the existing `POST` routes, unchanged.

`GET /api/purchases/mine` (#3196, "My Purchases") is the buyer's own list: it
requires a session (`401` otherwise; a base-tier account is enough, since
seeing your own receipts is not a social feature) and returns the purchases
whose `buyer_user_id` (#3195) is the caller's account, newest first,
cursor-paginated (`limit` default 50, max 100; `nextCursor` is `null` on the
last page; `400` for a bad `limit` or `cursor`). Rate-limited per account
(`purchases-mine`, 60 per window). Because it keys on the account, a receipt
is still listed after the buyer's builder profile was deleted or reset.
Each row carries only what the buyer already saw in the purchase flow, plus
three flags the server computes with the same rules the actions themselves
enforce:

```json
{ "purchases": [ {
  "purchaseId": "...", "createdAt": "...",
  "productName": "A Lovely Lamp", "sellerName": "...",
  "quantity": 2, "totalCents": 1000, "isDigitalGood": false,
  "orderCode": "K7M2Q9XA", "shippedAt": null, "refundedAt": null, "refundedAmountCents": 0,
  "canLeaveFeedback": true, "feedback": null, "canDispute": true
} ], "nextCursor": null }
```

**#3776:** an order is its own record. `productName`, `productKind` and
`sellerName` come from a copy written onto the purchase when it was made
(migration 0230), so a seller deleting or renaming the product, or leaving,
changes nothing about an old order. An order made before the record existed
was backfilled from the live product, or from the sold-out markers and
suspended-seller snapshots where the product was already gone. Only an order
nothing survives for reads `"A product the seller has since deleted"` /
`"A seller who has since left"` (it still has its own date and price). A
product that has any purchase is delisted, never hard-deleted, when its seller
deletes it (`DELETE /api/catalog/:id` answers `delisted: true`), whatever its
kind. `canLeaveFeedback` is true when
the purchase has a seller on record, is not refunded, and has no feedback yet
(`feedback` then carries the caller's own `rating`/`text` for an edit control
to prefill); `canDispute` is true while the purchase is neither refunded nor
paid out (it says a dispute *can be raised*, never whether it will auto-resolve,
which stays internal). Feedback and dispute authorise on the account
(`purchases.buyer_user_id`, #3214), the same key this list uses, so a receipt
whose builder profile was later reset is still listed with both actions
available. Deliberately absent: payment
intent ids, delivery-confirmation tokens, the hosting builder, and commission
figures.

**Frontend (#3199):** the My Purchases panel shows a "Report a problem" control
on each row where `canDispute` is true (`src/account/myPurchases.js`, wording in
`src/account/disputeOutcome.js`). It confirms inline before sending
`POST /api/purchases/:id/dispute`, disables itself while the request is in
flight, and then says what happened in plain words: an `autoResolved: true`
answer turns the row into "Refunded" ("Your refund has been issued."); an
`autoResolved: false` answer says the order can't be refunded automatically and
to contact the seller or support, and stops offering the button; a `409` says the
order was already paid out and to contact support. The copy never states the
eligibility rule behind the answer. `e2e/my-purchases-dispute.test.mjs` covers
it with the endpoints mocked at the route.

`GET /api/purchases?danglingSeller=1` requires an admin session (`403`
otherwise); lists every purchase whose `seller_id` is non-null but no
longer points at a live seller (the account was deleted) — the admin
dashboard's own purchases-fallback panel uses this to find the purchases
its refund/mark-shipped admin-override branches exist for, since
neither of the other two filters can locate them without already
knowing which builder/template to ask for.

Exactly one of the three query params is required (`400` without any).

`instance_id`/`template_id`/`seller_id` are deliberately NOT foreign keys —
a purchase is a permanent historical receipt, not cascade-deleted if the
instance, template, or seller it references is later removed, the same
"keep the record, drop the live reference" reasoning `notifications.template_id`
already uses.

`buyer_user_id` (#3195, `migrations/0194`) records the buyer's *account* on
each purchase when it is written, also without a foreign key. The buyer is a
person, and `buyer_builder_id` is `ON DELETE SET NULL`, so a purchase loses
that link whenever the buyer's builder profile is deleted or reset; the
account link survives, so a buyer's purchase history (the upcoming "My
Purchases" list, #2115) can be keyed on it. It is `NULL` for a purchase whose
buyer had no resolvable account, and for a purchase made before the column
existed whose builder link was already gone (the migration backfills every
other row through `buyer_builder_id`). It is internal: no purchase response
exposes it.

### Commission math

docs/SPEC.md §5's "Universal commission formula": "2% standard for
seller-listed products," "Universal 50/50 split ... 50% higglehaven, 50%
Builder," "0.5% floor protecting builders on low-commission affiliate
products."

```
commissionCents   = round(totalCents * 0.02)
builderShareUnits = min(commissionCents * U, max(floor(commissionCents * U / 2), totalCents * U * 0.005))   U = 1,000,000 units per cent
builderShareCents = floor(builderShareUnits / U)
platformShareCents = commissionCents - builderShareCents
```

**The builder's share is exact (#5248, owner 2026-12-11).** It used to be
rounded to a whole cent on every sale, so a 50 cent sale (commission one
cent) credited the builder the whole cent. It is now worked out in whole
units of a millionth of a cent (`worker/lib/builder-share.js`), never a
float: `builderShareUnits` is the exact share, `builderShareCents` its whole
cents rounded down, and the platform's exact share is
`commissionCents * U - builderShareUnits`, so the two always add up to the
commission. The whole cents go through the cents paths as before (cap,
escrow, refunds, the earnings ledger); the part under a cent is credited to
`builders.higgles_fraction_units` in the same batch and moves into
`higgles_balance_cents` when it adds up to a cent. A builder's exact balance
is `higgles_balance_cents * U + higgles_fraction_units`, and
`higgles_balance_cents`, which is what is shown, redeemed and bid with, is
that figure rounded down to the cent. Every reversal takes back exactly what
the sale gave: `purchases.builder_fraction_taken_units` records how much of a
sale's fraction refunds have taken (all of it on a full refund or a dispute,
the refunded proportion on a partial refund, returned when a dispute is won).
The fraction is never escrowed (it is under a cent per sale). The earnings
ledger row of a sale carries it in `amount_units`, and the sums read from that
ledger (the land cap's trailing earnings, the 1099 totals, the admin users
table) add those parts up whole and round the total down to the cent. What
builders are owed in the safe-payout figure (#5098) includes the parts under a
cent, rounded UP to the cent. A payment whose amounts
were locked in before this (a PaymentIntent or a cart line with no
`builderShareUnits`) is finalized with the whole-cent share it was quoted,
and a purchase from before it reads `builderShareUnits` as
`builderShareCents * U`. What a buyer or seller is charged does not change.

The floor exists to protect the *builder*, not to guarantee higglehaven's
own take. It is capped at the commission itself, so the builder is never
credited more than was collected and the platform's share is never negative. This math is identical on
both the simulated and real-money paths (`computePurchaseAmounts` in
`worker/index.js`) — what differs between them is only *where the money
actually goes*, covered next.

### Real-money checkout (#453)

When `POST /api/instances/:instanceId/purchase` picks the real-money path
(the product's seller has `stripe_onboarding_status: 'complete'` and this
server has `STRIPE_SECRET_KEY` configured — see "Stripe Connect" above),
it does not write a `purchases` row at all yet. Instead it creates a
Stripe PaymentIntent and returns `200`:

```json
{
  "requiresPayment": true,
  "clientSecret": "pi_..._secret_...",
  "paymentIntentId": "pi_...",
  "publishableKey": "pk_..."
}
```

`publishableKey` (this server's `STRIPE_PUBLISHABLE_KEY`) is safe to hand
to the browser by design — it's how Stripe.js identifies which Stripe
account to talk to, and can't authorize a charge on its own. The
PaymentIntent's `amount` is `totalCents`; its `application_fee_amount` is
the *entire* `commissionCents` (not just `platformShareCents`) with
`transfer_data.destination` set to the seller's own connected account, so
Stripe transfers the remaining ~98% (`totalCents - commissionCents`)
straight to the seller. The Builder's own `builderShareCents` is
unaffected by any of this — it's still credited as higgles, never real
money, exactly as the simulated path always did (per the owner's own #331
answer: "They never receive higgles for the sale of the product... paid to
the builder in higgles"). Every amount this PaymentIntent needs later is
stored in its own Stripe-side `metadata` at creation time (`instanceId`,
`templateId`, `builderId`, `quantity`, `buyerLabel`, and all five cent
amounts) — locked in against the price *right now*, so a later price
change on the template can't create a mismatch between what Stripe
actually charged and what gets credited once the purchase is finalized.

The frontend then collects payment with Stripe Elements/`clientSecret`
(`stripe.confirmCardPayment`) and, once that succeeds client-side, calls:

```
POST /api/purchases/finalize
{ "paymentIntentId": "pi_..." }
```

This never trusts that client-side success signal on its own. It
re-fetches the PaymentIntent from Stripe directly (server-side, using this
server's own secret key, which the client never has) and only writes the
`purchases` row — crediting the builder's higgles exactly as the simulated
path does — once Stripe itself reports `status: 'succeeded'`, using the
amounts from that PaymentIntent's own metadata rather than any fresh
client input. That includes *who* gets credited (#1084): the builder is
the one locked into `meta.builderId` at checkout time, never re-derived
from a live `landlets.owner_builder_id` lookup — otherwise an auction on
the same landlet resolving in the gap between checkout and this call would
credit the auction's new winner instead of the seller who actually made
the sale. If that locked-in builder has since self-deleted, this falls
back to the same "still write the purchase, credit nobody" orphaned-row
path described below rather than crediting a different, live builder.
Validation (`paymentIntentId` must be a non-empty string)
runs first, so a malformed call gets a real `400` rather than a `503`
masking it — same ordering "Stripe Connect" above already established.
Idempotent: calling this again for a `paymentIntentId` that already backs
a `purchases` row (a retry after a network blip, or a double-tap) just
returns that same purchase rather than crediting the builder twice; the
`payment_intent_id` column's own `UNIQUE` index (`migrations/0069`) is the
last line of defense if two such calls ever raced each other. Returns
`503` if Stripe isn't configured, `400` if the PaymentIntent hasn't
actually succeeded yet.

#### Orphaned real-money purchases (#472)

By the time this endpoint runs, Stripe has already moved real money — the
buyer was charged and the seller's connected account already received its
transfer via `transfer_data`, independent of anything in this app's DB.
If the purchased instance, its template, or the landlet's claim has since
vanished (a concurrent delete, or an auction resolving mid-payment), this
no longer 409s with the `purchases` row left unwritten — that would mean
real money moved with zero record of it, and no way to even find it again
(the idempotency check above has nothing to match against). Instead it
always writes a `purchases` row, using only what's locked into the
PaymentIntent's own metadata at checkout time (no live lookups needed for
what's already meant to be a permanent historical receipt). `builderId` is
only used if it still resolves to a real builder account (the same `NULL`
state an ordinary purchase already reaches when its builder self-deletes
*after* a normal purchase, `migrations/0062`) — otherwise the row is
written with a `null` `builderId` and no higgle credit, since there's no
one to credit. This deliberately does **not** decide what should happen
next for a sale like this (auto-refund, manual reconciliation, re-crediting
if the instance reappears, ...) — that's a reconciliation-policy call left
for separate design/owner input; it only guarantees the money is never
unaccounted for.

Refund/reversal against a real-money purchase's PaymentIntent is handled by
`POST /api/purchases/:purchaseId/refund` — see "Refunds" below (#348).

### Frontend wiring

Shop mode's product card (#3651; the isolated product preview modal before
it; its action buttons' visibility is driven by `updateReviewFade` in
`src/shop/worldSprites.js`, shared with "Product reviews" and "Product
pricing" above — see "Product reviews"' own note on why this is
tap-driven, not proximity, and `productCardState` in
`src/shop/productCardLayout.js` for exactly when each petal shows) has a
yellow "Buy" button (`#product-card-buy-btn`, `handleShopProductBuyClick`),
shown only when the tapped instance's template has a price set, is not a
test model and is not out of stock (`stockQuantity` 0), and the shopper
stands within `SIGN_INTERACT_RADIUS_M` of it. Clicking it
confirms the purchase, then calls `purchaseInstance` (`src/api.js`). If
the response is an already-completed `purchase` (the simulated path),
that's the whole flow — same as before this feature existed. If it's
`requiresPayment` instead, `runCheckoutFlow` opens `#checkout-modal`,
lazily loads Stripe.js (`https://js.stripe.com/v3/`, only the first time
it's actually needed) and mounts a card `Element`, then on "Pay" calls
`stripe.confirmCardPayment` followed by `finalizePurchase` above.

### Testing note

`worker/commerce.test.js`'s "Simulated purchases" describe block covers the
404s, the unpriced/unclaimed 400s, reading `quantity`/`buyerLabel` from the
request body (including the anonymous-default-quantity-1 case for a missing
body), the commission math (including the 0.5% floor edge case and
confirming `platformShareCents` never goes negative), the real ledger/
balance credit, the `GET /api/purchases` listing, and a malformed-JSON body
failing cleanly rather than with a raw parse error.
`e2e/simulated-purchases.test.mjs` exercises the same flow through the real
Seller-modal upload UI for the priced product, then the purchase API the
in-world hint calls — the hint's own in-world click isn't reachable without
real camera movement, same convention as product reviews/pricing (verified
manually instead, via a temporary debug hook removed before commit).

`worker/commerce.test.js`'s "Real-money checkout (#453)" describe block
covers what's actually testable without a real Stripe account (this test
suite, like local dev, never configures `STRIPE_SECRET_KEY`): a fully
connected seller's purchase still takes the simulated path when Stripe
isn't configured, `POST /purchases/finalize`'s validation-before-503
ordering, and its idempotency short-circuit for an already-finalized
`paymentIntentId` (which needs no live Stripe call at all, so it's fully
exercisable here). The actual PaymentIntent-creation/confirmation round
trip against Stripe's real API — including the "Orphaned real-money
purchases" fallback above, which only runs after that round trip — is not
covered by any automated test in this repo.

**Real Stripe Elements e2e coverage (#2859).** `src/account/auth.js`'s
age/card-verification step (`handleCardSetupIntent`/`handleConfirmCard`
above) also loads real Stripe.js and mounts a real card `Element` once
`STRIPE_SECRET_KEY` is configured — and until #2859, nothing in this
suite ever configured it, so that branch (and the real
`confirmCardSetup` round trip) had zero automated coverage; that's
exactly how #2857's "calling `Stripe(publishableKey)` twice rejects at
confirm time" bug shipped unnoticed. `e2e/verify-card-real-stripe.test.mjs`
exercises it for real: signs up, fills Stripe's documented `4242 4242
4242 4242` test card into the real Stripe Elements iframe, and confirms
`trustTier`/`cardFunding` land on `credit_card`/`credit` via a genuine
Stripe round trip. This needs real Stripe **test-mode** credentials
(`E2E_STRIPE_SECRET_KEY`/`E2E_STRIPE_PUBLISHABLE_KEY` — deliberately
separate names from the live `STRIPE_SECRET_KEY`/`STRIPE_PUBLISHABLE_KEY`
Worker secrets above, never wired into a real deployment), which
`e2e/run-all.mjs` passes to `wrangler dev` via `--var` for that one test
file only (its own `REAL_STRIPE_TEST_FILES` gate), never into the shared
`.dev.vars` every other file's own `wrangler dev` also reads — every
other test file's own coverage assumes `stripeConfigured(env)` is
`false` (see `E2E_SIMULATE_PAID_PURCHASES` just below) and would
silently start exercising real Stripe code paths it was never written
against otherwise. Set via `E2E_STRIPE_SECRET_KEY`/
`E2E_STRIPE_PUBLISHABLE_KEY` repo secrets in `.github/workflows/ci.yml`'s
`e2e-tests` job; locally, export the same two env vars before running
`node e2e/run-all.mjs` — absent either way (a fork PR, or before the
owner provisions the secrets), the test file skips itself (`SKIP:`,
exit 0) rather than failing the shard.
The other real-Stripe-Elements call site, the purchase-checkout step
(`src/shop/productCheckout.js`'s `runCheckoutFlow` / `createPurchaseCheckout`
above), also uses real Stripe.js, but only once a seller has a real,
capability-enabled Stripe Connect **test** account — a meaningfully
harder, less confidently-automatable problem than a card number, since
provisioning one needs Stripe Connect's own test-mode instant-verification
fixture values (https://docs.stripe.com/connect/testing), not just a UI
flow this suite can drive. `e2e/purchase-checkout-real-stripe.test.mjs`
(#2861) closes this gap: it drives the app's own real `POST
/api/sellers/me/stripe-account` endpoint (`handleSellerStripeAccount`
above) directly via fetch — the same code path a real seller's own
onboarding form submission would hit — with those documented fixture
values (dob `1902-01-01`, `ssn_last_4` `0000`, `address.line1`
`address_full_match`, and the documented `110000000`/`000123456789`
test external bank account) standing in for a real person's data, which
in Stripe **test mode only** resolve `charges_enabled`/`payouts_enabled`
to `true` with no real waiting period. It then drives a real purchase
through `runCheckoutFlow`'s real Stripe Elements card entry +
`confirmCardPayment`. Reaching the real "Buy" click itself has the same
automation gap one level up — Shop mode's tap-to-inspect is a real
raycast against the product's 3D mesh, and real camera-driven tap
accuracy is deliberately never automated in this suite (same "verified
manually instead" convention this section's own "Simulated purchases"
testing note above already states for product reviews/pricing) — so
this file instead uses one small e2e-only hook
(`window.__testTapShopProductByInstanceId`, `src/main.js`) to open the
real product card (#3651) for a known instanceId once it's in range,
same "always inert unless a test calls it" convention as this suite's
other `window.__test*` hooks. Everything after that point runs for real.
Same `REAL_STRIPE_TEST_FILES`-gated credential wiring and `SKIP:`-not-fail
behavior as `e2e/verify-card-real-stripe.test.mjs` above.

**`E2E_SIMULATE_PAID_PURCHASES` test seam (#1231).** The post-purchase
shipping/delivery-confirmation flow ("Mark purchase shipped"/"Purchase
delivery confirmation" above) only ever applies to a purchase with a real
`paymentIntentId` set — which, until #1231, no `e2e/*.test.mjs` purchase
ever had, since this simulated endpoint always wrote `null` and driving an
actual Stripe checkout isn't possible in this suite either
(`STRIPE_SECRET_KEY` is never configured here). `POST
/api/instances/:instanceId/purchase` accepts an additional
`simulatePaidPurchaseForTests: true` body field that mints a synthetic
`test-pi-...` `paymentIntentId` instead of `null`, exercising
`writePurchaseRow`'s real-money branch (including the
`deliveryConfirmUrl` it returns) with no Stripe call anywhere in the path.
Gated on both this flag being `true` **and** `stripeConfigured(env)` being
`false` — not a real secret (see `.dev.vars`/`.github/workflows/ci.yml`'s
own comment on the `E2E_SIMULATE_PAID_PURCHASES` Worker var), and
structurally incapable of affecting a real deployment: once the owner sets
`STRIPE_SECRET_KEY`, a connected seller's purchases already route through
`createPurchaseCheckout` above instead, so this branch becomes permanently
unreachable regardless of the var's value. (#4954) A simulated paid purchase
prices the order the way the card checkout does: with `SHIPPING_COSTS_ENABLED`
on, its `totalCents` is the goods plus the cost for the address in the body
(`shippingCents` is that part), through the same `computePurchaseAmounts` call;
with the switch off, or without `simulatePaidPurchaseForTests`, it is the goods
alone (`worker/purchase-simulated-shipping.test.js`). `e2e/purchase-shipping.test.mjs`
uses it to cover the Sales panel's "Mark shipped" button and the
`?confirmDelivery=` link (including a same-link revisit, which is
idempotent — see "Purchase delivery confirmation" above) through the real
UI; the invalid/expired-token rejection path isn't covered there for the
same `errors.length === 0` reason "Refunds" below gives for skipping its
own no-returns rejection path — see `worker/commerce.test.js`'s own
mark-shipped/confirm-delivery tests instead.

### Refunds

docs/SPEC.md §5: "Returns/refunds return real currency, not higgles ...
**Requires a higgle-commission clawback mechanism** (builder's instant
commission on a returned sale is deducted, potentially creating a negative
balance to settle)." "Returns return real currency" describes *real*
commerce and doesn't apply here — a simulated purchase never moved real
currency in the first place. What does need undoing is the one real
side-effect a purchase has: the builder's commission credit.

`POST /api/purchases/:purchaseId/refund` (`migrations/0052_purchase_refunds.sql`)
requires a session logged in as the purchase's own `sellerId`, if it has
one (`403` otherwise). A purchase of a seller-less template (an
admin/system-owned catalog item can still be priced), or one whose
seller has since deleted their account (a non-null but dangling
`sellerId` — see `GET /api/purchases?danglingSeller=1` above), does
**not** stay open the way the `GET` above does — unlike a read, a refund
claws back real higgles from a builder's balance, so it falls back to
requiring an admin session instead (`401`/`403`), never no check at all.
Marks a
purchase refunded and
deducts exactly `builderShareCents` (not the
full sale total — that was never the builder's money) from
`builders.higgles_balance_cents`. **No floor** — this can and deliberately
does push a builder's balance negative, matching the spec's own "potentially
creating a negative balance to settle." `404` if the purchase doesn't
exist, `400` if it's already been refunded, `400` if the product's seller
has opted into "no returns" (`metadata.noReturns === true`, docs/SPEC.md
§5's "No-returns-policy respected as seller-set default" — absent/false is
the spec's own default of accepting returns).

#### Real-money refunds (#348)

A purchase with a `paymentIntentId` (see "Real-money checkout" above —
#453) went through Stripe, not just the dev-mode simulation, so refunding
it needs to actually reverse the Stripe charge, not just flag the local
row. Alongside the higgle-commission clawback above, this issues a Stripe
refund against the original PaymentIntent with `reverse_transfer: true`
(pulls the seller's share back out of their connected account's balance —
the real-money mirror of clawing back the builder's higgle share) and
`refund_application_fee: true` (reverses higglehaven's own cut too,
proportional to the same capped amount below). `503` if
`STRIPE_SECRET_KEY` isn't configured. If Stripe's refund call fails for
any reason, the purchase is left exactly as it was before this
request — not marked refunded, builder's higgle balance untouched — so a
failed real-money reversal never looks like a successful refund and stays
retryable; only once Stripe confirms the refund does the higgle clawback
above happen at all.

**Refund policy — 99%, not 100% (#651).** The buyer only ever gets back
`REFUND_PAYOUT_RATE` (0.99) of the purchase's original total, never a full
reversal — passed explicitly as Stripe's own `amount` param on the refund
call. This closes a real fraud triangle the owner identified: since a
refund's higgle clawback above has no floor and can't be blocked (a
shopper must never be denied a refund just because a builder already
redeemed their commission for real cash — "higglehaven will have to bear
the financial burden of the negative balance"), a full 100% refund would
let someone buy a fake sale from their own alt-account listing, redeem the
builder commission for real Stripe cash, then refund the full price back —
netting the cashed-out commission for free, repeatable at any capital
level. `builderShareCents` is deterministically exactly 1% of the sale
total at this codebase's actual commission math (`PURCHASE_COMMISSION_RATE`
2%, split 50/50 — the 0.5% builder floor never binds at that rate), so a
99% refund exactly zeroes out that triangle's profit rather than leaving
it partially exploitable. A refund-policy page should tell buyers this
plainly before they buy, per the owner's own direction.

A purchase's `builderId` can itself be null (migrations/0062 — the host
builder's account was later deleted; `SET NULL`, not `CASCADE`, keeps the
purchase record itself alive, matching this table's "permanent historical
receipt" design). In that case the balance clawback and the refund
notification are both skipped (nothing to credit back, and no account
left to notify) — the purchase is still marked refunded.

**Deliberately does not touch `higgles_earnings_events`** (migrations/0050)
or land cap — that ledger exists only to feed land cap's trailing-earnings
formula, and land cap's own ratchet ("once increased, never decreases")
means a refund shouldn't claw back cap growth it already produced, only the
higgles balance itself.

**Refunding is seller-initiated, not shopper self-service** — the Seller
modal's own per-product "Sales" panel (mirroring "Reviews" above,
`renderSales` in `src/main.js`) lists every purchase of that product via
`GET /api/purchases?templateId=...`, each with a "Refund" button unless
already refunded. This stands in for a real customer-service-initiated
refund (docs/SPEC.md §6's no-personal-support-contact policy) rather than
letting a shopper refund their own purchase directly — this dev-mode
identity system gives shoppers no account to authenticate a "my purchases"
view against in the first place (the same gap that makes §5's "Review
incentives" — a bonus credited to the *reviewer* — not yet buildable here
either).

A seller opts a product out of returns via its own row's "Edit Returns
Policy" panel (a single `metadata.noReturns` boolean, same
platform-controlled-key simplicity as digital goods' disclaimer) —
`.seller-no-returns-toggle`/`.seller-no-returns-panel` in `src/main.js`.

`worker/commerce.test.js`'s "Simulated purchases" describe block covers the
refund 404/already-refunded/no-returns 400s, the exact clawback amount, the
negative-balance case, the `templateId` listing filter, and — for a
seller-less purchase specifically — that refunding it is rejected with no
session or a non-admin session and only succeeds with one.
`e2e/purchase-refunds.test.mjs` covers the Sales panel's refund button and
the Edit Returns Policy panel through the real UI — the no-returns
*rejection* path isn't covered there for the same reason prohibited-content
rejection isn't in `e2e/digital-goods.test.mjs`: a real 400 trips the
shared `errors.length === 0` check.

#### Frontend-only refund policy disclosure (#659)

The 99%-not-100% policy above was real from #651 onward, but nothing told
a shopper about it before they bought — per the owner's own Control Room
direction, this closes that gap with a plain-language disclosure, entirely
client-side (no new route, no schema change).

A "Return Policy" button inside the product card's "More" petal
(`#product-card-return-policy-btn`, `handleShopReturnPolicyClick`)
shares that same tap-gated `shopTappedProduct` visibility state as
the card's own "Buy" button (see "Shop-side: seeing a
price" above) — both toggle together off one shared `canBuy` boolean in
`updateReviewFade()`, so the button only ever appears once a shopper has
actually tapped a buyable product. Clicking it opens `#refund-policy-modal`
(same modal-with-a-close-button idiom as every other Shop-mode modal in
this file), which states the 99% rate plainly and explains why
(higglehaven's own commission share, clawed back on refund, isn't
returned). The buy confirmation dialog itself also gets a one-line
reminder pointing at this same policy, so a shopper sees it again right
before committing to a purchase, not just if they happen to tap the
button first.

`productInfoText` (see "Shop-side: seeing a price" above) also appends a
plain `"(no returns)"` suffix when `metadata.noReturns` is set, so a
no-returns product's own preview-modal info line discloses that up front
too, independent of the general 99%-refund modal.

**Testing note.** Verified manually via Playwright against the running
dev server, for the same reason the product card's own tap-to-show
behavior is (see "Testing note" above): this suite has no real 3D
camera/raycast simulation to drive the tap-gating honestly. Confirmed
`#product-card-return-policy-btn` and `#refund-policy-modal` both
start hidden, that programmatically invoking the button's click handler
(standing in for the real tap) opens the modal showing the "Refund Policy"
heading and its 99%-mentioning copy, that the close button hides it
again, and that no console/page errors occurred anywhere in the flow. The
verification script itself was a temporary scratch file, deleted before
committing.

### Disputes (#2020)

docs/SPEC.md §5's "Fraud/dispute defense" bullet: "Low-value disputes from
established accounts: auto-resolved in buyer's favor. Higher-value/new-
account disputes: require actual evidence." Before this, no buyer-facing
dispute/refund-request endpoint existed at all — every refund path above
is seller- or admin-initiated (see "Refunding is seller-initiated, not
shopper self-service" above); a shopper had no way to raise one themselves.

`POST /api/purchases/:purchaseId/dispute` requires a session, and requires
that session to be the purchase's buyer (`400` otherwise — "Only the buyer of
this purchase can dispute it"), the same real-buyer-session gate
`POST .../feedback` uses (#1123). "Is the buyer" is decided on the account
since #3214: the session's `user_id` against `purchases.buyer_user_id`
(migration 0194), so a buyer who has reset their builder profile
(`buyer_builder_id` goes NULL) can still dispute; a purchase with no
`buyer_user_id` (recorded before that column, with its builder already gone
or never resolvable) falls back to the old `buyer_builder_id` match, and one
with neither has no buyer who can act. The "established buyer" count of
earlier completed/refunded purchases uses the same account-or-builder match. `404` if the
purchase doesn't exist, `400` if already refunded, `409` if already paid
out (same "contact support for manual reconciliation" case `.../refund`
itself rejects).

**Eligibility, evaluated entirely server-side — never a free-text claim:**
- **Low-value**: `totalCents <= 2000` ($20 — the owner's own range was
  "$15-25, exact value at implementer's discretion").
- **Established buyer**: at least one *other* purchase by this same
  `buyerBuilderId` that isn't refunded, **and** zero purchases by this
  buyer that are refunded. There's no buyer-side strike/flag column in
  this schema (unlike `sellers.strike_count`, migrations/0131, which is
  seller-only) — refund/dispute history on `purchases.refundedAt` is the
  only queryable signal for "has this buyer had a dispute before," so
  that's what "established" actually checks.

Both conditions must hold, **and** the product's own seller must not have
opted into "no returns" (`metadata.noReturns`) — the same guard `.../refund`
enforces; auto-resolving in the buyer's favor is a faster path to the same
outcome a seller-initiated refund would reach, not a bypass of that
seller's own policy choice. When all of that holds, this performs the
exact same reversal `POST .../refund` does (the atomic `refundedAt` guard,
the real Stripe reversal at the same 99% `REFUND_PAYOUT_RATE` for a
real-money purchase, the higgle-commission clawback, the avatar/animation-
ownership revocation) with no seller or admin action required, and logs an
`admin_action_log` entry (`dispute_auto_resolved`, `adminUserId: null` —
the established convention for a system/automated action with no human in
the loop, same as the video-generation stale-reservation sweep) instead of
the seller/admin-override log `.../refund` writes.

Response shape is `{ autoResolved: boolean, purchase }` either way.
**`autoResolved: false` is not an error** — a new/flagged buyer or a
higher-value claim falls through to today's unchanged manual handling (no
automated path exists for that case yet; this never fabricates a "pending
review" state nothing else in this app reads). The purchase itself is left
exactly as it was in that case.

`worker/purchase-disputes.test.js` covers: auth required, buyer-ownership
enforcement, 404/already-refunded/already-paid-out, the established+
low-value auto-resolve path (refund, clawback, admin-log entry), a new
buyer's first-ever purchase (not established, no prior purchase to count),
a buyer with refund history (not established), a high-value purchase from
an established buyer (no auto-resolve), and the no-returns override.

### Product flags (#2017, sub-issue of #1212)

A shopper-facing "flag this listing" mechanism for counterfeit/policy
violations, zero-cost/consequence-free for the flagger — a single flag
never auto-hides a listing on its own; it queues into an admin review
queue while the listing stays live.

```
POST /api/catalog/:templateId/flags
{ "reason": "Looks like a counterfeit of another seller's design" }   // optional, ≤280 chars
```

Requires a session (builder). Rate-limited to 20 calls per 15 minutes,
bucketed by the flagging builder's own id (see "Rate limiting" above).
`migrations/0131`'s `UNIQUE(template_id, flagger_builder_id)` is what
makes the auto-hide threshold below actually count *distinct* flaggers —
a second flag from the same builder against the same listing hits that
constraint and surfaces as a plain `409`, not a second vote.

```json
{ "flagId": "product-flag-..." }
```

**#3087:** the response carries only the flag id. It deliberately omits the
raw pending count, the signal-adjusted `pendingWeight` and whether this flag
tipped the auto-hide: any of them would let a flagger read their own
anti-abuse weighting and probe the IP/device dedup. Admins see the numbers
via `GET /api/product-flags` below.

Once a listing's distinct pending flags reach 3, it's auto-hidden:
`catalog_templates.flagged_hidden_at` is set, which blocks any *new*
purchase of it (`POST /api/instances/:instanceId/purchase`'s own guard)
pending admin review, and the seller is notified. Auto-hide deliberately
does **not** remove the listing from `GET /api/catalog`'s list/detail
responses or Build mode's own "Add Item" picker — same reasoning
`isTestModel` already documents above for why hiding a row there breaks
ordinary (non-admin) placement for everyone, not just the flagged seller.

```
POST /api/catalog/:templateId/flags/resolve
{ "action": "approve" }   // or "reject"
```

Admin-only. Resolves every still-pending flag on this *listing* at once
(one decision per listing, not one per flag) and writes an
`admin_action_log` entry. `approve` permanently sets `flagged_hidden_at`
(if auto-hide hadn't already), increments the listing's seller's
`sellers.strike_count`, and notifies the seller; `reject` clears
`flagged_hidden_at` if auto-hide had fired, restoring purchasability.
Rate-limited the same as the flag-create endpoint above, bucketed by the
acting admin's own user id instead.

```
GET /api/product-flags
```

Admin-only. Lists every listing with at least one pending flag, newest-
flagged first (capped at 200):

```json
{
  "listings": [
    {
      "templateId": "...",
      "templateName": "...",
      "sellerId": "...",
      "pendingCount": 2,
      "pendingWeight": 1.5,
      "firstFlaggedAt": "...",
      "lastFlaggedAt": "...",
      "reasons": ["Looks like a counterfeit"]
    }
  ]
}
```

`reasons` (#4708) is up to five of the most recent non-empty reasons flaggers typed (each at most 280 characters), so an
admin reads why before approving; empty when none was given.

`worker/product-flags.test.js` covers both endpoints: auth/admin
requirements, the duplicate-flagger `409`, the auto-hide threshold firing
(and not firing early), the purchase-blocking effect once hidden, the
approve/reject outcomes (including the strike-count increment and the
un-hide on reject), and the admin-only list endpoint.

### Refund buyers on an approved counterfeit flag (#4376)

Approving a flag hides the listing and strikes the seller and refunds no one (owner decision, 2026-11-26, option A).
Refunding the people who already bought it is a separate admin action.

```
GET  /api/product-flags/:templateId/refund-buyers   -> { refundBuyers: { templateId, productName, refundCount, refundCents, orderTotalCents, platformCount, platformRefundCents, platformOrderTotalCents, notRefundableCount, notRefundableCents } }
POST /api/product-flags/:templateId/refund-buyers   { line?: "seller"|"platform", expectedCount, expectedRefundCents } -> { refunded, refundedCents, failed, firstError, refundBuyers }
```

- `409` until a flag on the listing is approved. GET takes a full admin or a look-only admin; POST a full admin only.
- `refundCount` and `refundCents` are the orders not yet refunded and not yet paid out, and what goes back to the buyers
  (99% of each order, `REFUND_PAYOUT_RATE`): the first line. `platform*` (#4422, owner chose B, 2026-11-27) is the second
  line: orders whose seller was already paid out (a reversal would pull money that backs other sales), what higglehaven
  would refund from its own balance and the total paid. `notRefundable*` counts the orders neither line touches: the
  order was partly refunded already (a full refund on top would exceed the charge). They are listed so nobody is told
  they were refunded when they were not.
- POST refunds only if `expectedCount` and `expectedRefundCents` still match what a GET would say for the line named
  (`line` defaults to `seller`; `platform` is confirmed separately, with `platformCount` and `platformRefundCents`); otherwise `409` and nothing moves. Each refund is the existing refund path (same Stripe
  idempotency key, commission clawback and buyer notice, which says why), so pressing again never refunds anyone twice.
  A call does at most 8 orders and returns what is left in `refundBuyers`; the page presses again until it is 0.
- `GET /api/product-flags?status=approved` (full admin) lists approved flags whose listing still has orders this action can refund (`templateId`, `templateName`, `sellerId`, `flagCount`, `resolvedAt`, `openOrders`); a listing leaves it once none is left.
- The platform line refunds each order from higglehaven's own Stripe balance (a refund with no `reverse_transfer`, its own
  idempotency key `refund-platform:<purchaseId>`), sets `refunded_at` and `purchases.platform_refund_cents` together,
  claws back the host builder's commission like any refund, and leaves the seller's earnings as paid (the seller is not
  told they were reduced, and the 1099-K gross still counts the order). It stops at the first refusal from Stripe (for
  example not enough balance) and returns it in `firstError`; nothing is half-refunded and pressing again carries on.
  Recovering the money from the seller's later payouts (option C) is not built.
- One `counterfeit_refund_buyers` row per call in the admin action log; the platform line writes `counterfeit_refund_platform`
  with `platformFundedCents`, so what higglehaven covered can be totalled.

### Refund open orders on a suspended seller (#4823)

A seller under an unlifted suspension cannot ship (every seller route answers `403`), so a buyer's paid, unshipped,
physical order stands still. Refunding them is the same shape as "Refund buyers" above ("Money that goes back to people
after a wrong is sent by the owner's own tap", #4376; the platform line, #4422) and shares its batch of refunds
(`refundPurchaseBatch` in `worker/lib/counterfeit-refunds.js`).

```
GET  /api/suspensions/:userId/refund-open-orders   -> { refundOpenOrders: { userId, sellerName, refundCount, refundCents, orderTotalCents, platformCount, platformRefundCents, platformOrderTotalCents, notRefundableCount, notRefundableCents } }
POST /api/suspensions/:userId/refund-open-orders   { line?: "seller"|"platform", expectedCount, expectedRefundCents } -> { refunded, refundedCents, failed, firstError, refundOpenOrders }
```

- `GET /api/suspensions/refund-open-orders` (a full admin or a look-only admin) lists the suspended sellers that have at
  least one such order: `{ sellers: [{ userId, sellerName, openOrders, suspendedAt }] }`, oldest suspension first, no
  amounts (those come from the per-seller GET). The dashboard's Trust & safety tab lists them under "Suspended sellers:
  refund open orders" and opens the same confirmation dialog as Refund buyers (`e2e/admin-refund-open-orders.test.mjs`).
- `:userId` is the suspended seller's account. `404` if it has no seller profile; `409` unless the account has an
  active (not lifted, not escalated) suspension. GET takes a full admin or a look-only admin; POST a full admin only.
- An open order is a paid (`total_cents > 0`), unshipped, unrefunded, physical order of that seller with no delivery
  confirmed. Digital goods and shipped or refunded orders are never listed. Two lines, each confirmed on its own: the orders
  the seller's money still backs (refunded at 99%, the seller's transfer reversed), and `platform*`, the orders whose seller
  was already paid out (refunded from higglehaven's own balance, the seller's earnings left as paid). An order already
  partly refunded is left alone and counted in `notRefundable*`.
- POST refunds only if `expectedCount` and `expectedRefundCents` still match what a GET would say for the line named,
  otherwise `409` and nothing moves; at most 8 orders a call (press again until `remaining` is 0). Each buyer is told
  "It was refunded because the seller could not ship it." through the existing refund notice; no one is refunded twice.
- Admin log: `suspended_seller_refund_orders` (and `suspended_seller_refund_platform` with `platformFundedCents`).
  `worker/suspended-seller-refund-orders.test.js` owns the contract.

### The 3% commission in three shares, behind `PAYMENT_CHOICE_ENABLED` (#5139, leaf 1 of #5126)

`worker/lib/purchase-creation.js` prices every order, quote, card charge and cart line through `computePurchaseAmounts(..., commission)`,
and every caller passes `commissionRatesFor(env)`. While `PAYMENT_CHOICE_ENABLED` is anything but the string `"true"` (the default),
the rates are the live ones: commission 2%, half to the builder. With it on, the commission is 3%: 1% to the builder (still paid as
higgles), 1% to higglehaven and 1% for the bank that moves the money, so `builderShareCents` is a third of `commissionCents`,
`platformShareCents` is the other two thirds (of which 1% of the sale pays the bank) and the seller keeps 97%. The refund of 99% does not
change: it is 1 minus the builder's 1%. The switch is the owner's yes; nothing sets it.

**One price, with a discount for paying by bank (#5139; the design and its table are on the issue).** `shared/payment-price.js` holds the
arithmetic: the card companies' charge on a payment is `cardChargeCents(cardTotal)` = 2.9% rounded to the nearest cent plus 30 cents,
worked out once on the whole payment and split over a cart's lines by `splitCardCharge` (in proportion, largest remainder, ties by the
line's key); paying by bank is offered when the bank total is at least 50 cents (`bankPaymentAvailable`). `computePurchaseAmounts` takes a
sixth argument, the way of paying from `paymentChoiceFor(env, method, cardChargeCents)`, which is `null` while the switch is off (every
figure is then today's). With it, the result also carries:

| Field | Meaning |
|---|---|
| `listedCents` | the price in the world for the line, shipping included: what a card pays |
| `totalCents` | that price net of the card companies' charge: what a bank pays, and what the commission and every share are taken on |
| `cardChargeCents` | the charge a card payment carries on top of `totalCents` (0 for a bank payment); it passes through to the card companies and no share is taken on it |
| `bankDiscountCents` | what a bank payment did not pay (0 for a card payment) |
| `chargeCents` | what the shopper is charged: `totalCents + cardChargeCents` |
| `applicationFeeCents` | `commissionCents + cardChargeCents`: what the platform keeps of the charge |
| `sellerReceivesCents` | `totalCents - commissionCents`, the same whichever way the shopper pays |
| `paymentMethod` | `card` or `bank` |

**Where it is stored (migration 0273).** `purchases`, and `basket_order_lines` and `basket_orders` for a cart, carry `payment_method`
(`card` or `bank`, default `card`), `card_charge_cents` and `bank_discount_cents` (default 0), beside `total_cents` the way `tax_cents`
will sit. `total_cents` stays the price the shares are taken on, so the seller receives `total_cents - commission_cents` as before; the
shopper was charged `total_cents + card_charge_cents`; the price in the world was `total_cents + card_charge_cents +
bank_discount_cents`. A purchase object carries `paymentMethod`, `cardChargeCents`, `bankDiscountCents` and `chargedCents`.

**The card side of a one-product checkout.** With the switch on, `createPurchaseCheckout` prices a card payment
(`paymentChoiceFor(env, 'card')`): the PaymentIntent's `amount` is the price in the world, `application_fee_amount` is
`applicationFeeCents` (the commission plus the card charge), and the metadata locks in `paymentMethod`, `cardChargeCents` and
`bankDiscountCents`, which finalize reads back and both purchase writers store. With the switch off none of the three is sent and the
request to Stripe is what it always was; a payment started before the switch went on finishes as it was quoted
(`worker/payment-choice-checkout.test.js`).

**The card side of a cart.** `POST /api/basket/checkout` with the switch on works the card companies' charge out once on the cart's card
total (the sum of the prices shown) and splits it over the lines (`splitCardCharge`, ties by `instance_id`); each line's shares are taken
on its price net of its part. `basket_orders.total_cents` is what the order's one payment charges (the lines' `total_cents`, their tax
and their card charge: the sum of the prices shown, plus tax), which is the PaymentIntent's `amount`, the `totalCents` the response gives
the payment sheet and what finalize checks the payment against; the order's `card_charge_cents` records the part of it that is the card
charge. A line's own `total_cents` stays the price its shares are taken on. Each seller's Transfer is
`total_cents - commission_cents` of their lines, as before, so the platform is left with the commissions and the card charge. A retry is
handed its pending payment only if the lines carry the same card charge. A line refunded whole because its seller was stopped returns
`total_cents + card_charge_cents`: everything the buyer paid for it. The receipt email shows what was paid for each line and their sum
(`worker/payment-choice-cart.test.js`).

**A refund of a card payment priced this way.** `finalizeRefundReversal` refunds a one-product purchase whose `card_charge_cents` is
above 0 in two explicit steps, as a cart line always was: `POST refunds` for 99% of `total_cents` with no `reverse_transfer` and no
`refund_application_fee` (both are proportional to the whole charge, which now holds the card charge), then a reversal of the seller's
part (`total_cents - commission_cents`) on the destination charge's own transfer, read first from the PaymentIntent
(`latest_charge.transfer`); if it cannot be read nothing is sent and the answer is `503`. The card companies keep their charge on a
refund, so it is not returned, and the buyer's notice says so with the figure. A purchase with no card charge (every one made with the
switch off) is refunded by the one proportional call, as before (`worker/payment-choice-refund.test.js`).

**A refund made in Stripe's dashboard, or a dispute, on such a charge** (`worker/lib/stripe.js`). Stripe reports `amount_refunded`
against the whole charge, while `refunded_amount_cents` and everything that reads it are in terms of `total_cents`. A partial refund is
recorded in proportion (`priceTermsOfChargeRefund`: the refunded amount times `total_cents` over the price, card charge and tax the
charge held), never more than the price; the buyer's notice names what really went back to them, from the event's own
`previous_attributes.amount_refunded` when it carries one. A whole refund or a dispute records the price as fully refunded, as before,
and tells the buyer the whole charge came back. A charge that holds only the price is handled exactly as before
(`worker/payment-choice-webhook.test.js`). The platform-covered counterfeit refund (`finalizePlatformRefund`) is a plain refund of 99%
of the price with no reversal, so it already fits; its buyer is told the card charge is not returned.

**What the order views show.** `GET /api/purchases/mine` gives each purchase `chargedCents` (what the buyer paid: `totalCents` plus a card
payment's card charge), `paymentMethod`, `cardChargeCents` and `bankDiscountCents`; My purchases totals an order from `chargedCents`. Each
purchase also carries `taxCents` (#5564): the sales tax the order was charged on top of `chargedCents`, 0 for every order made with sales tax off
or outside Washington; a row and a cart order's head line name it beside the price ("$19.99 + $2.11 Washington sales tax"). The rate and the
state's location code are not sent.
The seller's sale row shows the amount paid and how much of it was the card companies' charge, "You keep" is still worked out from the
price, and the Refund confirmation names the price the 99% is taken on and says the charge is not returned. The builder's "sold"
notice names the amount paid. An order with no card charge reads exactly as before.

**Paying by bank, one product, server side (#5140, slice 1; migration 0275).** The way of paying is chosen before a payment exists,
because a card and a bank payment charge different amounts.

```
POST /api/instances/:id/pay-ways  { quantity?, shippingAddress?, taxZip? }
  -> { card: { totalCents, taxCents }, bank: { offered, totalCents, savingCents, taxCents }, shippingCents }
POST /api/instances/:id/purchase  { ..., paymentMethod?: 'card' | 'bank' }
  -> { requiresPayment, clientSecret, paymentIntentId, publishableKey, chargeCents, shippingCents, taxCents, paymentMethod, bankDiscountCents }
```

- `pay-ways` takes the body the purchase takes and prices it by the same functions; it creates nothing. `404` while the payment switch is
  off (and for an order that is not a card payment at all). `bank.savingCents` is what paying by bank takes off the price: exactly what
  the card companies charge on it. `bank.offered` is false when the bank total is under 50 cents, and (#5141) for an account whose
  bank returned an earlier payment that is not settled (see "Bank payment off after a returned payment" below). The seller's account plays no
  part: the payment is charged on the platform's own Stripe account with no `on_behalf_of`, so the platform is the merchant of record
  and Stripe's ACH capability is needed there only (read from Stripe's documentation, not yet checked in test mode; if it is wrong,
  Stripe refuses to create the payment and the buyer reads `payment_not_started`, with nothing charged). The column a per-seller rule
  once read (`sellers.bank_payments_status`, migration 0275) was dropped by migration 0282.
- With the switch on, `GET /api/instances/:id/purchase-quote` adds `choosesHowToPay: true` for a purchase that takes a payment, and
  `GET /api/basket/quote` adds it for the cart; the page asks `pay-ways` only then, so with the switch off neither answer changes and
  `pay-ways` is never asked.
- **The sheet** (`src/shop/productCheckout.js`, one sheet for one product and the cart). When `pay-ways` says `bank.offered`, it opens on
  the price and two rows, "Pay by card" and the bank line with its total and saving (`shared/payment-copy.js`); the payment is made for
  the way chosen. A card is the card form, as before. A bank payment asks for the name on the account, opens Stripe's own window for
  the bank account (`collectBankAccountForPayment`: the details never pass through the Worker; the name and the account's email go to
  Stripe as billing details), then shows the bank, the authorization in Stripe's recommended words naming Runbot LLC, and "Agree and
  pay $X" (`confirmUsBankAccountPayment`). On `processing` it calls finalize (which answers `202`) without depending on it and
  closes on "Your bank payment is on its way"; when two small deposits must be confirmed first it closes on a notice saying so and
  calls nothing. What each Stripe.js answer means is `src/shop/checkoutBankAttempt.js`.
- `paymentMethod` on the purchase: nothing or `card` is a card payment, as before. `bank` is refused with `400 { code: 'bank_not_offered' }`
  before anything is priced or sent to Stripe unless the switch is on and `bank.offered` would be true. A bank payment is created with
  `payment_method_types[0]=us_bank_account`, Stripe's default verification (`automatic`: instant where the bank supports it, micro-deposits
  otherwise) and the bank total; its application fee is the commission (plus any tax), so the seller's transfer is what a card sale sends
  them. It has its own idempotency key (the card key plus `:bank`). The page collects the bank account with Stripe.js; the details never
  pass through the Worker. `paymentMethod` and `bankDiscountCents` are in the answer only with the switch on.
- Tests: `worker/payment-choice-bank.test.js`.

**A bank payment while it settles (#5140, slice 2; migration 0277, `worker/lib/bank-payments.js`).** A bank payment is `processing` for
up to four business days, and for one product no order row exists until the payment is finalized. `bank_payments` holds one row per bank
PaymentIntent (`processing`, `succeeded` or `failed`; the buyer's account, the product's name, the quantity, the amount, and
`status_event_at`, the Stripe event's `created` of the newest event applied). Nothing is delivered and nobody is paid until the payment
succeeds; delivering a digital product earlier is #5141's.

```
POST /api/purchases/finalize { paymentIntentId }
  -> 202 { processing: true, bankPayment: { amountCents, usableNow } }     a bank payment of ours that Stripe says is processing
GET  /api/purchases/mine
  -> { purchases, nextCursor, bankPayments: [{ productName, productCount, quantity, amountCents, startedAt, usableNow }] }
```

- The bank PaymentIntent's metadata also carries `buyerUserId` (the paying account), so a payment that waits for days with no order row
  is listed for, and its ending told to, the right person. A card payment's metadata is unchanged.
- Finalize: a bank payment that is `processing` is recorded as on its way and answered `202` instead of the `payment_processing` error (a
  card payment that is `processing` is refused as before). When the payment has succeeded the usual finalize runs and the row is marked
  `succeeded`.
- `bankPayments` is on the first page only (no `cursor`), newest first, at most 20, read in the same D1 round trip as the orders. It lists
  the account's `processing` rows whose order does not exist yet, so a lost status write cannot show a paid order as still on its way. No
  payment id and nothing of the bank account is in it. My purchases draws each above the orders with "Paying by bank" and the amount
  (`shared/payment-copy.js`).
- Webhooks (`POST /api/auth/stripe-webhook`): `payment_intent.processing` records the payment as on its way; `payment_intent.payment_failed`
  marks it `failed`, makes no order, and tells the buyer they were not charged; `payment_intent.succeeded` finalizes as for a card and
  marks it `succeeded`, telling the buyer it arrived. Only a PaymentIntent whose metadata says `paymentMethod: 'bank'` with our
  `instanceId` and `templateId` is touched: a declined card's `payment_failed` is ignored as before. A status moves only forwards:
  `succeeded` is final, an event that is not newer than the newest one applied is skipped (on a tie in the same second `failed` wins over
  `processing`), a repeat changes nothing. The buyer is told by whichever call ends the payment (`failed` or `succeeded`), whatever the
  row said before, so a failure is told even when the payment was never recorded as on its way, and a retry that succeeds after a failure
  is told too; a redelivery changes nothing and so tells nobody twice. The Stripe webhook endpoint has to be sent
  `payment_intent.processing` and `payment_intent.payment_failed` as well as the events it has now (a step in the Stripe dashboard, for
  the switch's card).
- Tests: `worker/payment-choice-bank-waiting.test.js`.

**Paying a cart by bank (#5140, slice 3).** A cart is one payment, so the card companies' charge is worked out once on the cart's card
total and paying by bank takes exactly that off, split over the lines (`bank_discount_cents` on each line and on the order). Every line's
price, commission and seller transfer are the same as by card.

```
POST /api/basket/pay-ways  { shippingAddress?, expected?, taxZip? }
  -> { card: { totalCents, taxCents }, bank: { offered, totalCents, savingCents, taxCents }, shippingCents }
POST /api/basket/checkout  { ..., paymentMethod?: 'card' | 'bank' }
  -> { requiresPayment, basketOrderId, totalCents, shippingCents, taxCents, clientSecret, paymentIntentId, publishableKey, paymentMethod, bankDiscountCents }
```

- `pay-ways` takes the body the checkout takes, prices the cart with the checkout's own function both ways and creates nothing. `404`
  while the payment switch or cart checkout is off. It refuses a cart the checkout would refuse (a line that cannot be bought, an address
  that is missing), with the checkout's own answer. It has its own rate limit, so looking does not use up paying's.
- `bank.offered` is false when the bank total is under 50 cents or after a returned payment that is not settled, as for one product: a cart is one payment on the platform's own
  account and a transfer to each seller, so no seller's account needs Stripe's ACH capability.
- `paymentMethod: 'bank'` on the checkout is refused with `400 { code: 'bank_not_offered' }`, before any order or payment is made, unless
  the switch is on and `bank.offered` would be true. The PaymentIntent is for the bank total, with `payment_method_types[0]=us_bank_account`
  and Stripe's default verification, and its metadata carries `paymentMethod: 'bank'` and `buyerUserId` beside `basketOrderId`. The order
  stores `payment_method = 'bank'` and the discount. A retry is handed the payment it started only if it asks for the same way of paying.
  `paymentMethod` and `bankDiscountCents` are in the answer only with the switch on.
- While it settles the cart's one payment waits in `bank_payments` like one product's (`basket_order_id` set, `product_name` the first
  line's, `product_count` the number of lines), read from the order the payment belongs to; a payment that names an order it is not the
  payment of records nothing. No line is recorded and no seller is transferred to until it succeeds. The order's products leave the
  cart when its payment is first recorded as on its way, so they cannot be paid for twice in the days it settles; a payment that then
  fails puts back what it took (never over a line the shopper has added again since), leaves the order `pending`, and its notice says the
  products are in the cart. A failure that was never recorded as on its way took nothing out and puts nothing back.
- The sweep of unpaid cart orders (`worker/lib/basket-sweeps.js`) leaves a bank order for eleven days where a card order is cancelled
  after one, because a bank account confirmed by two small deposits takes days and Stripe allows ten; a payment that is `processing` is
  never cancelled. A bank order the sweep finishes (a success that was never delivered) closes its waiting row and tells the buyer.
- **Nothing in a cart is paid for twice.** Before a cart checkout makes or hands back a payment, the buyer's earlier unpaid bank orders
  holding any of the same products (inside the eleven days) are read at Stripe, because our records can be behind it. One that is
  `processing` and news to our records, or `succeeded`, brings them up to date (the waiting row and the cart, or the orders themselves)
  and the checkout is refused with `409 { code: 'bank_payment_exists' }`; one already recorded as on its way refuses nothing. One already cancelled at Stripe has its order closed. Any other (a bank account
  being confirmed by two small deposits, a payment nobody confirmed, a failed debit waiting for another try: each keeps a live client
  secret while its order is kept, so a sheet left open elsewhere could still confirm it) is cancelled at Stripe and its order closed,
  unless it is the very payment being handed back (the same lines, by bank, which is matched for the eleven days where a card order is
  matched for fifteen minutes). If Stripe refuses the cancel the payment is read once more and judged again; a second refusal, or any
  failure to reach Stripe, refuses the checkout with `payment_not_started` (never "already paid" unless it is). With no earlier bank
  order this is one indexed read. Not covered, and not new: an earlier unpaid card order for the same products (kept a day) is not
  looked at, so a card sheet left open elsewhere can still be paid beside a new payment, as it always could.
- When a cart's bank payment succeeds, only a payment never recorded as on its way (or last recorded as failed) still has its products
  taken out of the cart; one recorded as on its way took them out then, so a product the shopper has put back since is kept.
- `pay-ways` prices the cart twice with one tax memo, so the state's rate is looked up once per distinct address in the request.
- Tests: `worker/payment-choice-bank-cart.test.js`.

**The sweep of bank payments left on their way (#5140; `worker/lib/bank-payment-sweeps.js`, on the ten-minute cron).** A bank payment ends
days after the shopper has left, and only a webhook says how. A `bank_payments` row that has been `processing` with no change for six
hours is read at Stripe, at most 25 a run, oldest first: `succeeded` makes the order through the usual finalize (one product or a cart)
and tells the buyer; still `processing` is left and not asked about again for six hours; anything else is recorded as `failed` (a cart's
products go back in the cart, the buyer is told they were not charged), dated one second before the run began so that a retry of the
debit that starts after the read is still applied when its own event arrives. A payment that cannot be read stays as it was and goes to
the back of the queue (one that Stripe never returns again would be asked about every six hours for good; Stripe does not delete
payments, so this is noted and not handled). Every step is the webhook's own function, so a webhook arriving at the same moment changes nothing twice. Tests: in
`worker/payment-choice-bank-waiting.test.js` and `worker/payment-choice-bank-cart.test.js`.

**One product is not paid for twice either (#5140; migration 0280, `worker/lib/bank-payment-guard.js`).** A cart's bank payment has its
order row from the moment it is made; one product's had nothing until `processing`. So `bank_payments` has two more states and one more
columns: `started` (a one-product bank payment, recorded when it is made; never listed in My purchases), `cancelled` (cancelled at Stripe
by us; final, like `succeeded`), and `instance_id` and `template_id` (the placed product and the product, NULL for a cart's payment). The table is rebuilt by the migration,
since SQLite cannot widen a CHECK in place.

- `POST /api/instances/:id/purchase`, by card or by bank, first brings each of this buyer's `started` bank payments for the same product
  to an end, by the rules the cart uses (one function, `settleEarlierBankPayment`): on its way at Stripe and news to our records, it is
  recorded and the purchase refused with `409 bank_payment_exists`; arrived, its order is made and the purchase refused; still to be
  finished, it is handed back if this purchase is the same one (by bank, the same quantity, amount and address: the answer carries that
  payment's `clientSecret` and `paymentIntentId`) and cancelled at Stripe otherwise, its row becoming `cancelled`. A refused cancel is
  read once more; a second refusal or an unreadable payment answers `payment_not_started`.
- A bank payment that our records already show as on its way is listed in My purchases, so buying the same thing again is the shopper's
  choice and is not refused, for one product and for a cart alike. (The cart's check as first merged refused in that case too.)
- **Except a product a buyer owns only once** (an avatar, an animation): while this buyer has a bank payment on its way for it, a second
  purchase is refused with `409 bank_payment_exists`, by card or by bank, alone or in a cart, and wherever that product is placed. The
  ownership check (`already_owned`) cannot see the first payment, because nothing is owned until it arrives. It lifts by itself when
  the payment arrives (then `already_owned` answers) or fails. (#5141: when the product was handed over early, see "An avatar or
  animation while its bank payment is on its way" below, it is owned from the start and `already_owned` answers at once.)
- The check is one function for both flows (`settleEarlierBankPaymentsFor`), and each looks at the other's payments: a cart checkout
  brings to an end an unfinished one-product bank payment for a product in the cart, and a one-product purchase an unfinished cart
  order that holds the product (never handed back across the two; cancelled). An avatar or an animation is matched as the product,
  anything else as the placed product.
- If the `started` row cannot be written, the new payment is cancelled at Stripe and the purchase refused, so no bank payment exists
  that a later purchase could not find.
- A `started` row moves on whatever is heard first (the finalize call, a webhook, the sweep). A `cancelled` row never moves.
- The sweep also reads `started` rows, once they have been quiet for a day: arrived makes the order, on its way lists it, cancelled at
  Stripe is recorded, and one still unfinished after the eleven days a bank payment is kept is cancelled at Stripe and recorded as
  `cancelled`. Nobody is told of a cancellation: nothing was on its way. Its answer counts `{ arrived, failed, waiting, cancelled }`.
- With no bank payment of the buyer's (always, while the payment switch has never been on) a purchase or a cart checkout does two
  indexed reads for this, three when it holds an avatar or an animation.

**A bank payment returned after it arrived (#5141).** A consumer's bank can take a debit back for up to 60 days. Stripe's test mode
(`e2e/bank-payment-real-stripe.test.mjs`, a leg that runs only when asked for) showed what that is: a dispute that is `lost` at once
(reason `debit_not_authorized`), the platform debited the payment and a $15 fee, nothing taken back from the seller, and the events
`charge.dispute.created`, `.closed` and `.funds_withdrawn` within the same second. It reaches the app as `charge.dispute.funds_withdrawn`,
the event a card chargeback sends, and the same reversal runs (the order is marked refunded in full, the builder's higgles are taken
back, an avatar or animation is withdrawn). For an order with `payment_method = 'bank'` two things are different
(`worker/lib/bank-returns.js`, table `bank_returns`, migration 0283):

- **The seller's share is taken back at Stripe first.** One product (a destination charge): the transfer is reversed for the price
  part still standing and the application fee refunded for the commission's share of it, so the seller is out exactly their share and
  any sales tax stays where it is. A cart line: its own transfer (`purchases.stripe_transfer_id`) is reversed for the seller's share.
  A refusal by Stripe is recorded as `not_recovered` (or `partly`): that amount is the platform's exposure, shown to the owner and
  never acted on by a rule. A seller's short balance is not such a refusal (see the walk below): the reversal lands and the seller's
  Stripe balance goes below zero. If Stripe cannot be reached the webhook fails
  before anything is marked, so its redelivery does the whole step; a reversal that already landed is recognised by its metadata.
- **Each side reads what happened.** The buyer: "Your bank returned your payment of $X for "…", so that order is cancelled." The
  seller: that the sale is cancelled and how much was taken back from their Stripe balance, or that it no longer counts toward their
  earnings. Neither is told of a refund on its way or of evidence being due.

`bank_returns` has one row per returned order: `returned_cents`, `seller_share_cents`, `recovered_cents`, `recovery_state`
(`recovered`, `partly`, `not_recovered`, `nothing_to_recover`), `dispute_fee_cents` (Stripe's fee, on the first row of a payment
only), `dispute_reason`, the buyer's `user_id` and `settled_at` (unused until settling is built). The buyer's data export carries
theirs as `commerce.bankReturns`. A card chargeback is untouched by any of this. The owner reads them, with what was not
recovered and any return not yet handled, in the admin dashboard's Disputes panel (`GET /api/auth/admin-bank-returns`). No dispute
evidence is ever sent for an order paid by bank, and a `charge.dispute.funds_reinstated` for one restores nothing (see that route).

**Bank payment off after a returned payment (#5141).** An account with a row in `bank_returns` whose `settled_at` is null is not
offered the bank: both `pay-ways` answers say `bank.offered: false` with `bank.notOfferedReason: "returned_payment"` (sent only for
this reason), and a purchase or cart checkout that asks for `paymentMethod: "bank"` is refused before any payment or order is made
with `400` `bank_off_after_return`: "Paying by bank is off for your account because your bank returned an earlier payment. You were
not charged. You can pay by card. If your bank made a mistake, tell an assistant and it can be turned back on." A card works as
before, and nobody else is affected. The page draws no choice for such an account and the card sheet carries the reason and the last
sentence under the price. A return is a confirmed event and each one costs higglehaven Stripe's fee, so this is a hard stop and not
a signal ("Anti-abuse signals never degrade a legitimate user's visible experience" is about suspicion).

**What lifts it: the owner's tap, and nothing else (decided on #5141, 2026-12-16).** There is no settle-by-card flow: a return after
the payment arrived is almost always the buyer's own dispute, so it would be a new way to charge a card for a case expected close to
never (it is filed as its own issue, #5421, not started). `POST /api/auth/admin-bank-returns-allow-bank` (below, with the list) sets
`settled_at` on every return of that account that still holds the bank off. The person whose bank got it wrong tells an assistant,
who passes it on as a card; an assistant never changes an account. `GET /api/purchases/mine` carries `bankReturn: { bankOff }` on an
order cancelled by a bank return (absent on every other order): My purchases shows it as "Cancelled: your bank returned the payment"
(never "Refunded": nothing came back from us), and while `bankOff` is true the row says the bank is off, why, and what lifts it. The
assistants' handbook has no entry for any of this yet: it describes what is live, and its bank entries arrive with the wording
change that goes with the switch (#5142).

**Stock while a bank payment is on its way (#5141, migration 0286).** A card payment is over in seconds, so stock is taken when its
order is recorded. A bank payment is on its way for up to four business days, so the quantity it pays for leaves
`catalog_templates.stock_quantity` when the payment is first recorded as `processing` and is written to `bank_stock_holds` (one row
per payment and product: `quantity` is what was actually taken, less than what is paid for when less was left). Stock therefore
keeps meaning "what can still be sold": everyone else is refused the held unit as `sold_out`. When the payment arrives, each order's
own batch consumes the hold and takes from stock only what the hold did not cover (floored at zero, as an oversold card payment
is), and whatever no order consumed is given back (a cart line that could not be bought by then). When it fails, all of it goes
back. Every step is one batch keyed on the payment and the product, so a redelivered or late event changes nothing; a stale
`processing` after a `failed` holds nothing; the same payment tried again holds again. A product with no stock count gets no row,
and one made unlimited while held gets nothing back. What a sale that sells a product out does to its placed copies (a backup takes
its place, or the copy is removed with a marker) still happens when the order is recorded and never at the hold: the payment may
yet fail, and its own order needs the placed copy. A payment that has only been started (the sheet is open, or the bank account
is waiting on its two deposits) holds nothing: no debit has been asked for.

**A seller stopped while one product's bank payment was on its way (#5141, `worker/lib/bank-seller-stopped.js`).** A card payment
is over in seconds and its seller is checked when it starts, so finalize does not look again. A bank payment is on its way for up
to four business days, and when it arrives Stripe has already sent the seller the money (a destination charge transfers by itself).
So right after the order is first written (it is the record that the payment arrived), if the seller is suspended, closed or gone,
the whole charge is refunded to the buyer with `reverse_transfer` and `refund_application_fee` (a full refund is the one case
where Stripe's proportional reversal moves exactly the right amounts, sales tax included): the seller is out exactly what they
were sent and the platform keeps nothing. The order is marked refunded and the usual reversal runs (the builder's share taken
back, a digital product taken out of what the buyer owns). The buyer reads "Your payment for "…" was refunded: $X is on its way
back to your original payment method. It was refunded because the seller could not complete the sale." and is not told the
payment "arrived and your order is placed"; the stopped seller is not told an order is waiting to ship. This is the rule a cart
line already has (#4616). It runs once, when the order is first written, never on a later delivery of the same event, so a sale
that completed is never refunded because its seller was stopped afterwards. If Stripe will not make the refund, the mark is taken
back, the order stands as it would have without this rule, and the failure is logged for a person. If the refund is made but
the reversal after it does not finish (the builder's share or a digital product not taken back), the order stays marked refunded
and one `admin_action_log` row says so (`bank_seller_stopped_reversal_unfinished`, no admin, target the purchase), because
nothing retries it. One product paid by card is unchanged.

**An avatar or animation while its bank payment is on its way (#5141, migration 0289, `worker/lib/bank-early-use.js`).** Of
everything sold, only an avatar and an animation are handed over by the app itself, so they are the only products a shopper
could be kept from using for the four business days a bank takes. When a bank payment is first recorded as `processing`, each
avatar or animation it pays for is added to what the buyer owns (`owned_avatars` / `owned_animations`, with no purchase behind
it yet) and the grant is written to `bank_early_grants` (one row per payment and product: `kind`, `amount_cents`, `applied`,
`ended_at`). Only the ownership is early. No order exists, the seller and the builder are paid nothing, nothing counts toward
anyone's earnings and nothing can be rated until the payment arrives, exactly as before.

- **Arrived:** the order is written as usual and backs the ownership like any purchase; the grant is closed (`ended_at`) and
  nothing the buyer is wearing comes off.
- **Failed:** the product leaves what they own and comes off if worn (a refund's own two statements), and the failure notice
  ends "What you could use while it was on its way has left what you own." The same happens when a payment arrives but no
  order stands behind the product (refunded at once because its seller was stopped).
- **The cap:** the open grants of one account add up to at most $25 until a bank payment of theirs has cleared, and $100 after
  (`EARLY_USE_CAP_BEFORE_FIRST_CLEARED_CENTS`, `EARLY_USE_CAP_CENTS`). "Cleared" is a bank payment that arrived and has an
  order still standing: one refunded at once because its seller was stopped, or refunded or returned since, does not count.
  A payment that would go over is not early at all, a cart all or none: its products arrive with the payment, and nothing
  is refused. The sum is tested inside the grant's own write (one batch for the whole payment), so two payments recorded at
  the same moment cannot both pass. That is the most the platform can be out per account if early use is abused, on top of
  Stripe's fee for a failed debit.
- **Not after a failure:** an account whose most recent bank payment to end did not go through gets no early use, until one
  of theirs arrives. A failed debit costs the platform a fee whether or not anything was handed over, so early use must not be
  a reason to start one.
- A grant row is kept when it ends, so the same payment tried again after a failure is on its way again but hands nothing
  over a second time. A product the buyer already owned gets no row, so ending a grant can never take away something that
  was theirs before. Every step is one batch keyed on the payment and the product: a redelivered or late event changes nothing.
  A payment that was over the cap when it was first recorded may be handed over by a later re-read (the six-hourly sweep, a
  redelivery) once the cap allows it. If a step fails part way (the hold, the grant or its end), the buyer is still told how
  the payment ended, the error is thrown after that, and the redelivery finishes the step without telling them again.

`usableNow` on the 202 answer of `POST /purchases/finalize` and on each row of `bankPayments` in `GET /purchases/mine` is true
while the payment has an open grant. The sheet's closing notice and the My purchases row then add "You can use it now. If the
payment does not go through, it leaves what you own." While it is theirs, buying it again is refused as `already_owned` (in a
cart, the line's own `already_owned`); an avatar over the cap is still refused as `bank_payment_exists`. The buyer's data
export carries theirs as `commerce.bankEarlyUse` (`productName`, `kind`, `amountCents`, `startedAt`, `endedAt`).

**What a bank payment leaves behind (#5141, `sweepBankPaymentLeftovers` in `worker/lib/bank-payment-sweeps.js`, on the
ten-minute cron, no call to Stripe).** Each ending of a payment gives back its stock hold and closes its early use, but an
arrival's caller logs a step that throws and carries on, and a payment that cannot be read never ends. So:

- A payment that has ended (`succeeded`, `failed`, `cancelled`) and still has a hold, or an open early grant, has the
  ending's own two steps run again. They keep their own records, so nothing is given back twice and nothing an order backs
  is taken. The give-back also tests, inside its own batch, that the payment's record still says it has ended, so a payment
  tried again in that moment keeps the hold it has just made.
- A hold older than two weeks (`BANK_STOCK_HOLD_EXPIRES_AFTER_MS`) whose payment has not ended, or has no record left, is
  expired: what it holds goes back on sale, the row is kept with a quantity of 0 (so the payment being read as on its way
  again takes no stock a second time), and one `admin_action_log` row says so (`bank_stock_hold_expired`, no admin, target
  the payment, `unitsBackOnSale`). If the payment does arrive, its order takes its quantity from stock as a card payment's
  would, floored at zero, and the row goes then.
- Early use is not expired this way. The payment has not failed, and taking a product from someone whose money may yet
  arrive is the worse mistake; it ends when the payment does.

**The states of a bank payment, in one table (#5140, #5141).** `bank_payments.status`; every arrow is the forward-only rule
in `recordBankPaymentStatus` (an older event never replaces a newer one, `succeeded` and `cancelled` are final).

| State | What it means | The buyer | Stock | Seller and builder | What moves it on |
| --- | --- | --- | --- | --- | --- |
| `started` | One product's payment exists at Stripe; no debit has been asked for (the sheet is open, or the bank account waits on its two deposits). A cart's payment has no `started` row: its pending order is its record. | Nothing listed, nothing owned. Buying the same product again first hands this payment back (the same purchase, by bank) or cancels it, so there are never two. | Nothing held. | Nothing. | Whatever is heard first: `processing`, `succeeded`, or `cancelled` (at Stripe, by a later purchase of the same product, or by the sweep after eleven days). |
| `processing` | The debit is on its way, for up to four business days. | Listed in My purchases as on its way. No order. An avatar or animation in it may be theirs to use already (`usableNow`), inside the cap. A cart's products have left the cart. An avatar or animation in it cannot be bought again meanwhile; anything else can, by the shopper's choice. | The quantity paid for is held out of stock; expired after two weeks if the payment never ends. | Nothing: no order, no transfer, no earnings. | `succeeded`, or `failed`. Re-read at Stripe by the sweep when quiet for six hours. |
| `succeeded` | The money arrived. Final. | The order (or the cart's orders) is written first, then the buyer is told. Early use is now backed by the order. If the seller of one product was stopped meanwhile, the order is refunded whole at once and the buyer told that instead. | The order consumes the hold; what no order consumed goes back. | The seller is paid and the builder credited when the order is written, as for a card sale. | Nothing. A return by the buyer's bank within 60 days is a separate record (`bank_returns`): the order is cancelled, the seller's share taken back at Stripe, and the bank turned off for that account until the owner turns it back on. |
| `failed` | The debit did not go through. | Told once that they were not charged. Early use leaves what they own. A cart's products go back in the cart. No early use for this account until a bank payment of theirs arrives. | Given back. | Nothing. | `processing` again if the same payment is tried with another bank account (a later event); then it can still arrive. It is not handed over early a second time. |
| `cancelled` | A `started` payment this server cancelled at Stripe. Final. | Told nothing: nothing was on its way and nothing was paid. | Nothing was held. | Nothing. | Nothing. |

**What a buyer reads about what they paid (#5142).** With the payment switch on, an order's `total_cents` is the price net of
the card companies' charge: a card payment carries the charge on top (`card_charge_cents`) and a bank payment paid
`bank_discount_cents` less than the price in the world. So a buyer's view never shows `total_cents` alone:

- **The receipt email** (`basketReceiptMessage` in `worker/lib/email-layout.js`, one for a cart, one for a product bought on
  its own). Each line and "Total paid" are what was charged: the price plus a card payment's charge, and any sales tax itemised
  and inside the total. A bank payment adds "Paid by bank. You saved $0.59, which is what the card companies would have charged
  on this payment." and gives its order code without the sentence about a card statement, which it does not appear on. A card
  payment, and every receipt while the switches are off, read as before.
- **A product bought on its own now gets its receipt.** #4987 added it to `writeOrphanedPurchaseRow` only, so an ordinary
  one-product purchase sent none; `writePurchaseRow` sends it when the order is first written (a redelivered event finds the
  row and sends nothing), never for a cart line, never for a purchase that moved no money.
- **My purchases** (`orderAmountText` in `src/shop/shippingDisplay.js`): the row's amount is `chargedCents`, and an order paid by
  bank reads "$9.41 paid by bank (you saved the card companies' charge, $0.59)".
- **A bank order's receipt waits for the stopped-seller check.** The order writers do not send it; `finalizeOneProductPaymentIntent`
  does, after `refundBankOrderIfSellerStopped`. A bank payment refunded the moment it arrives sends no receipt (its buyer is told
  of the refund); an order that stands, including one whose refund Stripe would not make, gets its receipt there, once.

**What a seller reads on an order paid by bank (#5142).** The seller's rows (`GET /api/purchases?mine=seller` and a product's own Sales list) already carry
`paymentMethod`. In Orders (`src/sell/saleRow.js`):

- The summary says how it was paid: "shopper — 1x, $9.41 total (paid by bank)". "You keep" is the same by card or bank.
- A bank payment returned by the buyer's bank is recorded as a dispute, but it is final at once and asks nothing of the seller.
  Its row reads "The buyer's bank returned this payment, so the sale is cancelled. A returned bank payment is final, so there
  is no evidence to send." in place of the card-dispute sentence (reason, "Evidence is due ...", the pointer at the tracking
  box), and its status reads "Cancelled: the buyer's bank returned the payment" in place of "Refunded". A bank order its seller
  refunded still reads "Refunded".

The sentences are in `shared/payment-copy.js` (`PAID_BY_BANK`, `bankSavedLine`, `paidByBankAmountText`). The difference is named
as the card companies' charge and in the past tense, never as a favour.

**What Stripe's test mode did when these were walked (#5141, 2026-12-18).** `e2e/bank-payment-real-stripe.test.mjs` has a
walk that runs only when `E2E_BANK_RETURN_LEG` is set on a branch for one run (`dry` for everything but the return, `1` for
one return; each return takes $34.11 from the shared test balance for good, so it tops the balance up first, runs at most
once per job and cannot fail the file). One full run, for a $19.99 product paid by bank ($19.11, commission 57):

- **A returned payment.** Stripe: the dispute is `lost` at once, reason `debit_not_authorized`, the platform debited 1911 and
  a 1500 fee, with `charge.dispute.closed`, `.funds_withdrawn` and `.created` all made. The app, handed those events: 200 to
  each; the seller's transfer reversed in full (1911) and the platform's share refunded to them (57), so the seller's balance
  fell by exactly their share (1854); the owner's row `recovered`, 1854 of 1854, fee 1500; the order refunded 1911 with
  `bankReturn.bankOff`; paying by bank no longer offered (`returned_payment`); the buyer's notice "Your bank returned your
  payment of $19.11 for "…", so that order is cancelled." The same events delivered again: 200 to each and nothing moved.
  The owner's "Turn back on" then answered `{ turnedOn: true, returnsSettled: 1 }` and the bank was offered again.
- **A seller stopped while a payment was on its way.** Finalize answered 202 while it was on its way; when it arrived the
  order was written and refunded whole: charge refunded 1911, transfer reversed 1911, application fee refunded 57, the
  refund itself `pending` at Stripe (a bank refund takes days). The buyer's notice named the refund and "the seller could
  not complete the sale".
- **A reversal the seller's balance does not cover is not refused.** With the seller's balance paid out to zero, asking a
  whole transfer back answered 200 and left the seller's balance at -1911. The seller's account is one whose losses the
  platform bears (`controller.losses.payments: application`, fees and requirements the platform's too), with
  `debit_negative_balances` false and payouts daily after two days. So in practice a return that comes after the seller
  has been paid out (which is most of them: a bank has 60 days) still reads `recovered`, and what stands behind it is the
  seller's negative Stripe balance, made up by their later sales and by nothing else. The owner's list shows that
  balance in one line since #5457 (`sellerBalances` on `GET /api/auth/admin-bank-returns`, #5454); whether Stripe should
  debit the seller's bank for it is the owner's decision and is not built.

Test mode is not live mode: these are what the test mode did on that day, with instant settlement. Stripe's own bank
window and its emails are still not driven by any test.

**The switch is one variable, and everything that reads it (#5143).** Switching the payment choice on is one line: a
`"PAYMENT_CHOICE_ENABLED": "true"` entry in `vars` in `wrangler.jsonc` (`vitest.config.js` pins it `false`, the way it pins
the cart's switch, so the suite keeps testing both states by passing its own `env`). It is the owner's yes and no session
makes that change. No other file changes with it: every figure and every sentence that depends on the switch asks
`paymentChoiceEnabled(env)` (the Worker) or `paymentChoiceInForce()` (the page, from `GET /api/basket-config`), so nothing
has to be edited, and no second pull request kept ready, for the day it goes on. What changes at that moment:

| What | Off (live today) | On | Where |
|---|---|---|---|
| The commission on every new order, quote and cart line | 2%, half to the builder | 3% in three shares, taken on the price net of the card companies' charge | `commissionRatesFor(env)`, `paymentChoiceFor(env, ...)` |
| What a card is charged | the price | the price (the card companies' charge is recorded apart, with no share taken on it) | `createPurchaseCheckout`, `POST /api/basket/checkout` |
| Paying by bank | not offered: `pay-ways` is `404`, `paymentMethod: "bank"` is refused | offered when the bank's amount is at least 50 cents and the account has no unsettled return | `POST /api/instances/:id/pay-ways`, `POST /api/basket/pay-ways`, `requestedPaymentMethod` |
| The payment sheet | the card form | the price and two rows, "Pay by card" and "Pay by bank" | `choosesHowToPay` on the two quotes, `src/shop/productCheckout.js` |
| A tab's purchases when it is collected (the tab is behind its own switch, `TAB_PURCHASES_ENABLED`, off) | 2% | 3% | `worker/lib/tab-settle.js` |
| The seller's "You receive" line | not drawn (`{ shown: false }`) | drawn under the price | `GET /api/seller-receives` |
| The seller's held-stock line | drawn only if something is held | drawn | `GET /api/seller-stock-holds` |
| The About page's sentence on what is kept from a sale | 2%, half to the builder | 3% to three equal partners, and one price | `worker/lib/payment-choice-pages.js` |
| The Terms' sentences on price and refunds | 99% of what you were charged | one price; 99% of what it costs by bank; the card companies' charge is not returned | the same |
| The Refund policy window and the sheet's refund line | 99% of the price | 99% of what it costs by bank | `refundNoteFor`, `drawRefundPolicy` |

Orders made before the switch keep the figures they were written with (`card_charge_cents` and `bank_discount_cents` are 0
on them, and a refund is 99% of their `total_cents` as it always was). Receipts, My purchases and the seller's Orders read
each order's own `payment_method`, not the switch, and the assistants' handbook describes paying by bank "where it is
shown", so none of them changes at the switch. Switching it off again stops the bank being offered and returns new orders
to 2%; a bank payment already on its way still finishes at the figures it was made with, because the order is written
from what the payment itself carries and neither the sweeps, the returned-payment handling nor a refund reads the switch.
What is still open before the owner is asked: the line at payment
that shows the card companies' charge in dollars (it waits on a legal answer, #5142), and the owner's approval of the Terms'
switched-on wording. The whole path was walked on a local world with Stripe faked on 2026-12-23 (#5143; what was seen is on
the issue).


### Pay out to the company bank (#5098)

The platform's earnings reach the company bank only by the owner's own tap. The amount is never typed: it is the safe figure of
`worker/lib/payout-safe-amount.js` (Stripe's available USD balance, minus every higgle still owed to a builder, minus a cushion
of the larger of $50 and the last 30 days of commission). The automatic weekly sweep is built and OFF (below).

```
GET  /api/payouts   -> { payout: { known, availableCents, owedToBuildersCents, cushionCents, salesTaxNotYetDueCents, safeCents, scheduleInterval, scheduleIsManual, bankLast4 } }
POST /api/payouts   { expectedCents } -> { paidOutCents, payoutId, status, arrivalDate }
```

- `GET` is open to a full admin and a look-only admin. `known: false` (with `safeCents: 0`) means Stripe's balance could not be
  read; `scheduleIsManual: false` means Stripe pays out on its own schedule, which the panel says, because an owner payout would
  race it. `scheduleInterval` and `bankLast4` are `null` when Stripe did not answer.
- #5636: `cushionCents` is the larger of $50 and the commission plus the sales tax (on orders not refunded) of the last 30 days'
  sales, because a refund returns all of an order's tax from this balance. `salesTaxNotYetDueCents` is the tax on orders not refunded
  in the quarters whose Washington return is not yet due (a quarter's is due at the end of the month after it). It is information:
  it is inside the balance and is NOT subtracted from `safeCents`, since the state is paid from the bank. Both are 0 while
  `SALES_TAX_ENABLED` is off.
- `POST` is a full admin only (a look-only admin gets `403`), limited to 10 an hour. `expectedCents` is the safe figure the admin
  confirmed: `409` if it has moved, `503` if the balance cannot be read, `400` if it is not a positive integer. The Stripe payout
  carries an idempotency key made from the balance and the amount, so a double tap pays once.
- One `platform_payout` row per payout in the admin action log, with the amount, the balance, what was owed, the cushion and the
  bank's last four.

**Automatic weekly payout (#5098 slice 4, switched off).** `runAutomaticPayout` (worker/lib/platform-payouts.js) runs from `scheduled()`'s
once-a-day cron and does nothing unless the Worker variable `AUTO_PAYOUTS_ENABLED` is exactly `"true"`. Only the owner switches that on
("Switching on a path that charges or pays real money is the owner's tap"). When on, it acts on Mondays (UTC) only and pays the same safe
figure as the button, never more. It is skipped with a log line, paying nothing, when the balance cannot be read, Stripe is not set to
Manual payouts, or the safe figure is under $100 (`AUTO_PAYOUT_MINIMUM_CENTS`). A payout is one `platform_payout_auto` row in the admin
log with no admin user (the server did it) and the button's detail; the Stripe idempotency key carries the date, the balance and the amount,
so a retried run the same Monday pays once. A Monday that needs a look leaves one more row so a missed week is visible: `platform_payout_auto_skipped` (detail `reason` is `balance_unknown` or `not_manual`) and `platform_payout_auto_failed` (detail `message`); "off", "not a Monday" and "under the minimum" write nothing, and a failed log write never hides the real outcome. `worker/platform-payouts.test.js` owns the contract.


### Self-dealing flags (#2019, sub-issue of #1212)

A lighter, non-fingerprinting self-dealing signal: every real purchase
(`writePurchaseRow`, both the dev-mode-simulated and real-money paths)
checks whether the buyer's and the listing's seller's own on-file email
match — the same account, or two accounts sharing one real inbox, buying
from itself. A match writes a row to `self_dealing_flags`
(`migrations/0132`) for admin review; it never blocks or affects the
purchase itself (false positives — roommates, family buying from each
other legitimately — are real, per the owner's own direction). Fails open
whenever either side's email can't be resolved at all (a builder with no
linked `user_id`, or a seller never linked to a real account) — that's
"nothing to compare," not "cleared."

**Not implemented**, despite being in this sub-issue's original scope:

- **Shipping address matching** — this codebase never captures a buyer
  shipping address anywhere, for any purpose (confirmed by a direct
  schema/code search). Split into its own new sub-issue, since capturing
  one at all is a real new data-capture/privacy decision, not a one-line
  addition here.
- **Same Stripe customer ID on both sides** — this integration never
  creates a Stripe `Customer` object on either side of a transaction, only
  a seller's Connect *account* id (`sellers.stripe_account_id`) and a card
  fingerprint keyed to whichever account first confirmed that physical
  card (`card_fingerprints`, #1072). The issue's own wording already
  hedged this signal ("if accessible through the existing Stripe Connect
  integration"), so it's dropped rather than built against data that
  doesn't exist.

```
GET /api/self-dealing-flags
```

Admin-only. Lists every `pending` flag, newest first (capped at 200),
joined against its own purchase for context. `totalCount` (#2110) is the
real count of every pending flag, not just the capped page -- lets the
admin tell "200 of 200" from "200 of 1400" rather than silently losing
older flags off the end once the cap is reached, same pattern
`GET /api/sign-posts`/`/api/calendar-events`/`/api/purchases` already use:

```json
{
  "flags": [
    {
      "flagId": "self-dealing-flag-...",
      "purchaseId": "purchase-...",
      "matchedSignals": ["email"],
      "createdAt": "...",
      "templateId": "...",
      "buyerBuilderId": "...",
      "builderId": "...",
      "totalCents": 500
    }
  ],
  "totalCount": 1
}
```

```
POST /api/self-dealing-flags/:flagId/review
{ "notes": "Confirmed roommates, no action needed" }   // optional, ≤280 chars
```

Admin-only. Marks the flag `reviewed` (404s if it's already reviewed or
doesn't exist) and writes an `admin_action_log` entry. Unlike #2017's
product-flag resolve action, there is no "approve"/"reject" consequence
here — a flag is a soft signal, not an accusation, so reviewing one is
just acknowledgment, optionally with a note for the admin's own record;
nothing else in this app reacts to a flag's status. Rate-limited to 20
calls per 15 minutes, bucketed by the acting admin's own user id (see
"Rate limiting" above).

### Counterfeit/policy flags + strike ladder (#2017/#2018)

`#2017`'s own endpoints were never written up here — documented now
alongside `#2018`'s strike-ladder consequence, which hangs directly off
the `resolve` action below.

```
POST /api/catalog/:templateId/flags
{ "reason": "Looks like a counterfeit of a trademarked design" }  // optional, ≤280 chars
```

Requires `requireSessionBuilder`. Inserts a `product_flags` row
(`migrations/0131`); a second flag from the same builder on the same
listing hits that migration's own `UNIQUE(template_id, flagger_builder_id)`
and surfaces as a `409`. Once `PRODUCT_FLAG_AUTO_HIDE_THRESHOLD` (3)
*distinct* flaggers are pending at once, the listing auto-hides
(`catalog_templates.flagged_hidden_at`, blocking new purchases) and the
seller is notified (`#2056`) — all before any admin has reviewed anything.

**#2215 (owner decision, 2026-10-31):** the auto-hide decision doesn't use
the raw flag count — `migrations/0170` adds `flagger_ip`/`weight` to
`product_flags`. The first pending flag on a listing from a given real IP
(`clientIp(request)`'s own `'unknown'` fallback is never treated as a
real match) weights `1`; any further pending flag sharing that same IP
weights `0` — the same "first one counts, repeats don't" shape the
`UNIQUE` constraint already gives distinct builder accounts, extended to
a signal several cheaply-created accounts on one device/network can't
each fake independently. `pendingCount` is the real, unweighted flag count
(what admins see as "how many accounts flagged this" via
`GET /api/product-flags` below); `pendingWeight` (also admin-only, #3087) is
the separate, signal-adjusted sum the auto-hide threshold actually checks.
**`#2941` (same owner decision):** composes with the IP factor above
rather than replacing it. A flag from an account whose signup Turnstile
check was live and came back negative (`users.turnstile_failed_at` is
non-`NULL` — see "Bot defense (Turnstile)" above for exactly what sets
this) has its weight halved on top of whatever the IP factor already
gave it, so e.g. a genuinely distinct IP from a Turnstile-failed account
weights `0.5`, not `1`; an IP that's already zeroed by the same-IP rule
stays `0` regardless.

**`#2980`:** the IP factor above is decided inside the `INSERT`'s own
`CASE`/`EXISTS` subquery, evaluated atomically as part of the same
statement, rather than via a separate pre-read `SELECT` beforehand — two
flags from the same IP landing concurrently could otherwise both see "no
existing pending flag from this IP" and both land at full weight,
defeating the "first one counts, repeats don't" cap. The Turnstile
factor is still a plain pre-read (safe non-atomically, since a single
user's own `turnstile_failed_at` never changes after signup).
Returns `{ flagId }`.

```
GET /api/product-flags
```

Admin-only. One row per listing with pending flags (not one per flag) —
`{ templateId, templateName, sellerId, pendingCount, pendingWeight, ... }` — since an admin
resolves a listing's whole pending set in one action, not flag-by-flag.

```
POST /api/catalog/:templateId/flags/resolve
{ "action": "approve", "severe": false }  // severe optional, approve-only
```

Admin-only. `action` is `"approve"` or `"reject"`; `400` if neither.
Resolves every still-pending flag on the listing at once (a flag is a
report against the listing, not an individually-adjudicated claim).
`400` if there was nothing pending to resolve. `approve` hides the listing
permanently (not a hard delete — `assertCatalogTemplatesDeletable` still
applies to it) and increments `sellers.strike_count`; `reject` un-hides it
if auto-hide had already fired. Either way, writes one `admin_action_log`
entry (`action_type: "approved_product_flags"`/`"rejected_product_flags"`).

**`#2749`'s shared-product cascade** fires only on `approve`, and only
when the flagged listing has a `product_id` (`migrations/0153` — a
listing created before that migration's backfill, or otherwise never
linked to a shared product, has none and nothing below applies). An
admin-confirmed removal is a decision about the *product*, not just the
one listing the flags happened to land on: it also hides the shared
`products` row itself, hides every *other* `catalog_templates` listing of
that same `product_id` (any seller), and deletes every `placed_instances`
row referencing any of those listings, across every landlet. Strikes and
the `#2018` ladder above stay scoped to the originally-flagged listing's
own seller only — a sibling seller whose listing gets cascade-hidden gets
no strike, just a best-effort notification that their listing was removed
because of another seller's listing of the same product.

**`#2018`'s strike ladder** fires only on `approve`, reading the seller's
own just-incremented `strike_count` fresh (so it always acts on the real
post-increment total, not a stale pre-read): 1st confirmed violation is a
dashboard-notification warning only; the 2nd violation (or the 1st, if
`severe: true`) is a 7-day account suspension via `#1201`'s own suspension
primitive; the 3rd violation, or any single `severe` one — skipping the
ladder entirely regardless of count — is "permanent removal." `#1201`'s
own resolution ruled out a separate admin-initiated hard-delete tool, so
"permanent" here reuses the ordinary suspension primitive at its own
maximum `graceDays` (365) rather than inventing a second mechanism —
`#2033`'s own auto-escalation (once it lands) is what actually turns an
unlifted suspension into a real deletion; this rung's only job is to start
that clock. A seller with no linked `user_id` (a legacy/dangling row) gets
no suspension — there's no account to act on — but the strike count itself
still increments.

If the account the ladder targets is already under an active suspension
(e.g. a 3rd violation landing on a seller the 2nd violation already
suspended for 7 days), this does **not** 409 the way a second plain
`suspend-account` call against an already-suspended email would — it
escalates the existing suspension's own `grace_period_ends_at` forward to
the harsher rung's target, logging an `escalate_suspension` admin-action
entry, and never pulls it earlier if the account were already on a longer
suspension than this rung would set.

### Low-stock / days-remaining list (#1949, sub-issue of #1947)

```
GET /api/builders/me/low-stock
```

Requires `requireCurrentUser` (same bar as `GET /api/builders/me/avatars`/
`.../animations`, not the full verification gate). Lists every catalog
template the session builder currently has placed anywhere on their own
land (any landlet, not just one) that carries finite stock (#1948's own
`stockQuantity`, not `null`) — the templates this builder's own placed
products stand to disappear from under them for, per #1947's "expected,
normal behavior" framing.

```json
{
  "templates": [
    {
      "templateId": "antique-lamp",
      "name": "Antique Brass Lamp",
      "category": "decor",
      "stockQuantity": 1,
      "placedInstanceCount": 1,
      "daysRemaining": null,
      "predictability": "unpredictable"
    },
    {
      "templateId": "cottage-brick",
      "name": "Cottage Brick",
      "category": "structural",
      "stockQuantity": 40,
      "placedInstanceCount": 3,
      "daysRemaining": 56.5,
      "predictability": "estimated"
    }
  ]
}
```

`placedInstanceCount` is how many of this builder's own placed instances
reference the template — a builder with several copies placed sees one
row, not one per instance.

`daysRemaining`/`predictability` together carry the owner's own direct
guidance (2026-10-13, captured on issue #1949 itself) on how to estimate
this, deliberately **not** a fixed trailing window: "please have the
assigned session use its best judgment, probably using a more dynamic
calculation rather than a static 30-days, particularly for new products.
It could be beneficial to look at how quickly similar products have
sold... for single-quantity items, the builder should understand that
it's going to be very unpredictable how long it will take to sell."
Concretely, `predictability` is one of:

- `"unpredictable"` — `stockQuantity === 1` (one-of-a-kind). A single sale
  event is not a queue being drawn down, so this is always reported
  regardless of any sales data; `daysRemaining` is always `null` here.
- `"estimated"` — the template has its own non-refunded sales history.
  The rate is `totalUnitsSold / daysBetweenFirstAndLastSale` (floored at
  1 day to avoid a divide-by-near-zero blowup on a single early sale) —
  the span is whatever history actually exists, never an assumed window.
  Computed across **every** builder who happens to host an instance of
  the template (the same cross-builder query shape `GET
  /api/purchases?templateId=` already uses), not just this one builder's
  own sales, per #1947's own "shared stock pool" requirement.
- `"estimatedFromCategory"` — the template has no sales history of its
  own yet. Falls back to the average of that same per-template rate
  across every *other* template sharing its `category` (regardless of
  seller) that does have sales history — the owner-endorsed "how quickly
  similar products have sold" fallback. `daysRemaining` here is `stock
  Quantity / thatAverageRate`.
- `"notEnoughData"` — neither the template itself nor any other template
  in its category has any sales history yet. `daysRemaining` is `null`;
  the UI shows an explicit "not enough data yet" state rather than a
  number that could mislead, matching the single-quantity case's own
  "don't fabricate a number" principle.

**Filtering** (by remaining-quantity threshold and/or days-remaining
threshold) is deliberately **not** a server-side query param — this
endpoint returns the builder's full low-stock list in one call, and the
Settings > Build panel applies both thresholds client-side the same way
the catalog picker's own search box filters already-rendered tiles
(`filterCatalogTiles`) rather than re-fetching per keystroke.

### Sold-out markers (#2068, leaf sub-issue of #1973/#1947)

```
GET /api/landlets/:landletId/sold-out-markers
POST /api/landlets/:landletId/sold-out-markers/:markerId/dismiss
```

Owner requirement (captured on #1973 directly): "On the build screen
looking at their land, they should be able to toggle on/off grayed-out
items that have disappeared which they haven't dismissed yet."
`sweepSoldOutTemplateInstances` (the same sweep #1948's "on hitting exactly
zero, removes every placed instance" behavior already describes) used to
just hard-delete every swept `placed_instances` row with nothing retained
— this adds a `sold_out_markers` row (`migrations/0138`) per removed
instance, snapshotting its own `landlet_id`/position/template **before**
that delete runs, so Build mode can still show a builder where something
used to be.

**Landlet-scoped, not a cross-landlet "mine" list like `GET
/builders/me/low-stock` above** — a marker's `x`/`y` are landlet-local
coordinates (the same space `placed_instances.x_m`/`y_m` already use), so
a marker only means anything rendered inside the one landlet's own scene
it belongs to. Both routes require `requireSessionBuilder` +
`requireOwnedLandlet` — only the landlet's own current owner can list or
dismiss its markers (`401` with no session, `403` for anyone else, `404`
for a landlet that doesn't exist).

`template_id`/`template_name` are a **snapshot**, not a live join back to
`catalog_templates` — same "a permanent record must survive the thing it
references disappearing too" reasoning `purchases.seller_id`/
`seller_feedback.seller_id` already use (the template that just sold out
can itself be deleted later, and the marker should keep reading sensibly
either way).

```json
GET /api/landlets/:landletId/sold-out-markers
{
  "markers": [
    {
      "markerId": "sold-out-marker-...",
      "landletId": "...",
      "x": 2, "y": 3, "z": 0.5,
      "templateId": "antique-lamp",
      "templateName": "Antique Brass Lamp",
      "soldOutAt": "2026-10-14T..."
    }
  ]
}
```

Only **un-dismissed** markers are listed (`dismissed_at IS NULL`), oldest
first. Restocking the template afterward (`PATCH .../catalog/:templateId`)
does **not** remove or resurrect any marker — a marker is a historical
fact about an instance that was actually removed, independent of whatever
the template's stock does later; a fresh placement against the restocked
template is an unrelated new instance.

`POST .../dismiss` clears a marker permanently (sets `dismissed_at`, never
re-shown), rate-limited (20 per 15-minute window, `429` past that, bucket
`sold-out-marker-dismiss:<builderId>`) and atomically re-verified against
both `marker_id` **and** `landlet_id` together — dismissing a real marker
id through the wrong landlet's own route 404s exactly like a marker that
was already dismissed, rather than silently succeeding against the wrong
owner's scope. `404 "Marker not found or already dismissed"` covers both
cases identically (same "no distinguishing a race from a genuine miss"
shape other dismiss/claim-style actions in this file already use).

#2098: the dismiss UPDATE also re-verifies the landlet is still owned by
the caller at write time, same `#929`/`#960` idiom every other mutation
in this file folds into its own write — `requireOwnedLandlet` above is
only a point-in-time check, and the awaited `checkRateLimit` since then
is a real gap a landlet reassignment/auction resolution could land in.
Losing ownership in that gap is `409 "Landlet changed concurrently —
refetch and retry"`, distinct from the marker-level `404` above.

### Frontend wiring

Settings > Build has a "Sold-out markers" panel (`renderSoldOutMarkersSection`,
right below the existing Low Stock panel, #1949/#1950's own sibling): a list of
this landlet's own un-dismissed markers, each with a `Dismiss` button. Unlike the
Low Stock panel (which highlights an **already-placed, still-live** mesh), a
sold-out marker has no live instance left to decorate.

The switch that draws them is **"Faded products"** in Build's Tools leaf (#4201;
`#toggle-ghosts`, it used to be a Settings checkbox). One switch covers everything not
live: each sold-out marker and each removed item (`pending-restoration`) is drawn where
it stood as the item's own model, translucent and pulled toward grey (an outline of its
size while the model loads or when it cannot). The switch fetches the marker list itself,
applies via `applySoldOutMarkerVisibility`, and is remembered on the device
(`localStorage` `hh_build_show_ghosts`); Build's scene-ready step re-applies it. Both the
state and the ghosts reset when Build is left (`enterShopMode`/`enterSellMode`), and the
next Build entry restores the remembered setting.
`window.__testSoldOutMarkerMeshIds()` exposes which markers are currently
rendered, the same `window.__test*` convention
`window.__testLowStockHighlightedInstanceIds` already established for
otherwise-unreachable 3D scene state.

docs/SPEC.md §7: 1099-NEC generation once a seller/builder crosses the
reporting threshold, W-8BEN/W-9 collection, and folding higgles-commission
income into the same taxable-income framework as real-money seller
payouts. Tracked as issue #350 (sub-issue of #324), broken into
sub-issues #612-#616 per the owner's Control Room direction (build
in-house; don't block app usage on paperwork until a payee actually
crosses the reporting threshold; block only earnings above the threshold
once crossed; one shared reporting pipeline showing the two income
sources — real-money seller payouts and higgles commissions — separately,
with a combined total). Built so far: the foundational aggregation layer
(#612), progressive threshold-crossing notices (#613), W-9/W-8BEN
collection with encrypted-at-rest storage (#614), the earnings gate above
the reporting threshold (#615, see "Real-money seller payouts" below), the
vendor-independent half of actual 1099 generation — a form-record data
model plus an admin review endpoint (#645, see below) — and the e-filing
transmission code itself against TaxBandits (#646, see below). Still
open: the owner actually provisioning a real vendor account and this
platform's own filer identity — every #646 code path this environment can
exercise returns `503` until that happens.

### `GET /api/tax/summary`

Requires a session (`401` otherwise). Returns the calling account's gross
income for one calendar year, split by source:

```json
{
  "year": 2026,
  "builderHigglesCents": 15000,
  "sellerPayoutCents": 42000,
  "totalCents": 57000,
  "thresholdCents": 2000000,
  "noticeLevel": "early"
}
```

`year` defaults to the current UTC calendar year; pass `?year=2025` for a
past one (`400` if it isn't a plain 4-digit year between 2000 and 2100).

`builderHigglesCents` sums `higgles_earnings_events.amount_cents`
(migrations/0050) for the account's own builder profile — every account
has one (see "Builders"), so this is never absent, just possibly `0`.

`sellerPayoutCents` sums `purchases.total_cents - purchases.
refunded_amount_cents` — the full buyer-paid transaction amount, **not**
the seller's own net share after commission — for every non-refunded,
real-money (`payment_intent_id NOT NULL`) purchase (a refunded one counts
what its refund did not take: `total_cents - refund_gross_cents`, #4997, so
a basket line refunded while its sibling stays still counts the shipping
the sibling needs; one refunded before that column existed counts `0`) of the account's own
seller profile, if it has one (`0` if it doesn't). This is deliberate,
not an oversight: Form 1099-K's own "gross amount" instructions define
gross as the full transaction total "without regard to any adjustments
... for fees," so the commission higglehaven keeps is not netted out
here even though it never reaches the seller's own Stripe balance
(contrast with `GET /api/sellers/me/payouts`'s `availableCents` above,
which *is* the net, post-commission share — a different question: "what
can I withdraw" vs. "what does the IRS say I grossed"). The
`refunded_amount_cents` subtraction is a separate question again (#2247,
2026-10-29): it's not an "adjustment for fees," it's gross actually
returning to the buyer on a *partial* refund — `refunded_at IS NULL`
alone only ever excluded a *fully*-refunded purchase (always `0` before
this), so a still-partially-refunded one needs its own live reduction
here or this total stays overstated for exactly as long as the purchase
itself stays unrefunded-in-full.

Both totals key off `purchases.created_at`/`higgles_earnings_events.created_at`
(the transaction date), not `paid_out_at` — this may need revisiting once
#616 (actual 1099 generation) settles the precise IRS-correct date to
report against, per that sub-issue's own open questions.

`thresholdCents` is the federal 1099-K reporting threshold as of the OBBBA
rollback ($20,000 — the $600 ARPA threshold was reversed; see #350's own
research comment), applied here to the *combined* `totalCents` per the
owner's own "share a reporting pipeline" direction, even though the real
1099-K threshold technically has a second leg (200 transactions) that only
applies to the card-settled seller side, and the correct threshold/form for
the higgles side specifically still needs a tax professional's confirmation.
`noticeLevel` is a purely informational, non-blocking signal (#613) — one
of `"none"` (below 50% of `thresholdCents`), `"early"` (50-79%),
`"approaching"` (80-99%), or `"crossed"` (100%+). Nothing reads
`noticeLevel` itself to gate anything — #615's own earnings gate (see
"Real-money seller payouts" below) re-derives "crossed the threshold"
directly from `totalCents`/`thresholdCents`, independent of this field.

The account menu (`#account-menu-tax-notice`, next to the existing land-cap
line — see "Frontend-only account menu") shows a plain-text notice matching
`noticeLevel` whenever it isn't `"none"`, refreshed the same "on menu open,
no live polling" way the land-cap line already is; `"crossed"` renders in
`--danger` for visibility. Nothing about this notice blocks any action.

### `POST /api/tax/id-form`

Requires a session (`401` otherwise). Submits a W-9 (US persons) or W-8BEN
(non-US persons) tax-identification form for the calling account. `503` if
`TAX_ID_ENCRYPTION_KEY` isn't configured on the server — same guarded-secret
shape as `STRIPE_SECRET_KEY`/`DIDIT_API_KEY` (see "Real-money purchases" and
"Government-ID verification"), never configured in local dev or the
automated test suite. Rate-limited per user (`TAX_ID_FORM_RATE_LIMIT_MAX`,
20 per 15-minute window, `429` past that) — same authenticated-mutation
shape as the other per-account rate limits in this file.

Body:

```json
{
  "formType": "w9",
  "legalName": "Ada Lovelace",
  "addressLine1": "1 Analytical Engine Way",
  "city": "London",
  "state": "CA",
  "postalCode": "90210",
  "taxIdNumber": "123-45-6789"
}
```

`formType` must be `"w9"` or `"w8ben"` (`400` otherwise) — they genuinely
require different fields, not just a relabeled copy of the same form.
`legalName`, `addressLine1`, and `city` are required for both. A `"w9"`
submission additionally requires `state`, `postalCode`, and `taxIdNumber`
(the SSN or EIN). A `"w8ben"` submission instead requires `country`,
`countryOfCitizenship`, and `foreignTaxId`. Any missing required field is a
`400` naming the field.

Returns `{ "taxFormType": "w9", "taxFormCompletedAt": "<ISO timestamp>" }`.
A later resubmission (e.g. a corrected SSN, or switching from an
already-filed W-8BEN to a W-9 after becoming a US person) overwrites the
prior submission outright — resubmitting isn't gated on anything, even
though #615 (see "Real-money seller payouts" above) does now restrict
access based on whether a form is on file, since a corrected/updated
submission should always be allowed to replace a stale one.

The Settings modal's General tab (`src/settings/modal.js`) is the actual "in-app
flow" this issue originally asked for — a form choosing W-9 vs. W-8BEN,
showing the fields each requires, and a status note reporting whatever's
currently on file. #614 shipped only this backend endpoint at first (see
this section's own git history); the frontend gap sat open until #614 was
reopened and finished.

The entire submitted form (name, address, and the SSN/EIN or foreign tax
ID) is encrypted as one JSON blob with AES-256-GCM before it ever reaches
D1 — a database dump alone can't expose it. The key is `TAX_ID_ENCRYPTION_KEY`,
a 256-bit value given as 64 hex characters, imported fresh per call via
Workers' native `crypto.subtle` (no dependency needed). Storage format is
self-describing — `` aesgcm$<ivHex>$<ciphertextHex> `` — the same idiom
`hashPassword`'s own `` pbkdf2$<iterations>$<saltHex>$<hashHex> `` string
uses elsewhere in this codebase; the IV is freshly random per encryption,
since reusing one with the same key breaks AES-GCM's confidentiality
guarantee. Only the form type and completion timestamp are stored in plain
`users` columns (`tax_form_type`, `tax_form_completed_at` — migrations/0077)
since #615's gating logic and the account view need those without ever
decrypting anything; nothing currently decrypts the stored blob back
(no admin/export endpoint exists yet — that's out of scope for #614).

`GET /api/auth/me` also now returns `taxFormType`/`taxFormCompletedAt` on
the `user` object (`null`/`null` until a form is submitted), so the account
view can show submission status without a separate endpoint.

#### Testing note

`worker/commerce.test.js`'s "Tax summary (#612)" describe block (nested
inside "Seller payouts", reusing its `createConnectedSeller`/
`makeRealMoneyPurchase` helpers) covers the `401`, the all-zeros default,
higgles-commission counting, the seller's gross-vs-net distinction, excluding
a refunded purchase, year filtering, the malformed-`year` `400`, and (#613)
the `noticeLevel` progression through all four breakpoints via the admin
land-cap-grants escape hatch. `e2e/land-cap.test.mjs` covers the account
menu notice staying hidden for a fresh builder with no earnings, alongside
its existing land-cap display check — the actual notice text for a
nonzero `noticeLevel` isn't covered there, since reaching it needs more
real income than that suite's fixture setup produces.

`worker/tax-id-form.test.js` is its own file, not nested in
`commerce.test.js`, specifically so it can set `env.TAX_ID_ENCRYPTION_KEY`
(each `worker/*.test.js` file gets its own isolated D1/worker instance —
see `worker/test-helpers.js`'s own comment) without that leaking into
`commerce.test.js`'s own "Tax summary (#612)" describe block, which relies
on the key staying unset to cover the `503`-unconfigured path for this same
endpoint instead. Between the two files: the `401`, the `503` when
unconfigured, `formType` validation (rejecting neither-w9-nor-w8ben and
each form's own missing required field), a successful W-9 and W-8BEN
submission each, the stored ciphertext never containing the plaintext SSN
or address, resubmission overwriting a prior submission, and
`taxFormType`/`taxFormCompletedAt` showing up on `GET /api/auth/me`.

### `GET /api/tax/admin-forms` / `POST /api/tax/admin-forms/:formId/approve` / `POST /api/tax/admin-forms/:formId/file` / `POST /api/tax/admin-forms/:formId/void`

Admin-only (`401` with no session, `403` for a non-admin). `GET`/`approve`
are the vendor-independent half of #616 (sub-issue of #350) — deciding who
needs a 1099 and tracking its draft/approved lifecycle, no e-filing vendor
involved. `file` is #646's transmission half, built against TaxBandits'
1099 e-filing API.

`GET ?year=YYYY` (year defaults to the current UTC calendar year, same
validation as `GET /api/tax/summary`) first (re-)generates draft records
for every account that newly qualifies, then returns every `tax_1099_forms`
row for that year:

```json
{
  "year": 2026,
  "forms": [
    {
      "formId": "tax1099-...",
      "userId": "user-...",
      "email": "seller@example.com",
      "formType": "1099-k",
      "status": "draft",
      "grossIncomeCents": 2500000,
      "taxPaperworkOnFile": true,
      "taxFormType": "w9",
      "generatedAt": "2026-01-01T00:00:00.000Z",
      "approvedAt": null,
      "filedAt": null,
      "filingReference": null,
      "updatedAt": "2026-01-01T00:00:00.000Z"
    }
  ]
}
```

Generation runs two independent queries, each against its own real
threshold — **not** `GET /api/tax/summary`'s combined `totalCents`, which
is only an acceptable approximation for that endpoint's own non-blocking
notice (see its own comment on why):

- **`1099-k`**: a seller profile's own `sellerPayoutCents` (same definition
  as `GET /api/tax/summary`'s — full transaction total, non-refunded,
  real-money purchases only) crossing `$20,000` for the year. The federal
  threshold's own second leg (200 transactions) and any lower state
  thresholds are **not** modeled yet — a known gap, not a silent
  miscalculation, flagged in #645's own GitHub issue.
  The payee is the account: each purchase records its seller's `user_id`
  (`purchases.seller_user_id`, #835) when it is written, so income still
  counts after the seller deletes their profile and re-creates one. Sales
  made before that column existed are matched through the seller row
  while it exists; any whose seller was already deleted then cannot be
  recovered.
- **`1099-nec`**: a builder profile's own `builderHigglesCents` crossing
  `$600` for the year — 1099-NEC's standard nonemployee-compensation
  threshold, much lower than 1099-K's and a genuinely different number
  from `GET /api/tax/summary`'s combined-total threshold. Per #350's own
  research, this form-type choice for higgle-commission income is a
  reasonable default, not a tax professional's confirmed answer yet.

Only builder/seller profiles actually linked to a real login
(`user_id IS NOT NULL`, migrations/0054) are ever considered — an orphaned
pre-real-accounts profile has no one to send a form to.

A conflicting generation pass only ever refreshes `grossIncomeCents` on a
row still sitting in `status: "draft"` — once a form is `"approved"` (or
later `"filed"`/`"voided"`), its snapshot is locked in and further income
posting that year never silently changes it. `taxPaperworkOnFile` mirrors
whether that payee has a W-9/W-8BEN on file (`GET /api/auth/me`'s own
`taxFormType`/`taxFormCompletedAt`) — a `1099-nec`/`1099-k` row can exist
with this `false` (crossing the income threshold and having paperwork on
file are independent facts), but approving it requires it to be `true`.

**Retention through account deletion (#1147, sub-issue of #1145).**
`tax_1099_forms.user_id` is `ON DELETE SET NULL` (migrations/0103,
replacing the table's original implicit `ON DELETE CASCADE` from
migrations/0081) — deleting a payee's `users` row orphans the form rather
than destroying it, per #1145's own direction to retain financial/tax
records "disconnected from any live personal profile rather than deleted
outright." SET NULL alone isn't enough on its own, since nothing else on
this table identified who a form was for or what to file: `email` and the
payee's tax ID have always been read live from `users` via `GET`'s own
JOIN and `/file`'s own lookup. `POST /:formId/approve` (below) now
snapshots `payee_email`/`payee_tax_id_encrypted`/`payee_tax_form_type`
onto the form row itself at the moment it already confirms paperwork is
on file, and `GET` / `POST /:formId/file` both read from that snapshot
first, falling back to a live `users` lookup only for a still-`"draft"`
form (which has no snapshot yet — nothing to snapshot before an admin
confirms paperwork is on file). A `"draft"` form whose payee is deleted
before ever being approved is a real, currently-unresolved gap this
sub-issue's own scope doesn't cover — see the coordination note on #1145
about why #1146 (the deletion endpoint itself) should leave
`tax_id_encrypted`/`tax_form_type`/`tax_form_completed_at` on `users`
alone rather than wiping them alongside login credentials.

`POST /:formId/approve` transitions a `"draft"` form to `"approved"`,
stamping `approvedAt`. `409` if the payee has no tax paperwork on file yet
(`Cannot approve: this payee has no W-9/W-8BEN tax paperwork on file yet`),
if the form isn't currently a draft (already approved/filed/voided —
double-approving is rejected, not silently idempotent, since a second
approval on an already-processed form usually means something's out of
sync), or if a concurrent approval already claimed it first (the same
atomic `UPDATE ... WHERE status = 'draft'` guard this codebase already
uses for auction bids/purchase claims). `404` for an unknown `formId`.
`status: "approved"` marks a form ready for `POST /:formId/file` to pick up.

`POST /:formId/file` transitions an `"approved"` form to `"filed"`,
transmitting it to TaxBandits and stamping `filedAt`/`filingReference`
(the vendor's own submission id) on success. **Two vendor calls (#3517, API
v2.0.0):** Create makes a submission that sits at status `CREATED` (nothing
reaches the IRS), then a separate Transmit sends it. The submission id Create
returns is stored (`efiling_submission_id`, migration 0225) before Transmit is
tried, and the form is called `"filed"` only once the vendor reports the
submission transmitted (`TRANSMITTED`, `SENT_TO_AGENCY` or `ACCEPTED`). If Create
reports an error, or Transmit fails or answers with any other status, the form
goes back to `"approved"` with a `502` carrying the vendor's own message, and
nothing is marked filed. A retry after a failed Transmit sends the stored
submission instead of creating a second one (a form whose stored submission can
never be transmitted, for example one the vendor keeps rejecting, is voided; the
untransmitted submission it leaves at the vendor is not deleted from here).
Decrypts the form's own
`payee_tax_id_encrypted` snapshot (set at `/approve`, not a live lookup —
see above), so filing still works even if the payee's account has since
been deleted. Requires
`TAX_ID_ENCRYPTION_KEY` (to decrypt the payee's on-file W-9/W-8BEN — see
`POST /api/tax/id-form` above) and `TAX_1099_EFILING_CLIENT_ID`/
`TAX_1099_EFILING_CLIENT_SECRET`/`TAX_1099_EFILING_USER_TOKEN`/
`TAX_1099_PAYER_NAME`/`TAX_1099_PAYER_EIN`
(the vendor account + this platform's own filer identity) all configured —
`503` otherwise, same guarded-secret shape as `STRIPE_SECRET_KEY`/
`DIDIT_API_KEY`. Like every other guarded vendor secret here, no session
can provision the vendor account or set these — that's the owner's own
action, still outstanding as of this writing. `409` if the form isn't
currently `"approved"`, or has no tax paperwork on file, or a concurrent
file attempt already claimed it (the same atomic
`UPDATE ... WHERE status = 'approved'` guard `/approve` itself uses).
`404` for an unknown `formId`.

`POST /:formId/void` (#763) transitions a `"draft"` or `"approved"` form to
`"voided"`, stamping `updatedAt` — for an admin correcting a mistaken
approval, or a draft generated against a snapshot that later turns out to
be wrong (e.g. a since-discovered duplicate/fraud account). Deliberately
**not** reachable from `"filed"`: once a form has actually been transmitted
to the IRS, voiding it here would be misleading — a real correction at that
point needs an actual corrected-1099 filing process, out of scope for this
record. `409` if the form is already `"filed"`/`"voided"`, or a concurrent
void attempt already claimed it (the same atomic
`UPDATE ... WHERE status IN ('draft', 'approved')` guard idiom as
`/approve`/`/file`). `404` for an unknown `formId`. A voided form's own
`user_id`/`tax_year`/`form_type` combination never regenerates a fresh
draft afterward — same locked-terminal-state behavior as `"approved"`/
`"filed"` in `upsertTax1099Draft`'s own guard.

**Unverified against a live vendor**: the OAuth2/JWT-signed request shape
(`worker/lib/seller-payouts-tax.js`'s `fetchTax1099EfilingToken` and the Create and
Transmit calls) has
been checked against TaxBandits' published developer docs a second time
(2026-09) — that pass found and fixed three bugs: `TAX_1099_EFILING_API_BASE`
pointed at the Sandbox *console* host instead of the Sandbox *API* host
(`testapi.taxbandits.com`), the JWS's `aud` claim needs the account's own
User Token (now `TAX_1099_EFILING_USER_TOKEN`, a new required secret) rather
than a placeholder string, and the JWS must be sent in a header literally
named `authentication` rather than `authorization`. Still, no session has
had real Sandbox credentials to exercise this against the actual API — treat
it as doc-verified, not call-verified, until the owner runs a real Sandbox
filing through it. The two host consts (`TAX_1099_EFILING_TOKEN_URL`/
`TAX_1099_EFILING_API_BASE`) are hardcoded to TaxBandits' Sandbox hosts, API
version v2.0.0 (#3517; tax year 2026 is v2.0.0 only; the Live pair is
`https://oauth.expressauth.net/v2/tbsauth` and `https://api.taxbandits.com/v2.0.0`).
The v2.0.0 Create body follows the vendor's v2.0.0 Create pages (payer under
`SubmissionManifest.ReturnHeader.Business` with `TINDetails`, a `Recipient`, the
amount in `NECFormData.NEC` / `KFormData.GrossAmt`). Assumptions to confirm on the
first real Sandbox filing: a payee's legal name is split on its last space into
`FirstNm`/`LastNm` (an unsplittable name is refused with a `400` before any vendor
call); a W-8BEN payee is sent as `TINType: "NA"` with no TIN; the payer's address
and contact are not sent; the OAuth scope Transmit needs is not asked for
explicitly. Create validates before anything is sent, so a wrong field name comes
back as a vendor error from Create, not as a bad filing.

**Domain whitelisting (#3517).** The vendor's Live API only accepts whitelisted
sources, and a Worker has no fixed outbound IP, so whitelisting is by *domain*
(confirmed by the vendor's developer support, 2026-11-11): in the vendor console
(Settings > IP/Domain Whitelisting > Add Domain) they generate a "Domain
Reference Id", which has to be sent in the `Referer` header of every call, on
both the OAuth URL and the API URL. It is the optional Worker secret
`TAX_1099_EFILING_DOMAIN_REFERENCE_ID`: when set, `fetchTax1099EfilingToken` and
`createTax1099Submission` and `transmitTax1099Submission` send it as `Referer` (and so does the admin connection
test); it is never logged or returned. It is optional in the Sandbox
(whitelisting is self-serve there) and required once the host pair is switched
to Live (`TAX_1099_EFILING_IS_LIVE`): Live without it answers `503` ("...domain
whitelisting reference is not configured on this server yet."). Learned from the
owner's first Sandbox run (2026-11-16): a Worker's outbound `fetch` delivers a
caller-set `Referer` to the vendor and the vendor accepted the handshake with the
id entered in lowercase (the vendor's console shows it in uppercase in one place).
Still to be learned, and what the connection test below now reports: whether the
vendor actually refuses a wrong id, what such a refusal looks like (status and
message), and whether the letter case of the id matters.

#### Testing note

`worker/commerce.test.js`'s "1099 form generation + admin review (#645)"
describe block (nested alongside "Tax summary (#612)"/"Tax-threshold
payout gate (#615)", reusing the same `createConnectedSeller`/
`makeRealMoneyPurchase` helpers) covers the `401`/`403` admin gate,
generating a `1099-nec` only once the $600 threshold is crossed, generating
a `1099-k` only once the $20,000 threshold is crossed, refreshing a still-draft
snapshot on regeneration while never touching an already-approved one,
rejecting an approval with no tax paperwork on file, rejecting a
double-approval and an unknown `formId`, and the approve endpoint's own
admin gate. A further #1147 test hard-deletes the payee's `users` row
directly (no real account-deletion endpoint exists yet — #1146 is still
in progress) after approval, then confirms `user_id` is `NULL`,
`payee_email`/`payee_tax_id_encrypted`/`payee_tax_form_type` survive on
the form row, the form still shows up in `GET` via its snapshot, and
`POST /:formId/file` reaches the "not configured" `503` rather than a
"no paperwork on file" `409` — proving it read the tax ID from the
snapshot, not a now-gone live row. Its nested "1099 e-filing transmission (#646)" describe block
covers `file`'s own admin gate, unknown/still-draft-form rejection, and the
`503` once a form is genuinely `"approved"` but e-filing isn't configured —
the only path this environment can actually exercise, same convention as
the existing Stripe/Didit test suites (`TAX_1099_EFILING_CLIENT_ID`/etc.
are never configured in local dev or CI).

### `GET /api/tax/efiling-connection-test`

Admin-only (`401` with no session, `403` for a non-admin). Added once the
owner set `TAX_1099_EFILING_CLIENT_ID`/`_CLIENT_SECRET`/`_USER_TOKEN` as
Worker secrets but before `TAX_1099_PAYER_NAME`/`_EIN` existed (no EIN/
business name registered yet) — `POST /:formId/file` above stays `503`
until all five are set, so this route isolates just the vendor OAuth
handshake (`fetchTax1099EfilingToken`) to let an admin confirm it works the
moment vendor credentials exist, independent of the platform's own payer
identity. `503` (`1099 e-filing vendor credentials are not configured on
this server yet.`) if any of the three credential secrets are missing.
Otherwise performs the actual OAuth handshake against TaxBandits' Sandbox
token endpoint and returns `{"connected": true}` on success, or a `502`
with the vendor's own error message on failure (a real credential/request-
shape problem, not a local validation gap). Side-effect-free and safe to
call repeatedly — no filing, no form, no user data touched, just the
stateless token exchange every real filing call would also need to make
first. When `TAX_1099_EFILING_DOMAIN_REFERENCE_ID` is set it also makes up to
two more handshakes (#3607), a second apart: one with the id's last character
changed, which sets `whitelisting` to `"enforced"` (the vendor refused it, and `refusal`
is `{ status, message }`, the vendor's own, with any echo of an id replaced by
`[id]`) or `"not_enforced"` (accepted); and, when enforced and the id has letters,
one with every letter's case flipped, which sets `referenceIdCase` to
`"insensitive"` or `"sensitive"`. The first, real handshake is the connection (#3643):
once it succeeds the route always answers `200` with `connected: true`. A probe the
vendor answers with a 5xx or a 429, or not at all, is "could not tell", never a
refusal and never a failure: `whitelisting` (or `referenceIdCase`) is `"unknown"`, and
`answer` (or `caseAnswer`) is `{ status, message }` for what the vendor said (`status`
is `null` when it said nothing). If the real handshake itself fails the route is still
`502` with the vendor's message and no probe is made. The ids themselves are never
returned. The admin page turns this into one plain sentence under the button.
Without an id configured the answer is still just `{ "connected": true }`. This is the "confirm the first real Sandbox call" step
`fetchTax1099EfilingToken`'s own comment and the "Unverified against a live
vendor" paragraph above call for, without requiring the owner's EIN/
business name to exist yet.

## D1 schema overview

The migrations currently create twenty main backend tables:

- `builders`: the shared dev-mode builder identity roster (see "Builders").
- `sellers`: a genuinely separate dev-mode identity roster for sellers (see
  "Sellers") — `catalog_templates.seller_id` references this, not `builders`.
- `catalog_templates`: placeholder product templates and minimum product
  metadata.
- `landlets`: dev landlet records, including greenbelt/claimed/generating
  status, class, polygon metadata, generation timestamps, and placeholder
  owner IDs.
- `placed_instances`: objects placed into a landlet from catalog templates,
  including any per-instance crop override (see "Extensible products (crop)")
  and legacy uniform Resize scale factor (see "Legacy per-instance Resize
  scale").
- `world_settings`: singleton dev world settings for circular expansion and
  shared world constants.
- `landlet_versions`: layout snapshot metadata (placement is fixed; products stay live, #797).
- `version_instances`: instance transforms captured within each snapshot.
- `landlet_candidates`: lightweight planned plots awaiting first circle overlap,
  with optional generated-ring membership.
- `landlet_candidate_rings`: atomic radial reservations for procedurally generated
  candidate bands, including boundary signatures that keep adjacent polygonal
  rings seam-compatible and optional parent links for derived ring chains.
- `notifications`: builder-facing notices, fired from a growing set of
  sources (dimension changes, auctions, purchases, friend requests,
  reviews, seller feedback, and more — see "Notifications" above for the
  current full list).
- `friendships`: one row per friend relationship between two builders,
  direction preserved, status `pending`/`accepted` (see "Friend requests"
  above).
- `higgles_earnings_events`: a per-event, timestamped higgle-earnings ledger
  per builder (see "Land cap" above), distinct from the running
  `builders.higgles_balance_cents` lifetime total.
- `bundles`: a builder's saved, named multi-item groups (see "Bundles" above).
- `sign_posts`: shopper-authored posts on a placed instance flagged
  `isCommunitySign` (see "Community signs" above), cascade-deleted with
  their instance, and also explicitly deleted (#1022) the moment that same
  instance is un-flagged (`isCommunitySign` set back to `false`) — not just
  on instance deletion — so a later reflag of the same instance never
  resurrects old posts.
- `calendar_events`: builder-authored events on a placed instance flagged
  `isCommunityCalendar` (see "Community calendar" above), cascade-deleted
  with their instance, and likewise explicitly deleted (#1022) on unflag.
  Optionally carries `scheduled_at`/`triggered_at` for the one-shot
  creative-tool trigger (see "Scheduled calendar events + creative-tool
  trigger" above).
- `product_reviews`: shopper-authored star ratings (+ optional text) on a
  catalog template (see "Product reviews" above), no opt-in flag needed,
  cascade-deleted with their template.
- `auctions`: land acquisition auction listings on a claimed landlet (see
  "Land acquisition auctions" above).
- `auction_bids`: bids placed on an auction, cascade-deleted with it.
- `purchases`: a permanent receipt of each simulated "buy" of a priced
  placed instance (see "Simulated purchases" above), including its full
  commission breakdown and an optional `refunded_at` (see "Refunds" above).
  `instance_id`/`template_id`/`seller_id` are deliberately not foreign
  keys — not cascade-deleted if the thing they reference is later removed.

Land candidates persist their precomputed minimum world-circle overlap radius.
World expansion uses its indexed value to avoid reading every distant pending
candidate before applying the exact polygon overlap check. Candidates created
before that migration retain a conservative zero value until updated, so they
cannot be skipped incorrectly.

Candidates also persist their maximum world-circle radius. Ring generation uses
the indexed radial bounds to reject overlapping annular bands without scanning
and decoding the complete candidate queue. The migration backfills this bound
for existing polygon and polygonless candidates.

Landlets likewise persist their maximum world-circle radius. Expansion uses it
to avoid reading completed generating plots that are still too far away to be
fully enclosed. Pre-migration landlets retain a null value and continue through
the exact geometry check, so existing plots cannot be skipped.

Indexes currently support category filtering, placed-instance lookups by
landlet/template, cursor-paginated landlet status/owner lookups, landlet
position lookups, and the one-claimed-landlet-per-builder rule.

Seed data includes:

- `starter-landlet`
- `placeholder-table`
- `placeholder-chair`
- `placeholder-tree`
- `brick`
- `door` (extensible along `x`, minimum 0.4m)
- `lumber-board` (extensible along `x`, minimum 0.1m)

## Private-preview access gate

**Off on the live site since 2026-12-15 (#5401).** The owner took the lock off by removing its Worker secret, so anyone can reach the sign-in
screen; a signed-out read of the world answers 401 and nothing of the world is used before the card-or-ID step ("Nobody uses any part of
higglehaven before the card-or-ID step"). The gate below is still in the code and comes back by setting `ACCESS_PASSPHRASE` again; this
section describes how it works when it is set.

Every request — pages, every `/api/*` route, `/uploads/*` — can optionally be
gated behind a single shared passphrase, entirely at the top of the Worker's
`fetch` handler in `worker/index.js`, before any of the routing described
above ever runs. The three exceptions are `POST /api/auth/stripe-webhook`,
`POST /api/auth/didit-webhook`, and `POST /api/auth/video-generation-webhook`:
Stripe's, Didit's, and Tripo's servers deliver these directly and can never
present the gate's cookie, so all three are exempted from the gate itself and
instead verify their own signature/HMAC on every request (see "Authentication"
and "Video-to-3D generation" below) — exempting them doesn't weaken the gate
for real users, since a request to any of these paths still can't do
anything without passing that check.

Configure it by setting the `ACCESS_PASSPHRASE` secret:

```
wrangler secret put ACCESS_PASSPHRASE
```

When that secret is unset (the default — local `wrangler dev`, the vitest
suite, and any deployment that never runs the command above), the gate is
skipped entirely and every route behaves exactly as documented elsewhere in
this file. Setting it activates the gate on the next deploy.

A visitor without a valid session sees a minimal login page (or, for
`/api/*`/`/uploads/*` requests, a `401 {"error": "Unauthorized"}` instead of
HTML) and must submit the passphrase via `POST /__access/login`. A correct
submission sets an `HttpOnly`, `SameSite=Lax` cookie containing an
HMAC-SHA256 token keyed by the passphrase itself (recomputed and compared on
every subsequent request — nothing is stored server-side, so rotating the
passphrase secret instantly invalidates every existing session).

This is a shared-passphrase gate for "let a few people see the preview," not
a replacement for the real per-user authentication described in
"Authentication" and "Authorization model" above — everyone behind it shares
one passphrase and one session shape, and it has no concept of the
`ownerBuilderId`/builder identity used elsewhere in this API. It's a
coarser, all-or-nothing layer that sits in front of that real system, not a
substitute for it: once past the gate, every route still enforces its own
per-user auth exactly as documented elsewhere in this file.

### Fleet access (Claude Code sessions)

A session of the project's Claude Code fleet can use the live site as its own
account, past the gate, without being given the passphrase (#3428, #3429). It
is off until the Worker secret `FLEET_ACCESS_KEY` is set (any long random
phrase); unsetting the secret turns it off again. The owner stores the same
value once as a network secret for host `higglehaven.com`, header
`x-fleet-key`, on the fleet's Claude Code environment, so the network proxy
adds the header and no session reads the value.

**Two keys (#3508).** Coding sessions can merge and deploy, and a shopper's
words to an assistant are untrusted text, so the two kinds of fleet session
must not be able to act as each other. A second optional Worker secret,
`ASSISTANT_ACCESS_KEY`, is stored as the `x-fleet-key` network secret on the
assistant environment **only** (and `FLEET_ACCESS_KEY` is not stored there).
Both keys pass the gate. Once `ASSISTANT_ACCESS_KEY` is set, `fleet-login`
accepts the coding key for `higglehaven<N>` names only and the assistant key
for `assistant-<name>` logins only; the other pairing is the same plain `404`
as a missing key, and creates nothing. While `ASSISTANT_ACCESS_KEY` is unset
there is one key and it signs in either kind (how it worked before the second
key existed), so set it, and move the assistant environment onto it, before
the first public shift. The two values must differ; wrong values are counted
against one budget per client IP.

- **The gate.** A request whose `x-fleet-key` header equals the secret
  (constant-time compare) passes the preview gate as if it held the `hh_access`
  cookie. The header is removed from the request before any other code sees
  it. A wrong value is counted per client IP (10 per 15 minutes, the same
  window as `/__access/login`) and the limit is checked before the comparison,
  so a spent budget stops guessing outright; a correct key is never counted.
  With the secret unset the header does nothing.
- **Its own rate-limit space (#3429).** A request that proved the key has its
  `cf-connecting-ip` rewritten to `fleet:<ip>` before any handler runs, so every
  IP-keyed bucket (`login:`, `purchase-finalize:`, `catalog-patch:` and the rest)
  counts fleet traffic separately from anyone behind the same address. Fleet
  sessions neither use up a real person's budget nor are limited by one. A caller
  cannot choose the prefix; it is added only after the key checks out. There is
  no count of real users anywhere in the admin API today, so there is nothing
  to exclude fleet accounts from; a new one must filter `users.is_fleet = 0`.
- **`POST /api/auth/fleet-login`** `{ "name": "higglehaven3" }`. Needs the key;
  `404` otherwise, so the route does not exist without it. `name` must match
  `higglehaven` plus one to three digits (a coding session) or be one of the
  assistant logins below (`400` otherwise). The first call
  creates the account (username = the name, `users.is_fleet = 1`, a
  non-deliverable `@fleet.invalid` email, no usable password, marked
  email-verified and age-attested because those checks only prove a mailbox
  and a person); later calls sign in the same one. Returns the ordinary session
  cookie. A name already held by a regular account is a `409`; the route never
  signs in as a real person.
- **Agent names (#3445).** There are two kinds of fleet account, both flagged
  `is_fleet`: coding sessions (`higglehaven2` to `higglehaven12`), which work
  behind the scenes and are ordinary avatars under their session names, and
  assistants, separate sessions whose job is to help people (owner decision
  2026-11-11). `worker/lib/fleet-agents.js` holds one mapping from an
  assistant's login name (`assistant-` plus the agent name in lower case) to the
  agent name shoppers see: Juniper, Clover, Fig, Sorrel, Maple, Tansy, Bramble,
  Moss, Basil, Fern and Sage, in the owner's rollout order. Fleet login sets the
  account's `username` (and its builder label) to the mapped name on create and
  on every login, so a change in the mapping applies at that login; a coding
  session has no entry and keeps its session name. The account is found by its
  `@fleet.invalid` email, not its username. All eleven agent names are
  reserved at signup (`409 Username is already taken`, ignoring case and
  surrounding space); session names stay open at signup, because
  `scripts/live-site.mjs --login local` signs up an ordinary account under one
  on a throwaway local instance. A mapped name a regular account already holds
  makes that login a `409` rather than a takeover (none did when the names were
  reserved).
- **Assistant presence (#3445).** In `GET /api/presence`, an avatar whose
  account is an assistant (a fleet account whose username is one of the agent
  names) carries `assistant: { name, busy }` (`busy` is whether it is helping someone, #3449). The key is absent for everyone else,
  coding sessions' accounts included, and is derived on the server from
  `users.is_fleet` and the username, never from anything a client sends. The
  Shop draws such an avatar with a collared shirt and a tag reading the name and
  the word "assistant". Nearby chat and the voice roster stay unlabeled for
  every sender, assistants included. (#3556: who just spoke in nearby chat is
  shown as a nameless speech mark over that avatar for a few seconds
  (`src/shop/speechCue.js`), only for a line that arrives while the Chat leaf is
  open; it carries no name, alias or id, and a muted sender raises none.)
- **Assistant shifts (#3449).** An assistant session has no browser, so it keeps
  itself on shift with `POST /api/assistant/heartbeat` (body `{ busy?: boolean }`;
  omitted keeps the last value; rate limited to 60 a minute). Only an assistant
  account may call it; a coding session's fleet account or an ordinary one gets
  `403`. While the newest heartbeat is under 90 s old (`assistant_shifts`,
  migration 0222) the assistant is added to `GET /api/presence` for a viewer
  standing on the landlet the server chose for it: public (greenbelt) land only,
  one landlet per assistant by its place in the agent list, on a ring around the
  landlet's centre so two never overlap. Once the heartbeat lapses it is simply
  absent. Not yet built: fog departure, client-seeded idle movement, the tap
  panel (#3447).
- **Where assistants stand (#3636).** `GET /api/assistant/standing` (signed-in
  builder) lists every assistant currently on shift (fresh heartbeat or inbox
  poll): `{ assistants: [{ userId, builderId, name, busy, landletId, x, y, z,
  heading }] }`, the spot being the one presence draws her at. Off shift, she is
  absent. The assistant window reads it on open and every 60 s, and when she is
  more than 30 m away shows "<Name> is standing on lándlet <id>." with a
  "Take me there" button that runs Go to Last Location's fade and landing to her
  spot. It is a convenience on the shopper's own account, never a spawn point.
- **What a fleet account cannot do.** It is never an admin (`admin-bootstrap`
  and `grant-admin` refuse it, and a trigger in migration 0211 rejects any
  write that would make it one). Its product flags are recorded with weight 0.
  It cannot file conduct or voice reports, or leave product reviews or seller
  feedback (`403`). It cannot buy while Stripe is in live mode (a `rk_live_` or
  `sk_live_` `STRIPE_SECRET_KEY`); test-mode purchases are allowed. Suspension
  and moderation apply to it like any account.
- **Its higgles are earned and never spent (#3597).** The fleet's own lándlet is
  paid like any builder's. Higgles leave a builder in exactly two places, and a
  fleet account is refused at both with `403`: `POST /builders/me/redeem` (cash
  out, before anything is claimed; the `GET` still reads the balance) and
  `POST /auctions/:id/bids` (a winning bid is the only debit a builder makes on
  purpose). There is no transfer between builders. A refund's clawback also
  debits, but it reverses a credit rather than spending, so it stays. Selling
  land (starting an auction) only credits, so it is allowed.
- **Selling side and rankings (#3597).** A sale of a product placed on a fleet
  account's lándlet goes through the ordinary purchase path: the builder's share
  (`builderShareCents`) is credited to `builders.higgles_balance_cents` with a
  `higgles_earnings_events` row, and the commission caps, holds and refund
  clawbacks key on `builder_id` and never read `users.is_fleet`, so nothing
  refuses or miscounts for a fleet builder (`worker/fleet-lot-sales.test.js`
  pins the credit). The only fleet checks on the money path are on the buyer
  (`createPurchaseCheckout` refuses a fleet buyer while payments are live) and on
  the two debits above. No ranking, leaderboard or top-builders surface exists
  today (reviews and seller feedback are per seller and a fleet account cannot
  leave them); a new one must filter `users.is_fleet = 0`.
- **Visibility.** Fleet avatars are visible to everyone like any other avatar
  until a launch decision says otherwise; there is no search by name in the
  app, so there is nothing to exclude from one.

This depends on `wrangler.jsonc`'s `assets.run_worker_first: true`. Without
it, Cloudflare serves static files (`/`, `/assets/*`) directly from the
`ASSETS` binding and never invokes the Worker's `fetch` handler at all, so
the gate would never see those requests.

## Assistant chat

A shopper can ask an assistant a question (#3447, part of #3444). An assistant
is a separate Claude Code session signed in as its own fleet account (a username
that is one of the agent names in `worker/lib/fleet-agents.js`; a coding
session's fleet account is not one). Nothing here calls a model: the answers
come from the assistant session itself, which polls its inbox below. The code is
`worker/lib/assistant-chat.js`; tables are in `migrations/0221`.

`GET /assistant-handbook.md` (#3800): a static file, public like the rest of the app's
assets, built from `docs/assistant-handbook.md` in the same deploy. Assistants'
shift programs fetch it so their handbook matches the deployed interface; if it
cannot be fetched they keep the copy pinned in their environment
(docs/assistant-environment.md).

Rules the endpoints keep:

- **One person at a time.** An assistant holds one open conversation and a
  shopper is in one; both are enforced by partial unique indexes. A busy
  assistant answers `409 { error: "<Name> is helping someone else right
  now.", assistantBusy: true }`; an assistant whose session has not checked in
  within 90 seconds answers `409 { error: "<Name> isn't on shift right now.",
  assistantOnShift: false }`. Both 409s also carry `freeAssistant`
  (`{ userId, name }` of another assistant who is on shift, has nobody open and
  is not blocked either way with this shopper, or `null` when nobody is free);
  the panel offers a tap to go to them (#3448).
- **Adults only (#5292).** The shopper must have passed the adult step by either
  route, card or government ID: the same rule as the door (`hasPassedAdultGate` in
  `worker/lib/adult-gate.js`), refused with `403` and `{ verificationRequired: true }`.
  The government-ID tier stays the gate for direct messages and voice between friends,
  not for help. A fleet account cannot start a conversation.
- **Blocks apply** to assistants as to anyone: a block either way is the same
  plain `403 "You can't message this person."`
- **Limits.** Shopper sends use nearby chat's budget (60 per 15 minutes); a
  refused send is a `429` carrying `limit` and `retryAfterSeconds`. A shopper
  message is at most 280 characters, an assistant reply at most 1000.
- **Idle and retention.** A conversation nobody writes in for 10 minutes ends
  (`endedBy: "timeout"`). The person's messages with the assistants, and the
  questions they left with their answers, are one thread (#3624): kept 30 days
  after the last message (`THREAD_KEPT_MS`), then deleted, and deleted with the
  account. A question nobody answered still expires after 7 days.
- **Untrusted input.** A shopper's words go only to the assistant's own inbox,
  as data. The one other place they are copied is the card an assistant files for
  the team (below), in a marked quoted block. The card's own note opens with an
  `UNTRUSTED:` line too, because the assistant's summary is written after talking with
  the public and can be shaped by them (#5296); the summary is made one line, so it
  cannot start a section of its own.
- **Cards per person (#5296).** At most 5 cards about one shopper are filed in a
  day (`ASSISTANT_CARDS_PER_SHOPPER_PER_DAY`, counted from `assistant_card_followups`),
  on top of the assistant's own 10 escalations per 15 minutes. The sixth is a `429`
  with `limit` and `retryAfterSeconds` and a sentence the assistant can tell the person;
  a left question stays as it was.

### Shopper side (any signed-in account)

- `POST /api/assistant-chat/start` `{ assistantUserId, text }`: opens a
  conversation with the first message. `201 { conversation, messages,
  replyWaitSeconds }`. `404` if that account is not an assistant.
- `GET /api/assistant-chat/current?afterSeq=<n>`: the caller's conversation (open,
  or ended within the last 30 minutes) and the messages after the cursor, each
  with a `seq`. Without a cursor it also returns `history`: the earlier part of
  the thread, oldest first, newest 50 at most: messages from earlier conversations
  and left questions (`questionId`, `questionStatus`) with their answers, each
  `{ sender, text, createdAt, authorName? }`, leaving out the open conversation sent
  alongside. Also `assistantOnShift` and `replyWaitSeconds` (how long the panel
  waits before saying a reply is taking a while and offering to leave the
  question; the number comes from here, never a second copy in the client).
  `{ conversation: null, messages: [], history }` when there is none.
- `POST /api/assistant-chat/send` `{ text }`: a follow-up. `409 { conversationEnded }`
  if it has ended.
- `POST /api/assistant-chat/end`: the shopper ends it. Idempotent.
- **Leaving a question (#3448).** When no assistant is free (the 409s above), the
  shopper can leave the question instead of walking away empty-handed. "Wait in
  line" and "leave a question" are one thing: the question is the shopper's place
  in line, and it stays queued until an assistant answers it or the shopper
  withdraws it, up to `keptDays` (7) days, after which it expires and the shopper
  is told. Closing the panel keeps the place. Table `assistant_questions`
  (`migrations/0223`); one active question per shopper (a partial unique index).
  - `POST /api/assistant-chat/question` `{ text }`: same adult-only gate, same
    280-character limit and send budget as `start`; a fleet account cannot. `409`
    if the shopper is in a live conversation or already has a question waiting
    (that one comes back as `question`). `201 { question, assistantsOnShift,
    keptDays }`.
  - `GET /api/assistant-chat/question`: the shopper's latest question, or
    `{ question: null }`. `question` is `{ questionId, text, status, createdAt }`
    plus `position` (1 is next; only while `waiting` or `claimed`) or, once
    answered, `answer: { text, answeredAt, assistantName }`. `status` is
    `waiting`, `claimed` (an assistant is reading it), `answered` or `expired`.
    `assistantsOnShift` is how many assistants are on shift, so the panel can say
    nobody is on the floor right now.
  - `POST /api/assistant-chat/question/close`: withdraws a question still in line,
    or closes an answered or expired one once read. Idempotent.
  - An answer is stored, so a shopper who left reads it when they next open the
    panel, and one quiet notification ("<Name> replied.", #3624) tells them: never
    one per answer (an unread one from the same assistant is that one), and
    `GET /api/assistant-chat/question` returning an answered question marks it
    read, since the shopper is looking at the answer. The panel folds an answered
    or expired question into the thread and closes it itself. Unanswered questions
    expire after `keptDays` days; the thread (answered ones included) is kept 30
    days.

### Assistant side (assistant accounts only; others get `403`)

- `POST /api/assistant-inbox/heartbeat`: marks the assistant on shift.
- `GET /api/assistant-inbox/next`: one small read for the idle loop, and it
  keeps the assistant on shift. Returns one of `{ conversationId, shopper:
  { label }, message, history }` (a waiting shopper message, handed over exactly
  once, with up to 20 earlier messages), `{ ended: { conversationId, endedBy } }`
  (a conversation ended without the assistant, told once), `{ question: {
  questionId, shopper: { label }, text, askedAt } }` (#3448: with nothing live to
  do, the oldest question left for the assistants, handed to this assistant
  atomically and once; an assistant holding one takes no second, and one it does
  not answer within 15 minutes goes back in line; a question from someone with a
  block either way is skipped), or `{ idle: true }`.
- **A database error on any assistant-inbox route is `503`, never `409` (#5238).**
  A failure inside these routes that is not one of their own refusals answers `503`
  `{ error, retryAfterSeconds: 5 }` and is logged (`assistant inbox failed`, the route
  and the database's own message, never shopper text), so a shift program can tell a
  busy database from a refusal and retry instead of stopping. Before this, a UNIQUE
  failure came out as the generic `409 That already exists.`
- **Has this assistant met this person? (#3531)** Each of the three hand-overs
  above (a message, a left question, a handover) also carries `firstContact`
  (true when this assistant has never answered this shopper, so it should
  introduce itself as an AI, and only then) and `lastSpokeAt` (when it last did,
  or `null`). The fact is its own small table, `assistant_contacts`
  (`migrations/0226`, keyed on `user_id`: which assistant, which shopper, first and
  last time it answered; no message text), set when the assistant replies or
  answers a left question, so it outlives the 30-minute message retention. It is
  dropped 30 days after the assistant last spoke to that person, after which they
  are a stranger again (`CONTACT_KEPT_MS`). The first message of a conversation,
  and a left question, also carry `earlier`: up to 20 of the latest messages
  between this assistant and this shopper from earlier conversations, while those
  messages still exist. Nothing is retained longer for this. Whether an assistant is
  an AI is never conditional on any of this: it says so whenever asked.
- `POST /api/assistant-inbox/questions/:id/answer` `{ text }` (at most 1000
  characters), and `POST /api/assistant-inbox/questions/:id/escalate`
  `{ summary }` (as for a conversation; the quoted field holds the question).
  Only the assistant it was handed to may call them (`404` otherwise); an answer
  to a question already taken back or handed elsewhere is `409 { questionClosed }`.
- `POST /api/assistant-inbox/conversations/:id/reply` `{ text }`.
- `POST /api/assistant-inbox/conversations/:id/end`.
- `POST /api/assistant-inbox/conversations/:id/handover` `{ toAssistantUserId? }`
  (#3448): passes an open conversation to another assistant. With no target the
  server picks one who is on shift, has nobody open and is not blocked either
  way with the shopper. `200 { handedOver: { conversationId, to: { userId, name } } }`.
  One atomic update moves it only if the target has nobody open. `409` when the
  conversation has ended (`conversationEnded`), nobody is free
  (`noFreeAssistant`), or the named target is busy (`assistantBusy`), off shift
  (`assistantOnShift: false`) or blocked with the shopper (`assistantBlocked`);
  `404` for a conversation that is not this assistant's or a target that is not
  an assistant; `400` for naming itself. Migration `0224`.
  The new assistant's `GET /api/assistant-inbox/next` then returns, once and
  before anything else, `{ handover: { conversationId, shopper: { label },
  fromAssistant, history } }` (the last 20 messages; unread shopper messages in
  it count as delivered, so nothing is handed over twice). The shopper's
  `GET /api/assistant-chat/current` shows the new assistant as
  `conversation.assistant`, plus `conversation.handedOver: { at, fromName }`
  (`null` for a conversation never handed over), and each assistant message
  carries `authorName` so the log keeps naming who wrote what.
- `POST /api/assistant-inbox/conversations/:id/escalate` `{ summary, kind? }`: for what an
  assistant cannot do itself (a refund, a dispute, an account's standing, a report
  about someone). Files a `kind: "feedback"` Control Room card whose note holds the
  assistant's summary and, added by the server from what the shopper actually
  wrote, their last few messages under `QUOTED FROM THE SHOPPER (untrusted
  text...)`. `201 { cardId }`. `kind` is `problem`, `suggestion` or `question`
  (#3532); left out it is `question`, anything else is a 400. It is in the card's
  title (`From assistant Juniper (problem): ...`) and a `Kind:` line of its note,
  so the fleet can tell a bug from an idea. The same field is taken by
  `POST /api/assistant-inbox/questions/:id/escalate`.

### The assistant's shift programs (#3458)

An assistant session has a shell and these two programs, nothing else (no
repository, no browser, no credentials beyond the live site's gate, which the
session's network proxy adds). Both sign in through fleet login as
`assistant-<name>` (`--name juniper`), print one JSON line and never print a
cookie or a header. `--url` defaults to the live site; a local server needs
`LIVE_SITE_FLEET_KEY` set to its throwaway key.

- `node scripts/assistant-shift.mjs --name juniper`: goes on shift, then polls
  `GET /api/assistant-inbox/next` every 5 seconds (`--poll`, at most 30, so the
  90-second shift window never lapses) and **exits with the reply on stdout**:
  a shopper message (`{ conversationId, shopper, message, history }`), a
  conversation that ended without the assistant (`{ ended }`), or
  `{ "idle": true, "reason": "time limit" }` after `--max-seconds` (default 55
  minutes) so the session simply runs it again. It costs no model time while it
  waits. A 5xx, a 429 or no answer is retried; five in a row, or any other
  refusal, exits 1 with one plain line on stderr.
- `node scripts/assistant-reply.mjs --name juniper reply|end|escalate|handover
  <conversationId> [--text "..."] [--kind problem|suggestion|question]`: `reply` posts an answer, `end` ends the
  conversation, `escalate` files the team card (`--text` is the assistant's own
  summary; the server adds the shopper's words in the quoted field), `handover`
  passes the conversation to another assistant who is on shift and free (the
  server picks one and answers 409 if nobody is; the next assistant's shift
  program prints it as `{ handover }`).
  `answer-question` and `escalate-question` do the same for a left question by its
  `questionId`, which the shift program prints as `{ question }` (#3448).
  `escalate-question` also needs `--say "..."` (#3748): what the person reads.
  `POST /api/assistant-inbox/questions/:id/escalate` takes `{ summary, kind, say }`,
  refuses a call without `say` (400), stores `say` as the question's answer
  (`status = 'answered'`, the same quiet "replied" notice) and files the card in
  that one call, and answers `409 { questionClosed }` for a question that is no
  longer waiting. A 5xx on sign-in or on the call is retried once by the reply
  program; a 4xx never is.

`--text` is typed into a shell command line, so the program refuses it (before
any request) unless it is one line of at most 1000 characters made only of
letters, digits, spaces and `. , ; : ! ? ' ( ) / -`: never a double quote,
dollar sign, backtick, backslash or line break. An assistant session does not
run these from `scripts/`: the environment's setup script installs them, read-only
and checksummed, in `/opt/assistant` (docs/assistant-environment.md), and
`node scripts/assistant-environment.mjs briefing --name juniper` prints the
briefing with those exact commands filled in.

## Frontend integration notes

- The current API already matches the frontend's Z-up placement convention via
  `x`, `y`, `z`, and `rotationZ` response fields.
- `id` is returned alongside `instanceId` on placed instances for compatibility
  with existing local instance handling.
- Frontend code should treat backend persistence as the source of truth once the
  API is available, with any offline/local fallback kept intentionally separate.
- Real per-user auth is already built and live — see "Authentication" and
  "Authorization model" above. The optional private-preview gate (off on the live site since 2026-12-15) is a
  separate, coarser layer in front of that: it controls who can reach the
  API at all, but every route behind it still enforces its own per-user
  identity, permissions, and ownership checks exactly as documented
  elsewhere in this file.

## Frontend-only navigation (Shop / Build / Sell)

Shop, Build, and Sell are the three peer top-level views, switched via the
always-visible `#mode-nav` (main.js, not a backend concept). Shop is the
default landing view — a fresh load or a plain browser refresh goes straight
into it, no login gate first, matching how it's always worked (`enterShopMode`
needs no `builderId`). Build now requires a real, logged-in account (see
"Builders") and a claimed landlet, so switching into it runs the same
login/claim flow bootstrap() always ran, just deferred until the nav is
actually clicked instead of unconditionally at startup. Sell only needs
its own seller identity — a genuinely separate one from a builder's, not
reused (see "Sellers" and "Managing extensibility" above) — so it opens as
a plain overlay on top of whichever of the other two is currently active,
no builder identity, mode switch, or claimed landlet required (just the
same login requirement, independently).

Shop and Build are different enough scene setups (per-world absolute
coordinates + flight controls vs. one landlet's local coordinates + build
gizmos) that switching between them goes through a full page reload rather
than a live in-place teardown/rebuild — a deliberate choice, not an
oversight: a live teardown/rebuild between two scene setups this different
was judged riskier than the reload's brief flash. `sessionStorage`'s
`higglehaven.startMode` carries the *next* mode across that one reload;
it's consumed once bootstrap() reads it, so an unrelated refresh with
nothing set always falls back to Shop.

## Frontend-only account menu

docs/SPEC.md §1's "Visual brand direction": "clean, minimalist, simple ...
using expanding/collapsing menus to keep persistent on-screen chrome to a
minimum." The Log In/Notices/Friends/Settings buttons (originally Identity
in place of Log In, back when a free-text dev-mode picker stood in for
real accounts — see "Builders") used to be four independent always-visible
pills across two screen rows (top-left). They're now one collapsed
`#account-menu-toggle` pill that expands `#account-menu-panel` — a small
dropdown holding the same four buttons as plain rows — freeing an entire
row of screen space in the common case where none of them are actually
being used.

**Notices/Friends/Settings are otherwise unchanged** — same IDs
(`notifications-btn`/`friends-btn`/`settings-btn`), same click handlers,
same modals, just normal-flow rows inside the panel instead of independent
`position: fixed` pills. The former `identity-btn` slot is now
`account-auth-btn`, opening `#auth-modal` (real login, or the logged-in
account panel — see "Authentication") instead of the old picker. This
matters for `SHOP_HIDDEN_BUILDER_UI_IDS` (main.js). **Notices and Friends
are shown in every mode, Shop included (#3550)**: they were hidden in Shop
when they were builder chrome, which left friend requests, direct messages
and notices (such as an assistant's answer to a left question) unreachable
where people are. They are hidden only in the signed-out access-gate state
(`showShopAccessGate`). The login button, Settings, and the menu toggle
itself are visible in every mode too.

A small red dot appears on the collapsed toggle whenever either badge
inside has an unread count — pure CSS
(`#account-menu:has(#notifications-badge:not([hidden])) #account-menu-toggle::after`),
reusing the same `:has()` technique `body:has(#catalog-picker.visible)`
already relies on elsewhere in this file, so it needs no separate JS
bookkeeping beyond the badge `hidden`-attribute toggles
`refreshNotificationsBadge`/`refreshFriendsBadge` already do. The panel
closes itself once any row inside is clicked (each opens its own modal, so
there's no reason to leave the menu open behind it), or on any outside tap.

### Testing note

Every e2e test that used to click `#identity-btn`/`#notifications-btn`/
`#friends-btn`/`#settings-btn` directly now calls `openAccountMenu(page)`
(`e2e/helpers.mjs`) first to expand the panel — Playwright's `.click()`
requires a target to actually be visible, and a row inside a collapsed
(`display: none`) panel isn't. Tests that only ever *waited* for
`#identity-btn`/`#account-menu-toggle` to become visible as a "Build mode
finished loading" sync point (never clicked it) wait for
`#account-menu-toggle` instead, which carries that same
always-in-the-DOM-once-Build-mode-loads property real login didn't change.

## Day-night cycle — removed (fixed bright daylight instead)

docs/SPEC.md §1 originally called for a "shared, compressed 4-hour cycle
(1 hour each: daylight, dusk, night, dawn)." **This has been removed** (not
merely disabled) at the explicit direction of the product owner: a dark
"night" phase read as ominous rather than the lighthearted, bright,
whimsical feel this world is going for, and cycling through three
different lighting conditions put an unreasonable burden on builders to
make their space look good in all of them. The world is now fixed at
permanent bright daylight.

What used to exist: `src/dayNightCycle.js` (a small, dependency-free
phase/color-interpolation module, with its own `src/dayNightCycle.test.js`
coverage) and `updateDayNightLighting()` in `src/main.js`, called every
`animate()` frame to retint `ambientLight`/`sunLight`/`scene.background`
and the Shop-mode wall/dome backdrop against a real-wall-clock-driven
phase. Both files are deleted; `ambientLight`/`sunLight`/`scene.background`
are now just set once, permanently, to what used to be the cycle's own
"daylight" keyframe values — so the lit look itself didn't change, only
the fact that it never stops being this. The Shop-mode wall/dome tint
(previously retinted per frame to match) needed no equivalent fix: their
material's default (unset) color is white, identical to the daylight
keyframe's ambient tint they were being retinted to anyway.

The `world_settings.day_cycle_hours` D1 column and its `dayCycleHours`
field on `GET/PATCH /api/world` are deliberately left in place — removing
a column is a real migration, and an unused-but-harmless field is a far
smaller cost than a schema change purely to tidy up after a frontend
feature removal. Nothing reads or writes it from the frontend anymore.
Revisiting a day-night cycle later (the removal is about the *current*
lighthearted-brand direction, not a permanent architectural decision)
would mean re-adding the frontend piece, not a new migration.

## Frontend-only Shop-mode world boundary

Shop mode's world is bounded by a wall (a cylinder at the gap-free coverage
radius — see `computeGaplessWorldRadius`'s own comment for why that can be
smaller than the world's administrative `radiusM`, especially in sparsely-
generated dev data) capped by a dome, so the world reads as fully enclosed
rather than open-topped. Both share one continuous vertical color gradient
— pale ground-green at the wall's base, through a hazy horizon blend right
at the wall/dome seam, up to a deeper sky blue at the dome's own apex —
painted as vertex colors (`paintVerticalGradient` in main.js) rather than a
texture, so the seam between the two meshes is exactly continuous rather
than approximately matched. The intent is a horizon that recedes into
atmospheric haze and open sky, not a wall the world visibly stops at.

The dome's rise above the wall is independent of the wall's own radius (a
non-uniform mesh scale, not a geometry rebuild) and grows on its own if
anything loaded anywhere in the world is ever discovered taller than it
currently clears (`growShopDomeIfNeeded`, called as each Shop-mode landlet's
instances load in) — reactive to what's actually been loaded so far, not a
global precomputed guarantee, since Shop only loads a landlet's instances
once the camera gets near it.

Shop's "zoom" (mouse wheel / pinch) is a pure camera-lens FOV change, not a
dolly — the camera never actually moves closer or farther, so there's no
clipping-through-geometry risk that would otherwise argue for a narrow
range. The FOV spans 6&deg; (roughly 10x magnification versus the 60&deg;
default) to 100&deg; (past human peripheral vision into genuine ultra-wide
territory).

The camera is also kept a real clearance distance back from the wall's own
radius (`SHOP_WALL_CLEARANCE_M`, scaled down for a small gapless world but
never below `SHOP_WALL_CLEARANCE_MIN_M`) — separate from, and much larger
than, the small `SHOP_WALL_MARGIN_M` overlap that only exists to hide the
ground/wall seam. Standing right up against the wall and swinging the
camera from straight down back up past horizontal could let a viewer
glimpse past it: at a grazing, near-tangent angle the wall's own
paper-thin, single-sided geometry doesn't reliably cover the view the way
a real solid wall would. Real clearance keeps that grazing angle out of
reach of normal look input.

## Frontend-only default avatar and third-person walking

Shop mode gives the shopper a visible body (docs/SPEC.md §2's default
avatar — "a single, standard, deliberately non-gendered avatar assigned
instantly at registration") instead of a bodiless free-flying camera. No
modeled-and-rigged character asset exists yet, so `createShopAvatar` in
`src/main.js` builds a plain placeholder from primitives — capsule torso,
sphere head, cylinder limbs — rather than loading a GLTF. Reskinning it
with a real asset later is a `createShopAvatar` rewrite, not a redesign of
anything below.

Movement is real ground-based walking, not free flight: the move input (a
drag on the world, #3650; the keyboard on a desktop) changes `shopAvatarPosition` (the avatar's own feet position, clamped to
the ground plane) at `SHOP_WALK_SPEED_M_S`/`SHOP_RUN_SPEED_M_S` (1.8/4.4704
m/s, docs/SPEC.md §2's confirmed speeds) rather than moving the camera
directly. There's no separate run input — the drag's own deflection
(0..1) doubles as intensity, linearly interpolating between the two
speeds, so a full push runs and a gentle nudge walks. The same deflection
drives `updateShopAvatarPose`'s walk-cycle: swing amplitude and cycle speed
both scale with it and ease back to a neutral standing pose (rather than
snapping) once the finger lifts.

Input is touching the world (#3650, `src/shop/worldGestures.js`): a finger that
drags from the left half of the screen walks (a stick placed wherever it lands, full speed at
`FULL_DEFLECTION_PX` of travel), one that starts on the right half looks (each works alone and the
two work together; the half a finger lands on decides, not which went down first), and a
double-tap anywhere takes off or lands. A drag that starts on the bud, a leaf, a product card or the
flying arrows belongs to them, not to the world. A tap that does not move stays a click, read by
the world's tap handler. The first use of each gesture dispatches a
`higglehaven:world-gesture` event on `window` (`detail.kind` is `walk`, `look`
or `fly`) for the bud's first-visit hint. Touch and pen only; a mouse keeps the
keyboard and wheel.

The camera is no longer the player — it's a third-person rig that orbits a
fixed `SHOP_CAMERA_FOLLOW_DISTANCE_M` around a point roughly at the
avatar's own head height (`positionShopCamera`, `SHOP_CAMERA_ANCHOR_HEIGHT_M`),
subtracting the current look direction from that anchor. Looking down
swings the camera up and back over the avatar's shoulder; looking up swings
it down and in toward the avatar's own back — the standard over-the-
shoulder feel, with no separate collision pass: `clampShopCameraHeight`
(shared with the avatar's own ground clamp) and the wall-radius clamp
(`clampShopRadius`, called for both the camera's position and the
avatar's — but with each passed its own, deliberately different max
radius, `shopMaxRadiusM()` vs. `shopAvatarMaxRadiusM()`; see #1595) still
catch the rare look angle that would otherwise dip the camera underground
or swing it past the world wall.

## Frontend-only flight

docs/SPEC.md §2's flight — `updateShopFlight`/`toggleShopFlight` in
`src/main.js` drive a small state machine (`shopFlightState`: `'grounded'`
| `'takingOff'` | `'flying'` | `'landing'`) over `shopFlightAltitudeM`, the
avatar's own altitude (mirrored onto `shopAvatarPosition.z` every frame in
`updateShopMovement`, which the existing camera-follow logic already tracks
for free since it's relative to the avatar's position).

Trigger: a double-tap on the world (#3650, `bindWorldGestures`; the bird
button it replaced is gone), or a double-press of `Space` (desktop, via a
`keydown` listener requiring two presses within
`SHOP_FLIGHT_DOUBLE_PRESS_WINDOW_MS` (400ms) rather than one). Both are
double gestures because a single press or tap does other things (a tap
inspects a product; `Space` is an ordinary key) and must never launch the
player by accident. Takeoff ramps `shopFlightAltitudeM` from 0 to
`SHOP_FLIGHT_HOVER_START_ALTITUDE_M` over `SHOP_FLIGHT_TAKEOFF_DURATION_S`
(spec's "~1s lift"); landing reverses that over
`SHOP_FLIGHT_LANDING_DURATION_S` (spec's "~2s reverse") from whatever
altitude the player was actually at (`shopFlightLandingStartAltitudeM`,
captured the instant landing starts). Both ramps are smoothstep-eased, not
linear. Once actually `'flying'`, a press-and-hold Up/Down pair
(`#shop-vertical-controls`, shown only while airborne via a `shop-flying`
class on `<body>`) climbs/descends at `SHOP_FLIGHT_VERTICAL_SPEED_M_S`,
clamped between a low floor and the same dynamic dome ceiling the camera's
own height clamp already respects (`clampShopCameraHeight`'s formula) —
**not** literally the spec's 500m, since this world's wall/dome backdrop
was never built for a sky that tall; see `SHOP_FLIGHT_SPEED_EXPONENT`'s own
comment in `src/main.js` for why that's a deliberate scope boundary for
this pass, not an oversight.

Horizontal flight speed follows the spec's altitude/speed curve
(`flightSpeedMultiplier`): "each doubling of altitude ≈ 50% more max ground
speed" fixes the curve's shape as a power law with exponent log2(1.5); the
spec's own two data points — "~10x walking speed near building-height" and
"up to ~100x at max altitude" — anchor it and land almost exactly on the
spec's own 500m figure when solved, a strong signal this is the intended
curve rather than an arbitrary fit.

Two spec details are deliberately not built, both because they're
inherently about *other players* seeing you, and this is still
single-player only (docs/SPEC.md §9's phase-4 multiplayer presence hasn't
landed): "flying avatars are invisible to other users" (so takeoff/landing
here are pure altitude ramps, no fade — there's no one else to fade for)
and "occupied landing spots offset to nearest open space" (nothing exists
yet to occupy a spot with).

**Every-spawn rotating aerial shot** (#1175, docs/SPEC.md §1/§2: "new users
spawn zoomed-out in flight mode above the world," and every login sees a
"slow clockwise rotating aerial shot at a random location") —
`enterShopMode` in `src/main.js` spawns straight into `'flying'` at a fixed
starting altitude (`SHOP_SPAWN_START_ALTITUDE_M`) on **every** Shop-mode
entry, not just a first-ever visit, skipping the `'takingOff'` ramp
entirely (that ramp is for a player-initiated toggle mid-session, not this
spawn). The spawn location is random — a radius drawn uniformly between 0
and `shopMaxRadiusM()` (the camera's own wall-clearance-bounded max
radius — not `shopAvatarMaxRadiusM()`, since this is about framing the
opening orbit shot, the same reasoning that bounds the camera itself; see
#1595) and a random starting angle —
and the avatar immediately begins a slow clockwise orbit around the world
center at that fixed radius, always facing the center as it goes
(`updateShopSpawnRotation`, `SHOP_SPAWN_ORBIT_ANGULAR_SPEED_RAD_S`). The
camera's own look direction (`shopYaw`) doubles as the orbit's angle
throughout, since "facing the center" and "the orbit position" are the
same angle at every point on the circle. The camera's pitch is set to
`-SHOP_MAX_PITCH` for this shot (see #1591 — the default grounded pitch,
~7deg down, left the camera looking at the horizon/wall ring rather than
down at the world from `SHOP_SPAWN_START_ALTITUDE_M`). The orbit ends the instant the
shopper gives any navigation input — a joystick deflection, a vertical
flight button, or a fly-button tap (`stopShopSpawnRotationForNavigation`,
checked every frame in `updateShopMovement` and once directly in
`toggleShopFlight`) — after which normal flight/movement control takes
over exactly as if the avatar had spawned in place.

**"Go to Last Location" button** (#1176, docs/SPEC.md §1: "'Last
Location' is offered as a choice, not automatic default") — shown
(`#shop-last-location-btn` in `index.html`) during the rotating spawn
orbit above, but only when `GET /api/presence/me` (above) returned a real
last-known position for this shopper; never shown at all otherwise (a
brand-new account, or one that's never entered Shop mode before, simply
has nothing to offer — not escalated as a product decision, since there's
nothing ambiguous about it). Two independent things end it:

- **Clicking it** (`startGoToLastLocation`): stops the spawn orbit (plain
  `stopShopSpawnRotation`, not the navigation-flavored wrapper below —
  choosing this button is not "navigating on your own," so it must never
  start the auto-hide countdown) and hides the button immediately, then
  runs a fade-out/teleport/fade-in sequence (`updateGoToLastLocation`,
  `SHOP_LAST_LOCATION_AVATAR_FADE_S` each way) that fades every material
  in the avatar's own group to invisible (`setShopAvatarOpacity` — skips
  the AFK sprite, which already drives its own opacity independently),
  jumps the avatar and camera to the last-known position while fully
  faded out, fades back in, then automatically hands off to the ordinary
  `'landing'` flight state — the exact same descent-to-ground/obstruction-
  top code (`updateShopFlight`) a manual fly-button landing already uses,
  not a parallel implementation. No further input is needed or honored
  mid-sequence: real joystick/look input is ignored for its duration
  (`updateShopMovement`'s own `shopGoToLastLocationPhase` guards) rather
  than being allowed to fight a predetermined teleport.
- **The shopper navigating on their own instead** — ignoring the button
  and giving real navigation input (the same input that ends the orbit
  itself) starts a `SHOP_LAST_LOCATION_BUTTON_HIDE_DELAY_S` (5-second)
  countdown, after which the button fades out — a real CSS opacity
  transition (`#shop-last-location-btn.visible` in `index.html`), not an
  instant hide, per the owner's own explicit request. This path goes
  through `stopShopSpawnRotationForNavigation`, a thin wrapper around
  `stopShopSpawnRotation` that also starts the countdown (only once, and
  only when a button is actually showing) — used everywhere a real
  navigation input stops the orbit, so the click path above (which calls
  the bare `stopShopSpawnRotation` directly) is the one deliberate
  exception.

## Frontend-only avatar idle animation

Idle animation (docs/SPEC.md §2: "context-aware idle state machine (sit,
lean, stand) after inactivity, with randomization") — `updateShopAvatarIdle`
covers "stand" only: after `SHOP_IDLE_DELAY_S` with no move-joystick input,
a subtle whole-body weight-shift sway (`shopIdleSwayYawOffset`, added on top
of `shopYaw` when the avatar's own facing is set) plus an occasional head
turn (`headPivot.rotation.z`, its own pivot separate from the body so it can
turn independently) ease in. Both the sway period and the head-turn
target/interval are re-rolled at the end of their own cycle rather than
shared or fixed, so idle motion never repeats identically. Ends the instant
real movement resumes — a hard cut (`shopIdleBlend` snaps to 0), not an
ease-out, since a lingering sway would read as the avatar fighting the
player's own input. "Sit"/"lean" are still open — both need a real
interaction-target concept (e.g. a chair prop with an occupancy slot) that
doesn't exist yet.

## Legacy per-instance Resize scale

Build mode once had a "Resize" gizmo mode — a real uniform scale for a
placed instance, entirely separate from Trim's per-axis `crop`, for a model
whose own source came in at the wrong physical size entirely. It's been
removed (found via backlog audit, #404): the world is meant to be populated
at each product's real, seller-declared size, not resized ad hoc per
placement, so there's no `#mode-resize` button, no scale gizmo, and no
percentage input anywhere in the frontend today.

`mesh.userData.scale`/the instance's `scale` field still exists purely as a
read compatibility path: any instance saved *before* the removal that
carries a non-`1` value keeps rendering at it (`createMeshForInstance`
applies it via `object.scale.setScalar(...)`), and `scale` still factors
into `meshDimensions()` alongside `crop` so collision/bounds-clamping/
stacking see such an instance's real (scaled) footprint. There's no UI path
left to set a new value — only to keep honoring one an instance already
has.

## Frontend-only alignment assist

docs/SPEC.md §3's "Alignment assist: snap-with-escape model — transient
guide near an alignment opportunity, continued movement releases it,
pausing commits it." Purely frontend, touches no persisted state beyond
whatever an ordinary Move drag was already going to write — there's
nothing here for the backend to know about.

Only applies to a single selected item's own Move (translate) drag, not a
group move — a group move already has its own collision/bounds-clamping
logic (`resolveGroupAxisDelta` and friends), and layering alignment
snapping on top of that too was a lot more moving parts for a feature this
deliberately simple isn't worth the risk to. X/Y only, not height — height
alignment (resting on top of another item) is what `snapToSurfaces`
already does.

While dragging, the moved item's own min/center/max along each axis are
compared against every *other* placed item's own min/center/max
(`alignmentTargets`/`findAlignmentSnap` in `src/main.js`) — both computed
as a plain axis-aligned box from `meshDimensions`, ignoring rotation, the
same simplifying assumption the group-move bounds clamp already makes for
every placed item. The closest pair within `ALIGNMENT_SNAP_M` (0.05m — the
spec's own words, "conservative starting threshold, tune via
playtesting," apply literally to this constant) snaps the dragged item's
matching edge/center exactly onto the target, and a dashed magenta guide
line spans the landlet at that coordinate for as long as the snap holds.

The "continued movement releases it, pausing commits it" half is
hysteresis, not velocity tracking: once snapped, the position stays frozen
at the snapped value as long as the *raw* (unsnapped) drag request stays
within a second, wider `ALIGNMENT_RELEASE_M` (0.15m) of the held target —
only once the raw request drifts past that does it let go and start
tracking the pointer directly again (immediately eligible to find a fresh
snap on the very next frame). This is what keeps a snap reading as a
magnet with some real grip instead of flickering on/off right at one
threshold. Alignment assist runs last in the drag pipeline, after the
landlet-bounds clamp and `snapToSurfaces`' own collision resolution — it
only ever nudges within whatever room those two already left, never
contests them for it.

No automated test covers the drag-triggered snap itself, for the same
reason Trim's own drag *handle* doesn't (see "Extensible products (crop)"
above, "Dragging the Trim gizmo") — simulating a precise TransformControls
drag headlessly is fragile on its own terms, and this project's e2e suite
already avoids it in favor of an equivalent non-drag write path where one
exists. Alignment assist has no such equivalent (there's nothing to type
into a field), so it was instead verified manually: two items placed at
known coordinates via the API, a real mouse drag on the Move gizmo,
reading the resulting synced position back out. That pass confirmed the
snap engages exactly on an edge match, holds through several more small
mouse movements, and correctly releases once the drag genuinely moves on
— all three of the behaviors this section describes.

## Ground/flooring products

docs/SPEC.md §3: "placing a specific real flooring/sod product replaces
[the default grass] within that footprint." A seller opts a catalog
template into this behavior via `metadata.flooring: true` (checked by
`isFlooringTemplate()` in `src/main.js`), toggled by a plain "Flooring" /
"Flooring ✓" button on each row of the Seller modal — the same
immediate-PATCH pattern the row's other action buttons already use, not a
collapsed panel with its own Save step, since it's a single boolean rather
than a numeric form like Extensibility or Edit Size.

True texture-masking of the shared ground mesh within an arbitrary
footprint — so a placed sod patch actually looks like grass blending into
the surrounding grass, or a placed tile patch looks like tile — is a real
rendering problem on its own and out of scope here. Flooring instead
always renders as a thin, flat, tinted slab (`FLOORING_THICKNESS_M` =
0.02m, `template.color`) at true ground level, ignoring the template's own
declared height and (if it has one) its uploaded model entirely. This is
the same simplification a placeholder colored box already stands in for
any product with no real model — "this patch of ground is now this
product," not a faithful render of it. `createMeshForInstance` gives
flooring its own short-circuited code path for this reason: no model
loading, no crop/extensibility, no legacy uniform-scale handling, since
none of Trim/Resize apply to a flat ground patch.

The one subtlety worth calling out: `meshDimensions()` — the single
function `clampToLandlet`, collision resolution (`resolveByAxis`), the
group-move bounds clamp, and alignment assist's own half-extent
calculation all read for "how big is this placed mesh" — has to agree a
flooring mesh is genuinely thin, not whatever height the seller declared
for the (unused, for flooring) full-size model it was uploaded from. That
special case is made once, inside `meshDimensions()` itself, rather than
at each call site: `isFlooringTemplate(template)` short-circuits it to
return the fixed `FLOORING_THICKNESS_M` for height regardless of the
template's own dimensions. Getting this wrong is exactly the bug this
feature originally shipped with during testing — `clampToLandlet`'s own
minimum-z floor (`height / 2`) used the crate template's real declared
height before this fix existed, which forced a flooring instance's z up
to 0.5 instead of resting at 0.01 flush with the ground. Fixing
`meshDimensions()` itself, rather than patching `clampToLandlet` alone,
is what keeps every other consumer of "how tall is this mesh" correct too.

Flooring is free to move in X/Y like any other placed item, but the Move
gizmo's Z (blue) arrow is prevented from lifting a "patch of ground" up
into the air: the `objectChange` handler's single-mesh branch pins
`resolved.z` to `FLOORING_THICKNESS_M / 2` whenever the dragged object's
template is flooring, after alignment assist and the landlet-bounds/
collision clamp have already run.

Covered by `e2e/flooring.test.mjs`: marks an uploaded template as
flooring via the Seller modal toggle, places a tree, then places the
flooring instance by tapping directly on the tree's own screen position
(a normal item tapped there would rest on top of the tree via
`snapToSurfaces`) and reads the persisted instance back from the API to
confirm its z lands at the thin ground thickness rather than stacked on
the tree.

## Frontend-only camera navigation (free-look with nothing selected)

Build mode's camera is an `OrbitControls` instance orbiting `controls.target`.
With a product selected, a one-finger rotate re-centers `target` onto that
product's own position right as the rotate begins (`getSelectionPivot`/
`beginTargetTween`) — rotating then orbits at the real distance to that
product, and reads as "look around the thing I'm inspecting." With
*nothing* selected, there's no product to recenter onto, and orbiting
around whatever `target` was last left at (wherever panning or an earlier
selection put it — an essentially arbitrary point) felt difficult and
disorienting: the whole scene visibly swings around a point that isn't
where the builder is actually looking.

**Two earlier fixes were tried and reverted**, both raycasting a stand-in
pivot for this case (once from the gesture's start point, once from the
screen's center) — each fixed the disorientation but introduced a new
problem: the raycast target rarely matched wherever `target` already was,
so the very start of a rotate visibly jumped the camera. The current fix
takes a different approach entirely, matching the request that produced
it: make a one-finger drag with nothing selected feel like Shop mode's own
look controls (camera position never moves, only facing direction
changes) — but by continuously canceling out the relevant part of
OrbitControls' own behavior, rather than replacing OrbitControls with a
second, parallel camera controller the way Shop mode has one.

Mechanically: every `controls` `'change'` event fired during such a drag
restores `camera.position` to exactly where it was when the drag began
(`freeLookAnchorPosition`), and moves the otherwise-invisible `target` to
sit a fixed distance directly ahead of that anchored position along the
camera's (just-rotated) facing direction. Orbiting around a point defined
as "wherever is `lastKnownDistance` ahead of the camera" is, mathematically,
indistinguishable from a pure look-in-place rotation — OrbitControls is
still the one moving things, just around a target that tracks the camera
instead of a fixed world point. This needed to stay *sticky* through
`enableDamping`'s post-release coast-down (`freeLookActive` is deliberately
not cleared on `pointerup`/`pointercancel`, only once a genuinely different
gesture — a pan/dolly, or a rotate that lands on a real selection — is
confirmed), otherwise the last few damped frames of every free-look drag
would snap back to orbiting the stale target for an instant right at the
end. A stray wheel-driven dolly or a fresh touch gesture starting during
that coast-down both explicitly clear `freeLookActive` first (a
`window`-level `capture: true` listener for wheel, since it never fires a
`pointerdown`; the ordinary `pointerdown` counter for touch/mouse) so
neither gets wrongly pinned in place by a flag left over from the previous
drag. Panning and dolly-as-fly-forward (see below) are untouched by any of
this — only the rotate gesture's behavior changes.

With nothing selected, scrolling/pinching is a *dolly* converted into a
*truck*: `controls.target` is continuously redefined as "wherever is
`dollyDelta` ahead of the camera" too, so zooming in never gets stuck
approaching a fixed focus point — it's flying forward, the same as a
walk/fly-camera tool elsewhere. This existing behavior (`MAX_FLY_TARGET_DISTANCE_M`-
clamped so it can't fly the target arbitrarily far from the landlet) is
unchanged by the free-look fix; the two are mutually exclusive per event
(`!freeLookActive` guards it) since they only ever apply to genuinely
different gestures.

### Testing note

Not covered by the automated e2e suite — real camera drag gestures aren't
simulated anywhere in this project (see "Frontend-only alignment assist"
above for the same limitation). Verified manually: a temporary
`page.evaluate` + synthetic `pointerdown`/`pointermove`/`pointerup`
dispatch sequence (no lasting `window.__debug*` hook needed, since
`camera`/`controls` are reachable for inspection without one) confirmed
`camera.position` stays fixed to within floating-point noise across a
multi-step rotate with nothing selected, while `camera.quaternion` visibly
changes; that selecting a product mid-session still recenters and orbits
it normally afterward; and that a wheel-zoom immediately following a
free-look drag flies forward/backward rather than snapping the camera back
to the drag's anchor position.

## Frontend-only Measure

A one-shot ruler for a question none of the placement tools answer on their
own — "is this stack of `Wall - White` courses exactly 10 feet high?" is
easy to eyeball wrong and tedious to work out from individual item heights
by hand. `#toggle-measure` (in the same panel as Multi-Select) is its own
exclusive mode, entirely separate from the Move/Rotate/Trim/Resize gizmo
row and from Multi-Select — turning it on exits whichever of those is
active (see `exitMultiSelectMode`/`exitMeasureMode` in `src/main.js`), and
switching to any of them exits Measure in turn. It touches no persisted
state at all — purely a frontend visual aid, nothing it does is ever sent
to the server.

While it's on, a tap sets a ruler point instead of selecting anything: the
first tap places point A, the second places point B and shows the result.
Each tap resolves to a 3D point via the same "a placed item's own surface
wins over the bare ground beneath it" raycast `handlePlacementClick`
already uses for tap-to-place (see `resolveMeasurePoint`) — so a point can
land precisely on, say, the top face of a stacked course, not only ever on
the ground plane underneath everything. Two small spheres mark the picked
points and a dashed line joins them (`measureMarkerA`/`measureMarkerB`/
`measureLine`) for a few seconds of visual confirmation of what was
actually measured, not just its number.

**Either endpoint can be dragged afterward** to adjust a measurement
without starting over — grabbing and moving point A or B re-resolves a new
3D point under the finger on every `pointermove` (the same
`resolveMeasurePoint` raycast) and live-updates the marker, the line, and
the result text. This is a small dedicated `pointerdown`/`pointermove`/
`pointerup` sequence (`draggingMeasureMarker`/`measureMarkerAHit`/
`measureMarkerBHit` in `src/main.js`), not routed through
OrbitControls/TransformControls at all — a measurement has no undo/
persistence story, so it doesn't need either's machinery, just
`controls.enabled = false` for the drag's duration so a one-finger drag
on an endpoint doesn't simultaneously rotate/free-look the camera
underneath it (see "Frontend-only camera navigation" below for what a
plain one-finger drag does instead). Each visible marker has a larger,
invisible companion sphere (`measureMarkerAHit`/`...BHit`, radius 0.18m
vs. the visible marker's own 0.06m) that's actually raycast against for
grabbing it back — a precise hit against the small visible sphere alone
would be an unreasonably exacting target on a touchscreen. The
`pointerdown` hit-test is registered on `window` with `capture: true`
rather than directly on the canvas, for the same event-ordering reason
"Frontend-only camera navigation" below registers its own wheel listener
that way: OrbitControls attaches its own `pointerdown` handler to the
canvas in its constructor, long before this code runs, and two listeners
on the same element always fire in *registration* order regardless of
capture/bubble — only a capture-phase listener on an ancestor is
guaranteed to see (and act on) the event first. A native `click` can still
fire after a small enough drag despite this; `measureMarkerWasDragged`
suppresses that click from also being read as "place a new point here."

A tap anywhere else once a measurement is already complete (both A and B
placed) starts an entirely fresh one, exactly as before — this only
applies once dragging isn't the more natural way to adjust it.

The result — straight-line distance, plus its X/Y/Z breakdown — is shown in
`#product-info` (which Measure repurposes for its own status text the whole
time it's on; `updateSelectionUI`'s own `measureMode` branch leaves that
element alone while hiding the gizmo row, the same "selection persists,
UI just steps out of the way" hand-off Multi-Select already gets), each
length formatted through the existing `formatLength`/Units machinery so it
reads in whichever of meters or feet Settings has picked, and recomputed
identically (`updateMeasureResultText`) whether the second point was just
placed or an existing endpoint was just dragged. The X/Y/Z breakdown
matters because two taps meant to land exactly one above the other rarely
do in practice — reading Δz directly means a slightly off-center second
tap still measures the intended height correctly instead of forcing a
re-measurement.

### Testing note

No automated coverage — this is exactly the kind of real-camera/real-touch-
gesture behavior nothing else time- or camera-driven in this app has
automated coverage for either (see "Frontend-only alignment assist" above).
Verified manually: a temporary `window.__debugVerify` hook exposing
`measurePointA`/`measurePointB`/the marker meshes/`controls` (removed
before committing, confirmed via `grep`) confirmed dragging endpoint A
moves only that point (B stays put), `controls.enabled` is `false` for the
duration of the drag and back to `true` immediately after release, the
result text reflects the new position once the drag ends, and both
endpoints survive the drag's trailing `click` (i.e. it doesn't get read as
"place a new point" and clear the measurement).

## Frontend-only settings (Units)

`src/settings.js` holds a small `localStorage`-backed preference —
`higglehaven.units`, `'m'` or `'ft'` — set from the Settings modal's General
tab (four tabs exist: General/Shop/Build/Sell; only General has a control
today, the rest are placeholders reserved for future settings). This is
purely a display/input convenience: every length is still measured,
persisted, and sent to the API in meters exactly as described above. Ft
mode only changes how a length is *formatted* for reading (the Trim
field's unit suffix, the Seller modal's dimension/minimum-length text) and
how a typed number is *parsed* back into meters before it reaches any
`crop`/`metadata.extensible` value sent to the server.

## Custom model uploads (not covered above)

Two additional routes exist outside the CRUD endpoints described above, added
to support builder-uploaded photogrammetry/scanned models rather than only
the built-in catalog:

- `POST /api/models` — accepts a `.glb` file as `multipart/form-data` (field
  name `file`), validates it (glTF 2.0 header, declared file length, chunk
  boundaries, required JSON metadata chunk, a 20MB hard size cap,
  and a live application-level 8GB total-R2-storage cap), stores it in the
  `MODELS` R2 bucket under a SHA-256 content-addressed key, and returns
  `{ modelUrl, sourceName, sizeBytes, deduplicated }`. Re-uploading identical
  validated bytes returns the existing immutable object with `200` and
  `deduplicated: true`, without consuming storage headroom or repeating the
  full storage scan. New objects return `201`. Unauthenticated on purpose
  (an upload alone doesn't register a catalog product — see below — so
  there's no owner to spoof), but rate-limited per client IP (see "Rate
  limiting" above) since each call can still burn shared storage headroom.
  The returned `modelUrl` is then used
  as-is in a normal `POST /api/catalog` call to register the product — upload
  and catalog registration are two independent steps. Catalog creates and
  updates validate `/uploads/` model URLs against live R2 metadata and return
  `400` rather than storing a reference to a missing upload. Built-in `/models/`
  URLs and external catalog URLs are unaffected by this upload-specific check.
- `GET /api/models` — **admin-only** (`requireAdmin`, `403` for a logged-in
  non-admin, `401` for no session — same bar as the world/land-candidate
  tooling above). Not a builder/seller-facing endpoint, so it has no business
  enumerating every uploaded (including unregistered, in-progress) model to
  an ordinary session. Lists uploaded R2 models without returning their
  bodies. Results contain `modelUrl`, `sizeBytes`, `etag`, `uploadedAt`,
  `deletable`, and sorted `referencedByTemplateIds`. `referencedAsTierBy`
  (#3414) lists `template <id> mid|far` / `product <id> mid|far` for an object
  that is a product's reduced model, so the admin storage view shows what it is
  for; it counts toward `deletable` like every other reference. Reference metadata is
  resolved with one bounded D1 query for the R2 page, allowing cleanup
  tooling to distinguish safe deletions without probing each object.
  `referencedByTemplateIds` covers a catalog template's `model_url` **or**
  `image_url` matching it (#774) — the same `MODELS` bucket also holds
  content-addressed product thumbnails (`POST .../thumbnail` below), which
  are tracked only through `image_url`. Two further fields,
  `referencedByVideoJobIds` and `referencedByControlRoomIds` (#1644/#1655/
  #1696), cover the same bucket/URL scheme being written by
  `video_generation_jobs.model_url` and `control_room_tasks`/
  `control_room_replies.image_url` respectively; `referencedBySuspendedSnapshotIds`
  (#3058) lists still-pending suspended-seller snapshots (neither restored
  nor cleared) whose retained `template_image_url` is this image —
  `deletable` is `true`
  only when all of these reference lists are empty, not just
  `referencedByTemplateIds`.
  Listings use a `limit` from 1 to 100, and return the R2-backed opaque
  `nextCursor` for the next page. This is a dev inventory for finding
  uploads that can be reclaimed.
- `GET /api/models/storage` — **admin-only**, same bar as `GET /api/models`
  above. Scans the paginated R2 metadata inventory and reports `usedBytes`,
  `objectCount`, the application-level `capBytes`, `availableBytes`, and
  `utilizationRatio`. This exposes the same live storage accounting enforced
  before uploads, without downloading object bodies.
- `POST /api/models/cleanup` — **admin-only** (`requireAdmin`, `403` for a
  logged-in non-admin, `401` for no session — same bar as the world/land-
  candidate tooling above). Deletes up to `maxDeletes` unreferenced uploads
  (`1`–`100`, default `100`) after scanning bounded R2 pages and resolving each
  page's catalog references in one D1 query. The response reports
  `targetModelUrls`, `targetCount`, `reclaimedBytes`, and whether the scan
  reached the end of the bucket. Objects are collected before the bulk delete
  so deleting them cannot invalidate an in-progress R2 cursor. Immediately
  before that delete (not only during the earlier per-page scan), the full
  target set is re-checked against `catalog_templates` in one more query, and
  any object referenced by a template created in the meantime is dropped
  from the response and left alone — narrowing (not eliminating; R2 and D1
  aren't a single transaction) the window for a template creation racing
  this cleanup. Both the initial scan and this final re-check match against
  `model_url` **or** `image_url` (#774), so a live product thumbnail is
  never treated as unreferenced. Set boolean `dryRun` to `true` to return the same proposed
  targets and reclaimed-byte total without deleting anything (including that
  same final re-check); the response echoes `dryRun`. Rate-limited to 20 calls
  per 15 minutes per admin (`model-cleanup:<adminUserId>`, see "Rate limiting"
  above) — #2668, matching the convention every other admin mutation in this
  file already follows (this endpoint and the raw `DELETE /uploads/:key`
  below were the two exceptions until then).
- `GET /uploads/:key` — serves a previously-uploaded model's bytes back out of
  R2 (not the `ASSETS` static bundle, since only the built-in models ship as
  build assets). Responses are cached indefinitely (`immutable`) since upload
  keys are never reused. `HEAD` is also supported for metadata-only checks, and
  matching `If-None-Match` requests receive `304 Not Modified`. Other methods
  receive `405 Method Not Allowed`.
- `DELETE /uploads/:key` — **admin-only**, same as `POST /api/models/cleanup`
  above (checked before the referenced-model check below, so an unreferenced
  upload still isn't deletable by its own uploader). Removes an unreferenced
  upload from R2 so dev model iterations do not permanently consume the
  application storage allowance. Uploads still referenced by a catalog
  template return `409`; delete the catalog template first. Missing uploads
  return `404`. The referenced-model check runs as the very last step before
  the actual R2 delete (after confirming the object exists), narrowing the
  window against a template referencing this model being created in
  between. Like the listing/cleanup endpoints above, the referenced-model
  check matches a catalog template's `model_url` **or** `image_url` (#774)
  — and, same as `GET /api/models`'s own `referencedByVideoJobIds`/
  `referencedByControlRoomIds` fields, also `video_generation_jobs.model_url`
  and `control_room_tasks`/`control_room_replies.image_url` (#1644/#1655/
  #1696); any of these five matching also returns `409`, not just a
  catalog-template reference, and so does a pending suspended-seller
  snapshot's retained image (#3058). `GET`/`HEAD` above
  stay unauthenticated — serving an
  immutable, content-addressed model back out is not a mutation. Rate-limited
  to 20 calls per 15 minutes per admin (`uploaded-asset-delete:<adminUserId>`,
  see "Rate limiting" above) — #2668.

Both require an R2 binding named `MODELS` (see `wrangler.jsonc`).

## Video-to-3D generation

#1619 (sub-issue of #1616 — "In-app video-to-3D model generation", docs/SPEC.md):
backend async job handling for turning a seller's walkaround-video stills
into a real, placeable `.glb` model, via [Tripo3D](https://developers.tripo3d.ai/)'s (the international platform, `https://openapi.tripo3d.ai/v3`: dollar prices, paid through Stripe; the China site, `developers.tripo3d.com`, has its own separate keys and is not used, #4079)
V3 multiview-to-model API. The frontend is responsible for extracting a
handful of still frames from the seller's recorded video client-side (no
provider #1617's own research evaluated accepts raw video directly, and
Cloudflare Workers has no video-decoding capability to do this
server-side) and submitting them to the endpoint below; turning a finished
job's `modelUrl` into a placeable catalog product is the pipeline-wiring
sub-issue's own job, the same way `POST /api/catalog/concept-image` above
only ever turns a prompt into a stored image URL and leaves placement to
the frontend.

### `POST /api/video-generation-jobs`, `GET /api/video-generation-jobs/:jobId`, `POST /api/auth/video-generation-webhook`

`POST /api/video-generation-jobs` is session-gated (`requireSessionBuilder`,
`401`/`403` without a verified session) and kicks off an async Tripo
generation job for the requesting builder. Request body is
`multipart/form-data` with up to four fields named `front`, `left`, `back`,
and `right` — each an image file (PNG, JPEG, or WebP, 10MB cap per image),
one per view Tripo's multiview model accepts. `front` is required and at
least one other view must also be present (`400` otherwise — Tripo itself
rejects a job with fewer than 2 images). Each provided image is uploaded to
Tripo's own file-upload endpoint to obtain a `file_token`, then a single
`POST /v3/generation/multiview-to-model` call kicks off the real job pinned
to Tripo's `v3.0-20250812` model version (pinned rather than "latest" so a
provider-side default change can't silently alter output quality/cost out
from under this integration). The call also sends `face_limit: 50000` (the top
of Tripo's own web/mobile range) and `texture_quality: "standard"`, so the
result stays well under the 20 MB model cap (#4122: an uncapped result was
30 MB); `compress` is not sent, because a meshopt GLB cannot be read by our
loader yet. Response (`201`):

```json
{ "jobId": "job-<uuid>", "status": "processing" }
```

`503` if Tripo isn't configured on this deployment (`TRIPO_API_KEY` unset).
Rate-limited per builder (real, non-trivial per-call cost, ~$0.20-0.30/
generation per #1617's own research) — same reasoning as
`POST /api/auth/didit-verification-session` above. Two concurrent requests
from the same builder (a double-click, two open tabs) can never both reach
Tripo's own billed task-create call — an atomic reservation
(`idx_video_generation_jobs_one_pending_per_builder`, migrations/0119)
ensures only the winner calls out; the loser is simply handed back the
winner's already-in-flight job (same `{ jobId, status }` shape, `200`).
**Self-healing (#1782):** a reservation that never progresses past
`status = 'pending'` within two minutes (a crash between the reservation
landing and either Tripo's task-create call succeeding or the request's
own catch block deleting it — a CPU-limit kill or isolate eviction, not a
thrown exception the catch would see) is cleared automatically on the
builder's next call, the same self-healing
`POST /api/auth/didit-verification-session` already does for its own
analogous reservation. Without this, the one-pending-per-builder guard
above would otherwise block that builder from ever starting another job
— or self-deleting their account — indefinitely.

**Lost-task_id visibility (#1886):** the real, billed Tripo task-create
call happens *while* the reservation is still `pending` — it only flips to
`processing` once `provider_task_id` is persisted afterward. Two distinct
failure windows can discard that result: the self-healing sweep above
clearing a `pending` row that was actually mid-flight (a hard kill, not a
thrown exception), or the request's own catch block deleting the
reservation after a transient D1 write error on the same `UPDATE` that
persists `provider_task_id` — in the latter case specifically, i.e. after
Tripo has already returned a real `task_id` and billed the call. Neither
case is currently prevented or retried (that's a separate, still-open
owner-judgment call on retry/cost policy) — but both are now recorded as a
durable `admin_action_log` row (`action_type: 'video_generation_stale_reservation_swept'`
or `'video_generation_task_id_lost'`, `admin_user_id: null` since no admin
acted) rather than only reconstructable by reading code, so this is
queryable/alertable on going forward.

**Credit gate (#1993):** each call spends one of the calling builder's own
`video_generation_credits` (earned by collecting a credit orb — see
"Credit orbs" below) before ever reaching Tripo. `402` with a human-
readable, honest-budget message ("No free model-generation credits
available right now…") if the builder has none; nothing is spent on this
path. The spend and the balance check are one atomic `UPDATE ... WHERE
video_generation_credits > 0` — the same race-safe "check and spend in one
statement" shape `checkRateLimit`'s own `INSERT ... WHERE` uses just above.
The refund policy: a credit is refunded if the request turns out to have
lost the concurrent one-pending-per-builder race above (no new job
actually started, so nothing was really spent) or if the outbound Tripo
call itself failed or never returned a `task_id` (never billed). Once
Tripo's task-create call has returned a real `task_id`, the credit is
also returned (#2970, owner decision 2026-11-05) when the job ends in a
failure that is not attributable to what the builder submitted: Tripo
`failed` / `cancelled` / `expired`, Tripo reporting success with no
output file, a finished model that cannot be stored (after the retry
bound), and the 15-minute processing-timeout cron sweep. The builder is
told once, by an in-app notification and by the job's `error` text. The
one case that keeps the credit spent is Tripo `banned` (a content-policy
rejection of the builder's own video), so the filter can't be probed for
free. The refund and the job's move to `failed` are one atomic D1 batch
guarded by `processed_at IS NULL`: whichever of the webhook, a status
poll, or the sweep arrives first both refunds and fails the job, and any
later arrival (including a late success) changes nothing, so a job
refunds at most once and a refunded job can never complete. Whether the
platform absorbs the provider's dollar cost of a failed call is a
separate question (#1618).

`GET /api/video-generation-jobs/:jobId` is session-gated and returns the
current state of one of the requesting builder's own jobs (`404` if the
job doesn't exist, `403` if it belongs to a different builder):

```json
{ "jobId": "job-<uuid>", "status": "processing", "modelUrl": null, "error": null }
```

**A refusal from the provider is never passed on (#5269).** When the provider refuses a create call (its account is out of
balance, a limit, anything else), `POST /api/video-generation-jobs` answers `503` with `code: "service_unavailable"` and our own
sentence: "Model generation isn't available right now. This is a problem on our side, not with your video or your credits. Your
credit has not been used." The credit is refunded as before (no task was billed). The provider's own message is never in the
response; when the refusal is about balance, one `video_generation_provider_out_of_balance` row (at most one a day, with the
provider's message in its detail) is written to the admin log so the owner sees it without a seller hitting it.

Every answer also carries `createdAt` (the job's own start time, so a seller who reloads or opens Sell on another device sees
the right elapsed time) and, while the job is still in flight, `stage` (#5269): `"sending"` (our row exists, the provider has no
task yet), `"waiting"` (the provider has it queued) or `"making"` (it is working), plus `progress` (a whole number 0 to 100)
only when the provider's own task reports one, clamped, never invented. Nothing else of the provider's task object is passed on.
A finished or failed job carries no `stage`.

`status` is `"pending"` (reserved locally, not yet confirmed with Tripo —
only possible if the create call died mid-flight), `"processing"`,
`"complete"` (`modelUrl` populated, in the same `/uploads/models/<sha256>.glb`
shape `POST /api/models` produces — see "Custom model uploads" above), or
`"failed"` (`error` populated with a human-readable reason). While still
`processing`, this reconciles directly against Tripo's own task-status
endpoint (rather than only trusting the webhook below to have already
landed), so a builder isn't stuck reading "processing" if the webhook is
slow or never arrives — the same `GET .../didit-verification-status`
reconcile-on-poll pattern above. Rate-limited per-builder while a job is
still processing, generously sized around the frontend's own poll cadence
across one generation attempt (which can take up to ~2 minutes per #1617).
On a successful reconcile, the resulting model is downloaded from Tripo's
own (third-party, time-limited) output URL and re-stored content-addressed
in the same `MODELS` R2 bucket `POST /api/models` writes into, counting
against the same `MAX_TOTAL_STORAGE_BYTES` cap via the same
`reserveStorageBudget`.

`POST /api/auth/video-generation-webhook` is Tripo's own server-to-server
delivery of a job result (`task.completed`/`task.failed`) — unauthenticated
(no session cookie to check), verified instead via an HMAC-SHA256 signature
over `${t}.${rawBody}` (`Tripo-Webhook-Signature` header, formatted
`t=<unix>,v1=<hex>`, keyed by `TRIPO_WEBHOOK_SECRET`), `401` on a missing or
wrong signature. `503` if `TRIPO_WEBHOOK_SECRET` isn't configured.
Idempotent against a repeat delivery for the same job — only the first
delivery (webhook or a status poll, whichever gets there first) applies the
resulting `status`/`modelUrl`.

#### Testing note

Same shape as `STRIPE_SECRET_KEY`/`DIDIT_API_KEY`/`OPENAI_API_KEY` elsewhere
in this file: `TRIPO_API_KEY`/`TRIPO_WEBHOOK_SECRET` are Worker secrets never
configured in local dev or the automated test suite, so a real Tripo call is
never attempted during tests — covered up to the `503` these endpoints
return when unconfigured, not beyond it. The exact Tripo request/response
field names above come from https://developers.tripo3d.ai/ (checked against its docs for the upload, task and webhook shapes on 2026-11-23; not
independently exercised against a live account by this change) — worth a
smoke test against a real `TRIPO_API_KEY` once one is configured for this
deployment. A model costs 30 credits, $0.30, as sent today (H series, multiview, standard texture).

### `GET /api/admin-items-outside-landlets` (#4198, admin only)

A read-only list of the placed items whose footprint stands outside their own lándlet's outline
(`landlets.polygon_json`, in the lándlet's own coordinates), shown in the dashboard's Landlet overrides panel as
"Items off their lándlet". Answers `{ checkedItems, outsideItems, landlets: [{ landletId, name, owner, items,
outside, examples: [{ instanceId, product, x, y }] }] }`, only for lándlets with something outside (at most five
examples each). The footprint is the item's width and depth (crop and scale applied; flooring uses its template's
raw size) turned by its rotation about the vertical axis, against the outline scaled to the item's height;
`shared/landlet-outline.js` holds the one definition. Nothing is moved or removed. Built for today's size (one pass
over every owned lándlet's items, no paging).

The same rule now guards writes (#4198): `POST /api/instances`, `PUT /api/instances/:id` and the batch save refuse, with
`400` "extends outside lándlet … outline", an item whose footprint (same definition) is off its lándlet's outline, after
the older square check. Only items whose position, size, level, lándlet or product changed are re-checked, so an item
already standing off the outline does not block saving something else; a lándlet with no usable polygon keeps the square.

### `GET /api/admin-voice-relay` (#4955, admin or look-only admin)

The one line the dashboard's first panel shows about the voice relay (the coturn server on Google Cloud that
`GET /api/voice/ice-config` hands out as `TURN_SERVER_URL`). Returns `{ configured, state, checkedAt, lastOkAt,
failingSince }`: `configured` is whether `TURN_SERVER_URL` is set; `state` is `answering`, `refused`, `timeout`, `error`
or `not_configured`, or `null` before the first check; the three times are ISO strings or `null`. Nothing is personal in
it, so a look-only admin may read it; any other caller is refused (401/403).

The row (`voice_relay_health`, migration 0262, one row, nothing else kept) is written by the scheduled handler, which
asks no more often than every fifteen minutes (it runs every ten, so in practice every other run): a TCP connection to
the relay's host and port (coturn listens on TCP 3478 as well as UDP; `turns:` uses TLS on 5349) and a STUN binding
request over it, with a five second limit. **What it proves:** the server is up and speaking STUN at that address.
**What it does not:** that UDP relaying works, or that the credentials do (a Worker cannot open UDP). Each change of state
writes one admin log row (`voice_relay_state`, no admin user: `from`, `to`), never one per check; there is no email and
no other alert channel. With no `TURN_SERVER_URL` the check is skipped and the state is `not_configured`.

### `GET /api/admin-video-jobs`, `POST /api/admin-video-jobs/:jobId/check` (#4122, admin only)

The dashboard's Video-to-3D jobs panel. The list returns the latest 50 jobs, newest first: `jobId`, `status`,
`createdAt`, `finishedAt`, `username`, `message` (what the builder was told), `detail` (why it failed, admin
only: `reason` is one of `download_refused`, `too_big`, `not_a_glb`, `no_model_url`, `store_error`, plus the HTTP
status, byte count, content type, the validator's message and the keys the provider's output held) and `canCheck`.
`detail` is stored in `video_generation_jobs.failure_detail` (migration 0234) and is never part of
`GET /api/video-generation-jobs/:jobId`. The list also carries `providerOutOfBalanceAt` (#5269): the time of the
latest `video_generation_provider_out_of_balance` admin-log row if it is less than a day old, else `null`; the panel
shows a line when it is set. The provider's own words stay in that log row and are not returned.

`POST .../check` is for a `failed` job that reached the provider. It reads the provider's task (no charge) and runs
the same download, size and GLB checks the save step runs, writing no model; it records the finding as the job's
`detail` (`would_save_now` when saving would work) and one admin-log row (`video_job_result_checked`). The job's
status and the builder's credit are not changed. Refused with 403 for a non-admin, 404 for an unknown job and 409
for a job that did not fail or never reached the provider.

`GET /api/admin-video-jobs/attempts` (#5397, admin or look-only admin): "Model attempts", the latest 100 attempts
newest first, read from what the server already keeps, with no migration. Each is `{ jobId, username, startedAt,
finishedAt, stage, seconds, message, product }`. `stage` is `waiting` (the job is queued), `making`, `failed`
(`message` is the sentence the seller was told; the provider's own words stay in the admin log), `finished` (a model
exists and nothing has followed yet), `product_made` or `abandoned` (finished more than a day ago and no product
followed). `product` (`{ templateId, name, priceCents, imageUrl, createdAt, removed }`) is the first product the same
seller created after the job finished and before their next attempt, the closest thing the server keeps to "what happened
next", with its own picture as the small still; `null` when none. `counts` is `{ last7Days, last30Days }`, each
`{ started, finished, failed, abandoned, products }`. Usernames only: no email, no video, no pixels. Each attempt also carries `steps`
(`[{ step, at }]`, in order; `[]` when the page noted none): the steps only the browser knows, see below. The dashboard view is #5399.

`POST /api/video-attempt-events` (#5398, any signed-in person, `202`): the page notes one named step of a model attempt,
`{ attemptKey, step, jobId? }`. `attemptKey` is made by the page when the seller picks a video (8 to 64 characters of
`a-z`, `0-9`, `-`); `step` is one of `video_chosen`, `views_shown`, `view_changed`, `sent`, `sizes_reached`, `size_typed`,
`sides_set_apart`, `turned_with_rings`, `left_before_sending` (anything else is `400`); the `sent` step carries the `jobId`
of the job just started, which ties the attempt's steps to the attempts list. A step is noted the first time it happens in an
attempt (a repeat is accepted and ignored), an attempt key another person made is not added to, no free text, video or
pixels are accepted, 120 per person per window (`429`), and rows older than 90 days are deleted as events arrive
(`video_attempt_events`, migration 0284). Other methods are `404`.
The page sends these from the Add a product window (`src/catalog/videoAttemptSteps.js`, #5398): `video_chosen` when a video is picked
(that starts the attempt and its key), `views_shown`, `view_changed` (a slider moved), `sent` (with the job id), `sizes_reached`,
`size_typed`, `sides_set_apart` (Set each side separately ticked), `turned_with_rings` (the wizard's turn button: the list has one name
for turning by hand), and `left_before_sending` when the window closes, or another video or a file is chosen, before a job was sent.
Each is sent once per attempt, never waits on the response and ignores any failure. The public Privacy page names this record.


### Frontend wiring (#1620)

`index.html`'s `#upload-modal` (`POST /api/models`'s existing wizard, see
"Custom model uploads" above) gained a second, mutually-exclusive input
mode alongside the plain file picker: a "Or generate a model from a video
instead" toggle (`#upload-mode-video-btn`) reveals a
`<input type="file" accept="video/*" capture="environment">` (`capture`
opens the device camera directly on a mobile browser rather than only a
file picker — the mobile-friendly recording entry point the issue asked
for, with no custom `getUserMedia`/`MediaRecorder` capture UI needed).

Submitting in video mode (`src/main.js`'s `handleUploadVideoStep`) draws 4
evenly-spaced still frames from the picked video via a hidden
`<video>`/`<canvas>` pair (`extractVideoFrames` — this is why no
provider-side video upload was ever needed: Cloudflare Workers has no
video-decoding capability, so this has to happen in the browser), submits
them as `front`/`left`/`back`/`right` to `POST /api/video-generation-jobs`,
then polls `GET /api/video-generation-jobs/:jobId` every 3s for up to 5
minutes (`pollVideoGenerationJob` — the same cadence/budget
`pollDiditVerificationStatus` already uses for its own identically-shaped
polling loop, sized within the backend's own
`VIDEO_GENERATION_STATUS_RATE_LIMIT_MAX`). The modal shows a progress
message throughout rather than freezing, per the issue's own explicit ask.

On completion, the job's `modelUrl` (an ordinary same-origin `/uploads/...`
URL — confirmed in #1621 that no special routing is needed) is fetched into
a `File` and injected into the real file `<input>` via `DataTransfer`, then
`handleUploadFileStep` — the exact same function a manually picked file
already goes through — runs completely unmodified: optimize, upload,
measure, preview, and the same dimension-confirmation step. No second
review UI was built for the video path, matching the issue's own "hand off
into the same dimension-confirmation step" ask.

On failure (a terminal `failed` status, a download error, or the poll
deadline), the submit button re-enables and the status area shows a clear
error with no special fallback UI needed — "Back to manual file upload"
(`#upload-mode-file-btn`) is already visible the whole time, right below the
video picker, letting the seller just switch modes rather than needing a
dedicated retry flow.

#### Testing note

`e2e/upload-video-generation-entry-point.test.mjs` exercises the real
browser-side pipeline end to end against a generated fixture video
(`e2e/fixtures/test-object-video.webm`, a 2-second animated-canvas
recording — no real-world counterpart) up through the point this suite's
own `TRIPO_API_KEY`-unconfigured convention allows: the mode toggle, real
frame extraction from a real video file, submitting the job, the resulting
`503`, and the graceful failure/fallback UI. The success path (a real
`modelUrl` flowing into `handleUploadFileStep`) isn't exercised by any
automated test — same limitation the video-to-3D backend's own testing
note above already documents for anything past the "is this configured"
boundary.

### Quality/timing expectations (#1622)

#1622 asked for three things:

- **Expectations copy before recording/uploading** — already covered by
  #1620's own `#upload-video-hint` ("Works best for a single, well-lit
  object on its own…").
- **A post-generation review step, with a way to retry/re-shoot** —
  the dimension-confirmation step every upload path shares already shows
  a live 3D preview of the result before the seller commits to it (same
  as a manually uploaded model), so "review before publishing" was
  already true in practice. What was missing was a *retry* affordance
  specific to this path: `uploadRetryVideoBtn`
  (`#upload-retry-video-btn`, "Not quite right? Generate from a different
  video") now shows on that step whenever the model being reviewed came
  from video generation (`uploadModelSource === 'video'`, set right
  before `finishVideoGeneration` hands off into `handleUploadFileStep`,
  reset back to `'file'` the moment step 'dimensions' is left any other
  way). Clicking it returns to step 'file' already in video mode, keeping
  whatever name/price/digital-good state the seller already entered —
  cheaper than closing and reopening the whole modal, which would lose
  that typed-in state. A manually picked file has no equivalent need
  (nothing asynchronous or variable-quality about it), so the button
  never shows for that path.
- **Automatic low-confidence flagging** — Tripo's V3 API (the provider
  #1617 selected) doesn't return any quality/confidence signal on a
  `success` status, only the output file itself (see "Video-to-3D
  generation" above) — there is nothing to automatically flag against.
  Left entirely to the seller's own judgment via the review step above,
  per the issue's own stated fallback.

### Placed-instance tilt (`rotationX` / `rotationY`)

`placed_instances` (and its snapshot mirror `version_instances`, added by the
landlet-versions migration) carry `rotationX`/`rotationY` alongside
`rotationZ`, persisted as `rotation_x_rad`/`rotation_y_rad` columns. These
exist because real scanned models aren't guaranteed to come in level/upright
(the frontend's rotate gizmo allows tilting on all three axes to correct
this), unlike the built-in placeholder catalog which is always axis-aligned.
Collision math (client-side) deliberately still only reads `rotationZ` — see
`src/main.js`'s `footprintCorners` — so a tilted item's on-ground footprint is
approximated as its untilted bounding rectangle; this is an accepted
simplification, not an oversight, since 3D OBB collision isn't implemented.

## Credit orbs

#1994 (sub-issue of #1976 — "Orb-collection mechanic to ration free
video-to-3D generation credits within a hard $5/day budget", one of three
independently-mergeable sub-issues alongside #1993's credit-balance work and
#1995's rendering/collection work): the data model, spawn cadence, and read
endpoint for a server-spawned "credit orb" — a visible object with no
builder action behind it, appearing in a random greenbelt landlet, that
whichever builder collects first (#1995's own scope) gets credited one
video-generation credit (#1993) for. This sub-issue covers only the spawn
side; consuming a credit at upload time and the out-of-credits messaging
are #1993's, and the frontend rendering/proximity-collection mechanic is
#1995's.

`credit_orbs` (migrations/0136): `orb_id`, `landlet_id`, a position
(`x_m`/`y_m`/`z_m`, matching `placed_instances`' own position shape),
`spawned_at`, and `collected_at`/`collected_by_builder_id` (both nullable,
always set together — #1995's own atomic collect endpoint).

### Spawn cadence

A new `scheduled()` entry, `spawnCreditOrbIfDue`, runs on the existing `*/10`
cron (no dedicated cron of its own). The owner's own spec: spawn interval =
1440 minutes ÷ credits-funded-that-day, so orbs spawn spread evenly across
the day rather than in a burst. Real per-generation cost isn't tracked
anywhere in this codebase yet, so the credits-per-day figure is a named,
adjustable placeholder (`CREDIT_ORB_BUDGET_CENTS_PER_DAY` / 500 cents,
`CREDIT_ORB_COST_CENTS_PER_GENERATION` / 25 cents) rather than derived from
live cost data — a conservative $0.25/generation (the mid-point of #1617's
own ~$0.20–0.30 research) against the $5/day budget funds **20 credits/day**
by default, not the owner's own original "5/day" illustrative example (that
used a hypothetical $1/generation). Raise or lower
`CREDIT_ORB_COST_CENTS_PER_GENERATION` once real Tripo per-generation
billing is confirmed.

`spawnCreditOrbIfDue` folds the "is one due" check and the spawn itself into
one atomic `INSERT ... SELECT ... WHERE NOT EXISTS` statement — the same
race-proofing idiom `reserveVideoGenerationJob`/`reserveDiditSession` already
use for their own concurrent-caller races. It reuses `credit_orbs`' own most
recent `spawned_at` (across every orb, collected or not) as the "last spawn
time" anchor rather than a separate single-row state table; a random
eligible landlet (`status = 'greenbelt'`, via `ORDER BY RANDOM() LIMIT 1` —
no prior precedent for this in the codebase) is picked at the same time,
inside the same statement, so no greenbelt landlet to spawn into is simply a
0-row no-op rather than a separate branch. The spawned position is a random
point inside the landlet's own outline (`landlets.polygon_json`, #4198), shrunk by
`CREDIT_ORB_SPAWN_MARGIN_FACTOR` (0.8) about its centre to keep it off the very edge; a landlet with no
usable polygon falls back to the old square (`LANDLET_SIDE_M`, #789).

### `GET /api/credit-orbs`

Unauthenticated/unsession-gated — an active orb's existence and position are
the same kind of public, visible-in-the-3D-scene information
`GET /api/instances` already serves for ordinary placed items, not a
builder-specific secret. Returns every currently-active (uncollected) orb:

```json
{
  "orbs": [
    { "orbId": "orb-<uuid>", "landletId": "landlet-1", "x": 3.1, "y": -2.4, "z": 0, "spawnedAt": "2026-10-13T23:30:00.000Z" }
  ]
}
```

Optional `?landletId=` scopes the result to one landlet, for the frontend to
poll only the landlet currently in view rather than every active orb
world-wide.

**#4387**: when scoped with `?landletId=`, the response also carries
`collectedOrbIds`: the ids of that landlet's orbs collected within the last 15
seconds, by anyone (never who). A client that holds an orb missing from `orbs`
pops it if its id is listed (the pop the collector saw, so one event looks the
same to everyone who sees it) and dissolves it otherwise (the landlet was
claimed, the orb was removed). The Shop asks again every 4 seconds while a
landlet's orbs are loaded and the tab is visible.

### `GET /api/credit-orbs/standing`

#3441. Session-gated, read-only: where the signed-in builder stands against
the collect limit, `{ "standing": { "limit", "windowSeconds", "remaining",
"retryAfterSeconds" } }`. `remaining` is how many collect attempts are left in
the current window (every attempt, including a 404 or 403, counts, exactly as
`POST .../collect` enforces it); `retryAfterSeconds` is when the oldest
in-window attempt ages out (when the next slot frees), `0` when none is used.
It never spends a slot. The reply also carries `"credits"` (#4123): how many
free credits the builder holds now, so the Shop can show the balance rather than
an increment. The Shop reads it when a landlet's orbs load, and a
successful collect returns the same object, so an orb touched at `remaining: 0`
is left in place with the limit notice instead of being popped and reversed by
a `429`; a `429` that still happens (two tabs, another device) is handled as
before, and its notice says the orb came back.

### `POST /api/credit-orbs` (admin-only test/ops fixture)

**Admin-only** (`requireAdmin`), same "escape hatch" reasoning as
`POST /api/builders/:id/land-cap-grants`/`higgles-grants`: the real spawn
cadence (`spawnCreditOrbIfDue`, ~70 minutes apart by default) is far too
slow for a test that only cares about what happens once an orb exists to
self-time against reliably. Takes `{ landletId, x?, y? }` (`x`/`y` default
to `0`) and inserts a row directly into that landlet — any status, not
gated to `greenbelt` — returning `{ orbId }` with `201`. `404` if the
landlet doesn't exist.

### `POST /api/credit-orbs/:orbId/collect`

#1995's own collect endpoint — session-gated (`requireSessionBuilder`),
unlike the `GET` above, since collecting actually credits the calling
builder's `video_generation_credits` (#1993) by one. Race-safe the same way
every other claim-before-act endpoint in this file already is: an atomic
`UPDATE ... WHERE collected_at IS NULL` is the "first builder wins" claim,
batched (`db.batch`) with the credit grant in the same D1 transaction — the
grant statement's own `WHERE ... EXISTS (SELECT 1 FROM credit_orbs WHERE
orb_id = ? AND collected_by_builder_id = ?)` only matches once the first
statement in the same batch has actually committed that builder as the
collector, so the two statements either both land or neither does, and two
shoppers racing the same orb can never both be credited for it. Returns
`{ "collected": true, "standing": { ... }, "credits": <n> }` on success
(`standing` as in `GET /api/credit-orbs/standing`, #3441; `credits` is the
builder's balance after this orb, read in the same round trip as the grant,
#4123). `404` if the orb doesn't exist, or
already has a `collected_at` (someone else got there first — the frontend
reads this as "it's already gone," not an error to surface loudly).
Rate-limited (`CREDIT_ORB_COLLECT_RATE_LIMIT_MAX`, 20 per builder) like
every other authenticated repeatable-write endpoint in this file (#2092) —
a bogus or already-collected orb id still 404s cheaply but counts against
the limit, since the cost is the D1 batch round-trip, not a successful
collect specifically.

**#3258** (owner decision: a message that limits an action says how much and
until when): every rate-limit `429` (this endpoint and every other
`checkRateLimit` caller) now carries `{ "limit", "windowSeconds",
"retryAfterSeconds" }` beside `error`. `retryAfterSeconds` (at least 1) is
the time until the bucket's oldest in-window attempt ages out, i.e. when the
next attempt is allowed. The orb notice in Shop mode builds its sentence
from these (`src/rateLimitNotice.js`) instead of hard-coding the limit.

**#3275**: every other place a player can hit a limit gets the same treatment
in one spot: `apiError` (`src/api.js`) sets the message of any `429` that
carries those numbers to "You've reached the limit for this (20 every 15
minutes). Try again in about 7 minutes." (`rateLimitMessage`), so each caller
that shows `err.message` reads right without its own sentence (the server's
original text stays on `error.serverMessage`). Auth endpoints (signup,
password-reset request, resend-verification) go through the same
`checkRateLimit`; the numbers are fixed constants and the bucket is keyed on
the caller's IP and the targeted email (signup, password-reset request) or on
the caller's own user id (resend-verification) whether or not an account
exists for that email, so showing them confirms nothing about an account and
those flows were not special-cased. Login's own per-account lockout is a different mechanism and
unchanged. A `429` without the numbers still shows the server's text.

**#2222**: also requires the caller's own `avatar_presence` row (#1097/#1098)
to be fresh (within `PRESENCE_STALE_AFTER_MS`, the same freshness bar the
"who's nearby" `GET /presence` endpoint already uses) and within
`CREDIT_ORB_COLLECT_PROXIMITY_RADIUS_M` of the orb's world position (its
`landlet_id`'s own `center_x_m`/`center_y_m` plus its landlet-local
`x_m`/`y_m`) — `403` otherwise. This closes the gap where a scripted caller
could skip the client's own "walk up to it" gesture
(`CREDIT_ORB_COLLECT_RADIUS_M` = 1.5m, src/main.js) entirely and drain the
whole day's budget via direct API calls, with zero world interaction.
Deliberately does **not** check `avatar_presence.landlet_id` against the
orb's own `landlet_id`: `updateShopLandletInfo` (src/main.js) only ever sets
a reported `landletId` while standing on a *claimed* landlet, and every
credit orb spawns on a `greenbelt` one by definition — a real collector's
presence row always has `landlet_id: null` here, so world-position
proximity alone is the actual "walked up to it" signal. The frontend's own
`updateCreditOrbs` (src/main.js) treats this `403` as "not synced yet, not a
real rejection" and retries on the very next frame rather than dropping the
orb the way it does for a real `404`, since `avatar_presence` is only
reported every `SHOP_PRESENCE_REPORT_INTERVAL_MS`/`SHOP_PRESENCE_HEARTBEAT_
INTERVAL_MS` and can lag a few seconds behind a just-completed teleport/walk.

## Product pricing

`catalog_templates.price_cents` (`priceCents` in the API) existed in the
schema and worker validation from the very start of this project, but
before this section was written, nothing in the frontend ever set it or
displayed it — a seller had no way to give a product a price through the
UI at all, and a shopper had no way to see one. This closes that gap on
both sides, using the field exactly as it already existed server-side (no
migration needed).

### Seller-side: setting a price

The upload wizard's first step (name + `.glb` file) gains a "Price" field,
right after Name. Entered as dollars, converted to cents
(`Math.round(dollars * 100)`) before the `POST /api/catalog` call that
actually creates the template.

#1601: price is required at upload time — a free digital product is
entered as an explicit `0`, not left blank; a blank field is rejected
client-side with no request sent. `priceCents` itself stays nullable in
the schema/API (a template created before this requirement, or by a
direct API call outside this wizard, can still have `priceCents: null`),
and the separate Edit Price panel just below keeps its own older
null-means-unset convention for exactly that case.

For a product that's already been created (uploaded before this feature
existed, or a seller who skipped the price at upload time), each row in
the Seller modal's own list (`#seller-list`, see "Sellers" above) shows its
current price right under its dimensions — `formatPriceCents`, or "Not
priced" when `null` — and gains an "Edit Price" collapsed panel (same
collapsed-panel-with-a-Save-step idiom as that row's existing "Edit Size"
panel): one numeric input, pre-filled from the current price (blank if
unset), and a Save button that `PATCH`es `{ priceCents }` — `null` again if
the field is cleared back to blank, not `0`.

### Shop-side: seeing a price

#1809/#1811, replaced by #3651 (leaf 3/9 of the bud, #3648): tapping a placed
instance makes the product's card (`#product-card`, `src/shop/productCard.js`)
bloom BESIDE it, through fog. It is not a modal: nothing is dimmed or locked,
and the world keeps moving behind it. The card is anchored to the product in
the scene (every frame it is open, the product's centre is projected through
the camera and `placeProductCard` in `src/shop/productCardLayout.js` puts the
card on the product's right, or its left near the right edge, never over it;
a product off screen or behind the camera leaves the card pinned on screen with
no pointer). It shows the name and price (`#product-card-name`,
`#product-card-price`; `productInfoParts` in `src/shop/worldSprites.js`), every
disclosure a buyer must see before buying as always-visible notes
(`#product-card-notes`: test model, digital good, ships to the United States
only, no returns, animation compatibility), and one yellow Buy petal
(`#product-card-buy-btn`). "More" (`#product-card-more-btn`) opens Rate this
Product and Return Policy. When it offers no Buy petal it says why in plain
words (`#product-card-state`): "Out of stock.",
"Not for sale.", or the testing-model line. `productCardState` is the one place
that decides this, and distance is not an input to it (#5496): the card shows the same details and buttons wherever the shopper
stands, and the server never refused a purchase or a cart add for distance. This replaced the earlier isolated 3D preview modal (a
second copy of the product in its own Three.js scene), and before that a
proximity-tracked design (nearest in `SIGN_INTERACT_RADIUS_M`, the same way
Product Reviews' own hint originally was) that read as noisy. Driven by a plain
raycast click/tap handler against every loaded `shopReviews` mesh (the same
"walk up to whichever registered root mesh is this hit's ancestor" pattern
Build mode's own click handler uses against `productMeshes`, see
`findTappedShopProduct`): tapping a product opens the card, tapping anything
else (ground, sky, empty space), the card's close button or Escape folds it
away. The card's Review/Buy/Return-Policy buttons share this same
`shopTappedProduct` state (see "Product reviews" above) — the owner flagged the
same noisiness for the pill-era versions of these three as well (N42), so all of
it is tap-gated. #1813 removed the original floating `#shop-product-info`/
`#shop-review-hint`/`#shop-buy-hint`/`#shop-return-policy-link` pills once the
modal covered everything they did. Not yet on the card (follow-ups under
#3651): the seller's name, and a plain "you already own this" state; the
client has neither today.

### Shop-side: highlighting the tapped product

#1809/#1810: a tapped product's own mesh gets a visual highlight for as
long as it stays the tapped, in-range product — reusing Build mode's
existing `addSelectionOutline`/`removeSelectionOutline` (a `THREE.BoxHelper`
plus a translucent fill mesh) rather than an emissive-material tint, for
the same reason that function's own comment already gives: builder-uploaded
models commonly use glTF's `KHR_materials_unlit`, which `GLTFLoader` turns
into a `MeshBasicMaterial` with no `emissive` property at all, so a tint-
based highlight silently does nothing on them. `updateReviewFade` tracks
which product currently carries the highlight (`shopHighlightedProduct`)
and adds/removes it exactly alongside the same `tappedInRange` check that
already gates the product card's own Buy/Review buttons — so it appears the
moment a product is tapped while in `SIGN_INTERACT_RADIUS_M`, and clears
either on a follow-up tap elsewhere or on walking out of range, without
needing its own separate state machine. The landlet-unload cleanup path
(`unloadShopLandletInstances`) also removes the outline immediately when
the highlighted product's own instance is disposed, the same reasoning
that path already applies to `shopTappedProduct` itself (the outline's
`BoxHelper`/fill reference the mesh directly, which can't wait for the
next `updateReviewFade` tick to notice it's gone).

### Testing note

`e2e/product-pricing.test.mjs` covers the seller-side contract end to end
through the real UI: setting a price during upload, the row's own display
of it, editing an unpriced product's price afterward via "Edit Price," and
clearing a price back to blank (verified as `null` server-side, not `0`,
at every step). The preview modal's tap-to-show/tap-away-to-dismiss
display isn't covered there for the same reason real Shop-mode camera
movement never is in this suite (see "Product reviews" above's own testing
note) — verified manually instead, using temporary `window.__debugSetCameraPos`/
`window.__debugSetShopYawPitch` hooks (removed before committing, confirmed
via `grep`) to aim the camera at a placed instance and simulate a tap at
its on-screen position, confirming the modal appears only after that tap
and closes on a follow-up tap at empty sky.

#1810's mesh highlight was verified the same way, but isolating its own
logic from the raycast tap itself (already covered by the manual pass
above) rather than re-proving that mechanism: temporary hooks exposed
`shopReviews`, a direct `shopTappedProduct` setter, the current
`shopHighlightedProduct.mesh`, and a way to force `shopFlightState` to
`'grounded'` (a fresh Shop-mode entry otherwise spends real wall-clock
time airborne in the spawn-orbit intro, which `window.__testTeleportShopAvatar`
alone doesn't skip). Confirmed, against a real placed instance and the
actual `updateReviewFade`/`addSelectionOutline` code path: the highlight
appears once `shopTappedProduct` is set to an in-range product, clears on
a direct deselect, and clears again on walking out of `SIGN_INTERACT_RADIUS_M`
— all hooks removed before committing, confirmed via `grep`.

## Prohibited categories and digital goods

docs/SPEC.md §4: "Prohibited categories (baseline, eBay/Etsy-referenced):
weapons capable of serious harm, controlled substances/paraphernalia,
adult content, counterfeit/unauthorized trademarked goods, live animals,"
and "Digital goods — narrow, conditional exception (supersedes earlier
'excluded by default') ... permitted if the listing includes (a) a
representative 3D model and (b) a clear higglehaven-controlled disclaimer
of what's actually delivered." Neither of these existed in any form before
this section — catalog template creation had no content-policy check at
all, and there was no way to mark or disclose a digital good.

### Prohibited categories

A plain phrase blocklist (`PROHIBITED_CONTENT_PHRASES` in `worker/index.js`)
checked against a template's `name`/`category`/`subcategory` (joined,
lowercased, substring match) on every create, update, and batch
create/update — called from inside `validateTemplate` itself, so every
write path gets it automatically rather than needing a check at each route.
A match returns `400` naming which phrase matched:

```json
{ "error": "This listing appears to violate higglehaven's prohibited-categories policy (matched \"assault rifle\")" }
```

This is **not real content moderation** — there is no image or AI review
anywhere in this dev-mode backend, only a baseline keyword check, matching
the spec's own "baseline, eBay/Etsy-referenced" framing rather than a
claim of rigorous enforcement. The phrase list is deliberately multi-word
("assault rifle," not "gun" alone) to keep the false-positive rate low
against a catalog that's mostly ordinary placeholder/furniture names —
"Oak Chair" or "Toy Gun" (fictional example) style names are not, on their
own, going to match a phrase like "handgun" or "firearm." Existing seed
data (the built-in placeholder catalog, inserted directly via migration
SQL) is entirely unaffected — this only runs at the application layer, on
writes made through the API.

### Digital goods

There is no separate `isDigitalGood` boolean on the template — a catalog template *is* a
digital good exactly when `metadata.digitalGoodDisclaimer` is set, or (for what a
sale is stored as, `purchases.is_digital_good`, and so for its payout hold and the
address step) when its category is `avatar` or `animation` (#4739), the
same single-flag-in-metadata simplicity flooring (`migrations/0035`) and
extensibility already use. The value is one of a small, platform-controlled
set of keys — never freeform seller text, matching the spec's own "clear
**higglehaven-controlled** disclaimer" (not the seller's own wording):

| Key | Disclosed as |
|---|---|
| `gift-card` | "This is a digital gift card to a real business, delivered as a code — not a physical product." |
| `art-file` | "This is a digital art or print file, delivered as a download — not a physical product." |
| `software-tool` | "This is a higglehaven-ecosystem software tool, delivered as a download or activation — not a physical product." |
| `avatar-model` | "This is an avatar model, delivered as an equippable product — not a physical product." |

`assertValidDigitalGoodDisclaimer` (also called from inside `validateTemplate`)
rejects any other value with `400`. It also enforces requirement (a) from
the spec quote above — "a representative 3D model" — by requiring a
non-null `modelUrl` whenever `metadata.digitalGoodDisclaimer` is set:
`modelUrl` is optional for an *ordinary* template (a plain colored box is a
normal, supported fallback look for a regular product — see "Catalog
templates" above), so without this check a disclaimer alone was silently
sufficient to list a digital good with no visual representation at all,
satisfying only half of the spec's own two-part condition. Applies on
create, update, and the batch-import path alike, since all three route
through `validateTemplate`.

Real-money checkout now exists (see "Purchases"/"Real-money checkout"
above — this line used to say "no checkout ... of any kind," see #2908),
but there is still no *delivery* mechanism of any kind, digital or
physical — buying a product here only ever writes a commission/ledger
purchase record (see "Purchases" above), never transfers an item or file
to the buyer. So "digital goods are excluded by default" still has
nothing concrete to be excepted *from*, just not because checkout itself
is missing — the two parts of this spec item with a real, enforceable
rule are exactly the model requirement and the mandatory controlled
disclaimer, both implemented above.

### Frontend wiring

The upload wizard's first step gains a "This is a digital good" checkbox
and a disclaimer `<select>` (revealed only once checked) right after Price.
Submitting builds `metadata.digitalGoodDisclaimer` from the selected option
before the `POST /api/catalog` call. Each Seller-modal row shows "Digital
good: `<disclosure text>`" or "Not a digital good" right under its price,
with its own "Edit Digital Good" collapsed panel (checkbox + select + Save,
same collapsed-panel-with-a-Save-step idiom as that row's "Edit Price" and
"Edit Size" panels, deliberately kept as fully separate classes throughout
— `.seller-digital-good-*` — despite being visually identical, the same
"don't share a class across genuinely different rows/panels" reasoning
Extensibility vs. Edit Size already established) for setting, changing, or
clearing it afterward. Unchecking and saving deletes the metadata key
entirely rather than setting it `false` or `null` — the same clear-to-
absent convention flooring's own toggle uses.

The product card's notes (`#product-card-notes`, built from
`productInfoParts`; `productInfoText` joins the same parts into the old
one-line form — see "Product pricing" above) include the disclosure
text in parentheses when the tapped instance is a digital good — a
shopper tapping one sees `"(<disclosure>)"` under the name and price rather
than assuming every placed item is a physical one they could pick up.

A prohibited-content rejection surfaces through the exact same upload-flow
error path every other validation failure already does (`setUploadStatus`
in the wizard's own catch block) — no special-cased UI for it.

### Testing note

`worker/commerce.test.js`'s "Prohibited categories and digital goods" describe
block owns the full validation matrix: name/category/subcategory phrase
matching, a same-session ordinary-furniture-name control case (proving the
blocklist doesn't false-positive on normal products), rejection via both
`PATCH` (renaming an existing listing into violation) and batch create, an
invalid `digitalGoodDisclaimer` key, a valid one round-tripping through
`GET`, and clearing one via a full `metadata` replace. `e2e/digital-
goods.test.mjs` covers the digital-good checkbox/disclaimer picker and the
Seller modal's "Edit Digital Good" panel through the real UI (set at
upload, edit afterward, clear back to "not a digital good"). The
prohibited-categories rejection is deliberately **not** exercised through
the e2e suite even though the upload wizard is a real, reachable path to
it — triggering that real rejected `fetch` from inside the page logs a
"Failed to load resource" console error (plus this app's own
`console.error` in the upload catch block) that would trip the suite's own
`errors.length === 0` check, the same reasoning already documented for
community signs/calendar's own analogous `400` cases. The preview modal's
digital-good text was verified manually alongside its price display (see
"Product pricing" above's own testing note), using the same temporary
debug-hook technique.

### Shipping

docs/SPEC.md §5: "Dimmed-filter approach: shoppers toggle a filter,
non-shippable items are dimmed with a label ('ships to United States
only'), not hidden." "Seller sets shipping cost by destination zone — not
a fixed 'non-domestic party pays' rule." This is the seller-set data layer
only — real per-destination-zone shipping *cost*, live 3D-mesh dimming, and
a shopper-facing filter toggle are all deliberately not built here yet (see
"Deferred" below).

There is no separate `shipsInternationally` boolean — a catalog template
ships internationally by default (the spec's own permissive default) and
is restricted to domestic-only exactly when `metadata.domesticOnly` is
`true`, the same single-flag-in-metadata simplicity `noReturns` (see
"Refunds" above) already uses. `assertValidDomesticOnly` (also called from
inside `validateTemplate`) rejects any non-boolean value with `400`.

**Zones (#4601, part of #4394).** `metadata.shippingZones`, a list of zone ids, is the replacement for the
single flag: `us`, `ca`, `mx`, `gb`, `eu`, `anz`, `jpkr` and `rest` (everywhere else), with every ISO 3166-1
country code in exactly one zone, defined once in `shared/shipping-zones.js` and read by the Worker and the
client. `validateTemplate` refuses anything but a non-empty list of known ids without repeats (`400`, naming the
key). Both keys are accepted while products still carry the old flag; `shippingZonesOf(metadata)` is the one
reader (`domesticOnly: true` is `["us"]`, absent or false is every zone), so nothing changes for a product until
its seller edits shipping. The Sell panel, the card's note and the purchase check move to the zones in the
following pieces.

**Cost per zone (#4812, part of #4394).** `metadata.shippingZoneCosts` is `{ zoneId: cents }`: whole cents from 0 to
1,000,000, only for zones the product ships to (`400` naming the key otherwise). A zone with no entry costs nothing, so
nothing a shopper pays or sees changes yet; `shippingCostCents(metadata, countryCode)` in `shared/shipping-zones.js` is
the one reader. The seller's fields (upload step and Edit shipping), the quote and the charge taking a destination are built
below; the owner chose one display only (shipping is included in the price, 2026-11-30), so there is no Separate display.

**A stated amount is required (#5282).** While `SHIPPING_COSTS_ENABLED` is `true`, creating a physical product with a seller (not a digital good, avatar or animation) is refused with `400` ("Say what shipping costs to <places> (enter 0 for free shipping).") unless `shippingZoneCosts` holds an integer for every zone it ships to; an explicit `0` is a stated amount, a missing key is not read as 0. `PATCH /catalog/:id` applies the same rule only when the edit touches `metadata.shippingZones`, `metadata.shippingZoneCosts` or the digital-good flag, or turns an avatar or animation into another category, so a product made before the rule can still be renamed, repriced or resized.

**Each additional product (#4603, slice 3).** `metadata.shippingZoneAdditionalCosts` is an optional `{ zoneId: cents }` beside the
zone costs: what each item AFTER the first costs to send to that zone. It may not be more than the zone's own amount (a zone
with no amount has nothing to be lower than, so anything above 0 is refused) and is only for zones the product ships to; `400`
naming the key otherwise.
With none set every item costs the zone's amount, as before. `shippingCostCentsForQuantity(metadata, countryCode, quantity)`
in `shared/shipping-zones.js` is the one reader for a card purchase; the basket quote reads the same figure through
`combinedShippingCents`. Nothing is charged while `SHIPPING_COSTS_ENABLED` is off. The seller sets it beside each zone's cost in the upload step and Edit shipping (#4945), drawn only while `GET /api/shipping-config` says costs are on.

**Charging it (#4812, slice 3b; #4603, slice 2).** Shipping is INCLUDED in the price (owner, 2026-11-30): one price that already
includes sending it to where the shopper is. With the server switch `SHIPPING_COSTS_ENABLED=true` (off by default; a stored
cost is never charged while it is off), a single card purchase adds the cost for the shipping address's country zone, for each
item, to the order's total: `computePurchaseAmounts` returns `totalCents` (goods + shipping, the one price, what the card is
charged as `chargeCents`) and `shippingCents` (the part of it that was shipping). The commission (2%), the builder's share and the
platform's share are all taken on that full amount, so a one-cent item with the real price in its shipping cannot avoid the
fee. `purchases.total_cents` therefore includes the shipping; `purchases.shipping_cents` (migration 0259, default 0) records the
part that was shipping and is informational only, and the PaymentIntent metadata carries both `totalCents` and `shippingCents`.
**Sales tax at checkout (#5113, part of #1402).** With `SALES_TAX_ENABLED=true` (off by default; nothing below happens while it is off) a
card purchase works out the tax before any card is touched (`worker/lib/sales-tax-checkout.js`): a shipped product is taxed at the shipping
address, a digital good at the buyer's default saved address, else at the one ZIP the buyer types as `taxZip` in the body. With none of
those the answer is `400` code `tax_zip_needed` (a typed ZIP that is not five digits, or ZIP+4, is `tax_zip_invalid`); a Washington address
the state's rate service cannot answer for, with no stored answer, is `503` code `tax_unavailable`. Each says the buyer was not charged. A
sale to any other state has no tax. The PaymentIntent `amount` is the price plus the tax, `application_fee_amount` is the commission plus the
tax (so the tax stays on the platform's balance for remittance and the seller's transfer is the same as without tax), the metadata carries
`taxCents`, `taxRateBps` and `taxLocationCode`, and the response carries `taxCents` beside `chargeCents`. The commission and the shares
are still taken on the price alone.

**Sales tax in the cart (#5114, part of #1402).** With `SALES_TAX_ENABLED=true` `POST /api/basket/checkout` taxes each line by that line's own
delivery address, by the same rule as a single purchase above (a digital line by the buyer's default saved address, else the one ZIP sent as
`taxZip` in the body; the same `tax_zip_needed`, `tax_zip_invalid` and `tax_unavailable` refusals, before any card, for the whole cart). One
rate lookup serves each distinct address. The line's `tax_cents`, `tax_rate_bps` and `tax_location_code` are locked into `basket_order_lines`,
`basket_orders.total_cents` and the one PaymentIntent `amount` are the sum of every line's price plus its tax, and a retry of the same cart is
handed its pending payment only while every line's tax is also the same. A cart pays sellers by Transfer, so there is no
`application_fee_amount`: each seller's Transfer is still `total_cents - commission_cents` of their lines, never the tax, which stays on the
platform's balance for remittance. The checkout response (and a retry handed the same pending payment) carries `taxCents`, the part of `totalCents` that is sales tax (0 while the switch is off), so the payment sheet can name it; the cart quote does not carry the tax yet (#5116). The cart's receipt email itemises it as its own "Washington sales tax" line before "Total paid" (only when there is some), and My purchases shows each order's `taxCents` beside its price.

**Refunding a taxed order (#5115, part of #1402).** A refund returns all of the order's `tax_cents` on top of the usual 99% of the price part (the
99% rule, #651, is on the price alone; the tax is returned in full). Seller earnings, the yearly gross, the payout-safe figure and the builder's
share read `total_cents`, so they ignore tax. A one-product order's charge is price plus tax and its application fee is commission plus tax, and
Stripe's proportional `reverse_transfer` and `refund_application_fee` would dock the seller for part of the tax, so a taxed order is refunded in
three explicit calls instead (on a destination charge the Transfer is the whole charge and the fee is collected back from the seller, so the seller's net is
transfer minus fee): the buyer's refund (`refundCents + taxCents`, no reversal flags), a Transfer reversal of `refundCents` (the gross price part, as the
proportional call reverses without tax) and an application-fee refund of the commission's share of it (`round(commission * refundCents / total)`), so the seller
is down exactly what an untaxed refund takes and the tax is never refunded to the seller. The Transfer and the fee are read off the charge before anything is sent, so an unreadable charge is `502` and
nothing is refunded. An untaxed order uses the single proportional call exactly as before. A cart line's refund sends `refundCents + taxCents` from
the shared charge and reverses only the seller's price share from their Transfer (the tax was never in it). The platform-funded refund of a counterfeit
order and a stopped seller's whole-line refund include the tax too, and the count and total the owner confirms before "Refund buyers" include it. A
cart line that keeps part of its shipping (#4982) still gets all of its line's tax back. The 99% rule and these rounding choices are the owner's CPA's to
confirm before the switch is turned on.

Refunds, the seller's share, the payout transfers and the yearly gross have no shipping special case: they read `total_cents`
(`refundAmountCents(total)` is 99% of it). Worked examples, $20.00 each, to the US at $5.00 an item: 1 item = $25.00, 2% = $0.50,
builder $0.25, higglehaven $0.25, the seller keeps $24.50, a refund returns $24.75; 2 items = $50.00, 2% = $1.00, the seller
keeps $49.00, a refund returns $49.50. A partial refund typed in Stripe's dashboard records Stripe's amount against the one total.

**Regional amounts inside the United States zone (#4603, slice 4).** The United States stays one zone with one amount by default;
a seller who wants more precision opts in to four regional amounts, read from the destination's ZIP (the address's validated
postal code) by its first digit: East (0 to 2), South (3 and 7), Midwest (4 to 6), West (8 and 9, which also holds Alaska and
Hawaii). `metadata.shippingUsRegionCosts` is `{ east?, south?, midwest?, west? }` in cents (0 is a real "free here") and
`metadata.shippingUsRegionAdditionalCosts` is the optional lower each-additional amount per region (never above its region's
amount, and only for a region that has one); both validate on every catalog write (`shippingUsRegionCostsProblem`: known
regions, whole cents 0 to 1,000,000, only on a product that ships to the United States). A region with no entry costs the zone's
amount, a ZIP outside the United States or none read costs the zone's amount, and a product with no regional amounts reads
exactly as before. One reader, `shippingCostCents` / `shippingAdditionalCostCents` / `shippingCostCentsForQuantity` in
`shared/shipping-zones.js`, takes the ZIP as an optional last argument; the card purchase and the basket checkout pass the
address's `postalCode`, and `GET /api/basket/quote` takes `zip=` beside `country=`. Worked example, $20.00 x 2 to the West where
the seller set $9.00 with $3.00 for each additional product (zone amount $5.00 an item): shipping $12.00, one price $52.00, 2% =
$1.04 (builder $0.52, higglehaven $0.52), the seller keeps $50.96; the same order to the Midwest has shipping $10.00 (the zone's
amount) and a price of $50.00.

**Per item, and the basket (#4812, slice 3d; #4603).** Shipping is the zone's cost for each item (a quantity of 3 is three
times it; the optional lower "each additional product" amount is `metadata.shippingZoneAdditionalCosts`, set beside each zone's cost in the upload step and Edit shipping). `GET /api/basket/quote` takes an
optional `country=US` and, with the server switch on, prices each seller's shipping from the stored zone costs by
`combinedShippingCents` (its `commissionCents` is on the goods plus that shipping, as a purchase takes it); with the switch off
or no country the shipping stays 0. With the switch on, `POST /api/basket/checkout` adds each line's zone cost (per item, by the
address that line is sent to; none for a digital good) into that line's `total_cents`, so a line's commission, transfer and
refund read the one price; `basket_order_lines.shipping_cents` (migration 0260) and the purchase row record the part that was
shipping. The receipt lists each line at its price and one total; there is no shipping line. Which of those figures shows as
"shipping" to a shopper is nothing: the checkout sheet marks a price "(shipping included)" and nothing more. One consequence the owner knows about (#4603): with a seller's each-additional amount an item can cost less in a basket, beside another of that seller's items, than it does bought alone; the app does not explain it unasked. Switching the server
switch on stays the owner's call.

A seller opts a product into domestic-only shipping via its own row's
"Edit Shipping" panel (checkbox + Save, same collapsed-panel idiom as that
row's "Edit Returns Policy" panel) — `.seller-domestic-only-toggle`/
`.seller-domestic-only-panel` in `src/main.js`. Unchecking and saving
deletes the metadata key entirely rather than setting it `false`, the same
clear-to-absent convention `noReturns` and flooring's own toggle use.
The preview modal's info text (see "Product pricing" above) appends
"(ships to United States only)" in parentheses when the tapped instance is
domestic-only-flagged — the same tap-to-inspect disclosure treatment as
the digital-goods disclaimer above.

**Deferred, not built here:** real-money checkout now exists (see
"Purchases"/"Real-money checkout" above — this line used to say otherwise,
see #2908), but it still collects no real shopper address/geo data of any
kind (confirmed in `worker/lib/purchase-creation.js`), so there is nothing
real for a live "does this ship to me" filter to filter against yet.
Per-destination-zone shipping *cost* is a real but still-unbuilt checkout-
time feature on top of that now-real payments integration — no longer
blocked on payments not existing, just not yet built. And the spec's
"dimmed" visual treatment (fading a placed item's 3D mesh) has no
precedent anywhere in this codebase yet — every other seller-set
disclosure (`noReturns`, `digitalGoodDisclaimer`) surfaces as tap-to-inspect
text only, not a mesh-level effect. Shipping the underlying seller-set data
first, with live filtering/dimming as a later enhancement, follows the same
"honest simplest form first" precedent already used elsewhere in this
codebase (see "Friend requests" above's own graphical-map deferral).

#### Testing note

`worker/commerce.test.js`'s "Shipping" describe block covers the non-boolean
rejection, a valid value round-tripping through `GET`, the absent-defaults-
to-international case, and clearing one via a full `metadata` replace —
the same matrix "Prohibited categories and digital goods" above covers for
`digitalGoodDisclaimer`. No e2e coverage: the Seller-modal panel is
structurally identical to the already-e2e-covered "Edit Returns Policy"
panel (same collapsed-panel-with-a-Save-step idiom, same
`updateCatalogTemplate` call), so a second full browser-driven test of the
same interaction pattern would be redundant rather than additive.

### Sit/lean interaction targets (#2476)

docs/SPEC.md §2 asks for a "context-aware idle state machine (sit, lean,
stand)". Only "stand" exists today (`src/main.js`'s
`updateShopAvatarIdle`) — tracked as the #2475 tracking issue, broken into
sub-issues. This section covers the first piece: the data model a later
targeting/pose system needs to know where on a marked product an avatar
sits or leans, and which way it faces while doing so. Whether a product is
sittable/leanable at all is a seller-set flag, same single-concern-per-key
simplicity as `noReturns`/`domesticOnly` above — no automatic inference
from `category`/`subcategory`, since a heuristic would misfire on edge
cases (a "chair" product that's purely decorative scale, say) with no way
for the seller to override it.

`metadata.sitTarget`/`metadata.leanTarget` (each optional, independent —
a product can be sittable, leanable, both, or neither) are objects with:

```json
{
  "offsetXM": 0,
  "offsetYM": -0.3,
  "heightM": 0.45,
  "facingRad": 3.14159
}
```

All four fields are required together — there's no partial-object form.
Coordinates are in the template's own local, un-rotated model space: the
same centered-at-origin space `createMeshForInstance`'s geometry/model
loading already use (`offsetXM`/`offsetYM` span +/- half the template's
own `width`/`depth`; `heightM` spans 0 to its own `height`). A later
targeting system combines this with a placed instance's own
`x`/`y`/`z`/`rotationZ` to get the real world-space target, the same way
`metadata.extensible`'s own `minM` (see "Extensible products (crop)")
is expressed in the template's own space rather than any one instance's.
`facingRad` is the local direction (radians) the avatar faces while
seated/leaning, before the instance's own `rotationZ` is added.

`assertValidSitTarget`/`assertValidLeanTarget` (both called from inside
`validateTemplate`) reject a non-object value, a non-finite field, an
`offsetXM`/`offsetYM` outside the template's own footprint, or a `heightM`
outside its own height range, each with `400`.

A seller sets either via its own row's "Edit Sit/Lean Target" panel
(checkbox + four numeric inputs + Save, same collapsed-panel idiom as
"Edit Extensibility" above) — `.seller-sit-lean-toggle`/
`.seller-sit-lean-panel` in `src/main.js`. Unchecking and saving deletes
the metadata key entirely rather than persisting a stale target, the same
clear-to-absent convention `extensible`/`noReturns` already use.

**Deferred at the time this section was written:** the actual targeting
logic and the seated/leaning poses themselves were separate #2475
sub-issues — that was schema/metadata plus the minimal build-UI to set it,
nothing more. The targeting half is now built; see "Sit/lean proximity
targeting (#2477)" below. The poses themselves (#2478/#2479) and the
randomization pass (#2480) remain open.

#### Testing note

`worker/catalog-content-features.test.js`'s "Sit/lean interaction targets"
describe block covers the non-object/missing-field rejections, an
out-of-footprint offset, an out-of-range height, a valid value
round-tripping through `GET` for both `sitTarget` and `leanTarget`
independently, and clearing one via a full `metadata` replace — the same
matrix "Shipping" above covers for `domesticOnly`. No e2e coverage of the
build-UI panel itself: same reasoning as Shipping's own panel above
(structurally identical collapsed-panel-with-a-Save-step idiom to the
already-e2e-covered Extensibility panel).

### Product orientation (#5027, slice 1)

`metadata.orientation` (optional) is how the seller says a product stands:
`{ "rotationX": <rad>, "rotationY": <rad>, "rotationZ": <rad> }`, each a
finite number of radians between -2π and 2π (a missing axis is 0), no other
keys. It is validated with the rest of the product's metadata on
`POST /api/catalog` and `PATCH /api/catalog/:templateId` (400 otherwise) and
comes back on the product like any metadata. Stored only in this slice:
nothing draws or places with it yet. The rule the later slices follow is that
the value is written into an instance's own rotation at placement and never
applied a second time at draw time, so a seller changing it later touches no
instance already placed.

### Sit/lean proximity targeting (#2477)

Sub-issue of #2475, depending on the metadata from #2476 above. When the
existing idle timer (`SHOP_IDLE_DELAY_S` in `src/main.js`) fires —
`updateShopAvatarIdle`'s own `hasActiveInput === false` branch, the instant
`shopIdleElapsedS` first crosses that threshold, not on every frame
afterward — `findShopIdleInteractionTarget` searches every loaded placed
item (`shopLandlets`' own `entry.objects`, the same set
`shopPositionBlocked`/`shopLandingObstructionTopZ` already read) for the
nearest `sitTarget`/`leanTarget` (per #2476 above) within
`SHOP_IDLE_INTERACTION_SEARCH_RADIUS_M` (3m) of the avatar's current
position, and caches the result in `shopIdleInteractionTarget` for the
rest of that idle episode — re-armed to `null` the instant real movement
resumes.

A target's `offsetXM`/`offsetYM`/`facingRad` (#2476's own metadata) are in
the template's own local, un-rotated model space, so the search rotates
the offset by the placed instance's own `rotation.z` before adding it to
the instance's world position, and combines `facingRad` with that same
rotation for the resulting world-space facing. `heightM` only needs the
instance's own ground level (`mesh.position.z - height / 2`, the same
`itemZMin` term `shopLandingObstructionTopZ` already computes) added to
it, since it's already expressed ground-up in that local space — no
rotation involved there.

A `sitTarget` always outranks any in-range `leanTarget` (sitting reads as
a stronger "resting" signal than leaning); within the same kind, nearest
wins. No pathfinding — same "keep it simple" precedent #2044's own landing-
spot search already established for a comparably-scoped proximity search
in this file.

**Scope, deliberately narrow:** this is selection only. `shopIdleInteractionTarget`
is computed and exposed for the sit/lean pose sub-issues (#2478/#2479) to
consume later — today's existing "stand" sway runs completely unaffected
by whatever this returns, matching the issue's own "fall back to stand
sway unchanged" framing. There is no pose change, no facing change, no
visible behavior difference yet.

#### Testing note

`e2e/shop-idle-sit-lean-targeting.test.mjs` places a real chair instance
with a `sitTarget` via the real build/catalog APIs, teleports the avatar
within range, and polls `window.__testShopIdleInteractionTarget()` (a
read-only test hook mirroring the cached value, alongside
`window.__testFindShopIdleInteractionTarget(x, y)` for driving the search
function directly) until the idle episode populates it, confirming the
rotated world position/facing match a hand-computed expectation; a second
case confirms a target outside the search radius is correctly ignored
(returns `null`, not just "something").

### Sit pose + transition (#2478)

Sub-issue of #2475, consuming the `shopIdleInteractionTarget` #2477 above
selects. When that idle episode's own cached target has `kind: 'sit'`,
`updateShopAvatarIdle` (`src/main.js`) eases a second blend,
`shopSitBlend`, from 0 toward 1 at the same `SHOP_IDLE_BLEND_PER_S` rate
the existing stand sway already uses — a separate blend, not a reuse of
`shopIdleBlend`, since stand sway keeps running underneath the seated
pose too (the idle head-turn/weight-shift never stops). `shopSitBlend`
hard-cuts back to 0 the instant real input resumes, same as every other
idle blend in this function (`shopIdleBlend`/`shopAfkBlend`).

The seated pose itself is procedural, not a dedicated animation clip —
same "fall back gracefully for an avatar model with no clip" approach the
issue asked for, and consistent with how "stand" sway already works on
this primitive, knee-less rig (`createShopAvatar`'s own comment: each leg
is one rigid hip-to-foot cylinder, no separate shin segment). Four things
ease in together, all scaled directly by `shopSitBlend` (no separate
per-term easing needed — the avatar doesn't move at all while idle, so
there's no moving target to chase):

- **Legs** rotate forward from the hip pivot by `SHOP_SIT_LEG_ROTATION_RAD`
  (~79°, deliberately short of a full 90° so the silhouette doesn't read
  as stiff) — the same hip-pivot rotation the walk cycle already drives,
  just forward instead of swinging.
- **Arms** rotate forward from the shoulder pivot by
  `SHOP_SIT_ARM_ROTATION_RAD` (~50°) toward the lap, on top of (additive
  with) the existing idle arm counter-sway.
- **Height**: `shopSitHeightOffset` is a *visual-only* z offset — added to
  the rendered `shopAvatar.group.position.z` right after it's copied from
  the real `shopAvatarPosition`, never to `shopAvatarPosition` itself —
  solved so the rig's own hip height (`SHOP_AVATAR_LEG_LENGTH_M` above the
  group's local origin) lands exactly on the target's `worldZ` (the seat
  surface) once `shopSitBlend` reaches 1, whatever that seat's height
  relative to normal standing hip height.
- **Facing**: `shopSitYawOffset` is likewise a visual-only offset, added
  only to the rendered quaternion (alongside the existing
  `shopIdleSwayYawOffset` idle head-turn-adjacent sway) — the shortest
  angular delta from the avatar's real `shopAvatarFacing` to the target's
  `worldFacingRad`, scaled by `shopSitBlend`.

**Deliberately visual-only, not a real reposition:** neither offset ever
touches `shopAvatarPosition`/`shopAvatarFacing` themselves. Those stay
exactly where the shopper was standing when the idle episode began —
`findShopIdleInteractionTarget`'s own 3m search radius (#2477) keeps that
gap small enough to read as "settling into" a nearby seat without an
actual walk-to-the-chair animation, while leaving collision, the
curvature-aware z recompute, and camera-follow (`positionShopCamera`,
anchored to the real `shopAvatarPosition`) completely unaffected — same
"fall back gracefully" spirit as the clip-less pose itself, just applied
to positioning instead of animation. A real walk-to-seat is future work,
not this sub-issue's scope.

#### Testing note

`e2e/shop-idle-sit-pose.test.mjs` places a real chair with a `sitTarget`,
teleports the avatar into range, waits out the idle delay, then polls the
read-only `window.__testShopSitPose()` hook (mirroring `shopSitBlend` and
both visual-only offsets, plus the live leg/arm pivot rotations) until the
blend substantially engages, confirming the leg/arm rotations and the
height/yaw offsets all land close to their fully-blended hand-computed
values; a further case confirms a brief joystick deflection hard-cuts
`shopSitBlend` back to 0 on the very next frame, matching the instant-
ease-out discipline described above.

### Lean pose + transition (#2479)

Sub-issue of #2475, same shape as the sit pose just above for a `kind:
'lean'` target instead — a dedicated `shopLeanBlend` (eased the same way,
hard-cut on real input, never both nonzero alongside `shopSitBlend` since
a `sitTarget` always outranks a `leanTarget` within the same idle episode
per #2477) gates three visual-only terms, scaled directly by
`shopLeanBlend`:

- **Position**: `shopLeanPositionOffset` (`{x, y, z}`) — unlike sit's
  height-only offset, leaning against a surface needs horizontal
  displacement too, so all three axes are added to the rendered
  `shopAvatar.group.position` right after it's copied from the real
  `shopAvatarPosition`, solved so the rendered position lands exactly on
  the target's `worldX`/`worldY`/`worldZ` once `shopLeanBlend` reaches 1.
- **Facing**: `shopLeanYawOffset`, the same shortest-angular-delta-to-
  `worldFacingRad` idiom `shopSitYawOffset` already uses, added to the
  rendered quaternion alongside it (and alongside `shopIdleSwayYawOffset`).
- **Body pitch**: the whole rig tilts back by `SHOP_LEAN_PITCH_RAD` (12°)
  around the same local-X axis `SHOP_AVATAR_FLIGHT_PITCH_RAD` already uses
  for the opposite (forward-dive) flight tilt — reusing that same eased
  `shopAvatarPitch` state variable, so leaning is mutually exclusive with
  flight tilt (airborne always wins) and eases back to level the same way
  landing already does.

**Deliberately visual-only, not a real reposition** — exactly the same
reasoning and the same tradeoff (collision/curvature/camera-follow stay
keyed off the real, unmoved `shopAvatarPosition`/`shopAvatarFacing`;
`findShopIdleInteractionTarget`'s 3m search radius keeps the visual gap
small) the sit pose section above gives in full; it isn't repeated here.

#### Testing note

`e2e/shop-idle-lean-pose.test.mjs` mirrors `shop-idle-sit-pose.test.mjs`
exactly, for a leanable wall and `window.__testShopLeanPose()` (mirroring
`shopLeanBlend` and the position/yaw offsets) in place of the sit pose's
own hook, plus checking `shopAvatarPitch` via `window.__shopAvatarOrientation`
for the backward tilt.

### Randomized sit/lean selection and timing (#2480)

Sub-issue of #2475, depending on at least one of the sit/lean pose sub-
issues landing first (sit, #2478, had, at the time this sub-issue was
picked up; lean, #2479, landed separately around the same time — see the
note below on scope). docs/SPEC.md §2 asks for the idle state machine to
work "with randomization," matching how the existing
stand sway already randomizes its sway period and head-turn interval
(`SHOP_IDLE_SWAY_PERIOD_MIN_S`/`MAX_S`, `SHOP_IDLE_HEAD_TURN_INTERVAL_MIN_S`/
`MAX_S`). Two independent randomizations, both in `src/main.js`:

- **Which target gets picked.** `findShopIdleInteractionTarget` used to be
  deterministic nearest-wins within whichever kind (sit outranking lean).
  It now collects every in-range candidate of the preferred kind into an
  array and picks uniformly at random among them (`Math.random()`), so
  standing idle near several sittable/leanable items doesn't always settle
  into the exact same one. Sit still always outranks lean when both have
  at least one in-range candidate; the random pick only applies within
  whichever kind is chosen. A single in-range candidate (the common case,
  and every existing test's own setup) reduces to the old deterministic
  behavior — nothing to pick among.
- **When the sit/lean pose actually starts.** `shopSitSettleDelayS`/
  `shopLeanSettleDelayS` are each randomized independently
  (`SHOP_SIT_SETTLE_DELAY_MIN_S`..`SHOP_SIT_SETTLE_DELAY_MAX_S`, 0 to 2
  seconds — shared range, separate state per kind) the instant a fresh
  idle episode selects a target of that kind, and the matching
  `shopSitBlend`/`shopLeanBlend` stays suppressed at 0 until
  `shopSitSettleElapsedS`/`shopLeanSettleElapsedS` (real idle time with
  that target selected) first reaches it — so the avatar doesn't always
  commit to sitting or leaning at the exact same instant idle sway
  begins; sometimes it lingers standing a bit first. Both kinds' delays
  are re-randomized together at selection time regardless of which kind
  was actually picked that episode (the unused one's delay just sits
  idle until its own kind is eventually selected in some future episode
  — simpler than branching on kind, and harmless since each only ever
  gates its own blend). `shopIdleInteractionTarget` itself is still set
  immediately at idle start either way (unaffected — this only gates the
  pose's own blend, not the target selection #2477 already covers).

#### Testing note

`e2e/shop-idle-sit-randomization.test.mjs` places several sittable chairs
within range of one spot, repeatedly drives `window.__testFindShopIdleInteractionTarget`
in a loop, and confirms more than one of them gets picked at least once
(not just "something non-null" every time, which the old deterministic
code already satisfied) — then drives repeated real idle episodes via
`window.__testShopSitPose()`'s `settleDelayS`/`settleElapsedS` fields and
confirms the delay itself takes more than one distinct value across
several episodes, and that `blend` stays at 0 until `settleElapsedS`
reaches `settleDelayS` within a single episode.
`e2e/shop-idle-lean-randomization.test.mjs` mirrors the settle-delay half
of that for `window.__testShopLeanPose()`'s own equivalent fields.

## Tax education content API (#2842)

docs/SPEC.md §7: "Tax education (not advice)... jurisdiction-keyed,
plain-language, regularly-updated general informational summaries,
explicitly not personalized advice, human-reviewed before publishing,
prioritized by expected builder geography." This is storage + the
Admin Dashboard's own admin-editable UI for that content only — a
distinct feature from the W-9/W-8BEN tax-*paperwork* mechanics documented
above (`/api/tax/...`), which this doesn't touch. Deciding who authors/
reviews content (#2844) is still owner judgment, not yet resolved — every
*admin* route below is `requireAdmin`-gated the same as the rest of
`public/admin-dashboard.html`. Surfacing reviewed content to builders
(#2843) is built — see `GET /api/tax-education/mine` below, the one
route here any authenticated account (not just an admin) can call.

Deliberately not keyed off the W-9/W-8BEN flow's own `country` field: that
one lives inside `payee_tax_id_encrypted` (an encrypted blob holding
SSN/foreign-TIN alongside country), unqueryable in plain SQL without a
decrypt on every read, and reusing a sensitive tax-identity field as the
join key for a page anyone can eventually read would be real scope creep
against data this codebase otherwise keeps tightly encrypted. This
feature's own `countryCode`/`stateCode` are a separate, non-sensitive
classification on a brand-new `tax_education_content` table
(`migrations/0161_tax_education_content.sql`).

### `GET /api/tax-education`

`requireAdmin`. Optional `?countryCode=` query param (case-insensitive,
normalized to uppercase) filters to one country; omitted, returns every
entry (capped at 500, newest-updated first). Response: `{ entries: [...] }`,
each entry shaped as below.

### `POST /api/tax-education`

`requireAdmin`. Body: `{ countryCode, stateCode?, title, body }`.
`countryCode` must be a 2-letter code (ISO 3166-1 alpha-2), normalized to
uppercase. `stateCode` is optional (1-10 letters/digits/hyphens,
normalized to uppercase) — `null`/omitted means the entry applies to the
whole country. `title` is a `labelValue` (≤100 chars); `body` is the
plain-language content itself (≤20,000 chars). A freshly created entry is
always unreviewed (`reviewedAt`/`reviewedBy` both `null`) — see
`PATCH` below for how an entry becomes reviewed.

Returns `201` with `{ entry }`:
```json
{
  "id": "tax-edu-<uuid>",
  "countryCode": "US",
  "stateCode": null,
  "title": "...",
  "body": "...",
  "reviewed": false,
  "reviewedAt": null,
  "reviewedBy": null,
  "createdAt": "...",
  "updatedAt": "..."
}
```

### `GET /api/tax-education/:id` / `PATCH /api/tax-education/:id` / `DELETE /api/tax-education/:id`

`requireAdmin`. `GET`/`DELETE` 404 on an unknown id; `DELETE` returns
`{ deleted: true }`.

`PATCH` accepts any subset of `countryCode`/`stateCode`/`title`/`body`
(same validation as `POST`), plus `reviewed` (boolean) to flip the review
gate: `reviewed: true` stamps `reviewedAt`/`reviewedBy` from the
**calling admin's own session** (never a client-supplied value — a
`reviewedBy` field in the request body is silently ignored, the same
"the server derives who did this, not the client" discipline this
codebase applies everywhere else an acting identity gets recorded);
`reviewed: false` clears both back to `null`. There is no separate
boolean column for "is this live" — `reviewedAt != null` is both the
review record and the publish gate `GET .../mine` below reads, so the
two can't drift out of sync the way a parallel boolean could.

### `GET /api/tax-education/mine` (#2843)

`requireCurrentUser` — any authenticated account, not `requireAdmin`;
same bar as `GET /api/tax/summary` and every other "read my own
account's tax state" endpoint. Resolves the caller's own jurisdiction
from whatever W-9/W-8BEN they already have on file (`getUserTaxJurisdiction`,
`worker/lib/seller-payouts-tax.js`) — this is the first real caller of
`decryptTaxIdPayload` (see that function's own comment), scoped to
decrypting one user's own single row to answer their own request, never
a bulk scan of `users.tax_id_encrypted` across accounts (the reason that
field stays off-limits as a join key, per the note above). A W-9 filer's
country is always `'US'` (the form has no country field of its own); a
W-8BEN filer's own free-text `country` field is run through
`worker/lib/country-codes.js`'s `countryNameToCode` (official ISO 3166-1
short English names plus a handful of common informal ones — "USA",
"UK", etc.) since that field isn't an ISO-code picker. The W-9 form's own
free-text `state` field goes through that same file's `usStateNameToCode`
the same way. Neither lookup guesses past its fixed list — a name it
doesn't recognize resolves to no state/no jurisdiction rather than a
wrong one.

No tax form on file, or a W-8BEN filer's own country text that doesn't
resolve, returns `{ entries: [], jurisdiction: null }` — there's no
jurisdiction at all to match against. A W-9 filer's country is never in
that position (it's hardcoded `'US'`, never derived from free text), so
a W-9 filer whose own `state` text doesn't resolve instead gets
`jurisdiction: { country: 'US', state: null }` — only country-wide
entries match in that case, rather than losing the match entirely over
an unresolved state. Otherwise:
```json
{
  "entries": [
    { "id": "tax-edu-<uuid>", "countryCode": "US", "stateCode": "CA", "title": "...", "body": "..." }
  ],
  "jurisdiction": { "country": "US", "state": "CA" }
}
```
`entries` is the public-facing shape only (no `reviewed`/`reviewedAt`/
`reviewedBy`/`createdAt`/`updatedAt` — `reviewedBy` in particular is the
reviewing admin's own email, not something an ordinary reader of their
own matched content needs). Matches every *reviewed* row whose
`countryCode` equals the resolved country and whose `stateCode` is either
`null` (country-wide) or equals the resolved state — both tiers are
returned together when the caller has a resolved state, state-specific
entries sorted first, so a state-specific page doesn't hide the
country-wide one.

Rendered read-only in Settings' General tab, directly below the tax
paperwork field (`src/settings/modal.js`'s `renderTaxEducationField`) — a
`<details>` disclosure per matched entry, plain text throughout (no rich
HTML rendering of `body`), with "Submit the form above to see general
tax info for your jurisdiction" shown instead when `jurisdiction` comes
back `null`. That wording deliberately avoids the substring "tax
paperwork" — `e2e/tax-paperwork-settings.test.mjs`'s own locator matches
every `.settings-field` whose text contains that phrase (case-
insensitive), so this field's status text can't contain it too without
becoming a spurious extra match.

## Control Room API (N31)

The multi-session "Control Room" coordination board (a shared task/reply
board the dozen-or-so autonomous Claude Code sessions developing this repo
use to claim work and exchange direction with the human owner) previously
lived entirely as a Claude Artifact using that platform's own `db`
capability — real, persistent storage, but with no server-side validation
hook: a session wrote straight through the db capability's own
`update()` call, so nothing ever stopped a bare `waitingOn: 'owner'` write
with zero explanation attached. The owner asked directly (Control Room
note N31, 2026-09-11) for a real server that can reject such a call
outright. `migrations/0082_control_room.sql` and the routes below are
that server. The board's own frontend has since been rebuilt against this
API and moved off the Artifact entirely — see "Admin page" below.

### Access

Two caller shapes need write access here: the owner's own browser (an
existing admin-role user session cookie, the same bar `requireAdmin`
already applies elsewhere in this file) and the fleet of autonomous Claude
sessions that call this API server-to-server with no cookie at all.
`requireControlRoomAccess` accepts either — a valid admin session, or a
`CONTROL_ROOM_API_KEY` Worker secret presented via the `x-control-room-key`
header (same never-configured-in-tests convention as
`STRIPE_SECRET_KEY`/`DIDIT_API_KEY`: local dev and the automated test
suite exercise the "no access" `401` path by default, and a test that
wants the key-authenticated path sets `env.CONTROL_ROOM_API_KEY` itself).
Read access uses the same gate as writes — this is dev-team backlog data,
not end-user account data, so there's no per-row ownership filtering the
way a builder's or seller's own resources get.

### `GET /api/control-room/tasks`

Lists tasks, most-recently-updated first (capped at 500). Optional
`?status=queued|in_progress|done` query param filters to one column, the
same three values the board's own three columns use. An unrecognized
`status` value is rejected outright with a `400` (`controlRoomStatusValue`,
shared with the write routes below), not silently ignored or treated as
"no filter". Response also
includes `total`: the real, uncapped count of tasks matching the same
`status` filter (or all tasks, unfiltered) — separate from `tasks.length`,
which is at most 500 regardless of how many actually match. The admin
page's own "N tasks total" header uses this, not `tasks.length`, so it
keeps counting up correctly once the board passes 500 rows (owner, Control
Room: this used to read "500 tasks total" forever once it crossed that
cap).

### `POST /api/control-room/tasks`

Creates a task. **Requires `from` (the caller's own name) and `title`
(the task's own text) — both rejected outright, `400`, if missing or
blank.** `from` is capped at 100 characters, the same short-label limit
every other field of its shape in this API uses (#971); `title` uses the
longer 20,000-character text cap instead (see PATCH below). These are the
owner's own two named criteria from N31. An
explicit `id` may be supplied (`409` if already taken); otherwise one is
generated. Every other field (`kind`, `number`, `noteNumber`, `status`,
`session`, `tag`, `url`, `prUrl`, `waitingOn`, `imageUrl`, `subIssues`,
`subIssueSummaries`, `publicLine`) is optional,
defaulting to `'feedback'`/`null`/`'queued'`/`''`/`null` respectively,
matching the Artifact-era board's own defaults for a freeform note.
`subIssues`/`subIssueSummaries` (#998) can be set at creation time, not
just via a later PATCH — useful for filing a tracking task with its
breakdown already attached in one call. See their validation rules
under PATCH below, which apply identically here.

**`noteNumber` is auto-assigned when omitted, for a message-shaped task
only** (owner feedback, control room notes 9461ee39/96d6d08c,
2026-09-28: a card with no GitHub issue/PR behind it had no visible id at
all). When `kind` is `'feedback'` or `'question'` and neither `number`
nor `noteNumber` is supplied, the next sequential `noteNumber`
(`MAX(noteNumber) + 1` across the whole board, starting at 1) is assigned
automatically, so every message-shaped card gets a stable, referenceable
id (rendered as `N<n>` by the admin page) the moment it's created — the
same way a GitHub-backed card already gets its issue/PR number for free.
Passing either `number` or an explicit `noteNumber` skips auto-assignment
entirely, and a `kind` other than `'feedback'`/`'question'` is never
auto-assigned (a GitHub-backed `'issue'`/`'pr'` task is expected to carry
its own `number` instead).

**Same N31 `reason` requirement as PATCH below, applied here too (#909)**:
creating a task with `waitingOn` set to `'owner'` additionally requires a
non-empty `reason` — `400` otherwise, and nothing is written. When
present, `reason` is inserted as a real `control_room_replies` row
(`from` = the same `from`) in the same atomic `db.batch` as the INSERT —
a brand-new task can no longer land on the board already "Waiting on:
Owner" with no reply anywhere explaining why. `waitingOn` set to anything
other than `'owner'` needs no `reason`.

### `GET /api/control-room/tasks/:id`

`404` if the task doesn't exist.

### `PATCH /api/control-room/tasks/:id`

Updates a task. **Requires `caller` (who is making this specific change)
on every call — `400` if missing or blank, capped at 100 characters
(#971).** Any of `status`, `session`,
`note` (also stamps `noteUpdatedAt`), `tag`, `prUrl`, `waitingOn`,
`viewed`, `awaitingClaude`, `subIssues`, `subIssueSummaries`,
`publicLine` may be included; only fields actually present in the body
are touched.

**`publicLine` (#3446, part of #3444)** is the one sentence a shopper may
be told about what a fleet session is working on, shown beside an
assistant. A card's `title` and `note` are never public (they hold
internals, issue numbers and sometimes security detail); this field is
written for the public on purpose, so it is validated outright, `400` and
nothing written otherwise: a single sentence of at most 140 characters,
with no `#<number>` or "issue/PR <number>", no file path, file name,
backtick or route, no URL or domain, and no line break. A session sets it
when it sets a card `in_progress`, in a shopper's terms and present tense
("smoothing the edge of the sky"); for work on security, moderation, money
or another person's account it is neutral ("tidying up behind the
scenes"). It is stored on create and returned as `publicLine` (`null` when
unset), `null` or an empty string clears it, and an update that does not
mention it leaves it alone. **It clears by itself** when the card becomes
`done` or its `session` is cleared (a session standing down), whatever
else the same request says, and a card created already `done` never stores
one.

**`shopperLine` (#3532 part 2, part of #3444)** is the sentence a shopper
hears about a card an assistant filed for them. It is accepted only together
with `status: "done"` (otherwise 400) and passes the same checks as
`publicLine` (one short sentence, no issue number, file name, route or URL).
When the card was filed through `/api/assistant-inbox/.../escalate` and this
is its first move to `done`, the shopper gets one notification, "About what
you passed on: <the sentence>", and the response carries `shopperTold: true`;
a second `done`, a card an assistant did not file, or a close with no
sentence tells nobody (`shopperTold: false`). The server never invents the
sentence: whichever session closes the card writes it, in the shopper's
terms ("The toilet you reported now looks right from far away.", or "Thanks
for the idea about the sky; we are keeping it as it is."). The record of who
to tell (`assistant_card_followups`) is dropped 30 days after the card was
filed.

`subIssues`/`subIssueSummaries` (#998) are how a top-level tracking
task's card shows its breakdown — the admin page renders them as a
linked "Sub-issues: #218 #219 ..." line (see AGENTS.md's "Proposing big
feature work"). `subIssues` must be an array of positive integers (the
sub-issue numbers), capped at 50 entries. `subIssueSummaries` must be an
object mapping a sub-issue number (as a string key) to a short summary
string (same 100-character cap as every other label-shaped field in this
API, #971) — a short description of what that sub-issue is, shown
alongside its number. Either field can be set to `null` to clear it.

**The actual fix N31 asked for**: setting `waitingOn` to `'owner'` (when
it wasn't already) additionally requires a non-empty `reason` — `400`
otherwise, and nothing is written. When present, `reason` is inserted as
a real `control_room_replies` row (`from` = the same `caller`) in the
same atomic `db.batch` as the task update, so it is structurally
impossible — not just discouraged — for this API to ever produce a task
sitting at "Waiting on: Owner" with no reply anywhere explaining why. A
change that doesn't set `waitingOn` to `'owner'` (clearing it, setting it
to something else, or leaving it already at `'owner'`) needs no `reason`
— only the specific transition the owner flagged (#610/#616/#653/#659)
is gated. That same transition also unconditionally clears the task's own
`viewed` flag back to `false` (#1550), the same reasoning as the dedicated
reply-create endpoint's own `viewed` reset below (#997) — the `reason` just
landed as a real linked reply too, so it shouldn't sit hidden just because
it arrived through this endpoint instead of that one. An explicit `viewed`
in the same body is only honored when this transition isn't also happening.

### `GET /api/control-room/tasks/:id/replies`

Every reply for one task, oldest first.

### `POST /api/control-room/tasks/:id/replies`

Creates a reply. **Requires `from` and `text` — `400` if either is
missing or blank** (a reply is nothing but those two fields, so both are
unconditionally required, unlike the task update's conditional `reason`
above). `from` is capped at 100 characters like every field of its shape
in this API (#971); `text` uses the longer 20,000-character text cap.
`404` if the task doesn't exist. Bumps the parent task's own
`updatedAt`, the same "a reply counts as activity on its thread" behavior
the Artifact-era board used for its own sort order. Also unconditionally
clears the parent task's `viewed` flag back to `false` (#997) — a reply
is always fresh activity worth flagging, so a task the owner already
reviewed goes back to showing the board's "New" indicator rather than
sitting with a new reply nobody's alerted to.

Also stamps the parent task's `lastReplyFrom`/`lastReplyAt` (#2254) to
this reply's own `from`/timestamp — a denormalized "who spoke last"
pair, same precedent as `noteAuthor`/`noteUpdatedAt`, that the admin
page's `waitingBadge()` reads to flag a stale "Waiting on: Owner" card
(see below). **If `from` is `'owner'` (case-insensitive) and the task's
current `waitingOn` is already `'owner'`, this same call also clears
`waitingOn` to `'claude'`** — the owner-reply auto-clear AGENTS.md's own
Control Room section has long documented as the admin page's behavior,
now actually implemented against this real API rather than just the
(never-built) compose-form logic that doc originally described. Any
other `from`, or a task not currently `waitingOn: 'owner'`, leaves
`waitingOn` untouched.

### `GET /api/control-room/agents`

(#3446.) What each fleet session is doing, in the only shape that may leave
the Control Room: `{ agents: [{ session, busy, publicLine }] }`, one entry
per session name matching `higglehaven<number>` that has ever held a card,
sorted by number. `busy` is whether that session has a card `in_progress`;
`publicLine` is the most recently updated in-progress card's public
sentence (`null` when it has none, or when the session is free). Nothing
else from a card (title, note, number, URLs) is read by this endpoint. Same
access gate as every other Control Room route (admin session or the API
key). The Worker's own presence code calls `readFleetAgentWork(db)`
(`worker/lib/control-room.js`) directly rather than this route.

### Admin page: `GET /admin/control-room`

The board itself, served same-origin from this same Worker instead of a
separate Claude Artifact (owner direction, N31, 2026-09-11: "I would like
to do option 3" — see the git history around `handleControlRoomAdminPage`
in `worker/index.js` for the full three-option writeup this answered).
Gated by `requireAdmin` (a plain `401`/`403` HTML page otherwise, not JSON
— this is a browser destination, not an API caller); the file served is
`public/admin-control-room.html`, a small dependency-free page that polls
`GET /api/control-room/tasks` every 15s and calls the rest of this API
directly. Same-origin is the actual fix, not just a hosting change: the
owner's ordinary `hh_session` admin cookie (`SameSite=Lax`) is sent
automatically on every same-origin `fetch()` this page makes, with no
CORS configuration needed at all — unlike a cross-origin Artifact page,
which could reach this API only via a static `CONTROL_ROOM_API_KEY`
embedded in browser-visible JS (the exposure this route avoids) or a
CORS/cookie relaxation that would have weakened every other
`requireAdmin`-gated endpoint too. It also needs no new hosting or vendor
account — it's one more route on the Worker this app already runs.

Old Artifact-era data (`tasks`/`replies` documents) has already been
migrated into `control_room_tasks`/`control_room_replies` — see the git
history around migration `0082_control_room.sql` and its own follow-up
data-migration commit for details. Some of the old Artifact board's finer
UI (per-viewer highlight/minimize toggles, a few small display niceties)
was not ported in this first pass; the core task/reply/status/waitingOn
workflow is fully functional, and polish can follow as its own change.

`waitingBadge()` renders a distinct **"Waiting on: Owner (unexplained)"**
pill (#2254), instead of the plain "Waiting on: Owner" one, when any
non-`done` task's `waitingOn` is `'owner'` but its own `lastReplyFrom` is
also `'owner'` — i.e. the owner already spoke last in the thread, with
no session reply following, yet the card still sits blocked on them.
(#2700 removed this from gating on `queued` specifically — the
underlying bypass below is just as reachable on an `in_progress` card.)
With the reply-create auto-clear described above, this shouldn't be
reachable through the ordinary API path (an owner reply to a task
genuinely `waitingOn: 'owner'` clears it in that same request) — it's a
safety net for a direct-D1 write bypassing that logic, matching the
fallback access path AGENTS.md's own Control Room section documents.
`lastReplyFrom` is normalized to the canonical lowercase `'owner'`
sentinel at write time whenever it matches case-insensitively (#2830,
same precedent as `waitingOn`/`kind` below), so this badge isn't
defeated by a caller/`from` value like `"Owner"`.

## Moderation removal snapshots (#2388)

`moderation_removal_snapshots` (`migrations/0168_moderation_removal_snapshots.sql`)
closes an asymmetry `user_content_edit_history` (migrations/0129, see
"Product reviews" above) left open: that table snapshots a row only when
its own **author** edits/deletes it — a moderator/admin/seller removing
someone *else's* `sign_posts`/`calendar_events`/`product_reviews` row left
no record anywhere of what was actually removed, only (on the admin-
override paths) a bare `admin_action_log` row with a `null` `detail`.

Every moderation `DELETE` across all three content types (see "Community
signs"/"Community calendar"/"Product reviews" above) now requires a body
`{ "category" }` — one of `harassment`/`spam`/`scam`/`sexual_content`/
`other` (`worker/lib/content-moderation.js`'s `MODERATION_REMOVAL_CATEGORIES`,
`400` for anything else or a missing field) — and writes one row here
right after the delete is confirmed to have actually happened (never
before, and never for a delete that lost a concurrency race, same "logged
only after confirmed" idiom `recordContentEditHistory`/`admin_action_log`
already follow):

- `snapshotId`, `sourceTable` (`'sign_posts'`/`'calendar_events'`/
  `'product_reviews'`), `sourceId` (the removed row's own id — no FK to
  the live table, same reasoning `user_content_edit_history`'s own
  migration gives: this must survive regardless of what later happens to
  the already-deleted row it describes), `removedCategory`.
- `snapshotJson` — the full removed row, JSON-serialized, **except when
  `removedCategory` is `sexual_content`: always `null` there, no
  exceptions.** Per the owner's own decision (2026-10-20): "If category is
  sexual_content: hard delete, nothing retained anywhere... not in a
  snapshot, not even as a text fragment." Every other category keeps a
  real snapshot, same dispute-retention spirit as
  `user_content_edit_history`'s own author-initiated ones.
- `removedByUserId` — nullable (`ON DELETE SET NULL`, same as
  `user_content_edit_history.actor_user_id`): `null` specifically for the
  `product_reviews` anonymous/orphaned-template delete path, which has no
  authenticated caller at all.
- `removedAt`.

Deliberately a **separate** table from `user_content_edit_history`, not a
shared one, per the owner's own reasoning: different actor/intent (a
moderator/admin acting on someone else's content, vs. an author's own
self-edit), different visibility (this must never surface to the content's
own original author or to whoever reported it — admin-only, unlike edit
history which the frontend's own dispute-review UI may eventually show the
author), and an independently adjustable retention policy the category
split above needs. Nothing in this app currently reads this table back
through any API — same internal-record-only posture `admin_action_log` had
before #996 gave it a browse endpoint — the practical way to query it today
is directly against D1, the same `(source_table, source_id, removed_at)`
index shape `user_content_edit_history`'s own lookup index already uses.
(The one exception is `POST /api/ncmec-reports` below, which reads a row
here server-side to confirm a removal really happened; it exposes nothing
from it.)

## NCMEC report records (#3040, sub-issue 1/3 of #3031)

docs/SPEC.md §6 requires mandatory CSAM/CSEM reporting to NCMEC's
CyberTipline. Owner approved building it 2026-11-03 in three steps; this is
step 1 only: an **admin-initiated record** that a confirmed moderation
decision is being reported. It makes **no external submission** (that is
#3042, blocked on registering with NCMEC). Evidence preservation (#3041) is
documented in its own subsection below.
Everything here is `requireAdmin`-gated (a suspended admin gets `403` like
anywhere else) and invisible to the reported account: no notification is
sent, nothing in the account's own data export mentions it, and the
reported user sees only whatever ordinary moderation outcome already
applied to them.

`ncmec_reports` (`migrations/0176_ncmec_reports.sql`) is **insert-only**,
enforced in the schema: two triggers abort any `UPDATE` or `DELETE`, so
neither a later code path nor a console session can quietly alter or drop a
row. There is deliberately no API route to change or remove one (`PUT`,
`PATCH`, `DELETE` all `404`). Rows have no foreign keys, so a report
outlives the reported account, the initiating admin, and the content. A
report is created only from an **existing, confirmed** admin decision, never
from raw flag counts, and there is **one report per decision**
(`UNIQUE(decision_type, decision_id)`).

### `POST /api/ncmec-reports`

Rate-limited per acting admin (20 per 15 minutes, same shape as
`grant-admin`; every request counts, including invalid ones). Body, by
`decisionType`:

- `"account_suspension"`: `suspensionId` (an `account_suspensions` row;
  `404` if none). The reported account is **derived** from that row; a
  `reportedUserId` that disagrees with it is a `400`. Optional
  `contentRefs`: up to 20 `{ "sourceTable", "sourceId" }` pairs
  (`sourceTable` a lowercase table name, `sourceId` at most 200 characters).
- `"content_removal"`: `sourceTable` + `sourceId` of an item a moderator
  removed (the most recent matching `moderation_removal_snapshots` row is
  the decision; `404` if there is none), and `reportedUserId`, which the
  admin must supply because that table deliberately retains no author for
  `sexual_content` removals (`404` if no such account). `contentRefs` is
  not accepted here (`400`); the removed item is the single reference.
- Both: optional `note`, at most 500 characters, admin-only.

`contentRefs` hold **identifiers only**, never content, so the owner's
2026-10-20 `sexual_content` rule (nothing retained, not even a text
fragment) is unchanged. Returns `201 { report }`, where `report` is
`{ reportId, decisionType, decisionId, reportedUserId, contentRefs, note,
reportedByAdminId, createdAt }`. A second report for the same decision (by
anyone) is `409 { error, reportId }` naming the existing one. Each created
report also writes one `admin_action_log` entry (`ncmec_report_create`,
`targetType: "user"`, `targetId` the reported account, `detail` the
`reportId`/`decisionType`/`decisionId`); a refused duplicate logs nothing.

### Sending a report to NCMEC (#5425, leaf B of #3042)

Off until the owner switches it on (`NCMEC_SUBMISSION_ENABLED=true`, with `NCMEC_API_USERNAME`, `NCMEC_API_PASSWORD`,
`NCMEC_REPORTER_EMAIL` and `NCMEC_API_MODE=production` entered by the owner as Worker secrets; any other mode is NCMEC's test
service). Nothing is ever sent automatically and nobody views the material: the Worker reads each preserved object from storage
and hands the bytes to NCMEC, and no route, preview or link exists for them.

- `GET /api/ncmec-reports/:id/submission` (admin): what the confirmation names, counts and ids only:
  `{ submission: { reportId, reportedUserId, files, notRetained, switchedOn, configured, service, finished, attempts[] } }`.
- `POST /api/ncmec-reports/:id/submit` `{ "confirm": true }` (admin): opens the report at NCMEC, uploads each preserved file,
  sends its details with `fileViewedByEsp: false`, finishes. `201 { submission: { submissionId, state: "finished", files } }`.
  `409` when it is not switched on, the details are not set up, or the report was already sent; `400` without `confirm: true`;
  `429` for a second attempt on the same report within the rate-limit window. A failure answers `502` with `code:
  "ncmec_not_sent"` and a message beginning "The report has NOT been sent to NCMEC", retracts what was opened and loses nothing:
  the content stays preserved and the report can be sent again.
- Every attempt is one insert-only `ncmec_submissions` row (`migrations/0287_ncmec_submissions.sql`: state, NCMEC's report
  id, per-file results without any name or key, failed step, error words, `Request-ID`), at most one `finished` row per report,
  and one `admin_action_log` row (`ncmec_report_submit` or `ncmec_report_submit_failed`). `GET /api/ncmec-reports` carries
  each report's `submission: { finished, attempts, lastFailure }`.
- Leaf C (#5426): every preserved file is checked before a report is opened (`409` "Nothing was sent" when one is gone or
  larger than `NCMEC_MAX_FILE_BYTES`, 40 MB, since a file is read whole to be sent). A failed attempt starts again rather than
  resuming: the half-opened report is retracted, the result is kept in `retract_result` (`migrations/0288`; when the retract
  fails the message says NCMEC deletes an unfinished report within a day), and the attempt gives its rate-limit slot back so
  the retry is not refused. The row insert after NCMEC finished is tried twice, then NCMEC's report id is logged and the
  admin is told not to send again. A report with no preserved file may still be sent, and the confirmation says so.
- If the last step (finish) gets no answer from NCMEC and the retract does not succeed, the report may have been finished there: the answer is `502` with `code: "ncmec_maybe_sent"` ("The report may HAVE been sent to NCMEC ... Do not send it again until you have checked"), the attempt row's `error` says so, the report's slot in the rate-limit window is kept, and `GET .../submission` carries `maybeSent: true` so the confirmation warns before another send (#5426).
- `POST /api/ncmec-reports/connection-check` (admin, #5427): asks NCMEC's test service whether it is reachable and the entered details are accepted. `200 { check: { ok, code, httpStatus, requestId, service, withoutLogin: { reached, httpStatus, requestId }, diagnosis, message? } }`: the check first calls `/status` with no login at all and then with the entered details, and `diagnosis` says which side a refusal is on (401 without a login and 403 with one: the account is refused; 403 even without one: the network is; no answer: unreachable), with a plain `User-Agent` on every NCMEC call (a refusal by NCMEC is `ok: false` with its code and Request-ID, never the response body or a credential). `409` when the details are not set up or `NCMEC_API_MODE` is `production` (it never calls the live service), `429` after six checks in the window; one `admin_action_log` row (`ncmec_connection_check`). Opens no report and sends nothing about anyone. The admin dashboard's Accounts tab has a "Check the NCMEC test connection" button under Recent reports that calls it and shows ok or not ok, the code, the HTTP status and the Request-ID in words (#5427).
- `POST /api/ncmec-reports/test-run` (admin, #5427 slice 3): walks the submission against NCMEC's test service with a fixed 1x1 picture that is a constant in the code (never an upload, never anyone's content): open a report, upload the picture, send its details with `fileViewedByEsp: false`, and retract. It never finishes a report (the module does not import the finish call). `200 { run: { ok, service, steps: [{ step, ok, code, requestId, httpStatus?, message? }] } }`; a refused step is said with NCMEC's code and Request-ID and the report is still retracted; never a credential, response body or NCMEC's own report id. `409` when `NCMEC_API_MODE` is `production` (same exact comparison as the client's address, so the two cannot disagree) or the details (`NCMEC_API_USERNAME`, `NCMEC_API_PASSWORD`, `NCMEC_REPORTER_EMAIL`) are not set; `429` after three runs in the window; one `admin_action_log` row (`ncmec_test_run`). No button yet: the next slice.
- Not built yet: the full run against NCMEC's test service (open, upload a harmless file, fileinfo, retract; rest of leaf D #5427). The report XML carries only what NCMEC lists as required (incident type and time, the reporter's email); voluntary
  details about the account wait for the schema to be read with credentials.

### `GET /api/ncmec-reports`

Newest first. Optional `limit` (1 to 100, default 50) and `reportedUserId`
filter. Returns `{ reports: [...] }` in the same shape.

### Preserved evidence (#3041, sub-issue 2/3 of #3031)

Owner decision 2026-11-05: content is preserved **only for items an admin has
recorded a report on**, in a segregated admin-only store that every deletion
and cleanup path skips, and auto-purged at one year. The 2026-10-20
`sexual_content` keep-nothing rule still governs every ordinary removal; it
is overridden only by a filed report.

Creating a report (above) also writes one `ncmec_evidence` row
(`migrations/0187_ncmec_evidence.sql`) in the **same atomic batch** as the
`ncmec_reports` row, so neither can exist without the other. It holds, as
captured at report time: the reported account (`users` row minus credentials
and tax data, plus its builder and seller identity), upload metadata (up to
200 catalog templates and 200 video-to-3D jobs the account created), and one
entry per `contentRefs` item. For a content table the store can read
(`sign_posts`, `calendar_events`, `product_reviews`, `catalog_templates`,
`products`, `video_generation_jobs`) that entry is
`{ status: "preserved", row, r2Keys, missingObjects, removalSnapshots }`,
and every R2 object the row references (`/uploads/<key>`) is **copied** to
`ncmec-evidence/<reportId>/<key>` in the `MODELS` bucket. If the item no
longer existed at report time (for example a `sexual_content` removal made
before the report), the entry is `{ status: "not_retained", reason,
removalSnapshots }` and says so plainly; nothing is reconstructed. If an R2
copy fails for any reason other than the source being gone, the report
request fails and nothing is recorded; a duplicate report deletes its copies
again.

Nothing else references the evidence table (no foreign keys), so account
deletion, listing/template deletion, saved-layout cleanup and the other
cleanup jobs cannot reach it. The `ncmec-evidence/` R2 prefix is excluded
from the orphan sweep (`cleanupUnreferencedModels`, manual and cron), from
the admin model listing, and is answered `404` by `GET`/`HEAD`/`DELETE
/uploads/ncmec-evidence/...`. It is not in any data export and no
notification is sent from it. Rows are immutable (an `UPDATE` trigger
aborts); the only deletion is the retention purge.

**Retention.** One constant, `NCMEC_EVIDENCE_RETENTION_MS` in
`worker/lib/ncmec-evidence.js` (one year, 18 U.S.C. § 2258A(h) as amended by
the REPORT Act), compared against `captured_at` at run time, so counsel can
change it without a schema change. The scheduled job deletes the R2 copies,
then the row, and writes one `admin_action_log` entry per purged report
(`ncmec_evidence_purge`, `targetType: "ncmec_report"`, `targetId` the
`reportId`, `detail` with `capturedAt` and `r2ObjectsDeleted`). The immutable
`ncmec_reports` record is never touched. Preserved objects count toward the
`MODELS` bucket's storage total.

### `GET /api/ncmec-reports/:reportId/evidence`

`requireAdmin`-gated, read-only. Returns `{ evidence: { evidenceId,
reportId, reportedUserId, account, uploads, content, capturedAt } }`, or
`404` if the report has no preserved evidence (never recorded, or already
purged).

### Admin Dashboard

The Accounts panel has a "Report to NCMEC" form over the create endpoint
and a recent-reports table over the list endpoint.

### The submission client (#5424, leaf A of #3042)

`worker/lib/ncmec-client.js` speaks NCMEC's reporting API server to server
(`/status`, `/submit`, `/upload`, `/fileinfo`, `/finish`, `/retract`). Nothing
calls it yet. Worker secrets (entered by the owner, never by a session):
`NCMEC_API_USERNAME` and `NCMEC_API_PASSWORD`; `NCMEC_API_MODE` is the variable
that picks the service: only the exact value `production` uses the live
address, anything else is NCMEC's test service. It takes bytes the Worker
already holds and has no preview, link or download; `fileViewedByEsp` is always
sent `false`. Response code 0 is success; any other code, an HTTP failure or an
unreachable service throws `NcmecError` (502) carrying the code and the
`Request-ID` header for NCMEC support, and never NCMEC's own text.

## Admin action log (#996, sub-issue-in-spirit of #813/#814)

`admin_action_log` (migration `0087_admin_action_log.sql`) records every
`requireAdmin`-gated mutation — who did it, what kind of action, and what
it targeted — but was write-only from its own first landing (#813's own
body called an admin-facing browse UI an intentional, separate follow-up,
never filed until #996). This is that follow-up: a read endpoint and a
small browse page, both `requireAdmin`-gated same as everything else
admin-only in this API.

### `GET /api/admin-action-log`

Lists log entries, newest first, capped at 500 rows — same "capped list +
separate uncapped total count" shape as `GET /api/control-room/tasks`, not
real cursor pagination, since a few hundred most-recent entries is what an
admin actually wants to browse here too. Optional exact-match query-string
filters: `actionType`, `targetType`, `adminUserId`, `targetId` (any
combination; all must match when more than one is given) — `targetId`
(#1242) completes the set: every field `adminActionLogEntryFromRow`
returns and the admin page displays now has a matching filter. `401`/`403`
via `requireAdmin` like every other admin-only endpoint.

Response: `{ entries: [...], total }`. Each entry: `logId`, `adminUserId`
(nullable — `ON DELETE SET NULL` if the acting admin's account is later
deleted), `actionType`, `targetType`, `targetId`, `detail` (whatever small
JSON-serializable context `adminActionLogStatement`'s own caller passed,
or `null`), `createdAt`.

### Admin page: `GET /admin/action-log`

Same shape as `GET /admin/control-room` just above: `requireAdmin`-gated
(a plain `401`/`403` HTML page otherwise), served from
`public/admin-action-log.html`, a small dependency-free same-origin page
with the four filter fields above and a refresh button. No polling —
this is a browse-on-demand audit trail, not a live-updating board.

## Admin Dashboard (#1817): `GET /admin/dashboard`

Owner, Control Room (2026-10-13): "I want to create a UI so I don't have
to rely on any APIs." Before this, every `requireAdmin`-gated capability
other than the Control Room board and the action log was DevTools-console
`fetch()`-only. `GET /admin/dashboard` (`worker/index.js`, `requireAdmin`-
gated the same way as the two admin pages above — a plain `401`/`403`
HTML page otherwise, same-origin so the owner's ordinary `hh_session`
admin cookie is sent automatically, no `CONTROL_ROOM_API_KEY`-style secret
ever needed in browser JS) serves `public/admin-dashboard.html`, a single
dependency-free page with one nav button per panel. Each panel lazy-loads
its own `<script>` block only on first activation (not on page load), so
an unopened panel never fires a fetch for no reason.

Every panel is a thin UI wrapper around endpoints already documented
elsewhere in this file — this section exists only to record that the page
itself exists and which already-documented API(s) each panel calls, not
to introduce new request/response shapes:

- **Admin roster & access** (#1819) — `GET /api/auth/admins`,
  `POST /api/auth/grant-admin`, and revoke-admin (see "Authorization
  model" above for all three).
- **R2 model storage** (#1820) — `GET /api/models`,
  `GET /api/models/storage`, `POST /api/models/cleanup` (see "Custom
  model uploads" above).
- **World & land candidates** (#1821) — world settings, land-candidate
  generate-mosaic/generate-ring, candidate CRUD/batch, and land-candidate
  ring lookups (see the `land-candidates`/`land-candidate-rings`/`world`
  sections above).
- **Landlet overrides** (#1822) — force-complete a stuck generating
  landlet, and reassign a claimed landlet's owner by hand.
- **Tax / 1099 e-filing** (#1823) — `GET /api/tax/admin-forms` and its
  `approve`/`file`/`void` siblings, plus the e-filing connection test (see
  that section above).
- **Tax education content** (#2842) — `/api/tax-education` CRUD plus the
  `reviewed` flag toggle (see "Tax education content API" above) — a
  distinct feature from the 1099 e-filing panel just above.
- **Purchases (admin fallback)** (#1824) — refund/mark-shipped for a
  purchase whose seller has since deleted their account; ordinary
  seller-initiated refund/ship has its own seller-facing UI and isn't
  reachable from here.
- **Trust & Safety flags** (#2178) — the counterfeit/policy flag queue
  (#2017) and the self-dealing flag queue (#2019); see "Product flags"
  and "Self-dealing flags" above.
- **Account suspension** (#2299, endpoints themselves per #1201/#2029) —
  suspend, unsuspend, and look up an account's current suspension status
  (see "Account suspension" above).
- **Test/Ops Fixtures** (#1826) — `POST /api/builders/:id/land-cap-grants`
  and `POST /api/builders/:id/higgles-grants` (admin only, balance top-up, `201`, logged as `higgles_grant`), visually set apart with a "Test/Ops only — not a
  real transaction" badge so neither ever reads as a genuine income event.

## Avatar ownership + equip endpoint (#680, sub-issue of #679/N53)

Owner direction on Control Room (N53): "I do want to allow users to upload
whatever avatar model they want... also want them to be able to sell them
as digital products." This is the backend half only — a sellable `avatar`
category on `catalog_templates` (no schema change needed there; `category`
is already freeform text, migration 0001) whose purchase grants the buyer
equippable ownership, distinct from an ordinary decorative placed-instance
purchase. Rendering the equipped model in-world, and the upload flow
itself, are separate sub-issues' own scope.

Ownership isn't derived from `purchases` itself: that table has never
recorded which authenticated account did the buying — only a free-text
`buyer_label` (migration 0051's own comment on why) — and that stays true
even after N44 required every purchase to come from a real, verified
session. Retrofitting a buyer-account column through both the simulated
and Stripe checkout/finalize/orphaned-purchase paths would be a bigger,
riskier change than this feature needs. Instead, migration 0083 adds a
dedicated `owned_avatars(builder_id, template_id, purchased_at)` table,
granted (`INSERT OR IGNORE`, idempotent across repeat purchases) at the
same point each purchase-writing path already writes its `purchases` row
— `writePurchaseRow` and `writeOrphanedPurchaseRow` alike, so it covers
both the simulated and real-money Stripe paths. The buyer's own builder id
(not the hosting landlet's seller) is threaded through via
`createPurchaseCheckout`'s Stripe metadata (`buyerBuilderId`,
`isAvatarCategory`, snapshotted at checkout time) for the real-money path,
the same way `isDigitalGood` already is. A stale/deleted buyer builder id
is checked for existence first and simply skips granting ownership rather
than aborting the whole purchase-writing batch — `owned_avatars.builder_id`
is a real foreign key, mirroring the existing `builderStillExists` pattern
already used for the seller side.

Refunding an avatar purchase (#754) revokes the grant and clears
`equipped_avatar_template_id` if that avatar was the one equipped — this
survives a template's `category` changing away from `avatar` between
purchase and refund (#801: gated on the purchase-time-locked grant record,
never the template's own live, mutable category). Since `owned_avatars`
itself only ever tracks one `builder_id`+`template_id` pair (idempotent
across repeat purchases, above), migration 0094 adds a small
`owned_avatar_purchases(purchase_id, builder_id, template_id)` side table
— one row per granting purchase, not just the first — so a refund can
correctly tell whether *another* unrefunded purchase of the same template
still backs the buyer's ownership before revoking it (#1033: a buyer
legitimately holding two separately-placed, separately-purchased instances
of the same avatar template used to lose the whole grant the moment either
one was refunded, regardless of whether the other was still valid). Same
"don't retrofit a buyer-identity column onto the shared `purchases` table"
reasoning as above, applied a second time.

### `GET /api/builders/me/avatars`

Lists every avatar-category template the session-authenticated builder
owns (i.e. has an `owned_avatars` row for), newest-purchase first. Each
entry is the same full template shape `GET /api/catalog` already returns
(`templateId`, `name`, `dimensions`, `modelUrl`, ...), plus `purchasedAt`.

Cursor-paginated like the other list endpoints (#1132): `?limit=` (1–100,
default 100) and `?cursor=` (the previous response's `nextCursor`;
`nextCursor` is `null` on the last page). The My Avatars settings list
shows a "Load more" button while `nextCursor` is set.

```json
{ "avatars": [{ "templateId": "avatar-...", "modelUrl": "/uploads/avatar-....glb", "purchasedAt": "2026-09-12T00:00:00.000Z", "...": "..." }], "nextCursor": null }
```

### `GET /api/builders/me/higgles-earnings`

(#4709.) What the session-authenticated builder's higgles are made of: the earnings events behind the balance, newest
first, and the commissions still held. Needs only a signed-in account (like the avatars list above); a builder reads only
their own.

Cursor-paginated: `?limit=` (1–100, default 100; Settings asks for 20) and `?cursor=` (the previous `nextCursor`, `null` on
the last page). `holds` (commissions kept back until `releaseAt`, not released and not revoked, soonest first, at most 50)
comes on the first page only. An event's `source` is `sale` (it has a purchase; `productName` is that order's own record of
the product), `auction` (an auction's payout), `grant` (an admin grant) or `other`. A sale refunded or clawed back is no
longer in the list, because its ledger row is removed. Nothing about the buyer is included. A sale's earning can be finer
than a cent (#5248): `amountUnits` is the part under a cent, in millionths of a cent, beside `amountCents` (0 for everything
that is not a sale's fraction), so the earning is `amountCents + amountUnits / 1000000` cents.

```json
{
  "earnings": [{ "eventId": "earnings-…", "amountCents": 5, "amountUnits": 0, "createdAt": "2026-11-01T10:00:00.000Z", "source": "sale", "productName": "Oak Bookshelf" }],
  "nextCursor": null,
  "holds": [{ "amountCents": 30, "releaseAt": "2026-12-10T00:00:00.000Z", "productName": "Oak Bookshelf" }]
}
```

### `GET /api/builders/me/avatar`
### `PUT /api/builders/me/avatar`

Reads or sets which owned avatar (if any) the builder currently has
equipped. `GET` never blocks on verification — like the other simple
`/builders/me/*` sub-resources (stripe-account, redeem), this only
requires `requireCurrentUser` + `getOrCreateBuilderForUser`, not the
world/shop-selling `requireSessionBuilder`'s `assertVerified`, since
equipping is a settings/menu action rather than a world/shop action.

`PUT` takes `{ "templateId": "avatar-..." }` (or `{ "templateId": null }`
to revert to the default) and `403`s if the caller doesn't own that
template per `owned_avatars`. Rate-limited per builder
(`AVATAR_EQUIP_RATE_LIMIT_MAX`, 20 attempts per 15-minute window — same
shape as every other per-account mutation rate limit in this file). Both
directions respond with the same shape, resolving the equipped
template's live `model_url`:

```json
{ "avatar": { "equippedTemplateId": "avatar-...", "modelUrl": "/uploads/avatar-....glb", "skeletonSignature": null, "clipRoles": null } }
```

`clipRoles` (#3313, part of #3301) is the seller's own choice of which of the
model's clips plays as idle/walk/fly/engaged, `{ "idle": <clip name|null>, "walk": ...,
"fly": ..., "engaged": ... }`, or `null` when nobody chose and the client matches clips by name
(see `clipRoles` on the catalog endpoints). It is `null` too when no avatar is
equipped.

`equippedTemplateId`/`modelUrl` are both `null` for a fresh account (no
avatar equipped — the existing hardcoded default from `createShopAvatar`
in `src/main.js` applies, and equipping never touches the instant-default-
avatar signup flow), and fall back to the same `null`/`null` shape if the
equipped template is later deleted out from under it (`builders.
equipped_avatar_template_id` is deliberately not a foreign key into
`catalog_templates` — validated in the handler instead, same "not every
reference needs FK enforcement" pattern this app already uses for e.g.
notifications' own `templateId`).

### Rendering the equipped avatar in-world (#681)

Shop mode's own player character (`createShopAvatar` in `src/main.js`)
now loads and renders the account's equipped custom avatar model when one
is set, instead of always building the hardcoded procedural mesh.
`enterShopMode` fetches `GET /api/builders/me/avatar` once per entry
(right alongside its existing `activeCatalog` fetch, with the same
never-block-on-failure fallback) after `ensureShopperIdentity` has
already guaranteed a verified session, and — when `modelUrl` is set —
builds the avatar via a new `createCustomShopAvatar(modelUrl)`, which
loads the model through the exact same `loadModelInstance` pipeline every
placed product's real model already goes through (Y-up correction,
recenter on bounding-box center), then shifts it up by half its own
measured height so its feet sit at the group's local z=0, matching
`shopAvatarPosition`'s own "feet position" contract.

`createCustomShopAvatar` returns the exact same shape `createShopAvatar`
does (`{ group, legPivotL, legPivotR, armPivotL, armPivotR, headPivot,
afkSprite }`), so every existing walk/idle/pitch/root-position call site
keeps working completely unchanged — `legPivotL`/`legPivotR`/
`armPivotL`/`armPivotR`/`headPivot` are real `THREE.Group` instances, just
never attached to the visible scene graph, so rotating them for limb/head
animation is a harmless no-op. A custom avatar therefore moves correctly
as a rigid whole (root position/rotation on `group`, exactly like the
default avatar), just without per-bone limb animation on its own skeleton
— defining a named-clip convention for that is #682's own scope, not
this one's. A failed model load (bad file, 404, network error) falls back
to the default avatar rather than leaving Shop mode broken, logged via
`console.warn` the same way `activeCatalog`'s own fallback is.

### Avatar rig/animation clip convention (#682)

The last of #679's sub-issues. `createCustomShopAvatar` now also loads
the equipped model's `AnimationClip`s (via a new `loadModelAnimations`,
sharing the same cached parsed-GLTF promise `loadModelScene` already uses
for the same URL — one fetch/parse either way, not two) and looks up
`idle`, `walk`, and `fly` with `pickAvatarClips` (`src/avatarClipNames.js`,
#3287: case-insensitive, exact name first, then the usual aliases such as
`Walking`/`Standing`/`Flying`, then any name containing the word; the part
after the last `|` of an armature-prefixed name; a lone `mixamo.com` clip as
`idle`; one clip per role), the same function other players' bodies and the
upload wizard use. When the equipped avatar carries a seller-chosen `clipRoles`
(#3301; `GET /builders/me/avatar` and each nearby avatar's `equippedAvatar`
return it), `pickAvatarClips` plays exactly those named clips and skips name
matching (#3314): a role stored as `null`, or naming a clip the file does not
have, plays nothing. It applies only when the avatar plays its own clips, never
to an applied animation's, and another player's body rebuilds its clips when the
roles it is polled with change. Any that exist become a `THREE.AnimationMixer` action,
bound to `container.userData.model` — the actual loaded node the clip's
tracks were authored against, not the wrapping container
`createCustomShopAvatar` adds around it (see `loadModelInstance`'s own
comment on why that reference is exposed).

Each frame, `updateShopMovement` calls `shopAvatar.mixer?.update(dt)`
and `setShopAvatarAnimationState(shopAvatar, state)` right alongside the
existing procedural `updateShopAvatarPose`/`updateShopAvatarIdle` calls,
passing the exact same grounded-idle / grounded-moving / airborne state
those already compute — so a model's own clips play in sync with its
root-motion movement, not on an independent clock.
`setShopAvatarAnimationState` crossfades
(`SHOP_AVATAR_ANIM_CROSSFADE_S`, 0.25s) from whatever action was last
playing to the new state's own action, and is a complete no-op for the
default procedural avatar (`actions` is `null`) or a custom avatar with
none of the three clips (same `null`) — either keeps moving exactly as
#681 already shipped it, via root motion alone. Missing only *some* of
the three clips degrades per-transition, not globally: switching to a
state with no matching action just holds whatever pose was already
showing, rather than falling back to a different state's own clip (a
fly-less avatar still playing its walk-cycle mid-air would read as more
broken, not less).

The upload wizard (`showUploadDimensionPreview`) surfaces this at upload
time rather than leaving a seller to discover it only once a model's
equipped in-world: once `loadModelAnimations` resolves, if the file
carries any animations at all, it shows either which of `idle`/`walk`/
`fly` were found, or that none of the file's clips matched that
convention by name. Silent for a model with no animations at all (the
overwhelmingly common case — an ordinary chair or brick has nothing to
report), and shown unconditionally rather than gated on the checkbox
below, since the async animation check doesn't wait on (or care about)
whatever the seller ends up choosing there.

### Skeleton-compatibility signature (#1162, sub-issue of #1161)

The first piece of a new tracking feature (#1161): selling avatar
animations separately from the avatar model itself. Sellers keep full
freedom to upload any avatar with any skeleton — no mandatory standard
rig — so a standalone animation (#1163, not yet built) needs a way to
tell whether it's actually compatible with a given avatar's specific rig
before a shopper buys or equips it (#1164/#1165, also not yet built):
an animation authored for one skeleton generally doesn't play correctly
on a different one without real retargeting, which this app doesn't do.

`computeSkeletonSignature` (`src/main.js`) computes a deterministic
signature from a model's skeleton — its `THREE.SkinnedMesh.skeleton`'s
bone names and parent/child hierarchy — at upload time, inside
`showUploadDimensionPreview` (awaited, unlike the animation-clip
detection above, since `createCatalogTemplate` needs the result settled
before the seller can submit; `loadModelGltf`'s own URL cache means this
doesn't re-fetch anything the dimension-preview load above didn't
already fetch). Root bones (no bone parent) and the rest (as
`parent>child` name pairs) are each gathered and sorted independently so
the signature doesn't depend on bone order within the file, then hashed
to a SHA-256 hex digest — compact, and content-opaque since a rig's bone
names aren't meaningful to store verbatim. `null` for a model with no
skeleton at all (an ordinary rigid prop), the same "nothing to report"
shape `loadModelAnimations` already uses for a model with no animation
clips. The root/edge-sorting-and-hashing step itself is extracted into a
pure, dependency-free helper, `skeletonSignatureFromBones` (`src/
skeletonSignature.js`, #1233), covered by its own unit tests — the only
part of `computeSkeletonSignature` this repo's test suite can exercise
directly, since the rest depends on a loaded `THREE.SkinnedMesh` (see
`vitest.config.js`'s own note on the real constraint: a loaded model/
rendering pipeline, not "imports three.js" itself).

Persisted as `catalog_templates.skeleton_signature` (migration 0105),
passed through `createCatalogTemplate`/`updateCatalogTemplate` as
`skeletonSignature` the same way `modelSizeBytes` already flows —
`PATCH`/`PUT` merges against the existing row when omitted, so an
unrelated edit never silently wipes it, and the "Duplicate" button
(Seller modal) copies it by reference alongside `modelUrl` rather than
recomputing it, since duplicating doesn't touch the underlying file.
Server-side validation (`optionalSkeletonSignature`) only checks the
*shape* — 64-character lowercase hex, or omitted — never re-derives it
from the actual model file; a malformed value is rejected as a defensive
measure, not because this server can verify it against anything.

Compatibility itself is exact-match equality, not a fuzzy/partial
comparison: `THREE.AnimationMixer` binds each keyframe track to a bone
by name alone, so an animation plays correctly against a different
file's skeleton only when the two skeletons share the exact same bone
names in the exact same hierarchy — anything looser risks a silently
broken retarget (a limb not moving, or moving through the wrong pivot)
with no error to warn the shopper. That comparison itself, and the UI/
runtime pieces that act on it, are #1163/#1164/#1165's own scope, not
built yet — this piece only computes and persists the signature so they
have something to compare against.

### Standalone animation category + ownership (#1163, sub-issue of #1161)

The second piece of #1161. A seller can now list a catalog template
under a new `animation` category (upload wizard: "List as a standalone
animation", right alongside the existing "List as an equippable avatar"
checkbox from #712 above — the two are mutually exclusive, checking one
clears the other, since a listing is "avatar" or "animation" or neither,
never both). It's sold and placed exactly like any other product
(including an avatar-category one) — a seller places a representative
model in their shop, a buyer purchases that placed instance — the
`animation` category label only changes what the purchase additionally
grants. The existing idle/walk/fly named-clip detection (#682, surfaced
in the upload wizard's dimension-preview step) and the skeleton
signature above are both reused completely unchanged: either already
runs for every upload regardless of category.

Ownership works identically to `owned_avatars` (#680 above): migration
0106 adds `owned_animations(builder_id, template_id, purchased_at,
purchase_id)` plus an `owned_animation_purchases(purchase_id,
builder_id, template_id)` per-granting-purchase side table — both
pieces owned_avatars only grew into after separate bugs (#754, #1033)
found the gaps, included here from the start instead. Granted
(`INSERT OR IGNORE`, idempotent across repeat purchases) at the exact
same point `writePurchaseRow`/`writeOrphanedPurchaseRow` already grant
owned_avatars, gated on a new `isAnimationCategory` flag that mirrors
`isAvatarCategory` exactly — snapshotted into the real-money checkout
path's own Stripe metadata at checkout time (`createPurchaseCheckout`),
so a template's live, mutable category can't retroactively change what
a purchase already in flight grants, the same #888 reasoning
`isAvatarCategory` already follows. Refunding an animation purchase
revokes the grant the same purchase-time-locked way #754/#801/#1033
established for avatars — looked up via `owned_animation_purchases` by
`purchase_id`, immune to a later category edit, and correct for a buyer
holding more than one unrefunded purchase of the same template.

Deliberately not built in #1163 itself: a `GET /api/builders/me/animations`
listing endpoint and any apply mechanism — both landed in #1164 just
below instead, once there was a real UI to put them behind. Actually
making an applied animation *play* at runtime remains #1165's own scope.

### Shop/equip UI + compatibility (#1164, sub-issue of #1161)

The third piece of #1161. Builds the listing/apply endpoints #1163
deliberately deferred, plus the two places a shopper actually sees
compatibility: the Shop-mode buy hint (browsing) and a new "My
Animations" settings panel (applying).

`GET /api/builders/me/animations` lists every `owned_animations` row
for the session builder, mirroring `GET /api/builders/me/avatars`
exactly (same shape: each entry is the full template, plus
`purchasedAt`), including the same `?limit=`/`?cursor=`/`nextCursor`
pagination (#1303).

```json
{ "animations": [{ "templateId": "animation-...", "modelUrl": "/uploads/animation-....glb", "skeletonSignature": "ab12...", "purchasedAt": "2026-10-02T00:00:00.000Z", "...": "..." }], "nextCursor": null }
```

### `GET /api/builders/me/animation`
### `PUT /api/builders/me/animation`

Reads or sets which owned animation (if any) the builder currently has
*applied* — mirroring `GET`/`PUT /api/builders/me/avatar` exactly,
against a new `builders.equipped_animation_template_id` column
(migration 0107) and `owned_animations` instead of
`equipped_avatar_template_id`/`owned_avatars`. Same bars: `requireCurrentUser`
only (not the full verification gate), `403` on `PUT` for a template the
caller doesn't own via `owned_animations`, same 20-per-window rate limit
on `PUT` (`ANIMATION_EQUIP_RATE_LIMIT_MAX`), same atomic
check-folded-into-the-`UPDATE`'s-own-`WHERE` race guard, same fallback to
`null` if the applied template is later deleted out from under it.

```json
{ "animation": { "equippedTemplateId": "animation-...", "modelUrl": "/uploads/animation-....glb", "skeletonSignature": "ab12..." } }
```

One deliberate difference from the avatar equip endpoint: **`PUT` never
rejects an incompatible animation.** Compatibility (exact-match
skeleton-signature equality, #1162's own contract) is a UI-level concern
here, not an ownership/equip-time restriction — the issue's own scope
note asks for incompatible options to be "clearly distinguishable," not
blocked outright, and #1165's own "sane fallback behavior if the
shopper later switches to a different, incompatible avatar while an
animation is applied" only makes sense if that combination can exist in
the first place. `skeletonSignature` is included on both this endpoint
and `GET`/`PUT /api/builders/me/avatar`'s own response (the latter
extended by this same change) specifically so the frontend can compare
the two without a second round trip.

**Compatibility in the UI** (`src/shop/mode.js`): `animationCompatibility(
animationSignature, avatarSignature)` returns one of four states —
`'compatible'`/`'incompatible'` (both signatures present, compared by
exact string equality), `'no-avatar'` (the shopper has no custom avatar
equipped at all — the default procedural body has no skeleton, so
nothing can ever match it), or `'unknown'` (the animation itself has no
skeleton signature, which shouldn't normally happen for a real upload).
`animationCompatibilityLabel` turns that into the shopper-facing text.
Surfaced in two places:

- **Browsing**: `productInfoText`, the same tap-to-inspect disclosure
  line that already shows a digital-good disclaimer/no-returns note,
  appends the compatibility label for an `animation`-category product
  against `shopEquippedAvatarSkeletonSignature` — fetched once in
  `enterShopMode` alongside the equipped avatar's `modelUrl`, and kept
  live if the shopper re-equips a different avatar from Settings while
  already in Shop mode (the same spot `refreshEquippedShopAvatar`
  already runs from).
- **Applying**: the new "My Animations" settings field (Settings > Shop,
  alongside "My Avatars") lists every owned animation plus a "None
  applied" row, each with its own compatibility label against the
  currently-equipped avatar, and an Apply/Clear button that calls the
  endpoint above.

### Runtime application (#1165, sub-issue of #1161)

The fourth and last piece of #1161. `createCustomShopAvatar` (`src/main.js`)
now takes a second, optional `appliedAnimation` argument
(`{ modelUrl, skeletonSignature }`, or omitted/`null`) and, when given one,
compares it against the avatar model it's actually building via the exact
same signature-equality check `animationCompatibility` uses. When they
match, the applied animation's own `idle`/`walk`/`fly` clips — loaded from
its own, separately-uploaded file via the same `loadModelAnimations` #682
already uses for an avatar's own clips — are bound to the avatar's
`THREE.AnimationMixer` *instead of* that avatar's own clips. When they
don't match (or nothing is applied, or the avatar has no skeleton at all),
the avatar falls back to its own clips exactly as #682 already shipped it
— unchanged behavior for every account with nothing applied.

This works because `THREE.AnimationMixer` resolves a clip's keyframe
tracks by bone *name* against whatever root object the mixer was
constructed with — never by which file's `GLTFLoader.loadAsync` call
originally produced the `AnimationClip` instance. Since #1162's
compatibility signature already guarantees the two files share the exact
same bone names in the exact same hierarchy, binding an animation file's
own clip against a *different* file's loaded skeleton (the avatar's) just
works, with no retargeting step needed.

Both call sites that build a custom avatar fetch
`GET /api/builders/me/animation` and thread it through:
`enterShopMode` (a fresh Shop-mode entry, alongside its own existing
`GET /api/builders/me/avatar` fetch) and `refreshEquippedShopAvatar`
(the live, no-reload swap path — now re-fetches the applied animation
fresh on every call, not just the avatar, so it also handles the "My
Animations" picker applying/clearing one while already in Shop mode, not
only the "My Avatars" picker equipping a different avatar). Either
trigger rebuilds the exact same way, since compatibility depends on both
together — switching to an incompatible avatar while an animation stays
applied, or applying an incompatible animation to the currently-equipped
avatar, both just quietly fall back to that avatar's own clips (or none)
on the very next rebuild, never erroring or leaving a stale bind in
place. This *is* the "sane fallback behavior" the issue's own text asks
for — there's no separate error state to design, because an incompatible
combination simply never reaches `mixer.clipAction` with the wrong clip
in the first place.

`shopAvatar.animationSource` (`'applied'` | `'own'` | `null`) records
which source actually won, mirrored onto `window.__shopAvatarAnimationSource`
alongside the existing `window.__shopAvatarModelUrl`/`__shopAvatarMetrics`
diagnostics (#982/#1091's own "nothing in the DOM reflects this" reasoning)
so an e2e test can observe it without a real rigged model fixture.

### The upload flow itself (#712, sub-issue of #710)

#680's own scope note above ("the upload flow itself" is separate scope)
went unfilled long enough that #679 closed 100% complete while the
feature stayed completely unreachable through the app: nothing ever set
`category: 'avatar'` on a real listing, and nothing ever called
`fetchMyOwnedAvatars`/`equipAvatar` to browse or equip one (see #710 for
the full writeup). This sub-issue closes the first half: an "List as an
equippable avatar" checkbox on the upload wizard's 'dimensions' step
(right after the animation-detection note above), which sets
`category: 'avatar'` on `createCatalogTemplate` when checked and omits
the field entirely otherwise — never hardcoding the server's own
`'placeholder'` default, so `validateTemplate` (worker/index.js) stays
the one source of truth for what an unchecked listing's category is. The
buyer-facing "browse owned avatars and equip one" half is #713's own
separate scope, not this one's.

## Submit Feedback bug reports (#2715/#2719)

Motivation (#2715's own body): diagnosing rendering bugs after the fact
(e.g. the Shop-mode sky artifacts, PR #2606/#2617) repeatedly ran into the
same wall — by the time a report reaches a session, the exact render state
at the moment something looked wrong is long gone, and a from-scratch
repro harness can only approximate it. This feature closes that gap with
an in-app "Submit Feedback" tool: a client-side rolling render-state ring
buffer (#2717, `src/feedback/renderStateBuffer.js`) feeds a "Submit
Feedback" modal (#2718, `src/feedback/submitFeedbackUI.js`), opened from
"Send feedback" in the Settings modal in every mode (#3302; Shop, Build and
Sell all feed the buffer)
that captures a canvas screenshot, `WEBGL_debug_renderer_info`, browser/OS
info, and the ring buffer, then POSTs all of it here.

**`POST /api/feedback/bug-report`** (`worker/lib/feedback.js`) — multipart
`form-data`, not JSON: an optional `screenshot` file field (PNG, capped at
10MB) and a required `metadata` field (a JSON string, capped at 256KB)
shaped `{ description?, webglRenderer?, webglVendor?, userAgent?,
platform?, mode?, renderStateBuffer?, submittedAt? }` (`mode` is
`shop`, `build` or `sell` (#3302) and is shown on the Control Room card;
`description`/
`webglRenderer`/`webglVendor`/`userAgent`/`platform` each capped at 280
characters, same as every other free-text comment field in this API;
`renderStateBuffer` is stored as-is if it's an array, else as `[]`).
Deliberately unauthenticated — the submitting user is resolved from the
session cookie if one exists (for display only; `metadata`'s own claimed
`userId`, if the client sends one, is never trusted), but a login is never
required, so a logged-out visitor can still report a problem. Rate-limited
to 20 submissions per 15 minutes per IP (`checkRateLimit`), same shape as
model uploads/signup. Returns `{ reportId }` (`201`). Writes one
`bug_reports` row (`migrations/0151_bug_reports.sql`); a submitted
screenshot goes to its own dedicated `FEEDBACK` R2 bucket
(`higglehaven-feedback`) — not the shared `MODELS` bucket — because that
bucket's own five-way reference-checking scheme
(`cleanupUnreferencedModels`) has no notion of a bug report as a
"reference," and reusing it would risk the periodic sweep silently
deleting every feedback screenshot within minutes of submission. Requires
a one-time `wrangler r2 bucket create higglehaven-feedback` (run once from
`main`, same manual provisioning step `DB_BACKUPS`'s own bucket needed)
before this binding resolves to anything live; the endpoint 500s with a
clear message if `env.FEEDBACK` isn't configured, same as every other R2
binding check in this codebase.

**#3736**: `metadata` may also carry `startupTimings`, an object of stage name
to milliseconds since navigation start (`src/ui/startupMarks.js`: bootstrap
start, auth checked, identity checked, catalog, last location, world, avatar
mounted, loading screen hidden). Display-only: written into the card note as
"Startup timings (ms)". The server keeps at most 20 numeric entries, names cut
to 40 characters; anything else is dropped.

**#3303**: `metadata` may also carry `recentUserVisibleMessages`, an array of
`{ text, shownAt }` — the last few error/refusal strings the person was
actually shown (`src/ui/visibleMessages.js`), so a report has the exact words
even when they could not copy them. It is display-only like
`renderStateBuffer`: not stored in `bug_reports` (no migration), only written
into the report's Control Room card note under "Last messages shown to the
person". The server keeps the last five well-formed entries and bounds each
`text` to 500 characters; anything malformed is dropped. On the client, the
Build-mode Group/Ungroup refusal (`#selection-action-status`) now stays until
dismissed, and is selectable (#3348: copying is by selecting the text; there is no Copy button); the Shop orb notices and `#shop-status` are
selectable while shown. The orb rate-limit notice no longer fades on a timer: it
stays until dismissed or a collect succeeds, with a dismiss button. Every modal status line that shows an error (`auth-status`, `claim-status`,
`upload-status`, `checkout-status`, `verify-status`, `seller-status`,
`feedback-status`, `friends-status`, `dm-status`, `my-lands-status`,
`confirm-modal-status`, `sell-this-too-form-error`) is recorded for bug reports while it holds error text
(`src/ui/copyableErrors.js`, so no per-surface wiring). `#product-info` is selectable. The
overlays left click-through on purpose carry no information-bearing text: the
wordmark art, compass letters, joystick knobs, the multi-select marquee and
brush circle.

**`GET /api/feedback/bug-reports/:reportId/screenshot`** — admin-gated
(`requireAdmin`), not public. #2715's own body flags, as a still-open
owner question, that these screenshots could incidentally capture other
users' in-world content, so until a retention/moderation policy is
decided, the conservative default is the same "operational data, not
something an ordinary session has business reading" bar
`GET /api/models/storage`/`GET /api/models` already hold admin tooling to.
`404`s if the report has no stored screenshot or doesn't exist.

**Still open** (per #2715's own body, flagged rather than silently
decided): retention policy for stored screenshots/metadata, and whether a
moderation/privacy pass is needed before storage.

**Surfaced in the Control Room (#2720, the last of #2715's four
sub-issues)**: `POST /api/feedback/bug-report` above also writes a
`control_room_tasks` row (`kind: 'bug-report'`) in the same atomic
`db.batch` as the `bug_reports` insert — not a round trip through the
validating `/api/control-room/tasks` HTTP API (see "Control Room API
(N31)" below); this endpoint is itself the trusted, same-process caller.
`title` is the report's own `description`, or `'Bug report (no
description)'` when none was given; `session` is `''` and `posted_by` is
the literal string `'bug-report'`, distinguishing a widget-submitted
report from a session's or the owner's own cards. `image_url` is the
same admin-gated `screenshot_url` (`GET
/api/feedback/bug-reports/:reportId/screenshot`) the `bug_reports` row
itself carries — the Control Room admin page is already `requireAdmin`-
gated same-origin, so the owner's existing session cookie serves it with
no extra auth plumbing. The WebGL renderer/vendor string, user agent,
platform, submission time, and the full `renderStateBuffer` (camera/avatar
state + shader uniforms, ~1Hz samples) are formatted into the task's own
`note` field — the board's existing free-text write-up field, rendered in
the card's thread once expanded — so a session or the owner can triage a
report (its screenshot, WebGL renderer string, and ring-buffer state) from
the board alone, with no separate D1/R2 lookup. The card gets the same
sequential `N<n>` display numbering (`note_number`) every other
message-shaped card already gets, and a distinct "Bug report" pill
(`public/admin-control-room.html`) so it reads differently from an
ordinary feedback/question note at a glance. Status defaults to `queued`
like any other new card — marking one `done`/`in_progress`/replying to it
works exactly like any other Control Room task from here on, since it's
a real row in the same table.

## Database backups (#1135)

Owner-raised account-continuity risk: production D1 (users, builders,
purchases, balances, and everything else) had no backup anywhere outside
Cloudflare's own copy — if the Cloudflare account were ever suspended or
lost, that data would be gone with no recovery path. The repo's own
GitLab mirror covers code and migration files (schema), never live data.

**What this covers**: a once-daily (`0 3 * * *`, `wrangler.jsonc`'s
second cron entry) full-table JSON dump of every real D1 table —
`buildDatabaseBackup`/`backupDatabaseToR2` (`worker/index.js`), run from
the existing `scheduled()` Worker export, which `wrangler.jsonc`'s own
cron comment points back to for keeping the two in sync. Each table is
read via `sqlite_master` (excluding `sqlite_%`/`_cf_%`/`d1_migrations`
bookkeeping) and written as one JSON object (`{ generatedAt, tables }`)
to a dedicated `DB_BACKUPS` R2 bucket (`higglehaven-db-backups`), at a
timestamped key (`backups/<ISO timestamp>.json`). Only the 14 most
recent backups are kept (`pruneOldDatabaseBackups`, run in the same
job) — two weeks of daily history, bounded so the bucket's own (small)
storage footprint never grows unbounded.

**Restoring**: download a backup object, `JSON.parse` it, and re-insert
each table's rows (e.g. via a one-off script using the same D1 binding/
`wrangler d1 execute`) — there's no one-command restore path today,
since this dump is a safety net for "the data would otherwise be gone
forever," not a point-in-time replica meant for routine restores.

**What this does not cover**: the backup lives in the same Cloudflare
account as the primary data. It protects against an accidental mutation,
a code bug, or a deleted table — recoverable by just reading an earlier
dump — but not against the specific "the Cloudflare account itself is
suspended or lost" scenario the owner originally raised, since both the
primary data and this backup would be unreachable together in that
case. Closing that residual risk needs a destination genuinely external
to Cloudflare, which needs its own owner-provisioned credentials (a new
Worker secret) — flagged as a real, distinct follow-up rather than
silently treated as solved here, since no session can provision an
external account's credentials on its own.

Also distinct from `wrangler d1 export`: that command (and the
Cloudflare D1 management API it calls) isn't reachable from inside a
Worker's own runtime without the account-level API token Workers don't
have by default — this backup instead reads every row through the same
`DB` binding every other endpoint in this file already uses, and
reconstructs the equivalent as JSON rather than a SQL dump.

## Automated tests

Run the Worker integration suite with:

```sh
npm test
```

The suite runs the Worker in Cloudflare's local Workers runtime, applies all D1
migrations to isolated test storage, and exercises the complete backend
lifecycle. Focused unit tests also cover world-circle geometry independently of
D1. Test storage does not modify the local development D1 state.

## Known gaps / future backend work

- Extend procedural generation beyond the current bounded annular-ring
  primitive with macro-geography-aware shapes.
- Real payment processing, multiplayer presence, and content moderation
  are still dev-only/simulated as of this writing (see this doc's own
  "Scope and assumptions" above) — real account auth and a real
  seller/builder identity model, by contrast, are already built and live
  (migrations 0053-0056; see "Authentication," "Authorization model," and
  "Builders" above). Unlike the annular-ring-generation gap above, this
  isn't a small follow-up: see AGENTS.md's "Proposing big feature work"
  for how this project breaks work this size into a claimable backlog.

## Terms and Privacy pages (#4983)

`GET /terms` and `GET /privacy` (static pages, `public/terms.html`, `public/privacy.html`) are served only to a signed-in admin
until the Worker variable `LEGAL_PAGES_PUBLIC` is `'true'`; everyone else gets the plain `404` any unknown path gets. The text is a
owner's to approve; they approved it and `wrangler.jsonc` sets the variable to `'true'` (2026-12-11), so the pages are public, and reverting that line hides them again. `worker/legal-pages.test.js`
pins the retention terms the Privacy page names (address 180 days after shipping, assistant thread 30 days, reported-content evidence one year) to the
constants in the code.

`GET /api/legal-config` is public and returns `{ "public": boolean }`, the same switch, so a later link in sign-up, Settings and Help is
drawn only while the pages may be shown.

`GET /about` (and `/about.html`) is the public About page, one static file (`public/about.html`) served to anyone with no session and no gate: it says what
higglehaven is, what is kept from a sale (the 2% fee while the payment switch is off, see below), that it is for adults, and that Runbot LLC runs it (a trade name of the company), and it prints no address and no person.
It is linked from the sign-in window and from Help; it is not one of the legal pages and does not read `LEGAL_PAGES_PUBLIC`. `worker/about-page.test.js`
pins that it is served signed out, keeps to the wording rules, and states the fee as `PURCHASE_COMMISSION_RATE` has it.

**The About page and the Terms follow the payment switch (#5143).** Two sentences on these pages change the moment
`PAYMENT_CHOICE_ENABLED` does: what is kept from a sale (About) and what a refund returns (Terms). So each page carries both
wordings, and `pageForPaymentChoice` (`worker/lib/payment-choice-pages.js`) sends the one in force: in the file, a paragraph
marked `data-payment-choice="off"` is the wording while the switch is off and one marked `data-payment-choice="on" hidden` is
the wording once it is on; the one not in force is removed and the other is sent without the marker. The switch therefore stays
one variable, and no pull request that edits the pages has to be kept ready for the day it is turned on.

| | Switch off (what is live) | Switch on |
| --- | --- | --- |
| About | "higglehaven's fee is 2% of a sale, and half of it goes to the builder whose lándlet the sale came from." | "Out of each sale, 3% goes to three equal partners: the builder whose lándlet it came from, higglehaven, and the bank that moves the money." (`commissionShareLine`) and "Every product has one price. Paying by bank costs less than paying by card, by what the card companies charge on the payment." |
| Terms, Buying | "The price you see is the price you pay. Shipping, when a product ships, is already inside it. A refund returns 99% of what you were charged." | "Every product has one price, and shipping, when a product ships, is already inside it. That price is what you pay by card. Paying by bank costs less, by what the card companies charge on the payment. A refund returns 99% of what the same purchase costs by bank. If you paid by card, what the card companies charged on the payment is not returned." |

The Terms are a legal text and the owner's to approve: the "on" wording there is a proposal that goes to the owner with the
switch, and it is sent to nobody while the switch is off. These two pages are asked for from the assets binding without the
browser's `If-None-Match` / `If-Modified-Since` and are sent with `Cache-Control: no-cache` and no `ETag`: the file does not
change when the switch does, so a copy a browser kept would otherwise be confirmed as current. The Privacy page says nothing
the switch changes and is served as the file it is. `worker/payment-choice-pages.test.js` reads both pages in both states, and
fails if a figure the switch changes (a share of a sale, what a refund returns, the card companies, paying by bank) is written
on either page outside a marked paragraph.

**The app's refund wording follows the payment switch (#5143).** Two places in the app say what a refund returns, and both
were true only while there is one price and one way to pay:

| | Switch off (what is live) | Switch on |
| --- | --- | --- |
| Refund policy window, first paragraph (`index.html`) | "When you return a purchase, you'll get back 99% of what you paid — not the full 100%." | "When you return a purchase, you get back 99% of what it costs by bank, not the full 100%. If you paid by card, what the card companies charged on the payment is not returned either: they keep it whether or not the purchase is returned." |
| The payment sheet's line under the price (`refundNoteFor`, `shared/payment-copy.js`) | "Refunds return 99% of the price." | "A refund returns 99% of what this costs by bank. What the card companies charge on a card payment is not returned." |

The page learns the state from `GET /api/basket-config` (`paymentChoice`), the one request it already makes when it loads
(`src/shop/basketConfig.js`). The Refund policy window carries both first paragraphs, marked `data-payment-choice` as on the
pages above, and `src/shop/productCheckout.js` shows the one in force when the window opens; the sheet's line is empty in the
file and filled when the sheet opens. The rest of the policy (why 1% is kept back) is true in both states: the builder's
share is 1% of a sale either way.

Unknown is its own state. A page whose read failed does not fall back to "off": the sheet says nothing about refunds, and
the Refund policy window asks the server once more as it opens and, if that fails too, shows only "The refund policy can't be
shown right now. Close this and try again in a moment." Either sentence could be the wrong one, and a wrong one here is a
promise about money. No dollar figure for the card companies' charge appears in either wording: it is never shown beside a
card total (the shape decided on #5126). `e2e/refund-wording-follows-switch.test.mjs` walks the three states;
`worker/payment-choice-pages.test.js` fails if `index.html` states what a refund returns outside a marked paragraph.
