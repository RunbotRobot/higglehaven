import { withNotFoundPage } from './lib/not-found-page.js';
import { withLedgerNote, ledgerNote } from './lib/higgles-ledger.js'; // #5912
import { formatCents as formatMoneyCents } from '../shared/money.js'; // #4681
import { validateSignStyle, isDefaultSignStyle, normalizeSignStyle } from '../shared/sign-style.js'; // #5026 leaf b
import { normalizeUsername, usernameSkeleton, isReservedSkeleton, isLocalDevServer, looseUsernamesAllowed } from './lib/username-rules.js';
import { ensureUsernameSkeletons } from './lib/username-store.js';
import { landletMaxWorldRadius } from './geometry.js';
import { DEFAULT_EARTH_RADIUS_M, footprintScaleAtHeight } from './earthCurvature.js';
import migrationsManifest from './migrations-manifest.json';
// #3203: expected live schema (what a fresh apply of migrations/ produces), for
// the daily checkSchemaDrift below; generated, see scripts/generate-schema-snapshot.mjs.
import schemaSnapshot from './schema-snapshot.json';
// #2501/#2528: cross-cutting helpers used from nearly every route handler
// below, extracted into worker/lib/ -- see each module's own comment for
// the call-site counts that justified pulling it out of this file.
import { json, HttpError, JSON_HEADERS, clientIp, htmlResponse, ERROR_CODES } from './lib/http.js';
import { checkRateLimit, RATE_LIMIT_WINDOW_MS } from './lib/rate-limit.js';
import { handleAssistantChat, handleAssistantInbox, pruneStaleAssistantChat } from './lib/assistant-chat.js';
import { fleetKeyCheck, withoutFleetKey, asFleetTraffic, handleFleetLogin, FLEET_LOGIN_PATH } from './lib/fleet.js';
import { adminActionLogStatement } from './lib/admin-log.js';
import { timingSafeEqual, bytesToHex, hexToBytes } from './lib/crypto.js';
import {
  readJson, stringValue, labelValue, databaseHttpError, errorMessages,
  finiteNumber, queryLimit, decodeCursor, encodeCursor, assertReferencesExist, positiveInteger,
} from './lib/validation.js';
import { isDailyLimitError, dailyLimitResponse, reportDailyLimit } from './lib/daily-limit.js'; // #5654
import { notificationStatement, fireNotification, fireNotifications } from './lib/notifications.js';
import {
  SESSION_COOKIE_NAME, parseCookies, sha256Hex, currentUser, requireCurrentUser, requireAdmin, requireAdminUnlessLocalWorker, assertOwner,
  assertVerified, requireSessionBuilder, requireVerifiedSession, builderIdsForUsers,
} from './lib/auth.js';
// #2530: the shared R2 storage-budget machinery (genuinely cross-domain --
// see worker/lib/storage.js's own comment) plus the models/uploaded-assets
// domain handlers themselves, extracted into worker/lib/.
import {
  MAX_MODEL_BYTES, MAX_TOTAL_STORAGE_BYTES, MODEL_UPLOAD_RESERVATION_TIMEOUT_MS,
  formatBytes, getStorageUsage, reserveStorageBudget, validateGlb,
} from './lib/storage.js';
import {
  handleUploadedAsset, handleModelUpload, handleModelListing, handleModelStorage, handleModelCleanup,
  scheduledModelCleanup, cleanupUnreferencedModels, handleListSavedLayouts, handleSavedLayouts,
  savedLayoutFromRow, savedLayoutInstanceFromRow,
} from './lib/models.js';
import {
  handleControlRoomAdminPage, handleAdminActionLogPage, handleAdminDashboardPage, gateAdminStaticFile,
  handleControlRoom, handleAdminActionLogList,
} from './lib/control-room.js';
// #2719 (sub-issue of #2715): Submit Feedback bug-report storage.
import { handleFeedback } from './lib/feedback.js';
// #2842 (sub-issue of #2841): jurisdiction-keyed tax education content,
// storage + admin UI only.
import { handleTaxEducation } from './lib/tax-education.js';
// #3040: admin-initiated NCMEC report records (insert-only).
import { handleNcmecReports } from './lib/ncmec-reports.js';
import { purgeExpiredNcmecEvidence } from './lib/ncmec-evidence.js';
import {
  handleAdminBootstrap, handleGrantAdmin, handleRevokeAdmin, handleListAdmins, handleSuspendAccount,
  handleUnsuspendAccount, handleSuspensionStatus, handleAdminUserSearch, handleAdminUserDetail,
  prepareSellerPermanentClosure, recordSellerClosure, removeClosedSellerPlacedInstances,
  SUSPENSION_SPARES_LAST_ADMIN_SQL,
} from './lib/account-moderation.js';
// #1407 (sub-issue of #1404): the AI-made Stripe-reinstatement decision
// flow -- see that module's own header comment for the full rubric and the
// design decisions interpreting it. Creates the same kind of intentional,
// safe circular import with this file that worker/lib/world-objects.js's
// own comment above documents (requireBuilder/stripeAccountStatusJson/
// requireSessionSeller are request-time-only reverse imports back from
// here, never touched at module-eval time).
import { handleStripeAccountFlag, handleStripeReinstatementRequest } from './lib/stripe-reinstatement.js';
// #2539: world-object handlers (placed instances, backups, sign posts,
// calendar events) -- see that module's own comment for why this creates
// an intentional, safe circular import with this file.
import { handleInstances, signPostFromRow, calendarEventFromRow } from './lib/world-objects.js';
// #2535: the builder-profile domain (see that module's own comment for
// why handleBuilders itself -- the /api/builders dispatcher these are
// called from -- stays here rather than moving too, and for why this
// creates an intentional, safe circular import with this file).
import {
  getOrCreateBuilderForUser, handleMyBuilder, handleMyOwnedAvatars, handleMyAvatar,
  handleMyNotificationPreferences, handleMyOwnedAnimations, handleBuilderLowStock, handleMyAnimation,
  builderFromRow, publicBuilderFromRow, requireBuilder,
} from './lib/builder-profile.js';
import { handleMyHigglesEarnings } from './lib/higgles-earnings.js'; // #4709
import { handleMyHigglesHistory } from './lib/higgles-history.js'; // #5912
// #2534: the land-candidates/world-generation domain -- see that module's
// own comment for why worldFromRow stays here and imports
// computeGreenbeltRatio back from it (handleLandlets itself has since
// moved to worker/lib/land.js, which imports candidateRowFromLandlet back
// from this module instead -- see land.js's own comment).
import {
  handleLandCandidates, handleLandCandidateRings, handleWorld, autoGrowWorldIfNeeded,
  candidateRowFromLandlet, computeGreenbeltRatio, maintainPrecomputeBuffer,
} from './lib/world-generation.js';
// #2613 (leaf of #2540): sold-out markers & self-dealing flag review.
import { handleSelfDealingFlags, handleSoldOutMarkers } from './lib/purchases-admin.js';
import { handleAdminUsers } from './lib/admin-users-table.js';
import { handleAdminSalesTaxReport } from './lib/admin-sales-tax-report.js'; // #5117
import { handleAdminSalesTaxStateCheck } from './lib/sales-tax-state-check.js'; // #5617
import { handleAdminSalesByState } from './lib/admin-sales-by-state.js'; // #5117
import { checkStateSalesTaxThresholds } from './lib/state-threshold-alerts.js'; // #5745
import { handleAvatarGenerationJobCreate, handleAvatarGenerationJobStatus, sweepAvatarGenerationJobs } from './lib/avatar-generation.js'; // #5758
import { handleAdminProducts } from './lib/admin-products-table.js'; // #5287
import { handleAdminOrders, handleAdminOrder } from './lib/admin-orders.js'; // #5905
import { handleAdminProductsRemove, handleAdminProductsGive } from './lib/admin-products-actions.js'; // #5287
import { handleAdminSellerPayoutSchedule } from './lib/admin-seller-payout-schedule.js'; // #5910
import { handleAdminPurchaseDisputes } from './lib/purchase-disputes.js';
import { handleAdminBankReturns, handleAdminBankReturnsAllowBank } from './lib/bank-returns.js';
import { handleAdminHeldSales } from './lib/held-sales-admin.js'; // #5272
import { handleAdminHeldSalesReturn } from './lib/held-sales-return.js'; // #5272
import { handleAdminStripeFees } from './lib/stripe-fees-admin.js'; // #5815
import { handleAdminFrontedTabs } from './lib/tab-fronted-admin.js'; // #5815
import { handleAdminSetViewer, handleAdminRole } from './lib/admin-viewer-grant.js';
import { handleAdminOperatorAlerts, handleAdminSetOperatorAlerts } from './lib/operator-alert-settings.js'; // #5320
import { handleAdminVideoJobs } from './lib/admin-video-jobs.js';
import { handleVideoAttemptEvent } from './lib/video-attempt-events.js'; // #5398
import { handleAdminVoiceRelay, runVoiceRelayCheck } from './lib/voice-relay-health.js'; // #4955
import { handleAdminItemsOutsideLandlets } from './lib/admin-outside-items.js';
import { handleLegalPage, handleLegalConfig, withLegalFooter } from './lib/legal-pages.js';
import { followsPaymentChoice, pageForPaymentChoice } from './lib/payment-choice-pages.js'; // #5143
import { handleSellerReceives } from './lib/seller-receives.js'; // #5142
import { handleSellerStockHolds } from './lib/seller-stock-holds.js'; // #5142
import { adultGate } from './lib/adult-gate.js';
import { handleAdminDeleteAccountPreview, handleAdminDeleteAccount } from './lib/admin-delete-account.js';
import { handleAdminRenameAccount } from './lib/admin-rename-account.js';
import { handleAdminLandletSearch } from './lib/admin-landlet-search.js';
// #2541: Stripe webhook/card-setup, Didit verification, video generation,
// and credit-orb route handlers, extracted into worker/lib/ -- see each
// module's own comment for what deliberately stayed here instead (and why).
import { handleStripeWebhook, handleStripeV2Webhook, handleCardSetupIntent, handleConfirmCard, handleCardRefusal } from './lib/stripe.js';
import { classifyStripeRequirements, eventuallyDueOnly, stripeStepEventuallyDueOnly } from './lib/stripe-requirements.js';
import { checkWebhookSecrets } from './lib/webhook-secret-check.js';
import { checkSchemaDrift } from './lib/schema-drift.js';
import { handleDiditVerificationSession, handleDiditVerificationStatus, handleDiditWebhook } from './lib/didit.js';
import {
  handleVideoGenerationJobCreate, handleVideoGenerationJobStatus, handleVideoGenerationWebhook,
  expireStaleVideoGenerationJobs, tripoConfigured,
} from './lib/video-generation.js';
import { handleCreditOrbs, spawnCreditOrbIfDue } from './lib/credit-orbs.js';
import { handleArchivedVersions } from './lib/archived-versions.js';
import { handleAssistant } from './lib/assistant-shift.js';
// #2614: the instance-purchase creation/checkout domain (simulated and
// real-money paths), extracted into worker/lib/purchase-creation.js -- see
// that module's own header comment for what deliberately stayed here
// instead (the lifecycle actions and sold-out-marker/self-dealing-review
// siblings this leaf doesn't own).
import { createD1Timing } from './lib/d1-timing.js';
import { handleInstancePurchase, handlePurchaseFinalize, purchaseFromRow, trackingFromRow, handleShippingConfig } from './lib/purchase-creation.js';
import { shippingAddressFromRow, clearSettledOrderAddresses } from './lib/shipping-address.js';
// #2615: the purchase lifecycle actions domain (mark-shipped, confirm-
// delivery, refund, buyer-initiated dispute auto-resolve) and the
// /api/purchases dispatcher itself, extracted into
// worker/lib/purchase-lifecycle.js -- see that module's own header comment
// for what deliberately stayed here instead (the sibling "purchase
// creation" leaf's own functions, #2614).
import { handlePurchases } from './lib/purchase-lifecycle.js';
// #1109: velocity-based commission-cash-out caps -- see
// migrations/0164_commission_holds.sql's own comment for the full
// mechanism. releaseDueCommissionHolds is this module's own cron sweep,
// wired into scheduled() below the same way every other job there is.
import { releaseDueCommissionHolds } from './lib/commission-caps.js';
import { submitDueDisputeEvidence } from './lib/dispute-evidence.js';
// #2531: catalog-template CRUD/batch/search/thumbnail/concept-image route
// handler, extracted into worker/lib/ -- see that module's own comment for
// what deliberately stayed here instead (and why).
import { handleCatalog } from './lib/catalog.js';
// #2532: product/seller reputation route handlers (reviews, counterfeit/
// policy flags, seller feedback), extracted into worker/lib/reputation.js --
// see that module's own comment for what deliberately stayed here instead.
import {
  handleProductReviews, handleProductFlags, handleProductFlagsList,
  handleSellerFeedbackCreate, handleSellerFeedbackEdit, handleSellerFeedbackDelete, handleSellerFeedbackList,
} from './lib/reputation.js';
import { handleCounterfeitRefundBuyers } from './lib/counterfeit-refunds.js';
import { handleSuspendedSellerRefunds, handleSuspendedSellerRefundList } from './lib/suspended-seller-refunds.js';
import { handlePlatformPayouts, runAutomaticPayout } from './lib/platform-payouts.js'; // #5098
// #2619 (leaf of #2536): seller-payout claim/resume, builder
// higgles-redemption, W-9/W-8BEN tax-ID collection, and 1099
// tax-reporting/e-filing handlers, extracted into
// worker/lib/seller-payouts-tax.js -- see that module's own comment for
// what deliberately stayed here instead (and why).
import { settledByProviderStatements } from './lib/seller-settled-by-provider.js'; // #6007
import { handleBuilderRedeem, handleSellerPayouts, handleTax, unpaidProceedsBlockMessage, isUnpaidProceedsBlock, sellerHasHeldShares } from './lib/seller-payouts-tax.js';
// #2618 (leaf of #2536): the seller profile & Stripe onboarding domain --
// see that module's own header comment for why sellerFromRow/
// getOrCreateSellerForUser/stripeAccountStatusJson stay here instead.
import {
  handleSellers, handleMySeller, handleSellerStripeAccount, handleBuilderStripeAccount, handleStripeAccountBank, handleStripeOnboardingLink,
} from './lib/seller-profile.js';
// #2542: the signup/login/logout/delete-account/change-password/me/
// verify-email/request-password-reset/reset-password/resend-verification/
// change-email/age-attest route handlers, extracted into
// worker/lib/auth-routes.js -- see that module's own header comment for
// what deliberately stayed here instead (handleAuth itself, handleExportData,
// and the handful of helpers auth-routes.js imports back).
import {
  handleSignup, handleLogin, handleLogout, handleDeleteAccount, handleChangePassword, handleSignOutOtherDevices, handleMe,
  handleVerifyEmail, handleRequestPasswordReset, handleResetPassword, handleResendVerification, handleUndoEmailChange,
  handleChangeEmail, handleAgeAttest, handleLoadingTips, handleFirstHints,
} from './lib/auth-routes.js';
// #2537: presence/friendships/direct-messages/notifications route handlers,
// extracted into worker/lib/social.js -- see that module's own header
// comment for why handleNotifications lives there too, and for what stayed
// here instead (labelsByBuilderId, and
// exportSocialSection's use of the three *FromRow formatters below,
// imported back the same way builder-profile.js/auth-routes.js already do).
import {
  handleNotifications, notificationFromRow, handlePresence, handleFriendships, friendshipFromRow, friendshipContext,
  handleDirectMessages, directMessageFromRow, handleNearbyChat, handleVoiceSignal,
} from './lib/social.js';
import { handleBlocks } from './lib/blocks.js';
import { handleAddresses, handleShippingDestination, addressFromRow } from './lib/addresses.js';
import { handleBasket, basketLineFromRow } from './lib/basket.js';
import { handleBasketQuote } from './lib/basket-quote.js'; // #4613
import { sweepBaskets } from './lib/basket-sweeps.js'; // #4615
import { sweepTabs } from './lib/tab-sweeps.js'; // #5135
import { sweepWaitingBankPayments, sweepBankPaymentLeftovers } from './lib/bank-payment-sweeps.js'; // #5140, #5141
import { sweepStripeAccountStatus } from './lib/stripe-status-sweep.js'; // #5228
import { sweepHeldShares } from './lib/held-sales-transfer.js'; // #5272
import { sweepDisputePutBacks } from './lib/dispute-recovery.js'; // #5921
import { sweepSellerDebts } from './lib/seller-debt-collector.js'; // #5921
import { sweepSellerPayouts } from './lib/seller-payout-job.js'; // #5910
import { sweepHeldReminders } from './lib/held-sales-reminders.js'; // #5272
import { handleOrderThreads, handleAdminOrderMessageReport } from './lib/order-threads.js'; // #5600
import { handleBasketCheckout, handleBasketCheckoutCancel, handleBasketConfig, handleBasketPayWays } from './lib/basket-checkout.js'; // #4614, #4664, #5140
// #2533: the landlet core domain -- CRUD, draft/live state, versions, and
// vertical levels -- extracted into worker/lib/land.js, see that module's
// own header comment for what deliberately stayed here instead (and why).
import { handleLandlets } from './lib/land.js';
import { handleTab } from './lib/tab-card.js'; // #5135
import { handleFarPlacements, invalidateFarPlacementsForLandlets } from './lib/far-placements.js';
import { landletLevelZRange } from '../shared/level-range.js';
import { itemInsideLandletOutline, turnedReach, footprintWithinSquare } from '../shared/landlet-outline.js';
import { instanceFootprintSize } from '../shared/standing-dimensions.js'; // #5027 leaf 5
import { DEFAULT_WORDMARK_ID, isWordmarkStyleId, isWordmarkColorId } from '../shared/wordmark-set.js';
import { CSP_POLICY, isHtmlResponse, handleCspReport } from './lib/csp.js';
// #2538: bundle and land-acquisition-auction route handlers, extracted into
// worker/lib/auctions.js -- see that module's own header comment for what
// deliberately stayed here instead (bundleFromRow also used by
// handleExportData's own GDPR export below).
import {
  handleBundles, handleStartAuction, handleAuctions, handleAuctionBids, bundleFromRow,
} from './lib/auctions.js';
import { LANDLET_RELEASED_VIA_AUCTION_SQL, LAND_CAP_DISPLAY_ROUNDING_BUFFER_M2 } from './lib/land-cap.js';

// #1360: generic hardening every response from this Worker should carry,
// regardless of path — applied in one place (fetch's own wrapper below)
// rather than threaded through every individual handler/JSON_HEADERS call
// site, so nothing can accidentally skip it. Content-Security-Policy is
// not in this static map because it is only meaningful on documents; it is
// attached separately below.
// x-frame-options only controls whether other sites can frame OUR pages —
// it has no effect on this app embedding something else's iframe (e.g. a
// Stripe Elements widget), so DENY here is unconditionally safe.
// strict-transport-security is likewise safe to send unconditionally: per
// spec, browsers ignore an HSTS header delivered over plain HTTP, so local
// `wrangler dev` over http:// is unaffected. `preload` is intentionally
// omitted -- submitting to the HSTS preload list is a one-way, owner-level
// operational commitment, not something a session should opt this domain
// into unilaterally.
export const SECURITY_HEADERS = {
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-content-type-options': 'nosniff',
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
};

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  // #1360: enforcing, on documents only; see worker/lib/csp.js.
  if (isHtmlResponse(response)) headers.set('content-security-policy', CSP_POLICY);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// #327: a client-rendered flat thumbnail (renderCatalogThumbnailNow in
// src/main.js, a fixed 128x128 canvas) — nowhere near this cap in
// practice, but bounded independently of MAX_MODEL_BYTES since this is a
// completely different upload shape (a JSON data URL, not a multipart
// file) with its own validation path.
//
// #775: despite being this small, a thumbnail upload DOES go through the
// same reservation dance handleModelUpload uses for
// MAX_TOTAL_STORAGE_BYTES (see POST /api/catalog/:templateId/thumbnail's
// own reserveStorageBudget call) — a re-rendered thumbnail hashes
// differently each time, defeating the content-addressed dedup this
// comment used to lean on to argue the reservation was unnecessary.
const MAX_THUMBNAIL_BYTES = 300 * 1024;
const THUMBNAIL_DATA_URL_PREFIX = 'data:image/png;base64,';
// #823: the 8-byte PNG signature (89 50 4E 47 0D 0A 1A 0A) — same idea as
// GLB_MAGIC above, checked against the actual decoded bytes rather than
// trusting the data-URL prefix's own claimed "image/png".
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// #1713: video-generation frame uploads accept JPEG/WebP too, so this needs
// their magic bytes as well, checked by hasValidImageSignature below.
// JPEG: the SOI marker + first segment marker (FF D8 FF).
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
// WebP: a RIFF container ("RIFF", then a 4-byte size this check skips over,
// then "WEBP" at offset 8).
const WEBP_RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];
const WEBP_FORMAT_SIGNATURE = [0x57, 0x45, 0x42, 0x50];

// Private-preview gate: when ACCESS_PASSPHRASE is configured (a Worker
// secret, never committed), every request — pages, the API, uploaded
// assets, all of it — is blocked until a signed cookie proves the visitor
// submitted the right passphrase. Unset (the default for local dev and the
// test suite, which never configure it) means the gate is skipped
// entirely, so nothing here changes behavior until a deployment actually
// opts in. This is a shared-passphrase gate, not real per-person accounts
// — good enough for "let a few friends see what I'm building," not a
// substitute for real auth if this ever needs individual identities.
const ACCESS_COOKIE_NAME = 'hh_access';
// Unlike every other unauthenticated secret-comparison endpoint in this
// file (handleAdminBootstrap, handleSignup, handleRequestPasswordReset —
// each gated by checkRateLimit specifically because guessing a shared
// secret should cost an attacker something), this one had no throttle at
// all: unlimited POSTs to /__access/login could brute-force
// ACCESS_PASSPHRASE for free. Same window/shape as ADMIN_BOOTSTRAP_RATE_
// LIMIT_MAX below, since both are "compare against one Worker secret, no
// account behind it" endpoints.
const ACCESS_LOGIN_RATE_LIMIT_MAX = 10;

async function computeAccessToken(passphrase) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(passphrase), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('higglehaven-access-granted'));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Embedded as a base64 data URI (not a separate <img src="/wordmark.png">
// request) so this page never needs a second, necessarily-unauthenticated
// fetch — the access gate's whole point is blocking every request,
// "pages, the API, uploaded assets, all of it," until the passphrase is
// proven (see checkAccessGate's own comment); a real network request for
// the logo would need its own carve-out there, quietly weakening that.
// Embedding costs a one-time ~86KB in the Worker's own script size in
// exchange for keeping that invariant fully intact.
const WORDMARK_DATA_URI = 'data:image/png;base64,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';

function accessLoginPage(errorMessage) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>higglehaven</title>
<style>
  html, body { margin: 0; height: 100%; background: #eef4e0; display: flex; align-items: center; justify-content: center; font: 15px/1.5 sans-serif; }
  form { background: rgb(250 240 199 / 0.97); padding: 28px 26px; border-radius: 14px; width: 100%; max-width: 320px; box-sizing: border-box; color: #16240a; }
  .wordmark { display: block; height: 44px; width: auto; margin: 0 0 14px; }
  p { margin: 0 0 18px; font-size: 13px; color: rgb(22 36 10 / 0.7); }
  input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid rgb(22 36 10 / 0.25); background: rgb(22 36 10 / 0.08); color: #16240a; font: 15px/1.4 sans-serif; margin-bottom: 12px; }
  button { width: 100%; padding: 10px; border-radius: 999px; border: none; background: #6ca42e; color: #16240a; font: 15px/1.4 sans-serif; transition: transform 90ms ease, background-color 90ms ease; }
  button:active { transform: scale(0.88); background: #4e7622; }
  .error { color: #b3402c; font-size: 13px; margin: -6px 0 12px; }
</style>
</head>
<body>
<form method="POST" action="/__access/login">
  <img class="wordmark" src="${WORDMARK_DATA_URI}" alt="higglehaven" />
  <p>This is a private preview. Enter the passphrase to continue.</p>
  ${errorMessage ? `<div class="error">${errorMessage}</div>` : ''}
  <input type="password" name="passphrase" placeholder="Passphrase" autofocus />
  <button type="submit">Enter</button>
</form>
</body>
</html>`;
}

// Inbound webhook deliveries (Stripe, Didit, Tripo) can never present the
// hh_access cookie a real browser gets after passphrase entry — the
// sending service isn't a browser and has no way to log in. Each route
// verifies its own signature/HMAC before doing anything, so exempting them
// here doesn't weaken the gate for real users; it just lets the vendor's
// server reach a route it authenticates a different way.
const ACCESS_GATE_EXEMPT_PATHS = new Set(['/api/auth/stripe-webhook', '/api/auth/stripe-webhook-v2', '/api/auth/didit-webhook', '/api/auth/video-generation-webhook']);

// Returns a Response to short-circuit the request (unauthorized, or a
// freshly-granted redirect), or null to let the real routing below handle
// it — the passphrase check passed.
async function checkAccessGate(request, url, env) {
  if (ACCESS_GATE_EXEMPT_PATHS.has(url.pathname) && request.method === 'POST') {
    return null;
  }

  if (url.pathname === '/__access/login' && request.method === 'POST') {
    try {
      await checkRateLimit(env.DB, `access-login:${clientIp(request)}`, ACCESS_LOGIN_RATE_LIMIT_MAX);
    } catch (error) {
      if (error instanceof HttpError) return htmlResponse(accessLoginPage(error.message), error.status);
      throw error;
    }
    const form = await request.formData();
    const submitted = String(form.get('passphrase') || '');
    if (!timingSafeEqual(submitted, env.ACCESS_PASSPHRASE)) {
      return htmlResponse(accessLoginPage('Incorrect passphrase.'), 401);
    }
    const token = await computeAccessToken(env.ACCESS_PASSPHRASE);
    const cookieAttrs = [`${ACCESS_COOKIE_NAME}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=31536000'];
    // Secure requires HTTPS — omitted for plain-http local dev (wrangler
    // dev) so testing this doesn't require standing up TLS locally; real
    // deployments are always HTTPS, so production visitors still get it.
    if (url.protocol === 'https:') cookieAttrs.push('Secure');
    return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': cookieAttrs.join('; ') } });
  }

  const cookies = parseCookies(request.headers.get('cookie'));
  const token = cookies[ACCESS_COOKIE_NAME];
  if (token && timingSafeEqual(token, await computeAccessToken(env.ACCESS_PASSPHRASE))) {
    return null; // valid session — proceed to normal routing
  }

  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) {
    return json({ error: 'Unauthorized' }, 401);
  }
  return htmlResponse(accessLoginPage(null), 401);
}

async function routeRequest(request, env, ctx) {
  const url = new URL(request.url);

  if (url.hostname === 'www.higglehaven.com') {
    url.hostname = 'higglehaven.com';
    return Response.redirect(url.toString(), 301);
  }

  // #3429: the fleet key (see worker/lib/fleet.js) passes the preview gate
  // for a Claude Code session. Checked first so a wrong key is counted, then
  // stripped from the request so nothing downstream can log or echo it.
  let fleetKey;
  try {
    fleetKey = await fleetKeyCheck(request, env);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message, ...(error.extra ?? {}) }, error.status);
    throw error;
  }
  request = withoutFleetKey(request);
  // #3429: fleet traffic gets its own IP-keyed rate-limit buckets.
  if (fleetKey.status === 'ok') request = asFleetTraffic(request);

  if (env.ACCESS_PASSPHRASE && fleetKey.status !== 'ok') {
    const gateResponse = await checkAccessGate(request, url, env);
    if (gateResponse) return gateResponse;
  }

  if (url.pathname === FLEET_LOGIN_PATH && request.method === 'POST') {
    try {
      return await handleFleetLogin(request, env, env.DB, url, fleetKey.kind);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message, ...(error.extra ?? {}) }, error.status);
      throw error;
    }
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: JSON_HEADERS });
  }

  // #2173: each handler below already catches its own requireAdmin
  // HttpError and renders an HTML sign-in page for it -- but requireAdmin's
  // underlying db.prepare(...).first() call can also throw a raw, non-
  // HttpError runtime/D1 error (a transient DB failure, a binding issue),
  // which each handler explicitly re-throws. Unlike every /api/ and
  // /uploads/ route below, nothing here was catching that escape, so it
  // propagated out of routeRequest entirely -- past withSecurityHeaders,
  // into a bare unhandled-exception response instead of this app's own
  // consistent JSON error shape. Same catch-all fallback the /api/ branch
  // already uses.
  if (url.pathname === '/admin/control-room') {
    return handleControlRoomAdminPage(request, env).catch((error) => {
      console.error(error);
      return json({ error: 'Internal server error' }, 500);
    });
  }

  if (url.pathname === '/admin/action-log') {
    return handleAdminActionLogPage(request, env).catch((error) => {
      console.error(error);
      return json({ error: 'Internal server error' }, 500);
    });
  }

  if (url.pathname === '/admin/dashboard') {
    return handleAdminDashboardPage(request, env).catch((error) => {
      console.error(error);
      return json({ error: 'Internal server error' }, 500);
    });
  }

  // #4983: the Terms and Privacy drafts, admin-only until the owner switches them on.
  const legalPage = await handleLegalPage(request, env, url);
  if (legalPage) return legalPage;

  if (url.pathname.startsWith('/api/')) {
    return handleApi(request, env, url, ctx).catch((error) => {
      // #5654: the free plan's daily allowance spent is one plain 503 that says when it opens again, on every route.
      if (isDailyLimitError(error)) { ctx?.waitUntil(reportDailyLimit(env)); return dailyLimitResponse(); }
      const httpError = error instanceof HttpError ? error : databaseHttpError(error);
      if (httpError) return json({ error: httpError.message, ...httpError.extra }, httpError.status);
      console.error(error);
      return json({ error: 'Internal server error', code: ERROR_CODES.INTERNAL_ERROR }, 500);
    });
  }

  // #4232: the admin pages' own static files are served only to an admin (or a look-only admin for the dashboard).
  const adminFileRefusal = await gateAdminStaticFile(request, env, url);
  if (adminFileRefusal) return adminFileRefusal;

  // Uploaded/imported model files live in R2, not the static ASSETS
  // bundle (which only has whatever shipped with the build) — served
  // from their own path prefix so they never collide with the built-in
  // models under /models/.
  if (url.pathname.startsWith('/uploads/')) {
    // #5150: sellers' models and pictures are the world's content, so the adult gate covers them too (same lookup, same
    // fail-closed answer). Files that ship with the build (everything else here) stay open: they are nobody's content and
    // the sign-in screens and the step itself need them.
    const gated = await adultGate(request, env.DB, ['uploads'], env);
    if (gated) return gated;
    return handleUploadedAsset(request, env).catch((error) => {
      if (isDailyLimitError(error)) { ctx?.waitUntil(reportDailyLimit(env)); return dailyLimitResponse(); }
      console.error(error);
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      return json({ error: 'Internal server error', code: ERROR_CODES.INTERNAL_ERROR }, 500);
    });
  }

  // #5143: the About page says what higglehaven keeps from a sale, in the wording the payment switch has in force.
  if (followsPaymentChoice(url.pathname)) return withNotFoundPage(request, env, await pageForPaymentChoice(request, env));

  return withNotFoundPage(request, env, await env.ASSETS.fetch(request));
}

