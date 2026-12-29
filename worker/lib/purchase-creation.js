// #2614 (leaf of #2540, itself sub-issue of #2502/#2500's worker/index.js
// module split): the instance-purchase creation/checkout path -- the
// simulated (dev-mode/no Stripe account) and real-money (Stripe
// PaymentIntent) ways a shopper "buys" a product placed on a landlet, plus
// every helper exclusively used by them. Extracted verbatim, zero behavior
// change.
//
// Deliberately NOT included here (stays with the sibling "purchase
// lifecycle actions" leaf, #2615, since none of it is reachable from this
// leaf's own functions): DISPUTE_AUTO_RESOLVE_THRESHOLD_CENTS/
// DISPUTE_RATE_LIMIT_MAX/CONFIRM_DELIVERY_RATE_LIMIT_MAX/REFUND_PAYOUT_RATE,
// handlePurchases (the /api/purchases dispatcher), handleMarkShipped,
// handlePurchaseConfirmDelivery, handlePurchaseRefund, handlePurchaseDispute,
// clawBackPurchaseCommission, finalizeRefundReversal, refundIdempotencyKey.
//
// Also NOT included (stays with the sibling "sold-out markers & self-
// dealing flag review" leaf, #2613, for the same reason): soldOutMarkerFromRow,
// SOLD_OUT_MARKER_DISMISS_RATE_LIMIT_MAX, handleSoldOutMarkers,
// SELF_DEALING_FLAG_REVIEW_RATE_LIMIT_MAX, handleSelfDealingFlags --
// physically interleaved with flagSelfDealingIfMatched/
// sweepSoldOutTemplateInstances in worker/index.js, but neither admin-facing
// review endpoint is called from (or needed by) anything that moved here.
//
// requireOwnedLandlet (worker/index.js, landlet-core domain, #2533) was
// audited for this move too, per #2614's own "needs back-imported" list --
// it turns out nothing in this file actually calls it (only
// handleSoldOutMarkers does, which stayed behind per the paragraph above),
// so it's left untouched rather than exported speculatively.
import { refundAmountCents } from './purchase-record.js';
import { notifySellerOfNewOrder } from './seller-order-notice.js'; // #4980
import { requiresShippingAddress, isDigitalGoodTemplate, shippingCountriesOf, shippingPlacesOf, shippingAddressForPurchase, shippingCostCentsForQuantityOf, shipsToCountryOf, defaultShownCountryOf, shippingFirstItemCeilingCentsOf, hasShippingCostOf } from './shipping-address.js'; // #4599
import { json, HttpError, clientIp, ERROR_CODES } from './http.js';
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js'; // #5135
import { startingAddressPriceFieldsFor } from './addresses.js'; // #4958
import { refreshStoredStripeStatus } from './seller-profile.js';
import { checkRateLimit } from './rate-limit.js';
import { readJson, stringValue, labelValue, positiveInteger } from './validation.js';
import { requireVerifiedSession, sha256Hex, builderHasActiveSuspension, suspendedSellerTemplateIds } from './auth.js';
import { getOrCreateBuilderForUser } from './builder-profile.js';
import { stripeIsLive } from './fleet.js';
import { sellerIsHeldEligible, canTakeHeldSale, heldShareCentsFor, heldShareStatement } from './held-sales.js'; // #5272
import { heldMaxDays } from './held-sales-state.js'; // #5272: the longest hold, when one is set
import { fireNotification } from './notifications.js';
import { soldOutMessage, basketReceiptMessage } from './email-layout.js'; // #3877, #4981
import { isUserSuspended } from './account-moderation.js';
import {
  counterpartyKeyFor, commissionCapPlanFor, commissionCreditClaimStatement, commissionHoldInsertStatement,
  COMMISSION_HOLD_DURATION_DAYS,
} from './commission-caps.js';
import {
  stripeConfigured, stripeRequest, appBaseUrl, generateToken, sendEmail, formatCents,
} from '../index.js';
import { finalizeBasketPaymentIntent, startOneProductAsCart } from './basket-checkout.js'; // #4614, #5810
import { orderCodeFor, randomOrderCode, stampOrderCode, isValidOrderCode } from './order-code.js'; // #5187
import { SHARE_UNITS_PER_CENT, builderShareOfSale, saleShareParts, creditFractionStatement } from './builder-share.js'; // #5248
import { ledgerNote } from './higgles-ledger.js'; // #5912: names a balance change in the higgle history
import { salesTaxCents } from './sales-tax-amount.js'; // #5112
import { taxForPurchase } from './sales-tax-checkout.js'; // #5113
import { formatCentsExact } from '../../shared/money.js'; // #5248
import { PAYMENT_METHODS, paymentFigures, bankPaymentAvailable } from '../../shared/payment-price.js'; // #5139, #5140
import { bankPriceModelEnabled, BANK_PRICE_COMMISSION, bankPriceLineAmounts, bankPriceOfProduct, lacksBankPrice, belowBankMinimumFields, cardPartsOfPayment } from './bank-price-amounts.js'; // #5809, #5813
import { tabToCarry } from './tab-settle.js'; // #5814
import { takesSellerCarry, sellerCarryStatements } from './seller-carry.js'; // #5810
import { consumeStockStatements, isBankPaymentIntent, recordBankPaymentStatus, recordStartedBankPayment } from './bank-payments.js'; // #5140
import { equippableMismatch, EQUIPPABLE_MISMATCH_MESSAGE } from './equippable.js';
import { settleEarlierBankPaymentsFor, assertNoUnsettledBankReturn, bankOfferFor } from './bank-payment-guard.js'; // #5140, #5141
import { refundBankOrderIfSellerStopped } from './bank-seller-stopped.js'; // #5141
import { tabOfferFor, smallProductTaxForQuote } from './tab-offer.js'; // #5135
import { buyOnTab } from './tab-buy.js'; // #5135
import { hasOpenEarlyUse } from './bank-early-use.js'; // #5141

// #1978: workerd requires every named export of the main Worker entry
// module (worker/index.js) to be a function/class binding, not a plain
// const -- confirmed the hard way, per worker/lib/builder-profile.js's own
// comment on its identical D1_MAX_BOUND_PARAMETERS duplication. Duplicated
// here rather than imported since it's an immutable platform limit, not
// application state.
const D1_MAX_BOUND_PARAMETERS = 100;

// Simulated purchases (docs/SPEC.md §5's "Universal commission formula,"
// migrations/0051) — see that migration's own comment for why this exists
// and why it is explicitly NOT real commerce (no real payment is ever
// processed; a shopper is charged nothing). This is the actual mechanism
// that credits a builder's higgles balance and land-cap-feeding earnings
// ledger when a shopper "buys" a product placed on their lándlet — the one
// concrete higgles-earning path docs/SPEC.md §5 treats as PRIMARY (auction
// sale proceeds, migrations/0045, are the only other one this backend
// implements).
const PURCHASE_COMMISSION_RATE = 0.02; // "2% standard for seller-listed products"
const PURCHASE_BUILDER_SPLIT = 0.5; // "Universal 50/50 split"
// The "0.5% floor protecting builders" is applied in worker/lib/builder-share.js (#5248), capped at the commission.

// #5139 (leaf 1 of #5126): the commission is 3% in three equal shares, 1% to the builder (still paid as higgles), 1% to higglehaven and
// 1% for the bank that moves the money; the seller keeps 97%. It is built behind PAYMENT_CHOICE_ENABLED, off unless the variable is the
// string "true", and the owner's yes switches it on ("Switching on a path that charges or pays real money is the owner's tap"), so until
// then 2% and the 50/50 split above are what is live. The builder's part of the commission is a third, so `platformShareCents` (what
// higglehaven keeps of the commission) is 2%, of which 1% pays the bank. The refund haircut stays 99%: it is 1 minus the builder's 1%
// (purchase-lifecycle.js). Every place that prices an order reads these through commissionRatesFor(env), so a quote, a charge and a
// cart line cannot disagree about which rate is in force.
export function paymentChoiceEnabled(env) {
  return env?.PAYMENT_CHOICE_ENABLED === 'true';
}
// #5248: `builderSplitParts` is the same split as a fraction, so a builder's exact share of a sale is worked out in whole
// numbers (worker/lib/builder-share.js); `builderSplit` stays for anything that reads the rate.
export const LIVE_COMMISSION = Object.freeze({ commissionRate: PURCHASE_COMMISSION_RATE, builderSplit: PURCHASE_BUILDER_SPLIT, builderSplitParts: Object.freeze({ num: 1, den: 2 }) });
export const THREE_SHARE_COMMISSION = Object.freeze({ commissionRate: 0.03, builderSplit: 1 / 3, builderSplitParts: Object.freeze({ num: 1, den: 3 }) });
// #5809 (leaf 3 of #5795): while BANK_PRICE_MODEL_ENABLED is on (it is off; switching it on is the owner's yes) the rates are the
// price model's, and computePurchaseAmounts prices by a product's bank price (worker/lib/bank-price-amounts.js). Because every
// place that prices an order reads its rates here, the one switch moves a quote, a charge and a cart line together.
export function commissionRatesFor(env) {
  if (bankPriceModelEnabled(env)) return BANK_PRICE_COMMISSION;
  return paymentChoiceEnabled(env) ? THREE_SHARE_COMMISSION : LIVE_COMMISSION;
}
export { bankPriceModelEnabled };
// quantity had no upper bound at all until this was added — a single
// call with an absurd quantity could mint an arbitrary amount of a
// builder's higgles_balance_cents and higgles_earnings_events credit in
// one request (this predates N44's session requirement on the purchase
// endpoint, and the cap is still worth keeping regardless of who's calling),
// directly undermining "growth is earned through demonstrated performance,
// never purchased" (docs/SPEC.md §0) since earnings feed the land cap
// formula. 1000 stays generous for a legitimate bulk "buy a crate of
// these" simulation while ruling out that abuse.
export const PURCHASE_MAX_QUANTITY = 1000;
// worker/index.js's own MAX_MONEY_CENTS is genuinely shared well beyond
// purchases (catalog price validation, auction bids, model uploads
// elsewhere in that file), so it stays there as the source of truth and is
// duplicated here rather than exported/imported -- same #1978
// function/class-binding-only constraint as D1_MAX_BOUND_PARAMETERS above.
// Same "growth is earned, never purchased" reasoning as
// PURCHASE_MAX_QUANTITY just above, applied to priceCents/startingBidCents/
// a bid's amountCents (nonnegativeInteger/optionalInteger below): with no
// upper bound, a seller could set an astronomical priceCents on their own
// catalog template and self-purchase it once to mint an arbitrary
// higgles_balance_cents/higgles_earnings_events credit, and the same hole
// exists on auction bids. $1,000,000 (in cents) stays generous for this
// dev-mode play economy while ruling out that abuse and, just as
// importantly, keeping every stored value within Number.isSafeInteger
// range so it can never silently lose precision once persisted.
const MAX_MONEY_CENTS = 100_000_000;
// Rate-limited the same way signup/password-reset/model-upload are
// (checkRateLimit) — a real account behind this gate now (see
// requireVerifiedSession below) is still capable of looping this endpoint.
const PURCHASE_RATE_LIMIT_MAX = 30;
// #4958: the product card asks for its price on every card a signed-in shopper opens (with shipping costs on), so browsing needs more room
// than Buy; it is its own bucket, so it never uses up Buy's.
const PURCHASE_PRICE_RATE_LIMIT_MAX = 120;
// #839: handlePurchaseFinalize is unauthenticated by design (no buyer
// account exists in this app), so this is keyed by client IP the same way
// every other unauthenticated repeatable write in this file is, rather than
// by builder_id like PURCHASE_RATE_LIMIT_MAX above.
const PURCHASE_FINALIZE_RATE_LIMIT_MAX = 20;

// #3237: how stale a stored 'complete' Stripe status may be at checkout before it is re-read.
const STRIPE_STATUS_MAX_AGE_MS = 60 * 60 * 1000;

