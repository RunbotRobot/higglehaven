// #2618 (leaf of #2536, itself sub-issue of #2502/#2500): the seller
// profile domain -- the /api/sellers dispatcher (handleSellers) and the
// seller- and builder-facing Stripe Connect onboarding handlers. Payouts
// and tax compliance (handleSellerPayouts/handleTax/handleTaxIdForm/
// handleBuilderRedeem) are the sibling leaf #2619 instead -- despite
// sharing getOrCreateSellerForUser/stripeAccountStatusJson with this
// module, tracing every call site showed those two groups aren't a
// single contiguous domain (see #2536's own scoping comment).
//
// sellerFromRow/getOrCreateSellerForUser/stripeAccountStatusJson stay in
// worker/index.js and are imported back here, same one-directional,
// request-time-only safe pattern #2535/#2534/#2613 already established:
// each is also used by code outside this leaf (sellerFromRow by the
// export-data handler; getOrCreateSellerForUser by index.js's own
// requireSessionSeller and by the sibling #2619 leaf;
// stripeAccountStatusJson by an unrelated admin stripe-account-reset
// branch and by the sibling #2619 leaf). BUILDER_LIST_RATE_LIMIT_MAX,
// STRIPE_ACCOUNT_RESET_RATE_LIMIT_MAX and STRIPE_RATE_LIMIT_MAX are
// duplicated locally rather than exported, per the precedent
// worker/lib/stripe.js already set for STRIPE_RATE_LIMIT_MAX -- each is
// a plain rate-limit cap shared with code that stays in index.js, not
// something worth threading an export through.
import { json, HttpError, clientIp, ERROR_CODES } from './http.js';
import { tabPurchasesEnabled } from './tab-state.js';
import { checkRateLimit } from './rate-limit.js';
import { adminActionLogStatement } from './admin-log.js';
import {
  readJson, stringValue, labelValue, queryLimit, decodeCursor, encodeCursor,
} from './validation.js';
import { requireCurrentUser, requireAdmin, requireAdminUnlessLocalWorker, assertOwner, sha256Hex } from './auth.js';
import { getOrCreateBuilderForUser } from './builder-profile.js';
import { handleSellerFeedbackList } from './reputation.js';
import { notifyPayoutSetupNeedsAttention, notifyProductsNowOnSale } from './stripe-payout-notice.js';
import { releaseHeldSharesNowComplete } from './held-sales-transfer.js'; // #5272
// #2619 landed on main while this PR was in CI and already moved
// handleSellerPayouts out of worker/index.js -- import it from its real
// home instead of back through index.js.
import { handleSellerPayouts, unpaidProceedsBlockMessage, sellerHasHeldShares } from './seller-payouts-tax.js';
import { sellerPayoutScheduleEnabled, setManualPayoutSchedule } from './seller-payout-schedule.js'; // #5910
import { paidPayoutQuote, takePaidPayout } from './seller-paid-payout.js'; // #5910 leaf 5
import { handleSpendEarnings } from './seller-spend-earnings.js'; // #5924
import { payoutFloorCents } from './provider-payout-charges.js'; // #5910 leaf 7
import {
  sellerFromRow, getOrCreateSellerForUser, stripeAccountStatusJson, stripeConfigured, stripeRequest,
  stripeRequestV2, deriveStripeOnboardingStatus, requireSessionSeller, integerValue, selectRowsByIdsChunked,
  sellerDeletionStatements, appBaseUrl,
} from '../index.js';
import { classifyStripeRequirements, stripeStepEventuallyDueOnly, plainRequirementProblems } from './stripe-requirements.js';
// #1407 (sub-issue of #1404): the AI-made Stripe-reinstatement decision
// flow, shared verbatim between the builder and seller sides -- see that
// module's own header comment for the full rubric and design decisions.
import { handleStripeAccountFlag, handleStripeReinstatementRequest } from './stripe-reinstatement.js';
import { removeClosedSellerPlacedInstances } from './account-moderation.js';

const SELLER_CREATE_RATE_LIMIT_MAX = 20;
// #5501: a seller's storefront name is shown to everyone, so (like a username) it is never an email address. A shop
// name may still carry an "@" ("Bob@Home"); what is refused is the shape of an address: something, "@", a host with a dot.
const EMAIL_SHAPED = /[^\s@]+@[^\s@]+\.[^\s@]+/;
export function sellerLabelValue(value) {
  const label = labelValue(value, 'label');
  if (EMAIL_SHAPED.test(label)) throw new HttpError('A shop name is shown to everyone, so it cannot be an email address.', 400);
  return label;
}

const SELLER_RENAME_RATE_LIMIT_MAX = 20;
const SELLER_DELETE_RATE_LIMIT_MAX = 20;
const BUILDER_LIST_RATE_LIMIT_MAX = 200;
const STRIPE_ACCOUNT_RESET_RATE_LIMIT_MAX = 20;
const STRIPE_RATE_LIMIT_MAX = 20;