export default {
  async fetch(request, env, ctx) {
    // #3464: opt-in only. A request that sends `x-server-timing: 1` is answered with how many D1
    // trips it made and how long they took (Server-Timing); no one else gets a new header.
    if (env.DB && request.headers.get('x-server-timing') === '1') {
      const timing = createD1Timing();
      const response = withSecurityHeaders(await routeRequest(request, { ...env, DB: timing.wrap(env.DB) }, ctx));
      if (response.status === 101) return response;
      const headers = new Headers(response.headers);
      headers.set('server-timing', timing.header());
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    return withSecurityHeaders(await routeRequest(request, env, ctx));
  },

  // Cloudflare Cron Trigger (wrangler.jsonc's triggers.crons) — the actual
  // mechanism keeping the world's greenbelt reserve stocked (see
  // autoGrowWorldIfNeeded's own comment for why this replaced a player-
  // triggered "Grow the world" button). No request, no session, nothing to
  // authenticate — this runs as the trusted server itself, on a schedule,
  // so requireAdmin/requireSessionBuilder never apply here. Failures are
  // logged, not thrown: there's no request to return an error to, and a
  // missed cycle just means the next scheduled run tries again.
  async scheduled(event, env, ctx) {
    if (!env.DB) return;
    // #2807 (sub-issue of #2804): maintainPrecomputeBuffer below must run
    // strictly *after* autoGrowWorldIfNeeded finishes, not as an
    // independent concurrent job like every other call in this handler --
    // on a fresh world, autoGrowWorldIfNeeded's own Phase 2 is what
    // decides whether the world starts via the one-time origin-centered
    // mosaic seed or a ring (generateAutoMosaicIfFreshWorld's own
    // comment). Firing both at once races them for that same
    // origin-centered space: if the buffer job's own ring generation
    // reaches it first, the mosaic seed's own overlap guard rejects it
    // and generateAutoMosaicIfFreshWorld silently (and permanently, since
    // that seed is a one-time operation) falls back to ring generation
    // instead. Chained in one promise so a failure in either still logs
    // on its own line, the same shape every other job's own bare
    // `.catch` here already uses.
    ctx.waitUntil(autoGrowWorldIfNeeded(env.DB).catch((error) => {
      console.error('autoGrowWorldIfNeeded failed', error);
    }).then(() => maintainPrecomputeBuffer(env.DB)).catch((error) => {
      console.error('maintainPrecomputeBuffer failed', error);
    }));
    ctx.waitUntil(autoAuctionInactiveLandlets(env.DB).catch((error) => {
      console.error('autoAuctionInactiveLandlets failed', error);
    }));
    // #783: runs independently of autoAuctionInactiveLandlets above (not
    // sequenced before/after it) — the two cover disjoint inactivity
    // windows (27-30 days vs. 30+), so neither needs the other to have
    // run first.
    ctx.waitUntil(warnInactiveLandletOwners(env.DB).catch((error) => {
      console.error('warnInactiveLandletOwners failed', error);
    }));
    // #770: without this, an auction that expires while nobody happens to
    // load GET /api/auctions (its own reactive sweep, kept below as a fast
    // path) never resolves — worst case for autoAuctionInactiveLandlets'
    // own $0 auctions above, started specifically on landlets whose owner
    // has been inactive 30+ days and so is unlikely to generate the "someone
    // views this auction" traffic lazy resolution depends on.
    ctx.waitUntil(resolveDueAuctions(env.DB).catch((error) => {
      console.error('resolveDueAuctions failed', error);
    }));
    ctx.waitUntil(pruneExpiredAuthState(env.DB).catch((error) => {
      console.error('pruneExpiredAuthState failed', error);
    }));
    // #3041: retention purge for NCMEC evidence older than the one-year
    // constant in ncmec-evidence.js (one admin_action_log row per report).
    ctx.waitUntil(purgeExpiredNcmecEvidence(env).catch((error) => {
      console.error('purgeExpiredNcmecEvidence failed', error);
    }));
    ctx.waitUntil(checkMigrationDrift(env).catch((error) => {
      console.error('checkMigrationDrift failed', error);
    }));
    // #1793: alert (log + one Control Room card) when a provider is configured
    // but its webhook secret is not.
    ctx.waitUntil(checkWebhookSecrets(env).catch((error) => {
      console.error('checkWebhookSecrets failed', error);
    }));
    // #4955: ask the voice relay whether it answers (at most every fifteen minutes; one row and an admin log line on a change).
    ctx.waitUntil(runVoiceRelayCheck(env).catch((error) => {
      console.error('runVoiceRelayCheck failed', error);
    }));
    // #848: without this, only a manually-triggered admin POST ever
    // reclaims unreferenced R2 uploads (most notably concept-image's own
    // guaranteed-unreferenced generated PNGs), so the shared
    // MAX_TOTAL_STORAGE_BYTES cap eventually fills from ordinary,
    // encouraged usage and starts 507ing every writer into the bucket.
    ctx.waitUntil(scheduledModelCleanup(env).catch((error) => {
      console.error('scheduledModelCleanup failed', error);
    }));
    // #1101 (sub-issue of #1095, multiplayer presence): without this, a
    // builder who stops reporting (closed the tab, lost connectivity)
    // leaves a permanent row in avatar_presence forever -- nothing else
    // ever deletes one.
    ctx.waitUntil(pruneStaleAvatarPresence(env.DB).catch((error) => {
      console.error('pruneStaleAvatarPresence failed', error);
    }));
    // #2779 (sub-issue of #2777): without this, a nearby-chat message sits
    // in nearby_chat_messages forever -- nothing else ever deletes one.
    ctx.waitUntil(pruneStaleNearbyChatMessages(env.DB).catch((error) => {
      console.error('pruneStaleNearbyChatMessages failed', error);
    }));
    // #4636: an order's address copy is cleared once it has no job left (paid out, refunded, or shipped long ago).
    ctx.waitUntil(clearSettledOrderAddresses(env.DB).catch((error) => {
      console.error('clearSettledOrderAddresses failed', error);
    }));
    // #4615: a basket whose payment succeeded but was never finished is finished; one nobody paid in a day is closed;
    // a seller's share that could not be transferred is sent once they can be paid.
    ctx.waitUntil(sweepBaskets(env).catch((error) => {
      console.error('sweepBaskets failed', error);
    }));
    // #5135: a tab left charging is resumed; a tab never expires for the shopper, so nothing here writes one off (nothing happens while tabs are off).
    ctx.waitUntil(sweepTabs(env).catch((error) => {
      console.error('sweepTabs failed', error);
    }));
    // #5140: a bank payment that has been "on its way" for hours with no word is looked up at Stripe, so a webhook that
    // never arrived cannot leave an order unmade or a failure untold. Nothing to do while no bank payment exists.
    ctx.waitUntil(sweepWaitingBankPayments(env).catch((error) => {
      console.error('sweepWaitingBankPayments failed', error);
    }));
    // #5141: a stock hold or early use that outlived its bank payment is ended, and a hold whose payment never ends is
    // given back after two weeks. Three indexed reads of empty tables while no bank payment exists.
    ctx.waitUntil(sweepBankPaymentLeftovers(env).catch((error) => {
      console.error('sweepBankPaymentLeftovers failed', error);
    }));
    // #5228: an unfinished payout account is re-read from Stripe, so its row follows Stripe even when a webhook never arrives.
    ctx.waitUntil(sweepStripeAccountStatus(env).catch((error) => {
      console.error('sweepStripeAccountStatus failed', error);
    }));
    // #5272: sales held for a seller whose payouts are now complete are paid (a Transfer that failed is tried again here). One indexed read when none.
    ctx.waitUntil(sweepHeldShares(env).catch((error) => {
      console.error('sweepHeldShares failed', error);
    }));
    // #5921: money taken from a seller when a dispute opened, and owed back to them since it was won, is sent again when the
    // first try was refused or the seller could not be paid then. One indexed read when none is waiting.
    ctx.waitUntil(sweepDisputePutBacks(env).catch((error) => {
      console.error('sweepDisputePutBacks failed', error);
    }));
    // #5921: what a seller owes for a lost dispute's fee is taken from their earlier Transfers, a few debts a run. One indexed read when none is open.
    ctx.waitUntil(sweepSellerDebts(env).catch((error) => {
      console.error('sweepSellerDebts failed', error);
    }));
    // #5910: sellers on a manual payout schedule are paid out once their balance reaches the break-even floor (daily cron only; nothing
    // happens while SELLER_PAYOUT_SCHEDULE_ENABLED is off).
    if (event.cron === DB_BACKUP_CRON_EXPRESSION) {
      ctx.waitUntil(sweepSellerPayouts(env).catch((error) => {
        console.error('sweepSellerPayouts failed', error);
      }));
    }
    // #5272: reminders to a seller with sales held for them (off with the held-sales switch).
    ctx.waitUntil(sweepHeldReminders(env).catch((error) => {
      console.error('sweepHeldReminders failed', error);
    }));
    // #3447: assistant conversations are kept no longer than nearby chat.
    ctx.waitUntil(pruneStaleAssistantChat(env.DB).catch((error) => {
      console.error('pruneStaleAssistantChat failed', error);
    }));
    // #2817 (sub-issue of #2780, itself sub-issue of #2777): without this,
    // a voice signaling message sits in voice_signaling_messages forever --
    // nothing else ever deletes one.
    ctx.waitUntil(pruneStaleVoiceSignalingMessages(env.DB).catch((error) => {
      console.error('pruneStaleVoiceSignalingMessages failed', error);
    }));
    // #3120: without this, a friend voice channel member who closed the tab
    // stays in friend_voice_channel_members forever.
    ctx.waitUntil(pruneStaleFriendVoiceChannelMembers(env.DB).catch((error) => {
      console.error('pruneStaleFriendVoiceChannelMembers failed', error);
    }));
    // #1619: without this, a video-to-3D job stuck in 'processing' (no
    // webhook ever arrived, polling stopped once the frontend gave up)
    // sits there forever with no automatic timeout/expiry.
    ctx.waitUntil(sweepAvatarGenerationJobs(env, env.DB).catch((error) => {
      console.error('sweepAvatarGenerationJobs failed', error);
    }));
    ctx.waitUntil(expireStaleVideoGenerationJobs(env.DB).catch((error) => {
      console.error('expireStaleVideoGenerationJobs failed', error);
    }));
    // #2033 (sub-issue of #1201): without this, an unreversed admin
    // suspension's own grace_period_ends_at passing silently does nothing
    // -- nothing else ever acts on it.
    ctx.waitUntil(escalateExpiredSuspensions(env.DB, env).catch((error) => {
      console.error('escalateExpiredSuspensions failed', error);
    }));
    // #1109: without this, an escrowed commission (a sale capped by the
    // velocity-limit mechanism) sits held forever -- nothing else ever
    // releases or revokes one.
    ctx.waitUntil(releaseDueCommissionHolds(env.DB).catch((error) => {
      console.error('releaseDueCommissionHolds failed', error);
    }));
    // #4650: the evidence for an open card dispute is sent to Stripe once, from the order's own record, before it is due.
    if (stripeConfigured(env)) {
      ctx.waitUntil(submitDueDisputeEvidence(env, env.DB, { stripeRequest }).catch((error) => {
        console.error('submitDueDisputeEvidence failed', error);
      }));
    }
    // #1994: without this, no credit orb ever spawns at all -- this is
    // the only mechanism that creates one.
    // #4076: an orb hands out a free video-to-model credit, so none spawns while the provider is not connected
    // (a credit nobody can use would be a prize that cannot be spent). Orbs already in the world stay.
    if (tripoConfigured(env)) {
      ctx.waitUntil(spawnCreditOrbIfDue(env.DB).catch((error) => {
        console.error('spawnCreditOrbIfDue failed', error);
      }));
    }
    // #1135: only on the once-daily cron (see wrangler.jsonc's own comment
    // on DB_BACKUP_CRON_EXPRESSION) -- a full-table dump has no reason to
    // run on every */10 tick the other jobs above share.
    if (event.cron === DB_BACKUP_CRON_EXPRESSION) {
      ctx.waitUntil(backupDatabaseToR2(env).catch((error) => {
        console.error('backupDatabaseToR2 failed', error);
      }));
      // #3203: once a day is plenty for "someone changed production's schema
      // by hand", and the check reads a few thousand schema rows.
      ctx.waitUntil(checkSchemaDrift(env, { expected: schemaSnapshot, sendEmail }).catch((error) => {
        console.error('checkSchemaDrift failed', error);
      }));
      // #5745: once a day, tell the operator when sales into another state near its sales tax threshold. Changes nothing a buyer is charged.
      ctx.waitUntil(checkStateSalesTaxThresholds(env).catch((error) => {
        console.error('checkStateSalesTaxThresholds failed', error);
      }));
      // #5098 slice 4: the weekly payout to the company bank. A no-op unless AUTO_PAYOUTS_ENABLED is "true" (the owner's switch, off).
      ctx.waitUntil(runAutomaticPayout(env).catch((error) => {
        console.error('runAutomaticPayout failed', error);
      }));
    }
  },
};

// #499 (follow-up to #488): #488 was a real 4-day production outage where
// `wrangler d1 migrations apply --remote` silently failed partway through a
// batch and nothing noticed until an owner bug report. scripts/check-
// migration-drift.mjs (#492) only catches this at deploy time, i.e. only if
// someone actually runs `db:migrate:remote` — if nothing gets deployed for a
// while, drift is invisible until the next one does. This runs on every
// cron tick instead (wrangler.jsonc's */10 * * * * trigger), independent of
// deploys, by comparing a live read of d1_migrations against
// migrations-manifest.json — a list of migrations/*.sql filenames baked
// into the Worker bundle at build time (see generate-migrations-
// manifest.mjs; the Worker's scheduled() has no filesystem access to read
// migrations/ directly). computeMissingMigrations is exported standalone so
// the comparison logic itself has direct unit-test coverage without needing
// a real D1 instance.
export function computeMissingMigrations(appliedNames, manifest) {
  const applied = new Set(appliedNames);
  return manifest.filter((name) => !applied.has(name));
}

// Exported alongside computeMissingMigrations (#561): this is the actual
// function scheduled() invokes every 10 minutes in production — the pure
// diffing helper it delegates to had direct test coverage already, but this
// itself (the D1 query, the manifest import wiring, the alert-email branch)
// didn't, so a regression here could silently stop the drift check from
// ever working again with no test catching it — exactly the "invisible
// until an owner bug report" failure mode #488/#499 exist to prevent.
export async function checkMigrationDrift(env) {
  if (!env.DB) return;
  let appliedNames;
  try {
    const { results } = await env.DB.prepare('SELECT name FROM d1_migrations').all();
    appliedNames = results.map((row) => row.name);
  } catch (error) {
    console.error('checkMigrationDrift: failed to read d1_migrations', error);
    return;
  }

  const missing = computeMissingMigrations(appliedNames, migrationsManifest);
  if (missing.length === 0) {
    // #1452: re-arm the dedup guard below the moment drift resolves, the
    // same way inactivity_warning_sent_at (migrations/0109) is cleared the
    // moment a builder is active again — so the *next* drift episode
    // alerts fresh rather than staying permanently silenced by this run's
    // stale row.
    await env.DB.prepare(
      `UPDATE migration_drift_alert_state SET alerted_at = NULL WHERE id = 1 AND alerted_at IS NOT NULL`,
    ).run();
    return;
  }

  const message = `Production D1 is missing ${missing.length} migration(s) present in migrations/: `
    + `${missing.join(', ')}. Run "npm run db:migrate:remote" to apply them (see issue #488).`;
  console.error(`MIGRATION DRIFT DETECTED: ${message}`);

  // OPS_ALERT_EMAIL is an optional Worker secret (same dev-mode-friendly
  // pattern as RESEND_API_KEY itself) — with neither configured this still
  // surfaces loudly in `wrangler tail`/dashboard logs via the console.error
  // above, it just won't also land in anyone's inbox.
  if (env.OPS_ALERT_EMAIL) {
    // #1452: migration_drift_alert_state (migrations/0115) is this block's
    // own idempotency guard, same shape as warnInactiveLandletOwners' own
    // inactivity_warning_sent_at — without it, this cron (scheduled()
    // fires every */10 minutes) would re-send the identical alert email
    // 144+ times/day for as long as the drift goes unfixed, rather than
    // once per drift episode. The console.error above is deliberately
    // left outside this guard: repeating to the logs on every tick is
    // the whole point of a log-based monitor, only the inbox spam is the
    // problem this closes.
    const claimed = await env.DB.prepare(
      `UPDATE migration_drift_alert_state SET alerted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = 1 AND alerted_at IS NULL`,
    ).run();
    if (claimed.meta.changes > 0) {
      // sendEmail (#1283) never rejects — it swallows its own fetch/HTTP
      // failures and resolves to false instead — so checking its return
      // value, not a .catch(), is what actually detects a failed send here.
      const sent = await sendEmail(env, {
        to: env.OPS_ALERT_EMAIL,
        subject: 'higglehaven: production D1 migration drift detected',
        text: message,
        html: `<p>${message}</p>`,
      });
      // #1688: the claim above committed independently of whether the send
      // actually succeeds — without re-arming it on a genuine failure, one
      // transient Resend hiccup would permanently silence every alert for
      // the rest of this drift episode (potentially multi-day, per #488's
      // own history), since the only other re-arm path is the drift
      // resolving. Same self-correcting idiom as that resolved-drift
      // branch above, just applied to this failure path too. Gated on
      // env.RESEND_API_KEY so a deliberately-unconfigured key (the same
      // dev-mode-friendly fallback sendEmail itself documents) isn't
      // treated as a retryable failure — that would just recreate #1452's
      // every-10-minutes spam, since an absent key never resolves itself.
      if (!sent && env.RESEND_API_KEY) {
        await env.DB.prepare(
          `UPDATE migration_drift_alert_state SET alerted_at = NULL WHERE id = 1`,
        ).run();
      }
    }
  }
}

async function handleApi(request, env, url, ctx) {
  if (!env.DB) {
    return json({ error: 'D1 binding DB is not configured' }, 500);
  }

  const route = routePath(url.pathname);

  if (request.method === 'GET' && route.length === 1 && route[0] === 'health') {
    return json({ ok: true, service: 'higglehaven-api' });
  }

  // #1360: browsers POST CSP violation reports here (report-uri in the
  // policy). Log-only; see worker/lib/csp.js.
  if (request.method === 'POST' && route.length === 1 && route[0] === 'csp-report') {
    return handleCspReport(request);
  }

  if (route[0] === 'auth') {
    return handleAuth(request, env, env.DB, route, url, ctx);
  }

  // #5150 (leaf 4): the adult gate. Every route from here on is closed to a signed-in session that has not cleared the
  // card-or-ID step (default deny, a short allow-list in worker/lib/adult-gate.js), so the API refuses what the screens
  // already keep out.
  const gated = await adultGate(request, env.DB, route, env);
  if (gated) return gated;

  if (route[0] === 'builders') {
    return handleBuilders(request, env, env.DB, route, url);
  }

  if (route[0] === 'sellers') {
    return handleSellers(request, env, env.DB, route, url);
  }

  if (route[0] === 'tax') {
    return handleTax(request, env, env.DB, route, url);
  }

  if (route[0] === 'notifications') {
    return handleNotifications(request, env.DB, route, url);
  }

  if (route[0] === 'presence') {
    return handlePresence(request, env.DB, route, url);
  }

  if (route[0] === 'assistant') {
    return handleAssistant(request, env.DB, route);
  }

  if (route[0] === 'friendships') {
    return handleFriendships(request, env.DB, route, url);
  }

  if (route[0] === 'direct-messages') {
    return handleDirectMessages(request, env.DB, route, url);
  }
  // #5600 (#5596): the thread of an order between its buyer and its seller.
  if (route[0] === 'order-threads') {
    return handleOrderThreads(request, env.DB, route, url);
  }

  // #3140 (sub-issue 1/2 of #3124): durable, silent blocks keyed on user_id.
  if (route[0] === 'blocks') {
    return handleBlocks(request, env.DB, route);
  }

  // #4598 (Shipping 1/8, part of #4394): a person's own addresses.
  if (route[0] === 'addresses') {
    return handleAddresses(request, env.DB, route);
  }
  // #4602: where "ships to me" is judged from, and the dim switch.
  if (route[0] === 'shipping-destination' && route.length === 1) {
    return handleShippingDestination(request, env.DB);
  }

  // #4664: whether a basket can be paid for yet, read by the client before it draws Add to basket or the Basket petal.
  if (route[0] === 'basket-config' && route.length === 1 && request.method === 'GET') {
    return handleBasketConfig(env);
  }

  // #4983: whether the Terms and Privacy pages may be linked to yet.
  if (route[0] === 'legal-config' && route.length === 1 && request.method === 'GET') {
    return handleLegalConfig(env);
  }

  // #5142: what a seller receives from one sale at a price, for the line under a price field (nothing while the payment switch is off).
  if (route[0] === 'seller-receives' && route.length === 1 && request.method === 'GET') {
    return handleSellerReceives(env, url);
  }

  // #5142: how much of the signed-in seller's stock is held for bank payments on their way, so the card can say why it is lower.
  if (route[0] === 'seller-stock-holds' && route.length === 1 && request.method === 'GET') {
    return handleSellerStockHolds(request, env);
  }

  // #4603 (slice 5): whether a stored shipping cost can be charged yet, read by the client before it draws a seller's cost fields.
  if (route[0] === 'shipping-config' && route.length === 1 && request.method === 'GET') {
    return handleShippingConfig(env);
  }

  // #4611 (Basket 1/7, part of #4604): the lines of a person's own basket.
  // #4613 (Basket 3/7): the read-only quote of that basket, before the lines routes so `quote` is never an instance id.
  if (route[0] === 'basket' && route[1] === 'quote' && route.length === 2 && request.method === 'GET') {
    return handleBasketQuote(request, env);
  }
  if (route[0] === 'basket' && route[1] === 'checkout' && route.length === 2 && request.method === 'POST') {
    return handleBasketCheckout(request, env); // #4614, behind BASKET_CHECKOUT_ENABLED
  }
  if (route[0] === 'basket' && route[1] === 'checkout' && route[2] === 'cancel' && route.length === 3 && request.method === 'POST') {
    return handleBasketCheckoutCancel(request, env); // #5135: the sheet of a cart payment that carries the tab was closed
  }
  if (route[0] === 'basket' && route[1] === 'pay-ways' && route.length === 2 && request.method === 'POST') {
    return handleBasketPayWays(request, env); // #5140, behind PAYMENT_CHOICE_ENABLED (and cart checkout)
  }
  if (route[0] === 'basket') {
    return handleBasket(request, env.DB, route, env);
  }

  // #2779 (sub-issue of #2777): proximity text chat.
  if (route[0] === 'nearby-chat') {
    return handleNearbyChat(request, env.DB, route, url);
  }

  // #3447 (part of #3444): a shopper asking an assistant a question, and the
  // assistant's own inbox (worker/lib/assistant-chat.js).
  if (route[0] === 'assistant-chat') {
    return handleAssistantChat(request, env.DB, route, url);
  }
  if (route[0] === 'assistant-inbox') {
    return handleAssistantInbox(request, env.DB, route);
  }

  // #2817 (sub-issue of #2780, itself sub-issue of #2777): proximity
  // voice chat's WebRTC signaling relay, plus #2818's own ICE-server-config
  // endpoint (needs env directly for the TURN secret, not just env.DB).
  if (route[0] === 'voice') {
    return handleVoiceSignal(request, env.DB, route, url, env);
  }

  if (route[0] === 'purchases') {
    return handlePurchases(request, env, route, url);
  }

  if (route[0] === 'self-dealing-flags') {
    return handleSelfDealingFlags(request, env.DB, route);
  }

  if (route[0] === 'bundles') {
    return handleBundles(request, env.DB, route, url);
  }

  if (route[0] === 'auctions') {
    return handleAuctions(request, env.DB, route, url);
  }

  if (route[0] === 'saved-layouts') {
    return handleSavedLayouts(request, env.DB, route);
  }

  if (route[0] === 'catalog') {
    return handleCatalog(request, env.DB, route, url, env.MODELS, env);
  }

  // #5135: the saved card for a tab (off unless TAB_PURCHASES_ENABLED).
  if (route[0] === 'tab') {
    return handleTab(request, env, env.DB, route);
  }

  if (route[0] === 'landlets') {
    return handleLandlets(request, env.DB, route, url, env);
  }

  // #3417: compact far-view placements by world tile (public read, edge-cached).
  if (route[0] === 'far-placements') {
    return handleFarPlacements(request, env.DB, url, env);
  }

  if (route[0] === 'land-candidates') {
    return handleLandCandidates(request, env.DB, route, url);
  }

  if (route[0] === 'land-candidate-rings') {
    return handleLandCandidateRings(request, env.DB, route, url);
  }

  if (route[0] === 'world') {
    return handleWorld(request, env.DB, route);
  }

  if (route[0] === 'instances') {
    return handleInstances(request, env, route, url);
  }

  if (route[0] === 'models' && route.length === 1) {
    if (request.method === 'POST') return handleModelUpload(request, env);
    if (request.method === 'GET') return handleModelListing(request, env, url);
  }
  if (request.method === 'GET' && route[0] === 'models' && route.length === 2 && route[1] === 'storage') {
    return handleModelStorage(request, env);
  }
  if (request.method === 'POST' && route[0] === 'models' && route.length === 2 && route[1] === 'cleanup') {
    return handleModelCleanup(request, env);
  }

  if (route[0] === 'feedback') {
    return handleFeedback(request, env, env.DB, route);
  }

  if (request.method === 'POST' && route[0] === 'video-generation-jobs' && route.length === 1) {
    return handleVideoGenerationJobCreate(request, env, env.DB);
  }
  if (request.method === 'GET' && route[0] === 'video-generation-jobs' && route.length === 2) {
    return handleVideoGenerationJobStatus(request, env, env.DB, route[1]);
  }
  // #5758: an avatar from a finished model: the skeleton steps (worker/lib/avatar-generation.js).
  if (request.method === 'POST' && route[0] === 'avatar-generation-jobs' && route.length === 1) {
    return handleAvatarGenerationJobCreate(request, env, env.DB);
  }
  if (request.method === 'GET' && route[0] === 'avatar-generation-jobs' && route.length === 2) {
    return handleAvatarGenerationJobStatus(request, env, env.DB, route[1]);
  }
  // #5398: the steps of a model attempt that only the browser knows (named steps, no free text), for the admin attempts list.
  if (route[0] === 'video-attempt-events' && route.length === 1) {
    return handleVideoAttemptEvent(request, env, env.DB);
  }

  // #4198: a read-only list of the items standing off their own lándlet's outline (admin only).
  if (request.method === 'GET' && route.length === 1 && route[0] === 'admin-items-outside-landlets') {
    return handleAdminItemsOutsideLandlets(request, env.DB);
  }

  // #4122: the admin dashboard's Video-to-3D jobs panel (why a finished model was not kept; a free re-check).
  if (route[0] === 'admin-video-jobs') {
    return handleAdminVideoJobs(request, env, env.DB, route);
  }

  // #4955: the admin dashboard's one line about the voice relay (answering, or not answering since).
  if (route[0] === 'admin-voice-relay' && route.length === 1) {
    return handleAdminVoiceRelay(request, env, env.DB);
  }

  if (route[0] === 'credit-orbs') {
    return handleCreditOrbs(request, env.DB, route, url);
  }

  if (route[0] === 'control-room') {
    return handleControlRoom(request, env, route, url);
  }

  if (route[0] === 'tax-education') {
    return handleTaxEducation(request, env, env.DB, route, url);
  }

  if (request.method === 'GET' && route.length === 1 && route[0] === 'admin-action-log') {
    return handleAdminActionLogList(request, env.DB, url);
  }

  // #3040: admin-initiated, insert-only NCMEC report records.
  if (route[0] === 'ncmec-reports') {
    return handleNcmecReports(request, env, route, url);
  }

  // #4376: Refund buyers, on an approved counterfeit flag.
  if (route.length === 3 && route[0] === 'product-flags' && route[2] === 'refund-buyers') {
    return handleCounterfeitRefundBuyers(request, env, route);
  }

  // #4823: Refund open orders, on a suspended seller (the same shape as Refund buyers just above).
  if (route.length === 2 && route[0] === 'suspensions' && route[1] === 'refund-open-orders') {
    return handleSuspendedSellerRefundList(request, env);
  }
  if (route.length === 3 && route[0] === 'suspensions' && route[2] === 'refund-open-orders') {
    return handleSuspendedSellerRefunds(request, env, route);
  }

  // #5098 slice 2: Pay out to the company bank, on the owner's own tap.
  if (route.length === 1 && route[0] === 'payouts') {
    return handlePlatformPayouts(request, env);
  }

  if (request.method === 'GET' && route.length === 1 && route[0] === 'product-flags') {
    return handleProductFlagsList(request, env.DB, url);
  }

  return json({ error: 'Not found' }, 404);
}


// #1713: video-generation frame uploads (handleVideoGenerationJobCreate)
// only checked the multipart part's own claimed Content-Type — same gap
// #823 already closed for thumbnail uploads via decodeThumbnailDataUrl's
// PNG_SIGNATURE check, just never applied to this sibling upload path (and
// this one accepts JPEG/WebP too, not just PNG).
// Exported for worker/lib/video-generation.js (#2541) -- handleVideoGenerationJobCreate
// needs this same magic-byte check on each uploaded view image.
export function hasValidImageSignature(bytes, mimeType) {
  const view = new Uint8Array(bytes);
  const matches = (signature, offset = 0) => view.length >= offset + signature.length
    && signature.every((byte, i) => view[offset + i] === byte);
  if (mimeType === 'image/png') return matches(PNG_SIGNATURE);
  if (mimeType === 'image/jpeg') return matches(JPEG_SIGNATURE);
  if (mimeType === 'image/webp') return matches(WEBP_RIFF_SIGNATURE) && matches(WEBP_FORMAT_SIGNATURE, 8);
  return false;
}


// Exported for worker/lib/reputation.js (#2532) -- its own moved
// handleProductReviews needs this same row formatter (also still used
// directly here by handleExportData's own GDPR export).
export function reviewFromRow(row) {
  return {
    reviewId: row.review_id,
    templateId: row.template_id,
    // #3142: current username when the query resolved it (current_author_label),
    // else the name as it was when this was written. GDPR export rows are
    // plain SELECT *, so they keep the stored name.
    authorLabel: row.current_author_label ?? row.author_label,
    rating: row.rating,
    text: row.text,
    // #1113: the real purchase this review is tied to. Null for a review
    // created before this column existed.
    purchaseId: row.purchase_id,
    // #1975: the session user_id this review was actually written under —
    // lets the frontend show its own edit/delete controls on a review the
    // viewer wrote. Null for a review created before this column existed.
    userId: row.user_id,
    createdAt: row.created_at,
  };
}



// Exported for worker/lib/social.js (#2537) -- handlePresence's own POST
// branch needs this same existence check for a client-supplied landletId,
// but requireLandlet itself can't move there: it's land/catalog domain,
// shared well beyond presence (20+ call sites across landlet/auction/
// instance handlers still in this file).
export async function requireLandlet(db, landletId) {
  const row = await db.prepare('SELECT * FROM landlets WHERE landlet_id = ?').bind(landletId).first();
  if (!row) throw new HttpError('Lándlet not found', 404, { code: ERROR_CODES.LANDLET_NOT_FOUND });
  return row;
}

// Instances (below) have no builderId field of their own to spoof or check —
// their only identity is which landlet they sit on — so every mutation there
// resolves ownership through this instead of assertOwner directly.
export async function requireOwnedLandlet(db, landletId, builderId) {
  const landlet = await requireLandlet(db, landletId);
  assertOwner(landlet.owner_builder_id, builderId, 'Not your lándlet');
  return landlet;
}

// Batched sibling to requireOwnedLandlet, for the /instances/batch endpoints
// below where a single request can touch many distinct landlets — checks
// every id with one IN (...) query instead of one round trip per landlet
// (mirrors the assertReferencesExist idiom used elsewhere in this file).
//
// #2233: this used to bind the full uniqueIds array in a single unchunked
// IN (...) query. PUT/POST /instances/batch's own landletIdsToCheck is the
// *union* of each instance's new landletId and (for an already-placed
// instance) its old one -- up to 100 of each, so a bulk move of 100
// instances each to a distinct new landlet can reach 200 unique ids here,
// well past D1's 100-bound-parameter cap, despite the batch's own 100-item
// cap never being exceeded. Chunked the same way getInstancesById was
// fixed for the identical bug class in #2216.
export async function requireOwnedLandlets(db, landletIds, builderId) {
  const uniqueIds = [...new Set(landletIds)];
  const byId = new Map();
  for (let i = 0; i < uniqueIds.length; i += D1_MAX_BOUND_PARAMETERS) {
    const chunk = uniqueIds.slice(i, i + D1_MAX_BOUND_PARAMETERS);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db.prepare(
      `SELECT landlet_id, owner_builder_id FROM landlets WHERE landlet_id IN (${placeholders})`,
    ).bind(...chunk).all();
    for (const row of results) byId.set(row.landlet_id, row);
  }
  for (const landletId of uniqueIds) {
    const landlet = byId.get(landletId);
    if (!landlet) throw new HttpError('Lándlet not found', 404, { code: ERROR_CODES.LANDLET_NOT_FOUND });
    assertOwner(landlet.owner_builder_id, builderId, 'Not your lándlet');
  }
}

export async function getVersion(db, landletId, versionId) {
  const row = await db.prepare(`
    SELECT v.*, COUNT(i.source_instance_id) AS instance_count
    FROM landlet_versions v
    LEFT JOIN version_instances i ON i.version_id = v.version_id
    WHERE v.landlet_id = ? AND v.version_id = ?
    GROUP BY v.version_id
  `).bind(landletId, versionId).first();
  return row ? versionFromRow(row) : null;
}

// Found via backlog audit (#362): unlike every other public, repeatable
// mutation in this file (signup, password-reset, model-upload, sign-post,
// purchase — see #337), the three unauthenticated identity/catalog
// creation paths below (builders, sellers below, catalog further down)
// had no checkRateLimit call at all, and their free-text fields went
// through plain stringValue with no length cap (now labelValue's, same
// fix #337 applied to authorLabel/buyerLabel) — an anonymous caller could
// spam either endpoint with arbitrarily large rows at an unlimited rate.
const BUILDER_CREATE_RATE_LIMIT_MAX = 20;
// #864: the rename (PUT/PATCH) paths for both of these had no
// checkRateLimit call at all -- the only two authenticated writes in this
// file missing one, unlike every comparable authenticated mutation
// (friend requests, bundles, calendar events, saved layouts, ...).
const BUILDER_RENAME_RATE_LIMIT_MAX = 20;
// #2302: #864's own audit covered the rename paths above but missed each
// resource's own DELETE sibling -- a real, heavy, multi-statement batch
// write (releases every owned landlet, deletes placed instances/version
// history, or checks unpaid purchases), left with no cap at all.
const BUILDER_DELETE_RATE_LIMIT_MAX = 20;

// #1844: all three GET branches below (ids=, label=, and the plain
// paginated list) call recomputeLandCapsBatch, which runs three full-table
// GROUP BY aggregate scans plus a batch of UPDATEs -- unscoped to the
// requested page/batch, so an unauthenticated caller hitting any of them
// repeatedly forces unbounded real work. Same shape and same fix as
// AUCTION_LIST_RATE_LIMIT_MAX's own comment describes for GET /api/auctions
// (#1790/#1791) -- a generous bucket sized for real interactive browsing,
// not the tight budget a rare authenticated write gets.
const BUILDER_LIST_RATE_LIMIT_MAX = 200;

// #1148: factored out of DELETE /api/builders/:id (below) so the exact same
// atomic, real-money-aware guards can be reused unchanged by
// cascadeDeleteAccount (real account deletion) -- a gap fixed on one side
// can never silently drift from the other again, the same "sibling-endpoint
// inconsistency" class this codebase has hit (and fixed) repeatedly
// elsewhere. Builds the statement array without running it, so a caller
// combining this with other tables' own statements (cascadeDeleteAccount)
// can still execute everything in one atomic db.batch().
async function builderDeletionStatements(db, builderId) {
  const builder = await db.prepare(
    'SELECT stripe_account_id, stripe_onboarding_status FROM builders WHERE builder_id = ?',
  ).bind(builderId).first();
  const ownedLandletsSql = `
    SELECT landlet_id FROM landlets WHERE owner_builder_id = ? AND status = 'claimed'
  `;
  // #263/#279 guard the leading-bidder and with-bids-selling cases below,
  // but doing so as separate SELECTs checked *before* this batch (as an
  // earlier version of this handler did) leaves a window where a bid
  // placed in between could slip through uncaught — found via backlog
  // audit. Folded into the DELETE's own WHERE clause instead (the same
  // atomic conditional-write pattern used elsewhere in this file, e.g.
  // handlePurchaseRefund/the #270 calendar-trigger fix), and every other
  // statement in this same D1 batch (one atomic transaction) is gated on
  // this builder row having actually been removed by it — so if either
  // guard blocks the delete, none of the land-release side effects below
  // take hold either, exactly as if the whole request had been rejected
  // up front instead of partially applied.
  //
  // A second race, found via a later backlog audit: resolveAuction's own
  // "active" -> "ended" status flip commits as its own separate .run()
  // call, before the batch that actually transfers the landlet/credits
  // the seller/notifies both sides runs. `a.status = 'active'` alone
  // stops blocking the instant that flip lands, even though the payout
  // for that exact auction hasn't happened yet — so a self-delete by
  // either side landing in that gap used to slip through, then made
  // resolveAuction's own payout batch fail outright (its notification
  // insert has a NOT NULL FK to builders) and roll back in its entirety,
  // permanently stranding the auction at status='ended' with no payout
  // and no way to ever re-resolve it (nothing re-triggers a resolve on
  // an already-'ended' row). Closed without a new column: while a
  // winning payout is genuinely still pending, the landlet's current
  // owner hasn't been updated to reflect it yet either — the bidder's
  // side stays owned by whoever had it before (not yet the bidder), and
  // the seller's side is still owned by the seller (not yet released) —
  // so checking that directly, alongside the existing 'active' checks,
  // reuses signal the payout batch itself will flip the moment it
  // actually lands, closing the window exactly when the real transfer
  // completes rather than on an arbitrary timer.
  const builderGone = 'NOT EXISTS (SELECT 1 FROM builders WHERE builder_id = ?)';
  const statements = [
    db.prepare(`
      DELETE FROM builders
      WHERE builder_id = ?
        AND NOT EXISTS (
          SELECT 1 FROM auctions a
          JOIN auction_bids b ON b.auction_id = a.auction_id
          WHERE a.status = 'active' AND b.bidder_builder_id = ?
            AND b.amount_cents = (SELECT MAX(amount_cents) FROM auction_bids WHERE auction_id = a.auction_id)
        )
        AND NOT EXISTS (
          SELECT 1 FROM auctions a
          JOIN auction_bids b ON b.auction_id = a.auction_id
          JOIN landlets l ON l.landlet_id = a.landlet_id
          WHERE a.status = 'ended' AND a.winning_bid_id = b.bid_id AND b.bidder_builder_id = ?
            AND l.owner_builder_id != ?
        )
        AND NOT EXISTS (
          SELECT 1 FROM auctions a
          WHERE a.seller_builder_id = ? AND a.status = 'active'
            AND EXISTS (SELECT 1 FROM auction_bids b WHERE b.auction_id = a.auction_id)
        )
        AND NOT EXISTS (
          SELECT 1 FROM auctions a
          JOIN landlets l ON l.landlet_id = a.landlet_id
          WHERE a.seller_builder_id = ? AND a.status = 'ended' AND a.winning_bid_id IS NOT NULL
            AND l.owner_builder_id = ?
        )
        -- #852: handleBuilderRedeem inserts this claim row before either
        -- Stripe call, with stripe_payout_id only ever set once the
        -- payout has actually succeeded (same idiom as purchases'
        -- paid_out_at/stripe_payout_id pair above) — so a still-NULL
        -- payout id means a redemption is genuinely mid-flight right now,
        -- not just claimed-and-forgotten.
        AND NOT EXISTS (
          SELECT 1 FROM higgles_redemptions WHERE builder_id = ? AND stripe_payout_id IS NULL
        )
        -- #1702: same "real, in-flight, billed external operation" shape
        -- as the higgles_redemptions guard just above, just for a video-
        -- to-3D generation job (migrations/0119) instead of a payout --
        -- status = 'processing' means Tripo is still working (and still
        -- billing) on this job right now. video_generation_jobs.builder_id
        -- is ON DELETE CASCADE (migrations/0121, #1645), so without this
        -- guard the job row -- and the only record of a real, already-
        -- paid-for generation -- would simply vanish out from under the
        -- in-flight request, with the eventual webhook finding nothing
        -- to apply its result to and silently no-opping.
        --
        -- #1899: #1890/PR #1891 narrowed this to status = 'processing' on
        -- the premise that a still-'pending' row is never billed yet --
        -- false. handleVideoGenerationJobCreate calls Tripo's real,
        -- billed generation/multiview-to-model endpoint *while the row is
        -- still 'pending'*, only flipping to 'processing' after that call
        -- already succeeded. Narrowing this guard let a concurrent self-
        -- delete cascade away a 'pending' row mid-flight, so the request's
        -- own later UPDATE (status -> 'processing') would silently match
        -- zero rows and the real Tripo task would go permanently
        -- untracked -- exactly the data loss #1702 added this guard to
        -- prevent. Reverted back to the broader processed_at IS NULL.
        AND NOT EXISTS (
          SELECT 1 FROM video_generation_jobs WHERE builder_id = ? AND processed_at IS NULL
        )
    `).bind(builderId, builderId, builderId, builderId, builderId, builderId, builderId, builderId, builderId),
    // #879: each of these is scoped by ${ownedLandletsSql}/its own live
    // WHERE, not a landlet-id list computed before this batch started —
    // see the comment above ownedLandletsSql's definition for why that
    // matters. The three DELETEs run before the UPDATE below clears
    // owner_builder_id, so every one of them still sees the same,
    // consistent "currently claimed by this builder" set.
    db.prepare(`DELETE FROM placed_instances WHERE ${builderGone} AND landlet_id IN (${ownedLandletsSql})`).bind(builderId, builderId),
    db.prepare(`DELETE FROM landlet_versions WHERE ${builderGone} AND landlet_id IN (${ownedLandletsSql})`).bind(builderId, builderId),
    db.prepare(`DELETE FROM landlet_levels WHERE ${builderGone} AND landlet_id IN (${ownedLandletsSql})`).bind(builderId, builderId),
    // #2508: sold_out_markers is scoped to a builder's own land the same
    // way as the three deletes just above (its own migration's comment:
    // "a marker's only purpose is showing a builder something about their
    // own land"), but was never added to this release-to-greenbelt cleanup
    // when #2068 introduced it -- left a new claimant seeing the previous
    // owner's stale "removed, sold out" markers.
    db.prepare(`DELETE FROM sold_out_markers WHERE ${builderGone} AND landlet_id IN (${ownedLandletsSql})`).bind(builderId, builderId),
    // #1704: still-active auctions of this builder's own are explicitly
    // cleaned up here now that seller_builder_id no longer cascades
    // (migrations/0124) -- the #279 guard above already guarantees any
    // such auction has zero bids, so there's nothing to protect and
    // nothing left pointing at it worth keeping around (unlike an ended
    // auction, which may have real, resolved bid history and is
    // deliberately left alone below).
    db.prepare(`DELETE FROM auctions WHERE seller_builder_id = ? AND status = 'active' AND ${builderGone}`).bind(builderId, builderId),
    // RETURNING landlet_id: the response below used to report a
    // precomputed id list — #879's fix means there's no such list to
    // report anymore, since what actually gets released is only known
    // once this statement runs. Reading it straight from this UPDATE's
    // own result is simpler than a follow-up query, and can't itself go
    // stale the way a separate SELECT after the batch would.
    db.prepare(`
      UPDATE landlets
      SET status = 'greenbelt', owner_builder_id = NULL, active_version_id = NULL,
          claimable_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE owner_builder_id = ? AND status = 'claimed' AND ${builderGone}
      RETURNING landlet_id
    `).bind(builderId, builderId),
  ];
  // #2246: captured before the conditional retained_stripe_accounts push
  // below -- batchResults[batchResults.length - 1] used to be read after
  // that push, so whenever this builder had a stripe_account_id set, the
  // INSERT's own (RETURNING-less, always-empty) result silently became
  // "released" instead of this UPDATE's. Pinning the index now means a
  // later push can never shift which result this name refers to.
  const landletsReleasedIndex = statements.length - 1;
  // #1003: the connected Stripe account itself is deliberately left alone
  // (owner's call, issue-1003 comment) -- this only snapshots its acct_...
  // id before the row that referenced it disappears, so a later cleanup
  // pass has something to act on. Gated on ${builderGone} exactly like
  // the other statements in this same batch, so it stays a no-op on
  // whichever request the guards above actually block.
  if (builder?.stripe_account_id) {
    statements.push(db.prepare(`
      INSERT INTO retained_stripe_accounts (retained_id, source, source_id, stripe_account_id, stripe_onboarding_status)
      SELECT ?, 'builder', ?, ?, ? WHERE ${builderGone}
    `).bind(crypto.randomUUID(), builderId, builder.stripe_account_id, builder.stripe_onboarding_status, builderId));
  }
  // #1704: auctions.seller_builder_id (and auction_bids.bidder_builder_id,
  // #1691) are no longer a cascading FK (migrations/0124/0123) -- this
  // used to rely on the cascade to clean up any auction where this
  // builder is the seller, but that silently destroyed the ENTIRE
  // auction (and, via auction_bids' own cascade off auction_id, every
  // bid on it) the moment the #279/payout-pending guards above cleared,
  // for every other party who'd bid on it. The still-active, zero-bid
  // case (nothing worth protecting) is now cleaned up explicitly above
  // instead; an already-ended auction is left alone entirely and simply
  // keeps its own dangling seller_builder_id, same as purchases.seller_id's
  // established "survive the other party leaving" shape -- the #279
  // guard above still blocks deletion while that auction is active with
  // bids or its payout is still pending; once resolved, this builder's
  // own departure no longer costs anyone else their history.
  return { statements, landletsReleasedIndex };
}

// #1148: the disambiguation sibling of builderDeletionStatements above --
// re-checked only after a 0-row match, purely to pick the right message
// (every statement in that batch already left everything untouched either
// way). `subject` lets the exact same checks produce either the existing
// per-builder-endpoint wording ("this builder") or account-deletion wording
// ("your account") without duplicating the five underlying queries.
async function builderDeletionBlockMessage(db, builderId, subject) {
  const leadingBid = await db.prepare(`
    SELECT a.auction_id FROM auctions a
    JOIN auction_bids b ON b.auction_id = a.auction_id
    WHERE a.status = 'active' AND b.bidder_builder_id = ?
      AND b.amount_cents = (SELECT MAX(amount_cents) FROM auction_bids WHERE auction_id = a.auction_id)
    LIMIT 1
  `).bind(builderId).first();
  if (leadingBid) return `Cannot delete ${subject} while holding the leading bid on an active auction`;
  const pendingWin = await db.prepare(`
    SELECT a.auction_id FROM auctions a
    JOIN auction_bids b ON b.auction_id = a.auction_id
    JOIN landlets l ON l.landlet_id = a.landlet_id
    WHERE a.status = 'ended' AND a.winning_bid_id = b.bid_id AND b.bidder_builder_id = ?
      AND l.owner_builder_id != ?
    LIMIT 1
  `).bind(builderId, builderId).first();
  if (pendingWin) return `Cannot delete ${subject} while their auction win is still being paid out`;
  const sellingWithBids = await db.prepare(`
    SELECT a.auction_id FROM auctions a
    WHERE a.seller_builder_id = ? AND a.status = 'active'
      AND EXISTS (SELECT 1 FROM auction_bids b WHERE b.auction_id = a.auction_id)
    LIMIT 1
  `).bind(builderId).first();
  if (sellingWithBids) return `Cannot delete ${subject} while their own auction has bids`;
  const redemptionInFlight = await db.prepare(`
    SELECT redemption_id FROM higgles_redemptions WHERE builder_id = ? AND stripe_payout_id IS NULL LIMIT 1
  `).bind(builderId).first();
  if (redemptionInFlight) return `Cannot delete ${subject} while a higgles redemption is still being paid out`;
  // #1899: same processed_at IS NULL scoping as the batch guard above --
  // see its own comment for why status = 'processing' alone (#1890/#1891)
  // isn't sufficient.
  const videoJobInFlight = await db.prepare(`
    SELECT job_id FROM video_generation_jobs WHERE builder_id = ? AND processed_at IS NULL LIMIT 1
  `).bind(builderId).first();
  if (videoJobInFlight) return `Cannot delete ${subject} while a video-to-3D generation job is still running`;
  return `Cannot delete ${subject} while their auction sale is still being paid out`;
}

async function handleBuilders(request, env, db, route, url) {
  // Ahead of the generic POST/PUT/PATCH/DELETE-by-id branches below, not
  // because of a routing conflict (this is GET, those are other methods)
  // but so a reader hits "my own profile" before the generic CRUD story —
  // see handleMyBuilder's own comment for why this exists at all.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'me') {
    return handleMyBuilder(request, db, tripoConfigured(env));
  }

  // #624 (sub-issue of #349/#324): builder-side Stripe Connect onboarding,
  // the prerequisite for #625's higgles-to-cash redemption — mirrors
  // handleSellerStripeAccount below almost exactly (same Custom-account
  // create/update/status logic, same "no PII persisted here" property),
  // just against the builders table/getOrCreateBuilderForUser instead.
  if (route.length === 3 && route[1] === 'me' && route[2] === 'stripe-account') {
    return handleBuilderStripeAccount(request, env, db);
  }
  if (route.length === 4 && route[1] === 'me' && route[2] === 'stripe-account' && route[3] === 'bank') {
    return handleStripeAccountBank(request, env, db, 'builder'); // #5228: only the bank account a redemption is paid to
  }

  // #2928: hand off to Stripe's own onboarding step -- see handleStripeOnboardingLink.
  if (route.length === 3 && route[1] === 'me' && route[2] === 'stripe-onboarding-link') {
    return handleStripeOnboardingLink(request, env, db, 'builder');
  }

  // #625 (sub-issue of #349/#324): redeem a builder's higgles balance for
  // real cash, now that #624 gives them somewhere to send it.
  if (route.length === 3 && route[1] === 'me' && route[2] === 'redeem') {
    return handleBuilderRedeem(request, env, db);
  }

  // #634 (sub-issue of #631): list the current builder's own saved level
  // layouts (#633/#638's saved_level_layouts/saved_layout_instances) —
  // deletion lives at the top-level /api/saved-layouts/:id below, the
  // same split GET-under-builders/DELETE-under-its-own-collection shape
  // this file doesn't otherwise use, but nothing else here ever lists a
  // resource under its owner's own /me path while also exposing a
  // single-item route for it, so there's no existing split-route
  // precedent to match either way.
  if (request.method === 'GET' && route.length === 3 && route[1] === 'me' && route[2] === 'saved-layouts') {
    return handleListSavedLayouts(request, db, url);
  }

  // #680 (sub-issue of #679, N53): every "avatar"-category template this
  // account has purchased, for a future picker UI (#681) to offer.
  // #4094: the builder's own archived lándlet versions, and restoring one as a new saved version.
  if (route.length >= 3 && route[1] === 'me' && route[2] === 'archived-versions') {
    return handleArchivedVersions(request, db, route, url);
  }

  if (request.method === 'GET' && route.length === 3 && route[1] === 'me' && route[2] === 'avatars') {
    return handleMyOwnedAvatars(request, db);
  }

  // #4709: the earnings events behind the higgles balance, and the commissions still held.
  if (request.method === 'GET' && route.length === 3 && route[1] === 'me' && route[2] === 'higgles-earnings') {
    return handleMyHigglesEarnings(request, db);
  }

  // #5912: every change to the higgles balance, named, newest first.
  if (request.method === 'GET' && route.length === 3 && route[1] === 'me' && route[2] === 'higgles-history') {
    return handleMyHigglesHistory(request, db);
  }

  // #680: set/get which owned avatar (if any) is currently equipped.
  if (route.length === 3 && route[1] === 'me' && route[2] === 'avatar') {
    return handleMyAvatar(request, db);
  }

  // #1164 (sub-issue of #1161): every "animation"-category template this
  // account has purchased, mirroring the avatars listing just above.
  if (request.method === 'GET' && route.length === 3 && route[1] === 'me' && route[2] === 'animations') {
    return handleMyOwnedAnimations(request, db);
  }

  // #1164: set/get which owned animation (if any) is currently applied.
  if (route.length === 3 && route[1] === 'me' && route[2] === 'animation') {
    return handleMyAnimation(request, db);
  }

  // #2067 (leaf sub-issue of #1973, part of #1947): get/set this
  // account's opt-in for an email alert on top of the dashboard
  // notification already fired unconditionally when a placed product
  // sells out.
  if (route.length === 3 && route[1] === 'me' && route[2] === 'notification-preferences') {
    return handleMyNotificationPreferences(request, db);
  }

  // #1949 (sub-issue of #1947): every finite-stock template this builder
  // currently has placed on their own land, annotated with an estimated
  // days-remaining figure -- see handleBuilderLowStock's own comment for
  // how that's computed.
  if (request.method === 'GET' && route.length === 3 && route[1] === 'me' && route[2] === 'low-stock') {
    return handleBuilderLowStock(request, db);
  }

  // #1407: self-service AI-made Stripe-reinstatement decision, gated on a
  // prior admin-recorded flag (stripe-account-flag above) and the
  // owner-approved rubric -- see worker/lib/stripe-reinstatement.js's own
  // header comment for the full rubric text and design decisions.
  if (request.method === 'POST' && route.length === 3 && route[1] === 'me' && route[2] === 'stripe-reinstatement-request') {
    return handleStripeReinstatementRequest(request, env, db, 'builder');
  }

  if (request.method === 'GET' && route.length === 1) {
    await checkRateLimit(db, `builder-list:${clientIp(request)}`, BUILDER_LIST_RATE_LIMIT_MAX);
    const idsParam = url.searchParams.get('ids');
    // #717 (sub-issue of #711): a bounded batch-by-ids lookup, for a
    // caller (Shop mode's per-landlet owner-label map) that only needs
    // labels for a known, small set of builders rather than the entire
    // roster — added as a prerequisite for eventually paginating the
    // unfiltered list below (#715). Capped the same way the
    // catalog-batch handlers above cap templateIds, to keep this from
    // becoming its own unbounded-query vector.
    if (idsParam !== null) {
      const ids = [...new Set(idsParam.split(',').map((id) => id.trim()).filter((id) => id !== ''))];
      if (ids.length === 0) return json({ builders: [] });
      if (ids.length > 200) throw new HttpError('ids must contain at most 200 items', 400);
      const results = await selectRowsByIdsChunked(db, 'builders', 'builder_id', ids);
      await recomputeLandCapsBatch(db, results);
      return json({ builders: results.map(publicBuilderFromRow) });
    }

    // #716: an exact (case-insensitive) label lookup, for the "Add friend"
    // flow to resolve a typed name without pulling the entire roster just
    // to filter it client-side. Still returns every matching row, not just
    // the first — #1187 enforces uniqueness going forward on create/rename
    // (see those handlers below), but doesn't retroactively guarantee it
    // against whatever already existed before that, so the frontend's own
    // "multiple builders share this name" handling still needs to see all
    // of them, not just assume one.
    const label = url.searchParams.get('label');
    if (label) {
      const { results } = await db.prepare(
        'SELECT * FROM builders WHERE LOWER(label) = LOWER(?) ORDER BY created_at, builder_id',
      ).bind(label).all();
      await recomputeLandCapsBatch(db, results);
      return json({ builders: results.map(publicBuilderFromRow) });
    }

    // #715 (sub-issue of #711): cursor-paginated, same ascending
    // (created_at, id) shape GET /api/auctions already uses — kept
    // ascending (unlike notifications' newest-first convention) since
    // that's this endpoint's own pre-existing order and nothing in #711's
    // investigation found a reason to change it. Landed only once #716/
    // #717 gave every real frontend caller its own bounded lookup instead
    // of assuming this list stays unbounded (see #711's own comment).
    const limit = queryLimit(url.searchParams.get('limit'), 100);
    const cursor = decodeCursor(url.searchParams.get('cursor'));
    const conditions = [];
    const bindings = [];
    if (cursor) {
      conditions.push('(created_at > ? OR (created_at = ? AND builder_id > ?))');
      bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { results } = await db.prepare(`
      SELECT * FROM builders ${where}
      ORDER BY created_at, builder_id LIMIT ?
    `).bind(...bindings, limit + 1).all();
    const hasMore = results.length > limit;
    const page = results.slice(0, limit);
    // Land cap (docs/SPEC.md §3) is recomputed lazily here, on every list
    // read, rather than on a schedule — the same pattern this app uses
    // everywhere else. Mutating each row in place with the freshly
    // recomputed value avoids a second round-trip re-fetch. Batched (2
    // aggregate queries + a single multi-statement update for whatever
    // rows actually changed) rather than recomputeLandCap's one-builder
    // round trip repeated per row — that per-row version is fine for the
    // single-builder call sites below, but here it turned this endpoint
    // into an N+1 query (3+ awaited round trips per builder) that gets
    // linearly slower as the builder count grows, which is exactly what a
    // "list everyone" endpoint can't afford.
    await recomputeLandCapsBatch(db, page);
    const last = page.at(-1);
    return json({
      builders: page.map(publicBuilderFromRow),
      nextCursor: hasMore ? encodeCursor(last.created_at, last.builder_id) : null,
    });
  }

  if (request.method === 'POST' && route.length === 1) {
    // #4287: no client calls this (signup provisions the profile); a deployed Worker needs an admin session.
    await requireAdminUnlessLocalWorker(request, db, env);
    const input = await readJson(request);
    await checkRateLimit(db, `builder-create:${clientIp(request)}`, BUILDER_CREATE_RATE_LIMIT_MAX);
    const label = labelValue(input.label, 'label');
    // Unauthenticated on purpose, unlike everything else in this handler
    // below — this only ever creates a brand-new, unlinked (user_id NULL)
    // row, never touches anyone else's identity or data, so there's
    // nothing to spoof (see the ownership-audit comment on
    // requireSessionBuilder above for why every *other* mutation here
    // needed locking down but this one didn't). Kept mainly for direct
    // API/test use — the frontend provisions a real, linked profile via
    // signup + GET /builders/me instead (see "Authentication"/"Builders"
    // in docs/API.md). `builderId` is optional; if omitted, the Worker
    // generates one.
    const builderId = input.builderId !== undefined
      ? stringValue(input.builderId, 'builderId')
      : `builder-${crypto.randomUUID()}`;
    // #1187: owner decision ("all accounts should be unique even when
    // ignoring case") folded into this INSERT's own WHERE NOT EXISTS
    // alongside the pre-existing builderId uniqueness check — that one
    // used to be left to a raw UNIQUE-constraint violation on the primary
    // key, caught generically by databaseHttpError; now explicit so both
    // checks share one friendly-message disambiguation below. Deliberately
    // an app-level check here and on the rename path below, not a
    // schema-level UNIQUE index — see this issue's own PR for why a real
    // index would also apply to getOrCreateBuilderForUser's own
    // auto-provisioning INSERT OR IGNORE (label = the user's already-
    // unique username), where a collision against some unrelated
    // orphaned/test-created builder label would silently break signup for
    // an unrelated, legitimate account instead of rejecting the create/
    // rename this issue is actually about.
    const inserted = await db.prepare(`
      INSERT INTO builders (builder_id, label)
      SELECT ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM builders WHERE builder_id = ? OR label = ? COLLATE NOCASE)
    `).bind(builderId, label, builderId, label).run();
    if (inserted.meta.changes === 0) {
      // The atomic guard above already refused to happen — reading again
      // here only decides which friendly message to show, it can't itself
      // let a duplicate through (same idiom as signup's own email/username
      // disambiguation).
      const builderIdTaken = await db.prepare('SELECT 1 FROM builders WHERE builder_id = ?').bind(builderId).first();
      if (builderIdTaken) throw new HttpError('builderId is already taken', 409);
      throw new HttpError('That builder name is already taken — names must be unique, ignoring case', 409);
    }
    const row = await db.prepare('SELECT * FROM builders WHERE builder_id = ?').bind(builderId).first();
    return json({ builder: builderFromRow(row) }, 201);
  }

  if ((request.method === 'PUT' || request.method === 'PATCH') && route.length === 2) {
    await requireBuilder(db, route[1]);
    const sessionBuilder = await requireSessionBuilder(request, db);
    assertOwner(route[1], sessionBuilder.builder_id, 'Not your builder profile');
    await checkRateLimit(db, `builder-rename:${sessionBuilder.builder_id}`, BUILDER_RENAME_RATE_LIMIT_MAX);
    const input = await readJson(request);
    // #479: this rename path used plain stringValue (no upper bound),
    // unlike POST /api/builders' own create path just above (already
    // labelValue) — a rename call could bypass the create-time cap
    // entirely. Same fix shape as #337/#358.
    // #3142 (owner decision 2026-11-05, "One alias per person"): a person's
    // name is the account's username, and builders.label is only a copy of
    // it, so a rename here sets the username and the label follows in the
    // same batch -- the two can no longer drift apart. #4136: since this is
    // where a username is set, signup's rules apply here too, from the same
    // function (spaces collapsed, unshowable characters refused, look-alikes
    // and the reserved names compared in folded form).
    // labelValue first: its 100-character bound runs before anything is normalised.
    const label = normalizeUsername(labelValue(input.label, 'label'), { allowSpaces: looseUsernamesAllowed(env) });
    const labelSkeleton = usernameSkeleton(label);
    if (isReservedSkeleton(labelSkeleton, { allowSessionNames: isLocalDevServer(env) })) {
      throw new HttpError('That name is already taken -- names must be unique, ignoring case', 409);
    }
    await ensureUsernameSkeletons(db);
    const userId = sessionBuilder.user_id;
    // #1187's case-insensitive uniqueness, now against both other accounts'
    // usernames (the schema's own idx_users_username_nocase) and any other
    // builder's label (a legacy label that never matched its username).
    // Excludes this person's own rows so a case-only change is fine. The
    // label UPDATE re-checks the username live, so it only lands if the
    // username UPDATE just before it did (the batch is one transaction).
    const [usernameResult, labelResult] = await db.batch([
      db.prepare(`
        UPDATE users SET username = ?, username_skeleton = ?
        WHERE user_id = ?
          AND NOT EXISTS (SELECT 1 FROM users WHERE username = ? COLLATE NOCASE AND user_id != ?)
          AND NOT EXISTS (SELECT 1 FROM users WHERE username_skeleton = ? AND user_id != ?)
          AND NOT EXISTS (SELECT 1 FROM builders WHERE label = ? COLLATE NOCASE AND builder_id != ?)
      `).bind(label, labelSkeleton, userId, label, userId, labelSkeleton, userId, label, route[1]),
      db.prepare(`
        UPDATE builders SET label = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE builder_id = ? AND EXISTS (SELECT 1 FROM users WHERE user_id = ? AND username = ?)
      `).bind(label, route[1], userId, label),
    ]);
    if (usernameResult.meta.changes === 0 || labelResult.meta.changes === 0) {
      // requireBuilder/assertOwner above already confirmed this builder_id
      // exists and belongs to the caller, so the only way the guard just
      // above could have refused is the NOT EXISTS failing -- another
      // person already holds this name.
      throw new HttpError('That name is already taken -- names must be unique, ignoring case', 409);
    }
    const updated = await requireBuilder(db, route[1]);
    return json({ builder: builderFromRow(updated) });
  }

  if (request.method === 'DELETE' && route.length === 2) {
    await requireBuilder(db, route[1]);
    const sessionBuilder = await requireSessionBuilder(request, db);
    assertOwner(route[1], sessionBuilder.builder_id, 'Not your builder profile');
    await checkRateLimit(db, `builder-delete:${sessionBuilder.builder_id}`, BUILDER_DELETE_RATE_LIMIT_MAX);

    // Whatever this builder currently owns goes back to a fresh, unclaimed
    // plot rather than sitting there under a builder that no longer
    // exists — its placed content and version history are cleared, not
    // just its ownership. (Deliberately different from a future
    // inactivity-based reclaim: that should clear the *active* build but
    // keep the builder's own version history around in case they come
    // back, since that builder still exists. Deleting the builder removes
    // the only place that history could live.)
    //
    // #879: a precomputed landlet-id list read here (as an earlier version
    // of this handler did) goes stale the instant a concurrent POST
    // .../claim — its own atomic UPDATE, entirely independent of this
    // request — lands a NEW claim for this same builder between this read
    // and the batch below. That landlet would then be invisible to the
    // release statements, and get deleted-out-from-under permanently:
    // status stays 'claimed' with owner_builder_id pointing at a builder
    // row that no longer exists, unclaimable by anyone and unrecoverable
    // by any future cleanup (nothing will ever again match that
    // owner_builder_id). Closed by scoping each release statement below
    // with its own live subquery instead of a fixed id list, so it
    // re-derives "what does this builder currently own" against the
    // database state at the moment this batch's statements actually run
    // — sequentially within one transaction, so nothing else can land in
    // between — rather than a stale read from before the batch started.
    // #1148: this statement-builder (and its disambiguation sibling
    // builderDeletionBlockMessage below) is also reused unchanged by
    // cascadeDeleteAccount (real account deletion) -- see that function's
    // own comment for why a single shared implementation matters here.
    const { statements, landletsReleasedIndex } = await builderDeletionStatements(db, route[1]);
    const batchResults = await db.batch(statements);
    const deleted = batchResults[0];
    const released = batchResults[landletsReleasedIndex];
    if (deleted.meta.changes === 0) {
      // One of the guards blocked it, or (far narrower window) a
      // concurrent request already deleted this builder out from under
      // us — re-check purely to pick the right error message; every
      // statement above already left everything else untouched either way.
      const stillExists = await db.prepare('SELECT builder_id FROM builders WHERE builder_id = ?').bind(route[1]).first();
      if (!stillExists) throw new HttpError('Builder not found', 404);
      throw new HttpError(await builderDeletionBlockMessage(db, route[1], 'this builder'), 409);
    }
    const releasedIds = released.results.map((row) => row.landlet_id);
    await invalidateFarPlacementsForLandlets(db, releasedIds); // #4147: far view lets go of what was released
    return json({ deleted: true, releasedLandletIds: releasedIds });
  }

  // Admin-only test/ops fixture support — mirrors POST /api/landlets'
  // own reasoning (admin-gated so an anonymous caller can't credit
  // themselves real land-cap headroom): #489 made land cap actually gate
  // vertical construction and auction bidding, and every fresh builder's
  // owned area already equals their default cap exactly. A real earnings
  // event is the only legitimate way to grow a builder's cap — there's no
  // shortcut through the normal player-facing API — so tests that need a
  // builder to have cap headroom (without that headroom itself being what
  // they're testing) need a way to grant it directly, the same escape
  // hatch POST /api/landlets already gives land-setup fixtures.
  if (request.method === 'POST' && route.length === 3 && route[2] === 'land-cap-grants') {
    const admin = await requireAdmin(request, db);
    await requireBuilder(db, route[1]);
    const input = await readJson(request);
    const amountCents = nonnegativeInteger(input.amountCents, 'amountCents');
    // #1667: requireBuilder above is a stale read -- the builder could
    // self-delete in the gap before this INSERT runs. Fold the same
    // existence check into the INSERT's own WHERE EXISTS guard (same idiom
    // handleCommunitySigns' own INSERT uses) instead of #816's original
    // unconditional db.batch(), and only log once meta.changes confirms the
    // grant actually landed -- same "logged only after confirmed" idiom
    // /admin-forms/:formId/approve already uses (#897).
    const granted = await db.prepare(`
      INSERT INTO higgles_earnings_events (event_id, builder_id, amount_cents)
      SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM builders WHERE builder_id = ?)
    `).bind(`admin-grant-${crypto.randomUUID()}`, route[1], amountCents, route[1]).run();
    if (granted.meta.changes === 0) throw new HttpError('Builder not found', 404);
    await adminActionLogStatement(db, admin.user_id, 'land_cap_grant', 'builder', route[1], { amountCents }).run();
    const { nextCap } = await recomputeLandCap(db, route[1]);
    return json({ landCapM2: nextCap }, 201);
  }

  // Same "admin-gated test/ops fixture" reasoning as land-cap-grants just
  // above, for the other half of what #629 made auction bidding actually
  // require: a builder's spendable higgles_balance_cents itself, not just
  // land-cap headroom (the two are deliberately independent — land-cap-
  // grants only ever touches the earnings ledger, never balance, so a test
  // needing a builder to be able to *afford* a bid needs this instead).
  // Purely a balance top-up, no earnings-ledger entry — this isn't meant
  // to simulate real income the way land-cap-grants' event is.
  if (request.method === 'POST' && route.length === 3 && route[2] === 'higgles-grants') {
    const admin = await requireAdmin(request, db);
    await requireBuilder(db, route[1]);
    const input = await readJson(request);
    const amountCents = nonnegativeInteger(input.amountCents, 'amountCents');
    // #1667: same fix shape as land-cap-grants just above -- the UPDATE's
    // own WHERE already gives a real meta.changes signal (0 if the builder
    // self-deleted since requireBuilder's stale read above), so run it
    // standalone and only log once that's confirmed, instead of #816's
    // original unconditional db.batch().
    // #4555: the new balance comes back from the same UPDATE (RETURNING). It used to be read again after the log row
    // was written, so a builder deleting themselves in that gap answered 404 for a grant that had landed and been
    // logged: the log row and the answer disagreed, and the #1667 race test failed about one run in four.
    // #5912: the history of the balance names the line an admin's grant makes (the note goes in just before the statement and out
    // just after, in one batch; the statement is unchanged and its RETURNING rows are the middle result).
    const grantBatch = await db.batch(withLedgerNote(db, route[1], { kind: 'admin_grant' }, [db.prepare(`
      UPDATE builders SET higgles_balance_cents = higgles_balance_cents + ? WHERE builder_id = ?
      RETURNING higgles_balance_cents
    `).bind(amountCents, route[1])]));
    const result = grantBatch[1];
    if (!result.results?.length) throw new HttpError('Builder not found', 404);
    await adminActionLogStatement(db, admin.user_id, 'higgles_grant', 'builder', route[1], { amountCents }).run();
    return json({ higglesBalanceCents: result.results[0].higgles_balance_cents }, 201);
  }

  // #1065 (sub-issue of #1404): mechanical plumbing only. Once Stripe
  // permanently disables/closes a connected account, stripe_account_id is
  // otherwise stuck forever (every POST .../stripe-account branch above
  // only ever updates an existing account id, never clears it) with no way
  // for this builder to ever reconnect. This deliberately makes no
  // judgment call about whether reconnection *should* be allowed -- that's
  // #1407's reviewed AI reinstatement decision, which calls this same
  // admin-gated primitive once it lands. Admin-gated the same way every
  // other sensitive account mutation in this file is.
  if (request.method === 'POST' && route.length === 3 && route[2] === 'stripe-account-reset') {
    const admin = await requireAdmin(request, db);
    await checkRateLimit(db, `stripe-account-reset:${admin.user_id}`, STRIPE_ACCOUNT_RESET_RATE_LIMIT_MAX);
    const builder = await requireBuilder(db, route[1]);
    if (!builder.stripe_account_id) {
      throw new HttpError('This builder has no connected Stripe account to reset', 409);
    }
    const previousAccountId = builder.stripe_account_id;
    const nowIso = new Date().toISOString();
    // #1414: the UPDATE's own WHERE must re-assert stripe_account_id, not
    // just builder_id -- otherwise a concurrent/retried reset request
    // (built from this same stale read) can land after the builder has
    // already reconnected a brand-new account and silently null that one
    // out instead, orphaning a live Stripe account the same way #474 fixed
    // for the sibling create path (see handleBuilderStripeAccount's own
    // "AND stripe_account_id IS NULL" guard below).
    const result = await db.prepare(`
      UPDATE builders
      SET stripe_account_id = NULL, stripe_onboarding_status = 'not_started', stripe_requirements_due = NULL, stripe_requirements_eventually_due = NULL, stripe_updated_at = ?, updated_at = ?
      WHERE builder_id = ? AND stripe_account_id = ?
    `).bind(nowIso, nowIso, route[1], previousAccountId).run();
    if (result.meta.changes === 0) {
      throw new HttpError('This builder\'s Stripe account changed concurrently -- refetch and retry', 409, { code: ERROR_CODES.CHANGED_CONCURRENTLY });
    }
    await adminActionLogStatement(db, admin.user_id, 'stripe_account_reset', 'builder', route[1], { previousAccountId }).run();
    const updated = await requireBuilder(db, route[1]);
    return json(stripeAccountStatusJson(env, updated));
  }

  // #1407: admin-recorded premise for the self-service reinstatement-
  // request flow below -- see worker/lib/stripe-reinstatement.js's own
  // header comment for the full rubric this gates.
  if (request.method === 'POST' && route.length === 3 && route[2] === 'stripe-account-flag') {
    return handleStripeAccountFlag(request, db, 'builder', route[1]);
  }

  return json({ error: 'Not found' }, 404);
}

// A row's own seller_id column can be non-null yet dangling — pointing at
// a seller that DELETE /api/sellers/:sellerId already removed (see that
// handler's own comment: intentionally left as-is, "the same way a
// template can already have a null seller_id"). A plain truthiness check
// on seller_id treats that dangling reference as still-owned instead,
// since no live session can ever match a seller_id that no longer exists
// — permanently locking the row out of every ownership-gated mutation
// (catalog template PATCH/DELETE, review moderation, refunds), which
// contradicts docs/API.md's explicit "same as null" promise. Callers
// that currently do `if (row.seller_id)` before an ownership check should
// do `if (row.seller_id && await sellerExists(db, row.seller_id))`
// instead, so a dangling id falls through to whatever that call site
// already does for a genuinely null one.
// Exported for worker/lib/reputation.js (#2532) -- its own moved review/
// flag/feedback handlers need this same dangling-seller_id check.
export async function sellerExists(db, sellerId) {
  const row = await db.prepare('SELECT 1 FROM sellers WHERE seller_id = ?').bind(sellerId).first();
  return !!row;
}

// Batched counterpart to sellerExists — for checking many candidate
// seller_ids at once (see the catalog batch handlers below) so N
// candidates cost one query instead of N sequential ones. Same shape as
// assertReferencesExist further down, but returns the found set instead
// of throwing, since callers here treat "not found" as "unowned," not
// as a validation error.

// #1148: factored out of DELETE /api/sellers/:id (below), the same way
// builderDeletionStatements is factored out of the builder DELETE above —
// reused unchanged by cascadeDeleteAccount (real account deletion).
export async function sellerDeletionStatements(db, sellerId, env = null) {
  const settled = await settledByProviderStatements(env, db, sellerId); // #6007: orders the provider's own schedule paid out stop blocking deletion
  const seller = await db.prepare(
    'SELECT user_id, stripe_account_id, stripe_onboarding_status FROM sellers WHERE seller_id = ?',
  ).bind(sellerId).first();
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
  // #745: `paid_out_at IS NULL` alone isn't enough — claimPurchasesForPayout
  // stamps paid_out_at *before* the Stripe payout call resolves, so a
  // purchase mid-flight (claimed, but the outbound Stripe request hasn't
  // succeeded or failed yet) reads as "already paid out" to a guard that
  // only checks paid_out_at, letting deletion through during that window.
  // If the Stripe call then fails, releasePurchaseClaim resets paid_out_at
  // back to NULL on a purchase whose seller_id now points at a deleted
  // row — the exact "stranded real money" outcome this guard exists to
  // prevent. stripe_payout_id is only ever set once a payout has actually
  // succeeded (right after this same claim, never before it), so
  // requiring it too closes the window: a claimed-but-unconfirmed
  // purchase still blocks deletion, the same as a never-claimed one.
  const sellerGone = 'NOT EXISTS (SELECT 1 FROM sellers WHERE seller_id = ?)';
  const statements = [
    ...settled.mark,
    db.prepare(`
      DELETE FROM sellers
      WHERE seller_id = ?
        AND NOT EXISTS (
          SELECT 1 FROM purchases
          WHERE seller_id = ?
            AND payment_intent_id IS NOT NULL
            AND refunded_at IS NULL
            AND (paid_out_at IS NULL OR stripe_payout_id IS NULL)
        )
    `).bind(sellerId, sellerId),
  ];
  const deleteIndex = settled.mark.length;
  // #3065: every "seller is gone" predicate (catalog hide, placement block,
  // published-version filter, purchase block) reaches the seller through
  // the row just deleted -- the same gap #3057 closed for a suspension-
  // ladder closure. Recorded in the same batch, guarded on the DELETE
  // having actually happened, so a deletion blocked by unpaid proceeds
  // records nothing and the products stay listed.
  if (seller?.user_id) {
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO closed_sellers (seller_id, user_id)
      SELECT ?, ? WHERE ${sellerGone}
    `).bind(sellerId, seller.user_id, sellerId));
  }
  // #1003: same snapshot-before-losing-the-live-row shape as the builder
  // DELETE handler above -- see that handler's own comment for why the
  // Stripe account itself is left untouched here.
  if (seller?.stripe_account_id) {
    statements.push(db.prepare(`
      INSERT INTO retained_stripe_accounts (retained_id, source, source_id, stripe_account_id, stripe_onboarding_status)
      SELECT ?, 'seller', ?, ?, ? WHERE ${sellerGone}
    `).bind(crypto.randomUUID(), sellerId, seller.stripe_account_id, seller.stripe_onboarding_status, sellerId));
  }
  statements.push(...settled.undo);
  return { statements, deleteIndex };
}

// #2537: handleNotifications/notificationFromRow, handlePresence/
// avatarPresenceFromRow, handleFriendships/friendshipFromRow, and
// handleDirectMessages/directMessageFromRow all moved to
// worker/lib/social.js -- see that module's own header comment for
// what deliberately stayed here instead (labelsByBuilderId
// just below, and exportSocialSection's own
// use of the three *FromRow formatters, imported back from there).
// Exported for worker/lib/social.js (#2537) -- handleFriendships' own GET/
// POST/PATCH branches need these same lookups, but neither moves there:
// both are also used by exportSocialSection (handleExportData, worker/
// index.js), a GDPR export aggregator that reaches into nearly every
// domain's own helpers and deliberately stays put (see worker/lib/
// auth-routes.js's own comment on why handleExportData itself isn't moved).
// #2703: exportSocialSection (below) calls both of these with every
// distinct other-builder-id across a builder's entire friendship history,
// with no cap -- unlike handleFriendships' own page-bounded callers (capped
// at exactly D1_MAX_BOUND_PARAMETERS). Chunked the same way
// requireOwnedLandlets/getInstancesById were fixed for the identical bug
// class in #2233/#2216.
export async function labelsByBuilderId(db, builderIds) {
  const uniqueIds = [...new Set(builderIds)];
  const byId = new Map();
  for (let i = 0; i < uniqueIds.length; i += D1_MAX_BOUND_PARAMETERS) {
    const chunk = uniqueIds.slice(i, i + D1_MAX_BOUND_PARAMETERS);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db.prepare(
      `SELECT builder_id, label FROM builders WHERE builder_id IN (${placeholders})`,
    ).bind(...chunk).all();
    for (const row of results) byId.set(row.builder_id, row.label);
  }
  return byId;
}

// docs/SPEC.md §1's vertical construction (issue #167/#168): matches
// LANDLET_HEIGHT_M in src/main.js, the height of the single buildable
// level that already exists — each additional level is the same height,
// stacked directly on the previous one.
const LEVEL_HEIGHT_M = 10;

// #789: matches LANDLET_AREA_M2/LANDLET_SIDE_M in src/main.js — the fixed
// buildable-interior footprint every landlet has, a square centered at
// that landlet's own local (0,0), identical for every landlet regardless
// of its own DB area_m2/landlet_class (those are used only for world-map
// rendering, claim eligibility, and land-cap billing — never the actual
// buildable footprint size; see #746). Used by
// assertInstanceXYWithinLandlet below.
const LANDLET_AREA_M2 = 1000;
const LANDLET_SIDE_M = Math.sqrt(LANDLET_AREA_M2);


// Land cap (docs/SPEC.md §3: "Grows via a formula converting trailing-30-day
// higgles earnings per 1,000 m² owned into cap increases. Ratcheting: once
// increased, never decreases. Conversion ratio adjusts at most once/month,
// small increments.") The conversion ratio itself is exactly the kind of
// number docs/SPEC.md §10's own "Lándlet hosting cost validation" open
// item flags as "needs validation against real measured costs once live" —
// this constant is a placeholder pending that, not a claimed-final number.
// The "adjusts at most once/month" cadence describes an operator tuning
// this constant over time, not something this dev-mode backend does on its
// own — there is no mechanism here (or need for one) to change it
// automatically.
//
// Was deliberately tracking-only (displayed, never enforced) for a long
// stretch: an earlier attempt at a hard block on auction bids was reverted
// after e2e testing surfaced a real bootstrapping trap — claiming is
// mandatory to use Build mode at all (resolveLandletId in src/main.js
// forces the claim flow for a landless builder), and the default cap is
// exactly the starter lándlet's own size, so EVERY fresh builder starts
// already at 100% of their cap the moment they exist. Back then, auction
// sale proceeds were the ONLY higgles source actually implemented (no real
// checkout/commerce system existed yet), so hard-enforcing the cap against
// that one source alone would have made growing past your starter lándlet
// structurally impossible for every builder — self-defeating, not a
// faithful "growth is earned" implementation.
//
// #489 (owner-confirmed): now enforced, against both vertical construction
// (handleLandletLevels) and auction bidding (handleAuctionBids) — real
// checkout now exists (#452/#453), so the bootstrapping trap's original
// premise no longer holds; a builder has a real way to earn before needing
// more cap. The trap itself is still real for a builder who hasn't earned
// anything yet: they simply can't add a level or win an auction until they
// have. See POST /api/builders/:id/land-cap-grants for how a test grants
// itself around that on purpose.
//
// Owner: the frontend always displays area rounded to the nearest whole
// unit (src/settings.js's formatArea), so a builder can see "1,000" on
// both sides of a comparison whose real, unrounded values differ by a
// fraction of a unit. Both gates below gave themselves LAND_CAP_DISPLAY_
// ROUNDING_BUFFER_M2 of slack against exactly that — comparing raw m²
// values directly against what's shown would let a technically-just-
// barely-too-small addition read as blocked, or a technically-just-
// barely-too-big one read as allowed, purely because of where the display
// rounded.
const LAND_CAP_STARTER_M2 = 1000; // matches the free starter lándlet exactly
// LAND_CAP_DISPLAY_ROUNDING_BUFFER_M2 (see the land-cap comment block
// above) moved to worker/lib/land-cap.js, re-imported below — see that
// module's own header comment for why exporting it directly from this
// file (wrangler.jsonc's "main") broke `wrangler dev`.
const LAND_CAP_TRAILING_WINDOW_DAYS = 30;
const LAND_CAP_M2_PER_DOLLAR_PER_1000M2 = 100;

// Recomputes what this builder's land cap SHOULD be right now, from their
// trailing earnings window and current owned area, and ratchets
// land_cap_m2 up to that if it's higher than what's already stored — never
// down, even though the trailing window itself can shrink as earnings age
// out of it. Called lazily, the same "no Cloudflare Cron Trigger anywhere
// in this app" pattern auction resolution and scheduled calendar events
// already use, rather than on any kind of schedule — specifically, on
// every GET of the builder it belongs to, so landCapM2 is always current
// by the time any caller actually reads it.
// Pure formula shared by the single-builder and batched recompute paths
// below — trailing earnings + currently-owned area in, the cap the
// builder should have right now out, never lower than what they already
// have (the ratchet).
function computeNextLandCap(currentCapM2, trailingEarningsCents, ownedAreaM2) {
  const normalizedThousands = Math.max(ownedAreaM2, LAND_CAP_STARTER_M2) / 1000;
  // #1372: dividing trailingEarningsCents by 100 into dollars and then
  // separately multiplying back by LAND_CAP_M2_PER_DOLLAR_PER_1000M2 (also
  // 100) round-tripped through an avoidable floating-point division --
  // IEEE-754 doesn't always cancel that exactly (29 cents -> 0.29 * 100 ===
  // 28.999999999999996, not 29), and the truncating Math.floor below then
  // threw away a whole m² the builder actually earned. Multiplying the
  // exact integer cents by the rate first, then dividing once by
  // normalizedThousands * 100, computes the same intended value without
  // ever representing an inexact intermediate dollar fraction.
  const increaseM2 = Math.floor(
    (trailingEarningsCents * LAND_CAP_M2_PER_DOLLAR_PER_1000M2) / (normalizedThousands * 100),
  );
  const candidateCap = LAND_CAP_STARTER_M2 + increaseM2;
  return Math.max(currentCapM2, candidateCap);
}

// #706: a landlet the builder has already committed to release via an
// active auction (a $0 starting bid, or any bid at all — see
// LANDLET_RELEASED_VIA_AUCTION_SQL, same commitment test #199's claim-
// eligibility check already uses) is excluded from this owned-area sum.
// docs/SPEC.md §5 promises land cap "frees" the moment that commitment is
// made, not only once the auction actually resolves — #489 made land cap
// gate real actions (bids, levels), so leaving committed-away area in the
// sum silently broke that promise the moment it started mattering.
//
// Returns both the (possibly ratcheted-up) cap itself and the real total
// owned area (ground + levels) that fed the formula — callers that only
// care about the cap can ignore ownedAreaM2, but GET /api/builders/me
// exposes it so the frontend's own "you own X of Y" display (#312) never
// has to re-derive it (and risk leaving out level area the way its
// original ground-only-landlets sum did).
// #3873/#3464: a caller that has just read this builder's own row in the same request (GET /api/builders/me, which
// every Build and Sell start waits on) passes it as `knownBuilder` so the row is not read a second time, one
// sequential D1 trip fewer; everyone else lets it be read here, as before.
// #5248: an earning's part under a cent (amount_units, millionths of a cent) counts too: the sums below add them up whole
// and round the total down to the cent.
export async function recomputeLandCap(db, builderId, knownBuilder = null) {
  const builder = knownBuilder ?? await db.prepare('SELECT * FROM builders WHERE builder_id = ?').bind(builderId).first();
  if (!builder) return { nextCap: LAND_CAP_STARTER_M2, ownedAreaM2: 0 };
  const windowStart = new Date(Date.now() - LAND_CAP_TRAILING_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const [earningsRow, ownedRow, levelsRow] = await Promise.all([
    db.prepare(`
      SELECT COALESCE(SUM(amount_cents), 0) + COALESCE(SUM(amount_units), 0) / 1000000 AS total FROM higgles_earnings_events
      WHERE builder_id = ? AND created_at >= ?
    `).bind(builderId, windowStart).first(),
    db.prepare(`
      SELECT COALESCE(SUM(area_m2), 0) AS total FROM landlets AS owned
      WHERE owned.owner_builder_id = ? AND owned.status = 'claimed'
        AND NOT ${LANDLET_RELEASED_VIA_AUCTION_SQL}
    `).bind(builderId).first(),
    db.prepare(`
      SELECT COALESCE(SUM(ll.cap_consumed_m2), 0) AS total FROM landlet_levels ll
      JOIN landlets AS owned ON owned.landlet_id = ll.landlet_id
      WHERE owned.owner_builder_id = ? AND owned.status = 'claimed'
        AND NOT ${LANDLET_RELEASED_VIA_AUCTION_SQL}
    `).bind(builderId).first(),
  ]);
  const ownedAreaM2 = ownedRow.total + levelsRow.total;
  const nextCap = computeNextLandCap(builder.land_cap_m2, earningsRow.total, ownedAreaM2);
  if (nextCap !== builder.land_cap_m2) {
    await db.prepare('UPDATE builders SET land_cap_m2 = ? WHERE builder_id = ?').bind(nextCap, builderId).run();
  }
  return { nextCap, ownedAreaM2 };
}

// List-endpoint version of the above: instead of the same 2-3 queries
// repeated once per builder (an N+1 round-trip pattern that made GET
// /api/builders get linearly slower as the builder count grew), pulls
// earnings and owned-area totals for every builder in exactly 3 aggregate
// queries, then applies the identical formula in memory. Mutates each
// row's land_cap_m2 *and* owned_area_m2 in place (matching
// recomputeLandCap's own two-value contract) and persists only the
// land_cap_m2 changes, in a single batched call — owned_area_m2 is never
// itself persisted, just attached to the in-memory row so builderFromRow
// can expose it (#312: this is what GET /api/builders actually runs, so
// it's the code path the frontend's own Land Cap display depends on).
async function recomputeLandCapsBatch(db, rows) {
  if (rows.length === 0) return;
  const windowStart = new Date(Date.now() - LAND_CAP_TRAILING_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const [earnings, owned, levels] = await Promise.all([
    db.prepare(`
      SELECT builder_id, COALESCE(SUM(amount_cents), 0) + COALESCE(SUM(amount_units), 0) / 1000000 AS total FROM higgles_earnings_events
      WHERE created_at >= ? GROUP BY builder_id
    `).bind(windowStart).all(),
    db.prepare(`
      SELECT owned.owner_builder_id AS builder_id, COALESCE(SUM(owned.area_m2), 0) AS total FROM landlets AS owned
      WHERE owned.owner_builder_id IS NOT NULL AND owned.status = 'claimed'
        AND NOT ${LANDLET_RELEASED_VIA_AUCTION_SQL}
      GROUP BY owned.owner_builder_id
    `).all(),
    db.prepare(`
      SELECT owned.owner_builder_id AS builder_id, COALESCE(SUM(ll.cap_consumed_m2), 0) AS total
      FROM landlet_levels ll
      JOIN landlets AS owned ON owned.landlet_id = ll.landlet_id
      WHERE owned.owner_builder_id IS NOT NULL AND owned.status = 'claimed'
        AND NOT ${LANDLET_RELEASED_VIA_AUCTION_SQL}
      GROUP BY owned.owner_builder_id
    `).all(),
  ]);
  const earningsByBuilder = new Map(earnings.results.map((row) => [row.builder_id, row.total]));
  const ownedByBuilder = new Map(owned.results.map((row) => [row.builder_id, row.total]));
  const levelsByBuilder = new Map(levels.results.map((row) => [row.builder_id, row.total]));

  const updates = [];
  for (const row of rows) {
    const ownedAreaM2 = (ownedByBuilder.get(row.builder_id) ?? 0) + (levelsByBuilder.get(row.builder_id) ?? 0);
    row.owned_area_m2 = ownedAreaM2;
    const nextCap = computeNextLandCap(
      row.land_cap_m2,
      earningsByBuilder.get(row.builder_id) ?? 0,
      ownedAreaM2,
    );
    if (nextCap !== row.land_cap_m2) {
      row.land_cap_m2 = nextCap;
      updates.push(db.prepare('UPDATE builders SET land_cap_m2 = ? WHERE builder_id = ?').bind(nextCap, row.builder_id));
    }
  }
  if (updates.length > 0) await db.batch(updates);
}

// Caps how many auctions a single GET /api/auctions call will resolve —
// without it, a burst of auctions all becoming due around the same time
// (e.g. many started with the same default 24h duration) would force one
// ordinary, public, unauthenticated page view into an unbounded chain of
// sequential resolveAuction writes, each its own SELECT + several-statement
// db.batch. ORDER BY ends_at means each call clears the oldest-due backlog
// first and always makes forward progress, so a large backlog still fully
// resolves over a few calls instead of ever blocking one call indefinitely.
const AUCTION_SWEEP_LIMIT = 25;

// #875: a raw-SQL mirror of auctionSettlementEventId (defined below,
// alongside the resume logic that actually relies on it) — matches its
// 'earnings-auction-<id>' format exactly, so this NOT EXISTS reads as
// "this auction transferred ownership but its settlement batch never
// ran". Kept in sync by hand (same pattern as LANDLET_RELEASED_VIA_AUCTION_SQL
// elsewhere in this file); needed here because the sweep query below has
// to find these rows without loading each one into JS first.
const AUCTION_UNSETTLED_TRANSFER_SQL = `(
  status = 'ended' AND winning_bid_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM higgles_earnings_events
    WHERE event_id = 'earnings-auction-' || auctions.auction_id
  )
)`;

// #968: a raw-SQL predicate for an auction whose resolution started
// (resolveAuction's guard flip stamps resolving_at) but was interrupted
// before any outcome was recorded: no winning_bid_id and no
// resolution_completed_at. Rows ended any other way (#809's sibling-auction
// end, legacy rows) have no resolving_at and are never matched. The
// staleness window keeps a sweep from racing a resolver that is merely
// still running; the real exclusion is resolveAuction's own atomic claim.
const AUCTION_RESOLUTION_STALE_MINUTES = 5;
const AUCTION_STUCK_RESOLUTION_SQL = `(
  status = 'ended' AND winning_bid_id IS NULL
  AND resolving_at IS NOT NULL AND resolution_completed_at IS NULL
  AND resolving_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${AUCTION_RESOLUTION_STALE_MINUTES} minutes')
)`;

// Sweeps up to AUCTION_SWEEP_LIMIT active-but-expired auctions (plus any
// stuck mid-settlement per #875 — see AUCTION_UNSETTLED_TRANSFER_SQL) and
// resolves each in turn. Called both from scheduled() (#770 — so an
// auction resolves even if nobody happens to view auctions after it
// expires) and at the top of the list endpoint below (so a shopper
// browsing auctions always sees current state without waiting for the
// next scheduled() run).
export async function resolveDueAuctions(db) {
  const { results } = await db.prepare(`
    SELECT * FROM auctions
    WHERE (status = 'active' AND ends_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       OR ${AUCTION_UNSETTLED_TRANSFER_SQL}
       OR ${AUCTION_STUCK_RESOLUTION_SQL}
    ORDER BY ends_at LIMIT ?
  `).bind(AUCTION_SWEEP_LIMIT).all();
  // #2289: isolate each auction's own resolution, same as
  // autoAuctionInactiveLandlets/warnInactiveLandletOwners' per-row try/catch
  // for their own sweeps -- this sweep is called uncaught from the public
  // GET /api/auctions list endpoint, and ORDER BY ends_at means a poisoned
  // auction is always first in line, so without isolation one throwing row
  // 500s the list endpoint for everyone and head-of-line-blocks every other
  // due auction behind it on every cron tick too (#71's exact symptom).
  for (const row of results) {
    try {
      await resolveAuction(db, row);
    } catch (err) {
      console.error('resolveDueAuctions: failed to resolve', row.auction_id, err);
    }
  }
}

// Single-auction version of the same check, used wherever one specific
// auction is already being read/acted on (GET one, place a bid, the
// explicit resolve endpoint) — avoids the full-table sweep above when
// only one row's state actually matters here. #875: also resumes a
// stuck mid-settlement auction on sight — resolveAuction's own resume
// branch no-ops cheaply (one SELECT) if it turns out already settled, so
// this is safe to check unconditionally rather than needing its own
// settlement-marker lookup here too.
export async function resolveAuctionIfDue(db, auction) {
  if (auction.status === 'ended' && auction.winning_bid_id) return resolveAuction(db, auction);
  // #968: resolveAuction's own atomic claim decides whether it's actually stale.
  if (auction.status === 'ended' && auction.resolving_at && !auction.resolution_completed_at) {
    return resolveAuction(db, auction);
  }
  if (auction.status !== 'active' || auction.ends_at > new Date().toISOString()) return auction;
  return resolveAuction(db, auction);
}

// The actual resolution: highest bidder wins and pays the seller (in
// higgles — see migrations/0045's own note on why bidding isn't
// balance-gated yet), or the land is released to greenbelt / stays with
// the seller depending on whether the starting bid was $0 ("explicit
// willingness to relinquish for free") — see docs/SPEC.md §5. Clearing
// the landlet's build on a transfer mirrors DELETE /api/builders/:id's
// own reasoning: a new owner gets the land, not the previous owner's
// stuff on it. The winning bidder keeping their own existing claimed
// landlet(s) is intentional (docs/SPEC.md §0/§5 — auctions are how a
// builder acquires *additional* already-claimed land) — see migration
// 0058 on why that no longer trips a UNIQUE constraint here.
// #875: deterministic (not crypto.randomUUID()) so resolveAuction can
// check for this row's existence to tell whether a given auction's
// settlement batch already ran — the resumability marker, not just a
// retry-key (contrast #869/#871's idempotency keys, which only need
// stability, never existence-checking).
export function auctionSettlementEventId(auctionId) {
  return `earnings-auction-${auctionId}`;
}

// #875: the seller-credit/build-cleanup/notification side effects for a
// confirmed winner — split out so both the normal resolution path and the
// crash-resume path below can build the exact same batch from a winning
// bid, whichever call actually determined it.
function buildAuctionWinnerSettlementStatements(db, auction, winner) {
  const auctionSaleNote = ledgerNote(db, auction.seller_builder_id, { kind: 'auction_sale', landletId: auction.landlet_id }); // #5912
  return [
    // #809: this transfer is the true, final say on who owns this landlet
    // now — but handleStartAuction's own atomic ownership re-check (added
    // for #809) only ever sees a consistent snapshot, never the exact
    // instant of *this* UPDATE. A new auction from the old seller can
    // still legitimately commit its own INSERT in the genuinely-still-
    // seller-owned window between this function's earlier status='ended'
    // write and this transfer, then get orphaned the moment this transfer
    // lands a beat later — the same "old owner's content surviving under
    // the new owner" shape the placed_instances/landlet_versions/
    // landlet_levels wipes just below already guard against, just for
    // auctions instead of build content. Ending any other still-active
    // auction on this same landlet here — the one place that already
    // knows, atomically, that ownership has genuinely just moved — closes
    // that residual gap regardless of exactly how the race landed.
    db.prepare(`
      UPDATE auctions SET status = 'ended', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE landlet_id = ? AND status = 'active' AND auction_id != ?
    `).bind(auction.landlet_id, auction.auction_id),
    db.prepare('DELETE FROM placed_instances WHERE landlet_id = ?').bind(auction.landlet_id),
    db.prepare('DELETE FROM landlet_versions WHERE landlet_id = ?').bind(auction.landlet_id),
    db.prepare('DELETE FROM landlet_levels WHERE landlet_id = ?').bind(auction.landlet_id),
    // #2508: same "new owner inherits the previous owner's stuff" cleanup
    // as the three deletes just above, for sold_out_markers -- missed when
    // #2068 introduced the table, after this cleanup shape was established.
    db.prepare('DELETE FROM sold_out_markers WHERE landlet_id = ?').bind(auction.landlet_id),
    // #5912: the seller's credit is named an auction sale in the balance history (the note brackets only this statement).
    auctionSaleNote.open,
    db.prepare(`
      UPDATE builders SET higgles_balance_cents = higgles_balance_cents + ? WHERE builder_id = ?
    `).bind(winner.amount_cents, auction.seller_builder_id),
    auctionSaleNote.close,
    // Land cap (docs/SPEC.md §3, migrations/0050) grows off a genuine
    // trailing-30-day earnings WINDOW, not the lifetime
    // higgles_balance_cents total above — this per-event ledger is what
    // makes that window computable later (see recomputeLandCap).
    // INSERT OR IGNORE: this same statement can run again on a resumed
    // settlement (#875) if a crash landed the transfer but not this
    // batch, then a second resume attempt somehow raced it — the
    // deterministic event_id makes a second insert a harmless no-op
    // instead of a PRIMARY KEY failure that would abort the whole batch.
    db.prepare(`
      INSERT OR IGNORE INTO higgles_earnings_events (event_id, builder_id, amount_cents) VALUES (?, ?, ?)
    `).bind(auctionSettlementEventId(auction.auction_id), auction.seller_builder_id, winner.amount_cents),
  ];
}

// #1122: split out of buildAuctionWinnerSettlementStatements above so its
// two notifications can be fired separately, after the real settlement
// batch commits, instead of atomically inside it — a self-delete race on
// either recipient used to roll back the whole settlement (ownership
// transfer, balance credit, earnings ledger included), not just fail to
// notify them.
function auctionWinnerNotifications(auction, winner) {
  return [
    { builderId: auction.seller_builder_id,
      message: `Your auction for ${auction.landlet_id} sold for ${formatCents(winner.amount_cents)} — credited to your higgles balance.`, kind: 'auctions' },
    { builderId: winner.bidder_builder_id,
      message: `You won the auction for ${auction.landlet_id} at ${formatCents(winner.amount_cents)}! It's yours to build on now.`, kind: 'auctions' },
  ];
}

async function resolveAuction(db, auction) {
  // #875: a previous call already recorded a winner (status='ended',
  // winning_bid_id set — both written atomically together below) but was
  // interrupted before the settlement batch above ran. Resume by
  // replaying just that batch for the already-determined winner, rather
  // than re-entering the candidate loop below — which would be wrong now,
  // since ownership and the balance debit have already happened.
  if (auction.status === 'ended' && auction.winning_bid_id) {
    const alreadySettled = await db.prepare('SELECT 1 FROM higgles_earnings_events WHERE event_id = ?')
      .bind(auctionSettlementEventId(auction.auction_id)).first();
    if (!alreadySettled) {
      const winner = await db.prepare('SELECT * FROM auction_bids WHERE bid_id = ?').bind(auction.winning_bid_id).first();
      await db.batch(buildAuctionWinnerSettlementStatements(db, auction, winner));
      await fireNotifications(db, auctionWinnerNotifications(auction, winner));
    }
    return db.prepare('SELECT * FROM auctions WHERE auction_id = ?').bind(auction.auction_id).first();
  }

  // Three separate call sites can all reach this for the same overdue
  // auction (resolveDueAuctions' sweep, resolveAuctionIfDue's per-request
  // check, and the explicit /resolve endpoint) — each on its own stale
  // read of the row. This conditional UPDATE is the actual atomic guard:
  // run alone, before any of the balance/ownership/notification
  // statements below, since D1's db.batch can't skip later statements
  // based on an earlier one's row count within the same call. Whichever
  // caller loses the race affects 0 rows here and returns the
  // already-resolved auction as-is — a harmless no-op, matching this
  // function's existing "resolving twice" contract, never double-running
  // the money-mutating side effects below. winning_bid_id is finalized
  // below, once the real winner (who may not be the top bid — see next
  // comment) is known, not here.
  if (auction.status === 'ended') {
    // #968: an earlier resolver stamped resolving_at and was interrupted
    // before recording any outcome. Atomically take over (live-evaluated
    // staleness + still-unfinished, so exactly one caller wins and a
    // still-running resolver is never raced), then re-enter the loop below,
    // which resumes from the per-bid markers instead of re-debiting.
    const claimed = await db.prepare(`
      UPDATE auctions SET resolving_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE auction_id = ? AND ${AUCTION_STUCK_RESOLUTION_SQL}
      RETURNING auction_id
    `).bind(auction.auction_id).first();
    if (!claimed) {
      return db.prepare('SELECT * FROM auctions WHERE auction_id = ?').bind(auction.auction_id).first();
    }
  } else {
    const guard = await db.prepare(`
      UPDATE auctions SET status = 'ended', resolving_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE auction_id = ? AND status = 'active'
    `).bind(auction.auction_id).run();
    if (guard.meta.changes === 0) {
      return db.prepare('SELECT * FROM auctions WHERE auction_id = ?').bind(auction.auction_id).first();
    }
  }

  // #629 (owner-confirmed, 2026-09-10): bidding's own held-balance/land-cap
  // check (handleAuctionBids) is only a best-effort, non-atomic-across-
  // auctions pre-check — this is the real, atomic enforcement. Walk bids
  // highest-first, atomically debiting each candidate's higgles balance
  // and confirming their land cap still covers this landlet, before ever
  // crediting the seller — the first candidate who can actually afford it
  // wins. A candidate who can't (their balance/cap changed since bidding,
  // e.g. another of their own auctions resolved first in the same sweep)
  // is skipped with zero side effects, never crediting a seller with money
  // that was never really debited from anyone.
  const { results: candidates } = await db.prepare(`
    SELECT * FROM auction_bids WHERE auction_id = ? ORDER BY amount_cents DESC, created_at
  `).bind(auction.auction_id).all();
  const auctionedLandlet = await db.prepare('SELECT area_m2 FROM landlets WHERE landlet_id = ?').bind(auction.landlet_id).first();

  // #883: notifyOfNewBid only ever tells the *previous* highest bidder
  // they've been outbid, at bid-placement time — so every candidate below
  // the eventual winner already learned they lost, except the one who was
  // still the standing-highest bid right up until resolution and got
  // skipped here (balance/cap changed since bidding). Nobody outbid them,
  // so they never got an outbid notification, and none of the resolution
  // branches below notify anyone but the seller — collect skipped
  // candidates as we go so each one gets told they lost, same discipline
  // this file already applies to every other state-changing event.
  const skippedCandidateBuilderIds = [];
  let winner = null;
  for (const candidate of candidates) {
    // #968: per-bid markers make this loop resumable. 'skipped' bids from an
    // interrupted earlier run stay skipped (and are re-notified exactly once,
    // since notifications only fire after the completion marker lands);
    // a 'debited' bid is never debited again, we go straight to its transfer
    // attempt. The marker write and the debit ride in one batch tied by a
    // fresh token, so a replay (marker already set -> 0 rows) can't debit.
    if (candidate.resolution === 'skipped') {
      skippedCandidateBuilderIds.push(candidate.bidder_builder_id);
      continue;
    }
    if (candidate.resolution !== 'debited') {
      const token = crypto.randomUUID();
      // #5912: the debit is named in the higgle history (`bid_held`, with the bid); the note goes in just before the statements and out
      // just after, in the same batch, and no statement, guard or order of them changes.
      const heldStatements = [
        db.prepare(`
          UPDATE auction_bids SET resolution = 'debited', resolution_token = ?
          WHERE bid_id = ? AND resolution IS NULL
            AND (SELECT higgles_balance_cents FROM builders WHERE builder_id = ?) >= ?
        `).bind(token, candidate.bid_id, candidate.bidder_builder_id, candidate.amount_cents),
        db.prepare(`
          UPDATE builders SET higgles_balance_cents = higgles_balance_cents - ?
          WHERE builder_id = ? AND higgles_balance_cents >= ?
            AND EXISTS (SELECT 1 FROM auction_bids WHERE bid_id = ? AND resolution = 'debited' AND resolution_token = ?)
        `).bind(candidate.amount_cents, candidate.bidder_builder_id, candidate.amount_cents, candidate.bid_id, token),
      ];
      const heldBatch = withLedgerNote(db, candidate.bidder_builder_id, { kind: 'bid_held', bidId: candidate.bid_id }, heldStatements);
      const marked = (await db.batch(heldBatch))[heldBatch.indexOf(heldStatements[0])];
      if (marked.meta.changes === 0) {
        await db.prepare(`UPDATE auction_bids SET resolution = 'skipped' WHERE bid_id = ? AND resolution IS NULL`)
          .bind(candidate.bid_id).run();
        skippedCandidateBuilderIds.push(candidate.bidder_builder_id);
        continue;
      }
    }

    // #785: a plain recomputeLandCap() read-then-compare here (like the
    // balance check above uses a conditional UPDATE, not a read-then-
    // compare) would let two auctions the same builder is concurrently
    // winning each read the other's pre-transfer owned area and both pass
    // — the same stale-snapshot shape #489/#629 already closed for bid
    // placement (handleAuctionBids' own atomic INSERT ... WHERE, a few
    // hundred lines up), just never applied here too. Folding the live
    // land-cap re-derivation into the ownership transfer's own WHERE
    // clause makes the transfer itself the atomic gate: it only lands if
    // this candidate is still under cap the instant it's written, exactly
    // mirroring that INSERT's subquery shape. Run standalone (not
    // deferred into the settlement batch below) for the same reason the
    // balance debit above is standalone — D1's db.batch can't branch on
    // an earlier statement's row count within the same call, and the next
    // candidate needs to know *now* whether to be tried. Bundled with the
    // winning_bid_id write in the same batch (#875) — db.batch is
    // atomic across its statements, so the two can now never land
    // separately; a crash between them used to leave the landlet
    // transferred with no record of who won it, and no way for a retry
    // to tell (the top-of-function guard above only fires while
    // status='active', which it no longer is once this point is reached).
    const [transferred] = await db.batch([
      db.prepare(`
        UPDATE landlets
        SET owner_builder_id = ?, active_version_id = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE landlet_id = ?
          AND (
            SELECT b.land_cap_m2 FROM builders b WHERE b.builder_id = ?
          ) + ? >= (
            ?
            + COALESCE((
                SELECT SUM(area_m2) FROM landlets AS owned
                WHERE owned.owner_builder_id = ? AND owned.status = 'claimed'
                  AND NOT ${LANDLET_RELEASED_VIA_AUCTION_SQL}
              ), 0)
            + COALESCE((
                SELECT SUM(ll.cap_consumed_m2) FROM landlet_levels ll
                JOIN landlets AS owned ON owned.landlet_id = ll.landlet_id
                WHERE owned.owner_builder_id = ? AND owned.status = 'claimed'
                  AND NOT ${LANDLET_RELEASED_VIA_AUCTION_SQL}
              ), 0)
          )
      `).bind(
        candidate.bidder_builder_id, auction.landlet_id,
        candidate.bidder_builder_id, LAND_CAP_DISPLAY_ROUNDING_BUFFER_M2,
        auctionedLandlet.area_m2, candidate.bidder_builder_id, candidate.bidder_builder_id,
      ),
      // Guarded by re-checking the landlet's owner within this same
      // transaction, rather than re-running the cap formula above
      // unconditionally — after the transfer statement lands, this
      // landlet itself would start counting toward the candidate's own
      // "owned" sum, silently changing what that formula means if it
      // were duplicated verbatim here. A batch statement's WHERE always
      // sees the preceding statement's already-applied effect (D1 runs a
      // batch's statements sequentially in one transaction), so this
      // only matches when the transfer just above genuinely landed.
      db.prepare(`
        UPDATE auctions SET winning_bid_id = ?
        WHERE auction_id = ?
          AND EXISTS (SELECT 1 FROM landlets WHERE landlet_id = ? AND owner_builder_id = ?)
      `).bind(candidate.bid_id, auction.auction_id, auction.landlet_id, candidate.bidder_builder_id),
    ]);
    if (transferred.meta.changes === 0) {
      // #968: refund gated on the bid still being 'debited' and flipped to
      // 'skipped' in the same atomic batch, so a refund can't repeat.
      // #5912: named `bid_returned` in the higgle history, with the bid.
      await db.batch(withLedgerNote(db, candidate.bidder_builder_id, { kind: 'bid_returned', bidId: candidate.bid_id }, [
        db.prepare(`
          UPDATE builders SET higgles_balance_cents = higgles_balance_cents + ?
          WHERE builder_id = ?
            AND EXISTS (SELECT 1 FROM auction_bids WHERE bid_id = ? AND resolution = 'debited')
        `).bind(candidate.amount_cents, candidate.bidder_builder_id, candidate.bid_id),
        db.prepare(`UPDATE auction_bids SET resolution = 'skipped' WHERE bid_id = ? AND resolution = 'debited'`)
          .bind(candidate.bid_id),
      ]));
      skippedCandidateBuilderIds.push(candidate.bidder_builder_id);
      continue;
    }
    winner = candidate;
    break;
  }

  // #966: nothing stops the same builder from placing more than one
  // (increasing) bid on this auction (handleAuctionBids only requires a new
  // bid to beat the current highest, never checks for an existing bid from
  // the same builder), so skippedCandidateBuilderIds can end up containing
  // the eventual winner's own id -- an earlier, higher bid from them got
  // skipped here before a later, lower bid of theirs went on to win below.
  // Deduping (a builder can genuinely have two losing bids too, which would
  // otherwise queue two near-identical notifications) and excluding the
  // winner is what keeps this from sending them both "you did not win this
  // auction" and "you won the auction" for the same resolution.
  const skipNotifyBuilderIds = [...new Set(skippedCandidateBuilderIds)]
    .filter((builderId) => builderId !== winner?.bidder_builder_id);
  // #1122: mutation statements and notifications are now collected
  // separately — statements still batch atomically together, but
  // notifications fire afterward via fireNotifications, outside that batch
  // (see notificationStatement's own comment for why: a losing-candidate or
  // seller/winner self-delete race used to be able to roll back the whole
  // settlement/cleanup batch, not just fail to notify them).
  const statements = [];
  const pendingNotifications = skipNotifyBuilderIds.map((builderId) => ({
    builderId,
    message: `Your bid on ${auction.landlet_id} could no longer be honored and was skipped — you did not win this auction.`,
  }));
  if (winner) {
    // Ownership (and winning_bid_id) were already transferred above,
    // atomically gated on the winner's land cap — only the build-cleanup
    // and money side effects remain, safe to batch together now that the
    // transfer is confirmed to have actually landed.
    statements.push(...buildAuctionWinnerSettlementStatements(db, auction, winner));
    pendingNotifications.push(...auctionWinnerNotifications(auction, winner));
  } else if (candidates.length === 0 && auction.starting_bid_cents === 0) {
    statements.push(
      // #809: same reasoning as the winner branch above — this release
      // to greenbelt is the true, final say on this landlet's ownership
      // changing (to none at all), so any other active auction a
      // concurrent request managed to create on it needs ending here too.
      db.prepare(`
        UPDATE auctions SET status = 'ended', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE landlet_id = ? AND status = 'active' AND auction_id != ?
      `).bind(auction.landlet_id, auction.auction_id),
      db.prepare('DELETE FROM placed_instances WHERE landlet_id = ?').bind(auction.landlet_id),
    );
    // #1257 (owner-confirmed): an inactivity-triggered release gets a
    // gentler cleanup than a voluntary $0 auction's own no-bid release —
    // the builder didn't choose this, so their version history is
    // archived (moved off the landlet, keyed to them instead — see
    // migrations/0140's own comment for why a bare skip-the-delete isn't
    // safe) rather than destroyed outright. A voluntary $0 auction is an
    // explicit, deliberate "give this away for free" choice, so it keeps
    // the original full wipe.
    if (auction.inactivity_triggered) {
      statements.push(
        db.prepare(`
          INSERT INTO archived_landlet_versions (version_id, builder_id, source_landlet_id, version_number, name, metadata_json, created_at)
          SELECT version_id, ?, landlet_id, version_number, name, metadata_json, created_at
          FROM landlet_versions WHERE landlet_id = ?
        `).bind(auction.seller_builder_id, auction.landlet_id),
        db.prepare(`
          INSERT INTO archived_version_instances
            (version_id, source_instance_id, template_id, x_m, y_m, z_m, rotation_x_rad, rotation_y_rad, rotation_z_rad, label, crop_json, scale, is_community_sign, is_community_calendar, group_id, bundle_id)
          SELECT vi.version_id, vi.source_instance_id, vi.template_id, vi.x_m, vi.y_m, vi.z_m,
                 vi.rotation_x_rad, vi.rotation_y_rad, vi.rotation_z_rad, vi.label, vi.crop_json, vi.scale,
                 vi.is_community_sign, vi.is_community_calendar, vi.group_id, vi.bundle_id
          FROM version_instances vi
          JOIN landlet_versions v ON v.version_id = vi.version_id
          WHERE v.landlet_id = ?
        `).bind(auction.landlet_id),
      );
    }
    statements.push(
      // Deletes every landlet_versions row either way — the branch above
      // has already archived them first when inactivity_triggered, so
      // this is a straight cascade-cleanup of the now-copied originals,
      // not a loss. version_instances cascades via its own FK.
      db.prepare('DELETE FROM landlet_versions WHERE landlet_id = ?').bind(auction.landlet_id),
      db.prepare('DELETE FROM landlet_levels WHERE landlet_id = ?').bind(auction.landlet_id),
      // #2508: same "new owner inherits the previous owner's stuff" cleanup
      // as the two deletes just above, for sold_out_markers -- missed when
      // #2068 introduced the table, after this cleanup shape was established.
      db.prepare('DELETE FROM sold_out_markers WHERE landlet_id = ?').bind(auction.landlet_id),
      db.prepare(`
        UPDATE landlets
        SET status = 'greenbelt', owner_builder_id = NULL, active_version_id = NULL,
            claimable_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE landlet_id = ?
      `).bind(auction.landlet_id),
    );
    pendingNotifications.push({
      builderId: auction.seller_builder_id,
      message: `Your auction for ${auction.landlet_id} ended with no bids and was released to greenbelt, as you specified with its $0 starting bid.`,
    });
  } else if (candidates.length > 0) {
    pendingNotifications.push({
      builderId: auction.seller_builder_id,
      message: `Your auction for ${auction.landlet_id} ended with no bidder able to cover their bid — you keep the lándlet.`,
    });
  } else {
    pendingNotifications.push({
      builderId: auction.seller_builder_id,
      message: `Your auction for ${auction.landlet_id} ended with no bids — you keep the lándlet.`,
    });
  }
  if (winner) {
    if (statements.length > 0) await db.batch(statements);
  } else {
    // #968: the completion marker rides first in the same atomic batch as
    // the no-winner outcome; notifications fire only if this call is the
    // one that landed it, so a resumed/duplicate resolver never re-notifies.
    const results = await db.batch([
      db.prepare(`
        UPDATE auctions SET resolution_completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE auction_id = ? AND resolution_completed_at IS NULL
      `).bind(auction.auction_id),
      ...statements,
    ]);
    if (results[0].meta.changes === 0) {
      return db.prepare('SELECT * FROM auctions WHERE auction_id = ?').bind(auction.auction_id).first();
    }
  }
  await invalidateFarPlacementsForLandlets(db, [auction.landlet_id]); // #4147: a transfer or release empties what far view drew
  await fireNotifications(db, pendingNotifications);
  return db.prepare('SELECT * FROM auctions WHERE auction_id = ?').bind(auction.auction_id).first();
}

// #1492: used to build the string manually via a template literal, which
// never inserts a thousands separator -- unlike formatDollarsForPriceInput
// (src/main.js), the one money formatter in this app that already used
// toLocaleString. A real amount like TAX_REPORTING_THRESHOLD_CENTS
// ($20,000) rendered as "$20000.00".
// Exported for worker/lib/purchase-creation.js (#2614, sold-out-sweep
// notifications and commission-credit emails), worker/lib/seller-payouts-tax.js
// (#2619, handleBuilderRedeem), and worker/lib/auctions.js (#2538) -- also
// still used directly here throughout the file for user-facing error
// messages.
export function formatCents(cents) {
  return formatMoneyCents(cents); // #4681: the one formatter, shared/money.js
}

// Same "growth is earned, never purchased" reasoning as PURCHASE_MAX_QUANTITY
// (worker/lib/purchase-creation.js, #2614), applied to priceCents/
// startingBidCents/a bid's amountCents here: with no upper bound, a seller
// could set an astronomical priceCents on their own catalog template and
// self-purchase it once to mint an arbitrary higgles_balance_cents/
// higgles_earnings_events credit, and the same hole exists on auction bids.
// $1,000,000 (in cents) stays generous for this dev-mode play economy while
// ruling out that abuse and, just as importantly, keeping every stored
// value within Number.isSafeInteger range so it can never silently lose
// precision once persisted. #2614 and #2600 each duplicated this into
// worker/lib/purchase-creation.js and worker/lib/catalog.js respectively
// (same #1978 function/class-binding-only constraint as those modules' own
// D1_MAX_BOUND_PARAMETERS) -- this declaration here stays the source of
// truth, since it's genuinely shared well beyond either (this file's own
// nonnegativeInteger below, used by auction bids among others).
const MAX_MONEY_CENTS = 100_000_000;

// Exported for worker/lib/auctions.js (#2538) and worker/lib/seller-payouts-
// tax.js (#2619) -- handleBuilderRedeem needs this same validator (also
// still used directly here by several unrelated call sites -- offers,
// instances, land-candidates).
export function nonnegativeInteger(value, field) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0 || number > MAX_MONEY_CENTS) {
    throw new HttpError(`${field} must be a non-negative integer no greater than ${MAX_MONEY_CENTS}`, 400);
  }
  return number;
}