// Everything that decides whether this buyer may buy this instance and which
// way it is paid, shared by the purchase itself and by the read-only quote
// (#3946) so the two cannot disagree: the quote says `paysWithCard` only when
// the purchase would then create a PaymentIntent. Throws the same refusals
// either way and writes nothing.
// `beforeRouting` runs after the product checks and before the seller checks,
// where the purchase reads its body, so a malformed body is refused at the same
// point it always was.
// #5272: `allowHeld` (the single product's quote, pay-ways and Buy; never the cart yet) lets a seller whose payout set-up is not complete be bought
// from as a held sale while HELD_SALES_ENABLED is on: the answer then carries `held: true`. Everything else reads exactly as it did.
export async function resolvePurchaseTarget(env, db, user, instanceId, beforeRouting = null, { allowHeld = false } = {}) {
  const instance = await db.prepare('SELECT * FROM placed_instances WHERE instance_id = ?').bind(instanceId).first();
  if (!instance) throw new HttpError('Instance not found', 404);
  const template = await db.prepare('SELECT * FROM catalog_templates WHERE template_id = ?').bind(instance.template_id).first();
  if (!template) throw new HttpError('Catalog template not found', 404);
  if (template.price_cents == null) {
    throw new HttpError('This product has no price set and cannot be purchased', 400, { code: ERROR_CODES.NOT_FOR_SALE });
  }
  // #1946: a test/demo model -- never a real listing the owner intends to
  // sell -- is still placeable (Build mode's own picker keeps showing it
  // to an admin session) but must never actually be bought, real money or
  // simulated alike.
  if (template.is_test_model) {
    throw new HttpError('This is a test/demo product and cannot be purchased', 400, { code: ERROR_CODES.NOT_FOR_SALE });
  }
  // #2017: a listing with enough distinct counterfeit flags (or an admin
  // escalation) is blocked from new purchases while under review, without
  // touching GET /api/catalog's own list/detail endpoints -- see this
  // column's own migration comment for why hiding it there isn't safe.
  if (template.flagged_hidden_at) {
    throw new HttpError('This product is temporarily unavailable pending review', 400, { code: ERROR_CODES.NOT_FOR_SALE });
  }
  // #3279: removed by its seller after others had bought it -- existing
  // owners keep it, but nobody new can.
  if (template.delisted_at) {
    throw new HttpError('This product is no longer for sale', 400, { code: ERROR_CODES.NOT_FOR_SALE });
  }
  // #5798: a product whose card promises an equippable avatar but whose category grants nothing is never sold: refused here, for the
  // quote, Buy and the cart alike, before any charge. (The one-fact rule on save and the migration keep this from happening.)
  if (equippableMismatch(template)) {
    throw new HttpError(EQUIPPABLE_MISMATCH_MESSAGE, 400, { code: ERROR_CODES.NOT_FOR_SALE });
  }
  // #1948: a quick, non-atomic pre-check so an obviously sold-out item gets a
  // clear rejection before a buyer goes through checkout (real-money) or the
  // simulated write below -- the actual race-safe enforcement (the last unit
  // bought by two near-simultaneous buyers) happens atomically in
  // writePurchaseRow's own guarded decrement, not here.
  if (template.stock_quantity === 0) {
    throw new HttpError('This product is sold out', 400, { code: ERROR_CODES.SOLD_OUT });
  }
  // #4462: an avatar or an animation stays with its buyer for good, so a second purchase is never wanted.
  // Only the card hid Buy before; a stale card or a second tab could still buy again. Refused here, for
  // the quote and the purchase alike, before any charge. Physical goods can be bought again.
  const ownershipTable = template.category === 'avatar' ? 'owned_avatars' : template.category === 'animation' ? 'owned_animations' : null;
  if (ownershipTable && await db.prepare(
    `SELECT 1 AS owned FROM ${ownershipTable} WHERE template_id = ? AND builder_id = (SELECT builder_id FROM builders WHERE user_id = ?)`,
  ).bind(template.template_id, user.user_id).first()) {
    throw new HttpError('You already own this product', 409, { code: ERROR_CODES.ALREADY_OWNED });
  }
  const landlet = await db.prepare('SELECT owner_builder_id FROM landlets WHERE landlet_id = ?').bind(instance.landlet_id).first();
  if (!landlet?.owner_builder_id) {
    // #4289: the player copy for not_for_sale; the sentence here is for logs.
    throw new HttpError('This instance is not on a claimed lándlet, so there is no builder to credit', 400, { code: ERROR_CODES.NOT_FOR_SALE });
  }
  // #2989 (sub-issue of #2305): mirrors #2017's flagged_hidden_at check
  // above, but at the landlet-owner level rather than the template level --
  // a suspended builder's own land stops being interactable for everyone
  // else, independent of whether the product's own seller is in good
  // standing (that's #2985's separate, already-enforced gate).
  if (await builderHasActiveSuspension(db, landlet.owner_builder_id)) {
    throw new HttpError('This listing is temporarily unavailable — its lándlet owner is suspended', 400, { code: ERROR_CODES.NOT_FOR_SALE });
  }

  if (beforeRouting) await beforeRouting();

  // #453: a product whose seller has fully completed Stripe Connect
  // onboarding (#452) checks out with real money instead of this
  // endpoint's original dev-mode simulation (migrations/0051). The
  // stripeConfigured check here is deliberately a silent fallback to the
  // simulation, not a 503 — a deployment that never sets
  // STRIPE_SECRET_KEY at all (local dev, this test suite, or simply a
  // fresh install before the platform owner adds it) should still have a
  // working storefront, exactly as before this feature existed.
  let seller = template.seller_id
    ? await db.prepare('SELECT seller_id, user_id, stripe_account_id, stripe_onboarding_status, stripe_updated_at, stripe_requirements_due FROM sellers WHERE seller_id = ?').bind(template.seller_id).first()
    : null;
  // #3237 interim guard: account-status webhooks can be missed, and a stored
  // 'complete' older than the bound is re-read from Stripe before real money
  // moves, so a since-disabled account cannot stay purchasable. Best-effort:
  // if Stripe is unreachable the stored status stands, as it did before.
  if (
    seller?.stripe_account_id && seller.stripe_onboarding_status === 'complete' && stripeConfigured(env)
    && !(Date.now() - Date.parse(seller.stripe_updated_at) < STRIPE_STATUS_MAX_AGE_MS)
  ) {
    try {
      seller = await refreshStoredStripeStatus(env, db, 'sellers', 'seller_id', seller);
    } catch (error) {
      console.error('Failed to re-check seller Stripe status at checkout', seller.stripe_account_id, error);
    }
  }
  // #2985 (1/5 of #2305): a suspended seller's existing listings must be
  // fully blocked from new purchases, not just left purchasable the way
  // this app's suspension gate otherwise only touches the SUSPENDED
  // account's own session (requireCurrentUser) -- this is the one purchase
  // entry point, so it's checked here regardless of which branch below
  // (real-money checkout vs. the simulated/dev path) ends up handling the
  // rest of the request. Checked by the seller's own linked user_id, never
  // the buyer's -- isUserSuspended already treats a null user_id (no
  // linked account, e.g. a system seller, or one who self-deleted) as not
  // suspended.
  // #3057: a permanently closed seller has no sellers row left, so the
  // user_id lookup above comes back null and the suspension check below
  // would pass -- check the closure record directly.
  if (template.seller_id && await db.prepare('SELECT 1 AS closed FROM closed_sellers WHERE seller_id = ?').bind(template.seller_id).first()) {
    throw new HttpError('This product is currently unavailable because its seller is suspended.', 400, { code: ERROR_CODES.SELLER_SUSPENDED });
  }
  if (await isUserSuspended(db, seller?.user_id)) {
    throw new HttpError('This product is currently unavailable because its seller is suspended.', 400, { code: ERROR_CODES.SELLER_SUSPENDED });
  }
  // #3065: a template that names a seller_id whose sellers row no longer
  // exists belongs to a seller who deleted their profile or account (every
  // existing seller_id was backfilled into `sellers` by migration 0037, so a
  // dangling one can only mean deletion). It used to fall through as if it
  // were a system/placeholder template and the sale went ahead with nobody
  // to pay. Genuine system templates have a NULL seller_id and are
  // unaffected. Covers listings from before closed_sellers recorded
  // self-deletions, which the closed_sellers check above cannot see.
  if (template.seller_id && !seller) {
    throw new HttpError('This product is no longer available.', 400, { code: ERROR_CODES.NOT_FOR_SALE });
  }
  // #5769 (owner, 2026-12-26: "Payment didn't go through" on a free avatar): a total of 0 never reaches a payment provider, whoever the seller is.
  // A real seller's product priced 0 with nothing to pay for sending it takes the same no-card write as #5160 even when the seller has finished
  // payouts (it used to be sent to a card payment of 0 cents, which the provider refuses). A free product that costs something to send is
  // not free: its charge is the shipping, so it stays on the card path below.
  const takenFree = template.price_cents === 0 && !!template.seller_id && !(shippingCostsEnabled(env) && hasShippingCostOf(template));
  if (takenFree) {
    return { instance, template, landlet, seller, paysWithCard: false, payoutsState: sellerPayoutsStateFor(seller) };
  }
  if (seller?.stripe_account_id && seller.stripe_onboarding_status === 'complete' && stripeConfigured(env)) {
    // #3429: a fleet account (a Claude Code session on the live site) never
    // moves real money. Test mode is allowed so purchase flows can be tried.
    if (user.is_fleet === 1 && stripeIsLive(env)) {
      throw new HttpError('Purchases are not available for this account while payments are live.', 403);
    }
    return { instance, template, landlet, seller, paysWithCard: true };
  }
  // #5272 (owner, 2026-12-11: "I would actually prefer to let sellers sell before they have set up payouts"): behind HELD_SALES_ENABLED, an
  // ordinary buyer may buy a priced product from a seller with no complete payout account; the charge sits on the platform and the seller's
  // share is held until they finish set-up. A seller at a cap is refused with the sentence for it. Off, this block is skipped entirely.
  if (allowHeld && stripeConfigured(env) && await sellerIsHeldEligible(env, db, { user, template, seller })) {
    if (user.is_fleet === 1 && stripeIsLive(env)) {
      throw new HttpError('Purchases are not available for this account while payments are live.', 403);
    }
    if (!(await canTakeHeldSale(db, seller.seller_id, 1, heldMaxDays(env)))) {
      throw new HttpError('This seller has reached the most they can sell before setting up payouts.', 403, { code: ERROR_CODES.HELD_CAP_REACHED });
    }
    return { instance, template, landlet, seller, paysWithCard: true, held: true };
  }
  // #653 (owner, 2026-09-11): "real-world shoppers should not be able to
  // purchase from dev sellers" — any seller who hasn't (yet) fully
  // completed Stripe Connect onboarding is, for this purpose, a dev
  // seller, and the simulated/free path below is the dev/test pathway
  // the owner wants kept available in parallel with real-money checkout
  // ("the whole point of simulating is to test the real-world code"),
  // not opened up to real shoppers. Closing this off to non-admins is
  // what lets REDEMPTION_PAUSED_PENDING_PROVENANCE's stopgap (below) lift
  // for good: the zero-capital higgles-mint that pause existed for
  // required an unauthenticated real shopper reaching this exact path,
  // which is no longer possible.
  // #5160 (owner, 2026-12-08): "charging needs payouts, giving away does not". A real seller's product priced at 0 moves no money,
  // so any verified buyer may take it whether or not the seller has set up payouts, through the same no-card write the admin test
  // purchase uses (a total of 0: no charge, no commission, nothing to pay out). A product with no seller (the built-ins, which are
  // scenery) is not a real seller's and stays refused.
  // #5829: a product priced 0 that costs something to send is not free (its charge is the shipping, as above), so for a seller without payouts it is a
  // priced product "not on sale yet", never given away with the shipping unpaid while the cart's quote still counts it.
  const costsToSend = shippingCostsEnabled(env) && hasShippingCostOf(template);
  const isFreeFromRealSeller = template.price_cents === 0 && !!template.seller_id && !costsToSend;
  if (!user.is_admin && !isFreeFromRealSeller) {
    // #4462: player copy lives in src/errorCopy.js; the sentence here is for logs.
    throw new HttpError('This product is not yet available for purchase — its seller has not finished setting up real payments.', 403, { code: ERROR_CODES.SELLER_NOT_READY });
  }
  return { instance, template, landlet, seller, paysWithCard: false, payoutsState: sellerPayoutsStateFor(seller) };
}

// #5493: why a purchase takes the no-card path, so the confirmation says what is true: 'none' (no payout account yet), 'needs_step'
// (the account exists and Stripe still needs something from the seller) or 'checking' (nothing due; Stripe is still looking).
export function sellerPayoutsStateFor(seller) {
  if (!seller?.stripe_account_id || !seller.stripe_onboarding_status || seller.stripe_onboarding_status === 'not_started') return 'none';
  let due = [];
  try { due = JSON.parse(seller.stripe_requirements_due || '[]'); } catch { due = []; }
  return Array.isArray(due) && due.length > 0 ? 'needs_step' : 'checking';
}

// GET /api/instances/:id/purchase-quote (#3946): what Buy would do, without
// doing it. The client opens one payment sheet when `paysWithCard` is true and
// keeps the one-tap confirm otherwise; nothing is created or charged here.
//
// #4958: with `?priceForMe=1` (the product card, which asks for the figure a shipped product costs the signed-in buyer, not to
// buy) the answer also carries `shippingIncluded: { totalCents }` when the buy is a card payment, shipping costs are switched on, the product is shipped,
// the buyer has a saved address the product is sent to (the one the Buy form starts on), and that destination has a cost: the one price the checkout sheet
// and the order would carry for that address, from the same `computePurchaseAmounts`. It never carries the address. Asked
// for this way it has its own rate limit, so looking at products does not use up the allowance Buy's own quote needs.
export async function handleInstancePurchaseQuote(request, env, instanceId) {
  const db = env.DB;
  const user = await requireVerifiedSession(request, db);
  const priceForMe = new URL(request.url).searchParams.get('priceForMe') === '1';
  await checkRateLimit(db, `${priceForMe ? 'purchase-price' : 'purchase-quote'}:${user.user_id}`, priceForMe ? PURCHASE_PRICE_RATE_LIMIT_MAX : PURCHASE_RATE_LIMIT_MAX);
  const { template, paysWithCard, payoutsState, held } = await resolvePurchaseTarget(env, db, user, instanceId, null, { allowHeld: true });
  let shippingIncluded = null;
  // Only a card purchase charges shipping: the no-card purchase (an admin buying from a seller without finished payments) records the goods
  // price alone, so the card must not promise a figure the order would not carry.
  // (#5809: not for a product whose price the model cannot charge; the purchase itself says why.)
  if (priceForMe && paysWithCard && shippingCostsEnabled(env) && requiresShippingAddress(template) && !(bankPriceModelEnabled(env) && lacksBankPrice(template))) {
    const where = await startingAddressPriceFieldsFor(db, user.user_id, shippingCountriesOf(template));
    if (where && shipsToCountryOf(template, where.country)) {
      const amounts = computePurchaseAmounts(template, {}, null, { enabled: true, destinationCountry: where.country, destinationPostalCode: where.postalCode }, commissionRatesFor(env));
      // #5113: the price in the world for this address (what a card pays before any tax), not the charge, which tax would raise.
      // #5813: under the price model, the same product's bank price with that shipping in it, beside the figure above.
      if (amounts.shippingCents > 0) shippingIncluded = { totalCents: amounts.listedCents, ...(amounts.bankPriceModel ? { bankCents: amounts.totalCents } : {}) };
    } else if (!where && !(await startingAddressPriceFieldsFor(db, user.user_id, null))) {
      // (A shopper whose saved addresses are all ones the product is not sent to is not shown a figure for a place they are not in.)
      // #5489 ("Shipping is inside the price"): a shopper with no saved address still reads the one price, shipping included, for the
      // default destination (the United States when the product is sent there) at the most it could cost there, so the card never
      // shows the goods alone and under-states what they will pay. The payment sheet then asks for the address and carries the real amount.
      const country = defaultShownCountryOf(template);
      const ceilingCents = country ? shippingFirstItemCeilingCentsOf(template, country) : 0;
      if (ceilingCents > 0) {
        const amounts = computePurchaseAmounts(template, {}, null, { enabled: true, fixedCents: ceilingCents }, commissionRatesFor(env));
        shippingIncluded = { totalCents: amounts.listedCents, ...(amounts.bankPriceModel ? { bankCents: amounts.totalCents } : {}) }; // #5813
      }
    }
  }
  // #5135: while tabs are on, whether a small digital product can go on this shopper's tab (null otherwise, and then nothing is added).
  // A digital product under the card minimum: the sales tax it would be sold with (none while sales tax is off, and none outside Washington),
  // because with its tax it may reach the minimum, and a tab plans on price plus tax. Never a refusal here: `unknown` when it cannot be said yet.
  const smallDigital = paysWithCard && !requiresShippingAddress(template) && Number.isInteger(template.price_cents) && template.price_cents > 0 && template.price_cents < CARD_MINIMUM_CENTS;
  const small = smallDigital ? await smallProductTaxForQuote(env, db, { userId: user.user_id, template }) : { tax: null, unknown: false };
  const tabOffer = paysWithCard && !held ? await tabOfferFor(env, db, { userId: user.user_id, template, tax: small.tax, taxUnknown: small.unknown }) : null;
  return json({
    ...(shippingIncluded ? { shippingIncluded } : {}),
    ...(tabOffer ? { tabOffer } : {}),
    paysWithCard,
    ...(!paysWithCard && payoutsState ? { payoutsState } : {}), // #5493
    // #5140: with the payment switch on, a purchase that takes a payment says the sheet should ask pay-ways first. Not sent while
    // the switch is off, so the answer is what it always was and the page never asks a route that would answer 404.
    ...(paysWithCard && paymentChoiceEnabled(env) ? { choosesHowToPay: true } : {}),
    // #5135: said before Buy opens the payment sheet. Only for a product with no shipping to add, where the goods price is the whole charge.
    // What a card would be charged is the price plus its tax, so a product a few cents under the minimum is not "too small" for a buyer whose tax carries it over.
    belowCardMinimum: smallDigital && template.price_cents + (small.tax ? small.tax.taxCents : 0) < CARD_MINIMUM_CENTS,
    unitPriceCents: template.price_cents,
    // #5809: under the price model, what one of it costs by bank (its bank price), beside the price in the world above. Not sent
    // while the model's switch is off, so the answer is what it always was.
    ...(paysWithCard && bankPriceModelEnabled(env) ? { unitBankPriceCents: bankPriceOfProduct(template) } : {}),
    stockQuantity: template.stock_quantity ?? null,
    // #4599: the server says whether this product is shipped, so the client asks for an address only when it is.
    requiresShippingAddress: requiresShippingAddress(template),
    // #4631: where it goes, so the form offers only those countries (null: everywhere) and says so in words.
    shippingCountries: shippingCountriesOf(template),
    shippingPlaces: shippingPlacesOf(template),
  });
}

// Exported: worker/index.js's own top-level dispatcher routes
// POST /api/instances/:id/purchase here.
export async function handleInstancePurchase(request, env, instanceId) {
  const db = env.DB;
  // N44 (owner, 2026-09-12): shopping/purchasing — real-money or simulated —
  // now requires the same age-attestation + credit-card-or-ID gate Build/Sell
  // already enforce ("restrict minors from using any part of the
  // application"), so this is no longer the unauthenticated endpoint the
  // comments elsewhere in this file describe; keyed by the resolved
  // account, not client IP, once a session is required, same as every
  // other session-gated rate limit in this file.
  const user = await requireVerifiedSession(request, db);
  await checkRateLimit(db, `purchase:${user.user_id}`, PURCHASE_RATE_LIMIT_MAX);
  // #680: needed to credit avatar-category purchases to the actual buyer
  // (see owned_avatars' own migration comment on why `purchases` itself
  // has nothing to derive that from) — every account already has one
  // (getOrCreateBuilderForUser, "every user is automatically a builder"),
  // so this never fails for a session that already passed requireVerifiedSession.
  const buyerBuilder = await getOrCreateBuilderForUser(db, user);
  let input = {};
  const { instance, template, landlet, seller, paysWithCard, held } = await resolvePurchaseTarget(env, db, user, instanceId, async () => {
    // quantity/buyerLabel are both genuinely optional, and this endpoint has
    // no other required fields, so a missing or empty body is just "buy one"
    // rather than an error — read it directly instead of through the shared
    // readJson (which rejects a missing content-type/body).
    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const text = await request.text();
      if (text) {
        try {
          input = JSON.parse(text);
        } catch {
          throw new HttpError('Request body is not valid JSON', 400);
        }
      }
    }
  }, { allowHeld: true });

  // #4456: the shopper bought at the price on their screen. If the seller changed it since, refuse before any
  // card is touched, with the live price, instead of charging a different amount than the one shown.
  if (Number.isInteger(input.expectedUnitPriceCents) && input.expectedUnitPriceCents !== template.price_cents) {
    throw new HttpError(
      `The price changed to ${formatCents(template.price_cents)}. You were not charged. Review it and buy again.`,
      409,
      { code: ERROR_CODES.PRICE_CHANGED, unitPriceCents: template.price_cents },
    );
  }
  // #4599: a shipped product is bought with an address, checked here before any card is touched, and the order keeps
  // its own copy. Covers the card path, the higgles path and the no-card path alike.
  const shippingAddress = shippingAddressForPurchase(template, input);
  // #5135: a small digital product bought on a tab (nothing is charged now; see worker/lib/tab-buy.js). Off, this is a 404.
  if (paysWithCard && !held && input.payOnTab === true) {
    return buyOnTab(env, db, { user, buyerBuilder, instance, template, landlet, input });
  }
  if (paysWithCard) {
    // #5810: under the price model (BANK_PRICE_MODEL_ENABLED, off) one product bought alone is paid for and finished as a cart of
    // one, so its seller's cents come from their carry like any cart line's. With the switch off this is the destination charge it was.
    if (bankPriceModelEnabled(env)) {
      const quantity = input.quantity === undefined ? 1 : positiveInteger(input.quantity, 'quantity');
      if (quantity > PURCHASE_MAX_QUANTITY) throw new HttpError(`quantity must be ${PURCHASE_MAX_QUANTITY} or fewer`, 400);
      return startOneProductAsCart(env, { user, buyerBuilder, input, instanceId: instance.instance_id, quantity });
    }
    return createPurchaseCheckout(env, instance, template, landlet, seller, input, buyerBuilder.builder_id, buyerBuilder.label, shippingAddress, user.user_id, held === true);
  }
  return writeNoCardPurchase(env, { instance, template, landlet, buyerBuilder, input, shippingAddress });
}