// A genuinely separate roster from builders (see 0037_sellers.sql) —
// catalog_templates.seller_id references this table's IDs now, not a
// builder's. Simpler than handleBuilders: a seller owns no land, so
// deleting one has no ownership-release cleanup to do — it just leaves
// any of their existing templates' seller_id pointing at an ID no longer
// in the roster, the same way a template can already have a null
// seller_id for an unclaimed custom upload.
async function handleSellers(request, env, db, route, url) {
  if (request.method === 'GET' && route.length === 3 && route[2] === 'feedback') {
    return handleSellerFeedbackList(db, route[1]);
  }

  if (route.length === 3 && route[1] === 'me' && route[2] === 'stripe-account') {
    return handleSellerStripeAccount(request, env, db);
  }
  if (route.length === 4 && route[1] === 'me' && route[2] === 'stripe-account' && route[3] === 'bank') {
    return handleStripeAccountBank(request, env, db, 'seller'); // #5228
  }
  if (route.length === 4 && route[1] === 'me' && route[2] === 'stripe-account' && route[3] === 'business') {
    return handleSellerStripeAccountBusiness(request, env, db); // #5228 (leaf 4)
  }

  if (route.length === 3 && route[1] === 'me' && route[2] === 'stripe-onboarding-link') {
    return handleStripeOnboardingLink(request, env, db, 'seller');
  }

  // #5910 leaf 5: a payout sooner than the free one, for the payment provider's charge (GET what it would cost, POST to take it).
  if (route.length === 3 && route[1] === 'me' && route[2] === 'payout-now') {
    return handlePayoutNow(request, env, db);
  }

  // #5924: what a seller can spend from their earnings on higglehaven, and their consent to it (GET, POST). Closed while its switch is off.
  if (route.length === 3 && route[1] === 'me' && route[2] === 'spend-earnings') {
    if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    const user = await requireCurrentUser(request, db);
    // Read, never made: an account that has never sold has nothing to spend, and asking must not make it a seller.
    const seller = await db.prepare('SELECT * FROM sellers WHERE user_id = ?').bind(user.user_id).first();
    await checkRateLimit(db, `seller-spend-earnings:${user.user_id}`, STRIPE_RATE_LIMIT_MAX);
    return handleSpendEarnings(request, env, db, user, seller, request.method === 'POST' ? await readJson(request) : null);
  }

  if (route.length === 3 && route[1] === 'me' && route[2] === 'payouts') {
    return handleSellerPayouts(request, env, db);
  }

  // #1407: self-service AI-made Stripe-reinstatement decision, gated on a
  // prior admin-recorded flag (stripe-account-flag above) and the
  // owner-approved rubric -- see worker/lib/stripe-reinstatement.js's own
  // header comment for the full rubric text and design decisions.
  if (request.method === 'POST' && route.length === 3 && route[1] === 'me' && route[2] === 'stripe-reinstatement-request') {
    return handleStripeReinstatementRequest(request, env, db, 'seller');
  }

  if (request.method === 'GET' && route.length === 2 && route[1] === 'me') {
    return handleMySeller(request, env, db);
  }

  // #5135: the seller's own choice about tabs, see handleSellerTabSetting.
  if (request.method === 'PATCH' && route.length === 3 && route[1] === 'me' && route[2] === 'tab') {
    return handleSellerTabSetting(request, db);
  }

  if (request.method === 'GET' && route.length === 1) {
    // #2095: GET /api/builders's identical GET route.length===1 branch
    // above gates on this exact same check (added by #1844) before its
    // own ids/label/cursor-list sub-cases -- this branch mirrors all
    // three of those sub-cases but had never picked up the guard.
    await checkRateLimit(db, `seller-list:${clientIp(request)}`, BUILDER_LIST_RATE_LIMIT_MAX);
    // #1213: same bounded-lookup shape as GET /api/builders's ids/label
    // filters above (#717/#716) — added once a real caller (seller-lookup
    // by name) existed, mirroring that endpoint's own reasoning exactly.
    const idsParam = url.searchParams.get('ids');
    if (idsParam !== null) {
      const ids = [...new Set(idsParam.split(',').map((id) => id.trim()).filter((id) => id !== ''))];
      if (ids.length === 0) return json({ sellers: [] });
      if (ids.length > 200) throw new HttpError('ids must contain at most 200 items', 400);
      const results = await selectRowsByIdsChunked(db, 'sellers', 'seller_id', ids);
      // #4375: how well each seller is rated, so a shopper's product card can say so. One summary per
      // seller (never the feedback text, which GET /api/sellers/:id/feedback serves), in chunks that stay
      // under D1's bound-parameter limit like the lookup above.
      const ratings = new Map();
      for (let i = 0; i < ids.length; i += 90) {
        const chunk = ids.slice(i, i + 90);
        const { results: rows } = await db.prepare(
          `SELECT seller_id, AVG(rating) AS average, COUNT(*) AS count FROM seller_feedback WHERE seller_id IN (${chunk.map(() => '?').join(', ')}) GROUP BY seller_id`,
        ).bind(...chunk).all();
        for (const row of rows) ratings.set(row.seller_id, row);
      }
      return json({
        sellers: results.map((row) => ({
          ...sellerFromRow(row),
          ratingAverage: ratings.get(row.seller_id)?.average ?? null,
          ratingCount: ratings.get(row.seller_id)?.count ?? 0,
        })),
      });
    }

    // Exact (case-insensitive) label lookup, same as GET /api/builders's
    // own. Still returns every matching row, not just the first — #1219
    // enforces uniqueness going forward on create/rename (see those
    // handlers below), but doesn't retroactively guarantee it against
    // whatever already existed before that, same caveat as #1187 left for
    // builders.
    const label = url.searchParams.get('label');
    if (label) {
      const { results } = await db.prepare(
        'SELECT * FROM sellers WHERE LOWER(label) = LOWER(?) ORDER BY created_at, seller_id',
      ).bind(label).all();
      return json({ sellers: results.map(sellerFromRow) });
    }

    // #715 (sub-issue of #711): same cursor-pagination shape as
    // GET /api/builders just above — see that endpoint's own comment.
    // No frontend caller of GET /api/sellers exists today, so there's no
    // unbounded-response assumption to fix first, unlike builders.
    const limit = queryLimit(url.searchParams.get('limit'), 100);
    const cursor = decodeCursor(url.searchParams.get('cursor'));
    const conditions = [];
    const bindings = [];
    if (cursor) {
      conditions.push('(created_at > ? OR (created_at = ? AND seller_id > ?))');
      bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { results } = await db.prepare(`
      SELECT * FROM sellers ${where}
      ORDER BY created_at, seller_id LIMIT ?
    `).bind(...bindings, limit + 1).all();
    const hasMore = results.length > limit;
    const page = results.slice(0, limit);
    const last = page.at(-1);
    return json({
      sellers: page.map(sellerFromRow),
      nextCursor: hasMore ? encodeCursor(last.created_at, last.seller_id) : null,
    });
  }

  if (request.method === 'POST' && route.length === 1) {
    // Unauthenticated on purpose — same reasoning as POST /api/builders
    // above: a brand-new, unlinked row, nothing to spoof.
    // #4287: no client calls this (signup provisions the profile); a deployed Worker needs an admin session.
    await requireAdminUnlessLocalWorker(request, db, env);
    const input = await readJson(request);
    await checkRateLimit(db, `seller-create:${clientIp(request)}`, SELLER_CREATE_RATE_LIMIT_MAX);
    const label = sellerLabelValue(input.label);
    const sellerId = input.sellerId !== undefined
      ? stringValue(input.sellerId, 'sellerId')
      : `seller-${crypto.randomUUID()}`;
    // #1219: same case-insensitive uniqueness guard #1187 gave builders —
    // see that issue's own PR comment on POST /api/builders above for why
    // this is an app-level NOT EXISTS rather than a schema-level UNIQUE
    // index.
    const inserted = await db.prepare(`
      INSERT INTO sellers (seller_id, label)
      SELECT ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM sellers WHERE seller_id = ? OR label = ? COLLATE NOCASE)
    `).bind(sellerId, label, sellerId, label).run();
    if (inserted.meta.changes === 0) {
      // Same disambiguation idiom as POST /api/builders above — the
      // atomic guard already refused to happen, this only decides which
      // friendly message to show.
      const sellerIdTaken = await db.prepare('SELECT 1 FROM sellers WHERE seller_id = ?').bind(sellerId).first();
      if (sellerIdTaken) throw new HttpError('sellerId is already taken', 409);
      throw new HttpError('That seller name is already taken — names must be unique, ignoring case', 409);
    }
    const row = await db.prepare('SELECT * FROM sellers WHERE seller_id = ?').bind(sellerId).first();
    return json({ seller: sellerFromRow(row) }, 201);
  }

  if ((request.method === 'PUT' || request.method === 'PATCH') && route.length === 2) {
    await requireSeller(db, route[1]);
    const sessionSeller = await requireSessionSeller(request, db);
    assertOwner(route[1], sessionSeller.seller_id, 'Not your seller profile');
    await checkRateLimit(db, `seller-rename:${sessionSeller.seller_id}`, SELLER_RENAME_RATE_LIMIT_MAX);
    const input = await readJson(request);
    // #479: same gap as the builder-rename fix just above — this used
    // plain stringValue (no upper bound), unlike POST /api/sellers' own
    // create path (already labelValue). Same fix shape as #337/#358.
    const label = sellerLabelValue(input.label);
    // #1219: same case-insensitive uniqueness guard as the create path
    // above (and the same shape #1187 gave builders' own rename path) —
    // excludes this seller's own current row so a case-only rename of
    // your own label isn't rejected as colliding with itself.
    const result = await db.prepare(`
      UPDATE sellers SET label = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE seller_id = ? AND NOT EXISTS (SELECT 1 FROM sellers WHERE label = ? COLLATE NOCASE AND seller_id != ?)
    `).bind(label, route[1], label, route[1]).run();
    if (result.meta.changes === 0) {
      // requireSeller/assertOwner above already confirmed this seller_id
      // exists and belongs to the caller, so the only way the atomic guard
      // just above could have refused this update is the NOT EXISTS
      // failing — another seller already holds this label.
      throw new HttpError('That seller name is already taken — names must be unique, ignoring case', 409);
    }
    const updated = await requireSeller(db, route[1]);
    return json({ seller: sellerFromRow(updated) });
  }

  if (request.method === 'DELETE' && route.length === 2) {
    await requireSeller(db, route[1]);
    const sessionSeller = await requireSessionSeller(request, db);
    assertOwner(route[1], sessionSeller.seller_id, 'Not your seller profile');
    await checkRateLimit(db, `seller-delete:${sessionSeller.seller_id}`, SELLER_DELETE_RATE_LIMIT_MAX);

    // #732: getOrCreateSellerForUser looks up by user_id, not seller_id — if
    // this seller_id is deleted with real-money proceeds still unpaid, a
    // later GET /sellers/me mints a brand-new seller_id (Stripe account
    // unset) and the old seller_id's unpaid purchases become unreachable
    // through the app forever, with no record left of which Stripe account
    // the money is sitting in. Same "don't strand real money" guard the
    // builder-deletion handler above already has for auction payouts —
    // folded into the DELETE's own WHERE clause (not a separate SELECT
    // first) to close the same check-then-delete race that guard's own
    // comment calls out.
    //
    // #1148: factored into sellerDeletionStatements below so the exact same
    // guard is reused unchanged by cascadeDeleteAccount (real account
    // deletion) -- see that function's own comment.
    const { statements: sellerStatements, deleteIndex } = await sellerDeletionStatements(db, route[1], env);
    const { meta } = (await db.batch(sellerStatements))[deleteIndex];
    if (meta.changes === 0) {
      const stillExists = await db.prepare('SELECT seller_id FROM sellers WHERE seller_id = ?').bind(route[1]).first();
      if (!stillExists) throw new HttpError('Seller not found', 404);
      throw new HttpError(unpaidProceedsBlockMessage('this seller', { heldForSetup: await sellerHasHeldShares(db, route[1]) }), 409);
    }
    // #3065: same post-commit step as cascadeDeleteAccount -- see there.
    await removeClosedSellerPlacedInstances(db, route[1])
      .catch((error) => console.error('DELETE /sellers/:id: failed to remove a closed seller\'s placed products', route[1], error));
    return json({ deleted: true });
  }

  // #1065 (sub-issue of #1404): mechanical plumbing only, mirroring the
  // builder-side reset above handleBuilders adds — see that handler's own
  // comment for the full reasoning (why stripe_account_id otherwise never
  // clears, and why this makes no judgment call about whether reconnection
  // should be allowed).
  if (request.method === 'POST' && route.length === 3 && route[2] === 'stripe-account-reset') {
    const admin = await requireAdmin(request, db);
    await checkRateLimit(db, `stripe-account-reset:${admin.user_id}`, STRIPE_ACCOUNT_RESET_RATE_LIMIT_MAX);
    const seller = await requireSeller(db, route[1]);
    if (!seller.stripe_account_id) {
      throw new HttpError('This seller has no connected Stripe account to reset', 409);
    }
    const previousAccountId = seller.stripe_account_id;
    const nowIso = new Date().toISOString();
    // #1414: same fix as the builder-side handler above -- the UPDATE's own
    // WHERE must re-assert stripe_account_id, not just seller_id, or a
    // concurrent/retried reset (from this same stale read) can land after
    // the seller has already reconnected a brand-new account and silently
    // null that one out instead.
    const result = await db.prepare(`
      UPDATE sellers
      SET stripe_account_id = NULL, stripe_onboarding_status = 'not_started', stripe_requirements_due = NULL, stripe_requirements_eventually_due = NULL, stripe_updated_at = ?, updated_at = ?
      WHERE seller_id = ? AND stripe_account_id = ?
    `).bind(nowIso, nowIso, route[1], previousAccountId).run();
    if (result.meta.changes === 0) {
      throw new HttpError('This seller\'s Stripe account changed concurrently -- refetch and retry', 409, { code: ERROR_CODES.CHANGED_CONCURRENTLY });
    }
    await adminActionLogStatement(db, admin.user_id, 'stripe_account_reset', 'seller', route[1], { previousAccountId }).run();
    const updated = await requireSeller(db, route[1]);
    return json(stripeAccountStatusJson(env, updated));
  }

  // #1407: admin-recorded premise for the self-service reinstatement-
  // request flow below -- see worker/lib/stripe-reinstatement.js's own
  // header comment for the full rubric this gates.
  if (request.method === 'POST' && route.length === 3 && route[2] === 'stripe-account-flag') {
    return handleStripeAccountFlag(request, db, 'seller', route[1]);
  }

  return json({ error: 'Not found' }, 404);
}

async function requireSeller(db, sellerId) {
  const row = await db.prepare('SELECT * FROM sellers WHERE seller_id = ?').bind(sellerId).first();
  if (!row) throw new HttpError('Seller not found', 404);
  return row;
}

async function handlePayoutNow(request, env, db) {
  if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const user = await requireCurrentUser(request, db);
  const seller = await getOrCreateSellerForUser(db, user);
  await checkRateLimit(db, `seller-payout-now:${seller.seller_id}`, STRIPE_RATE_LIMIT_MAX);
  if (request.method === 'GET') {
    // `closed`: the switch is off, so the screen draws nothing at all (a refusal sentence would be a line about something that does not exist yet).
    if (!sellerPayoutScheduleEnabled(env)) return json({ available: false, closed: true });
    const quote = await paidPayoutQuote(env, db, seller);
    // `floorCents`: the balance at which the monthly payout is free, worked out from the provider's rates (never a second copy on a page).
    const floorCents = payoutFloorCents();
    // #6011: when the payout guard leaves part of the balance where it is (card sales inside the dispute days, the new-seller cap), `balanceCents`
    // is the part that can be paid out now, and the whole balance, the two parts and the sentence that says why travel beside it.
    return json(quote.available
      ? { available: true, floorCents, balanceCents: quote.availableCents, chargeCents: quote.chargeCents, sendCents: quote.sendCents,
        ...(quote.heldNote ? { wholeBalanceCents: quote.balanceCents, heldCents: quote.heldCents, cappedCents: quote.cappedCents, heldNote: quote.heldNote } : {}) }
      : { available: false, floorCents, reason: quote.reason, ...(Number.isInteger(quote.availableCents) ? { balanceCents: quote.availableCents, chargeCents: quote.chargeCents } : {}) });
  }
  const body = await readJson(request);
  const done = await takePaidPayout(env, db, seller, body?.expectedChargeCents);
  return json({ sentCents: done.sentCents, chargeCents: done.chargeCents });
}

async function handleMySeller(request, env, db) {
  const user = await requireCurrentUser(request, db);
  const row = await getOrCreateSellerForUser(db, user);
  return json({ seller: { ...sellerFromRow(row), tabsAvailable: tabPurchasesEnabled(env) } }); // #5135: the Sell switch is shown only while tabs exist
}

// #5135: PATCH /api/sellers/me/tab { acceptsTab: boolean }. The seller decides whether shoppers may buy their digital products that cost
// under the card minimum on a tab (paid when the shopper's tab is charged; if it never is within the write-off time, that sale did not
// happen). On by default. It changes nothing a shopper sees until the Buy path that reads it exists.
async function handleSellerTabSetting(request, db) {
  const user = await requireCurrentUser(request, db);
  const seller = await getOrCreateSellerForUser(db, user);
  await checkRateLimit(db, `seller-tab:${seller.seller_id}`, SELLER_RENAME_RATE_LIMIT_MAX);
  const input = await readJson(request);
  if (typeof input.acceptsTab !== 'boolean') throw new HttpError('acceptsTab must be true or false', 400);
  await db.prepare("UPDATE sellers SET accepts_tab = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE seller_id = ?")
    .bind(input.acceptsTab ? 1 : 0, seller.seller_id).run();
  const row = await getOrCreateSellerForUser(db, user);
  return json({ seller: sellerFromRow(row) });
}

function boundedIntegerValue(value, field, min, max) {
  const number = integerValue(value, field);
  if (number < min || number > max) throw new HttpError(`${field} must be between ${min} and ${max}`, 400);
  return number;
}

// Individual-only for now (the common case for a marketplace seller) —
// business_type: 'company' would need a different, larger field set
// (business name, EIN, representative/owner info) and is deliberately
// left for a fast-follow once an actual seller needs it, per #452's own
// "not in scope" note on document-verification UI.
//
// #2920 (sub-issue of #2919, Accounts v1 -> v2 migration): returns BOTH
// the v2 payload for POST /v2/core/accounts[/{id}] (identity/capabilities/
// responsibilities -- the actual onboarding-model migration this
// sub-issue is about) and a v1-shaped external_account payload, built
// from the exact same validated/normalized fields rather than
// re-validating input twice.
//
// Bank-account attachment has no equivalent on the v2 Accounts API
// itself -- Stripe's own Global Payouts guide
// (docs.stripe.com/global-payouts/recipient-creation) moves it to a
// separate, async Money Management flow (OutboundSetupIntent ->
// PayoutMethod, its own Stripe-Context header, its own capability-
// activation lifecycle) that's a materially different product surface,
// out of scope for "account creation/update" alone. v1's own
// account-update endpoint stays fully interoperable with a v2-created
// account id by Stripe's own documented design ("you can use the
// Accounts v1 API with your existing v1 Accounts... Call /v1/accounts
// endpoints for Accounts created using API v2" --
// docs.stripe.com/connect/accounts-v2/migrate-integration), so this keeps
// using it for exactly this one purpose. Its response is also a full
// v1-shaped Account snapshot (requirements.currently_due,
// charges_enabled, payouts_enabled), which is what lets
// deriveStripeOnboardingStatus below stay completely unchanged -- #2921
// ("onboarding status + webhook -> v2 model") is the sub-issue chartered
// to replace this v1 read-back with a native v2 status derivation.
// #2927: after #2924's v1->v2 migration, Stripe's own account.requirements
// started asking for individual.phone, business_profile.mcc,
// business_profile.url and settings.payments.statement_descriptor --
// confirmed via a real e2e run (purchase-checkout-real-stripe.test.mjs,
// #2861) that got stuck in "action_needed" with exactly these four in
// currently_due, forever, since neither onboarding form (src/sell/mode.js,
// src/build/scene.js) nor this function ever collected/sent them.
// individual.phone is genuinely per-seller/builder, so it's a new form
// field below; the other three are platform-wide (every connected
// account is "a seller/builder operating inside higglehaven", not an
// independent business with its own site), so they're fixed constants
// here rather than more form fields -- MCC 5969 ("Direct Marketing --
// Other") is Stripe's own documented generic catch-all for a marketplace
// that doesn't fit a more specific category; the statement descriptor is
// the platform's own name (11 chars, well under Stripe's 22-char cap).
// Sent through the v1 account-update call below (same call that already
// attaches the bank account) rather than guessing v2's own nested
// business-profile shape -- v1's account-update endpoint is already
// proven interoperable with a v2-created account id in this exact flow.
const STRIPE_BUSINESS_PROFILE_MCC = '5969';
const STRIPE_BUSINESS_PROFILE_URL = 'https://higglehaven.com';
const STRIPE_STATEMENT_DESCRIPTOR = 'HIGGLEHAVEN';
// #5494: the seller's own sentence about what they will sell (Stripe's own field takes far more; one sentence is what a reviewer needs).
export const PRODUCT_PITCH_MAX_LENGTH = 300;

// #5185: a business can be the seller. The person's form stays the default; a body with
// entityType 'company' carries the company's own details beside `individual`, which then
// describes the representative (the person who opens and manages the account). Everything
// about the company stays on Stripe: the tax number and the representative's details go out
// in the same request and are never stored or logged here. Builder redemption stays
// person-only, so only the seller route passes allowCompany.
export const COMPANY_STRUCTURES = Object.freeze([
  'single_member_llc', 'multi_member_llc', 'private_corporation', 'private_partnership',
  'sole_proprietorship', 'unincorporated_association', 'incorporated_non_profit',
]);
// Structures where the representative is the one and only owner, so Stripe needs no other
// owner named. Any other structure leaves owners to Stripe's own step (owners_provided stays false).
const SOLE_OWNER_STRUCTURES = new Set(['single_member_llc', 'sole_proprietorship']);

function buildStripeAccountParams(input, userEmail, request, productDescription = 'higglehaven marketplace seller', { allowCompany = false } = {}) {
  if (input.entityType !== undefined && input.entityType !== 'individual' && input.entityType !== 'company') {
    throw new HttpError('entityType must be individual or company', 400);
  }
  if (input.entityType === 'company' && !allowCompany) {
    throw new HttpError('entityType company is not accepted here', 400);
  }
  const params = buildPersonStripeAccountParams(input, userEmail, request, productDescription);
  return input.entityType === 'company' ? toCompanyAccountParams(input, params) : params;
}

// The company's own identity is added to the person-shaped params built from `individual`
// (which validates the representative with the very same rules a person's form has).
function toCompanyAccountParams(input, params) {
  const company = input.company || {};
  const representative = input.individual || {};
  const structure = stringValue(company.structure, 'company.structure');
  if (!COMPANY_STRUCTURES.includes(structure)) throw new HttpError('company.structure is not a supported business structure', 400);
  const legalName = stringValue(company.legalName, 'company.legalName');
  const taxId = stringValue(company.taxId, 'company.taxId').replace(/[\s-]/g, '');
  if (!/^\d{9}$/.test(taxId)) throw new HttpError('company.taxId must be 9 digits', 400);
  const phone = stringValue(company.phone, 'company.phone');
  if (!/^\+?[0-9()\s-]{7,20}$/.test(phone)) throw new HttpError('company.phone must be a valid phone number', 400);
  const country = stringValue(company.addressCountry, 'company.addressCountry').toUpperCase();
  requireUnitedStates(country);
  const address = {
    line1: stringValue(company.addressLine1, 'company.addressLine1'),
    city: stringValue(company.addressCity, 'company.addressCity'),
    state: stringValue(company.addressState, 'company.addressState'),
    postal_code: stringValue(company.addressPostalCode, 'company.addressPostalCode'),
    country,
  };
  const title = stringValue(representative.title, 'individual.title');
  const soleOwner = SOLE_OWNER_STRUCTURES.has(structure);
  const ownsIt = representative.isOwner === true || soleOwner;
  let percentOwnership = null;
  if (ownsIt) {
    percentOwnership = soleOwner ? 100 : boundedIntegerValue(representative.percentOwnership, 'individual.percentOwnership', 1, 100);
  }

  // Only the company's name goes in the v2 create (the shape this account type is created
  // with); the rest goes through the v1 update that already follows, the same split the person's
  // phone and business profile use. The person's identity block leaves the v2 create entirely.
  const { individual: person, ...identityWithoutPerson } = params.v2AccountParams.identity;
  const v2AccountParams = {
    ...params.v2AccountParams,
    identity: {
      ...identityWithoutPerson,
      entity_type: 'company',
      business_details: { registered_name: legalName },
    },
  };
  const { individual: personPhone, ...v1Rest } = params.v1ExternalAccountParams;
  return {
    v2AccountParams,
    v1ExternalAccountParams: {
      ...v1Rest,
      company: {
        name: legalName,
        tax_id: taxId,
        structure,
        phone,
        address,
        // The representative is listed as an executive and, when they own it outright, as its
        // only owner; no one else needs naming in that case. Anything else Stripe wants (other
        // owners, a document) goes through Stripe's own step, as it does for a person.
        executives_provided: true,
        owners_provided: soleOwner || percentOwnership === 100,
      },
    },
    // The representative as a person on the account (Stripe's v1 persons shape, which accepts
    // a v2-created account id like the account update above). Field names: the person's own
    // fields in one place, so a wrong name is a one-line fix.
    v1RepresentativeParams: {
      first_name: person.given_name,
      last_name: person.surname,
      email: person.email,
      dob: { day: person.date_of_birth.day, month: person.date_of_birth.month, year: person.date_of_birth.year },
      ssn_last_4: person.id_numbers[0].value,
      address: person.address,
      phone: personPhone.phone,
      ...(personPhone.id_number ? { id_number: personPhone.id_number } : {}),
      relationship: {
        representative: true,
        executive: true,
        title,
        ...(ownsIt ? { owner: true, percent_ownership: percentOwnership } : {}),
      },
    },
  };
}

// #5164 (owner, 2026-12-09): payouts are for sellers in the United States only today (the form asks for the last four of an SSN, so nothing
// else can complete). Any other country is refused with this sentence, the same one the form shows beside its fixed country.
export const PAYOUT_COUNTRY_MESSAGE = 'Payouts are available to sellers in the United States for now.';
function requireUnitedStates(country) {
  if (country !== 'US') throw new HttpError(PAYOUT_COUNTRY_MESSAGE, 400);
}

function buildPersonStripeAccountParams(input, userEmail, request, productDescription) {
  const individual = input.individual || {};
  const externalAccount = input.externalAccount || {};
  const country = stringValue(individual.addressCountry, 'individual.addressCountry').toUpperCase();
  requireUnitedStates(country);
  const ssnLast4 = stringValue(individual.ssnLast4, 'individual.ssnLast4');
  if (!/^\d{4}$/.test(ssnLast4)) throw new HttpError('individual.ssnLast4 must be exactly 4 digits', 400);
  const phone = stringValue(individual.phone, 'individual.phone');
  if (!/^\+?[0-9()\s-]{7,20}$/.test(phone)) throw new HttpError('individual.phone must be a valid phone number', 400);
  // #2927 (continued): Stripe's requirements can reveal individual.id_number
  // (a FULL SSN/ITIN, not ssnLast4) as a further currently_due item once the
  // phone/business_profile/statement_descriptor round above is satisfied --
  // confirmed via a real e2e run. Unlike that round, this is deliberately
  // NOT wired into either onboarding form: collecting a full SSN from real
  // sellers/builders is a genuine privacy/compliance decision needing
  // explicit owner sign-off (see issue filed alongside this change), not
  // something to add unilaterally the way a phone number was. Left
  // optional and accepted only if a caller already supplies it (today,
  // only this suite's own e2e test does, with a Stripe test-mode-only
  // value) -- real onboarding submissions are completely unaffected
  // either way, since the real form never sends this field.
  const idNumber = individual.idNumber !== undefined ? stringValue(individual.idNumber, 'individual.idNumber') : null;
  if (idNumber !== null && !/^\d{9}$/.test(idNumber)) throw new HttpError('individual.idNumber must be exactly 9 digits', 400);

  // #5494: one plain sentence from the seller; whitespace collapsed, capped so it is a sentence and not an essay.
  let productPitch = null;
  if (input.productDescription !== undefined && input.productDescription !== null && String(input.productDescription).trim() !== '') {
    if (typeof input.productDescription !== 'string') throw new HttpError('productDescription must be text', 400);
    productPitch = input.productDescription.replace(/\s+/g, ' ').trim();
    if (productPitch.length > PRODUCT_PITCH_MAX_LENGTH) {
      throw new HttpError(`Describe what you will sell in ${PRODUCT_PITCH_MAX_LENGTH} characters or fewer.`, 400);
    }
  }

  const dobMonth = boundedIntegerValue(individual.dobMonth, 'individual.dobMonth', 1, 12);
  const dobYear = boundedIntegerValue(individual.dobYear, 'individual.dobYear', 1900, new Date().getUTCFullYear());
  // #1940: 1-31 alone accepts e.g. Feb 30 or Apr 31 -- day 0 of the
  // following month is the last real day of dobMonth (UTC avoids any
  // local-timezone shift landing on the wrong side of midnight).
  const daysInDobMonth = new Date(Date.UTC(dobYear, dobMonth, 0)).getUTCDate();
  const dobDay = boundedIntegerValue(individual.dobDay, 'individual.dobDay', 1, daysInDobMonth);

  return {
    v2AccountParams: {
      contact_email: userEmail,
      display_name: productDescription,
      identity: {
        country,
        entity_type: 'individual',
        individual: {
          given_name: stringValue(individual.firstName, 'individual.firstName'),
          surname: stringValue(individual.lastName, 'individual.lastName'),
          email: userEmail,
          date_of_birth: { day: dobDay, month: dobMonth, year: dobYear },
          // v1's single ssn_last_4 field becomes one of several typed
          // id_numbers entries in v2 -- us_ssn_last_4 is the documented
          // enum value for exactly this (4-digit, US-only) case, matching
          // this function's own pre-existing US-only assumption (ssnLast4
          // is validated as 4 digits regardless of addressCountry, same
          // as before this migration -- not a new limitation).
          id_numbers: [{ type: 'us_ssn_last_4', value: ssnLast4 }],
          address: {
            line1: stringValue(individual.addressLine1, 'individual.addressLine1'),
            city: stringValue(individual.addressCity, 'individual.addressCity'),
            state: stringValue(individual.addressState, 'individual.addressState'),
            postal_code: stringValue(individual.addressPostalCode, 'individual.addressPostalCode'),
            country,
          },
        },
        // v2's replacement for v1's top-level tos_acceptance -- same
        // date+ip shape, just nested under identity.attestations and
        // dated as an RFC 3339 string instead of a unix timestamp.
        attestations: {
          terms_of_service: {
            account: {
              date: new Date().toISOString(),
              ip: clientIp(request),
            },
          },
        },
      },
      configuration: {
        // v1's capabilities.card_payments -> merchant.capabilities.card_payments.
        merchant: { capabilities: { card_payments: { requested: true } } },
        // v1's capabilities.transfers -> recipient.capabilities.stripe_balance.stripe_transfers
        // (receiving platform Transfers into this account's own Stripe balance).
        recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
      },
      // v2's explicit replacement for v1's implicit `type: 'custom'` --
      // application-owned fees/losses plus no Stripe Dashboard access is
      // Stripe's own documented v2 equivalent of a v1 Custom account
      // (docs.stripe.com/connect/accounts-v2/connected-account-configuration):
      // this app collects KYC itself and never redirects anyone to a
      // Stripe-hosted onboarding flow. Required on the first call that
      // adds the merchant configuration; Stripe rejects changing it
      // afterward, so both call sites below strip this out on update.
      defaults: { responsibilities: { fees_collector: 'application', losses_collector: 'application' } },
      dashboard: 'none',
      include: ['identity', 'configuration.merchant', 'configuration.recipient'],
    },
    // #2927: individual.phone/business_profile/settings.payments go here,
    // not v2AccountParams above -- see this function's own comment on why.
    v1ExternalAccountParams: {
      external_account: {
        object: 'bank_account',
        country,
        currency: stringValue(externalAccount.currency, 'externalAccount.currency').toLowerCase(),
        routing_number: stringValue(externalAccount.routingNumber, 'externalAccount.routingNumber'),
        account_number: stringValue(externalAccount.accountNumber, 'externalAccount.accountNumber'),
      },
      individual: idNumber !== null ? { phone, id_number: idNumber } : { phone },
      business_profile: {
        mcc: STRIPE_BUSINESS_PROFILE_MCC,
        url: STRIPE_BUSINESS_PROFILE_URL,
        // #5494: what the seller says they will sell, in their own words, so Stripe's business review has a description
        // to read (higglehaven requires sign-in, so a reviewer following the website sees none of a seller's products).
        // Optional: omitted, nothing is sent and the account is made exactly as before.
        ...(productPitch ? { product_description: productPitch } : {}),
      },
      settings: { payments: { statement_descriptor: STRIPE_STATEMENT_DESCRIPTOR } },
    },
  };
}

// #2920: country/entity_type/defaults/dashboard are create-only (Stripe
// rejects changing any of them on an existing account) -- same
// create-vs-update split v1 already needed for `country` alone.
function stripeV2AccountUpdateParams(v2AccountParams) {
  const { identity: { country, entity_type, ...individualIdentity }, defaults, dashboard, ...rest } = v2AccountParams;
  return { ...rest, identity: individualIdentity };
}

// #2920: creates (or updates) the v2 Account, then attaches/updates the
// bank account via the still-interoperable v1 endpoint (see
// buildStripeAccountParams' own comment for why) -- returns the v1-shaped
// Account snapshot that call gives back, which deriveStripeOnboardingStatus
// already knows how to read. If the bank-account step fails right after a
// brand-new v2 account was just created, best-effort delete it rather than
// leak an identity-bearing orphan with no DB row pointing at it -- the
// same failure shape #2304's own comment below already logs for the
// DB-race cleanup path.
// #2958: scoped to the actual submitted content (same idiom
// seller-payouts-tax.js's own purchase-id-hash idempotency key already
// uses), not just the caller's own id -- a fixed per-seller/-builder key
// would otherwise get reused forever across a retry after the bank-
// account-attach step below fails (createOrUpdateStripeAccount's own
// catch deletes the just-created v2 account but never clears this key),
// so a corrected resubmission would hit Stripe's idempotency cache and
// replay the original, now-deleted account instead of creating a fresh
// one. An unedited resubmit still hashes to the same key, so it's still
// treated as the genuine network-retry Stripe's own idempotency cache
// exists to protect against -- only a content change (the likely fix to
// whatever caused the first failure) mints a fresh key.
async function stripeAccountCreateIdempotencyKey(prefix, id, v2AccountParams, v1ExternalAccountParams, representativeParams) {
  // identity.attestations.terms_of_service.account.date is always
  // `new Date().toISOString()` (set fresh on every call, see
  // buildStripeAccountParams' own comment) -- hashing it in would make
  // even a byte-identical resubmit mint a different key every time,
  // defeating the whole point of scoping to content.
  const { identity: { attestations, ...identity }, ...restV2 } = v2AccountParams;
  const contentHash = await sha256Hex(JSON.stringify([{ ...restV2, identity }, v1ExternalAccountParams, representativeParams ?? null]));
  return `${prefix}:${id}:${contentHash}`;
}

// #5173: Stripe refuses an account create for a reason about the PLATFORM (Connect not finished in
// the Dashboard, platform not activated) in words addressed to the platform's owner, with a Dashboard
// link. A seller must never read that. Matched on what only a platform-level refusal says; a refusal
// about the seller's own details (a bad routing number, a mismatched name) never mentions these.
export function isPlatformSideStripeRefusal(message) {
  return typeof message === 'string'
    && /must be activated|dashboard\.stripe\.com|signed up for connect|connect (is not|isn't) enabled|platform (profile|is not)/i.test(message);
}

async function createOrUpdateStripeAccount(env, v2AccountParams, v1ExternalAccountParams, existingAccountId, idempotencyKey, representativeParams) {
  try {
    return await createOrUpdateStripeAccountInner(env, v2AccountParams, v1ExternalAccountParams, existingAccountId, idempotencyKey, representativeParams);
  } catch (error) {
    if (error instanceof HttpError && isPlatformSideStripeRefusal(error.message)) {
      // The raw text goes to the server log (and so to the owner's tools), never to the seller.
      console.error('Stripe refused connected-account set-up for a platform-side reason:', error.message);
      throw new HttpError('Payout set-up is not available right now.', 503, { code: ERROR_CODES.PAYOUT_SETUP_UNAVAILABLE });
    }
    if (error instanceof HttpError && isStripeInternalFieldRefusal(error.message)) {
      // #5613 item 2: a refusal that names Stripe's own API fields tells a seller nothing to act on.
      console.error('Stripe refused connected-account details with an internal-field message:', error.message);
      throw new HttpError('Stripe could not accept those details. Check your name, address and bank details and try again.', 400);
    }
    throw error;
  }
}

// #5613 item 2: Stripe v2 refusals that quote its own parameter paths (identity.individual.*, defaults.*,
// configuration.*) or say a parameter is unknown. Refusals about what the seller typed do not read like this.
export function isStripeInternalFieldRefusal(message) {
  return typeof message === 'string'
    && /\b(identity|defaults|configuration|contact_email|display_name)\.[a-z_]+|unknown parameter|received unknown|\bapi version\b/i.test(message);
}

// #5613: Stripe's refusal of an update that carries an ID number for a person whose identity is already verified.
export function isIdNumberLockedRefusal(error) {
  return error instanceof HttpError && /id[ _]?numbers? cannot be changed/i.test(error.message || '');
}
function withoutIdNumbers(updateParams) {
  const { individual, ...identity } = updateParams.identity;
  const { id_numbers: _idNumbers, ...restIndividual } = individual ?? {};
  return { ...updateParams, identity: { ...identity, individual: restIndividual } };
}
function withoutV1IdNumber(v1Params) {
  const { id_number: _idNumber, ...individual } = v1Params.individual ?? {};
  return { ...v1Params, individual };
}

async function createOrUpdateStripeAccountInner(env, v2AccountParams, v1ExternalAccountParams, existingAccountId, idempotencyKey, representativeParams) {
  let accountId = existingAccountId;
  let createdNewAccount = false;
  // #5613: once Stripe has verified the person's identity it refuses ANY update that carries an ID number, even the same one, and the
  // form sends it every time, so a verified seller could not change their bank account or address at all. The identity is not being
  // changed, so on that one refusal the same update is sent again without the ID number. Matched on the refusal's own words (the error
  // reaching here carries no code); any other refusal is thrown as it was.
  let v1Params = v1ExternalAccountParams;
  if (existingAccountId) {
    const updateParams = stripeV2AccountUpdateParams(v2AccountParams);
    try {
      await stripeRequestV2(env, 'POST', `accounts/${existingAccountId}`, updateParams);
    } catch (error) {
      if (!isIdNumberLockedRefusal(error)) throw error;
      await stripeRequestV2(env, 'POST', `accounts/${existingAccountId}`, withoutIdNumbers(updateParams));
      v1Params = withoutV1IdNumber(v1ExternalAccountParams);
    }
  } else {
    const v2Account = await stripeRequestV2(env, 'POST', 'accounts', v2AccountParams, idempotencyKey);
    accountId = v2Account.id;
    createdNewAccount = true;
  }

  try {
    let account = await stripeRequest(env, 'POST', `accounts/${accountId}`, v1Params);
    if (representativeParams) {
      // #5185: a company's representative is a person on the account. On a re-submit the same
      // person is updated, never added twice.
      const existing = await stripeRequest(env, 'GET', `accounts/${accountId}/persons?relationship[representative]=true`);
      const existingId = existing?.data?.[0]?.id;
      await stripeRequest(env, 'POST', existingId ? `accounts/${accountId}/persons/${existingId}` : `accounts/${accountId}/persons`, representativeParams);
      // Read the account again so the status and what is still due include the person just added.
      account = await stripeRequest(env, 'GET', `accounts/${accountId}`);
    }
    // #5910 (leaf 3): a new seller account starts on a manual payout schedule while the switch is on (off by default). Best effort: a failure
    // here never stops the onboarding; the admin tool that applies the schedule to every account is the way to fix one.
    if (createdNewAccount && sellerPayoutScheduleEnabled(env)) await setManualPayoutSchedule(env, accountId);
    return { account, createdNewAccount };
  } catch (error) {
    if (createdNewAccount) {
      await stripeRequest(env, 'DELETE', `accounts/${accountId}`).catch((cleanupError) => {
        console.error('Failed to clean up Stripe account after bank-account attach failed', accountId, cleanupError);
      });
    }
    throw error;
  }
}

// GET returns the seller's current onboarding state; POST creates the
// Stripe Custom account on first submission or updates it (e.g. after
// Stripe comes back asking for more via requirements.currently_due) on
// every submission after. No KYC field (name, DOB, SSN, bank account) is
// ever persisted in our own DB — see the migration's own comment — only
// Stripe's account id and derived onboarding status are.
async function handleSellerStripeAccount(request, env, db) {
  const user = await requireCurrentUser(request, db);
  const sessionSeller = await getOrCreateSellerForUser(db, user);

  if (request.method === 'GET') {
    return json(stripeAccountStatusJson(env, await maybeRefreshStripeStatus(request, env, db, 'sellers', 'seller_id', sessionSeller)));
  }

  if (request.method === 'POST') {
    const input = await readJson(request);
    const { v2AccountParams, v1ExternalAccountParams, v1RepresentativeParams } = buildStripeAccountParams(input, user.email, request, undefined, { allowCompany: true });
    // #948: same placement as #839's own precedent (checkRateLimit ahead of
    // the stripeConfigured check) — this is what makes the limiter itself
    // exercisable in a test suite that never configures Stripe at all.
    await checkRateLimit(db, `stripe-account:${sessionSeller.seller_id}`, STRIPE_RATE_LIMIT_MAX);
    if (!stripeConfigured(env)) {
      throw new HttpError('Stripe payouts are not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
    }

    const { account, createdNewAccount } = await createOrUpdateStripeAccount(
      env, v2AccountParams, v1ExternalAccountParams, sessionSeller.stripe_account_id,
      await stripeAccountCreateIdempotencyKey('seller-account-create', sessionSeller.seller_id, v2AccountParams, v1ExternalAccountParams, v1RepresentativeParams),
      v1RepresentativeParams,
    );

    const status = deriveStripeOnboardingStatus(account);
    const requirementsDue = account.requirements?.currently_due || [];
  const requirementsEventuallyDue = account.requirements?.eventually_due || [];
    // #3079: stamp the ordering floor (migration 0179) with this fetch's own
    // time, only ever forward, so an older delayed account.updated webhook
    // can't overwrite the fresher status just written here.
    const fetchedAtS = Math.floor(Date.now() / 1000);
    const nowIso = new Date().toISOString();
    // Found via backlog audit (#474): two concurrent first-time submissions
    // (double-click, a retried request) both read stripe_account_id as
    // null above and both create their own real, distinct Stripe account —
    // an unconditional write here would let the loser's account id get
    // silently discarded, leaving a live Stripe account holding real KYC
    // PII that nothing in this app ever references again. Only matters
    // for first-time creation — two concurrent updates to an *existing*
    // account both target the same id, so there's no orphaning risk there.
    const result = await db.prepare(`
      UPDATE sellers
      SET stripe_account_id = ?, stripe_onboarding_status = ?, stripe_requirements_due = ?, stripe_requirements_eventually_due = ?, stripe_updated_at = ?, updated_at = ?,
          stripe_event_created_at = MAX(COALESCE(stripe_event_created_at, 0), ?)
      WHERE seller_id = ?${createdNewAccount ? ' AND stripe_account_id IS NULL' : ''}
    `).bind(account.id, status, JSON.stringify(requirementsDue), JSON.stringify(requirementsEventuallyDue), nowIso, nowIso, fetchedAtS, sessionSeller.seller_id).run();

    if (createdNewAccount && result.meta.changes === 0) {
      // Lost the race — another request's account already won. Don't leave
      // the account this request just created live and unreferenced:
      // best-effort delete it (a Custom account with no completed
      // onboarding can be deleted), then hand back the winning
      // submission's own state instead of this one's.
      // #2304: a failure here previously vanished with no trail at all --
      // logging it at least leaves an admin something to find and clean up
      // the orphaned, PII-bearing Stripe account by hand.
      await stripeRequest(env, 'DELETE', `accounts/${account.id}`).catch((error) => {
        console.error('Failed to clean up race-losing Stripe account', account.id, error);
      });
      const winner = await db.prepare('SELECT * FROM sellers WHERE seller_id = ?').bind(sessionSeller.seller_id).first();
      // #1780: changes === 0 isn't always "a winner" -- this seller's own
      // row can also just be gone (a concurrent self-delete landing before
      // the UPDATE above, while this request was still awaiting the
      // outbound Stripe create call). Falling through to
      // stripeAccountStatusJson(env, undefined) would throw a TypeError
      // dereferencing stripe_account_id, surfacing as an opaque 500
      // instead of a clean "not found" -- the Stripe account is already
      // cleaned up either way, so there's nothing left to do but report it.
      if (!winner) throw new HttpError('Seller not found', 404);
      return json(stripeAccountStatusJson(env, winner));
    }

    return json(stripeAccountStatusJson(env, {
      requirement_problems: plainRequirementProblems(account.requirements?.errors), // #5228
      stripe_account_id: account.id,
      stripe_onboarding_status: status,
      stripe_requirements_due: JSON.stringify(requirementsDue),
      stripe_requirements_eventually_due: JSON.stringify(requirementsEventuallyDue),
      stripe_updated_at: nowIso,
    }));
  }

  return json({ error: 'Not found' }, 404);
}

// #624 (sub-issue of #349/#324): a builder's own Stripe Connect Custom
// account, so higgles-redeemed cash (#625) has somewhere real to land —
// same shape as handleSellerStripeAccount just above (same Custom-account
// create/update/status flow, same #473/#474 race guard on first-time
// creation), against the builders table instead of sellers. productDescription
// distinguishes the two roles in Stripe's own dashboard/compliance view
// only — nothing here is seller-specific in practice.
async function handleBuilderStripeAccount(request, env, db) {
  const user = await requireCurrentUser(request, db);
  const sessionBuilder = await getOrCreateBuilderForUser(db, user);

  if (request.method === 'GET') {
    return json(stripeAccountStatusJson(env, await maybeRefreshStripeStatus(request, env, db, 'builders', 'builder_id', sessionBuilder)));
  }

  if (request.method === 'POST') {
    const input = await readJson(request);
    const { v2AccountParams, v1ExternalAccountParams } = buildStripeAccountParams(input, user.email, request, 'higglehaven marketplace builder');
    // #948: same placement as #839's own precedent — see the seller-account
    // handler's own comment above.
    await checkRateLimit(db, `stripe-account:${sessionBuilder.builder_id}`, STRIPE_RATE_LIMIT_MAX);
    if (!stripeConfigured(env)) {
      throw new HttpError('Stripe payouts are not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
    }

    const { account, createdNewAccount } = await createOrUpdateStripeAccount(
      env, v2AccountParams, v1ExternalAccountParams, sessionBuilder.stripe_account_id,
      await stripeAccountCreateIdempotencyKey('builder-account-create', sessionBuilder.builder_id, v2AccountParams, v1ExternalAccountParams),
    );

    const status = deriveStripeOnboardingStatus(account);
    const requirementsDue = account.requirements?.currently_due || [];
  const requirementsEventuallyDue = account.requirements?.eventually_due || [];
    // #3079: stamp the ordering floor (migration 0179) with this fetch's own
    // time, only ever forward, so an older delayed account.updated webhook
    // can't overwrite the fresher status just written here.
    const fetchedAtS = Math.floor(Date.now() / 1000);
    const nowIso = new Date().toISOString();
    const result = await db.prepare(`
      UPDATE builders
      SET stripe_account_id = ?, stripe_onboarding_status = ?, stripe_requirements_due = ?, stripe_requirements_eventually_due = ?, stripe_updated_at = ?, updated_at = ?,
          stripe_event_created_at = MAX(COALESCE(stripe_event_created_at, 0), ?)
      WHERE builder_id = ?${createdNewAccount ? ' AND stripe_account_id IS NULL' : ''}
    `).bind(account.id, status, JSON.stringify(requirementsDue), JSON.stringify(requirementsEventuallyDue), nowIso, nowIso, fetchedAtS, sessionBuilder.builder_id).run();

    if (createdNewAccount && result.meta.changes === 0) {
      // #2304: same logging gap as the seller sibling above.
      await stripeRequest(env, 'DELETE', `accounts/${account.id}`).catch((error) => {
        console.error('Failed to clean up race-losing Stripe account', account.id, error);
      });
      const winner = await db.prepare('SELECT * FROM builders WHERE builder_id = ?').bind(sessionBuilder.builder_id).first();
      // #1780: same "a concurrent self-delete, not just a race loser" gap
      // as the seller sibling above.
      if (!winner) throw new HttpError('Builder not found', 404);
      return json(stripeAccountStatusJson(env, winner));
    }

    return json(stripeAccountStatusJson(env, {
      stripe_account_id: account.id,
      stripe_onboarding_status: status,
      stripe_requirements_due: JSON.stringify(requirementsDue),
      stripe_requirements_eventually_due: JSON.stringify(requirementsEventuallyDue),
      stripe_updated_at: nowIso,
    }));
  }

  return json({ error: 'Not found' }, 404);
}


// #2928 (resume): re-reads the account from Stripe and stores the fresh
// derived status/requirements, the same write the POST handlers make (with
// the same #3079 ordering floor, so an older delayed webhook cannot undo it).
// Returns the updated row. Used when a person comes back from Stripe's own
// onboarding step and wherever a stale stored requirements list would send
// them to the wrong place.
async function refreshStoredStripeStatus(env, db, table, idColumn, row) {
  const account = await stripeRequest(env, 'GET', `accounts/${row.stripe_account_id}`);
  const status = deriveStripeOnboardingStatus(account);
  const requirementsDue = account.requirements?.currently_due || [];
  const requirementsEventuallyDue = account.requirements?.eventually_due || [];
  const fetchedAtS = Math.floor(Date.now() / 1000);
  const nowIso = new Date().toISOString();
  await db.prepare(`
    UPDATE ${table}
    SET stripe_onboarding_status = ?, stripe_requirements_due = ?, stripe_requirements_eventually_due = ?, stripe_updated_at = ?, updated_at = ?,
        stripe_event_created_at = MAX(COALESCE(stripe_event_created_at, 0), ?)
    WHERE ${idColumn} = ? AND stripe_account_id = ?
  `).bind(status, JSON.stringify(requirementsDue), JSON.stringify(requirementsEventuallyDue), nowIso, nowIso, fetchedAtS, row[idColumn], row.stripe_account_id).run();
  await notifyPayoutSetupNeedsAttention(db, row.stripe_account_id, [{ table, row }], status, env); // #4499: row still holds the status read before this write
  await notifyProductsNowOnSale(db, env, row.stripe_account_id, [{ table, row }], status); // #5160
  await releaseHeldSharesNowComplete(env, db, [{ table, row: { ...row, stripe_onboarding_status: status } }], status); // #5272: sales held for this seller are paid now
  return {
    ...row,
    requirement_problems: plainRequirementProblems(account.requirements?.errors), // #5228: shown, not stored
    stripe_onboarding_status: status,
    stripe_requirements_due: JSON.stringify(requirementsDue),
    stripe_requirements_eventually_due: JSON.stringify(requirementsEventuallyDue),
    stripe_updated_at: nowIso,
  };
}

// GET .../stripe-account?refresh=1 re-reads Stripe first. Best-effort: if
// Stripe cannot be reached, the stored status is still better than an error
// that would blank the whole payout panel.
// #5228 (leaf 5): changing only the bank account a payout goes to, for a seller or a builder whose payout account already exists.
// POST .../me/stripe-account/bank { externalAccount: { routingNumber, accountNumber } } -> the same payout status the full form answers.
//
// "Change payout details" sends the whole form again (name, date of birth, last four, address and the bank), so a person who only wants to
// be paid somewhere else had to retype their identity, and every retyping is one more thing for Stripe to check again. This sends Stripe
// one update that carries the bank account and nothing else. The country and the currency are read from the account at Stripe (this app
// makes United States accounts only), nothing about the person is sent, and the two numbers are neither stored nor logged, as with the
// form. A refusal of what was typed is said in our sentence; what Stripe wrote goes to nobody ("A provider's words never reach a person").
const BANK_REFUSED = 'Stripe could not accept that bank account. Check the routing number and the account number and try again.';
export function bankAccountNumbers(input) {
  const typed = input?.externalAccount || {};
  const digits = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).replace(/[\s-]/g, '') : '');
  const routingNumber = digits(typed.routingNumber);
  const accountNumber = digits(typed.accountNumber);
  if (!/^\d{9}$/.test(routingNumber)) throw new HttpError('The routing number is nine digits.', 400);
  if (!/^\d{4,17}$/.test(accountNumber)) throw new HttpError('The account number is 4 to 17 digits.', 400);
  return { routingNumber, accountNumber };
}
async function handleStripeAccountBank(request, env, db, kind) {
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
  const user = await requireCurrentUser(request, db);
  const [table, idColumn, row] = kind === 'seller'
    ? ['sellers', 'seller_id', await getOrCreateSellerForUser(db, user)]
    : ['builders', 'builder_id', await getOrCreateBuilderForUser(db, user)];
  const { routingNumber, accountNumber } = bankAccountNumbers(await readJson(request));
  await checkRateLimit(db, `stripe-account:${row[idColumn]}`, STRIPE_RATE_LIMIT_MAX); // the full form's own allowance: it is the same account being changed
  if (!stripeConfigured(env)) {
    throw new HttpError('Stripe payouts are not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
  }
  if (!row.stripe_account_id) throw new HttpError('Set up your payout account first; then its bank account can be changed here.', 409);
  const held = await stripeRequest(env, 'GET', `accounts/${row.stripe_account_id}`);
  try {
    await stripeRequest(env, 'POST', `accounts/${row.stripe_account_id}`, {
      external_account: {
        object: 'bank_account',
        country: typeof held?.country === 'string' && held.country ? held.country : 'US',
        currency: typeof held?.default_currency === 'string' && held.default_currency ? held.default_currency : 'usd',
        routing_number: routingNumber,
        account_number: accountNumber,
      },
    });
  } catch (error) {
    // Only a refusal of the request is the person's to fix. Its status goes to the log; Stripe's sentence, which can quote what was typed, does not.
    if (!(error instanceof HttpError) || ![400, 402].includes(error.providerStatus)) throw error;
    console.error('Stripe refused a bank account change', row.stripe_account_id, error.providerStatus, error.providerCode ?? null);
    throw new HttpError(BANK_REFUSED, 400);
  }
  return json(stripeAccountStatusJson(env, await refreshStoredStripeStatus(env, db, table, idColumn, row)));
}

// #5228 (leaf 4): correcting only a business's legal name and tax number (EIN), for a seller whose payout account is a business's.
// POST /api/sellers/me/stripe-account/business { company: { legalName, taxId } } -> the same payout status the full form answers.
//
// The commonest thing Stripe flags on a business is a tax number that did not match the IRS record for the legal name (the owner's
// own first try, 2026-12-10). Our form holds nothing after it is sent, so correcting that there meant typing the person, the address
// and the bank again as well. This sends Stripe one update that carries the company's name and tax number and nothing else. Neither
// is stored or logged. A refusal of what was typed is said in our sentence. Builders redeem as a person, so this is the seller's only.
const BUSINESS_REFUSED = 'Stripe could not accept that change. Check the legal name and the EIN and try again, or continue with Stripe.';
const BUSINESS_NAME_MAX_LENGTH = 200;
export function businessTaxDetails(input) {
  const typed = input?.company || {};
  const legalName = typeof typed.legalName === 'string' ? typed.legalName.trim() : '';
  const taxId = typeof typed.taxId === 'string' || typeof typed.taxId === 'number' ? String(typed.taxId).replace(/[\s-]/g, '') : '';
  if (!legalName) throw new HttpError('The legal name is needed.', 400);
  if (legalName.length > BUSINESS_NAME_MAX_LENGTH) throw new HttpError(`The legal name is at most ${BUSINESS_NAME_MAX_LENGTH} characters.`, 400);
  if (!/^\d{9}$/.test(taxId)) throw new HttpError('The EIN is nine digits.', 400);
  return { legalName, taxId };
}
async function handleSellerStripeAccountBusiness(request, env, db) {
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
  const user = await requireCurrentUser(request, db);
  const seller = await getOrCreateSellerForUser(db, user);
  const { legalName, taxId } = businessTaxDetails(await readJson(request));
  await checkRateLimit(db, `stripe-account:${seller.seller_id}`, STRIPE_RATE_LIMIT_MAX); // the full form's own allowance: it is the same account being changed
  if (!stripeConfigured(env)) {
    throw new HttpError('Stripe payouts are not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
  }
  if (!seller.stripe_account_id) throw new HttpError('Set up your payout account first; then its business name and EIN can be corrected here.', 409);
  const held = await stripeRequest(env, 'GET', `accounts/${seller.stripe_account_id}`);
  if (held?.business_type !== 'company') {
    throw new HttpError('This payout account is in a person\'s name, so it has no business name or EIN to correct.', 409);
  }
  try {
    await stripeRequest(env, 'POST', `accounts/${seller.stripe_account_id}`, { company: { name: legalName, tax_id: taxId } });
  } catch (error) {
    // Only a refusal of the request is the person's to fix. Its status goes to the log; Stripe's sentence, which can quote what was typed, does not.
    if (!(error instanceof HttpError) || ![400, 402].includes(error.providerStatus)) throw error;
    console.error('Stripe refused a business name and tax number change', seller.stripe_account_id, error.providerStatus, error.providerCode ?? null);
    throw new HttpError(BUSINESS_REFUSED, 400);
  }
  return json(stripeAccountStatusJson(env, await refreshStoredStripeStatus(env, db, 'sellers', 'seller_id', seller)));
}

async function maybeRefreshStripeStatus(request, env, db, table, idColumn, row) {
  if (new URL(request.url).searchParams.get('refresh') !== '1') return row;
  if (!row.stripe_account_id || !stripeConfigured(env)) return row;
  await checkRateLimit(db, `stripe-account-refresh:${row[idColumn]}`, STRIPE_RATE_LIMIT_MAX);
  try {
    return await refreshStoredStripeStatus(env, db, table, idColumn, row);
  } catch (error) {
    console.error('Failed to refresh Stripe account status', row.stripe_account_id, error);
    return row;
  }
}

// #2928 (hand off): POST .../stripe-onboarding-link returns a single-use
// Stripe-hosted onboarding URL (Accounts v2 Account Link) for whatever Stripe
// still needs that our own forms never collect (a full SSN/ITIN, an ID
// document...). Owner decision 2026-11-05, "Sensitive identity data that
// only a provider needs goes directly to that provider": the Worker never
// sees those values. `configurations` is deliberately not sent -- Stripe
// removed it in API version 2026-09-30.endive and rejects it from then on
// (STRIPE_V2_API_VERSION is later). Stored requirements are refreshed from
// Stripe first so a stale list never blocks, or wrongly opens, the step.
async function handleStripeOnboardingLink(request, env, db, kind) {
  const user = await requireCurrentUser(request, db);
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
  const isSeller = kind === 'seller';
  const row = isSeller ? await getOrCreateSellerForUser(db, user) : await getOrCreateBuilderForUser(db, user);
  const table = isSeller ? 'sellers' : 'builders';
  const idColumn = isSeller ? 'seller_id' : 'builder_id';
  await checkRateLimit(db, `stripe-onboarding-link:${row[idColumn]}`, STRIPE_RATE_LIMIT_MAX);
  if (!stripeConfigured(env)) throw new HttpError('Stripe payouts are not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
  if (!row.stripe_account_id) {
    throw new HttpError('Set up your payout account first.', 409);
  }
  const fresh = await refreshStoredStripeStatus(env, db, table, idColumn, row);
  const needsStripeStep = classifyStripeRequirements(JSON.parse(fresh.stripe_requirements_due || '[]')).needsStripeStep;
  // An early heads-up (eventually_due only) opens the same step, collecting
  // what Stripe will ask for later instead of what is due now.
  const needsStripeStepLater = needsStripeStep.length === 0
    ? stripeStepEventuallyDueOnly(fresh.stripe_requirements_due, fresh.stripe_requirements_eventually_due)
    : [];
  // #5228 (leaf 4): an account Stripe has a problem with, and something due, gets Stripe's page even when every due requirement is
  // one our own form sends. A tax number that did not match can be settled there with the IRS letter, which only Stripe may take.
  // "A problem" is either the flagged status or a check Stripe reports as failed: its test mode showed a fresh mismatch as
  // `requirements_due` with the failed check listed and no disabled reason yet (first run of seller-company-flagged-real-stripe).
  const flaggedWithSomethingDue = (fresh.stripe_onboarding_status === 'action_needed' || (fresh.requirement_problems || []).length > 0)
    && JSON.parse(fresh.stripe_requirements_due || '[]').length > 0;
  if (needsStripeStep.length === 0 && needsStripeStepLater.length === 0 && !flaggedWithSomethingDue) {
    throw new HttpError('Stripe does not need anything more from you right now.', 409);
  }
  const base = appBaseUrl(env);
  const link = await stripeRequestV2(env, 'POST', 'account_links', {
    account: fresh.stripe_account_id,
    use_case: {
      type: 'account_onboarding',
      account_onboarding: {
        refresh_url: `${base}/?stripe=refresh&role=${kind}`,
        return_url: `${base}/?stripe=return&role=${kind}`,
        collection_options: { fields: needsStripeStep.length > 0 || flaggedWithSomethingDue ? 'currently_due' : 'eventually_due' },
      },
    },
  });
  if (!link?.url) throw new HttpError('Stripe did not return an onboarding link.', 502, { code: ERROR_CODES.UPSTREAM_FAILED });
  return json({ url: link.url, expiresAt: link.expires_at || null });
}

export { refreshStoredStripeStatus, handleSellers, handleMySeller, handleSellerStripeAccount, handleBuilderStripeAccount, handleStripeAccountBank, handleStripeOnboardingLink };