export function sellerFromRow(row) {
  return {
    sellerId: row.seller_id,
    label: row.label,
    acceptsTab: row.accepts_tab !== 0, // #5135: may this seller's digital products under the card minimum be bought on a tab
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Unlike handleMyBuilder, this get-or-create IS the primary way a seller
// profile comes to exist — selling stays deliberately opt-in/lazy (see
// migrations/0054's own comment), not auto-created at signup the way a
// builder profile is.
// Exported for worker/lib/seller-payouts-tax.js (#2619) -- its own
// handleSellerPayouts/handleBuilderRedeem handlers need this same
// get-or-create (also still used directly here by handleMySeller/
// requireSessionSeller and the Stripe-onboarding handlers above).
export async function getOrCreateSellerForUser(db, user) {
  // #946: same INSERT OR IGNORE + unconditional re-read fix as
  // getOrCreateBuilderForUser above — this side is more exposed since
  // this get-or-create IS the primary way a seller profile is created
  // (see this function's own comment above), not just a defensive
  // fallback.
  const sellerId = `seller-${crypto.randomUUID()}`;
  await db.prepare('INSERT OR IGNORE INTO sellers (seller_id, label, user_id) VALUES (?, ?, ?)')
    .bind(sellerId, user.username, user.user_id).run();
  return db.prepare('SELECT * FROM sellers WHERE user_id = ?').bind(user.user_id).first();
}

// Same reasoning as requireSessionBuilder (worker/lib/auth.js), for
// seller-owned mutations -- stays here since getOrCreateSellerForUser is
// seller-domain logic with its own cross-cutting import sites
// (worker/lib/seller-profile.js, reputation.js, catalog.js,
// purchase-lifecycle.js, seller-payouts-tax.js, auctions.js, land-cap.js),
// same shared-helper shape worker/lib/auth.js's own assertVerified comment
// already documents neutrally. Exported for worker/lib/reputation.js
// (#2532) -- handleProductReviews' own seller-moderation DELETE branch
// needs this same auth-chain gate.
export async function requireSessionSeller(request, db) {
  const user = await requireCurrentUser(request, db);
  assertVerified(user);
  return getOrCreateSellerForUser(db, user);
}

// Real accounts (migrations/0053_users_auth.sql) — the first genuinely
// unforgeable identity in this app. Everything below is scoped to this
// one concern: prove an email is real, prove a password is correct, and
// hand back a session cookie. requireSessionBuilder (worker/lib/auth.js)/
// requireSessionSeller above (and every ownership check built on them
// throughout this file) are what actually put that unforgeable identity
// to work.

const PBKDF2_ITERATIONS = 100000; // see the migration's own comment on why this is tunable per-hash, not global
// #2542: SESSION_TTL_MS/EMAIL_VERIFICATION_TTL_MS/PASSWORD_RESET_TTL_MS/
// FAILED_LOGIN_LOCK_THRESHOLD/FAILED_LOGIN_LOCK_DURATION_MS all moved to
// worker/lib/auth-routes.js (each exclusively used by handlers that moved
// there) -- see that module's own header comment. PBKDF2_ITERATIONS stays
// here since hashPassword (also staying, see above) depends on it.

// checkRateLimit only ever prunes the one bucket it's currently checking —
// a bucket that's hit once and never revisited (e.g. signup/reset attempts
// against an email nobody retries) has no other code path that deletes its
// rows, so rate_limit_events grows unbounded over time. Sessions and
// verification/reset tokens have the same shape of gap: nothing sweeps
// them once they expire unless a user happens to hit logout or the
// password-reset flow again. Run from scheduled() below on the same cron
// as autoGrowWorldIfNeeded so none of this needs its own trigger.
async function pruneExpiredAuthState(db) {
  const cutoff = Date.now() - RATE_LIMIT_WINDOW_MS;
  await db.batch([
    db.prepare('DELETE FROM rate_limit_events WHERE created_at < ?').bind(cutoff),
    // #4542: a counter whose window has passed is dead weight.
    db.prepare('DELETE FROM rate_limit_counters WHERE window_start < ?').bind(cutoff),
    db.prepare("DELETE FROM sessions WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"),
    db.prepare("DELETE FROM email_verification_tokens WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"),
    db.prepare("DELETE FROM password_reset_tokens WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"),
    db.prepare("DELETE FROM email_change_undos WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')"), // #4866
    // Defense-in-depth alongside handleModelUpload's own inline prune —
    // covers the case where a reservation is abandoned (a crashed
    // request) and no further upload ever arrives to trigger that inline
    // cleanup itself.
    db.prepare('DELETE FROM model_upload_reservations WHERE created_at < ?')
      .bind(Date.now() - MODEL_UPLOAD_RESERVATION_TIMEOUT_MS),
  ]);
}

// #1101 (sub-issue of #1095, multiplayer presence): avatar_presence (#1097)
// is live state upserted on every position report (#1098) -- nothing else
// ever deletes a row once a builder stops reporting (closed the tab, lost
// connectivity), so without this sweep the table accumulates one permanent
// row per builder who has ever gone online. #1099's GET endpoint already
// excludes a stale row from its own response at read time, on a much
// shorter window (that's "is this builder visibly online right now" --
// see its own staleness threshold); this is the complementary physical
// cleanup on a longer window, since its only job is keeping the table from
// growing unbounded, not hiding a briefly-stale builder from someone
// else's GET response. Mirrors autoAuctionInactiveLandlets' own
// `new Date(Date.now() - ...).toISOString()` cutoff pattern against a
// TEXT timestamp column.
const AVATAR_PRESENCE_STALE_CLEANUP_MS = 5 * 60 * 1000;

export async function pruneStaleAvatarPresence(db) {
  const cutoff = new Date(Date.now() - AVATAR_PRESENCE_STALE_CLEANUP_MS).toISOString();
  await db.prepare('DELETE FROM avatar_presence WHERE updated_at < ?').bind(cutoff).run();
}

// #2779 (sub-issue of #2777): nearby_chat_messages (migrations/0155) is
// deliberately ephemeral, same "no persistence requirement beyond what's
// needed for the polling window" reasoning as avatar_presence above --
// mirrors that table's own cleanup shape exactly, just a longer window
// since a chat message someone's still reading needs to survive longer
// than a position report's own much shorter "are they even still online"
// check (#1099) does.
const NEARBY_CHAT_MESSAGE_STALE_CLEANUP_MS = 30 * 60 * 1000;

export async function pruneStaleNearbyChatMessages(db) {
  const cutoff = new Date(Date.now() - NEARBY_CHAT_MESSAGE_STALE_CLEANUP_MS).toISOString();
  await db.prepare('DELETE FROM nearby_chat_messages WHERE created_at < ?').bind(cutoff).run();
}

// #2817 (sub-issue of #2780, itself sub-issue of #2777): voice_signaling_messages
// (migrations/0157) is only useful for the few seconds a WebRTC connection is
// being negotiated -- a much shorter-lived purpose than a nearby chat message
// someone might still be reading, so this window is tighter than
// NEARBY_CHAT_MESSAGE_STALE_CLEANUP_MS above.
const VOICE_SIGNAL_MESSAGE_STALE_CLEANUP_MS = 2 * 60 * 1000;

export async function pruneStaleVoiceSignalingMessages(db) {
  const cutoff = new Date(Date.now() - VOICE_SIGNAL_MESSAGE_STALE_CLEANUP_MS).toISOString();
  await db.prepare('DELETE FROM voice_signaling_messages WHERE created_at < ?').bind(cutoff).run();
}

// #3120: friend_voice_channel_members (migrations/0159) had no cleanup, so a
// member who closed the tab stayed in the channel forever (see migration
// 0186). A member's own GET /voice/friend-channels poll refreshes
// last_seen_at about once a minute; the window is well above that, and above
// how long a backgrounded tab's throttled timers can go quiet.
const FRIEND_VOICE_CHANNEL_MEMBER_STALE_CLEANUP_MS = 5 * 60 * 1000;

export async function pruneStaleFriendVoiceChannelMembers(db) {
  const cutoff = new Date(Date.now() - FRIEND_VOICE_CHANNEL_MEMBER_STALE_CLEANUP_MS).toISOString();
  await db.prepare('DELETE FROM friend_voice_channel_members WHERE COALESCE(last_seen_at, joined_at) < ?').bind(cutoff).run();
}

// #1135: production D1 (users, builders, purchases, balances, ...) has no
// backup anywhere outside Cloudflare's own copy -- if the account were
// ever suspended or lost, that data would be gone with no recovery path.
// This is the mechanical half of a real fix: a scheduled JSON dump of
// every real table into its own R2 bucket, kept within this project's
// existing Cloudflare-free-tier-compatible convention (no new owner-
// provisioned external credentials required to ship something today).
// It does not fully close the "Cloudflare account itself is lost" case --
// a copy that lives entirely inside the same account doesn't survive that
// specific scenario -- see this change's own PR description for why that
// residual risk is flagged rather than silently treated as solved.
//
// Must stay in sync with wrangler.jsonc's own second cron entry -- that
// file's own comment points back here.
const DB_BACKUP_CRON_EXPRESSION = '0 3 * * *';
// Daily backups, so 14 is exactly two weeks of history -- comfortably
// enough to recover from "a mistake landed and nobody noticed for a few
// days" without the bucket (or its small free-tier allowance) growing
// unbounded.
const DB_BACKUP_RETENTION_COUNT = 14;
const DB_BACKUP_KEY_PREFIX = 'backups/';

// The pure "what does a backup contain" half, kept separate from the R2
// put/retention side below so a test can assert on the dump's own shape
// without needing a real R2 binding. sqlite's own bookkeeping tables and
// D1's own d1_migrations are excluded -- that schema history already
// lives in migrations/*.sql, not in a data backup. Table names come
// straight from sqlite_master (this database's own catalog), never from
// any external input, so interpolating them into each SELECT -- the only
// way to reference a table name at all, since SQL has no parameter
// placeholder for an identifier -- carries no injection risk here.
export async function buildDatabaseBackup(db) {
  const { results: tableRows } = await db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations'
    ORDER BY name
  `).all();
  const tables = {};
  for (const { name } of tableRows) {
    const { results } = await db.prepare(`SELECT * FROM "${name}"`).all();
    tables[name] = results;
  }
  return { generatedAt: new Date().toISOString(), tables };
}

export async function backupDatabaseToR2(env) {
  if (!env.DB_BACKUPS || !env.DB) return;
  const dump = await buildDatabaseBackup(env.DB);
  const key = `${DB_BACKUP_KEY_PREFIX}${dump.generatedAt.replace(/[:.]/g, '-')}.json`;
  await env.DB_BACKUPS.put(key, JSON.stringify(dump), { httpMetadata: { contentType: 'application/json' } });
  await pruneOldDatabaseBackups(env.DB_BACKUPS);
}

// Keeps only the DB_BACKUP_RETENTION_COUNT most recent backups. R2 key
// names here sort lexicographically in the same order as the ISO-derived
// timestamps they're built from, so an explicit string sort is enough to
// find the oldest ones -- unlike #848's own cleanupUnreferencedModels
// (whose cleanup is best-effort either way), retention correctness here
// depends on that ordering, so it's sorted explicitly rather than trusted
// to list()'s own (unspecified) return order.
export async function pruneOldDatabaseBackups(bucket) {
  const keys = [];
  let cursor;
  do {
    const listing = await bucket.list({ prefix: DB_BACKUP_KEY_PREFIX, cursor, limit: 1000 });
    for (const object of listing.objects) keys.push(object.key);
    cursor = listing.truncated ? listing.cursor : undefined;
  } while (cursor);
  keys.sort();
  const toDelete = keys.slice(0, Math.max(0, keys.length - DB_BACKUP_RETENTION_COUNT));
  if (toDelete.length > 0) await bucket.delete(toDelete);
}

// A random, high-entropy (256-bit) opaque value — used both for session
// tokens (the raw value a browser's cookie carries) and for email-
// verification/password-reset tokens (the raw value a link's query string
// carries). Only ever stored server-side as a SHA-256 hash (see sha256Hex
// below and each table's own token_hash column) — see
// migrations/0053_users_auth.sql for why.
// Exported for worker/lib/auth-routes.js (#2542) -- also called from this
// file's own delivery-confirmation token flow below, so it stays here
// rather than moving with the auth routes themselves.
export function generateToken() {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

// Self-describing `pbkdf2$<iterations>$<saltHex>$<hashHex>` format (see
// the migration's own comment) computed via the Workers runtime's native
// Web Crypto PBKDF2 support — no dependency, no WASM build needed the way
// bcrypt/scrypt would require here.
// Exported for worker/lib/auth-routes.js (#2542) -- also called from
// cascadeDeleteAccount's own password-revocation hash below, so it stays
// here rather than moving with handleSignup/handleResetPassword.
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, key, 256,
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(bits))}`;
}

// #2542: verifyPassword moved to worker/lib/auth-routes.js (used only by
// handlers that moved there) -- see that module's own header comment.

// #771: not a real password's derivation, ever compared against a real
// account — exists only so handleLogin's no-such-user path can burn the
// same PBKDF2 cost a real verifyPassword call would, so response latency
// doesn't let an attacker enumerate registered emails despite the
// identical response body/status that path already returns.
const DUMMY_PASSWORD_HASH = `pbkdf2$${PBKDF2_ITERATIONS}$${'00'.repeat(16)}$${'00'.repeat(32)}`;
// #2542: DUMMY_PASSWORD_HASH itself can't be a named export of this file --
// workerd requires every named export of the main Worker entry module to
// be a function/class binding, not a plain value (#1978, same constraint
// worker/lib/builder-profile.js's own comment documents for
// D1_MAX_BOUND_PARAMETERS) -- exported as a getter instead, for
// worker/lib/auth-routes.js's own handleLogin to call.
export function dummyPasswordHash() {
  return DUMMY_PASSWORD_HASH;
}

// Exported for worker/lib/auth-routes.js (#2542) -- also used by
// handleGrantAdmin/handleRevokeAdmin/handleSuspendAccount/
// handleUnsuspendAccount/handleSuspensionStatus (#2529, now in
// worker/lib/account-moderation.js, importing this back from here), so it
// stays here rather than moving with the signup/login routes.
export function normalizeEmail(value) {
  return stringValue(value, 'email').toLowerCase();
}

// #2542: canonicalizeEmail/EMAIL_PATTERN/emailValue/passwordValue/
// usernameValue all moved to worker/lib/auth-routes.js (each exclusively
// used by handlers that moved there) -- see that module's own header
// comment.

// Exported for worker/lib/stripe.js (#2541) and worker/lib/account-
// moderation.js (#2529) -- both need this same user-row shape for their
// response bodies.
export function userFromRow(row) {
  return {
    userId: row.user_id,
    email: row.email,
    username: row.username,
    emailVerified: row.email_verified_at !== null,
    isAdmin: Boolean(row.is_admin),
    ageAttested: row.age_attested_at !== null,
    trustTier: row.trust_tier,
    cardFunding: row.card_funding,
    taxFormType: row.tax_form_type,
    taxFormCompletedAt: row.tax_form_completed_at,
    // #3763: null until the person chooses; true means the opening-screen tips are off.
    loadingTipsOff: row.loading_tips_off === null || row.loading_tips_off === undefined ? null : row.loading_tips_off === 1,
    // #3657: true once the person has been through the first-visit hints (walk, look, fly).
    firstHintsDone: row.first_hints_done === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// #2542: createSession/sessionCookieHeader/clearSessionCookieHeader all
// moved to worker/lib/auth-routes.js (each exclusively used by handlers
// that moved there) -- see that module's own header comment.

// Neither `new URL(request.url).origin` nor the raw `Host` header can be
// trusted here — confirmed by hand: curling
// `http://localhost:8787/api/auth/signup`, even with an explicit `-H
// "Host: something-else"` override, still came back with a `devVerifyUrl`
// pointing at `higglehaven.com`. `wrangler dev --local` fully simulates
// this project's configured custom-domain `routes` (wrangler.jsonc),
// rewriting both the effective request URL *and* the Host header the
// Worker sees to match production before the Worker code ever runs — so
// there is no way to recover "what host did this request really arrive
// at" from inside the Worker in local dev. An explicit, configured base
// URL sidesteps the whole problem instead of fighting it: `APP_BASE_URL`
// is an optional Worker var/secret (never committed) that overrides the
// default; unset, it falls back to this app's one real production
// address, matching wrangler.jsonc's own `routes`. Local dev sets
// `APP_BASE_URL=http://localhost:8787` in `.dev.vars` (gitignored,
// wrangler's standard mechanism for exactly this kind of local-only
// override) so links built here are actually reachable while testing.
// Exported for worker/lib/didit.js (#2541) -- its own session-create
// handler needs this for the Didit callback URL.
export function appBaseUrl(env) {
  return env.APP_BASE_URL || 'https://higglehaven.com';
}

// #2212: no server-side HTML-escaping helper existed anywhere in this file
// before this -- the several escapeHtml() implementations elsewhere in this
// repo (public/admin-dashboard.html, admin-control-room.html, admin-action-
// log.html) are each a local, browser-only function, unreachable from here.
// Needed because an email's own `html` body can carry free-text, seller-
// supplied content (e.g. a catalog template's name) that was never
// validated for HTML-safety on the way in.
export function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// Resend's REST API (https://resend.com/docs/api-reference/emails/send-email)
// — chosen for a simple, well-documented API and a free tier generous
// enough for this stage. Returns quietly (no email actually sent) whenever
// env.RESEND_API_KEY isn't configured (a Worker secret, set via
// `wrangler secret put RESEND_API_KEY`, never committed — same pattern
// ACCESS_PASSPHRASE above already uses), so local dev and the automated
// test suite — neither of which ever configures it — never attempt a real
// network call. Callers fall back to returning the raw verify/reset link
// directly in the API response in that case (see handleSignup/
// handleRequestPasswordReset), the same "dev-mode" spirit already used
// throughout this codebase, so the whole flow stays fully testable
// without a real email provider.
// Exported for worker/lib/auth-routes.js (#2542) -- also called from this
// file's own scheduled()-driven migration-drift alert email below, so it
// stays here rather than moving with the auth routes themselves.
export async function sendEmail(env, { to, subject, html, text }) {
  if (!env.RESEND_API_KEY) return false;
  ({ html, text } = withLegalFooter(env, appBaseUrl(env), { html, text }));
  // #1283: fetch itself can reject (DNS failure, connection reset, TLS
  // error, timeout) rather than merely resolving with a non-2xx response —
  // every caller treats this function as best-effort and never wraps it in
  // its own try/catch, so that has to be true here too, not just for the
  // HTTP-level failure the !response.ok branch below already handles.
  let response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_FROM || 'higglehaven <no-reply@higglehaven.com>', to: [to], subject, html, text }),
    });
  } catch (error) {
    console.error('Resend send failed', error);
    return false;
  }
  if (!response.ok) {
    console.error('Resend send failed', response.status, await response.text().catch(() => ''));
    return false;
  }
  return true;
}