// #5769: the no-card write, shared by Buy and the cart's free lines: a product priced 0 (or an admin's test purchase) recorded with no payment.
export async function writeNoCardPurchase(env, { instance, template, landlet, buyerBuilder, input, shippingAddress }) {
  // #1231: e2e/*.test.mjs only ever talks HTTP to a running dev server (no
  // direct D1 access the way worker/commerce.test.js's own mark-shipped/
  // confirm-delivery tests use), so it had no way to produce a purchase
  // with a real paymentIntentId at all -- the ship button and the
  // ?confirmDelivery= link (src/main.js) both only apply to one. Driving an
  // actual Stripe checkout isn't an option either (STRIPE_SECRET_KEY is
  // never configured in this suite). This seam mints a synthetic
  // paymentIntentId so e2e can reach writePurchaseRow's real-money branch
  // through the ordinary, already-authenticated purchase endpoint, with no
  // Stripe call involved anywhere. Double-gated so it can never fire against
  // a real deployment or be mistaken for an actual charge: E2E_SIMULATE_PAID_PURCHASES
  // is never a real secret (only ever set in a throwaway .dev.vars/CI
  // config, see that var's own comment there), AND stripeConfigured(env)
  // must be false -- once the owner sets STRIPE_SECRET_KEY, a connected
  // seller's purchases already route through createPurchaseCheckout above
  // instead, making this branch permanently unreachable regardless of the
  // env var's value.
  const simulatedPaymentIntentId = (env.E2E_SIMULATE_PAID_PURCHASES === 'true' && !stripeConfigured(env) && input.simulatePaidPurchaseForTests === true)
    ? `test-pi-${crypto.randomUUID()}`
    : null;
  // #4954: a simulated PAID purchase stands in for the card path, so it prices the order with the same destination and switch
  // createPurchaseCheckout uses (one price, shipping included). Without it the seam always read shipping 0 and nothing local
  // could check what a buyer in each zone would be charged. A no-card admin purchase charges nothing, so it stays goods-only.
  const simulatedShipping = simulatedPaymentIntentId
    ? { enabled: shippingCostsEnabled(env), destinationCountry: shippingAddress?.country, destinationPostalCode: shippingAddress?.postalCode }
    : null;
  return writePurchaseRow(
    env, instance, template, landlet, computePurchaseAmounts(template, input, buyerBuilder.label, simulatedShipping, commissionRatesFor(env)),
    // #888: unlike the real-money checkout->finalize path, there's no time
    // gap here between reading template and writing the purchase — template
    // is already fresh in this same request, so deriving isAvatarCategory
    // from it directly (rather than a locked-in snapshot) is correct here.
    simulatedPaymentIntentId, isDigitalGoodTemplate(template), buyerBuilder.builder_id, template.category === 'avatar', // #4739: the same digital-good rule as the card path
    // #877: the client already mints and sends this (see purchaseInstance
    // in src/api.js) for the real-money path's own idempotency needs —
    // was silently never threaded through to this simulated path's write.
    purchaseIdempotencyKey(instance.instance_id, buyerBuilder.builder_id, input.idempotencyKey),
    // #1163: same "derive directly, no time gap" reasoning as
    // isAvatarCategory just above, for isAnimationCategory.
    template.category === 'animation',
    false, shippingAddress ? JSON.stringify(shippingAddress) : null, // #4599: allowOversell stays off; the order's own address copy
  );
}

// Shared by the simulated path (handleInstancePurchase's own direct write)
// and the real-money path (createPurchaseCheckout) so both apply the
// exact same commission math —
// the only difference between them is WHERE this gets called from and
// what happens with the resulting numbers, never how they're computed.
// #761: fallbackBuyerLabel is the resolved session buyerBuilder's own
// label — the shipped in-world buy flow (handleShopProductBuyClick, src/main.js) never
// sends an explicit buyerLabel in the request body at all, so without this
// fallback every real purchase lands with buyer_label NULL, and the
// review-eligibility check (requires an exact buyer_label match) then
// rejects every real reviewer unconditionally. input.buyerLabel still wins
// when a caller does supply one (e.g. a test exercising a specific label).
// #4812 / #4603 (the owner's answer, 2026-11-30): shipping is INCLUDED in the price. `shipping` = { destinationCountry, destinationPostalCode, enabled } adds the
// product's cost for the buyer's zone for each item to the order's total, so `totalCents` is the whole amount charged and the
// commission, the builder's share, the platform's share, every cap, refunds and payouts all read that one amount (the platform's
// 2% is taken on the full amount, shipping included, so a one-cent item with the real price in its shipping cannot dodge it).
// `shippingCents` is the part of `totalCents` that was shipping, kept for the seller's ship-to view and nothing else. Nothing
// passes `shipping` unless the server switch below is on, so a stored cost can never be charged before the owner says so.
// #4812: the one server switch for charging a stored shipping cost. Off (the default), a cost a seller stored is never charged;
// it is turned on only after the shipping display exists and refunds and payouts carry shipping (slices 3c and 4).
export function shippingCostsEnabled(env) {
  return env?.SHIPPING_COSTS_ENABLED === 'true';
}

// GET /api/shipping-config (#4603, slice 5): public, no session. The one switch the charge reads, as a boolean, so the client draws a
// seller's shipping-cost fields only while a stored cost can actually be charged ("a control is not drawn for a person it can only
// refuse"). Replaces the `?shipcost=included` address the owner tried it behind.
export function handleShippingConfig(env) {
  return json({ costsEnabled: shippingCostsEnabled(env) });
}

// #5139: `payment` is the way of paying, `{ method: 'card' | 'bank', cardChargeCents }` (from paymentChoiceFor below, so it is null
// while PAYMENT_CHOICE_ENABLED is off and every figure is then exactly what it was). With it, the one function prices a card and a
// bank payment alike (shared/payment-price.js holds the arithmetic and the design is on #5139): `listedCents` is the price in the
// world for this line, shipping included, and what a card pays; `totalCents` becomes that price net of the card companies' charge,
// which is what a bank pays and what the commission and every share are taken on, so the seller receives the same either way;
// `cardChargeCents` is the charge a card payment carries on top (it passes straight through to the card companies, like tax, and
// no share is taken on it); `bankDiscountCents` is what a bank payment did not pay; `chargeCents` is what the shopper is charged;
// `applicationFeeCents` is what the platform keeps of the charge (the commission plus the card charge it pays on to Stripe) and
// `sellerReceivesCents` the rest. A cart line is given its share of its payment's one charge in `payment.cardChargeCents`
// (splitCardCharge); a single purchase works it out on its own amount.
// #5112: `tax` (the seventh argument) is `{ rateBps, locationCode }` from the state's lookup (worker/lib/sales-tax-rate.js), worked out by the
// caller before this pure function runs, and is null until the checkout leaves (#5113, #5114) pass it behind SALES_TAX_ENABLED. Like the card
// companies' charge above, the tax is on top of the price and passes through: `chargeCents` is the price plus the card charge plus the tax,
// while `totalCents`, the commission, the builder's share and the platform's share are all still taken on the price before either. With no
// `tax` every figure is exactly what it was.
export function computePurchaseAmounts(template, input, fallbackBuyerLabel, shipping = null, commission = LIVE_COMMISSION, payment = null, tax = null) {
  const quantity = input.quantity === undefined ? 1 : positiveInteger(input.quantity, 'quantity');
  // Capped as a sanity bound against a malformed/abusive request producing
  // an absurd totalCents (and the higgles-balance/land-cap credit that
  // flows from it) — not itself a spec requirement, same reasoning as
  // durationHours' cap above. The simulated path still charges no real
  // money (see docs/API.md's "Simulated purchases"), so quantity remains
  // the main thing standing between one request and an unbounded credit
  // even now that a verified session is required (N44) to reach this
  // endpoint at all; checkRateLimit closes the other half of that gap
  // (repeated smaller requests instead of one large one).
  if (quantity > PURCHASE_MAX_QUANTITY) throw new HttpError(`quantity must be ${PURCHASE_MAX_QUANTITY} or fewer`, 400);
  const buyerLabel = input.buyerLabel ? labelValue(input.buyerLabel, 'buyerLabel') : (fallbackBuyerLabel || null);

  const unitPriceCents = template.price_cents;
  // #4603's rule: the buyer pays the zone's per-item amount for the first item and, for each further one, the seller's lower
  // "each additional product" amount when one is set (otherwise the same amount again). The basket quote reads the same figures
  // through `combinedShippingCents`, so a card purchase and a one-line basket agree.
  // #4951: a basket line is given its share of its seller's one shipping amount (`fixedCents`, from basketShippingShares), so
  // the lines of a basket add up to what the quote shows; a card purchase of one product still reads its own zone cost.
  // A given share is honoured only with the switch on (`shipping.enabled`), so a caller cannot charge shipping while it is off.
  const shippingCents = shipping?.enabled && Number.isInteger(shipping.fixedCents) && shipping.fixedCents >= 0
    ? shipping.fixedCents
    : (shipping?.enabled ? shippingCostCentsForQuantityOf(template, shipping.destinationCountry, quantity, shipping.destinationPostalCode) : 0);
  // #5809: under the price model (commissionRatesFor hands its rates only while BANK_PRICE_MODEL_ENABLED is on) the line is priced
  // from the product's bank price; nothing below this line runs for it, and with the switch off nothing above or below changed.
  if (commission.bankPriceModel) return bankPriceLineAmounts(template, { quantity, buyerLabel, shippingCents }, payment, tax, MAX_MONEY_CENTS);
  const listedCents = unitPriceCents * quantity + shippingCents;
  // #521: priceCents and quantity are each capped individually (above, and
  // at template-creation time), but neither cap bounds their product — a
  // request combining both at their ceilings reintroduces exactly the
  // unbounded-credit risk those caps exist to prevent, just at compound
  // scale. Bounding totalCents itself closes that gap for both this
  // (simulated) path and the real-money path below, which shares this
  // function.
  if (listedCents > MAX_MONEY_CENTS) throw new HttpError(`total price must be ${MAX_MONEY_CENTS} cents or fewer`, 400);
  const pay = payment ? paymentFigures(listedCents, payment.method, payment.cardChargeCents) : null;
  const totalCents = pay ? pay.priceCents : listedCents;
  const cardChargeCents = pay ? pay.cardChargeCents : 0;
  const commissionCents = Math.round(totalCents * commission.commissionRate);
  // #5112: tax is on what the buyer pays for the product before tax (the price plus a card's charge: one price for a card, less the card
  // companies' charge for a bank payment), never part of what the commission and the shares are taken on.
  const taxCents = tax ? salesTaxCents(totalCents + cardChargeCents, tax.rateBps) : 0;
  // #5248 (owner, from the first real sale): the builder's share is exact, not rounded to a cent on every sale. It is worked
  // out in whole units (a millionth of a cent); `builderShareCents` is its whole cents, rounded DOWN, and goes through the
  // cents machinery (cap, escrow, refunds) as before, while the part under a cent is carried per builder until it adds up to
  // a cent. The 0.5% floor still protects the builder, capped at the commission itself, so the two shares always add up to
  // exactly what the seller was charged and nothing is credited that was not collected.
  const share = builderShareOfSale({
    totalCents, commissionCents,
    split: commission.builderSplitParts ?? { num: Math.round(commission.builderSplit * 1_000_000), den: 1_000_000 },
  });
  return {
    quantity, buyerLabel, unitPriceCents, totalCents, commissionCents,
    builderShareCents: share.builderShareCents, builderShareUnits: share.builderShareUnits, platformShareCents: share.platformShareCents,
    shippingCents, chargeCents: totalCents + cardChargeCents + taxCents,
    // #5112: the sales tax on top of the price (0 and null while no rate is passed); it is not part of the price the shares are taken on.
    taxCents, taxRateBps: tax ? tax.rateBps : null, taxLocationCode: tax ? (tax.locationCode ?? null) : null,
    // #5139: with no way of paying given these are today's figures (the price is the charge, nothing on top, nothing off).
    listedCents, paymentMethod: pay ? pay.method : 'card', cardChargeCents, bankDiscountCents: pay ? pay.bankDiscountCents : 0,
    // applicationFeeCents does not hold the tax (worker/sales-tax-amounts.test.js pins that): #5113, which passes a rate at
    // checkout, adds taxCents to application_fee_amount there so the tax stays on the platform's side of the charge.
    applicationFeeCents: commissionCents + cardChargeCents, sellerReceivesCents: totalCents - commissionCents,
  };
}

// #5139: the way of paying to hand computePurchaseAmounts, or null while the switch is off, so a caller cannot price by a way of
// paying before the owner's yes. `cardChargeCents` is a cart line's share of its payment's charge; a single purchase leaves it out.
export function paymentChoiceFor(env, method = 'card', cardChargeCents = undefined) {
  if (!paymentChoiceEnabled(env)) return null;
  if (!PAYMENT_METHODS.includes(method)) throw new HttpError('paymentMethod must be card or bank', 400);
  return cardChargeCents === undefined ? { method } : { method, cardChargeCents };
}

// #5139: the three stored figures of how an order was paid, read back from a PaymentIntent's metadata (strings) and bound
// into the purchases row. Anything missing or malformed reads as the default (a card, nothing on top, nothing off), which is
// what every payment made with the switch off is.
const wholeCentsOrZero = (value) => (typeof value === 'number' ? Number.isInteger(value) && value >= 0 : /^\d+$/.test(value || '')) ? Number(value) : 0;
export function paymentChoiceFromMetadata(meta) {
  return {
    paymentMethod: meta?.paymentMethod === 'bank' ? 'bank' : 'card',
    cardChargeCents: wholeCentsOrZero(meta?.cardChargeCents),
    bankDiscountCents: wholeCentsOrZero(meta?.bankDiscountCents),
  };
}
// #5810: the exact shares of a sale priced by the price model, bound into its order row; NULL for every other sale.
const wholeUnitsOrNull = (value) => (Number.isInteger(value) && value >= 0 ? value : null);
function exactShareBinds(amounts) {
  return [wholeUnitsOrNull(amounts?.sellerShareUnits), wholeUnitsOrNull(amounts?.platformShareUnits)];
}
function paymentChoiceBinds(amounts) {
  return [amounts?.paymentMethod === 'bank' ? 'bank' : 'card', wholeCentsOrZero(amounts?.cardChargeCents), wholeCentsOrZero(amounts?.bankDiscountCents)];
}

// #453: creates a real Stripe PaymentIntent instead of immediately
// crediting higgles — the actual purchases row (and builder higgles
// credit) is only written once the buyer has genuinely paid, via
// handlePurchaseFinalize below, once Stripe confirms the PaymentIntent
// succeeded. Reuses the exact same commission math as the simulated path
// so the two stay consistent; the only difference is where the money
// goes: the ENTIRE commissionCents (not just platformShareCents) is taken
// as Stripe's application_fee_amount, since the builder's own share of it
// is still paid out as higgles — never real money, per the owner's own
// #331 answer — only the remaining ~98% (totalCents - commissionCents)
// transfers to the seller's connected account via transfer_data.
// #473: the buyer's own client mints and persists idempotencyKey (see
// purchaseInstance in src/api.js) across a retry of what THEY consider
// the same attempt — most importantly, one where the initial request's
// response never made it back (a network drop after Stripe already
// created the PaymentIntent), which otherwise looks, client-side,
// identical to the request never having reached us at all and invites an
// innocent second "Buy" click. Namespaced with the instance id so a
// buyer's own key can never collide across two different products, and
// validated (fixed charset/length) before it ever reaches Stripe's own
// header, since it arrives as arbitrary client input. A missing or
// malformed key degrades to no idempotency protection for this one
// request rather than failing the purchase outright — defense in depth,
// not a hard requirement for a real purchase to go through.
// #974: also namespaced with the calling buyerBuilderId, not just the
// instance id -- placed_instances are re-sellable listings (arbitrary
// quantity, nothing marks one "sold"), so many different buyers legitimately
// purchase the same instanceId over time. The client's own rawKey lives in
// localStorage keyed only by instanceId (never the logged-in account) and
// survives a cancelled/abandoned checkout for up to 30 minutes, so a second,
// unrelated buyer on the same browser within that window used to submit the
// exact same key -- writePurchaseRow's dedup lookup would then hand the
// first buyer's later retry the second buyer's own purchase details.
// Folding buyerBuilderId in here makes that collision structurally
// impossible regardless of what the client does with its own key.
function purchaseIdempotencyKey(instanceId, buyerBuilderId, rawKey) {
  if (typeof rawKey !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(rawKey)) return undefined;
  return `purchase:${instanceId}:${buyerBuilderId}:${rawKey}`;
}

// #5135: a card payment under the minimum is refused here, before any PaymentIntent, with a coded sentence the shopper reads
// (src/errorCopy.js), instead of whatever Stripe's own refusal turned into. A free product (0) is a different question and is not
// this check's. Shared by Buy and the cart, which passes its whole total.
export function assertAboveCardMinimum(chargeCents) {
  if (Number.isInteger(chargeCents) && chargeCents > 0 && chargeCents < CARD_MINIMUM_CENTS) {
    throw new HttpError(`A card payment of ${chargeCents} cents is under the ${CARD_MINIMUM_CENTS}-cent minimum. You were not charged.`, 400, { code: ERROR_CODES.BELOW_CARD_MINIMUM, minimumCents: CARD_MINIMUM_CENTS });
  }
}

// #5113: what the platform keeps of a charge, as Stripe's application_fee_amount: the commission, the card charge it pays on, and the
// sales tax, which stays on the platform's balance for remittance so the seller's transfer (the charge less this) is the same as without tax.
export function applicationFeeWithTaxCents(amounts) {
  return amounts.applicationFeeCents + amounts.taxCents;
}

async function createPurchaseCheckout(env, instance, template, landlet, seller, input, buyerBuilderId, buyerBuilderLabel, shippingAddress = null, buyerUserId = null, held = false) {
  // #5113: null while SALES_TAX_ENABLED is off or the sale is not to Washington; a sale whose tax cannot be worked out is refused here, before any card.
  const tax = await taxForPurchase(env, env.DB, { userId: buyerUserId, isDigitalGood: isDigitalGoodTemplate(template), shippingAddress, input });
  // #4812: the destination's shipping cost is charged only while the server switch is on (see shippingCostsEnabled).
  // #5139: with the payment switch on, a card pays the price in the world and the shares are taken on it net of the card
  // companies' charge (null, and so today's figures exactly, while the switch is off). Paying by bank is #5140's.
  // #5140: the way of paying is chosen before the payment is created, because a card and a bank payment charge different
  // amounts. `card` unless the request says `bank`, which is refused unless the switch is on and the bank total reaches a
  // bank payment's minimum. The seller's account plays no part (see assertBankOffered).
  const method = requestedPaymentMethod(env, input);
  const payment = paymentChoiceFor(env, method);
  const amounts = computePurchaseAmounts(template, input, buyerBuilderLabel, { enabled: shippingCostsEnabled(env), destinationCountry: shippingAddress?.country, destinationPostalCode: shippingAddress?.postalCode }, commissionRatesFor(env), payment, tax);
  // #5272: a held sale is refused when the seller's caps (dollars held, sales held) would be passed by this one's share.
  // #5272 (second read of #5554): a bank payment has no order for days, so the caps below (counted from orders) would not bound how many are on
  // their way. A held sale is paid by card only until the held ledger also counts payments still arriving.
  if (held && method === 'bank') throw bankNotOfferedError();
  if (held && !(await canTakeHeldSale(env.DB, seller.seller_id, heldShareCentsFor(amounts.totalCents, amounts.commissionCents), heldMaxDays(env)))) {
    throw new HttpError('This seller has reached the most they can sell before setting up payouts.', 403, { code: ERROR_CODES.HELD_CAP_REACHED });
  }
  if (method === 'bank') {
    assertBankOffered(amounts.chargeCents);
    await assertNoUnsettledBankReturn(env.DB, buyerUserId); // #5141: off for an account whose bank returned an earlier payment
  } else assertAboveCardMinimum(amounts.chargeCents);
  // #454: locked in at checkout time, same reasoning as every other amount
  // here — a digital good pays out instantly with no hold, so
  // handlePurchaseFinalize (and the orphaned-purchase fallback, which has
  // no live template row to re-check this against) both need this snapshot
  // rather than re-deriving it from a template that might change or vanish.
  // #4739: an avatar or animation is a digital good whether or not the seller ticked the disclaimer: nothing is shipped.
  const isDigitalGood = isDigitalGoodTemplate(template);
  // #680: same "snapshot now, no live template lookup later" reasoning as
  // isDigitalGood just above — whether this purchase grants an equippable
  // avatar is decided by category AS OF CHECKOUT, not re-derived from a
  // template row that might change/vanish by the time finalize runs.
  const isAvatarCategory = template.category === 'avatar';
  // #1163: same "snapshot now" reasoning as isAvatarCategory just above,
  // for a standalone-animation purchase instead.
  const isAnimationCategory = template.category === 'animation';

  // Everything handlePurchaseFinalize needs to actually write the purchase
  // travels here, in Stripe's own metadata — set once, server-side, at
  // creation time (using the price/commission split AS OF RIGHT NOW), so
  // finalize can trust it completely and credit exactly what was actually
  // charged, even if the template's own price changes in the meantime,
  // rather than re-deriving amounts from a live template row that might
  // no longer match what Stripe billed the buyer.
  // #4459: nothing has been charged when creating the payment fails, so the buyer is told so in plain words (the
  // provider's own sentence stays in the log, never on the screen).
  // #5187: the order's code, on the statement line and on the order. Derived from the idempotency key when there is one, so a
  // retry sends Stripe identical parameters.
  // #5140: a bank payment is a different payment from a card one for the same product (another amount, another kind), so it
  // has its own key: a shopper who starts by card and then chooses bank must not be handed the card payment back.
  // #5140: nothing is paid for twice because a bank payment was left unfinished. This buyer's earlier bank payments for this
  // same product that were made and never heard of again are each brought to an end first (the rules, shared with the cart,
  // are in worker/lib/bank-payment-guard.js): one on its way or arrived refuses this purchase; one that can still be
  // finished is handed back if this purchase is the same one (by bank, the same quantity, amount and address), so a shopper
  // who comes back days later to confirm their bank account finishes the payment they started, and is cancelled otherwise.
  // With no such payment (always, while the payment switch has never been on) this is one indexed read.
  const shippingJson = shippingAddress ? JSON.stringify(shippingAddress) : '';
  const answer = (paymentIntent) => json({
    requiresPayment: true,
    clientSecret: paymentIntent.client_secret,
    paymentIntentId: paymentIntent.id,
    publishableKey: env.STRIPE_PUBLISHABLE_KEY,
    // #4812: what this payment charges and how much of it is shipping, so the sheet shows the real amount.
    chargeCents: amounts.chargeCents,
    shippingCents: amounts.shippingCents,
    taxCents: amounts.taxCents, // #5113 (0 while the switch is off)
    // #5140: which kind of payment this is, so the sheet shows a card field or collects a bank account. Sent only with the
    // payment switch on, so the answer is what it always was while it is off.
    ...(payment ? { paymentMethod: amounts.paymentMethod, bankDiscountCents: amounts.bankDiscountCents } : {}),
  });
  // An avatar or an animation is matched as the product, wherever it was placed, because a buyer owns it only once; and
  // the cart's unfinished bank payments for this product are brought to an end too.
  const handedBack = await settleEarlierBankPaymentsFor(env, {
    userId: buyerUserId,
    things: [{ instanceId: instance.instance_id, templateId: template.template_id, ownedOnce: isAvatarCategory || isAnimationCategory }],
    keepStarted: (earlier, paymentIntent) => method === 'bank' && !!paymentIntent.client_secret
      && earlier.instance_id === instance.instance_id && earlier.quantity === amounts.quantity
      && paymentIntent.amount === amounts.chargeCents && (paymentIntent.metadata?.shippingAddress ?? '') === shippingJson,
    finalize: (paymentIntent) => finalizeSucceededPaymentIntent(env, paymentIntent),
  });
  if (handedBack) return answer(handedBack);
  const baseKey = purchaseIdempotencyKey(instance.instance_id, buyerBuilderId, input.idempotencyKey);
  // #5272 (second read of #5554): a held checkout is a different request from a normal one for the same product (no fee, no destination), so it
  // has its own key: a seller who finishes payouts between a buyer's two tries must not make Stripe refuse the second for reusing the first's key.
  const idempotencyKey = baseKey && method === 'bank' ? `${baseKey}:bank` : baseKey && held ? `${baseKey}:held` : baseKey;
  const orderCode = idempotencyKey ? await orderCodeFor(idempotencyKey) : await randomOrderCode();
  const paymentIntent = await stripeRequest(env, 'POST', 'payment_intents', {
    amount: amounts.chargeCents, // the whole price, shipping included; the platform's fee is on all of it
    currency: 'usd',
    // #5140: a bank payment is an ACH Direct Debit. The page collects the bank account with Stripe.js, so the details go from the
    // browser to Stripe and never pass through this Worker. Verification is Stripe's default: instant where the bank supports
    // it, micro-deposits otherwise. A card payment sends neither field, as before.
    // #5247: a card payment names its one method too: without it Stripe offers every method the account has on (Link, Klarna, Cash App,
    // Amazon Pay), and the page can only confirm a card.
    ...(method === 'bank' ? {
      payment_method_types: { 0: 'us_bank_account' },
      payment_method_options: { us_bank_account: { verification_method: 'automatic' } },
    } : { payment_method_types: { 0: 'card' } }),
    // #5139, #5113: what the platform keeps of the charge: the commission, the card companies' charge it pays on to Stripe (0
    // while the payment switch is off) and any sales tax (0 while the tax switch is off), so with both off this is the
    // commission as before. The seller's transfer is the rest: totalCents - commissionCents in every case.
    // #5272: a held sale is a charge on the platform alone: no fee to take and no destination, because nothing is transferred until
    // the seller finishes payout set-up (the late Transfer, a later leaf). The order records the seller's share in the held ledger.
    ...(held ? {} : {
      application_fee_amount: applicationFeeWithTaxCents(amounts),
      transfer_data: { destination: seller.stripe_account_id },
    }),
    statement_descriptor_suffix: orderCode, // #5187
    metadata: {
      orderCode, // #5187
      instanceId: instance.instance_id,
      templateId: template.template_id,
      builderId: landlet.owner_builder_id,
      sellerId: template.seller_id || '',
      quantity: String(amounts.quantity),
      buyerLabel: amounts.buyerLabel || '',
      unitPriceCents: String(amounts.unitPriceCents),
      totalCents: String(amounts.totalCents),
      shippingCents: String(amounts.shippingCents), // #4812
      commissionCents: String(amounts.commissionCents),
      builderShareCents: String(amounts.builderShareCents),
      builderShareUnits: String(amounts.builderShareUnits), // #5248: the exact share, locked in here like every other amount
      platformShareCents: String(amounts.platformShareCents),
      // #5112: the sales tax charged on top of the price, locked in here like every other amount (0 and empty until #5113 passes a rate).
      taxCents: String(amounts.taxCents),
      taxRateBps: amounts.taxRateBps == null ? '' : String(amounts.taxRateBps),
      taxLocationCode: amounts.taxLocationCode == null ? '' : String(amounts.taxLocationCode),
      isDigitalGood: String(isDigitalGood),
      ...(held ? { held: 'true' } : {}), // #5272: read at finalize to record the seller's held share; absent on every other payment
      buyerBuilderId: buyerBuilderId || '',
      isAvatarCategory: String(isAvatarCategory),
      isAnimationCategory: String(isAnimationCategory),
      // #4599: the address this order was bought for, locked in here like every other snapshot (about 360 characters at
      // the field caps, under Stripe's 500 per value).
      shippingAddress: shippingJson,
      // #5139: how this payment was priced, locked in like every other amount. Sent only with the payment switch on, so a
      // payment made with it off carries exactly the metadata it always did.
      ...(payment ? {
        paymentMethod: amounts.paymentMethod,
        cardChargeCents: String(amounts.cardChargeCents),
        bankDiscountCents: String(amounts.bankDiscountCents),
      } : {}),
      // #5140: a bank payment waits for days with no order row, so the account it belongs to is locked in here for My
      // purchases and the notice that says how it ended (worker/lib/bank-payments.js). Bank only: a card payment's
      // metadata is unchanged.
      ...(method === 'bank' && buyerUserId ? { buyerUserId } : {}),
    },
  }, idempotencyKey)
    .catch((err) => {
      if (err instanceof HttpError && !err.code) {
        console.error('payment creation failed', err.message);
        throw new HttpError('Could not start the payment.', err.status, { code: ERROR_CODES.PAYMENT_NOT_STARTED });
      }
      throw err;
    });

  // #5140: a bank payment is recorded the moment it is made, so a later purchase of the same product can find it. If this
  // write fails the payment still exists at Stripe with nothing here to find it by, so it is cancelled and the purchase
  // refused rather than left where a second payment could be made beside it.
  if (method === 'bank') {
    try {
      await recordStartedBankPayment(env.DB, {
        paymentIntentId: paymentIntent.id, userId: buyerUserId, builderId: buyerBuilderId, instanceId: instance.instance_id,
        templateId: template.template_id, productName: template.name, quantity: amounts.quantity, amountCents: amounts.chargeCents,
      });
    } catch (err) {
      console.error('bank payment not recorded as started', paymentIntent.id, err);
      await stripeRequest(env, 'POST', `payment_intents/${encodeURIComponent(paymentIntent.id)}/cancel`, {}, `unrecorded:${paymentIntent.id}`)
        .catch((cancelErr) => console.error('and could not be cancelled', paymentIntent.id, cancelErr?.message || cancelErr));
      throw new HttpError('Could not start the payment.', 503, { code: ERROR_CODES.PAYMENT_NOT_STARTED });
    }
  }
  // publishableKey is safe to hand to the browser by design (it's how
  // Stripe.js identifies which Stripe account to talk to) — the frontend
  // needs it to mount a card Element and confirm this PaymentIntent
  // itself; nothing about it can authorize a charge on its own.
  return answer(paymentIntent);
}

// #5140: the way of paying a purchase request asks for. Nothing, or `card`, is a card. `bank` is honoured only while the
// payment switch is on; with it off, or for any other value, the request is refused before anything is priced or sent.
export function requestedPaymentMethod(env, input) {
  const raw = input?.paymentMethod;
  if (raw === undefined || raw === null || raw === 'card') return 'card';
  if (raw === 'bank' && paymentChoiceEnabled(env)) return 'bank';
  if (raw === 'bank') throw bankNotOfferedError();
  throw new HttpError('paymentMethod must be card or bank', 400);
}
// Exported for the cart's checkout (worker/lib/basket-checkout.js), which refuses a bank payment in the same words.
export function bankNotOfferedError() {
  return new HttpError('Paying by bank is not offered for this purchase. You were not charged.', 400, { code: ERROR_CODES.BANK_NOT_OFFERED });
}
// Bank is offered whenever the bank total reaches a bank payment's minimum. Nothing about the seller's account decides it:
// every payment is charged on higglehaven's own Stripe account (one product is a destination charge with no `on_behalf_of`,
// a cart is one charge and a transfer to each seller), which makes the platform the merchant of record, and Stripe's ACH
// capability is needed on the merchant of record's account only (its "Payment methods" note on docs.stripe.com/connect/charges).
// A seller needs what a card sale already needs: an account that can receive the transfer. (The column a per-seller rule once
// read, `sellers.bank_payments_status`, was dropped by migration 0282.)
export function assertBankOffered(bankChargeCents) {
  if (!bankPaymentAvailable(bankChargeCents)) throw bankNotOfferedError();
}

// POST /api/instances/:id/pay-ways { quantity?, shippingAddress?, taxZip? } (#5140). What this exact order costs each way, so
// the payment sheet can offer the choice before any payment exists: the same body the purchase takes, priced by the same
// functions the purchase uses, and nothing is created or charged. 404 while the payment switch is off, so the client draws
// no choice it cannot honour. `card.totalCents` and `bank.totalCents` are what each would be charged (tax included);
// `bank.savingCents` is what paying by bank takes off the price, which is exactly what the card companies charge on it
// (#5809: under the price model, the part of their charge that a card adds to this payment, the card total less the bank price);
// `bank.offered` is false when the bank total is under a bank payment's minimum, and (#5141) for an account whose bank returned
// an earlier payment that is not settled: then `bank.notOfferedReason` is `returned_payment`, so the sheet can say why.
export async function handleInstancePayWays(request, env, instanceId) {
  const db = env.DB;
  const user = await requireVerifiedSession(request, db);
  if (!paymentChoiceEnabled(env)) throw new HttpError('Not found', 404);
  await checkRateLimit(db, `purchase-quote:${user.user_id}`, PURCHASE_RATE_LIMIT_MAX);
  let input = {};
  try { input = await request.json(); } catch { input = {}; }
  if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};
  const { template, paysWithCard, held } = await resolvePurchaseTarget(env, db, user, instanceId, null, { allowHeld: true });
  if (!paysWithCard) throw new HttpError('Not found', 404);
  const shippingAddress = shippingAddressForPurchase(template, input);
  const tax = await taxForPurchase(env, db, { userId: user.user_id, isDigitalGood: isDigitalGoodTemplate(template), shippingAddress, input });
  const shipping = { enabled: shippingCostsEnabled(env), destinationCountry: shippingAddress?.country, destinationPostalCode: shippingAddress?.postalCode };
  const priced = (method) => computePurchaseAmounts(template, input, null, shipping, commissionRatesFor(env), paymentChoiceFor(env, method), tax);
  // #5814: under the price model one product bought alone by card is a cart of one, and a card payment of a cart carries what the shopper
  // owes on their tab: one card total for this product's bank price and the tab's together, all of what the card adds on this product.
  // So the card way is priced the way that payment will be, and `card.tabCents` names the part that is the tab (what it owes, tax included).
  const carry = bankPriceModelEnabled(env) ? await tabToCarry(env, db, user.user_id, 'card') : null;
  const carried = carry && carry.tab.state !== 'charging' ? carry : null;
  const tabBankCents = carried ? carried.bankCents : 0;
  const tabCents = carried ? carried.owedCents : 0;
  const card = tabBankCents > 0
    ? computePurchaseAmounts(template, input, null, shipping, commissionRatesFor(env), paymentChoiceFor(env, 'card', cardPartsOfPayment(
      commissionRatesFor(env), [computePurchaseAmounts(template, input, null, shipping, commissionRatesFor(env), null, tax)], [instanceId], { alsoCollectedCents: tabBankCents },
    )[0]), tax)
    : priced('card');
  const bank = priced('bank');
  const bankOffer = await bankOfferFor(db, user.user_id, bankPaymentAvailable(bank.chargeCents));
  return json({
    card: { totalCents: card.chargeCents + tabCents, taxCents: card.taxCents, ...(tabCents > 0 ? { tabCents } : {}) },
    bank: {
      ...bankOffer, // #5141: `offered`, and why not after a returned payment
      ...(held ? { offered: false } : belowBankMinimumFields(env, bankOffer, bankPaymentAvailable(bank.chargeCents))), // #5272: a held sale is paid by card only (see createPurchaseCheckout); #5813: or why it is under the minimum
      totalCents: bank.chargeCents,
      savingCents: bank.bankDiscountCents,
      taxCents: bank.taxCents,
    },
    shippingCents: card.shippingCents,
  });
}

// #1084: the seller to credit is whoever was locked into this PaymentIntent's
// own metadata at checkout time (createPurchaseCheckout), never re-derived
// from a live landlet lookup -- if an auction on the same landlet resolves
// in the gap between checkout and finalize, a live lookup would credit the
// auction's new winner instead of the seller who actually made the sale.
// Same "does it still resolve to a live builder" existence check
// writeOrphanedPurchaseRow already does for this exact snapshot, since the
// locked-in seller may have self-deleted in the meantime. Exported so a
// direct test can verify this resolution without going through the real
// checkout->finalize flow, which only ever reaches here via a live Stripe
// call this test suite deliberately never configures.
export async function resolveFinalizeBuilderId(db, meta) {
  const checkoutBuilderId = meta.builderId || null;
  if (!checkoutBuilderId) return null;
  const stillExists = await db.prepare('SELECT 1 FROM builders WHERE builder_id = ?').bind(checkoutBuilderId).first();
  return stillExists ? checkoutBuilderId : null;
}