// ---- Stripe Connect (Custom accounts) — #452, first leaf under #347's
// real-money payment processing. Owner-confirmed account type (see #347's
// comments): Stripe is entirely invisible to the seller, higglehaven
// builds 100% of the onboarding UI itself and submits collected KYC info
// straight to Stripe's Accounts API. Same guarded-secret shape sendEmail/
// RESEND_API_KEY established above, except unlike a best-effort
// notification email, a seller mid-onboarding needs to actually know it
// didn't go through — so stripeConfigured is checked explicitly by the
// route handler below and returns a real error, not a silent no-op.
// Exported for worker/lib/stripe.js (#2541) -- its own card-setup/confirm
// handlers need this same guarded-secret check.
export function stripeConfigured(env) {
  return !!env.STRIPE_SECRET_KEY;
}

// Stripe's REST API takes application/x-www-form-urlencoded bodies with
// bracket-notation nesting for nested objects/arrays (e.g.
// individual[dob][day]=12), not JSON — this flattens a plain JS object
// into that shape recursively.
function flattenStripeParams(value, prefix) {
  const pairs = [];
  for (const [key, val] of Object.entries(value)) {
    if (val === undefined || val === null) continue;
    const paramKey = prefix ? `${prefix}[${key}]` : key;
    if (typeof val === 'object' && !Array.isArray(val)) {
      pairs.push(...flattenStripeParams(val, paramKey));
    } else {
      pairs.push([paramKey, String(val)]);
    }
  }
  return pairs;
}