// #453: called once the buyer's card has been confirmed client-side via
// Stripe Elements (stripe.confirmCardPayment) — never trusts that client
// signal on its own. Instead it re-fetches the PaymentIntent from Stripe
// directly (using our own secret key, which the client never has) and
// only writes the purchases row/credits higgles once Stripe itself
// reports the payment actually succeeded, using the amounts locked into
// this PaymentIntent's own metadata at creation time (createPurchaseCheckout
// above) — never recomputed from the live template — so what gets
// credited always matches what Stripe actually charged and transferred,
// even if the product's price has since changed.
// Exported: worker/index.js's own handlePurchases dispatcher (the sibling
// "purchase lifecycle actions" leaf, #2615, not yet moved) calls this for
// POST /api/purchases/finalize.
export async function handlePurchaseFinalize(request, env) {
  const db = env.DB;
  // Validation runs before the Stripe-configured check (same ordering as
  // handleSellerStripeAccount's own POST, #452) so a malformed payload
  // always gets a real 400 instead of being masked by a 503.
  const input = await readJson(request);
  const paymentIntentId = stringValue(input.paymentIntentId, 'paymentIntentId');

  // Idempotent: a retry (network blip, double-tap) after the purchase was
  // already written finds it here instead of crediting the builder twice
  // — the payment_intent_id column's own UNIQUE index (migrations/0069)
  // is the last line of defense if two such calls ever raced each other.
  // Pure DB lookup, so it runs before the Stripe-configured check below
  // rather than after — cheaper, and it means a repeat finalize call for
  // an already-completed purchase keeps working even if Stripe access
  // were ever revoked in between.
  const existing = await db.prepare('SELECT * FROM purchases WHERE payment_intent_id = ? AND basket_order_id IS NULL').bind(paymentIntentId).first();
  if (existing) return json({ purchase: purchaseFromRow(existing) });

  // #839: every other unauthenticated repeatable write in this file is
  // rate-limited, but this one — which makes a real outbound Stripe API
  // call using the platform's own secret key on every request — wasn't.
  // Placed after the idempotency lookup above (a legitimate retry for an
  // already-completed purchase never gets throttled) but before the Stripe
  // call below (so an anonymous flood of garbage paymentIntentIds can't
  // burn Worker time or exhaust the shared Stripe API key's own limit).
  await checkRateLimit(db, `purchase-finalize:${clientIp(request)}`, PURCHASE_FINALIZE_RATE_LIMIT_MAX);

  if (!stripeConfigured(env)) {
    // #4458: this is the finalize step, so a card may already have been charged; the buyer's copy (src/errorCopy.js)
    // says neither "not charged" nor "try again later", and points at My purchases.
    throw new HttpError('Stripe payments are not configured on this server yet.', 503, { code: ERROR_CODES.PAYMENTS_UNAVAILABLE });
  }
  // #4459: if the payment cannot be looked up, the card may or may not have been charged; the buyer is told to check
  // My purchases (the payment webhook records a charge that succeeded) instead of reading the provider's sentence.
  const paymentIntent = await stripeRequest(env, 'GET', `payment_intents/${encodeURIComponent(paymentIntentId)}`)
    .catch((err) => {
      if (err instanceof HttpError && !err.code) {
        console.error('payment lookup failed', err.message);
        throw new HttpError('Could not confirm the payment.', err.status, { code: ERROR_CODES.PAYMENT_UNCONFIRMED });
      }
      throw err;
    });
  // #5140: a bank payment is `processing` for up to four business days, and that is how it is meant to go, not a failure to
  // report. It is recorded as on its way (My purchases lists it) and the answer says so; the order itself is made when
  // Stripe reports the payment succeeded (the payment_intent.succeeded webhook, or a later call here). The webhook for
  // `processing` writes the same row, so a failure to write it here is logged and not shown to someone who has just paid.
  if (paymentIntent.status === 'processing' && isBankPaymentIntent(paymentIntent)) {
    await recordBankPaymentStatus(db, paymentIntent, 'processing')
      .catch((err) => console.error('bank payment not recorded as on its way', paymentIntentId, err));
    // #5141: `usableNow` when an avatar or animation in it is already the buyer's to use, so the sheet can say so.
    const usableNow = await hasOpenEarlyUse(db, paymentIntentId).catch(() => false);
    return json({ processing: true, bankPayment: { amountCents: paymentIntent.amount, usableNow } }, 202);
  }
  if (paymentIntent.status !== 'succeeded') {
    // #4289: a buyer reads the player copy (src/errorCopy.js), which says whether the card was charged; the Stripe
    // status stays in this log sentence. `processing` is the one state where money may be in flight.
    throw new HttpError(
      `Payment has not completed yet (status: ${paymentIntent.status}).`,
      400,
      { code: paymentIntent.status === 'processing' ? ERROR_CODES.PAYMENT_PROCESSING : ERROR_CODES.PAYMENT_INCOMPLETE },
    );
  }
  // The buyer is waiting on this answer: their order is theirs to see once it is recorded, whatever happened to a seller's
  // Transfer afterwards (see finalizeBasketPaymentIntent).
  return finalizeSucceededPaymentIntent(env, paymentIntent, { answeringBuyer: true });
}

// #782: the one finalize core shared by the client's POST
// /api/purchases/finalize and the payment_intent.succeeded webhook
// (worker/lib/stripe.js), so a charge that succeeded is recorded even when
// the buyer's finalize call never lands. Safe to run concurrently from both
// (and from webhook redeliveries): purchases.payment_intent_id is UNIQUE
// (migration 0069) and every effect (credit, earnings, owned avatar, stock)
// rides in the same atomic batch as the purchase INSERT, so a loser rolls
// back whole and simply returns the winner's row -- one purchase, one
// commission effect. Per the owner's decision on #782, whichever arrives
// first wins and the other is a no-op; an unavailable item takes the same
// #472 orphan-row path as a client finalize (no new refund policy).
export async function finalizeSucceededPaymentIntent(env, paymentIntent, { answeringBuyer = false } = {}) {
  const db = env.DB;
  const paymentIntentId = paymentIntent.id;
  // #4614: a basket is one charge for many purchases; it has its own finalize (worker/lib/basket-checkout.js), which is
  // idempotent per line, so a redelivery or a second caller simply completes what is missing.
  const response = paymentIntent.metadata?.basketOrderId
    ? await finalizeBasketPaymentIntent(env, paymentIntent, { answeringBuyer })
    : await finalizeOneProductPaymentIntent(env, paymentIntent);
  // #5140: the order exists now, so a bank payment that was on its way is marked as arrived and its buyer told (once: only
  // the call that moves the row tells them). My purchases leaves out a waiting row whose order exists, so a failure here
  // cannot show a paid order as still waiting; it is logged and the order stands.
  if (isBankPaymentIntent(paymentIntent)) {
    // #5141: one product whose order was refunded the moment it was written (its seller was stopped while the payment was on
    // its way) has had its buyer told exactly that; "arrived and your order is placed" would then be untrue.
    const refundedOnArrival = !paymentIntent.metadata?.basketOrderId
      && !!(await db.prepare('SELECT 1 AS found FROM purchases WHERE payment_intent_id = ? AND refunded_at IS NOT NULL').bind(paymentIntentId).first().catch(() => null));
    await recordBankPaymentStatus(db, paymentIntent, 'succeeded', 0, { quiet: refundedOnArrival })
      .catch((err) => console.error('bank payment not recorded as arrived', paymentIntentId, err));
  }
  return response;
}

async function finalizeOneProductPaymentIntent(env, paymentIntent) {
  const db = env.DB;
  const paymentIntentId = paymentIntent.id;
  const existingRow = await db.prepare('SELECT * FROM purchases WHERE payment_intent_id = ? AND basket_order_id IS NULL').bind(paymentIntentId).first();
  if (existingRow) {
    // #5187: a redelivery repairs a stamp a first finalize missed (idempotent: only a purchase still without a code).
    await stampOrderCode(db, paymentIntent).catch((e) => console.error('order code not stored', paymentIntentId, e));
    return json({ purchase: purchaseFromRow(existingRow) });
  }
  try {
    const written = await writeFinalizedPurchase(env, paymentIntent);
    await stampOrderCode(db, paymentIntent).catch((e) => console.error('order code not stored', paymentIntentId, e)); // #5187
    // #5141: a bank payment was on its way for days; if its seller was stopped in that time the sale is not completed and the
    // buyer is refunded whole (worker/lib/bank-seller-stopped.js). Only here, right after the order is first written, never
    // on a later delivery. A refund Stripe will not make leaves the order standing, as it stood before this existed.
    // (Second read of #5466: the order writers leave a bank order's receipt to this block by the order's own
    // `payment_method`, so the order as written decides here too, beside what the payment says of itself; the two can then
    // never disagree in a way that sends no receipt.)
    const writtenAsBank = (await written.clone().json().catch(() => null))?.purchase?.paymentMethod === 'bank';
    if (writtenAsBank || isBankPaymentIntent(paymentIntent)) {
      const refunded = await refundBankOrderIfSellerStopped(env, paymentIntentId)
        .catch((e) => { console.error('bank payment arrived for a stopped seller and could not be refunded; a person must look', paymentIntentId, e); return false; });
      // #5142: a bank order's receipt waits for that check (the order writers do not send it), so a buyer refunded the moment
      // the money arrived is told of the refund and is not first sent "Total paid". An order that stands, including one whose
      // refund Stripe would not make, gets its receipt here: once, since only the call that wrote the order reaches this.
      if (!refunded) {
        const row = await db.prepare('SELECT * FROM purchases WHERE payment_intent_id = ? AND basket_order_id IS NULL').bind(paymentIntentId).first();
        // Only an order the writers left to this block: a card order's receipt has already gone.
        if (row?.payment_method === 'bank') await sendSingleReceipt(env, row).catch((error) => console.error('purchase: receipt email failed', row.purchase_id, error));
      }
    }
    return written;
  } catch (error) {
    // Lost the race to a concurrent finalize/webhook: its row is the answer.
    const winner = await db.prepare('SELECT * FROM purchases WHERE payment_intent_id = ? AND basket_order_id IS NULL').bind(paymentIntentId).first();
    if (winner) {
      await stampOrderCode(db, paymentIntent).catch((e) => console.error('order code not stored', paymentIntentId, e)); // #5187
      return json({ purchase: purchaseFromRow(winner) });
    }
    throw error;
  }
}

async function writeFinalizedPurchase(env, paymentIntent) {
  const db = env.DB;
  const paymentIntentId = paymentIntent.id;
  const meta = paymentIntent.metadata || {};
  const instance = await db.prepare('SELECT * FROM placed_instances WHERE instance_id = ?').bind(meta.instanceId).first();
  const template = await db.prepare('SELECT * FROM catalog_templates WHERE template_id = ?').bind(meta.templateId).first();

  const amounts = {
    quantity: Number(meta.quantity) || 1,
    buyerLabel: meta.buyerLabel || null,
    unitPriceCents: Number(meta.unitPriceCents),
    totalCents: Number(meta.totalCents),
    commissionCents: Number(meta.commissionCents),
    builderShareCents: Number(meta.builderShareCents),
    // #5248: absent on a payment started before the exact share existed; that sale keeps the whole-cent share it was quoted.
    builderShareUnits: /^\d+$/.test(meta.builderShareUnits || '') ? Number(meta.builderShareUnits) : null,
    platformShareCents: Number(meta.platformShareCents),
    // #5112: absent on a payment started before sales tax existed (and while the tax switch is off): no tax.
    taxCents: /^\d+$/.test(meta.taxCents || '') ? Number(meta.taxCents) : 0,
    taxRateBps: /^\d+$/.test(meta.taxRateBps || '') ? Number(meta.taxRateBps) : null,
    taxLocationCode: /^\d+$/.test(meta.taxLocationCode || '') ? Number(meta.taxLocationCode) : null,
    shippingCents: Number(meta.shippingCents) || 0, // #4812: locked in at checkout, absent on an older payment
    orderCode: meta.orderCode || null, // #5187: stored with the row so the receipt email can name it
    // #5272: a held sale's seller and share, so the order and the held ledger row are written in one batch (null on every other payment).
    heldSellerId: meta.held === 'true' && meta.sellerId ? meta.sellerId : null,
    heldShareCents: heldShareCentsFor(meta.totalCents, meta.commissionCents),
    ...paymentChoiceFromMetadata(meta), // #5139: absent on a payment made with the switch off: a card, nothing on top
  };
  const isDigitalGood = meta.isDigitalGood === 'true';
  const buyerBuilderId = meta.buyerBuilderId || null;
  // #888: same checkout-time-snapshot reasoning as isDigitalGood above —
  // whether this purchase grants an equippable avatar was already decided
  // and locked into the PaymentIntent's own metadata at checkout (see
  // createPurchaseCheckout's own comment), so it must be read from meta
  // here rather than left for writePurchaseRow to re-derive from a live
  // template.category that may have changed underneath this purchase by
  // the time finalize runs.
  const isAvatarCategory = meta.isAvatarCategory === 'true';
  // #1163: same checkout-time-locked reasoning as isAvatarCategory above,
  // for isAnimationCategory.
  const isAnimationCategory = meta.isAnimationCategory === 'true';
  const shippingAddressJson = meta.shippingAddress || null; // #4599
  const checkoutBuilderId = instance && template ? await resolveFinalizeBuilderId(db, meta) : null;

  if (instance && template && checkoutBuilderId) {
    // #1948: allowOversell=true -- real money has already moved by this
    // point (Stripe already confirmed `succeeded` above), and the arbitrary
    // wall-clock gap since checkout means other buyers may have exhausted
    // the remaining stock in the meantime. Rejecting here would strand a
    // real charge with no purchase record at all, the same risk #472's own
    // writeOrphanedPurchaseRow fallback (just below) already exists to
    // avoid -- so this floors remaining stock at zero and still completes
    // the purchase, rather than the simulated path's reject-outright
    // behavior.
    //
    // #2985 (1/5 of #2305): deliberately does NOT re-check the seller's
    // suspension state here, even though handleInstancePurchase above does
    // at checkout-creation time. By the time Stripe reports this
    // PaymentIntent `succeeded` (checked above, before this branch is ever
    // reached), the buyer has already been charged AND
    // transfer_data.destination has already paid the seller's connected
    // account — both happen automatically as part of the PaymentIntent
    // confirming, driven by the buyer's browser talking to Stripe directly
    // (stripe.confirmCardPayment), with no request of ours in that path to
    // gate. Suspending an account doesn't pause its Stripe Connect transfer
    // capability either (confirmed: handleSuspendAccount touches nothing
    // Stripe-related) — so even detecting "the seller is suspended NOW"
    // here can't undo a transfer that already landed, and rejecting the
    // write would strand that real charge with zero record of it, exactly
    // the #472/#1948 problem just above. The only point that can actually
    // prevent a suspended seller's sale is before checkout creates the
    // PaymentIntent at all (handleInstancePurchase) — closing the
    // remaining narrow race (suspension landing in the brief window
    // between checkout-creation and the buyer's own Stripe confirmation)
    // would need either pausing the seller's Stripe transfer capability at
    // the moment of suspension, or a refund/reconciliation flow — both
    // bigger, separate design decisions, not a mechanical finalize-time
    // check.
    return writePurchaseRow(env, instance, template, { owner_builder_id: checkoutBuilderId }, amounts, paymentIntentId, isDigitalGood, buyerBuilderId, isAvatarCategory, undefined, isAnimationCategory, true, shippingAddressJson);
  }

  // #472: the buyer has already been charged and the seller's connected
  // account has already received its transfer via Stripe's own
  // transfer_data — independent of anything in this app's DB — by the
  // time this call runs. A concurrent delete of the instance/template, or
  // the landlet's claim being wiped by an auction resolving mid-payment,
  // used to throw a 409 here with the purchases row never written at
  // all: real money moved with zero record of it, and no way to even
  // find it again (the payment_intent_id idempotency check above has
  // nothing to match against). This always writes a row instead, using
  // only what's locked into the PaymentIntent's own metadata (no live
  // lookups needed for what's already a permanent historical receipt —
  // see purchases' own "not a live reference" design). Deliberately does
  // NOT decide what happens next for an orphaned sale like this
  // (auto-refund, manual review, ...) — that's a reconciliation-policy
  // call left for separate design/owner input; this only guarantees the
  // money is never unaccounted for.
  return writeOrphanedPurchaseRow(env, meta, amounts, paymentIntentId, isDigitalGood);
}

// #454: a real-money physical purchase gets an unguessable token (only its
// hash ever stored, same discipline as password_reset_tokens) so whoever
// holds the link — the buyer, handed it once in their own checkout's
// finalize response — can confirm delivery. There's no buyer account
// anywhere in this app to authenticate a "my orders" view against instead
// (see "Simulated purchases"). Digital goods and simulated (higgles)
// purchases skip this entirely: nothing physical to deliver, and a
// simulated purchase has no real Stripe balance to ever hold against.
async function buildDeliveryConfirmFields(env, paymentIntentId, isDigitalGood) {
  if (!paymentIntentId || isDigitalGood) return { tokenHash: null, deliveryConfirmUrl: null };
  const rawToken = generateToken();
  const tokenHash = await sha256Hex(rawToken);
  return { tokenHash, deliveryConfirmUrl: `${appBaseUrl(env)}/?confirmDelivery=${rawToken}` };
}

// #680: grants equippable avatar ownership at the same point a purchase
// itself is written, in the same db.batch — so ownership can never be
// recorded without the purchase behind it, or vice versa. INSERT OR
// IGNORE since re-buying (a second unit, or the same buyer purchasing
// again) grants nothing extra; ownership is boolean, not quantity-based —
// on that IGNORE path purchase_id deliberately stays whatever the first
// grant recorded, not this later purchase's id.
// #754: purchaseId (migrations/0085) is what lets handlePurchaseRefund
// find and revoke this exact grant later, without needing purchases to
// carry its own buyer-account column (see that migration's own comment on
// why this link lives here instead).
function ownedAvatarStatements(db, buyerBuilderId, templateId, purchaseId) {
  return [
    db.prepare(
      'INSERT OR IGNORE INTO owned_avatars (builder_id, template_id, purchase_id) VALUES (?, ?, ?)',
    ).bind(buyerBuilderId, templateId, purchaseId),
    // #1033: owned_avatars' own purchase_id column only ever records the
    // FIRST purchase of a given template (the INSERT OR IGNORE above is a
    // no-op for a second, independent purchase of the same template), so
    // handlePurchaseRefund's revocation lookup couldn't tell whether
    // another unrefunded purchase still backs the same ownership before
    // deleting it. This dedicated side table records every granting
    // purchase, not just the first, without retrofitting a buyer-identity
    // column onto the shared purchases table itself (deliberately avoided
    // twice already — see 0083_avatar_ownership.sql's own comment).
    db.prepare(
      'INSERT OR IGNORE INTO owned_avatar_purchases (purchase_id, builder_id, template_id) VALUES (?, ?, ?)',
    ).bind(purchaseId, buyerBuilderId, templateId),
  ];
}

// #1163 (sub-issue of #1161): same grant shape as ownedAvatarStatements
// just above, for a standalone "animation"-category purchase instead —
// owned_animations mirrors owned_avatars (migration 0106 includes the
// purchase_id link and the per-purchase owned_animation_purchases side
// table from the start, the same two owned_avatars only grew into after
// #754/#1033 found the gaps the hard way).
function ownedAnimationStatements(db, buyerBuilderId, templateId, purchaseId) {
  return [
    db.prepare(
      'INSERT OR IGNORE INTO owned_animations (builder_id, template_id, purchase_id) VALUES (?, ?, ?)',
    ).bind(buyerBuilderId, templateId, purchaseId),
    db.prepare(
      'INSERT OR IGNORE INTO owned_animation_purchases (purchase_id, builder_id, template_id) VALUES (?, ?, ?)',
    ).bind(purchaseId, buyerBuilderId, templateId),
  ];
}

// #5248: one row of the earnings ledger. `amountUnits` is the part of the earning under a cent (0 for everything that is not
// a sale's fraction), beside the whole cents it always carried.
function earningsEventStatement(db, { builderId, amountCents, amountUnits = 0, purchaseId }) {
  return db.prepare('INSERT INTO higgles_earnings_events (event_id, builder_id, amount_cents, purchase_id, amount_units) VALUES (?, ?, ?, ?, ?)')
    .bind(`earnings-${crypto.randomUUID()}`, builderId, amountCents, purchaseId, amountUnits);
}

// Exported so #2267's own regression test can call this directly, the same
// way writePurchaseRow and resolveFinalizeBuilderId already are -- the real
// checkout -> finalize flow only ever reaches this fallback via a live
// Stripe PaymentIntent lookup, which this test suite deliberately never
// configures.
export async function writeOrphanedPurchaseRow(env, meta, amounts, paymentIntentId, isDigitalGood, basket = null) {
  const db = env.DB;
  const { quantity, buyerLabel, unitPriceCents, totalCents, commissionCents, builderShareCents, platformShareCents } = amounts;
  // #5248: the exact share this sale carries; the part under a cent goes to the builder's carry, not through the cents paths below.
  const { shareUnits, fractionUnits, exactUnits } = saleShareParts(amounts);
  const purchaseId = `purchase-${crypto.randomUUID()}`;
  // builder_id is a real foreign key (unlike instance_id/template_id) —
  // the builder locked into this PaymentIntent's metadata at checkout
  // time may have since self-deleted, so it's only usable here if it
  // still resolves to a live row. NULL otherwise, the same state an
  // ordinary purchase already reaches when its builder self-deletes
  // *after* a normal purchase (migrations/0062) — nothing to credit.
  const builderStillExists = meta.builderId
    ? await db.prepare('SELECT 1 FROM builders WHERE builder_id = ?').bind(meta.builderId).first()
    : null;
  const builderId = builderStillExists ? meta.builderId : null;
  const sellerId = meta.sellerId || null;
  const { tokenHash, deliveryConfirmUrl } = await buildDeliveryConfirmFields(env, paymentIntentId, isDigitalGood);

  // #680/#1112: same existence check as the seller's builderId just above —
  // the buyer locked into this PaymentIntent's metadata may have since
  // self-deleted too, and owned_avatars.builder_id/purchases.buyer_builder_id
  // are both real foreign keys that would otherwise fail this whole batch
  // (losing the purchase record itself) rather than just silently skipping
  // the grant. Originally gated on isAvatarCategory alone (it only fed
  // ownedAvatarStatements below); #1112 also stores buyer_builder_id on
  // every purchase now, so this runs whenever meta.buyerBuilderId is
  // present at all.
  const isAvatarCategory = meta.isAvatarCategory === 'true';
  // #1163: same checkout-time-locked snapshot as isAvatarCategory above,
  // for a standalone-animation purchase instead.
  const isAnimationCategory = meta.isAnimationCategory === 'true';
  const buyerBuilderStillExists = meta.buyerBuilderId
    ? await db.prepare('SELECT 1 FROM builders WHERE builder_id = ?').bind(meta.buyerBuilderId).first()
    : null;

  // #1109: how much of this sale's commission the velocity cap lets
  // through right now. The established-builder cap (a flat per-sale
  // limit) is still just a pre-batch read -- no concurrency problem of
  // its own, see commissionCapPlanFor's own comment. The new-builder
  // cumulative cap's actual credit decision, by contrast, can no longer
  // be made here: #2879 found that doing so (a plain pre-read, used to
  // compute a number applied later in the batch below) was a TOCTOU race
  // letting concurrent sales from the same counterparty jointly exceed
  // NEW_BUILDER_FLAT_CAP_CENTS. commissionCreditClaimStatement makes and
  // applies that decision atomically instead, pushed into the batch
  // itself right after this sale's own purchase-row INSERT -- see that
  // function's own comment for why it has to run there rather than here.
  let creditNowCents = builderShareCents;
  let escrowCents = 0;
  let counterpartyKey = null;
  let newBuilderClaim = false;
  if (builderId && builderShareCents > 0) {
    counterpartyKey = counterpartyKeyFor(buyerBuilderStillExists ? meta.buyerBuilderId : null, buyerLabel);
    const capPlan = await commissionCapPlanFor(db, { builderId });
    if (capPlan.established) {
      creditNowCents = Math.min(builderShareCents, capPlan.capCents);
      escrowCents = builderShareCents - creditNowCents;
    } else {
      newBuilderClaim = true;
    }
  }

  const statements = [
    db.prepare(`
      INSERT INTO purchases
        (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_label, buyer_builder_id,
         unit_price_cents, quantity, total_cents, commission_cents, builder_share_cents, platform_share_cents,
         payment_intent_id, is_digital_good, delivery_confirm_token_hash, seller_user_id, buyer_user_id,
         product_name, product_kind, seller_name, shipping_address_json, basket_order_id, basket_line_no, shipping_cents, builder_share_units,
         tax_cents, tax_rate_bps, tax_location_code,
         payment_method, card_charge_cents, bank_discount_cents,
         seller_share_units, platform_share_units, product_description, product_specs_json)
      -- #835: the seller's account id, captured now so a later seller-profile
      -- delete can't erase this sale from the 1099-K aggregation.
      -- #3195: likewise the buyer's account id, so a buyer's purchase history
      -- survives their builder profile being deleted or reset.
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        (SELECT user_id FROM sellers WHERE seller_id = ?),
        (SELECT user_id FROM builders WHERE builder_id = ?),
        -- #3776: the order carries its own record of what was bought, so a
        -- later delete, rename or seller removal cannot change what it says.
        (SELECT name FROM catalog_templates WHERE template_id = ?),
        (SELECT category FROM catalog_templates WHERE template_id = ?),
        (SELECT label FROM sellers WHERE seller_id = ?),
        -- #4599: the address this order was bought for, its own copy.
        ?,
        -- #4614: the basket order and line this charge belonged to (NULL outside a basket).
        ?, ?,
        -- #4812: the part of total_cents that was shipping (included in it, for the seller's view only).
        ?,
        -- #5248: the builder's exact share (NULL for a payment quoted before it existed: whole cents, no fraction).
        ?,
        -- #5112: the sales tax charged on top of total_cents, its rate and the state's location code (0, NULL, NULL when none).
        ?, ?, ?,
        -- #5139: how it was paid, the card companies' charge on top of total_cents, and what a bank payment did not pay.
        ?, ?, ?,
        -- #5810: under the price model, the seller's and higglehaven's exact shares in units (NULL on every sale before it).
        ?, ?,
        -- #5258: the product's description and detail rows as they were when it was bought, the order's own copy (read in this same
        -- statement, from the template as it stands), so a later edit to the product changes nothing the order says.
        (SELECT json_extract(metadata_json, '$.description') FROM catalog_templates WHERE template_id = ?),
        (SELECT json_extract(metadata_json, '$.specs') FROM catalog_templates WHERE template_id = ?))
    `).bind(purchaseId, meta.instanceId, meta.templateId, builderId, sellerId, buyerLabel,
      buyerBuilderStillExists ? meta.buyerBuilderId : null,
      unitPriceCents, quantity, totalCents, commissionCents, builderShareCents, platformShareCents, paymentIntentId,
      isDigitalGood ? 1 : 0, tokenHash, sellerId, buyerBuilderStillExists ? meta.buyerBuilderId : null,
      meta.templateId, meta.templateId, sellerId, meta.shippingAddress || null,
      basket?.basketOrderId ?? null, basket?.lineNo ?? null, amounts.shippingCents ?? 0, shareUnits,
      amounts.taxCents ?? 0, amounts.taxRateBps ?? null, amounts.taxLocationCode ?? null,
      ...paymentChoiceBinds(amounts), ...exactShareBinds(amounts), meta.templateId, meta.templateId),
  ];
  // #2879: must come right after the purchase-row INSERT above, and in
  // the same batch -- commissionCreditClaimStatement's own live subquery
  // relies on this sale's own row already existing (so it can exclude
  // it) by the time this statement runs.
  // #5912: every change to the builder's balance from here to the close below is named as this sale in the higgle history.
  const saleLedgerNote = builderId ? ledgerNote(db, builderId, { kind: 'sale', purchaseId }) : null;
  if (saleLedgerNote) statements.push(saleLedgerNote.open);
  let claimIndex = -1;
  if (newBuilderClaim) {
    claimIndex = statements.length;
    statements.push(commissionCreditClaimStatement(db, { purchaseId, builderId, counterpartyKey, builderShareCents }));
  } else if (builderId && creditNowCents > 0) {
    // #2439: a free listing (price_cents 0, reachable since
    // computePurchaseAmounts only rejects a null price, not a zero one)
    // produces builderShareCents === 0 — crediting that is a no-op, but
    // higgles_earnings_events.amount_cents has its own CHECK (amount_cents
    // > 0) (migration 0093), so unconditionally inserting a zero-amount row
    // turned what should be a clean $0 sale into an uncaught "CHECK
    // constraint failed", surfacing as a generic 400 via databaseHttpError.
    // #1109: creditNowCents (not builderShareCents) is what's actually
    // credited immediately -- the cap computed above may have deferred
    // part of it into escrowCents, pushed as a commission_holds row below
    // instead.
    statements.push(
      db.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents + ? WHERE builder_id = ?')
        .bind(creditNowCents, builderId),
      earningsEventStatement(db, { builderId, amountCents: creditNowCents, amountUnits: fractionUnits, purchaseId }),
    );
  } else if (builderId && fractionUnits > 0) {
    // #5248: a sale whose whole-cent part is nothing now (a small sale, or all of it escrowed) still earned its fraction:
    // the ledger row carries it alone.
    statements.push(earningsEventStatement(db, { builderId, amountCents: 0, amountUnits: fractionUnits, purchaseId }));
  }
  // #5248: the part under a cent is credited to the builder's carry in this same batch. It is never escrowed (it is under
  // one cent per sale, and a refund takes it back); a builder who is gone simply has no row for it to change.
  if (builderId && fractionUnits > 0) {
    statements.push(creditFractionStatement(db, builderId, fractionUnits));
  }
  if (saleLedgerNote) statements.push(saleLedgerNote.close);
  if (!newBuilderClaim && builderId && escrowCents > 0) {
    statements.push(commissionHoldInsertStatement(db, { purchaseId, builderId, amountCents: escrowCents }));
  }
  if (isAvatarCategory && buyerBuilderStillExists) {
    statements.push(...ownedAvatarStatements(db, meta.buyerBuilderId, meta.templateId, purchaseId));
  }
  if (isAnimationCategory && buyerBuilderStillExists) {
    statements.push(...ownedAnimationStatements(db, meta.buyerBuilderId, meta.templateId, purchaseId));
  }
  // #5272: a held sale's share is owed to the seller until payout set-up completes; recorded in the batch with the order it belongs to.
  if (amounts.heldSellerId) statements.push(heldShareStatement(db, { purchaseId, sellerId: amounts.heldSellerId, amountCents: amounts.heldShareCents }));
  // #5810: the seller's cents for a cart line are decided here, in the batch that writes its order row (worker/lib/seller-carry.js).
  if (takesSellerCarry(amounts, basket) && sellerId) statements.push(...sellerCarryStatements(db, { purchaseId, sellerId, shareUnits: amounts.sellerShareUnits, held: !!amounts.heldSellerId }));
  const batchResults = await db.batch(statements);
  if (claimIndex >= 0) {
    // #2879: 0 rows back means the builder self-deleted in the window
    // between builderStillExists above and this statement actually
    // running -- the same already-accepted race #1122's own notification
    // comment describes for this exact function, just reached here
    // instead. Nothing to credit or escrow for a builder who's gone.
    const claimedRow = batchResults[claimIndex].results[0];
    creditNowCents = claimedRow ? claimedRow.credited_cents : 0;
    escrowCents = claimedRow ? builderShareCents - creditNowCents : 0;
    const followUp = [];
    // #5248: the sale's fraction rides on the same ledger row (alone when no whole cent was credited now). Only when the
    // builder was still there for the claim: with the row gone the carry statement above changed nothing either.
    if (claimedRow && (creditNowCents > 0 || fractionUnits > 0)) {
      followUp.push(earningsEventStatement(db, { builderId, amountCents: creditNowCents, amountUnits: fractionUnits, purchaseId }));
    }
    if (escrowCents > 0) {
      followUp.push(commissionHoldInsertStatement(db, { purchaseId, builderId, amountCents: escrowCents }));
    }
    if (followUp.length > 0) {
      await db.batch(followUp);
    }
  }
  // #2267: writePurchaseRow's own self-dealing check (below) never ran on
  // this fallback path, even though every value it needs is already in
  // scope here -- same "after commit, not inside the batch" placement as
  // the notification just below, since this is a soft signal to record,
  // not something that should roll back the purchase row itself.
  await flagSelfDealingIfMatched(db, purchaseId, buyerBuilderStillExists ? meta.buyerBuilderId : null, sellerId);
  // #1122: fired after the batch above commits, not inside it — builderId's
  // existence was already checked earlier in this function, but a self-
  // delete in the window between that check and this point would otherwise
  // roll back the purchase row itself (a real-money receipt) along with it,
  // just to avoid a notification that was never more than best-effort.
  if (builderId) {
    // #1109: a builder should see when part of a sale's commission is
    // sitting in escrow rather than quietly crediting less than the
    // notification claims -- same wording addition as writePurchaseRow's
    // own identical notification below.
    const escrowNote = escrowCents > 0 ? ` (${formatCents(escrowCents)} held for ${COMMISSION_HOLD_DURATION_DAYS} days per standard review policy)` : '';
    await fireNotification(db, builderId,
      `A sale went through just as its listing was being changed (${formatCents(totalCents + wholeCentsOrZero(amounts?.cardChargeCents))} total) — you earned ${formatCentsExact(exactUnits, SHARE_UNITS_PER_CENT)} in higgles.${escrowNote}`, null, 'orders'); // #4498
  }
  // #4980: the seller's own notice that a physical order is waiting to ship (not for a digital good).
  if (!isDigitalGood) await notifySellerOfNewOrder(db, { purchaseId, sellerId, quantity, hostBuilderId: builderId, skipIfSellerStopped: !!basket || amounts?.paymentMethod === 'bank' }); // #5141: one product paid by bank is refunded for a stopped seller too

  let row = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  // #5187: the code the payment carried goes on the row before the receipt names it (finalize stamps again, harmlessly).
  if (paymentIntentId && !basket && isValidOrderCode(amounts.orderCode)) {
    await db.prepare('UPDATE purchases SET order_code = ? WHERE purchase_id = ? AND order_code IS NULL').bind(amounts.orderCode, purchaseId).run().catch(() => {});
    row = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  }
  // #4981: a basket sends its buyer one receipt; a single card purchase sends the same one, with one section. Real
  // charges only (a free or admin no-card purchase moved no money), never for a line of a basket (it has its own),
  // best-effort after the row committed so a mail failure never touches the purchase.
  // #5142: a bank order's receipt is sent by finalizeOneProductPaymentIntent, after it has checked the seller was not stopped.
  if (paymentIntentId && !basket && row.payment_method !== 'bank') {
    try { await sendSingleReceipt(env, row); } catch (error) { console.error('purchase: receipt email failed', purchaseId, error); }
  }
  return json({ purchase: purchaseFromRow(row), ...(deliveryConfirmUrl ? { deliveryConfirmUrl } : {}) }, 201);
}