// #473: idempotencyKey is only meaningful (and only ever passed by a
// caller) on a request that CREATES a resource — Stripe keys it for ~24h
// and returns the original response for a repeated call with the same
// key instead of creating a second one, closing the "network dropped the
// response, but the create already went through" gap that a raw retry
// (client-side or a future automatic one) would otherwise hit. Reads and
// updates against an already-known resource id don't need one; they're
// naturally safe to repeat.
// #454: stripeAccountId scopes a request to a connected Custom account
// (the "Stripe-Account" header) — needed for a payout, which draws from
// THAT account's own balance, not the platform's. Every existing caller
// (checkout, refunds, onboarding) omits it and keeps acting as the
// platform itself, exactly as before.
// Exported for worker/lib/stripe.js (#2541) -- its own card-setup/confirm
// handlers need this same Stripe REST client.
export async function stripeRequest(env, method, path, params, idempotencyKey, stripeAccountId) {
  const headers = {
    authorization: `Basic ${btoa(`${env.STRIPE_SECRET_KEY}:`)}`,
    'content-type': 'application/x-www-form-urlencoded',
  };
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  if (stripeAccountId) headers['stripe-account'] = stripeAccountId;
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers,
    body: params ? new URLSearchParams(flattenStripeParams(params, '')) : undefined,
  });
  // #2486: .catch(() => null), same as tripoRequest/tripoUploadFile -- an
  // upstream gateway error page makes response.json() itself throw before
  // the !response.ok check below ever runs, otherwise surfacing as an
  // uncaught 500 instead of this function's own intended 502/400.
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new HttpError(data?.error?.message || 'Stripe request failed', response.status >= 500 ? 502 : 400);
    // #5141: the status Stripe itself answered, for the few callers that must tell "Stripe said no" (a 400, 402 or 404, which
    // asking again will not change) from "ask again later" (a 429 or a 5xx); both arrive here as a 400 or a 502 otherwise.
    error.providerStatus = response.status;
    // #5608: Stripe's own error type and code (`card_error` is the card; `invalid_request_error` and the rest are a request of ours it did not
    // accept), for the caller that must tell a card refusing from our own mistake. Short strings only; never shown to a person.
    error.providerType = typeof data?.error?.type === 'string' ? data.error.type.slice(0, 60) : null;
    error.providerCode = typeof data?.error?.code === 'string' ? data.error.code.slice(0, 60) : null;
    throw error;
  }
  return data;
}

// #2920 (sub-issue of #2919): v2-aware sibling of stripeRequest above for
// the Accounts v2 API (POST /v2/core/accounts[/{id}]) -- JSON body instead
// of v1's form-urlencoded one, and only the response properties named in
// the request's own `include` array come back non-null (everything else
// is null regardless of its real value -- see
// https://docs.stripe.com/api-includable-response-values). Every v2 call
// pins an explicit Stripe-Version header; v1 calls don't need one since
// they run against whichever version is configured as this account's own
// dashboard default.
const STRIPE_V2_API_VERSION = '2026-10-28.endive';
export async function stripeRequestV2(env, method, path, params, idempotencyKey) {
  const headers = {
    authorization: `Basic ${btoa(`${env.STRIPE_SECRET_KEY}:`)}`,
    'content-type': 'application/json',
    'stripe-version': STRIPE_V2_API_VERSION,
  };
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  const response = await fetch(`https://api.stripe.com/v2/core/${path}`, {
    method,
    headers,
    body: params ? JSON.stringify(params) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new HttpError(data?.error?.message || 'Stripe request failed', response.status >= 500 ? 502 : 400);
  }
  return data;
}

// Stripe's own account.requirements is the source of truth for what's
// still needed — this just collapses it into one of a few states the
// frontend can show without re-deriving Stripe's own logic.
// Exported for worker/lib/stripe.js (#2541) -- its own webhook handler
// needs this same account.updated status mapping.
// #5228: two of Stripe's disabled reasons mean only that Stripe itself is still checking what it was given
// (`requirements.pending_verification` right after a submit or its own step, `under_review` for its review). Nothing is
// asked of the person then, so with nothing currently due the account is `pending`, not `action_needed`: the owner came
// back from Stripe's step and read "Stripe flagged an issue" while Stripe was only checking.
function stripeIsOnlyChecking(account) {
  const reason = account.requirements?.disabled_reason;
  return (reason === 'requirements.pending_verification' || reason === 'under_review')
    && (account.requirements?.currently_due || []).length === 0
    && (account.requirements?.past_due || []).length === 0;
}

export function deriveStripeOnboardingStatus(account) {
  if (stripeIsOnlyChecking(account)) return 'pending';
  if (account.requirements?.disabled_reason) return 'action_needed';
  if ((account.requirements?.currently_due || []).length > 0) return 'requirements_due';
  if (account.charges_enabled && account.payouts_enabled) return 'complete';
  return 'pending';
}

// #2541: handleStripeWebhook/handlePurchaseReversalWebhookEvent moved to
// worker/lib/stripe.js, alongside handleCardSetupIntent/handleConfirmCard
// below -- see that module's own header comment.

// ---- W-9/W-8BEN tax-ID collection (#614, sub-issue of #350) — the
// submitted form's sensitive identifying data (SSN/EIN, foreign tax ID,
// name, address) is encrypted as one JSON blob before it ever reaches D1,
// so a database dump alone can't expose it. Same guarded-secret shape as
// STRIPE_SECRET_KEY/DIDIT_API_KEY above: with env.TAX_ID_ENCRYPTION_KEY
// unset (never configured in local dev or the automated test suite),
// taxIdEncryptionConfigured(env) is false and the route handler below
// returns a real 503 rather than silently storing plaintext.
// #2619: taxIdEncryptionConfigured moved to worker/lib/seller-payouts-tax.js.

// The key is a 256-bit value given as 64 hex characters (the same "just a
// long random secret" shape an operator would generate for any other
// guarded Worker secret) — imported fresh per call rather than cached,
// since Workers don't share module-scope state reliably across requests
// anyway and this is only ever called once per tax-form submission.
async function importTaxIdEncryptionKey(env) {
  return crypto.subtle.importKey('raw', hexToBytes(env.TAX_ID_ENCRYPTION_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// Self-describing `aesgcm$<ivHex>$<ciphertextHex>` format, the same idiom
// hashPassword's own `pbkdf2$...` string above uses — a fresh random IV
// per encryption (AES-GCM requires this; reusing an IV with the same key
// breaks its confidentiality guarantee) stored alongside the ciphertext
// since decryption needs it back.
// Exported (like latestDiditSession below) so a test can verify the round
// trip actually reconstructs the original payload, not just that the
// stored format looks plausible -- nothing in this codebase yet calls
// decryptTaxIdPayload for real (no export/admin endpoint exists), so
// without a direct test its correctness would otherwise go unverified
// until #616 needs it.
export async function encryptTaxIdPayload(env, payload) {
  const key = await importTaxIdEncryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(payload)));
  return `aesgcm$${bytesToHex(iv)}$${bytesToHex(new Uint8Array(ciphertext))}`;
}

export async function decryptTaxIdPayload(env, stored) {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'aesgcm') throw new HttpError('Stored tax data is corrupt', 500, { code: ERROR_CODES.INTERNAL_ERROR });
  const [, ivHex, ciphertextHex] = parts;
  const key = await importTaxIdEncryptionKey(env);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: hexToBytes(ivHex) }, key, hexToBytes(ciphertextHex));
  return JSON.parse(new TextDecoder().decode(plaintext));
}

// #2619: W-9/W-8BEN tax-ID form validation/collection moved to
// worker/lib/seller-payouts-tax.js -- see that module's own header
// comment.

// #2541: Didit verification handlers moved to worker/lib/didit.js, video-generation handlers to worker/lib/video-generation.js, and credit-orb handlers to worker/lib/credit-orbs.js -- see each module's own header comment.

// Exported for worker/lib/seller-payouts-tax.js (#2619) -- its own
// handleBuilderRedeem/sellerPayoutSummaryJson need this same status shape
// (also still used directly here by the Stripe-onboarding handlers above).
export function stripeAccountStatusJson(env, row) {
  const requirementsCurrentlyDue = JSON.parse(row.stripe_requirements_due || '[]');
  return {
    configured: stripeConfigured(env),
    connected: !!row.stripe_account_id,
    status: row.stripe_onboarding_status || 'not_started',
    requirementsCurrentlyDue,
    // #2928: the subset Stripe must collect itself (never our forms); empty
    // when everything due is something our own forms already send.
    stripeStepRequirements: classifyStripeRequirements(requirementsCurrentlyDue).needsStripeStep,
    // #2928: early heads-up. What Stripe will ask for later (eventually_due,
    // minus what is already due now), and the part of it only Stripe may
    // collect. Never blocks anything; status above ignores it.
    requirementsEventuallyDue: eventuallyDueOnly(row.stripe_requirements_due, row.stripe_requirements_eventually_due),
    stripeStepEventuallyDue: stripeStepEventuallyDueOnly(row.stripe_requirements_due, row.stripe_requirements_eventually_due),
    // #5228: one plain line per check Stripe failed; only present on a read that just re-asked Stripe.
    requirementProblems: Array.isArray(row.requirement_problems) ? row.requirement_problems : [],
    updatedAt: row.stripe_updated_at,
  };
}

// #2619: seller-payout claim/resume, builder higgles-redemption,
// W-9/W-8BEN tax-ID collection, and 1099 tax-reporting/e-filing
// handlers moved to worker/lib/seller-payouts-tax.js -- see that
// module's own header comment for what deliberately stayed here
// instead (and why).