async function sendSingleReceipt(env, row) {
  if (!row?.buyer_user_id) return;
  const buyer = await env.DB.prepare('SELECT email FROM users WHERE user_id = ?').bind(row.buyer_user_id).first();
  if (!buyer?.email) return;
  // #5142: the receipt says what was paid, as a cart's does (#5139). With the payment switch on `total_cents` is the price net
  // of the card companies' charge, so a card payment's line and total carry that charge (the price in the world), and any
  // sales tax is itemised and inside the total; a bank payment says it was one and what it did not cost. With no card
  // charge, no tax and a card payment (everything while the switches are off) the receipt is exactly as it was.
  const paidForLineCents = row.total_cents + (row.card_charge_cents || 0);
  const taxCents = row.tax_cents || 0;
  const sections = [{ sellerName: row.seller_name || 'the seller',
    lines: [{ name: row.product_name || 'a product', quantity: row.quantity, totalCents: paidForLineCents }] }];
  await sendEmail(env, { to: buyer.email, ...basketReceiptMessage(sections, paidForLineCents + taxCents, row.order_code, taxCents,
    { method: row.payment_method || 'card', bankDiscountCents: row.bank_discount_cents || 0 }) });
}

// Exported so #888's regression test can call this directly with an
// explicit isAvatarCategory, the same way other real-Stripe-path-only
// logic in this file (claimOrResumeBuilderRedemption, sellerPayoutIdempotencyKey)
// is exported for direct unit testing — the real createPurchaseCheckout ->
// handlePurchaseFinalize flow this function's isAvatarCategory parameter
// actually guards against is only reachable through a live Stripe call,
// which this test suite deliberately never configures (see
// worker/commerce.test.js's "Stripe is never configured in this test
// suite" comment).
//
// isAnimationCategory (#1163) is appended as a new trailing parameter,
// after idempotencyKey, rather than inserted alongside isAvatarCategory —
// this function's only two in-source callers that pass that far
// positionally (handleInstancePurchase, handlePurchaseFinalize) both
// needed updating regardless (see their own call sites), and appending
// at the end leaves every shorter positional call (every direct test in
// worker/avatar-ownership.test.js included) completely unaffected.
// #1903: compares an existing row (raw DB shape) against this request's own
// derived amounts and template, mirroring #1873's bundleContentMatches.
// instanceId/buyerBuilderId are deliberately excluded: they're already
// baked into the idempotency key's own namespace (see
// purchaseIdempotencyKey), so two rows reaching this comparison under the
// same key already share them.
function purchaseContentMatches(existingRow, templateId, amounts) {
  return existingRow.template_id === templateId
    && existingRow.quantity === amounts.quantity
    && existingRow.buyer_label === amounts.buyerLabel
    && existingRow.total_cents === amounts.totalCents;
}

export async function writePurchaseRow(env, instance, template, landlet, amounts, paymentIntentId = null, isDigitalGood = false, buyerBuilderId = null, isAvatarCategory = template.category === 'avatar', idempotencyKey = null, isAnimationCategory = template.category === 'animation', allowOversell = false, shippingAddressJson = null, basket = null) {
  const db = env.DB;
  const { quantity, buyerLabel, unitPriceCents, totalCents, commissionCents, builderShareCents, platformShareCents } = amounts;
  // #5248: the exact share this sale carries; the part under a cent goes to the builder's carry, not through the cents paths below.
  const { shareUnits, fractionUnits, exactUnits } = saleShareParts(amounts);
  // #877: a retry (network blip, double-tap) after this exact write already
  // landed once finds it here instead of crediting the builder twice —
  // mirrors handlePurchaseFinalize's own idempotency check, just keyed off
  // purchase_id itself (reused as the dedup key, with its own PRIMARY KEY
  // as the backstop against a genuinely concurrent double-submit) rather
  // than a separate payment_intent_id UNIQUE index, since this simulated
  // path has no Stripe-issued id to dedupe against. idempotencyKey is only
  // ever undefined/null here for a malformed or missing client key
  // (purchaseIdempotencyKey's own "degrades to no protection" behavior).
  //
  // #1903: unlike handlePurchaseFinalize's own dedup (keyed off Stripe's
  // payment_intent_id, which is minted once per checkout session and can
  // never legitimately disagree with itself on a retry), this simulated
  // path's key is client-minted and cached in localStorage for up to 30
  // minutes (see PURCHASE_IDEMPOTENCY_TTL_MS) -- a resubmit of the same key
  // after a lost response can carry a genuinely different quantity. Only
  // honor the dedup hit when the content actually matches; on a mismatch
  // this is a new attempt, so mint a fresh id rather than reusing the
  // idempotency-derived one, which the stale row already occupies.
  let purchaseId = idempotencyKey || `purchase-${crypto.randomUUID()}`;
  if (idempotencyKey) {
    const existing = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(idempotencyKey).first();
    if (existing) {
      if (purchaseContentMatches(existing, template.template_id, amounts)) return json({ purchase: purchaseFromRow(existing) });
      purchaseId = `purchase-${crypto.randomUUID()}`;
    }
  }
  // #1948: a plain, un-guarded UPDATE here would race two near-simultaneous
  // buyers of the last unit -- folding the guard into the UPDATE's own WHERE
  // clause (the same claim-before-act idiom this file already uses for
  // higgles-balance debits elsewhere) makes the check-then-decrement atomic
  // instead. Placed after the idempotency dedup-hit return above, not
  // before: a retry that finds its own already-written row returns before
  // ever reaching here, so a retry of the same purchase can never
  // double-decrement.
  let justSoldOut = false;
  // #782: the oversell (real-money) path decrements inside the purchase
  // batch below, floored at zero, so a finalize that loses the
  // payment_intent_id UNIQUE race rolls the decrement back with everything
  // else instead of double-decrementing stock.
  const stockInBatch = template.stock_quantity != null && allowOversell;
  if (template.stock_quantity != null && !stockInBatch) {
    const decremented = await db.prepare(`
      UPDATE catalog_templates SET stock_quantity = stock_quantity - ?
      WHERE template_id = ? AND stock_quantity >= ?
    `).bind(quantity, template.template_id, quantity).run();
    if (decremented.meta.changes === 0) {
      if (!allowOversell) {
        throw new HttpError('This product is sold out', 400, { code: ERROR_CODES.SOLD_OUT });
      }
      // #1948: real money has already moved by the time
      // handlePurchaseFinalize calls this with allowOversell=true (an
      // arbitrary wall-clock gap sits between checkout and finalize, during
      // which other buyers can exhaust the remaining stock) -- same
      // "the purchase must still be recorded" reasoning as
      // writeOrphanedPurchaseRow's own fallback. Floor remaining stock at
      // zero (never negative) rather than reject outright, and still let
      // the sold-out sweep below fire.
      await db.prepare('UPDATE catalog_templates SET stock_quantity = 0 WHERE template_id = ? AND stock_quantity > 0')
        .bind(template.template_id).run();
    }
    const after = await db.prepare('SELECT stock_quantity FROM catalog_templates WHERE template_id = ?').bind(template.template_id).first();
    justSoldOut = after.stock_quantity === 0;
  }
  // #1717: landlet.owner_builder_id was read by the caller before several
  // more awaited round-trips ran (the seller/Stripe lookup, this function's
  // own idempotency check) — the same staleness risk buyerBuilderId already
  // guards against just below, but this id never got the same re-check.
  // purchases.builder_id is a real FK (ON DELETE SET NULL only governs a
  // *later* delete of a row that existed at insert time, not an insert
  // against an id that was already gone), so an owner self-delete in this
  // window used to fail the INSERT's own FK and roll back the whole batch —
  // losing the purchase record itself, not just the credit. Same
  // builderStillExists-gated shape as writeOrphanedPurchaseRow's own.
  const builderStillExists = landlet.owner_builder_id
    ? await db.prepare('SELECT 1 FROM builders WHERE builder_id = ?').bind(landlet.owner_builder_id).first()
    : null;
  const builderId = builderStillExists ? landlet.owner_builder_id : null;
  const { tokenHash, deliveryConfirmUrl } = await buildDeliveryConfirmFields(env, paymentIntentId, isDigitalGood);
  // #680/#1112: same defensive existence check as writeOrphanedPurchaseRow's
  // own (buyerBuilderId can arrive here from Stripe metadata set at checkout
  // time, same staleness risk as that path — the simulated caller's own
  // buyerBuilderId is always fresh, but this guards both the same way).
  // Originally gated on isAvatarCategory alone (it only fed
  // ownedAvatarStatements below); #1112 also stores buyer_builder_id on
  // every purchase now, so this runs whenever buyerBuilderId is present at
  // all, not just for avatar-category purchases — a stale id must never
  // reach the INSERT below, since purchases.buyer_builder_id is a real FK
  // (ON DELETE SET NULL only governs a *later* delete of a row that existed
  // at insert time, not an insert against an id that was already gone).
  const buyerBuilderStillExists = buyerBuilderId
    ? await db.prepare('SELECT 1 FROM builders WHERE builder_id = ?').bind(buyerBuilderId).first()
    : null;

  // #1109: same cap lookup as writeOrphanedPurchaseRow's own identical
  // block -- see that one's comment for the full reasoning, and #2879's
  // comment there for why the new-builder cumulative path's actual credit
  // decision moved into commissionCreditClaimStatement (pushed into the
  // batch below) instead of being read here.
  let creditNowCents = builderShareCents;
  let escrowCents = 0;
  let counterpartyKey = null;
  let newBuilderClaim = false;
  if (builderId && builderShareCents > 0) {
    counterpartyKey = counterpartyKeyFor(buyerBuilderStillExists ? buyerBuilderId : null, buyerLabel);
    const capPlan = await commissionCapPlanFor(db, { builderId });
    if (capPlan.established) {
      creditNowCents = Math.min(builderShareCents, capPlan.capCents);
      escrowCents = builderShareCents - creditNowCents;
    } else {
      newBuilderClaim = true;
    }
  }

  const statements = [
    db.prepare(`
      INSERT INTO purchases
        (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_label, buyer_builder_id,
         unit_price_cents, quantity, total_cents, commission_cents, builder_share_cents, platform_share_cents,
         payment_intent_id, is_digital_good, delivery_confirm_token_hash, seller_user_id, buyer_user_id,
         product_name, product_kind, seller_name, shipping_address_json, basket_order_id, basket_line_no, shipping_cents, builder_share_units,
         tax_cents, tax_rate_bps, tax_location_code,
         payment_method, card_charge_cents, bank_discount_cents,
         seller_share_units, platform_share_units, tab_id, product_description, product_specs_json)
      -- #835: the seller's account id, captured now so a later seller-profile
      -- delete can't erase this sale from the 1099-K aggregation.
      -- #3195: likewise the buyer's account id, so a buyer's purchase history
      -- survives their builder profile being deleted or reset.
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        (SELECT user_id FROM sellers WHERE seller_id = ?),
        (SELECT user_id FROM builders WHERE builder_id = ?),
        -- #3776: the order carries its own record of what was bought, so a
        -- later delete, rename or seller removal cannot change what it says.
        (SELECT name FROM catalog_templates WHERE template_id = ?),
        (SELECT category FROM catalog_templates WHERE template_id = ?),
        (SELECT label FROM sellers WHERE seller_id = ?),
        -- #4599: the address this order was bought for, its own copy.
        ?,
        -- #4614: the basket order and line this purchase came from (NULL outside a basket).
        ?, ?,
        -- #4812: the part of total_cents that was shipping (included in it, for the seller's view only).
        ?,
        -- #5248: the builder's exact share (NULL for a payment quoted before it existed: whole cents, no fraction).
        ?,
        -- #5112: the sales tax charged on top of total_cents, its rate and the state's location code (0, NULL, NULL when none).
        ?, ?, ?,
        -- #5139: how it was paid, the card companies' charge on top of total_cents, and what a bank payment did not pay.
        ?, ?, ?,
        -- #5810: under the price model, the seller's and higglehaven's exact shares in units (NULL on every sale before it).
        ?, ?,
        -- #5814: the tab a fronted order was sold on (NULL on every other order), written with the row so the order is never read as
        -- one that took no payment for another reason.
        ?,
        -- #5258: the product's description and detail rows as they were when it was bought (see the other INSERT above).
        (SELECT json_extract(metadata_json, '$.description') FROM catalog_templates WHERE template_id = ?),
        (SELECT json_extract(metadata_json, '$.specs') FROM catalog_templates WHERE template_id = ?))
    `).bind(purchaseId, instance.instance_id, template.template_id, builderId, template.seller_id, buyerLabel,
      buyerBuilderStillExists ? buyerBuilderId : null,
      unitPriceCents, quantity, totalCents, commissionCents, builderShareCents, platformShareCents, paymentIntentId,
      isDigitalGood ? 1 : 0, tokenHash, template.seller_id, buyerBuilderStillExists ? buyerBuilderId : null,
      template.template_id, template.template_id, template.seller_id, shippingAddressJson,
      basket?.basketOrderId ?? null, basket?.lineNo ?? null, amounts.shippingCents ?? 0, shareUnits,
      amounts.taxCents ?? 0, amounts.taxRateBps ?? null, amounts.taxLocationCode ?? null,
      ...paymentChoiceBinds(amounts), ...exactShareBinds(amounts), basket?.tabId ?? null, template.template_id, template.template_id),
  ];
  // #2879: must come right after the purchase-row INSERT above, and in
  // the same batch -- see writeOrphanedPurchaseRow's own identical block
  // for why.
  // #5912: every change to the builder's balance from here to the close below is named as this sale in the higgle history.
  const saleLedgerNote = builderId ? ledgerNote(db, builderId, { kind: 'sale', purchaseId }) : null;
  if (saleLedgerNote) statements.push(saleLedgerNote.open);
  let claimIndex = -1;
  if (newBuilderClaim) {
    claimIndex = statements.length;
    statements.push(commissionCreditClaimStatement(db, { purchaseId, builderId, counterpartyKey, builderShareCents }));
  } else if (builderId && creditNowCents > 0) {
    // #2439: same zero-commission guard as handlePurchaseFinalize's own
    // identical block above — a free listing (price_cents 0) makes
    // builderShareCents 0, and crediting that is a no-op, but
    // higgles_earnings_events.amount_cents' own CHECK (amount_cents > 0)
    // (migration 0093) turned an unconditional insert of that zero-amount
    // row into an uncaught "CHECK constraint failed" on an otherwise-clean
    // $0 purchase.
    // #1109: creditNowCents, not builderShareCents, is what's actually
    // credited immediately -- see writeOrphanedPurchaseRow's own identical
    // block for why.
    statements.push(
      db.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents + ? WHERE builder_id = ?')
        .bind(creditNowCents, builderId),
      earningsEventStatement(db, { builderId, amountCents: creditNowCents, amountUnits: fractionUnits, purchaseId }),
    );
  } else if (builderId && fractionUnits > 0) {
    // #5248: a sale whose whole-cent part is nothing now (a small sale, or all of it escrowed) still earned its fraction:
    // the ledger row carries it alone.
    statements.push(earningsEventStatement(db, { builderId, amountCents: 0, amountUnits: fractionUnits, purchaseId }));
  }
  // #5248: the part under a cent is credited to the builder's carry in this same batch. It is never escrowed (it is under
  // one cent per sale, and a refund takes it back); a builder who is gone simply has no row for it to change.
  if (builderId && fractionUnits > 0) {
    statements.push(creditFractionStatement(db, builderId, fractionUnits));
  }
  if (saleLedgerNote) statements.push(saleLedgerNote.close);
  if (!newBuilderClaim && builderId && escrowCents > 0) {
    statements.push(commissionHoldInsertStatement(db, { purchaseId, builderId, amountCents: escrowCents }));
  }
  if (isAvatarCategory && buyerBuilderStillExists) {
    statements.push(...ownedAvatarStatements(db, buyerBuilderId, template.template_id, purchaseId));
  }
  if (isAnimationCategory && buyerBuilderStillExists) {
    statements.push(...ownedAnimationStatements(db, buyerBuilderId, template.template_id, purchaseId));
  }
  if (stockInBatch) {
    // #5141: a bank payment took its quantity out of stock when it was first on its way (worker/lib/bank-payments.js), so
    // the order consumes that hold and takes from stock only what the hold did not cover. With no hold (every card payment)
    // this is the plain "take `quantity`, floored at zero" it always was.
    statements.push(...consumeStockStatements(db, { paymentIntentId, templateId: template.template_id, quantity }));
  }
  // #5272: a held sale's share is owed to the seller until payout set-up completes; recorded in the batch with the order it belongs to.
  if (amounts.heldSellerId) statements.push(heldShareStatement(db, { purchaseId, sellerId: amounts.heldSellerId, amountCents: amounts.heldShareCents }));
  // #5810: the seller's cents for a cart line are decided here, in the batch that writes its order row (worker/lib/seller-carry.js).
  if (takesSellerCarry(amounts, basket) && template.seller_id) statements.push(...sellerCarryStatements(db, { purchaseId, sellerId: template.seller_id, shareUnits: amounts.sellerShareUnits, held: !!amounts.heldSellerId }));
  const batchResults = await db.batch(statements);
  if (stockInBatch) {
    const after = await db.prepare('SELECT stock_quantity FROM catalog_templates WHERE template_id = ?').bind(template.template_id).first();
    justSoldOut = after.stock_quantity === 0;
  }
  if (claimIndex >= 0) {
    // #2879: same self-delete-in-the-gap handling as writeOrphanedPurchaseRow's
    // own identical block -- see that one's comment for why.
    const claimedRow = batchResults[claimIndex].results[0];
    creditNowCents = claimedRow ? claimedRow.credited_cents : 0;
    escrowCents = claimedRow ? builderShareCents - creditNowCents : 0;
    const followUp = [];
    // #5248: the sale's fraction rides on the same ledger row (alone when no whole cent was credited now). Only when the
    // builder was still there for the claim: with the row gone the carry statement above changed nothing either.
    if (claimedRow && (creditNowCents > 0 || fractionUnits > 0)) {
      followUp.push(earningsEventStatement(db, { builderId, amountCents: creditNowCents, amountUnits: fractionUnits, purchaseId }));
    }
    if (escrowCents > 0) {
      followUp.push(commissionHoldInsertStatement(db, { purchaseId, builderId, amountCents: escrowCents }));
    }
    if (followUp.length > 0) {
      await db.batch(followUp);
    }
  }
  // #1122: fired after the batch above commits, not inside it — a landlet
  // owner who self-deletes between this function reading builderId and the
  // INSERT running would otherwise fail the notification's own FK and roll
  // back the purchase row (a real-money receipt) along with it.
  if (builderId) {
    // #1109: same escrow note as writeOrphanedPurchaseRow's own identical
    // notification above.
    const escrowNote = escrowCents > 0 ? ` (${formatCents(escrowCents)} held for ${COMMISSION_HOLD_DURATION_DAYS} days per standard review policy)` : '';
    await fireNotification(db, builderId,
      `"${template.name}" sold (${quantity}x, ${formatCents(totalCents + wholeCentsOrZero(amounts?.cardChargeCents))} total) — you earned ${formatCentsExact(exactUnits, SHARE_UNITS_PER_CENT)} in higgles.${escrowNote}`, null, 'orders'); // #4498
  }
  // #4980: the seller's own notice that a physical order is waiting to ship (not for a digital good).
  if (!isDigitalGood) await notifySellerOfNewOrder(db, { purchaseId, sellerId: template.seller_id, quantity, hostBuilderId: builderId, skipIfSellerStopped: !!basket || amounts?.paymentMethod === 'bank' }); // #5141: one product paid by bank is refunded for a stopped seller too
  // #2019: soft self-dealing signal, never blocks or affects this purchase
  // itself -- a side effect after the real write already committed, same
  // "fired after the batch, not inside it" placement as the notification
  // just above, for the same reason (never risk rolling back a real
  // purchase record over a best-effort flag).
  await flagSelfDealingIfMatched(db, purchaseId, buyerBuilderId, template.seller_id);
  // #1948: after the purchase itself is safely committed and notified, not
  // before -- a self-delete race between the stock decrement above and this
  // sweep must never roll back or block the purchase record itself, the
  // same "fire outside the batch" reasoning as the seller-commission
  // notification just above.
  if (justSoldOut) {
    await sweepSoldOutTemplateInstances(env, db, template);
  }

  let row = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
  // #5142: the buyer's receipt for one product paid for with real money. #4987 added it to writeOrphanedPurchaseRow only, so
  // an ordinary one-product purchase never sent one (a cart sends its own). Once, here, when the order is first written (a
  // redelivery finds the row and never reaches this); never for a line of a cart, never for a purchase that moved no money;
  // best-effort after the row committed, so a mail failure never touches the purchase. The order's code goes on the row
  // first so the receipt can name it (finalize stamps again, harmlessly).
  if (paymentIntentId && !basket) {
    if (isValidOrderCode(amounts.orderCode)) {
      await db.prepare('UPDATE purchases SET order_code = ? WHERE purchase_id = ? AND order_code IS NULL').bind(amounts.orderCode, purchaseId).run().catch(() => {});
      row = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
    }
    // A bank order's receipt is sent by finalizeOneProductPaymentIntent, after it has checked the seller was not stopped.
    if (row.payment_method !== 'bank') {
      try { await sendSingleReceipt(env, row); } catch (error) { console.error('purchase: receipt email failed', purchaseId, error); }
    }
  }
  return json({ purchase: purchaseFromRow(row), ...(deliveryConfirmUrl ? { deliveryConfirmUrl } : {}) }, 201);
}

// #2019 (sub-issue of #1212, owner-settled shape 2026-10-13): the one
// signal from this sub-issue's original three-signal scope that this
// codebase can actually compare -- see migrations/0132's own comment for
// why shipping-address and Stripe-customer-ID matching aren't implemented
// here. Fails open (never flags, never throws) whenever either side's
// email can't be resolved at all -- a builder with no linked user_id
// (pre-login/dev-mode) or a seller never linked to a real account is not
// "cleared," it's simply "nothing to compare," same posture the rest of
// this file already takes toward a dangling/unlinked id.
async function flagSelfDealingIfMatched(db, purchaseId, buyerBuilderId, sellerId) {
  if (!buyerBuilderId || !sellerId) return;
  const buyer = await db.prepare(`
    SELECT users.email AS email FROM builders JOIN users ON users.user_id = builders.user_id
    WHERE builders.builder_id = ?
  `).bind(buyerBuilderId).first();
  const seller = await db.prepare(`
    SELECT users.email AS email FROM sellers JOIN users ON users.user_id = sellers.user_id
    WHERE sellers.seller_id = ?
  `).bind(sellerId).first();
  if (!buyer?.email || !seller?.email || buyer.email !== seller.email) return;
  await db.prepare(`
    INSERT INTO self_dealing_flags (flag_id, purchase_id, matched_signals) VALUES (?, ?, ?)
  `).bind(`self-dealing-flag-${crypto.randomUUID()}`, purchaseId, JSON.stringify(['email'])).run();
}


// #5141: this runs when an order is recorded and stock is at zero afterwards, never when a bank payment merely holds the last
// unit while it is on its way: it removes placed copies (or swaps in a backup), which must not happen for a payment that may
// still fail and whose own order needs the placed copy. A held last unit is refused to everyone else as sold out; when the
// payment arrives its order finds stock at zero and this runs then, exactly as for a card.
async function sweepSoldOutTemplateInstances(env, db, template) {
  const { results: affectedInstances } = await db.prepare(`
    SELECT pi.instance_id AS instanceId, pi.landlet_id AS landletId, pi.x_m AS xM, pi.y_m AS yM, pi.z_m AS zM,
           l.owner_builder_id AS builderId
    FROM placed_instances pi
    JOIN landlets l ON l.landlet_id = pi.landlet_id
    WHERE pi.template_id = ?
  `).bind(template.template_id).all();

  // #2170: one batched IN(...) lookup for every affected instance's backup
  // chain, instead of a separate query per instance inside the loop below --
  // this function blocks handlePurchaseFinalize's own request (awaited from
  // its purchase-commit path), so an O(n) sequential-round-trip sweep over a
  // popular/free template placed across many landlets risked real checkout
  // latency. Same batch-then-look-up-in-memory idiom this file already uses
  // elsewhere (e.g. getInstancesById, the builder-notification-preference
  // lookup a few lines below this function's own loop).
  const chainsByInstance = new Map();
  // #2283: chunked at D1_MAX_BOUND_PARAMETERS -- a popular/free template can
  // rack up well over 100 affected instances before selling out, and #2170's
  // own batched IN(...) lookup never accounted for D1's bound-parameter cap,
  // same bug class as #2038/#2204/#2216/#2233.
  for (let i = 0; i < affectedInstances.length; i += D1_MAX_BOUND_PARAMETERS) {
    const chunk = affectedInstances.slice(i, i + D1_MAX_BOUND_PARAMETERS);
    const instanceIds = chunk.map((instance) => instance.instanceId);
    const { results: chainEntries } = await db.prepare(`
      SELECT pib.instance_id AS instanceId, pib.backup_id AS backupId, pib.template_id AS templateId, ct.stock_quantity AS stockQuantity
      FROM placed_instance_backups pib
      JOIN catalog_templates ct ON ct.template_id = pib.template_id
      WHERE pib.instance_id IN (${instanceIds.map(() => '?').join(', ')})
      ORDER BY pib.instance_id, pib.position
    `).bind(...instanceIds).all();
    for (const entry of chainEntries) {
      if (!chainsByInstance.has(entry.instanceId)) chainsByInstance.set(entry.instanceId, []);
      chainsByInstance.get(entry.instanceId).push(entry);
    }
  }

  // #3050: a backup whose seller is suspended is not viable either --
  // activating it would put a removed product back on the builder's land
  // (suspension is a hard removal, #2986). Skipped like an out-of-stock one.
  const suspendedBackupTemplateIds = await suspendedSellerTemplateIds(
    db, [...chainsByInstance.values()].flat().map((entry) => entry.templateId),
  );

  const deletedCountByBuilder = new Map();
  for (const { instanceId, landletId, xM, yM, zM, builderId } of affectedInstances) {
    const chain = chainsByInstance.get(instanceId) || [];
    const consumedBackupIds = [];
    const viable = chain.find((entry) => {
      consumedBackupIds.push(entry.backupId);
      return entry.stockQuantity !== 0 && !suspendedBackupTemplateIds.has(entry.templateId);
    });
    if (viable) {
      await db.batch([
        db.prepare(
          "UPDATE placed_instances SET template_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE instance_id = ?",
        ).bind(viable.templateId, instanceId),
        db.prepare(
          `DELETE FROM placed_instance_backups WHERE instance_id = ? AND backup_id IN (${consumedBackupIds.map(() => '?').join(', ')})`,
        ).bind(instanceId, ...consumedBackupIds),
        // consumedBackupIds is always the chain's own leading prefix (every
        // entry up to and including the activated one), so whatever's left
        // sits at position >= consumedBackupIds.length -- shift it down by
        // that same count to close the gap. Without this, the surviving
        // tail would keep its old, now-non-contiguous positions, and the
        // POST handler's own COUNT(*)-based "append at the tail" logic
        // would collide with one of them on the next add.
        db.prepare(
          'UPDATE placed_instance_backups SET position = position - ? WHERE instance_id = ? AND position >= ?',
        ).bind(consumedBackupIds.length, instanceId, consumedBackupIds.length),
      ]);
      continue;
    }
    // #2068: snapshot this instance's own landlet/position (already fetched
    // above) before deleting it -- lets Build mode later show "something
    // used to be here" via a grayed-out marker, instead of the location
    // simply vanishing with no trace. Only reached once the backup chain
    // above is confirmed exhausted -- an instance reactivated onto a
    // backup template in the branch above is not "sold out and gone," so
    // it gets no marker.
    await db.prepare(`
      INSERT INTO sold_out_markers (marker_id, landlet_id, x_m, y_m, z_m, template_id, template_name)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(`sold-out-marker-${crypto.randomUUID()}`, landletId, xM, yM, zM, template.template_id, template.name).run();
    // Chain exhausted (or empty) with nothing viable -- cascades away this
    // instance's own now-moot placed_instance_backups rows automatically
    // (migrations/0137's ON DELETE CASCADE), unlike the activation branch
    // above, which must remove only the consumed prefix by hand since the
    // instance itself survives.
    await db.prepare('DELETE FROM placed_instances WHERE instance_id = ?').bind(instanceId).run();
    if (builderId) {
      deletedCountByBuilder.set(builderId, (deletedCountByBuilder.get(builderId) || 0) + 1);
    }
  }
  if (deletedCountByBuilder.size === 0) return;
  const builderIds = [...deletedCountByBuilder.keys()];
  // #2283: same D1_MAX_BOUND_PARAMETERS chunking as the chain lookup above --
  // a single sweep can remove instances belonging to well over 100 distinct
  // builders.
  const preferenceByBuilder = new Map();
  for (let i = 0; i < builderIds.length; i += D1_MAX_BOUND_PARAMETERS) {
    const chunk = builderIds.slice(i, i + D1_MAX_BOUND_PARAMETERS);
    const { results: preferences } = await db.prepare(`
      SELECT b.builder_id AS builderId, b.notify_sold_out_email AS notifySoldOutEmail, u.email AS builderEmail
      FROM builders b
      LEFT JOIN users u ON u.user_id = b.user_id
      WHERE b.builder_id IN (${chunk.map(() => '?').join(', ')})
    `).bind(...chunk).all();
    for (const p of preferences) preferenceByBuilder.set(p.builderId, p);
  }
  for (const [builderId, count] of deletedCountByBuilder) {
    // #4756: the notice and the email read from one function, so their wording cannot drift apart.
    const { line, ...message } = soldOutMessage(template.name, count);
    await fireNotification(db, builderId, line);
    const preference = preferenceByBuilder.get(builderId);
    if (preference?.notifySoldOutEmail && preference.builderEmail) {
      // #2212: template.name is free-text/seller-supplied; renderEmail escapes every
      // string it puts in the html body (#3877), the plain-text body and the subject
      // line, neither of which render as markup, are unaffected.
      await sendEmail(env, { to: preference.builderEmail, ...message });
    }
  }
}

// Exported: worker/index.js still needs this for handlePurchases (the
// /api/purchases dispatcher), handleMarkShipped/handlePurchaseConfirmDelivery/
// handlePurchaseRefund/handlePurchaseDispute (the sibling "purchase
// lifecycle actions" leaf, #2615, not yet moved), and handleExportData's
// own GDPR export -- imported back from here rather than duplicated.
// #4600: the carrier and tracking number of an order are read by that order's own seller and buyer and by nobody else,
// so they are NOT part of purchaseFromRow (which also feeds the lándlet host's list); the seller's and the buyer's own
// routes add them with this.
export function trackingFromRow(row) {
  return { shippingCarrier: row.shipping_carrier ?? null, trackingNumber: row.tracking_number ?? null,
    addressClearedAt: row.shipping_address_cleared_at ?? null }; // #4636: when the order's address copy was removed
}

export function purchaseFromRow(row) {
  return {
    purchaseId: row.purchase_id,
    instanceId: row.instance_id,
    templateId: row.template_id,
    // #5804: what the order itself says was bought (its own copy, #3776), so the confirmation a buyer reads names the product and offers
    // "wear it" only for a kind the order granted (the category it was bought as), never from the card that was open (#5798).
    productName: row.product_name ?? null,
    productKind: row.product_kind ?? null,
    builderId: row.builder_id,
    sellerId: row.seller_id,
    // #3142 audit: deliberately the buyer's name AS IT WAS at purchase time.
    // A purchase is a financial record (who bought, when); unlike a sign post
    // or review it is not shown as a person's current alias, so it keeps the
    // snapshot rather than following later renames.
    buyerLabel: row.buyer_label,
    // #1112: the buyer's own builder_id, captured at purchase time now that
    // every real purchase requires a verified session (N44) — unlike
    // builder_id above (the host who earns commission), this identifies who
    // bought it. Null for a pre-#1112 purchase or one whose buyer has since
    // self-deleted (ON DELETE SET NULL).
    buyerBuilderId: row.buyer_builder_id,
    unitPriceCents: row.unit_price_cents,
    quantity: row.quantity,
    totalCents: row.total_cents,
    shippingCents: row.shipping_cents ?? 0, // #4812: the part of totalCents that was shipping (included in it)
    commissionCents: row.commission_cents,
    builderShareCents: row.builder_share_cents,
    // #5248: the builder's exact share in millionths of a cent (builderShareCents is its whole cents, rounded down). A row from
    // before the exact share has none stored and reads as whole cents.
    builderShareUnits: row.builder_share_units ?? (row.builder_share_cents ?? 0) * SHARE_UNITS_PER_CENT,
    platformShareCents: row.platform_share_cents,
    // #5112: the sales tax charged on top of totalCents, with the rate and the state's location code it was worked out at.
    taxCents: row.tax_cents ?? 0,
    taxRateBps: row.tax_rate_bps ?? null,
    taxLocationCode: row.tax_location_code ?? null,
    orderCode: row.order_code ?? null, // #5187: the short code that follows the name on a card statement and names this order
    // #5139: how it was paid. totalCents is the price the shares were taken on; a card payment was charged cardChargeCents on
    // top of it (it went to the card companies), and a bank payment paid bankDiscountCents less than the price in the world.
    paymentMethod: row.payment_method ?? 'card',
    cardChargeCents: row.card_charge_cents ?? 0,
    bankDiscountCents: row.bank_discount_cents ?? 0,
    chargedCents: (row.total_cents ?? 0) + (row.card_charge_cents ?? 0),
    createdAt: row.created_at,
    refundedAt: row.refunded_at,
    // #2247: the one place this app's own data now shows a partial refund
    // ever happened on this purchase at all -- see migrations/0166's own
    // comment for why this is the durable record the owner's decision
    // asked for, closing finding 3 ("zero audit trail") of that issue.
    refundedAmountCents: row.refunded_amount_cents,
    // #5905: a whole refund records the amount it was worked out from (refund_gross_cents), not refunded_amount_cents, so the
    // seller's row could not tell how much of the price had gone back. This is the price part sent back to the buyer (99% of the
    // gross, the same figure the refund used), null for an order not refunded or refunded before the gross was kept.
    refundGrossCents: row.refunded_at && Number.isInteger(row.refund_gross_cents) ? row.refund_gross_cents : null,
    refundPriceBackCents: row.refunded_at && Number.isInteger(row.refund_gross_cents) ? refundAmountCents(row.refund_gross_cents) : null,
    paymentIntentId: row.payment_intent_id,
    // #454: never expose delivery_confirm_token_hash itself — same
    // discipline as password_reset_tokens never exposing its hash either.
    isDigitalGood: !!row.is_digital_good,
    shippedAt: row.shipped_at,
    deliveryConfirmedAt: row.delivery_confirmed_at,
    paidOutAt: row.paid_out_at,
    // #4340: what a refund of this order sends back (a real-money order returns 99%, see purchase-record.js); null
    // for an order with no card payment, where nothing goes to Stripe.
    refundCents: row.payment_intent_id ? refundAmountCents(row.total_cents) : null,
    // #5814: sold on the buyer's tab and not yet collected. The seller has been paid for it; the buyer has not been charged yet, so a
    // refund sends them nothing (it comes off their tab). Said only for such an order.
    ...(row.tab_id && !row.payment_intent_id ? { onTab: true } : {}),
  };
}