async function handleAuth(request, env, db, route, url, ctx) {
  if (request.method === 'POST' && route.length === 2 && route[1] === 'signup') return handleSignup(request, env, db, url, ctx);
  // #2941: a plain, unauthenticated site-key lookup -- same "safe to hand
  // to the browser by design" reasoning as STRIPE_PUBLISHABLE_KEY (see
  // worker/lib/purchase-creation.js's own comment on that one): a
  // Turnstile *site* key is meant to be embedded in public page markup,
  // unlike TURNSTILE_SECRET_KEY. null (not a 503) when unconfigured, so
  // the signup form's own widget-loading code can just skip rendering a
  // widget at all rather than branching on an error.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'turnstile-sitekey') {
    return json({ sitekey: env.TURNSTILE_SITE_KEY || null });
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'login') return handleLogin(request, db, url, env, ctx);
  if (request.method === 'POST' && route.length === 2 && route[1] === 'logout') return handleLogout(request, db, url);
  if (request.method === 'POST' && route.length === 2 && route[1] === 'delete-account') {
    return handleDeleteAccount(request, db, url, env);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'change-password') {
    return handleChangePassword(request, db, env);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'sign-out-other-devices') {
    return handleSignOutOtherDevices(request, db);
  }
  if (request.method === 'GET' && route.length === 2 && route[1] === 'me') return handleMe(request, db, env, ctx);
  if (request.method === 'GET' && route.length === 2 && route[1] === 'export-data') return handleExportData(request, db);
  if (request.method === 'POST' && route.length === 2 && route[1] === 'verify-email') return handleVerifyEmail(request, db);
  if (request.method === 'POST' && route.length === 2 && route[1] === 'request-password-reset') {
    return handleRequestPasswordReset(request, env, db, ctx);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'reset-password') return handleResetPassword(request, db, env);
  if (request.method === 'POST' && route.length === 2 && route[1] === 'undo-email-change') return handleUndoEmailChange(request, env, db); // #4866
  if (request.method === 'POST' && route.length === 2 && route[1] === 'resend-verification') {
    return handleResendVerification(request, env, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'change-email') {
    return handleChangeEmail(request, env, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'admin-bootstrap') {
    return handleAdminBootstrap(request, env, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'grant-admin') {
    return handleGrantAdmin(request, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'revoke-admin') {
    return handleRevokeAdmin(request, db);
  }
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admins') {
    return handleListAdmins(request, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'suspend-account') {
    return handleSuspendAccount(request, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'unsuspend-account') {
    return handleUnsuspendAccount(request, db);
  }
  if (request.method === 'GET' && route.length === 2 && route[1] === 'suspension-status') {
    return handleSuspensionStatus(request, db, url);
  }
  // #2757: backs the Admin Dashboard's "Find user" search-then-detail flow
  // feeding suspend-account above, so an admin confirms the right account
  // from its own page before suspending it, rather than suspending by a
  // bare, unconfirmed email.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-user-search') {
    return handleAdminUserSearch(request, db, url);
  }
  // #4060: the admin dashboard's table of every user (capped, admin-only); sorting and filtering are in the page.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-users') {
    return handleAdminUsers(request, db);
  }
  // #5603: the copy a reporter made of an order message (full admin only: it is private message text).
  if (route.length === 2 && route[1] === 'admin-order-message-report') {
    return handleAdminOrderMessageReport(request, db, url);
  }
  // #5117: the owner's quarterly sales tax report (full admin only: it is financial).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-sales-tax-report') {
    return handleAdminSalesTaxReport(request, db, url);
  }
  // #5617: "Ask the state now": does the state's rate lookup answer this Worker? Read-only, nothing stored (admin or look-only).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-sales-tax-state-check') {
    return handleAdminSalesTaxStateCheck(request, env, db);
  }
  // #5117: sales by destination state, rolling twelve months and the calendar year (full admin only: it is financial).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-sales-by-state') {
    return handleAdminSalesByState(request, db, url);
  }
  // #5287: the admin dashboard's table of every product listing (admin or look-only).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-products') {
    return handleAdminProducts(request, db);
  }
  // #5905: the Orders read, a list and one order's breakdown in dollars (admin or look-only; read-only).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-orders') {
    return handleAdminOrders(request, db, url);
  }
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-order') {
    return handleAdminOrder(request, db, url);
  }
  // #5910: put existing seller accounts on the manual payout schedule (full admin only; refused while the switch is off).
  if (request.method === 'POST' && route.length === 2 && route[1] === 'admin-seller-payout-schedule') {
    return handleAdminSellerPayoutSchedule(request, db, env);
  }
  // #5287: Remove, from that table (full admin only; a look-only admin is refused).
  if (request.method === 'POST' && route.length === 2 && route[1] === 'admin-products-remove') {
    return handleAdminProductsRemove(request, db);
  }
  // #5287: Give to a seller, from that table (full admin only).
  if (request.method === 'POST' && route.length === 2 && route[1] === 'admin-products-give') {
    return handleAdminProductsGive(request, db);
  }
  // #4651: the admin dashboard's list of Stripe disputes on orders (full admin only).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-purchase-disputes') {
    return handleAdminPurchaseDisputes(request, db);
  }
  // #5141: the admin dashboard's list of bank payments returned by the buyer's bank, and what was not recovered (full admin only).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-bank-returns') {
    return handleAdminBankReturns(request, db, env);
  }
  // #5141: the owner's tap that turns paying by bank back on for the buyer of a returned payment (full admin only, logged).
  if (request.method === 'POST' && route.length === 2 && route[1] === 'admin-bank-returns-allow-bank') {
    return handleAdminBankReturnsAllowBank(request, db);
  }
  // #5272: the admin dashboard's list of money held for sellers who have not finished payout set-up (full admin only).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-held-sales') {
    return handleAdminHeldSales(request, env, db);
  }
  // #5272: the owner's tap that returns buyers' money for sales held past the longest hold (full admin only, confirmed, logged).
  if ((request.method === 'GET' || request.method === 'POST') && route.length === 2 && route[1] === 'admin-held-sales-return') {
    return handleAdminHeldSalesReturn(request, env, db, url);
  }
  // #5815: what Stripe really took on each payment beside what the price model reckoned (full admin only).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-stripe-fees') {
    return handleAdminStripeFees(request, env, db);
  }
  // #5815: tab sales whose seller has been paid and whose shopper has not (full admin only).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-fronted-tabs') {
    return handleAdminFrontedTabs(request, env, db);
  }
  // #4175: which dashboard the caller has (admin or look-only), asked by the page when it opens.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-role') {
    return handleAdminRole(request, db);
  }
  // #4175: the owner's switch for the look-only admin role (full admin only, logged).
  if (request.method === 'POST' && route.length === 2 && route[1] === 'admin-set-viewer') {
    return handleAdminSetViewer(request, db);
  }
  // #5320: the owner's switches for the emails sent when a real person arrives, and who is left out of them (full admin only, logged).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-operator-alerts') {
    return handleAdminOperatorAlerts(request, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'admin-set-operator-alerts') {
    return handleAdminSetOperatorAlerts(request, db);
  }
  // #4077: the admin dashboard's Delete account: a preview of what goes with it, then the same cascade a person's own deletion runs.
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-delete-account-preview') {
    return handleAdminDeleteAccountPreview(request, db, url);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'admin-delete-account') {
    return handleAdminDeleteAccount(request, db, env);
  }
  // #4407: the admin dashboard's Rename on a user (full admin only, logged, the person is told).
  if (request.method === 'POST' && route.length === 2 && route[1] === 'admin-rename-account') {
    return handleAdminRenameAccount(request, db);
  }
  // #4074: the admin dashboard's lándlet search by name, id or owner (capped, admin-only).
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-landlet-search') {
    return handleAdminLandletSearch(request, db, url);
  }
  if (request.method === 'GET' && route.length === 2 && route[1] === 'admin-user-detail') {
    return handleAdminUserDetail(request, db, url);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'card-setup-intent') {
    return handleCardSetupIntent(request, env, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'confirm-card') {
    return handleConfirmCard(request, env, db, ctx);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'card-refusal') {
    return handleCardRefusal(request, env, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'age-attest') {
    return handleAgeAttest(request, db);
  }
  if (request.method === 'PUT' && route.length === 2 && route[1] === 'loading-tips') {
    return handleLoadingTips(request, db);
  }
  if (request.method === 'PUT' && route.length === 2 && route[1] === 'first-hints') {
    return handleFirstHints(request, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'didit-verification-session') {
    return handleDiditVerificationSession(request, env, db);
  }
  if (request.method === 'GET' && route.length === 2 && route[1] === 'didit-verification-status') {
    return handleDiditVerificationStatus(request, env, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'didit-webhook') {
    return handleDiditWebhook(request, env, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'video-generation-webhook') {
    return handleVideoGenerationWebhook(request, env, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'stripe-webhook') {
    return handleStripeWebhook(request, env, db);
  }
  if (request.method === 'POST' && route.length === 2 && route[1] === 'stripe-webhook-v2') {
    return handleStripeV2Webhook(request, env, db);
  }
  return json({ error: 'Not found' }, 404);
}

// #2541: handleCardSetupIntent/handleConfirmCard/claimCardFingerprint moved to worker/lib/stripe.js -- see that module's own header comment.

// #2542: handleAgeAttest moved to worker/lib/auth-routes.js -- see that
// module's own header comment.

// #2124: stripe-account-reset (builder + seller) mutates a live Stripe
// linkage the same way suspend-account above mutates account standing --
// rate-limited the same way, unlike its own sibling admin mutations.
const STRIPE_ACCOUNT_RESET_RATE_LIMIT_MAX = 20;

// #2542: handleSignup/issueEmailVerification/handleResendVerification/
// handleChangeEmail/handleLogin/handleLogout all moved to
// worker/lib/auth-routes.js -- see that module's own header comment.

// #2529: removeSuspendedUserPostedContent/handleSuspendAccount/
// handleUnsuspendAccount/handleSuspensionStatus all moved to
// worker/lib/account-moderation.js -- see that module's own header comment.

// #1146 (sub-issue of #1145, owner decision via a live Control Room
// conversation): real account deletion, not the pre-existing "Delete
// Account" under Builder/Seller Identity (DELETE /api/builders/:id /
// DELETE /api/sellers/:id below), which only ever resets the in-world
// profile -- the real login account (this `users` row) stayed active and a
// fresh builder/seller got auto-created on next visit. This is the users-
// row half of #1145's full breakdown: revoke login, free the email/
// username for reuse, and sign out every device. #1148's own owner
// decision (2026-10-16, via the Control Room) settled the rest: this DOES
// now cascade into deleting the user's own builder/seller row(s) too (see
// cascadeDeleteAccount below) -- whether the old reset-only button still
// has a separate place in Settings is #1149's.
//
// A stolen/XSS'd session cookie alone must not be enough to irreversibly
// kill an account, so this requires re-entering the current password, the
// same bar a real "verify it's still you" action needs -- and like every
// other password check in this file, it's rate-limited per-account so the
// check itself can't be used to brute-force the real password (see
// handleDeleteAccount, worker/lib/auth-routes.js, #2542).

// #2033 (sub-issue of #1201): the actual row-mutating cascade, split out
// of handleDeleteAccount so the 30-day grace-period auto-escalation (see
// escalateExpiredSuspensions near scheduled()'s other cron jobs) can run
// the exact same deletion against a suspended account that never got
// lifted, rather than re-deriving a second, potentially-divergent
// implementation -- the whole point of building suspension on top of
// this existing shape in the first place, per #1201's own owner comment.
//
// #1148 (owner decision, 2026-10-16, via the Control Room): a real account
// deletion also deletes the user's own builder/seller row(s), inheriting
// whichever of builderDeletionStatements/sellerDeletionStatements' own
// real-money-aware guards apply (an active auction with the leading bid,
// an unresolved payout, an in-flight redemption or video-generation job)
// -- reused unchanged from the HTTP DELETE endpoints above/below them so a
// guard fixed on one side can never drift from the other again. Per the
// same owner decision, hitting any of those guards BLOCKS the whole
// account deletion with a clear error (not a partial deletion forced
// through) -- so the users UPDATE/sessions DELETE below are gated on the
// builder/seller rows (whichever exist) having actually been removed
// first, inside the same atomic db.batch() as everything else: if either
// guard blocks, this WHERE simply matches nothing, leaving the account
// (and its session) exactly as live as it was before the call.
// Exported for worker/lib/auth-routes.js (#2542) -- also called from this
// file's own escalateExpiredSuspensions cron job above, so it stays here
// rather than moving with handleDeleteAccount itself.
// #4266: `env` (optional) lets the cascade also remove the person's bug-report
// screenshots from the FEEDBACK bucket; without it the report rows are still
// detached and the screenshot link cleared.
// `subject` is how a refusal names the account: "your account" for the person's own deletion, "this account" when an admin deletes
// someone else's (#4847: an admin used to be told it was their own account that could not be deleted).
export async function cascadeDeleteAccount(db, userId, env = null, subject = 'your account') {
  // Freed rather than hard-deleted, per #1145's "email/username freed ...
  // per the owner's chosen approach" -- rewritten to a placeholder unique
  // to this user_id so the real email/username are available again for a
  // fresh signup, the same "last 8 chars of user_id" collision-acceptable
  // uniqueness trick migrations/0056's own backfill already uses.
  // `.invalid` is the RFC 2606 TLD reserved for exactly this
  // "deliberately unreachable, not a real address" case. email_canonical
  // is cleared outright (rather than given a placeholder of its own)
  // since nothing ever looks it up again once it's gone, and leaving it
  // set would needlessly keep blocking a future signup under some other
  // address that happens to canonicalize the same way.
  const suffix = userId.slice(-8);
  const deletedEmail = `deleted-${suffix}@deleted.invalid`;
  const deletedUsername = `deleted-${suffix}`;
  // Hashing a random, immediately-discarded password (rather than, say,
  // nulling the column, which password_hash's own NOT NULL would reject
  // anyway) means no one -- including this server -- ever holds a
  // plaintext that could satisfy verifyPassword against this row again.
  const revokedPasswordHash = await hashPassword(crypto.randomUUID());

  const builderRow = await db.prepare('SELECT builder_id FROM builders WHERE user_id = ?').bind(userId).first();
  const sellerRow = await db.prepare('SELECT seller_id FROM sellers WHERE user_id = ?').bind(userId).first();
  const builderId = builderRow?.builder_id ?? null;
  const sellerId = sellerRow?.seller_id ?? null;
  const departingUsername = (await db.prepare('SELECT username FROM users WHERE user_id = ?').bind(userId).first())?.username ?? null; // #4837

  // #4266: bug reports keep their description (the team triaged from it) but
  // not the person: no account link, no device details, no screenshot. Read
  // the screenshot ids first, delete the objects only once the deletion went through.
  const reportScreenshots = (await db.prepare(
    'SELECT report_id FROM bug_reports WHERE user_id = ? AND screenshot_url IS NOT NULL',
  ).bind(userId).all()).results.map((row) => row.report_id);

  // #5135: the saved card for a tab and a tab still owed. Deletion is a soft delete, so tab_cards' foreign-key cascade never fires: the row goes
  // explicitly, and the Stripe Customer (which holds the card) is deleted after the batch. A tab that is being charged right now is the one thing
  // that holds the deletion back, briefly; any other live tab (at most the card minimum less a cent) is written off with the account, which is what
  // the 30-day write-off would do anyway, and one card belongs to one account for good (card_fingerprints), so leaving does not buy a fresh tab.
  const tabCardRow = await db.prepare('SELECT stripe_customer_id FROM tab_cards WHERE user_id = ?').bind(userId).first();
  const chargingTab = await db.prepare("SELECT 1 AS charging FROM purchase_tabs WHERE user_id = ? AND state = 'charging'").bind(userId).first();
  if (chargingTab) throw new HttpError('A payment on your tab is being processed. Try again in a few minutes.', 409);

  const statements = [];
  let landletsReleasedIndex = -1;
  if (builderId) {
    const built = await builderDeletionStatements(db, builderId);
    landletsReleasedIndex = statements.length + built.landletsReleasedIndex;
    statements.push(...built.statements);
  }
  if (sellerId) {
    const built = await sellerDeletionStatements(db, sellerId, env);
    statements.push(...built.statements);
  }

  // Each clause below defaults to "ok" (1 = 1) when there's no builder/
  // seller to worry about at all, and otherwise requires that row to have
  // actually been removed by the statements above -- same ${xGone} idiom
  // those statements already use internally, just extended to gate the
  // account-level statements too.
  const builderOkClause = builderId ? 'NOT EXISTS (SELECT 1 FROM builders WHERE builder_id = ?)' : '1 = 1';
  const sellerOkClause = sellerId ? 'NOT EXISTS (SELECT 1 FROM sellers WHERE seller_id = ?)' : '1 = 1';
  const guardBinds = [...(builderId ? [builderId] : []), ...(sellerId ? [sellerId] : [])];

  // #3145: friendships key on the account and no longer cascade from the
  // builder profile (a profile reset must not end them), so deleting the
  // account removes them explicitly -- gated like the statements below, so a
  // blocked deletion leaves every friendship exactly as it was.
  statements.push(db.prepare(`
    DELETE FROM friendships
    WHERE (requester_user_id = ? OR recipient_user_id = ?) AND ${builderOkClause} AND ${sellerOkClause}
  `).bind(userId, userId, ...guardBinds));

  // #3148: conduct reports key the reporter on the account and no longer
  // cascade from the builder profile, so deleting the account removes the
  // reports the account filed (a deleted reporter's own reports have no
  // durable evidentiary role; the reported side is kept by user id, #3121).
  // Gated like the statements around it.
  for (const reportsTable of ['voice_conduct_reports', 'nearby_chat_reports', 'direct_message_reports', 'order_message_reports', 'sign_post_reports', 'product_review_reports', 'calendar_event_reports', 'bundle_reports']) {
    statements.push(db.prepare(`
      DELETE FROM ${reportsTable}
      WHERE reporter_user_id = ? AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(userId, ...guardBinds));
  }

  // #3147: presence, nearby chat, voice signaling and friend voice channel
  // memberships key on the account and no longer cascade from the builder
  // profile (a profile reset must not wipe them), so deleting the account
  // removes them explicitly -- gated like the friendships delete above, so a
  // blocked deletion leaves them exactly as they were. A friend channel is
  // keyed by its owner, so deleting the owner closes the whole channel.
  for (const [table, columns] of [
    ['avatar_presence', ['user_id']],
    ['nearby_chat_messages', ['user_id']],
    ['voice_signaling_messages', ['from_user_id', 'to_user_id', 'channel_owner_user_id']],
    ['friend_voice_channel_members', ['owner_user_id', 'member_user_id']],
    ['order_messages', ['sender_user_id']], // #5604: what the leaving person wrote in an order thread goes; what the other person wrote stays, as direct messages do
  ]) {
    statements.push(db.prepare(`
      DELETE FROM ${table}
      WHERE (${columns.map((column) => `${column} = ?`).join(' OR ')}) AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(...columns.map(() => userId), ...guardBinds));
  }

  // #5604: a thread the leaving person was in with nothing left in it goes too (the order itself is kept as its own record).
  statements.push(db.prepare(`
    DELETE FROM order_threads
    WHERE (buyer_user_id = ? OR seller_user_id = ?) AND NOT EXISTS (SELECT 1 FROM order_messages WHERE order_messages.thread_id = order_threads.thread_id)
      AND ${builderOkClause} AND ${sellerOkClause}
  `).bind(userId, userId, ...guardBinds));

  statements.push(db.prepare(`
    UPDATE bug_reports SET user_id = NULL, user_agent = NULL, platform = NULL,
      render_state_buffer_json = NULL, screenshot_url = NULL
    WHERE user_id = ? AND ${builderOkClause} AND ${sellerOkClause}
  `).bind(userId, ...guardBinds));

  // #4837: notices that name the account ("<name> sent you a message.", "... a friend request.") are plain text with no
  // sender link, so they would keep the freed name in other people's Notices. A username is unique and has no spaces
  // (#4407), so the exact text matches only this person's notices; an older name from before a rename is not tracked.
  // Gated like the statements around it.
  if (departingUsername) {
    for (const [kind, tail] of [['messages', 'sent you a message.'], ['friends', 'sent you a friend request.']]) {
      statements.push(db.prepare(`
        UPDATE notifications SET message = ?
        WHERE kind = ? AND message = ? AND ${builderOkClause} AND ${sellerOkClause}
      `).bind(`Someone who has left higglehaven ${tail}`, kind, `${departingUsername} ${tail}`, ...guardBinds));
    }
  }

  // #5086: a sale keeps the buyer's username as a snapshot (purchases.buyer_label), and the cascade frees that username for
  // anyone to register, so a seller's order rows would name a handle with no account behind it. The label is rewritten to the
  // same placeholder the users row gets (never NULL: worker/lib/commission-caps.js counts a counterparty as
  // COALESCE(buyer_builder_id, buyer_label), so two orders from one deleted buyer must still read as one). Keyed on the
  // account (buyer_user_id, which the users row keeps), not on the label, so it can only touch this person's orders. Gated
  // like the statements around it, so a blocked deletion leaves the orders exactly as they were.
  statements.push(db.prepare(`
    UPDATE purchases SET buyer_label = ?
    WHERE buyer_user_id = ? AND buyer_label IS NOT NULL AND ${builderOkClause} AND ${sellerOkClause}
  `).bind(deletedUsername, userId, ...guardBinds));

  const usersUpdateIndex = statements.length;
  statements.push(
    db.prepare(`
      UPDATE users SET
        email = ?, email_canonical = NULL, username = ?, username_skeleton = NULL, password_hash = ?,
        failed_login_attempts = 0, locked_until = NULL,
        deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_id = ? AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(deletedEmail, deletedUsername, revokedPasswordHash, userId, ...guardBinds),
    // Same "sign out every device" reasoning handleResetPassword's own
    // session wipe already uses -- there is no more final an account
    // action than this one to leave a live session riding on. Gated the
    // same way as the UPDATE just above: a blocked deletion must leave
    // every session alive too, not silently sign the caller out anyway.
    db.prepare(`
      DELETE FROM sessions WHERE user_id = ? AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(userId, ...guardBinds),
    // #3140: a person's blocks go with them, in both directions (the ones
    // they placed and the ones placed on them); gated like the statements
    // above so a blocked deletion leaves every block in place too.
    db.prepare(`
      DELETE FROM user_blocks WHERE (blocker_user_id = ? OR blocked_user_id = ?)
        AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(userId, userId, ...guardBinds),
    // #4636: the address copies on this person's orders go too at once where the rule allows (a refunded order);
    // any other order keeps its copy for the seller to ship and to answer a card dispute, until the sweep's term ends.
    db.prepare(`
      UPDATE purchases SET shipping_address_json = NULL, shipping_address_cleared_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE buyer_user_id = ? AND shipping_address_json IS NOT NULL AND refunded_at IS NOT NULL AND last_dispute_event_at IS NULL
        AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(userId, ...guardBinds),
    // #4598: the addresses a person ships to go with them (gated like the rest).
    db.prepare(`
      DELETE FROM user_addresses WHERE user_id = ? AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(userId, ...guardBinds),
    // #4866: and any email-change undo links (account deletion is a soft delete, so the foreign key's cascade never fires).
    db.prepare(`
      DELETE FROM email_change_undos WHERE user_id = ? AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(userId, ...guardBinds),
    // #4611: and so do the lines of their basket.
    db.prepare(`
      DELETE FROM basket_lines WHERE user_id = ? AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(userId, ...guardBinds),
    // #5135: a tab still owed is written off with the account, and the saved card row goes (gated like the rest).
    db.prepare(`
      UPDATE purchase_tabs SET state = 'written_off', written_off_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_id = ? AND state IN ('open', 'failed') AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(userId, ...guardBinds),
    db.prepare(`
      DELETE FROM tab_cards WHERE user_id = ? AND ${builderOkClause} AND ${sellerOkClause}
    `).bind(userId, ...guardBinds),
  );

  const batchResults = await db.batch(statements);
  if (batchResults[usersUpdateIndex].meta.changes === 0) {
    // Mirrors the disambiguation blocks the HTTP builder/seller DELETE
    // endpoints already have (re-checked only to pick the right message --
    // every statement above already left everything untouched either way,
    // same atomic-batch reasoning builderDeletionStatements' own comment
    // gives). Builder checked first, matching the order its own statements
    // were added to the batch above.
    if (builderId) {
      const builderStillExists = await db.prepare('SELECT builder_id FROM builders WHERE builder_id = ?').bind(builderId).first();
      if (builderStillExists) throw new HttpError(await builderDeletionBlockMessage(db, builderId, subject), 409);
    }
    if (sellerId) {
      const sellerStillExists = await db.prepare('SELECT seller_id FROM sellers WHERE seller_id = ?').bind(sellerId).first();
      if (sellerStillExists) {
        throw new HttpError(unpaidProceedsBlockMessage(subject, { heldForSetup: await sellerHasHeldShares(db, sellerId) }), 409);
      }
    }
    // Neither row still exists, so this wasn't actually a real-money block
    // -- a narrow concurrent-delete race (e.g. this same account already
    // deleted by another in-flight request). Retry-safe, same posture as
    // the builder/seller endpoints' own "concurrent delete" case.
    throw new HttpError('Account deletion did not complete. Retry', 409);
  }
  // #5135: the Stripe Customer that held the saved card goes too, now the deletion has really happened. Best effort (the account cannot be
  // retried), but never silent: if Stripe cannot be reached, one admin-log row names the Customer id (an id at Stripe, nothing about the person)
  // so it can be removed by hand, rather than leaving a card at Stripe that nothing here remembers.
  if (tabCardRow?.stripe_customer_id) {
    const customerId = tabCardRow.stripe_customer_id;
    try {
      if (!env || !stripeConfigured(env)) throw new Error('Stripe not available to delete the Customer');
      await stripeRequest(env, 'DELETE', `customers/${encodeURIComponent(customerId)}`);
    } catch (error) {
      console.error('cascadeDeleteAccount: could not delete the tab Customer at Stripe', customerId, error);
      await adminActionLogStatement(db, null, 'tab_customer_delete_failed', 'stripe_customer', customerId, { customerId })
        .run().catch((logError) => console.error('cascadeDeleteAccount: could not log the tab Customer left at Stripe', customerId, logError));
    }
  }
  if (env?.FEEDBACK) {
    for (const reportId of reportScreenshots) {
      await env.FEEDBACK.delete(`bug-reports/${reportId}.png`)
        .catch((error) => console.error('cascadeDeleteAccount: failed to delete a bug-report screenshot', reportId, error));
    }
  }
  // #3065: the seller (if any) is really gone now -- take their products off
  // builders' land and tell the builders. Best-effort: the account is
  // already deleted and cannot be retried, and closed_sellers (written in
  // the same batch above) already keeps the products hidden and
  // unpurchasable everywhere shoppers look even if this step fails.
  if (sellerId) {
    await removeClosedSellerPlacedInstances(db, sellerId)
      .catch((error) => console.error('cascadeDeleteAccount: failed to remove a closed seller\'s placed products', sellerId, error));
  }
  const releasedLandletIds = landletsReleasedIndex >= 0
    ? batchResults[landletsReleasedIndex].results.map((row) => row.landlet_id)
    : [];
  await invalidateFarPlacementsForLandlets(db, releasedLandletIds); // #4147: far view lets go of what was released
  return { releasedLandletIds };
}

// #2542: handleDeleteAccount moved to worker/lib/auth-routes.js (calls
// cascadeDeleteAccount above, imported back) -- see that module's own
// header comment.

// #2033 (sub-issue of #1201): an admin-initiated suspension (#2029) that
// nobody lifts within its own grace_period_ends_at auto-escalates into
// this same real account deletion -- the owner's own confirmed scope for
// #1201 ("Build suspension only" as the admin-facing tool, with an
// unreversed one eventually becoming permanent rather than sitting
// suspended forever). The UPDATE ... RETURNING below is this function's
// own atomic idempotency guard (escalated_at IS NULL), the same
// "claim committed before the fallible step; re-arm on failure" shape
// warnInactiveLandletOwners above already uses -- a transient failure
// partway through one account's cascade can't leave it stuck
// unprocessed forever, and a second concurrent run of this same cron
// can't double-escalate the same suspension.
export async function escalateExpiredSuspensions(db, env = null) {
  const due = await db.prepare(`
    UPDATE account_suspensions
    SET escalated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE grace_period_ends_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      AND lifted_at IS NULL AND escalated_at IS NULL
    RETURNING suspension_id, user_id, admin_user_id
  `).run();
  for (const row of due.results) {
    // #2308 (Parity across sibling surfaces): the suspend paths refuse to
    // suspend the last operational admin (#2268, #3085), so the cascade
    // delete must not remove one either -- defense in depth for a state that
    // got there another way (an admin demoted after the suspension was
    // filed, say). Checked just before each delete, so two due admins can't
    // both pass. The escalation is re-armed rather than dropped: it retries
    // on the next cron run once another operational admin exists, and logs
    // each time it is held back so it is never silent.
    const spared = await db.prepare(`SELECT 1 AS spared WHERE ${SUSPENSION_SPARES_LAST_ADMIN_SQL}`)
      .bind(row.user_id, row.user_id).first();
    if (!spared) {
      console.warn('escalateExpiredSuspensions: not deleting the last operational admin; will retry', row.suspension_id);
      await db.prepare('UPDATE account_suspensions SET escalated_at = NULL WHERE suspension_id = ?')
        .bind(row.suspension_id).run();
      continue;
    }
    // #2988: must run before the cascade (which deletes the seller row it
    // looks the account's pending slots up through); see that function's
    // own comment for the prepare/commit/rollback shape.
    let closure = null;
    let closedRecord = null;
    try {
      // #3057: before the cascade deletes the sellers row.
      closedRecord = await recordSellerClosure(db, row.user_id);
      closure = await prepareSellerPermanentClosure(db, row.user_id);
      await cascadeDeleteAccount(db, row.user_id, env);
    } catch (error) {
      // The deletion itself did not complete, so the closure is not real:
      // undo its marks and re-arm.
      if (closedRecord) await closedRecord.rollback().catch((rollbackError) => console.error('escalateExpiredSuspensions: failed to roll back closed-seller record', row.suspension_id, rollbackError));
      if (closure) await closure.rollback().catch((rollbackError) => console.error('escalateExpiredSuspensions: failed to roll back permanent-closure marks', row.suspension_id, rollbackError));
      if (isUnpaidProceedsBlock(error)) {
        // #4927: held back by a sale whose money is not yet released, not a fault. The owner is told once, where they look (the
        // admin log), instead of an error line on every cron run; the escalation stays re-armed and runs when the money clears.
        await noteHeldBackEscalation(db, row).catch((noteError) => console.error('escalateExpiredSuspensions: failed to log a held-back escalation', row.suspension_id, noteError));
      } else {
        console.error('escalateExpiredSuspensions: failed to escalate suspension, re-arming for a future retry', row.suspension_id, error);
      }
      await db.prepare(
        'UPDATE account_suspensions SET escalated_at = NULL WHERE suspension_id = ?',
      ).bind(row.suspension_id).run();
      continue;
    }
    // #3059: the closure is real from here on, so nothing below may re-arm
    // the escalation (the seller row is gone, so a retry would find no
    // closure to notify). The notice goes first and the audit-log insert is
    // best-effort: a transient log failure used to skip the commit and lose
    // the builders' permanent-closure notice (#2988, "No silent loss").
    if (closure) await closure.commit().catch((error) => console.error('escalateExpiredSuspensions: failed to notify builders of a permanent closure', row.suspension_id, error));
    try {
      await adminActionLogStatement(db, null, 'auto_escalate_suspension', 'user', row.user_id, {
        suspensionId: row.suspension_id, originalAdminUserId: row.admin_user_id,
      }).run();
    } catch (error) {
      console.error('escalateExpiredSuspensions: failed to log an auto-escalation that already committed', row.suspension_id, error);
    }
  }
}

// #4927: one admin-log row per held-back suspension (not one per cron run), naming what unblocks it.
async function noteHeldBackEscalation(db, row) {
  const already = await db.prepare(
    "SELECT 1 AS logged FROM admin_action_log WHERE action_type = 'suspension_closure_held' AND target_id = ? AND detail_json LIKE ? LIMIT 1",
  ).bind(row.user_id, `%${row.suspension_id}%`).first();
  if (already) return;
  console.warn('escalateExpiredSuspensions: closure held back by money from a sale that is not yet released', row.suspension_id);
  await adminActionLogStatement(db, null, 'suspension_closure_held', 'user', row.user_id, {
    suspensionId: row.suspension_id,
    reason: 'a real-money sale of this seller is still unpaid, so the permanent closure waits',
    unblockedBy: 'Refund open orders for this seller, or the buyer confirming delivery',
  }).run();
}

// #1181 (sub-issue of #1126, owner decision via its own GitHub comment):
// a real in-session change-password form, separate from the existing
// forgot-password email-link flow (which stays as-is for the logged-out
// case, per the owner's own direction). Requires re-entering the current
// password -- same "prove it's still you" bar handleDeleteAccount already
// uses -- and is rate-limited per-account for the same reason.
//
// Unlike handleResetPassword (which signs out every session, including
// whichever one is making the request, since that flow proves identity
// out-of-band via an emailed link with no "current" session to preserve),
// this signs out every OTHER session but keeps the one making this
// request alive: the caller just re-typed their current password a
// moment ago, so immediately logging them out of their own in-progress
// action would be pure friction, not a real security improvement -- the
// actual risk this closes (an old password still working on some other
// device/session) is the same either way.
//
// #2542: handleChangePassword/handleMe both moved to
// worker/lib/auth-routes.js -- see that module's own header comment.

// #1984 (sub-issue of #1983, owner-greenlit on #1480): GDPR/CCPA "right to
// access" companion to #1145's own "right to erasure" -- the requesting
// account's own data as a single JSON bundle. Read-only, so unlike
// delete-account/change-password this doesn't need the extra "re-enter
// your password" bar, just an authenticated session (requireCurrentUser).
// Response shape has one top-level key per data section -- `profile` here,
// with `commerce`/`social` sections to be added by later sub-issues onto
// this same shape rather than a new endpoint.
const EXPORT_DATA_RATE_LIMIT_MAX = 10;

// #1986 (sub-issue of #1983): the `social` section of handleExportData
// below. Most of these tables genuinely key off builder_id/user_id, but
// one doesn't, and this returns the best available approximation rather
// than silently omitting it:
// - landlet_versions/version_instances have no author column either --
//   only landlet_id. "Authored by this builder" is approximated as
//   "versions of landlets this builder currently owns," since landlet
//   ownership itself can change hands (auction, admin reassignment) and
//   nothing records who actually created a given version.
// calendar_events used to be in this same "no real author column" bucket
// (a free-text author_label match against this account's CURRENT label,
// per #289) -- migrations/0135_calendar_events_user_id.sql (#1975) closed
// that gap with a real user_id FK, same shape as sign_posts (#1830/
// migrations/0125). See the calendarEvents query below for the real
// filter now in use.
async function exportSocialSection(db, builderId, userId) {
  // #3145: friendships key on the account, so the export is the account's.
  const friendships = await db.prepare(`
    SELECT * FROM friendships WHERE requester_user_id = ? OR recipient_user_id = ? ORDER BY created_at ASC
  `).bind(userId, userId).all();
  const directMessages = await db.prepare(`
    SELECT * FROM direct_messages WHERE sender_user_id = ? OR recipient_user_id = ? ORDER BY created_at ASC
  `).bind(userId, userId).all();
  // #3146: messages are stored against the accounts; the wire shape still
  // carries each person's current builder id.
  const dmBuilderIds = await builderIdsForUsers(db, directMessages.results.flatMap((row) => [row.sender_user_id, row.recipient_user_id]));
  const notifications = await db.prepare(`
    SELECT * FROM notifications WHERE builder_id = ? ORDER BY created_at ASC
  `).bind(builderId).all();
  // product_reviews/seller_feedback are both "I am the buyer" joins --
  // purchase_id is the real FK (#1101/#1123, closing the earlier
  // spoofable author_label-only design), not a text match. A review/
  // feedback row whose purchase_id is NULL (created before that FK
  // existed, or its purchase was later deleted) can't be attributed and
  // is correctly left out rather than guessed at.
  const productReviews = await db.prepare(`
    SELECT r.* FROM product_reviews r JOIN purchases p ON p.purchase_id = r.purchase_id
    WHERE p.buyer_builder_id = ? ORDER BY r.created_at ASC
  `).bind(builderId).all();
  const sellerFeedback = await db.prepare(`
    SELECT f.* FROM seller_feedback f JOIN purchases p ON p.purchase_id = f.purchase_id
    WHERE p.buyer_builder_id = ? ORDER BY f.created_at ASC
  `).bind(builderId).all();
  const signPosts = await db.prepare(`
    SELECT * FROM sign_posts WHERE user_id = ? ORDER BY created_at ASC
  `).bind(userId).all();
  // migrations/0135_calendar_events_user_id.sql (#1975, landed independently
  // of and just ahead of #2032's own need for the identical column) closes
  // the gap this used to work around with an author_label match (see this
  // function's own doc comment history) -- a real user_id FK now exists,
  // same shape as sign_posts just above. A calendar event created before
  // that migration landed still has no attribution at all and is correctly
  // left out, rather than falling back to the old, spoofable label match.
  const calendarEvents = await db.prepare(`
    SELECT * FROM calendar_events WHERE user_id = ? ORDER BY created_at ASC
  `).bind(userId).all();
  const savedLayouts = await db.prepare(`
    SELECT * FROM saved_level_layouts WHERE builder_id = ? ORDER BY created_at ASC
  `).bind(builderId).all();
  const savedLayoutInstances = savedLayouts.results.length === 0 ? { results: [] } : await db.prepare(`
    SELECT * FROM saved_layout_instances WHERE saved_layout_id IN (
      SELECT saved_layout_id FROM saved_level_layouts WHERE builder_id = ?
    )
  `).bind(builderId).all();
  const instancesBySavedLayoutId = new Map();
  for (const row of savedLayoutInstances.results) {
    const list = instancesBySavedLayoutId.get(row.saved_layout_id) ?? [];
    list.push(savedLayoutInstanceFromRow(row));
    instancesBySavedLayoutId.set(row.saved_layout_id, list);
  }
  const landletVersions = await db.prepare(`
    SELECT v.* FROM landlet_versions v WHERE v.landlet_id IN (
      SELECT landlet_id FROM landlets WHERE owner_builder_id = ?
    ) ORDER BY v.landlet_id ASC, v.version_number ASC
  `).bind(builderId).all();
  const versionInstances = landletVersions.results.length === 0 ? { results: [] } : await db.prepare(`
    SELECT * FROM version_instances WHERE version_id IN (
      SELECT v.version_id FROM landlet_versions v WHERE v.landlet_id IN (
        SELECT landlet_id FROM landlets WHERE owner_builder_id = ?
      )
    )
  `).bind(builderId).all();
  const instancesByVersionId = new Map();
  for (const row of versionInstances.results) {
    const list = instancesByVersionId.get(row.version_id) ?? [];
    list.push(versionInstanceFromRow(row));
    instancesByVersionId.set(row.version_id, list);
  }
  // #2185: archived_landlet_versions carries a real builder_id column
  // (unlike landlet_versions above, which only has landlet_id and needs
  // the current-ownership join) -- a direct, exact match rather than the
  // "best available approximation" this function's own doc comment
  // describes for landlet_versions.
  const archivedLandletVersions = await db.prepare(`
    SELECT * FROM archived_landlet_versions WHERE builder_id = ? ORDER BY created_at ASC
  `).bind(builderId).all();
  const archivedVersionInstances = archivedLandletVersions.results.length === 0 ? { results: [] } : await db.prepare(`
    SELECT * FROM archived_version_instances WHERE version_id IN (
      SELECT version_id FROM archived_landlet_versions WHERE builder_id = ?
    )
  `).bind(builderId).all();
  const instancesByArchivedVersionId = new Map();
  for (const row of archivedVersionInstances.results) {
    const list = instancesByArchivedVersionId.get(row.version_id) ?? [];
    list.push(versionInstanceFromRow(row));
    instancesByArchivedVersionId.set(row.version_id, list);
  }
  const friendshipContextForExport = await friendshipContext(db, friendships.results, userId);
  return {
    friendships: friendships.results.map((row) =>
      friendshipFromRow(row, userId, friendshipContextForExport)),
    directMessages: directMessages.results.map((row) => directMessageFromRow(row, dmBuilderIds)),
    notifications: notifications.results.map(notificationFromRow),
    productReviews: productReviews.results.map(reviewFromRow),
    sellerFeedback: sellerFeedback.results.map(sellerFeedbackFromRow),
    signPosts: signPosts.results.map(signPostFromRow),
    calendarEvents: calendarEvents.results.map(calendarEventFromRow),
    savedLevelLayouts: savedLayouts.results.map((row) => {
      const instances = instancesBySavedLayoutId.get(row.saved_layout_id) ?? [];
      return { ...savedLayoutFromRow(row), instanceCount: instances.length, instances };
    }),
    landletVersions: landletVersions.results.map((row) => {
      const instances = instancesByVersionId.get(row.version_id) ?? [];
      return { ...versionFromRow(row), instanceCount: instances.length, instances };
    }),
    archivedLandletVersions: archivedLandletVersions.results.map((row) => {
      const instances = instancesByArchivedVersionId.get(row.version_id) ?? [];
      return { ...archivedVersionFromRow(row), instanceCount: instances.length, instances };
    }),
  };
}

// #4142: the account's own conversations with the assistants and the blocks it
// made. These key on the account (user_id), not on a builder profile, so they
// are exported for every account, builder or not. Both sides of an assistant
// thread are the person's to read (the assistant's replies are addressed to
// them); the assistant is named by its username. Who blocked the person is
// deliberately not here ("A block is silent").
async function exportCommunicationData(db, userId) {
  const conversations = await db.prepare(`
    SELECT c.conversation_id, c.status, c.ended_by, c.created_at, c.ended_at, u.username AS assistant_name
    FROM assistant_conversations c LEFT JOIN users u ON u.user_id = c.assistant_user_id
    WHERE c.shopper_user_id = ? ORDER BY c.created_at ASC
  `).bind(userId).all();
  const messages = await db.prepare(`
    SELECT m.conversation_id, m.sender, m.text, m.created_at FROM assistant_messages m
    WHERE m.conversation_id IN (SELECT conversation_id FROM assistant_conversations WHERE shopper_user_id = ?)
    ORDER BY m.created_at ASC
  `).bind(userId).all();
  const questions = await db.prepare(`
    SELECT status, text, answer_text, answered_at, created_at, closed_at FROM assistant_questions
    WHERE shopper_user_id = ? ORDER BY created_at ASC
  `).bind(userId).all();
  // #4598: the addresses the person keeps for shipping (their own data, listed as they entered it).
  const addresses = await db.prepare(
    'SELECT * FROM user_addresses WHERE user_id = ? ORDER BY is_default DESC, created_at ASC, address_id',
  ).bind(userId).all();
  // #4611: the lines of the person's basket (an item and how many; the price is never stored on a line).
  const basketLines = await db.prepare(`
    SELECT b.instance_id, b.quantity, b.added_at, b.updated_at, pi.template_id, ct.name AS product_name,
           ct.seller_id, s.label AS seller_name
    FROM basket_lines b
    LEFT JOIN placed_instances pi ON pi.instance_id = b.instance_id
    LEFT JOIN catalog_templates ct ON ct.template_id = pi.template_id
    LEFT JOIN sellers s ON s.seller_id = ct.seller_id
    WHERE b.user_id = ? ORDER BY b.added_at ASC, b.instance_id
  `).bind(userId).all();
  const blocks = await db.prepare(`
    SELECT b.created_at, u.username AS blocked_name FROM user_blocks b
    LEFT JOIN users u ON u.user_id = b.blocked_user_id
    WHERE b.blocker_user_id = ? ORDER BY b.created_at ASC
  `).bind(userId).all();
  // The feedback reports this account submitted. The attached device facts are
  // the person's own; the render-state ring buffer is a large diagnostic dump
  // and stays out, like the screenshot bytes (only the link is listed).
  const bugReports = await db.prepare(`
    SELECT report_id, description, screenshot_url, user_agent, platform, submitted_at, created_at
    FROM bug_reports WHERE user_id = ? ORDER BY created_at ASC
  `).bind(userId).all();
  // Earlier versions of the person's own reviews and sign posts, kept for
  // disputes (#1975, #2041): the text they wrote before editing or deleting.
  const editHistory = await db.prepare(`
    SELECT source_table, source_id, action, snapshot_json, created_at
    FROM user_content_edit_history WHERE actor_user_id = ? ORDER BY created_at ASC
  `).bind(userId).all();
  // #5600: the threads of the person's own orders (as buyer or seller) with every message in them, the same as their direct messages.
  const orderThreadRows = await db.prepare(`
    SELECT t.thread_id, t.buyer_user_id, t.opened_at, p.product_name, p.seller_name, ou.username AS other_name
    FROM order_threads t
    LEFT JOIN purchases p ON p.purchase_id = COALESCE(t.purchase_id, (SELECT MIN(p2.purchase_id) FROM purchases p2 WHERE p2.basket_order_id = t.basket_order_id AND p2.seller_id IS t.seller_id))
    LEFT JOIN users ou ON ou.user_id = CASE WHEN t.buyer_user_id = ?1 THEN t.seller_user_id ELSE t.buyer_user_id END
    WHERE t.buyer_user_id = ?1 OR t.seller_user_id = ?1 ORDER BY t.opened_at ASC, t.thread_id
  `).bind(userId).all();
  const orderMessageRows = await db.prepare(`
    SELECT m.thread_id, m.sender_user_id, m.text, m.created_at FROM order_messages m
    WHERE m.thread_id IN (SELECT thread_id FROM order_threads WHERE buyer_user_id = ?1 OR seller_user_id = ?1)
    ORDER BY m.created_at ASC, m.message_id
  `).bind(userId).all();
  const byConversation = new Map();
  for (const row of messages.results) {
    if (!byConversation.has(row.conversation_id)) byConversation.set(row.conversation_id, []);
    byConversation.get(row.conversation_id).push({ sender: row.sender, text: row.text, sentAt: row.created_at });
  }
  return {
    assistantConversations: conversations.results.map((row) => ({
      assistant: row.assistant_name,
      status: row.status,
      endedBy: row.ended_by,
      startedAt: row.created_at,
      endedAt: row.ended_at,
      messages: byConversation.get(row.conversation_id) ?? [],
    })),
    assistantQuestions: questions.results.map((row) => ({
      status: row.status,
      question: row.text,
      answer: row.answer_text,
      askedAt: row.created_at,
      answeredAt: row.answered_at,
      closedAt: row.closed_at,
    })),
    blocksMade: blocks.results.map((row) => ({ blocked: row.blocked_name, blockedAt: row.created_at })),
    orderThreads: orderThreadRows.results.map((row) => ({
      role: row.buyer_user_id === userId ? 'buyer' : 'seller',
      otherParty: row.other_name,
      product: row.product_name,
      openedAt: row.opened_at,
      messages: orderMessageRows.results.filter((m) => m.thread_id === row.thread_id)
        .map((m) => ({ from: m.sender_user_id === userId ? 'you' : 'them', text: m.text, sentAt: m.created_at })),
    })),
    addresses: addresses.results.map(addressFromRow),
    basketLines: basketLines.results.map(basketLineFromRow),
    contentEditHistory: editHistory.results.map((row) => {
      let snapshot = null;
      try { snapshot = JSON.parse(row.snapshot_json); } catch { snapshot = row.snapshot_json; }
      return { source: row.source_table, sourceId: row.source_id, action: row.action, snapshot, at: row.created_at };
    }),
    bugReports: bugReports.results.map((row) => ({
      reportId: row.report_id,
      description: row.description,
      screenshotUrl: row.screenshot_url,
      userAgent: row.user_agent,
      platform: row.platform,
      submittedAt: row.submitted_at,
      createdAt: row.created_at,
    })),
  };
}

async function handleExportData(request, db) {
  const user = await requireCurrentUser(request, db);
  await checkRateLimit(db, `export-data:${user.user_id}`, EXPORT_DATA_RATE_LIMIT_MAX);
  const builderRow = await db.prepare('SELECT * FROM builders WHERE user_id = ?').bind(user.user_id).first();
  const sellerRow = await db.prepare('SELECT * FROM sellers WHERE user_id = ?').bind(user.user_id).first();
  // Status/timestamps only -- never a raw Didit payload, which is a third
  // party's data about this account, not the account's own authored content.
  const diditSessions = await db.prepare(`
    SELECT session_id, status, created_at, processed_at FROM didit_verification_sessions
    WHERE user_id = ? ORDER BY created_at ASC
  `).bind(user.user_id).all();
  // #2385 (owner decision 2026-10-25, resolving the gap #1983's own scope
  // survey left open): account_moderation_decisions (migrations/0110) is
  // this app's most direct "what does higglehaven know about me and why"
  // record, so it belongs in a right-to-access export -- but only
  // `outcome`/`decidedAt` and `reasoning` itself (the human-readable
  // judgment summary #1404 designed this column to hold, e.g. "repeat
  // violation of X policy"), never `rubricVersion` or the secondary-review
  // fields (`reviewStatus`/`reviewedBy`/`reviewOutcome`/`reviewNotes`/
  // `reviewedAt`) -- those describe moderation methodology, which the
  // owner's standing call on the rubric itself (same reasoning #1983
  // already flagged for the tax-ID question) says should never be exposed
  // anywhere a user, including the decision's own subject, could read it
  // and reverse-engineer how to stay just under it. `decisionType`/
  // `subjectRef`/`decidedBy`/`decisionId` are left out too -- internal
  // case-routing/audit-trail plumbing, not part of what was decided or why.
  // Scoped by subject_builder_id, same builderRow guard every other
  // builder-keyed export below already uses -- a builder-less account has
  // no moderation history to report.
  const moderationDecisions = builderRow ? await db.prepare(`
    SELECT outcome, reasoning, decided_at FROM account_moderation_decisions
    WHERE subject_builder_id = ? ORDER BY decided_at ASC
  `).bind(builderRow.builder_id).all() : { results: [] };
  return json({
    exportedAt: new Date().toISOString(),
    profile: {
      account: userFromRow(user),
      builder: builderRow ? builderFromRow(builderRow) : null,
      seller: sellerRow ? sellerFromRow(sellerRow) : null,
      diditVerificationSessions: diditSessions.results.map((row) => ({
        sessionId: row.session_id,
        status: row.status,
        createdAt: row.created_at,
        processedAt: row.processed_at,
      })),
      moderationDecisions: moderationDecisions.results.map((row) => ({
        outcome: row.outcome,
        reasoning: row.reasoning,
        decidedAt: row.decided_at,
      })),
    },
    commerce: await exportCommerceData(db, builderRow, user.user_id, sellerRow?.seller_id ?? null),
    social: builderRow ? await exportSocialSection(db, builderRow.builder_id, user.user_id) : null,
    communication: await exportCommunicationData(db, user.user_id),
  });
}

// #1985 (sub-issue of #1983): every one of these tables scopes by
// builder_id, not user_id or seller_id -- bundles/purchases(as buyer)/
// owned_avatars/owned_animations/video_generation_jobs/higgles_redemptions/
// higgles_earnings_events have no seller_id FK at all, so a builder-less
// account (never created a builder profile) has nothing to export here.
// tax_1099_forms is the one exception -- it's keyed by user_id, not
// builder_id (migrations/0081), so it's fetched independently below rather
// than gated on builderRow existing.
// Owner decision 2026-10-24 (#1985, resolving #1983's own "Real judgment
// calls" section): include tax_1099_forms submission metadata (form type,
// tax year, status, gross income, generated/approved/filed timestamps) but
// exclude the raw decrypted taxIdNumber/foreignTaxId -- these fields are
// AES-GCM-encrypted at rest specifically because they're sensitive, and a
// general-purpose export endpoint isn't purpose-built for handling that one
// field safely. tax1099Forms below therefore never reads payee_tax_id_encrypted
// at all (not even to omit it after the fact), and payee_email/
// payee_tax_form_type are left out too -- the former duplicates
// profile.account.email, the latter duplicates profile.account.taxFormType
// (userFromRow), neither is "form type/date/filing status."
// Also deliberately excludes owned_avatar_purchases/owned_animation_purchases
// -- internal bookkeeping tables (idempotency/cascade-delete plumbing for the
// purchase-grants-ownership flow), not independent user-facing data: every
// field either of them carries (purchase_id, template_id) is already present
// on the corresponding owned_avatars/owned_animations row itself.
async function exportCommerceData(db, builderRow, userId, sellerId) {
  const tax1099Forms = await db.prepare(`
    SELECT form_id, tax_year, form_type, status, gross_income_cents, generated_at, approved_at, filed_at, filing_reference
    FROM tax_1099_forms WHERE user_id = ? ORDER BY tax_year DESC, form_type ASC
  `).bind(userId).all();
  const tax1099FormsExport = tax1099Forms.results.map((row) => ({
    formId: row.form_id,
    taxYear: row.tax_year,
    formType: row.form_type,
    status: row.status,
    grossIncomeCents: row.gross_income_cents,
    generatedAt: row.generated_at,
    approvedAt: row.approved_at,
    filedAt: row.filed_at,
    filingReference: row.filing_reference,
  }));

  // #5135: what the person owes on a tab for purchases too small for a card, keyed on the account so it is read with or without a builder profile.
  const purchaseTabs = (await db.prepare(`
    SELECT tab_id, state, amount_cents, first_line_at, settled_at, written_off_at, created_at
    FROM purchase_tabs WHERE user_id = ? ORDER BY created_at DESC
  `).bind(userId).all()).results.map((row) => ({
    tabId: row.tab_id,
    state: row.state,
    amountCents: row.amount_cents,
    firstLineAt: row.first_line_at,
    settledAt: row.settled_at,
    writtenOffAt: row.written_off_at,
    createdAt: row.created_at,
  }));

  // #5140: bank payments the person started, whatever came of them (on its way, arrived, did not go through), keyed on the
  // account like the tab above. One that arrived is also an ordinary purchase in purchasesAsBuyer.
  const bankPayments = (await db.prepare(`
    SELECT product_name, product_count, quantity, amount_cents, status, created_at, updated_at
    FROM bank_payments WHERE user_id = ? ORDER BY created_at DESC
  `).bind(userId).all()).results.map((row) => ({
    productName: row.product_name,
    productCount: row.product_count,
    quantity: row.quantity,
    amountCents: row.amount_cents,
    status: row.status,
    startedAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  // #5141: bank payments of theirs that arrived and were then returned by their bank, keyed on the account. The order each
  // belonged to is in purchasesAsBuyer (refunded); this says it was a return, how much the bank took, and whether it was settled.
  const bankReturns = (await db.prepare(`
    SELECT r.returned_cents, r.dispute_reason, r.settled_at, r.created_at, p.product_name
    FROM bank_returns r LEFT JOIN purchases p ON p.purchase_id = r.purchase_id
    WHERE r.user_id = ? ORDER BY r.created_at DESC
  `).bind(userId).all()).results.map((row) => ({
    productName: row.product_name,
    returnedCents: row.returned_cents,
    reason: row.dispute_reason,
    returnedAt: row.created_at,
    settledAt: row.settled_at,
  }));

  // #5921: what was taken from them, as a seller, when a card dispute opened on one of their sales, and what was sent back when
  // it was won. The sale itself is among their sales; this says what the dispute did to their money. Amounts and states only.
  const disputeRecoveries = sellerId ? (await db.prepare(`
    SELECT d.disputed_cents, d.recovered_cents, d.recovery_state, d.put_back_state, d.put_back_cents, d.created_at, d.updated_at, p.product_name
    FROM dispute_recoveries d LEFT JOIN purchases p ON p.purchase_id = d.purchase_id
    WHERE d.seller_id = ? ORDER BY d.created_at DESC
  `).bind(sellerId).all()).results.map((row) => ({
    productName: row.product_name,
    disputedCents: row.disputed_cents,
    takenBackCents: row.recovered_cents,
    takenBackState: row.recovery_state,
    sentBackCents: row.put_back_cents,
    sentBackState: row.put_back_state,
    openedAt: row.created_at,
    updatedAt: row.updated_at,
  })) : [];

  // #5921 leaf 3: what they owe higglehaven for a card dispute they lost (the provider's fee), and what has been taken from them toward it.
  const sellerDebts = sellerId ? (await db.prepare(`
    SELECT d.fee_cents, d.collected_cents, d.state, d.created_at, d.updated_at, p.product_name
    FROM seller_debts d LEFT JOIN purchases p ON p.purchase_id = d.purchase_id
    WHERE d.seller_id = ? ORDER BY d.created_at DESC
  `).bind(sellerId).all()).results.map((row) => ({
    productName: row.product_name,
    feeCents: row.fee_cents,
    collectedCents: row.collected_cents,
    state: row.state,
    recordedAt: row.created_at,
    updatedAt: row.updated_at,
  })) : [];

  // #5141: avatars and animations that were theirs to use while a bank payment for them was on its way, keyed on the account.
  // `endedAt` is when that payment arrived (the purchase in purchasesAsBuyer then backs it) or did not go through (it left).
  const bankEarlyUse = (await db.prepare(`
    SELECT g.kind, g.amount_cents, g.created_at, g.ended_at, t.name AS product_name
    FROM bank_early_grants g LEFT JOIN catalog_templates t ON t.template_id = g.template_id
    WHERE g.user_id = ? AND g.applied = 1 ORDER BY g.created_at DESC
  `).bind(userId).all()).results.map((row) => ({
    productName: row.product_name,
    kind: row.kind,
    amountCents: row.amount_cents,
    startedAt: row.created_at,
    endedAt: row.ended_at,
  }));

  // #5135: the card the person has agreed may be charged for a tab (Stripe holds the card; only its brand and last four are ours), null when none was ever saved.
  // #5924: their consent to their own seller balance being debited for their purchases (which wording, and when), keyed on the account.
  const spendConsentRow = await db.prepare('SELECT wording_version, consented_at FROM seller_spend_consents WHERE user_id = ?').bind(userId).first();
  const spendEarningsConsent = spendConsentRow ? { wordingVersion: spendConsentRow.wording_version, consentedAt: spendConsentRow.consented_at } : null;
  const tabCardRow = await db.prepare('SELECT card_brand, card_last4, agreed_at, confirmed_at FROM tab_cards WHERE user_id = ?').bind(userId).first();
  const tabCard = tabCardRow
    ? { cardBrand: tabCardRow.card_brand, cardLast4: tabCardRow.card_last4, agreedAt: tabCardRow.agreed_at, confirmedAt: tabCardRow.confirmed_at }
    : null;

  // #4142: a seller's own listings (what they put up for sale). The joins on
  // catalog_templates further down describe what a person OWNS; this is what
  // they SELL. No embedding, moderation flag or test-model marker.
  const listingRows = sellerId ? (await db.prepare(`
    SELECT template_id, product_id, name, category, subcategory, color, width_m, depth_m, height_m,
           price_cents, stock_quantity, model_url, image_url, delisted_at, created_at, updated_at, metadata_json
    FROM catalog_templates WHERE seller_id = ? ORDER BY created_at DESC
  `).bind(sellerId).all()).results : [];
  // #5258: what the seller wrote about a product (a description and their own detail rows) is theirs, so it goes with the rest of the listing.
  const sellerText = (row) => {
    try {
      const metadata = JSON.parse(row.metadata_json || '{}');
      return {
        description: typeof metadata.description === 'string' ? metadata.description : '',
        specs: Array.isArray(metadata.specs) ? metadata.specs.map((r) => ({ label: String(r?.label ?? ''), value: String(r?.value ?? '') })) : [],
      };
    } catch { return { description: '', specs: [] }; }
  };
  const listings = listingRows.map((row) => ({
    ...sellerText(row),
    templateId: row.template_id,
    productId: row.product_id,
    name: row.name,
    category: row.category,
    subcategory: row.subcategory,
    color: row.color,
    dimensions: { width: row.width_m, depth: row.depth_m, height: row.height_m },
    priceCents: row.price_cents,
    stockQuantity: row.stock_quantity,
    modelUrl: row.model_url,
    imageUrl: row.image_url,
    delistedAt: row.delisted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  if (!builderRow) {
    return {
      purchasesAsBuyer: [],
      ownedAvatars: [],
      ownedAnimations: [],
      videoGenerationJobs: [],
      avatarGenerationJobs: [],
      higglesRedemptions: [],
      higglesEarningsEvents: [],
      higglesBalanceChanges: [],
      bundles: [],
      commissionHolds: [],
      auctionsRun: [],
      auctionBidsPlaced: [],
      suspendedPlacements: [],
      creditOrbsCollected: [],
      listings,
      tax1099Forms: tax1099FormsExport,
      purchaseTabs,
      bankPayments,
      bankReturns,
      disputeRecoveries,
      sellerDebts,
      bankEarlyUse,
      tabCard,
      spendEarningsConsent,
    };
  }
  const builderId = builderRow.builder_id;

  const purchasesAsBuyer = await db.prepare(`
    SELECT * FROM purchases WHERE buyer_builder_id = ? ORDER BY created_at DESC
  `).bind(builderId).all();

  const ownedAvatars = await db.prepare(`
    SELECT catalog_templates.*, owned_avatars.purchased_at AS owned_purchased_at
    FROM owned_avatars
    JOIN catalog_templates ON catalog_templates.template_id = owned_avatars.template_id
    WHERE owned_avatars.builder_id = ?
    ORDER BY owned_avatars.purchased_at DESC
  `).bind(builderId).all();

  const ownedAnimations = await db.prepare(`
    SELECT catalog_templates.*, owned_animations.purchased_at AS owned_purchased_at
    FROM owned_animations
    JOIN catalog_templates ON catalog_templates.template_id = owned_animations.template_id
    WHERE owned_animations.builder_id = ?
    ORDER BY owned_animations.purchased_at DESC
  `).bind(builderId).all();

  const videoGenerationJobs = await db.prepare(`
    SELECT * FROM video_generation_jobs WHERE builder_id = ? ORDER BY created_at DESC
  `).bind(builderId).all();

  // #5758: the builder's own avatar-from-a-picture jobs (the skeleton steps on a model they made).
  const avatarGenerationJobs = await db.prepare(`
    SELECT * FROM avatar_generation_jobs WHERE builder_id = ? ORDER BY created_at DESC
  `).bind(builderId).all();

  const higglesRedemptions = await db.prepare(`
    SELECT * FROM higgles_redemptions WHERE builder_id = ? ORDER BY created_at DESC
  `).bind(builderId).all();

  const higglesEarningsEvents = await db.prepare(`
    SELECT * FROM higgles_earnings_events WHERE builder_id = ? ORDER BY created_at DESC
  `).bind(builderId).all();

  // #5912: every change to the builder's higgle balance, newest first (the history starts when the ledger did).
  const higglesBalanceChanges = await db.prepare(`
    SELECT * FROM higgles_balance_changes WHERE builder_id = ? ORDER BY change_id DESC
  `).bind(builderId).all();

  const bundles = await db.prepare(`
    SELECT * FROM bundles WHERE builder_id = ? ORDER BY created_at DESC, bundle_id DESC
  `).bind(builderId).all();

  // #4142: the builder's own money held back from release, and the auctions
  // they ran or bid in. Plain fields only (no resolution tokens or internal
  // timestamps); the amounts and dates are what the person could be asked about.
  const commissionHolds = await db.prepare(`
    SELECT hold_id, purchase_id, amount_cents, release_at, released_at, revoked_at, created_at
    FROM commission_holds WHERE builder_id = ? ORDER BY created_at DESC
  `).bind(builderId).all();
  const auctionsRun = await db.prepare(`
    SELECT auction_id, landlet_id, starting_bid_cents, status, ends_at, winning_bid_id, created_at
    FROM auctions WHERE seller_builder_id = ? ORDER BY created_at DESC
  `).bind(builderId).all();
  // What the builder had placed when a suspension took it down, so they are
  // never left wondering what used to stand there (the builder has full
  // information about their own landlet).
  const suspendedPlacements = await db.prepare(`
    SELECT landlet_id, template_id, instance_json, removed_at, restored_at, cleared_at
    FROM suspended_seller_instance_snapshots WHERE builder_id = ? ORDER BY removed_at DESC
  `).bind(builderId).all();
  const creditOrbsCollected = await db.prepare(`
    SELECT orb_id, landlet_id, collected_at FROM credit_orbs
    WHERE collected_by_builder_id = ? ORDER BY collected_at DESC
  `).bind(builderId).all();
  const auctionBidsPlaced = await db.prepare(`
    SELECT bid_id, auction_id, amount_cents, created_at
    FROM auction_bids WHERE bidder_builder_id = ? ORDER BY created_at DESC
  `).bind(builderId).all();

  return {
    purchasesAsBuyer: purchasesAsBuyer.results.map((row) => ({ ...purchaseFromRow(row), ...trackingFromRow(row), shippingAddress: shippingAddressFromRow(row.shipping_address_json) })), // #4600: the buyer's own order reads its tracking; the address is the buyer's own personal data (the right to see what is held about them)
    ownedAvatars: ownedAvatars.results.map((row) => ({ ...templateFromRow(row), purchasedAt: row.owned_purchased_at })),
    ownedAnimations: ownedAnimations.results.map((row) => ({ ...templateFromRow(row), purchasedAt: row.owned_purchased_at })),
    videoGenerationJobs: videoGenerationJobs.results.map((row) => ({
      jobId: row.job_id,
      providerTaskId: row.provider_task_id,
      status: row.status,
      modelUrl: row.model_url,
      error: row.error_message,
      createdAt: row.created_at,
      processedAt: row.processed_at,
    })),
    avatarGenerationJobs: avatarGenerationJobs.results.map((row) => ({
      jobId: row.job_id,
      modelJobId: row.model_job_id,
      stage: row.stage,
      status: row.status,
      modelUrl: row.model_url,
      error: row.error_message,
      createdAt: row.created_at,
      processedAt: row.processed_at,
    })),
    higglesRedemptions: higglesRedemptions.results.map((row) => ({
      redemptionId: row.redemption_id,
      amountCents: row.amount_cents,
      stripeTransferId: row.stripe_transfer_id,
      stripePayoutId: row.stripe_payout_id,
      createdAt: row.created_at,
    })),
    higglesEarningsEvents: higglesEarningsEvents.results.map((row) => ({
      eventId: row.event_id,
      amountCents: row.amount_cents,
      amountUnits: row.amount_units ?? 0, // #5248: the part of the earning under a cent, in millionths of a cent
      createdAt: row.created_at,
    })),
    higglesBalanceChanges: higglesBalanceChanges.results.map((row) => ({
      changeId: row.change_id,
      deltaUnits: row.delta_units, // millionths of a cent, signed
      balanceAfterCents: row.balance_after_cents,
      fractionAfterUnits: row.fraction_after_units,
      kind: row.kind,
      purchaseId: row.purchase_id,
      redemptionId: row.redemption_id,
      bidId: row.bid_id,
      landletId: row.landlet_id,
      createdAt: row.created_at,
    })),
    bundles: bundles.results.map(bundleFromRow),
    commissionHolds: commissionHolds.results.map((row) => ({
      holdId: row.hold_id,
      purchaseId: row.purchase_id,
      amountCents: row.amount_cents,
      releaseAt: row.release_at,
      releasedAt: row.released_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    })),
    auctionsRun: auctionsRun.results.map((row) => ({
      auctionId: row.auction_id,
      landletId: row.landlet_id,
      startingBidCents: row.starting_bid_cents,
      status: row.status,
      endsAt: row.ends_at,
      winningBidId: row.winning_bid_id,
      createdAt: row.created_at,
    })),
    auctionBidsPlaced: auctionBidsPlaced.results.map((row) => ({
      bidId: row.bid_id,
      auctionId: row.auction_id,
      amountCents: row.amount_cents,
      createdAt: row.created_at,
    })),
    suspendedPlacements: suspendedPlacements.results.map((row) => {
      let instance = null;
      try { instance = JSON.parse(row.instance_json); } catch { instance = row.instance_json; }
      return {
        landletId: row.landlet_id,
        templateId: row.template_id,
        instance,
        removedAt: row.removed_at,
        restoredAt: row.restored_at,
        clearedAt: row.cleared_at,
      };
    }),
    creditOrbsCollected: creditOrbsCollected.results.map((row) => ({
      orbId: row.orb_id,
      landletId: row.landlet_id,
      collectedAt: row.collected_at,
    })),
    listings,
    tax1099Forms: tax1099FormsExport,
    purchaseTabs,
    bankPayments,
    bankReturns,
    disputeRecoveries,
    sellerDebts,
    bankEarlyUse,
    tabCard,
    spendEarningsConsent,
  };
}

// #2542: handleVerifyEmail/handleRequestPasswordReset/handleResetPassword
// all moved to worker/lib/auth-routes.js -- see that module's own header
// comment.

// #199: a seller's claimed landlet (aliased `owned` by every caller of
// this fragment) stops locking their "one claimed landlet" slot the
// moment they've committed to giving it up — a $0-starting auction is
// that commitment from the instant it starts; any other starting bid
// becomes the same commitment as soon as the first bid lands, since a bid
// guarantees the land eventually transfers either way (docs/SPEC.md §5).
// Purely derived from auctions/auction_bids already on hand, no new
// landlet state — ownership itself doesn't move until the auction
// actually resolves (resolveAuction), so this only changes claim
// eligibility, never who currently owns/builds on the landlet.
//
// Moved to worker/lib/land-cap.js (see that module's own header comment) —
// re-imported below rather than declared here because exporting it
// directly from this file (wrangler.jsonc's "main") broke `wrangler dev`.



// docs/SPEC.md §5's "greenbelt via inactivity" land-reclamation mechanic
// (#325) — land held by a genuinely abandoned builder cycles back toward
// greenbelt via the same $0-reserve-auction path #199 already established
// for a voluntary $0 start ("$0 minimum bid = immediate land-cap release
// once bid on/resolved"), rather than sitting untouched forever. The
// owner's own decision on both open questions #325 flagged: 30 days, and
// "any login counts as activity — even if only logging in for shopping or
// selling" (hence bumping last_active_at from every resolved builder
// profile, not just mutations — see getOrCreateBuilderForUser).
const INACTIVITY_AUCTION_DAYS = 30;

// A single atomic bulk INSERT rather than a per-landlet read-then-insert
// loop: each row's own correlated NOT EXISTS subquery is evaluated
// against the same in-progress statement, so this is race-safe against a
// builder starting their own voluntary auction (or another scheduled run
// overlapping) the same way the single-row version in handleStartAuction
// already is (#265) — just extended to cover however many landlets
// qualify in one pass instead of one. last_active_at IS NOT NULL
// deliberately excludes any builder who simply hasn't acted since
// migrations/0067 landed yet (see that migration's own comment) — NULL
// means "not yet tracked," not "long inactive," and treating it as the
// latter would auto-auction every pre-existing builder's land the moment
// this cron first runs. auction_id is generated in SQL (not
// crypto.randomUUID(), unavailable per-row in a single bulk statement)
// but is unique and namespaced the same way every other auction_id is.
// #783: the owner's own call (live voice, 2026-10-06) on this issue's
// original ask — every other state-changing event in this file notifies
// the affected builder, but putting their land up for auction here never
// did, even though resolution (up to 24h later) does. RETURNING lets this
// stay the single atomic bulk INSERT above's own comment already
// explains the need for — no separate SELECT, so nothing can see a
// landlet as "just auctioned" without also seeing who to notify about it.
async function autoAuctionInactiveLandlets(db) {
  const cutoff = new Date(Date.now() - INACTIVITY_AUCTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const endsAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(); // matches handleStartAuction's own default duration
  const inserted = await db.prepare(`
    INSERT INTO auctions (auction_id, landlet_id, seller_builder_id, starting_bid_cents, ends_at, inactivity_triggered)
    SELECT 'auction-' || lower(hex(randomblob(16))), landlets.landlet_id, landlets.owner_builder_id, 0, ?, 1
    FROM landlets
    JOIN builders ON builders.builder_id = landlets.owner_builder_id
    WHERE landlets.status = 'claimed'
      AND builders.last_active_at IS NOT NULL
      AND builders.last_active_at < ?
      AND NOT EXISTS (
        SELECT 1 FROM auctions WHERE auctions.landlet_id = landlets.landlet_id AND auctions.status = 'active'
      )
    RETURNING landlet_id, seller_builder_id
  `).bind(endsAt, cutoff).run();
  // #1694: fireNotifications' own plain sequential loop rethrows (and
  // aborts) on any non-FK error, which would otherwise silently skip the
  // notification for every builder after the failing one in this tick's
  // RETURNING set -- the auction itself is already committed above either
  // way, so a failed notification here is only a missed FYI, never a
  // correctness gap, and isolating each one keeps a transient failure from
  // cascading to the rest.
  for (const row of inserted.results) {
    try {
      // The person reads the lándlet's name, never its internal id.
      const landletName = (await db.prepare('SELECT name FROM landlets WHERE landlet_id = ?').bind(row.landlet_id).first())?.name;
      await fireNotification(
        db,
        row.seller_builder_id,
        // Not "bid to keep it" — there's no cancel/reclaim path once this
        // runs (a separate, already-flagged gap), and a $0 starting bid
        // means the owner loses the land to a bidder or to greenbelt either
        // way once it resolves (resolveAuction's own no-bid/winner branches),
        // never back to themselves. Purely informational.
        `Your lándlet ${landletName ? `"${landletName}" ` : ''}has been inactive for ${INACTIVITY_AUCTION_DAYS}+ days and was automatically put up for a $0 starting-bid auction — it will go to a bidder, or revert to greenbelt, once the auction resolves.`,
      );
    } catch (err) {
      console.error('autoAuctionInactiveLandlets: failed to notify', row.seller_builder_id, err);
    }
  }
}

// #783 (continued): the owner's own expansion of this issue's scope, past
// the notification above — a warning sent while there's still time to
// act, not just a report after the land is already gone. Lives on
// builders (migrations/0109), mirroring last_active_at itself, rather
// than on landlets: #799's own comment already establishes at most one
// claimed landlet per builder, so there's nothing ambiguous about which
// landlet a builder-scoped warning refers to. inactivity_warning_sent_at
// IS NULL is this function's own idempotency guard — without it, this
// would re-notify the same builder every */10 cron tick for the whole
// 3-day warning window. Cleared back to NULL by getOrCreateBuilderForUser
// the moment the builder is active again (same statement that bumps
// last_active_at), so a later inactivity cycle warns again rather than
// staying permanently silenced by one stale row.
const INACTIVITY_WARNING_DAYS = 3;

export async function warnInactiveLandletOwners(db) {
  const auctionCutoff = new Date(Date.now() - INACTIVITY_AUCTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const warningCutoff = new Date(
    Date.now() - (INACTIVITY_AUCTION_DAYS - INACTIVITY_WARNING_DAYS) * 24 * 60 * 60 * 1000,
  ).toISOString();
  const warned = await db.prepare(`
    UPDATE builders
    SET inactivity_warning_sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE last_active_at IS NOT NULL
      AND last_active_at < ?
      AND last_active_at >= ?
      AND inactivity_warning_sent_at IS NULL
      AND EXISTS (
        SELECT 1 FROM landlets
        WHERE landlets.owner_builder_id = builders.builder_id AND landlets.status = 'claimed'
          AND NOT EXISTS (
            SELECT 1 FROM auctions WHERE auctions.landlet_id = landlets.landlet_id AND auctions.status = 'active'
          )
      )
    RETURNING builder_id
  `).bind(warningCutoff, auctionCutoff).run();
  // #1693: the UPDATE above is this function's own idempotency guard
  // (inactivity_warning_sent_at IS NULL) as well as the mutation — it
  // commits for every matching builder before any notification is even
  // attempted. fireNotifications' shared loop rethrows any non-FK error
  // and aborts outright, which used to leave every builder after the
  // failing one permanently un-warned (their guard was already flipped,
  // with no retry path) and silently defeat the whole feature for them.
  // Isolating each builder's own attempt, and re-arming just that
  // builder's guard on failure, is the same "claim committed before the
  // fallible step; re-arm on failure" shape #1688 fixed for the
  // migration-drift alert, scoped per-row here instead of to a single
  // id=1 row.
  for (const row of warned.results) {
    try {
      await fireNotification(
        db,
        row.builder_id,
        `Your lándlet has been inactive for ${INACTIVITY_AUCTION_DAYS - INACTIVITY_WARNING_DAYS} days. Log in within ${INACTIVITY_WARNING_DAYS} days or it will automatically go up for a $0 starting-bid auction.`,
      );
    } catch (error) {
      console.error('warnInactiveLandletOwners: failed to notify builder, re-arming for a future retry', row.builder_id, error);
      await db.prepare(
        'UPDATE builders SET inactivity_warning_sent_at = NULL WHERE builder_id = ?',
      ).bind(row.builder_id).run();
    }
  }
}

async function explainClaimConflict(db, landletId, builderId) {
  const landlet = await db.prepare('SELECT status, owner_builder_id, landlet_type, landlet_class FROM landlets WHERE landlet_id = ?').bind(landletId).first();
  if (!landlet) throw new HttpError('Lándlet not found', 404, { code: ERROR_CODES.LANDLET_NOT_FOUND });
  if (landlet.landlet_type === 'water') {
    throw new HttpError('Water cannot be claimed', 409);
  }
  if (landlet.status !== 'greenbelt' || landlet.owner_builder_id !== null) {
    throw new HttpError('Lándlet is not available to claim', 409, { code: ERROR_CODES.LANDLET_NOT_CLAIMABLE });
  }
  // #1703: a Class 2+ landlet (landlet_class > 1) is never free to claim --
  // only an auction win grants more than the free Class 1 starter size.
  if (landlet.landlet_class !== 1) {
    throw new HttpError('This lándlet is larger than the free starter size -- it can only be acquired via auction', 409);
  }

  const owned = await db.prepare(`
    SELECT landlet_id FROM landlets AS owned
    WHERE owned.owner_builder_id = ? AND owned.status = 'claimed'
      AND NOT ${LANDLET_RELEASED_VIA_AUCTION_SQL}
    LIMIT 1
  `).bind(builderId).first();
  if (owned) throw new HttpError('Builder already owns a claimed lándlet', 409);

  throw new HttpError('That lándlet couldn\'t be claimed', 409, { code: ERROR_CODES.LANDLET_NOT_CLAIMABLE });
}


export function isoDateString(value, field) {
  const text = stringValue(value, field);
  if (Number.isNaN(new Date(text).getTime())) {
    throw new HttpError(`${field} must be a valid date/time string`, 400);
  }
  return new Date(text).toISOString();
}

// Exported for worker/lib/reputation.js (#2532) -- its own moved seller-
// feedback handlers need this same row formatter (also still used
// directly here by handleExportData's own GDPR export).
export function sellerFeedbackFromRow(row) {
  return {
    feedbackId: row.feedback_id,
    purchaseId: row.purchase_id,
    sellerId: row.seller_id,
    // #3142: current username when the query resolved it (current_author_label),
    // else the name as it was when this was written. GDPR export rows are
    // plain SELECT *, so they keep the stored name.
    authorLabel: row.current_author_label ?? row.author_label,
    rating: row.rating,
    text: row.text,
    createdAt: row.created_at,
    userId: row.buyer_user_id ?? null,
  };
}

function routePath(pathname) {
  // #1546: same malformed-percent-escape risk handleUploadedAsset's own
  // decodeURIComponent already guards for /uploads/* -- without this, a
  // bad escape here throws an uncaught URIError that falls through to a
  // generic, logged 500 instead of a clean 400.
  try {
    return pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    throw new HttpError('Invalid path encoding', 400);
  }
}

// placed_instances/catalog_templates FK columns otherwise surface a
// nonexistent reference as a raw SQLite constraint failure — caught by
// databaseHttpError below as a generic 409, instead of a clean, specific
// 400 pinpointing which field was bad. Checked up front here so this one
// well-trodden path (placing/moving an instance) keeps its precise message;
// newer routes (landlets/versions/candidates) rely on databaseHttpError
// alone rather than duplicating a pre-check per reference.
// Exported for worker/lib/social.js (#2537) -- handleFriendships' own POST
// branch needs this same single-value existence check, but it can't move
// there: 8 call sites span catalog/instance/landlet handlers well outside
// the social domain (distinct from validation.js's own plural
// assertReferencesExist, a bulk IN(...) check for a different shape of
// caller).
export async function assertReferenceExists(db, table, column, value, field) {
  const row = await db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).bind(value).first();
  if (!row) throw new HttpError(`${field} "${value}" does not exist`, 400);
}

// #1975: records a full snapshot of `row` (as it existed right before a
// user edited/deleted their own content) into user_content_edit_history
// (migrations/0129) — "in case of disputes," per the owner's own framing,
// not an audit log of the action alone. Shared across every content type
// this applies to, rather than a bespoke history table per type.
// Exported for worker/lib/reputation.js (#2532) -- its own moved review/
// feedback PATCH/DELETE branches need this same history snapshot (also
// still used directly here by calendar_events' own PATCH/DELETE).
export async function recordContentEditHistory(db, sourceTable, sourceId, action, row, actorUserId) {
  await db.prepare(`
    INSERT INTO user_content_edit_history (history_id, source_table, source_id, action, snapshot_json, actor_user_id)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(`history-${crypto.randomUUID()}`, sourceTable, sourceId, action, JSON.stringify(row), actorUserId).run();
}

// #1978: D1 caps a single query at 100 bound parameters
// (developers.cloudflare.com/d1/platform/limits) -- a deduplicated value
// set past that limit would otherwise throw a raw D1 error here instead
// of this function's own clean "does not exist" message. Chunking fixes
// every caller of assertReferencesExist at the source rather than
// needing each one capped to this limit individually. Shared by
// selectRowsByIdsChunked below for the same reason, for callers (GET
// /api/builders?ids=.../sellers?ids=..., #2038) that query directly
// rather than through assertReferencesExist.
const D1_MAX_BOUND_PARAMETERS = 100;

// #2038: GET /api/builders?ids=... and GET /api/sellers?ids=... accept up
// to 200 ids but bound them in one unchunked IN (...) query -- the same
// D1 100-bound-parameter hazard the comment above already warned about
// for this exact endpoint, without actually fixing it. Chunks the lookup
// and re-sorts the merged rows afterward, since each chunk's own query
// only sorts within that chunk, not across all of them.
export async function selectRowsByIdsChunked(db, table, idColumn, ids) {
  const rows = [];
  for (let i = 0; i < ids.length; i += D1_MAX_BOUND_PARAMETERS) {
    const chunk = ids.slice(i, i + D1_MAX_BOUND_PARAMETERS);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db.prepare(
      `SELECT * FROM ${table} WHERE ${idColumn} IN (${placeholders})`,
    ).bind(...chunk).all();
    rows.push(...results);
  }
  rows.sort((a, b) => {
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
    return a[idColumn] < b[idColumn] ? -1 : a[idColumn] > b[idColumn] ? 1 : 0;
  });
  return rows;
}


// Shared by assertCropWithinTemplateBounds and assertValidExtensible below
// — the same x/width, y/depth, z/height mapping src/main.js's own
// AXIS_DIMENSION_KEY uses, so a template's extensible axes and its crop
// bounds are always checked against the same dimension.
const EXTENSIBLE_DIMENSION_KEY_BY_AXIS = { x: 'width', y: 'depth', z: 'height' };

// #338: whether two crop objects describe the same override, regardless of
// key order — used by the single-instance PATCH/PUT handler to tell "this
// request actually changed the crop" apart from "this request just resent
// the instance's existing crop unchanged" (which src/main.js's syncUpdate
// always does, since it round-trips the mesh's full state on every edit).
export function cropsEqual(a, b) {
  const axes = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const axis of axes) {
    if (a[axis] !== b[axis]) return false;
  }
  return true;
}

// Confirms every instance's crop overrides actually reference an axis the
// instance's template declared extensible (via metadata.extensible, see
// validateTemplate) and fall within that axis's [minM, template's own max
// dimension for that axis] range. Runs after the FK checks that already
// guarantee templateId exists, so a missing template here would only
// happen for an instance with no crop at all (skipped) or a genuine race.
// #2707: chunked at D1_MAX_BOUND_PARAMETERS -- same gap getInstancesById
// had for the same PUT /landlets/:id/draft caller, fixed by #2216.
export async function assertCropWithinTemplateBounds(db, instances) {
  const withCrop = instances.filter((instance) => Object.keys(instance.crop).length > 0);
  if (withCrop.length === 0) return;
  const templateIds = [...new Set(withCrop.map((instance) => instance.templateId))];
  const rows = [];
  for (let i = 0; i < templateIds.length; i += D1_MAX_BOUND_PARAMETERS) {
    const chunk = templateIds.slice(i, i + D1_MAX_BOUND_PARAMETERS);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db.prepare(
      `SELECT * FROM catalog_templates WHERE template_id IN (${placeholders})`,
    ).bind(...chunk).all();
    rows.push(...results);
  }
  const templatesById = new Map(rows.map((row) => [row.template_id, templateFromRow(row)]));
  const dimensionKeyByAxis = EXTENSIBLE_DIMENSION_KEY_BY_AXIS;
  for (const instance of withCrop) {
    const template = templatesById.get(instance.templateId);
    if (!template) continue;
    for (const [axis, length] of Object.entries(instance.crop)) {
      const extensible = template.metadata?.extensible?.[axis];
      if (!extensible) {
        throw new HttpError(`Template "${instance.templateId}" is not extensible along "${axis}"`, 400);
      }
      const maxLength = template.dimensions[dimensionKeyByAxis[axis]];
      if (length < extensible.minM || length > maxLength) {
        throw new HttpError(
          `crop.${axis} for template "${instance.templateId}" must be between ${extensible.minM} and ${maxLength}`,
          400,
        );
      }
    }
  }
}

// Confirms every instance's z falls within the landlet's actual purchased
// vertical extent (landlet_levels — see handleLandletLevels, the only
// place cap cost for going up/down is ever charged), so placing an
// instance directly can't be used to build arbitrarily high/deep for free
// without ever calling that endpoint. A landlet with no landlet_levels
// rows at all (the common case — most landlets never go vertical) still
// has an implicit ground level at index 0, matching the Math.min/max(0, ...)
// pattern handleLandletLevels itself uses to find the current extent.
// #2707: chunked at D1_MAX_BOUND_PARAMETERS -- same gap getInstancesById
// had for the same PUT /landlets/:id/draft caller, fixed by #2216.
export async function assertInstanceZWithinLevels(db, instances) {
  const landletIds = [...new Set(instances.map((instance) => instance.landletId))];
  if (landletIds.length === 0) return;
  const rows = [];
  for (let i = 0; i < landletIds.length; i += D1_MAX_BOUND_PARAMETERS) {
    const chunk = landletIds.slice(i, i + D1_MAX_BOUND_PARAMETERS);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db.prepare(
      `SELECT landlet_id, level_index FROM landlet_levels WHERE landlet_id IN (${placeholders})`,
    ).bind(...chunk).all();
    rows.push(...results);
  }
  const levelIndicesByLandlet = new Map(landletIds.map((landletId) => [landletId, []]));
  for (const row of rows) levelIndicesByLandlet.get(row.landlet_id).push(row.level_index);
  for (const instance of instances) {
    const levelIndices = levelIndicesByLandlet.get(instance.landletId) || [];
    const { minZ, maxZ } = landletLevelZRange(levelIndices);
    if (instance.z < minZ || instance.z > maxZ) {
      // #3372: a sentence a builder could read (no coordinate, id or route);
      // the code and range travel as fields so the client words it and tests
      // can assert on them. The Build client stops a move at this range
      // before it is ever sent (shared/level-range.js), so seeing this means
      // stale level data or another tab.
      throw new HttpError(
        instance.z > maxZ
          ? "That's higher than this lándlet's levels go."
          : "That's lower than this lándlet's levels go.",
        400,
        { code: ERROR_CODES.OUT_OF_LEVEL_RANGE, minZ, maxZ },
      );
    }
  }
}

// #789: the frontend's own clampToLandlet (src/main.js) already refuses to
// place an instance outside its landlet's fixed LANDLET_AREA_M2 buildable
// square — identical for every landlet regardless of the DB's own
// per-landlet area_m2 column (#746) — but nothing on the server enforced
// this, so a raw API write could set x/y to any finite value and render
// arbitrarily far from the landlet it claims to belong to, including
// inside another builder's landlet.
//
// #1048: originally just a center-point bound (deliberately looser than
// clampToLandlet's own, which also subtracts the placed template's own
// half-width/depth) — the reasoning at the time was that the server had no
// easy access to a template's real mesh dimensions, and a center-point
// bound alone already closed "the actual abuse case (a wildly out-of-range
// offset)." That stopped being true the moment #845 let a raw API call set
// scale up to 1000: a center point that legitimately sits inside the
// landlet, combined with a large scale, produces a mesh whose true
// rendered edges extend arbitrarily far outside it — #845's own comment on
// assertInstanceScaleWithinBounds diagnosed this exact defeat but never
// fixed it here. Now mirrors clampToLandlet's own footprint-aware formula:
// looks up each referenced template's dimensions (same DB-lookup shape as
// assertCropWithinTemplateBounds) and subtracts half the instance's actual
// rendered width/depth — crop and scale applied, matching meshDimensions'
// own per-axis formula, including flooring's exemption from both (a
// flooring instance's footprint is always its template's raw
// width/depth — see meshDimensions' own flooring special-case) — from the
// bound instead of just checking the bare center point. A template that
// can't be found (deleted after being referenced) is treated the same as
// before this fix — a center-point-only check — rather than blocking the
// write on a lookup that predates this validation.
// #2707: chunked at D1_MAX_BOUND_PARAMETERS -- same gap getInstancesById
// had for the same PUT /landlets/:id/draft caller, fixed by #2216.
export async function assertInstanceXYWithinLandlet(db, instances) {
  if (instances.length === 0) return;
  const templateIds = [...new Set(instances.map((instance) => instance.templateId))];
  const rows = [];
  for (let i = 0; i < templateIds.length; i += D1_MAX_BOUND_PARAMETERS) {
    const chunk = templateIds.slice(i, i + D1_MAX_BOUND_PARAMETERS);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db.prepare(
      `SELECT * FROM catalog_templates WHERE template_id IN (${placeholders})`,
    ).bind(...chunk).all();
    rows.push(...results);
  }
  const templatesById = new Map(rows.map((row) => [row.template_id, templateFromRow(row)]));
  // #4198: the lándlet's own outline, read once per lándlet (a lándlet with no usable polygon keeps the square).
  const landletIds = [...new Set(instances.map((instance) => instance.landletId))];
  const polygonsByLandlet = new Map();
  for (let i = 0; i < landletIds.length; i += D1_MAX_BOUND_PARAMETERS) {
    const chunk = landletIds.slice(i, i + D1_MAX_BOUND_PARAMETERS);
    const { results } = await db.prepare(
      `SELECT landlet_id, polygon_json FROM landlets WHERE landlet_id IN (${chunk.map(() => '?').join(', ')})`,
    ).bind(...chunk).all();
    for (const row of results) polygonsByLandlet.set(row.landlet_id, row.polygon_json);
  }
  for (const instance of instances) {
    const halfSpan = (LANDLET_SIDE_M / 2) * footprintScaleAtHeight(instance.z);
    const template = templatesById.get(instance.templateId);
    // #5027 leaf 5: the one shared footprint (crop, scale, flooring's exemption, and a stood-up model's quarter turn).
    const footprint = instanceFootprintSize(instance, template);
    const halfWidth = footprint.width / 2;
    const halfDepth = footprint.depth / 2;
    // #4403: the turned footprint's reach along x and y (shared/landlet-outline.js), not its unturned width and
    // depth: a long item turned a quarter way round lies along the other axis, and Build's own stop measures it
    // the same way through the same function, so the two agree.
    const reach = turnedReach(halfWidth * 2, halfDepth * 2, instance.rotationZ ?? 0);
    if (!footprintWithinSquare({ x: instance.x, y: instance.y, width: halfWidth * 2, depth: halfDepth * 2, rotationZ: instance.rotationZ ?? 0 }, halfSpan)) {
      throw new HttpError(
        `Instance at (${instance.x}, ${instance.y}) with its rendered footprint extends outside lándlet `
        + `"${instance.landletId}"'s buildable footprint (center must stay within ±${(halfSpan - Math.max(reach.x, reach.y)).toFixed(2)} `
        + `given its current size/scale)`,
        400,
        { code: ERROR_CODES.OUTSIDE_LANDLET_OUTLINE },
      );
    }
    if (template) {
      const inside = itemInsideLandletOutline(polygonsByLandlet.get(instance.landletId), {
        x: instance.x,
        y: instance.y,
        width: footprint.width,
        depth: footprint.depth,
        rotationZ: instance.rotationZ ?? 0,
      }, footprintScaleAtHeight(instance.z));
      if (!inside) {
        throw new HttpError(
          `Instance at (${instance.x}, ${instance.y}) extends outside lándlet "${instance.landletId}"'s outline`,
          400,
          { code: ERROR_CODES.OUTSIDE_LANDLET_OUTLINE },
        );
      }
    }
  }
}

// #2216: this used to bind the full instanceIds array in a single
// unchunked IN (...) query -- fine for this function's two 100-item-
// capped batch-endpoint callers (right at D1's own bound-parameter limit,
// never over it), but PUT /landlets/:id/draft calls this with up to its
// own 250-item cap, which blew the limit well before reaching that cap.
// Chunked here, at the source, rather than capped per-caller -- same
// reasoning selectRowsByIdsChunked's own comment gives for fixing every
// caller at once instead of bounding each one individually.
export async function getInstancesById(db, instanceIds) {
  const rows = [];
  for (let i = 0; i < instanceIds.length; i += D1_MAX_BOUND_PARAMETERS) {
    const chunk = instanceIds.slice(i, i + D1_MAX_BOUND_PARAMETERS);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db.prepare(`
      SELECT * FROM placed_instances WHERE instance_id IN (${placeholders})
    `).bind(...chunk).all();
    rows.push(...results);
  }
  return new Map(rows.map((row) => [row.instance_id, instanceFromRow(row)]));
}

// Fallback classifier for constraint violations that reach D1 without an
// explicit pre-check (e.g. a duplicate catalog templateId, a
// version_number collision) — turns an otherwise-opaque 500 into a clean
// 4xx. Checked only after `HttpError` in the top-level catch, so routes
// with a more specific pre-check (assertReferenceExists above) keep their
// own message instead of falling through to this generic one.
// #2440: the three generic (non-ring-specific) messages below used to name
// the underlying SQL constraint type directly ("UNIQUE constraint failed"
// -> "Resource already exists", etc.) -- raw backend language the frontend
// shows verbatim via `alert(err.message || ...)`. Reworded to plain,
// in-app phrasing with the same meaning; the ring-specific messages above
// were already written this way and are left unchanged.


// #3781: the picker only offers ids from shared/wordmark-set.js, so anything
// else is refused in plain words.
function wordmarkChoice(value, isLegal, field) {
  const id = value ?? DEFAULT_WORDMARK_ID;
  if (typeof id !== 'string' || !isLegal(id)) {
    throw new HttpError(`That ${field === 'wordmarkStyle' ? 'lettering style' : 'colour choice'} is not one of the choices on offer`, 400);
  }
  return id;
}

export function validateLandlet(input, fallbackId) {
  const center = input.center || {};
  const landlet = {
    landletId: stringValue(input.landletId || fallbackId, 'landletId'),
    name: labelValue(input.name, 'name'),
    areaM2: positiveNumber(input.areaM2, 'areaM2'),
    center: {
      x: finiteNumber(center.x ?? input.centerX ?? 0, 'center.x'),
      y: finiteNumber(center.y ?? input.centerY ?? 0, 'center.y'),
    },
    status: landletStatus(input.status || 'greenbelt'),
    ownerBuilderId: input.ownerBuilderId || null,
    landClass: positiveInteger(input.landClass ?? 1, 'landClass'),
    landType: landletLandType(input.landType || 'buildable'),
    biome: landletBiome(input.biome ?? null),
    elevationM: landletElevationM(input.elevationM ?? null),
    wordmarkStyle: wordmarkChoice(input.wordmarkStyle, isWordmarkStyleId, 'wordmarkStyle'),
    wordmarkColors: wordmarkChoice(input.wordmarkColors, isWordmarkColorId, 'wordmarkColors'),
    polygon: validatePolygon(input.polygon || []),
    generatedAt: optionalIsoDateString(input.generatedAt, 'generatedAt'),
    claimableAt: optionalIsoDateString(input.claimableAt, 'claimableAt'),
    activeVersionId: input.activeVersionId || null,
    metadata: input.metadata || {},
  };
  JSON.stringify(landlet.metadata);
  return landlet;
}

export function validateWorld(input) {
  const world = {
    worldId: 'default-world',
    radiusM: finiteNumber(input.radiusM, 'radiusM'),
    expansionIncrementM: positiveNumber(input.expansionIncrementM, 'expansionIncrementM'),
    greenbeltMinRatio: ratioNumber(input.greenbeltMinRatio, 'greenbeltMinRatio'),
    coordinateRotationDeg: finiteNumber(input.coordinateRotationDeg, 'coordinateRotationDeg'),
    dayCycleHours: positiveNumber(input.dayCycleHours, 'dayCycleHours'),
    metadata: input.metadata || {},
  };
  if (world.radiusM < 0) throw new HttpError('radiusM must be zero or greater', 400);
  JSON.stringify(world.metadata);
  return world;
}

// #5026 leaf b: the stored form of a sign's writing choices: the normalised object, or null when the item is not a sign or
// every choice is the default. An unknown choice or key is refused in words (400), never stored as if it had been honoured.
export function validateInstanceSignStyle(input, isSign) {
  const checked = validateSignStyle(input);
  if (!checked.ok) throw new HttpError(checked.error, 400);
  return isSign && !isDefaultSignStyle(checked.style) ? checked.style : null;
}

export function validateInstance(input, fallbackId) {
  return {
    instanceId: stringValue(input.instanceId || input.id || fallbackId, 'instanceId'),
    landletId: stringValue(input.landletId || 'starter-landlet', 'landletId'),
    templateId: stringValue(input.templateId, 'templateId'),
    x: finiteNumber(input.x, 'x'),
    y: finiteNumber(input.y, 'y'),
    z: finiteNumber(input.z ?? 0, 'z'),
    rotationX: finiteNumber(input.rotationX ?? 0, 'rotationX'),
    rotationY: finiteNumber(input.rotationY ?? 0, 'rotationY'),
    rotationZ: finiteNumber(input.rotationZ ?? 0, 'rotationZ'),
    label: optionalLabelValue(input.label, 'label'),
    crop: validateCropShape(input.crop),
    scale: validateScale(input.scale),
    // docs/API.md's "Community signs" — per-*instance* opt-in (unlike
    // flooring's per-template metadata flag), since any single placement of
    // any product can become a sign independently of its other copies.
    isCommunitySign: input.isCommunitySign === true,
    // docs/API.md's "Community calendar" — same per-instance opt-in
    // reasoning as isCommunitySign, independent of it.
    isCommunityCalendar: input.isCommunityCalendar === true,
    // #5026 leaf b: how a sign's words are written on the item (shared/sign-style.js). Only a community sign has one, and
    // null stands for "every choice is the default", so nothing is stored for a sign nobody has styled.
    signStyle: validateInstanceSignStyle(input.signStyle, input.isCommunitySign === true),
    // #2959: round-tripped through purely so a Delete+Undo cycle (which
    // recreates the instance via POST /instances/batch) can restore the
    // groupId it had before the delete — worker/lib/world-objects.js's
    // batch handler is what actually gates whether a create honors this
    // value (only when it names a group the caller already owns a member
    // of), not this function.
    groupId: input.groupId ? stringValue(input.groupId, 'groupId') : null,
    // #3327: round-tripped the same way as groupId and gated by the same
    // check (worker/lib/bundle-links.js): honored only when the live group
    // the instance rejoins is itself linked to this bundle.
    bundleId: input.bundleId ? stringValue(input.bundleId, 'bundleId') : null,
  };
}

// A real uniform Resize (see docs/API.md's "Frontend-only Resize"),
// entirely separate from crop's per-axis shortening — 1 means "rendered
// at the template's own declared size." Bounded (loosely) against zero,
// negative, and non-finite values reaching the database at all — the real
// [0.001, 1000] range is enforced separately by
// assertInstanceScaleWithinBounds below, conditionally (only when scale
// actually changed), so this stays a backstop against a malformed request
// rather than a hard parse-time reject.
export function validateScale(value) {
  if (value === undefined || value === null) return 1;
  return positiveNumber(value, 'scale');
}

// #845: bounded to the same [0.001, 1000] range the now-removed Resize
// gizmo itself used to enforce client-side (docs/API.md's "Legacy
// per-instance Resize scale") — every legitimately-created value already
// falls inside this range, so this only rejects what a raw API call could
// otherwise smuggle in. This alone doesn't stop a large scale from still
// producing a mesh whose rendered edges extend outside its landlet — that
// half is #1048's job, having made assertInstanceXYWithinLandlet itself
// scale/crop-aware rather than a bare center-point check. Called
// conditionally (only when scale actually changed vs. the stored row) at
// every write site, same "only re-check what actually changed" idiom as
// assertInstanceXYWithinLandlet/assertCropWithinTemplateBounds — an
// untouched scale resent unchanged on an unrelated edit must not start
// bricking a pre-existing out-of-range row.
const MIN_INSTANCE_SCALE = 0.001;
const MAX_INSTANCE_SCALE = 1000;
export function assertInstanceScaleWithinBounds(instances) {
  for (const instance of instances) {
    if (instance.scale < MIN_INSTANCE_SCALE || instance.scale > MAX_INSTANCE_SCALE) {
      throw new HttpError(`scale must be between ${MIN_INSTANCE_SCALE} and ${MAX_INSTANCE_SCALE}`, 400);
    }
  }
}

// { x?: number, y?: number, z?: number } — how far a builder has cropped
// this instance down from its template's max size along each axis (see
// assertCropWithinTemplateBounds, which checks the values themselves
// against the template's declared extensible range once the referenced
// template is known).
export function validateCropShape(input) {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError('crop must be an object', 400);
  }
  const crop = {};
  for (const [axis, value] of Object.entries(input)) {
    if (!['x', 'y', 'z'].includes(axis)) {
      throw new HttpError(`crop key "${axis}" must be one of x, y, z`, 400);
    }
    crop[axis] = positiveNumber(value, `crop.${axis}`);
  }
  return crop;
}



export function instanceParams(instance) {
  return [instance.instanceId, instance.landletId, instance.templateId, instance.x, instance.y,
    instance.z, instance.rotationX, instance.rotationY, instance.rotationZ, instance.label,
    JSON.stringify(instance.crop), instance.scale, instance.isCommunitySign ? 1 : 0,
    instance.isCommunityCalendar ? 1 : 0, instance.signStyle ? JSON.stringify(instance.signStyle) : null];
}

export function templateFromRow(row) {
  return {
    templateId: row.template_id,
    name: row.name,
    category: row.category,
    subcategory: row.subcategory,
    color: row.color,
    dimensions: { width: row.width_m, depth: row.depth_m, height: row.height_m },
    priceCents: row.price_cents,
    sellerId: row.seller_id,
    modelUrl: row.model_url,
    // #3414 (Model tiers 2/7, #3412): simpler stored versions of the model, or
    // null when none were generated (a failed generation, or a product older
    // than the backfill); the viewer then falls back to the full model.
    modelMidUrl: row.model_mid_url ?? null,
    modelFarUrl: row.model_far_url ?? null,
    modelSizeBytes: row.model_size_bytes,
    skeletonSignature: row.skeleton_signature,
    // #3312: the seller's own idle/walk/fly clip choice, or null when nobody chose.
    clipRoles: row.clip_roles ? JSON.parse(row.clip_roles) : null,
    // #327: set via POST /api/catalog/:templateId/thumbnail, never via the
    // ordinary create/update paths above (validateTemplate/templateParams
    // deliberately don't touch these two columns) — see that endpoint's
    // own comment for why it's kept separate from the rest of a
    // template's fields.
    imageUrl: row.image_url,
    imageEmbedding: row.image_embedding ? JSON.parse(row.image_embedding) : null,
    metadata: JSON.parse(row.metadata_json || '{}'),
    // #1946: never settable through POST/PATCH's own generic field
    // merge (validateTemplate/templateParams deliberately don't read or
    // write this column) -- same "not ordinary-self-service-settable"
    // treatment as is_admin.
    isTestModel: Boolean(row.is_test_model),
    // #2017: set once this template's distinct-flag count (or an admin
    // escalation) blocks new purchases pending review -- see
    // handleInstancePurchase's own guard and this column's migration
    // comment for why it never affects browse/picker visibility.
    flaggedHiddenAt: row.flagged_hidden_at,
    // #3279: set when a seller removed a product shoppers had already bought.
    delistedAt: row.delisted_at ?? null,
    // #1948: NULL = unlimited (the default); a set value is remaining
    // stock, decremented atomically at purchase-finalize time.
    stockQuantity: row.stock_quantity,
    // #2748 (leaf of #2745's shared-products redesign): the shared product
    // this listing is backed by -- null only for a pre-#2748 row that
    // predates both #2746's historical backfill and #2748's own go-forward
    // wiring (neither of which this build should still have any of, but
    // the column itself stays nullable per migrations/0153's own comment,
    // so this is never assumed non-null). Exposed so the client can tell
    // which product a listing belongs to -- needed by src/sell/mode.js's
    // "Sell This Too" flow (#2748) to attach a second seller's own listing
    // to the same product via POST /api/catalog/listings.
    productId: row.product_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function instanceFromRow(row) {
  return {
    instanceId: row.instance_id,
    id: row.instance_id,
    landletId: row.landlet_id,
    templateId: row.template_id,
    x: row.x_m,
    y: row.y_m,
    z: row.z_m,
    rotationX: row.rotation_x_rad,
    rotationY: row.rotation_y_rad,
    rotationZ: row.rotation_z_rad,
    label: row.label,
    crop: JSON.parse(row.crop_json || '{}'),
    scale: row.scale,
    isCommunitySign: Boolean(row.is_community_sign),
    isCommunityCalendar: Boolean(row.is_community_calendar),
    // #5026 leaf b: present only when the builder has styled the sign (migrations/0265); absent means every choice is the default.
    ...(row.sign_style_json ? { signStyle: normalizeSignStyle(JSON.parse(row.sign_style_json)) } : {}),
    // #2764: never settable through POST/PATCH's own generic field merge
    // (validateInstance/instanceParams deliberately don't read or write
    // this column) -- same "not ordinary-self-service-settable" treatment
    // as isTestModel/flaggedHiddenAt (templateFromRow's own comments). Only
    // POST /api/instances/group and POST /api/instances/ungroup
    // (worker/lib/world-objects.js) ever change it.
    groupId: row.group_id ?? null,
    // #3327: the saved bundle this placement is linked to (migrations/0210),
    // or null for an ordinary / unsaved / pasted bundle instance. Like groupId
    // it is only ever changed by the group/ungroup routes, never by the
    // generic POST/PATCH field merge.
    bundleId: row.bundle_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Shared by 15+ call sites across landlet listing/claim/auction handlers.
export function landletFromRow(row) {
  return {
    landletId: row.landlet_id,
    name: row.name,
    areaM2: row.area_m2,
    center: { x: row.center_x_m, y: row.center_y_m },
    status: row.status,
    ownerBuilderId: row.owner_builder_id,
    landClass: row.landlet_class ?? 1,
    landType: row.landlet_type ?? 'buildable',
    biome: row.biome ?? null,
    // #2851: already baselined relative to WORLD_ELEVATION_BASELINE_M
    // (worker/lib/world-generation.js) at generation time -- consumers
    // add this straight onto a ground vertex's local z, same "read the
    // already-final value" shape as biome just above.
    elevationM: row.elevation_m ?? null,
    // #3781: the builder's chosen wordmark lettering and colours.
    wordmarkStyle: row.wordmark_style ?? DEFAULT_WORDMARK_ID,
    wordmarkColors: row.wordmark_colors ?? DEFAULT_WORDMARK_ID,
    polygon: JSON.parse(row.polygon_json || '[]'),
    generatedAt: row.generated_at,
    claimableAt: row.claimable_at,
    activeVersionId: row.active_version_id || null,
    metadata: JSON.parse(row.metadata_json || '{}'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // #3005: only accurate when the caller's own SELECT joined
    // account_suspensions and aliased the result as owner_suspended (today
    // just GET /api/landlets' list branch, for Shop mode's periodic
    // record re-sync) -- every other call site's plain `SELECT * FROM
    // landlets` leaves row.owner_suspended undefined, which reads as
    // false here. That's fine: nothing outside the one accurate call site
    // reads this field, and those call sites already use
    // builderHasActiveSuspension directly where a suspension check
    // actually matters to them.
    ownerSuspended: !!row.owner_suspended,
  };
}

export function candidateFromRow(row) {
  return {
    landletId: row.landlet_id,
    name: row.name,
    areaM2: row.area_m2,
    center: { x: row.center_x_m, y: row.center_y_m },
    landClass: row.landlet_class,
    landType: row.landlet_type ?? 'buildable',
    biome: row.biome ?? null,
    elevationM: row.elevation_m ?? null,
    polygon: JSON.parse(row.polygon_json || '[]'),
    metadata: JSON.parse(row.metadata_json || '{}'),
    materializedAt: row.materialized_at,
    ringId: row.ring_id || null,
    createdAt: row.created_at,
  };
}

export function landCandidateRingFromRow(row) {
  const ring = {
    ringId: row.ring_id,
    innerRadiusM: row.inner_radius_m,
    outerRadiusM: row.outer_radius_m,
    candidateCount: row.candidate_count,
    distribution: row.distribution,
    startAngleRad: row.start_angle_rad,
    adjacentToRingId: row.adjacent_to_ring_id || null,
    createdAt: row.created_at,
  };
  if (row.stored_candidate_count !== undefined) {
    ring.adjacentChildRingId = row.adjacent_child_ring_id || null;
    ring.lifecycle = {
      storedCandidates: row.stored_candidate_count || 0,
      pendingCandidates: row.pending_candidate_count || 0,
      materializedCandidates: row.materialized_candidate_count || 0,
      completedLandlets: row.completed_landlet_count || 0,
      greenbeltLandlets: row.greenbelt_landlet_count || 0,
    };
  }
  return ring;
}

export function versionFromRow(row) {
  return {
    versionId: row.version_id,
    landletId: row.landlet_id,
    versionNumber: row.version_number,
    name: row.name,
    instanceCount: row.instance_count || 0,
    metadata: JSON.parse(row.metadata_json || '{}'),
    createdAt: row.created_at,
  };
}

// #2185: archived_landlet_versions (migrations/0140) is a straight
// re-parent of a landlet_versions row, column-for-column, except
// landlet_id is replaced by builder_id (the new, permanent owner) and
// source_landlet_id (informational only, nullable -- see that migration's
// own comment on why it can't be the identity column). versionInstanceFromRow
// below is reused as-is for archived_version_instances rows -- every
// column it reads is shared verbatim between the two tables.
export function archivedVersionFromRow(row) {
  return {
    versionId: row.version_id,
    sourceLandletId: row.source_landlet_id,
    versionNumber: row.version_number,
    name: row.name,
    instanceCount: row.instance_count || 0,
    metadata: JSON.parse(row.metadata_json || '{}'),
    createdAt: row.created_at,
  };
}

export function versionInstanceFromRow(row) {
  return {
    instanceId: row.source_instance_id,
    id: row.source_instance_id,
    templateId: row.template_id,
    x: row.x_m,
    y: row.y_m,
    z: row.z_m,
    rotationX: row.rotation_x_rad,
    rotationY: row.rotation_y_rad,
    rotationZ: row.rotation_z_rad,
    label: row.label,
    crop: JSON.parse(row.crop_json || '{}'),
    scale: row.scale,
    isCommunitySign: Boolean(row.is_community_sign),
    isCommunityCalendar: Boolean(row.is_community_calendar),
    // #2968: version_instances/archived_version_instances both gained
    // group_id alongside this function's other already-mirrored columns —
    // see that migration's own comment for why.
    groupId: row.group_id ?? null,
    // #3327: version_instances/archived_version_instances carry the link too
    // (migrations/0210); restoring re-verifies it against the live group.
    bundleId: row.bundle_id ?? null,
  };
}

export function worldFromRow(row, counts) {
  const totalLandlets = counts?.total || 0;
  const greenbeltLandlets = counts?.greenbelt || 0;
  return {
    worldId: row.world_id,
    radiusM: row.radius_m,
    expansionIncrementM: row.expansion_increment_m,
    greenbeltMinRatio: row.greenbelt_min_ratio,
    coordinateRotationDeg: row.coordinate_rotation_deg,
    dayCycleHours: row.day_cycle_hours,
    landletCounts: counts ? {
      total: totalLandlets,
      greenbelt: greenbeltLandlets,
      claimed: counts.claimed || 0,
      generating: counts.generating || 0,
      water: counts.water || 0,
      greenbeltRatio: computeGreenbeltRatio(counts),
    } : undefined,
    metadata: JSON.parse(row.metadata_json || '{}'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function landletStatus(value) {
  if (!['greenbelt', 'claimed', 'generating'].includes(value)) {
    throw new HttpError('status must be greenbelt, claimed, or generating', 400);
  }
  return value;
}

// #218: whether this landlet can ever be claimed at all — separate from
// (and orthogonal to) its lifecycle `status` above. See migrations/0064's
// own comment for why this is a distinct column rather than a third status
// value.
function landletLandType(value) {
  if (!['buildable', 'water'].includes(value)) {
    throw new HttpError('landType must be buildable or water', 400);
  }
  return value;
}

// #2369: a landlet's real biome classification (#2370/#2371, not yet
// built) -- nullable rather than a fixed enum, same reasoning as
// migrations/0148's own comment: the actual value set is #2370's
// classification-design call, not this field's to pre-decide. Only
// shape-validated here (a string, or no value at all), the same minimal
// bar `metadata` gets elsewhere in this function.
function landletBiome(value) {
  if (value !== null && typeof value !== 'string') {
    throw new HttpError('biome must be a string or null', 400);
  }
  return value;
}

// #2851: same "shape-validated only, null means genuinely unclassified"
// treatment landletBiome gets just above -- already a baselined relative
// value by the time it reaches here (worker/lib/world-generation.js's
// applyRealElevationClassification), not something this function
// computes or re-derives.
function landletElevationM(value) {
  if (value === null) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new HttpError('elevationM must be a finite number or null', 400);
  return number;
}

function validatePolygon(value) {
  if (!Array.isArray(value)) throw new HttpError('polygon must be an array', 400);
  // #964: mirrors every other array-shaped input's own cap in this file
  // (e.g. candidates.length > 100) — otherwise an unauthenticated caller
  // could POST an unboundedly large polygon into a table with no CHECK
  // constraint on it, one that's echoed back verbatim on every GET.
  if (value.length > 100) throw new HttpError('polygon must contain at most 100 points', 400);
  return value.map((point, index) => {
    if (!point || typeof point !== 'object') throw new HttpError(`polygon[${index}] must be an object`, 400);
    return {
      x: finiteNumber(point.x, `polygon[${index}].x`),
      y: finiteNumber(point.y, `polygon[${index}].y`),
    };
  });
}

function ratioNumber(value, field) {
  const number = finiteNumber(value, field);
  if (number < 0 || number > 1) throw new HttpError(`${field} must be between 0 and 1`, 400);
  return number;
}

export function integerValue(value, field) {
  const number = Number(value);
  if (!Number.isInteger(number)) throw new HttpError(`${field} must be an integer`, 400);
  return number;
}

// Same null-passthrough shape as optionalInteger below, for a free-text
// field that's allowed to be absent entirely (category/subcategory's own
// "falsy input defaults instead of erroring" contract) but still needs
// labelValue's length cap whenever a real value is actually given.
export function optionalLabelValue(value, field) {
  if (!value) return null;
  return labelValue(value, field);
}


// #1573: same shape as optionalStringValue above, but for a date/time
// field (validateLandlet's generatedAt/claimableAt) that was passing
// through with no type check at all, letting a non-string value reach a
// raw D1 bind and crash with an unhandled 500 instead of a clean 400.
function optionalIsoDateString(value, field) {
  if (!value) return null;
  return isoDateString(value, field);
}

export function positiveNumber(value, field) {
  const number = finiteNumber(value, field);
  if (number <= 0) throw new HttpError(`${field} must be greater than zero`, 400);
  return number;
}






