// #2541 (sub-issue of #2502, itself sub-issue of #2500's worker/index.js
// module split): the Stripe-specific route handlers -- the webhook that
// reacts to Stripe-initiated events (account updates, chargebacks/
// refunds) and the credit-card-tier setup/confirm pair (#556) -- plus
// handlePurchaseReversalWebhookEvent, the webhook's own clawback logic.
// Extracted verbatim, zero behavior change.
//
// Deliberately NOT included here: stripeConfigured/stripeRequest/
// flattenStripeParams/STRIPE_RATE_LIMIT_MAX/deriveStripeOnboardingStatus/
// userFromRow -- each is genuinely shared well beyond this file (Stripe
// Connect onboarding, payouts, purchase checkout/refund, account/signup
// responses generally), not Stripe-webhook/card-setup specific, so they
// stay in worker/index.js and are imported back below -- same one-
// directional-except-for-genuinely-shared-state shape
// worker/lib/builder-profile.js's own comment documents for its own
// templateFromRow/recomputeLandCap imports (#2535).
import { purchaseProductName } from './purchase-record.js';
import { operatorAlert } from './operator-alerts.js';
import { operatorDisputeAlert } from './dispute-alerts.js'; // #5921
import { recordSellerDebtsForLostDispute } from './seller-debts.js'; // #5921
import { json, HttpError, ERROR_CODES } from './http.js';
import { timingSafeEqual, bytesToHex } from './crypto.js';
import { checkRateLimit } from './rate-limit.js';
import { requireCurrentUser } from './auth.js';
import { readJson, stringValue } from './validation.js';
// #2615 moved clawBackPurchaseCommission out of worker/index.js into
// worker/lib/purchase-lifecycle.js -- this webhook's own chargeback path
// still needs it, just from its new home.
import { clawBackPurchaseCommission, notifyBuyerOfRefund, notifySellerOfSaleChange, sellerDisputeNotice, sellerDisputeWonNotice, sellerDisputeLostNotice } from './purchase-lifecycle.js';
import { purchaseSellerShareCents } from './seller-payouts-tax.js';
import { fireNotification } from './notifications.js';
import { finalizeSucceededPaymentIntent } from './purchase-creation.js';
import { isBankPaymentIntent, recordBankPaymentStatus } from './bank-payments.js'; // #5140
import { recordDisputeEvent, disputeRowFromEvent } from './purchase-disputes.js';
import { handleBankReturn } from './bank-returns.js'; // #5141
import { disputeCostToSellerEnabled, disputedFraction, recoverForDispute, putBackForDispute, disputeRecoveryFor } from './dispute-recovery.js';
import { bankReturnSellerNotice, bankReturnBuyerNotice } from '../../shared/payment-copy.js';
import { refreshStoredStripeStatus } from './seller-profile.js';
import { notifyPayoutSetupNeedsAttention, notifyProductsNowOnSale } from './stripe-payout-notice.js';
import { releaseHeldSharesNowComplete } from './held-sales-transfer.js'; // #5272
import { cardNotAcceptedMessage, CARD_ALREADY_USED_MESSAGE } from './card-refusal.js';
import { withLedgerNote } from './higgles-ledger.js'; // #5912
import { SHARE_UNITS_PER_CENT, settlePurchaseFraction } from './builder-share.js'; // #5248
import { settleSellerFraction } from './seller-carry.js'; // #5811
import { formatCentsExact } from '../../shared/money.js'; // #5248
import {
  stripeConfigured, stripeRequest, deriveStripeOnboardingStatus, userFromRow, formatCents,
} from '../index.js';

// #1978: workerd requires every named export of the main Worker entry
// module (worker/index.js) to be a function/class binding, not a plain
// const -- confirmed the hard way, per worker/lib/builder-profile.js's own
// comment on its identical D1_MAX_BOUND_PARAMETERS duplication. Duplicated
// here rather than exported-and-imported for that reason; STRIPE_RATE_LIMIT_MAX
// in worker/index.js stays the source of truth for every handler that
// didn't move here (Stripe Connect onboarding, payouts, purchase refunds).
const STRIPE_RATE_LIMIT_MAX = 20;

// #872: Stripe's own webhook-verification guidance requires rejecting a
// signature whose timestamp is more than a few minutes old, in addition to
// the HMAC check itself -- otherwise a captured, still-cryptographically-
// valid payload (a proxy log, an exposed devtools session, a compromised
// intermediary) could be replayed against this endpoint indefinitely.
const STRIPE_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;

// #1086: a charge can be reversed by Stripe's own initiative -- a bank
// chargeback or a dashboard-initiated refund (charge.refunded) -- entirely
// outside this app's own POST /purchases/:id/refund. Each of these event
// types' own object (a Charge or a Dispute) carries a top-level
// `payment_intent` field, the same join key handlePurchaseReversalWebhookEvent
// below looks purchases up by.
//
// #2419 (owner decision 2026-10-25): originally this list used
// charge.dispute.created/charge.dispute.closed -- but per Stripe's own
// "How disputes work" docs, charge.dispute.created also fires for a
// pre-dispute INQUIRY (a "retrieval"/"request for information", status
// `warning_*`), which never actually withdraws any funds -- only a
// escalation to a real, formal dispute does. Clawing back the full
// commission and revoking ownership grants on a mere inquiry that later
// resolves informally (no money ever moved) was wrong, with nothing that
// ever reversed it. charge.dispute.funds_withdrawn/.funds_reinstated are
// Stripe's own dedicated real-money-movement signals for a dispute --
// switching to them means this list now only ever reacts to events where
// funds actually changed hands, for a refund exactly as much as for a
// dispute.
const STRIPE_PURCHASE_REVERSAL_EVENT_TYPES = ['charge.refunded', 'charge.dispute.funds_withdrawn', 'charge.dispute.funds_reinstated'];
// #5921: a closed dispute is only recorded (its outcome and fee); it moves no money and never reaches the clawback code.
const STRIPE_DISPUTE_CLOSED_EVENT_TYPE = 'charge.dispute.closed';

// #766: stripe_onboarding_status/stripe_requirements_due are only ever
// written by a seller/builder actively resubmitting the onboarding form
// (handleSellerStripeAccount/handleBuilderStripeAccount, worker/index.js)
// -- nothing ever re-checks Stripe on its own, so a previously-complete
// account that Stripe later disables (re-KYC, a compliance hold, fraud
// review) reads as "fully set up" here indefinitely, including at the
// real-money checkout-eligibility gate (handleInstancePurchase). This
// mirrors the Didit webhook (worker/lib/didit.js): Stripe signs each
// delivery as `Stripe-Signature: t=<timestamp>,v1=<hex-hmac>`
// (https://docs.stripe.com/webhooks#verify-manually), the HMAC-SHA256 is
// computed over `${timestamp}.${rawBody}` keyed by a webhook-specific
// secret, and verified via the same constant-time timingSafeEqual, never a
// plain ===. `account.updated` is handled by looking up the account id
// against both sellers and builders (a Custom account belongs to exactly
// one, never both) since the event alone doesn't say which role created
// it; #1086 added the three purchase-reversal event types below.
// #3237: the signature check, shared by the v1 endpoint and the v2 thin-event
// endpoint below (each has its own signing secret). Returns the raw body.
async function readVerifiedStripeBody(request, secret) {
  const rawBody = await request.text();
  const signatureHeader = request.headers.get('stripe-signature') || '';
  const signatureEntries = signatureHeader.split(',').map((part) => part.split('=').map((piece) => piece.trim()));
  const timestamp = signatureEntries.find(([entryKey]) => entryKey === 't')?.[1];
  // #2418: during a secret rotation Stripe keeps the old secret active for
  // up to 24h and signs each event with BOTH secrets, sending every
  // resulting v1 signature in the same header (Stripe's own "Verify
  // manually" docs) -- collapsing to a single v1 value (this used to go
  // through Object.fromEntries, which keeps only the last of any repeated
  // key) silently discarded whichever signature wasn't the header's last
  // v1 entry, rejecting a real event whenever that happened to be the one
  // actually matching this server's current secret.
  const v1Signatures = signatureEntries.filter(([entryKey]) => entryKey === 'v1').map(([, value]) => value);
  if (!timestamp || v1Signatures.length === 0) throw new HttpError('Invalid webhook signature', 401);
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const signedPayload = `${timestamp}.${rawBody}`;
  const expectedSignature = bytesToHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signedPayload))));
  if (!v1Signatures.some((signature) => timingSafeEqual(signature, expectedSignature))) {
    throw new HttpError('Invalid webhook signature', 401);
  }
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > STRIPE_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS) {
    throw new HttpError('Invalid webhook signature', 401);
  }
  return rawBody;
}

// #3237: our connected accounts are Accounts v2. Stripe delivers a v2
// account's v1 `account.updated` only to a "Connected accounts"-scope
// endpoint, while the v2 thin events below go to a "Your account"-scope one,
// so the v1 endpoint above never hears about status changes. Thin events
// carry no object snapshot (just `related_object.id`), so the handler
// re-reads the account through the same refreshStoredStripeStatus the
// payout panel uses. A separate endpoint and signing secret
// (STRIPE_WEBHOOK_SECRET_V2) keeps the two destinations from being mixed up.
const STRIPE_V2_ACCOUNT_EVENT_TYPES = new Set([
  'v2.core.account[requirements].updated',
  'v2.core.account[configuration.merchant].capability_status_updated',
  'v2.core.account_link.returned',
]);

export async function handleStripeV2Webhook(request, env, db) {
  if (!env.STRIPE_WEBHOOK_SECRET_V2) throw new HttpError('Stripe v2 webhook is not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
  const rawBody = await readVerifiedStripeBody(request, env.STRIPE_WEBHOOK_SECRET_V2);
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    throw new HttpError('Webhook body is not valid JSON', 400);
  }
  // Any other v2 type is acknowledged so Stripe does not retry it.
  if (!STRIPE_V2_ACCOUNT_EVENT_TYPES.has(event.type)) return json({ received: true });
  const accountId = event.type === 'v2.core.account_link.returned'
    ? (event.data?.account_id || event.related_object?.id)
    : event.related_object?.id;
  if (typeof accountId !== 'string' || !accountId.startsWith('acct_')) return json({ received: true });
  const createdAtS = Math.floor(Date.parse(event.created) / 1000);
  for (const [table, idColumn] of [['sellers', 'seller_id'], ['builders', 'builder_id']]) {
    const row = await db.prepare(`SELECT * FROM ${table} WHERE stripe_account_id = ?`).bind(accountId).first();
    if (!row) continue;
    // Ordering guard (#3071/#3079): a status already refreshed at or after
    // this event's time is at least as fresh as what a fetch now would add.
    if (Number.isFinite(createdAtS) && (row.stripe_event_created_at || 0) > createdAtS) continue;
    // A failed fetch throws, so Stripe redelivers.
    await refreshStoredStripeStatus(env, db, table, idColumn, row);
  }
  return json({ received: true });
}

export async function handleStripeWebhook(request, env, db) {
  if (!env.STRIPE_WEBHOOK_SECRET) throw new HttpError('Stripe webhook is not configured on this server yet.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
  const rawBody = await readVerifiedStripeBody(request, env.STRIPE_WEBHOOK_SECRET);
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    throw new HttpError('Webhook body is not valid JSON', 400);
  }
  if (event.type === 'account.updated') {
    const account = event.data?.object;
    if (!account?.id) return json({ received: true });
    const status = deriveStripeOnboardingStatus(account);
    const requirementsDue = account.requirements?.currently_due || [];
    const requirementsEventuallyDue = account.requirements?.eventually_due || [];
    const nowIso = new Date().toISOString();
    // #3071: Stripe doesn't guarantee delivery order, so only apply an event
    // that isn't older than the newest one already applied (see migration
    // 0179). An event without a numeric `created` keeps the unconditional
    // write.
    const hasCreated = Number.isFinite(event.created);
    const mk = (table) => db.prepare(`
      UPDATE ${table} SET stripe_onboarding_status = ?, stripe_requirements_due = ?, stripe_requirements_eventually_due = ?, stripe_updated_at = ?, updated_at = ?${hasCreated ? ', stripe_event_created_at = ?' : ''}
      WHERE stripe_account_id = ?${hasCreated ? ' AND (stripe_event_created_at IS NULL OR stripe_event_created_at <= ?)' : ''}
    `).bind(
      status, JSON.stringify(requirementsDue), JSON.stringify(requirementsEventuallyDue), nowIso, nowIso,
      ...(hasCreated ? [event.created, account.id, event.created] : [account.id]),
    );
    // #4499: remember who held this account as `complete` before the write, and
    // tell them only if this event is the one that moved it (a stale or repeated
    // event changes no row, or finds the status already moved).
    const before = [];
    for (const table of ['sellers', 'builders']) {
      const row = await db.prepare(`SELECT * FROM ${table} WHERE stripe_account_id = ?`).bind(account.id).first();
      if (row) before.push({ table, row });
    }
    const results = await db.batch([mk('sellers'), mk('builders')]);
    const moved = before.filter(({ table }) => (results[table === 'sellers' ? 0 : 1]?.meta?.changes ?? 0) > 0);
    await notifyPayoutSetupNeedsAttention(db, account.id, moved, status, env);
    await notifyProductsNowOnSale(db, env, account.id, moved, status); // #5160
    await releaseHeldSharesNowComplete(env, db, moved, status); // #5272: sales held for this seller are paid now
    return json({ received: true });
  }
  if (event.type === 'payment_intent.succeeded') {
    // #782: backstop for a charge that succeeded while the buyer's finalize
    // call never landed. Only intents our own checkout created (it stamps
    // instanceId/templateId into metadata); anything else is ignored. The
    // event object is the PaymentIntent itself and the signature above
    // already authenticated it. A failure throws so Stripe redelivers.
    const paymentIntent = event.data?.object;
    if (paymentIntent?.id && ((paymentIntent.metadata?.instanceId && paymentIntent.metadata?.templateId) || paymentIntent.metadata?.basketOrderId)) { // #4614: or a basket
      await finalizeSucceededPaymentIntent(env, paymentIntent);
    }
    return json({ received: true });
  }
  if (event.type === 'payment_intent.processing' || event.type === 'payment_intent.payment_failed') {
    // #5140: a bank payment on its way, or one that did not go through. Only a payment our own checkout made by bank (its
    // metadata says so, which is only written with the payment switch on); a card that was declined at the sheet sends
    // payment_failed too and is ignored here, as it always was. `processing` lists it in My purchases; `payment_failed`
    // closes it and tells the buyer, and no order is made. The event's own time keeps a late delivery from moving the row
    // backwards. A failure throws so Stripe redelivers.
    const paymentIntent = event.data?.object;
    if (isBankPaymentIntent(paymentIntent)) {
      const eventAtS = Number.isInteger(event.created) && event.created > 0 ? event.created : Math.floor(Date.now() / 1000);
      await recordBankPaymentStatus(db, paymentIntent, event.type === 'payment_intent.processing' ? 'processing' : 'failed', eventAtS);
    }
    return json({ received: true });
  }
  if (STRIPE_PURCHASE_REVERSAL_EVENT_TYPES.includes(event.type)) {
    await handlePurchaseReversalWebhookEvent(db, event, env);
  } else if (event.type === STRIPE_DISPUTE_CLOSED_EVENT_TYPE) {
    const piId = event.data?.object?.payment_intent;
    if (piId) {
      const { results: disputed } = await db.prepare('SELECT * FROM purchases WHERE payment_intent_id = ?').bind(piId).all();
      for (const purchase of disputed) {
        const before = await db.prepare('SELECT outcome FROM purchase_disputes WHERE dispute_id = ?').bind(event.data.object.id ?? '').first();
        await recordDisputeEvent(db, purchase, event);
        // #5921 leaf 4: a dispute decided against a seller whose opening took money from them tells them it stays taken, once
        // (a redelivered event finds the dispute already lost). Only with a record of something taken, so with the switch
        // off nothing changes.
        if (event.data.object.status === 'lost' && before?.outcome !== 'lost' && typeof event.data.object.id === 'string') {
          const recovery = await disputeRecoveryFor(db, purchase.purchase_id, event.data.object.id);
          const notice = sellerDisputeLostNotice(recovery);
          if (notice) await notifySellerOfSaleChange(db, purchase, notice);
        }
      }
      // #5921 leaf 3: a lost dispute's fee is the seller's: record the debt (record only; once per dispute and seller, however often this runs; a failure throws so Stripe redelivers).
      if (env && event.data.object.status === 'lost') await recordSellerDebtsForLostDispute(env, db, event.data.object.id);
    }
  }
  return json({ received: true });
}

// Owner (Control Room, 2026-10-01, on #1086): claw back the full
// builder_share_cents the same way an ordinary refund already does,
// balance allowed to go negative -- same precedent as the 2026-09-10
// decision on #651 that handlePurchaseRefund's own comments reference.
// Whichever of a purchase's possibly-several reversal events (a retried
// webhook delivery, say) lands first wins the clawback via the same
// refunded_at-guarded update handlePurchaseRefund itself uses
// (worker/index.js); every later one for the same purchase affects 0 rows
// and is a deliberate no-op, not an error. Unlike handlePurchaseRefund,
// this never checks paid_out_at: that guard exists there to let the
// endpoint *refuse* a refund it would otherwise have to initiate itself,
// but a webhook is reporting money Stripe has already moved on its own --
// there's nothing left here to refuse by rejecting this write, only a
// payout-bookkeeping mismatch to leave for manual reconciliation
// separately (same "leave the policy call to a human" shape as
// writeOrphanedPurchaseRow's own comment elsewhere in worker/index.js).
// Known residual gap, accepted rather than solved here (owner, same
// thread): a chargeback can't be capped at REFUND_PAYOUT_RATE the way a
// self-service refund is -- the card network controls the reversed
// amount, not us -- so the fraud triangle #651 closed for ordinary
// refunds is still open for a real chargeback; tracked separately at
// #1109, not a blocker for this fix.
async function handlePurchaseReversalWebhookEvent(db, event, env = null) {
  const paymentIntentId = event.data?.object?.payment_intent;
  if (!paymentIntentId) return;
  const { results: purchases } = await db.prepare('SELECT * FROM purchases WHERE payment_intent_id = ?').bind(paymentIntentId).all();
  if (!purchases.length) return;
  // #4616: a basket is one charge for several purchases. A dispute is against the whole charge, so it reaches every line.
  // A refund is not: every refund of a basket line is made by this app, one line at a time, and has already marked that
  // line, so the event is only noted (a refund made by hand in Stripe's dashboard is not matched to a line here).
  if (purchases[0].basket_order_id) {
    if (event.type === 'charge.refunded') {
      console.warn('basket: charge.refunded for a basket payment is recorded per line when this app refunds it', paymentIntentId);
      return;
    }
    // #5921: what part of the payment the dispute took, worked out once over every line before any of them is marked.
    const disputedPart = event.type === 'charge.dispute.funds_withdrawn' ? disputedFraction(event.data?.object, purchases) : 1;
    for (const purchase of purchases) await applyPurchaseReversalEvent(db, event, purchase, env, disputedPart);
    return;
  }
  await applyPurchaseReversalEvent(db, event, purchases[0], env, event.type === 'charge.dispute.funds_withdrawn' ? disputedFraction(event.data?.object, purchases) : 1);
}

async function applyPurchaseReversalEvent(db, event, purchase, env = null, disputedPart = 1) {

  // #3060: Stripe does not guarantee webhook delivery order, and a failed
  // delivery is retried for days. funds_withdrawn and funds_reinstated are
  // two states of one dispute, so the newest by Stripe's own `created` time
  // must win: a funds_withdrawn delivered after the funds_reinstated that
  // followed it would otherwise reverse a dispute the merchant already won,
  // for good (funds_reinstated only acts on an already-reversed purchase, so
  // an early one is a no-op, and Stripe never resends it). Recording the
  // time even when the event itself changes nothing is what lets the late,
  // older one be recognised as stale. An event with no numeric `created`
  // skips this and behaves as before. charge.refunded is a different,
  // monotonic signal (money only goes out) and is deliberately not ordered.
  if (
    (event.type === 'charge.dispute.funds_withdrawn' || event.type === 'charge.dispute.funds_reinstated')
    && Number.isFinite(event.created)
  ) {
    const recorded = await db.prepare(
      `UPDATE purchases SET last_dispute_event_at = ?
       WHERE purchase_id = ? AND (last_dispute_event_at IS NULL OR last_dispute_event_at <= ?)`,
    ).bind(event.created, purchase.purchase_id, event.created).run();
    if (recorded.meta.changes === 0) return;
  }
  // #4648: the dispute itself, kept as its own record (a stale event never gets here, the guard above returned).
  // Never in the way of the money handling below: it logs its own failure.
  if (event.type === 'charge.dispute.funds_withdrawn' || event.type === 'charge.dispute.funds_reinstated') {
    await recordDisputeEvent(db, purchase, event);
  }

  // #2419 (owner decision 2026-10-25): charge.dispute.funds_reinstated is
  // the real-money counterpart to funds_withdrawn below -- the card
  // network returned the previously-withheld funds because the dispute
  // resolved in the merchant's favor. Handled entirely separately from
  // the clawback path below -- see handleDisputeFundsReinstatedWebhookEvent's
  // own comment for what it does and, just as importantly, what it
  // deliberately does not attempt.
  if (event.type === 'charge.dispute.funds_reinstated') {
    // #5141: Stripe treats a returned bank debit as lost for good, so this should never arrive for an order paid by bank. If it
    // ever does, restoring the order by a rule would be wrong: the seller's share was taken back from them when the payment
    // was returned (worker/lib/bank-returns.js), so the order would count as a sale they were never paid for. Nothing is
    // restored; the dispute's own record (just above) now reads 'won', which is what the owner's view of bank returns shows
    // as "Stripe says the money came back", for a person to put right.
    if (purchase.payment_method === 'bank') {
      console.error('bank return: Stripe reinstated the funds of a returned bank payment; nothing was restored, a person must look', purchase.purchase_id);
      return;
    }
    // #5921: what the dispute's opening took from the seller at Stripe is sent back to them, before the order is restored
    // below: if Stripe cannot be reached this throws, the webhook is redelivered, and the redelivery does both. Only an order
    // with a record of something taken is touched, however the switch stands now (worker/lib/dispute-recovery.js).
    const putBack = env && stripeConfigured(env) ? await putBackForDispute(env, purchase, event.data?.object?.id) : null;
    await handleDisputeFundsReinstatedWebhookEvent(db, purchase, putBack);
    return;
  }

  // #2232: charge.refunded fires for ANY refund on a charge, partial or
  // full -- the Charge object's own `refunded` boolean is the only
  // authoritative signal for "fully refunded" (it's true only once
  // amount_refunded reaches the full charge amount). Without this check, a
  // $1 goodwill partial refund on a $100 purchase clawed back the builder's
  // entire commission and revoked all ownership that purchase granted, the
  // same way a genuine full refund does -- even though the buyer kept 99%
  // of their payment and the product. charge.dispute.funds_withdrawn
  // carries no `refunded` field at all, so this only applies to
  // charge.refunded itself; a real withdrawal still claws back in full
  // immediately, per #1086's own deliberate design.
  //
  // #2247 (owner decision 2026-10-25): a partial refund used to just
  // `return` here, entirely invisible to this app -- see
  // handlePartialRefundWebhookEvent's own comment for what it does instead.
  if (event.type === 'charge.refunded' && event.data?.object?.refunded !== true) {
    await handlePartialRefundWebhookEvent(db, purchase, event.data.object, event.data?.previous_attributes?.amount_refunded);
    return;
  }

  // #2901: only a dispute withdrawal can later be reinstated (an ordinary
  // full charge.refunded has no reinstatement event at all), so only that
  // branch needs to preserve the pre-dispute refunded_amount_cents for
  // handleDisputeFundsReinstatedWebhookEvent to read back later -- see that
  // function's own comment and migrations/0169 for why. A plain full refund
  // leaves this NULL (its existing value, if any, from a since-resolved
  // earlier dispute cycle on this same purchase).
  const isDisputeWithdrawal = event.type === 'charge.dispute.funds_withdrawn';
  // #5141: a bank payment returned by the buyer's bank arrives as this same event (Stripe's test mode, #5393: a dispute lost
  // at once, the platform debited the payment and a fee, nothing taken from the seller). The seller's share is taken back at
  // Stripe first, as far as Stripe allows, and recorded, BEFORE the order is marked below: if Stripe cannot be reached this
  // throws, the webhook is redelivered, and nothing has been marked yet, so the redelivery does the whole thing. An order that
  // was already refunded when the return came has nothing left to take from the seller; it is recorded all the same.
  const bankReturn = isDisputeWithdrawal && purchase.payment_method === 'bank' && env
    ? await handleBankReturn(env, purchase, event.data?.object)
    : null;
  // #5921: a card dispute. Stripe has debited the platform and taken nothing from the seller, so, while the switch is on, the
  // seller's share of the disputed part is taken back at Stripe first and recorded, in the same place and for the same reason
  // as the bank return just above: a failure to reach Stripe throws before anything is marked.
  let disputeRecovery = null;
  if (isDisputeWithdrawal && purchase.payment_method !== 'bank' && env && disputeCostToSellerEnabled(env) && stripeConfigured(env)) {
    disputeRecovery = await recoverForDispute(env, purchase, event.data?.object, disputedPart);
  }
  const guard = await db.prepare(
    `UPDATE purchases SET refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), refunded_amount_cents = ?, pre_dispute_refunded_amount_cents = ?
     WHERE purchase_id = ? AND refunded_at IS NULL`,
  ).bind(purchase.total_cents, isDisputeWithdrawal ? purchase.refunded_amount_cents : null, purchase.purchase_id).run();
  if (guard.meta.changes === 0) return;
  // #5921 leaf 6: the operator is told a card dispute opened (one email per dispute, however many lines of a cart it reaches).
  if (isDisputeWithdrawal && purchase.payment_method !== 'bank' && env) await operatorDisputeAlert(env, db, purchase, event.data?.object);

  const template = { name: await purchaseProductName(db, purchase) }; // #3776: the order's own record
  // #4651: a dispute tells the seller what it is and when evidence is due, not just that a sale was "refunded or disputed".
  // #5141: a bank return is final at once, so the seller is not told an amount is "held back while it is decided" nor that
  // evidence is due, and the buyer is not told a refund is on its way: each reads what happened (shared/payment-copy.js).
  const disputeOptions = bankReturn
    ? {
      sellerNotice: (name) => bankReturnSellerNotice(name, bankReturn.recovered_cents),
      buyerMessage: (name) => bankReturnBuyerNotice(name, bankReturn.returned_cents),
    }
    : isDisputeWithdrawal
      ? { sellerNotice: sellerDisputeNotice(purchase, disputeRowFromEvent(event)?.evidenceDueBy ?? null, disputeRecovery), ledgerKind: 'dispute' } // #5912
      : {};
  // #5139: a whole refund made in Stripe's dashboard, or a dispute, returns the whole charge to the buyer, so their notice
  // names that (the price, a card payment's card charge and any tax, less what earlier refunds sent) and not the price alone.
  // Left out for a charge that holds only the price, so that notice is worded from the same figures as before.
  const buyerOptions = chargeHeldCents(purchase) > purchase.total_cents
    ? { buyerRefundCents: newlyRefundedOfChargeCents(
      purchase, chargeHeldCents(purchase), event.type === 'charge.refunded' ? event.data?.previous_attributes?.amount_refunded : undefined,
    ) }
    : {};
  await clawBackPurchaseCommission(db, purchase, template?.name || 'A product', { ...disputeOptions, ...buyerOptions });
}

// #2419 (owner decision 2026-10-25): reverses the money side of an
// earlier charge.dispute.funds_withdrawn clawback once the card network
// actually returns the funds (the dispute resolved in the merchant's
// favor) -- credits back the same amount clawBackPurchaseCommission
// debited (same credited-vs-held math, mirrored), and un-marks the
// purchase as reversed so it's once again a normal, valid sale for
// payout/1099 purposes.
//
// Per the owner's own comment on #2419 ("likely resolves part of #2235's
// gap... as a side effect"), this is deliberately only a PARTIAL fix for
// #2235: it never attempts to restore the owned_avatar_purchases/
// owned_animation_purchases ownership grants clawBackPurchaseCommission
// already destructively DELETEd (the underlying catalog_templates row
// may not even exist anymore by now), or to un-revoke a commission_holds
// row. Both remain the known, accepted residual gap #2235's own body
// describes in detail -- reinstating money is safe and mechanical;
// reinstating ownership isn't, and still needs that issue's own design
// call.
//
// #2901: a partial refund that happened BEFORE this dispute is a separate,
// already-settled event -- the buyer keeps it permanently regardless of how
// this dispute resolves. pre_dispute_refunded_amount_cents (migrations/0169,
// written by the funds_withdrawn branch above) is that pre-dispute
// cumulative total; restoring refunded_amount_cents to it (not to 0) keeps
// worker/lib/seller-payouts-tax.js's income/payout math correctly reflecting
// that still-standing partial refund, and crediting back only creditedCents
// minus the proportional share that pre-dispute total already represents
// (the exact mirror of clawBackPurchaseCommission's own alreadyClawedBackCents)
// avoids crediting back money this dispute's own withdrawal never actually
// took in the first place.
async function handleDisputeFundsReinstatedWebhookEvent(db, purchase, putBack = null) {
  const preDisputeRefundedCents = purchase.pre_dispute_refunded_amount_cents || 0;
  const guard = await db.prepare(
    'UPDATE purchases SET refunded_at = NULL, refund_gross_cents = NULL, refunded_amount_cents = ?, pre_dispute_refunded_amount_cents = NULL WHERE purchase_id = ? AND refunded_at IS NOT NULL',
  ).bind(preDisputeRefundedCents, purchase.purchase_id).run();
  if (guard.meta.changes === 0) return;

  // #5272: a held sale's share that was voided because the sale stood reversed (the sweep reads refunded_at) is held again, so
  // the seller is paid for a sale the buyer's bank sided with the platform on. A share already sent is never touched.
  // Only when the withdrawal this event reverses is what marked the order (it writes pre_dispute_refunded_amount_cents, 0 included):
  // an order that a real refund had already reversed stays voided, or the seller would be paid for a sale the buyer was refunded.
  if (purchase.pre_dispute_refunded_amount_cents != null) {
    await db.prepare("UPDATE held_seller_shares SET state = 'held', ended_at = NULL WHERE purchase_id = ? AND state = 'voided'").bind(purchase.purchase_id).run();
  }

  // #3072: the sale counts toward the seller's earnings again.
  const restoredCents = purchaseSellerShareCents({ ...purchase, refunded_amount_cents: preDisputeRefundedCents });
  if (restoredCents > 0) {
    await notifySellerOfSaleChange(db, purchase, sellerDisputeWonNotice(putBack, restoredCents) || ((name) =>
      `A dispute over a sale of "${name}" was resolved in your favor, so ${formatCents(restoredCents)} counts toward your earnings from it again.`));
  }

  await settleSellerFraction(db, purchase.purchase_id, { refundedCents: preDisputeRefundedCents, giveBack: true }); // #5811: the seller's carry gets back what the reversal took
  if (!purchase.builder_id) return;
  // Same credited-amount math clawBackPurchaseCommission used when it
  // originally debited this -- a hold this purchase's own clawback
  // revoked (revoked_at set, the row otherwise left as-is) is the one
  // amount that was never actually credited to the builder in the first
  // place, so it's excluded from what gets credited back here too.
  const revokedHold = await db.prepare(
    'SELECT amount_cents FROM commission_holds WHERE purchase_id = ? AND revoked_at IS NOT NULL',
  ).bind(purchase.purchase_id).first();
  const creditedCents = revokedHold ? purchase.builder_share_cents - revokedHold.amount_cents : purchase.builder_share_cents;
  const alreadyClawedBackCents = purchase.total_cents > 0
    ? Math.min(creditedCents, Math.round((creditedCents * preDisputeRefundedCents) / purchase.total_cents))
    : 0;
  const creditBackCents = Math.max(creditedCents - alreadyClawedBackCents, 0);
  // #5248: the part of the share under a cent that the reversal took comes back as well (what earlier partial refunds had
  // taken stays taken). A small sale has no whole cent at all, so this runs before the "nothing to give back" return.
  const fractionBackUnits = -(await settlePurchaseFraction(db, purchase.purchase_id, { refundedCents: preDisputeRefundedCents, giveBack: true, ledgerKind: 'reinstatement' })); // #5912
  if (creditBackCents <= 0 && fractionBackUnits <= 0) return;

  if (creditBackCents > 0) {
    await db.batch(withLedgerNote(db, purchase.builder_id, { kind: 'reinstatement', purchaseId: purchase.purchase_id }, [ // #5912
      db.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents + ? WHERE builder_id = ?')
        .bind(creditBackCents, purchase.builder_id),
    ]));
  }
  // #836: the clawback removed this sale's earnings-ledger rows; the
  // reinstated sale counts toward the land-cap window again.
  await db.prepare('INSERT INTO higgles_earnings_events (event_id, builder_id, amount_cents, purchase_id, amount_units) VALUES (?, ?, ?, ?, ?)')
    .bind(`earnings-${crypto.randomUUID()}`, purchase.builder_id, creditBackCents, purchase.purchase_id, Math.max(fractionBackUnits, 0)).run();
  const template = { name: await purchaseProductName(db, purchase) }; // #3776: the order's own record
  await fireNotification(db, purchase.builder_id,
    `The dispute on "${template?.name || 'A product'}" went your way, so ${formatCentsExact(creditBackCents * SHARE_UNITS_PER_CENT + Math.max(fractionBackUnits, 0), SHARE_UNITS_PER_CENT)} is back in your higgles.`, null, 'orders'); // #4498: a tap opens Orders
}

// #2247 (owner decision 2026-10-25, on the issue's own open question about
// whether builder_share_cents/the builder's higgles balance should see a
// proportional clawback too, and on 1099-K gross income): "yes -- a partial
// refund should proportionally reduce the builder's payout share and
// 1099-K gross income by the refunded fraction, with a durable record of
// the adjustment (consistent with #836's refund-reversal decision for
// earnings events)." purchases.refunded_amount_cents (migrations/0166) is
// that durable record; worker/lib/seller-payouts-tax.js's
// purchaseSellerShareCents/annualGrossIncome/generateTax1099Drafts read it
// back to proportionally shrink the seller's own payout share and 1099-K
// gross income -- this function only handles the builder's commission
// side and the record itself, since those are the only two things a
// webhook event can act on directly (the seller-side numbers are derived
// lazily, not stored).
//
// charge.amount_refunded is always the charge's cumulative total refunded
// so far, not a per-event delta (a charge can be partially refunded more
// than once) -- requiring it to have grown both gives idempotency against
// a retried webhook delivery (Stripe retries any non-2xx response;
// re-delivering the same amount_refunded would otherwise double-claw-back
// the builder) and rejects a same-or-shrinking value outright, which
// should never happen for a real Stripe charge.
// #5139: a charge can hold more than the price the shares were taken on: a card payment priced with the payment switch on
// carries the card companies' charge on top of `total_cents`, and a taxed sale its tax (#5112). Stripe reports a refund made
// in its dashboard against the whole charge, while `refunded_amount_cents` and everything that reads it (the seller's share,
// the builder's clawback, "fully refunded") are in terms of `total_cents`. These two convert between them in proportion; for a
// charge that holds nothing but the price (every purchase made with both switches off) they return the amount unchanged.
function chargeHeldCents(purchase) {
  return purchase.total_cents + (purchase.card_charge_cents || 0) + (purchase.tax_cents || 0);
}
export function priceTermsOfChargeRefund(purchase, refundedOfChargeCents) {
  const heldCents = chargeHeldCents(purchase);
  if (heldCents <= purchase.total_cents || purchase.total_cents <= 0) return refundedOfChargeCents;
  return Math.min(purchase.total_cents, Math.round((refundedOfChargeCents * purchase.total_cents) / heldCents));
}
export function chargeTermsOfPriceRefund(purchase, refundedOfPriceCents) {
  const heldCents = chargeHeldCents(purchase);
  if (heldCents <= purchase.total_cents || purchase.total_cents <= 0) return refundedOfPriceCents;
  return Math.min(heldCents, Math.round((refundedOfPriceCents * heldCents) / purchase.total_cents));
}

// What a refund event newly sent back to the buyer, in the charge's own terms: the event's refunded total less the total it says
// the charge had before (Stripe sends `previous_attributes` with the changed fields), or, when that is missing, less what this
// order's earlier refunds come to once converted. Exact in the first case; within a cent in the second.
function newlyRefundedOfChargeCents(purchase, refundedOfChargeCents, previousRefundedOfChargeCents) {
  const before = Number.isInteger(previousRefundedOfChargeCents) && previousRefundedOfChargeCents >= 0
    ? previousRefundedOfChargeCents
    : chargeTermsOfPriceRefund(purchase, purchase.refunded_amount_cents || 0);
  return Math.max(0, refundedOfChargeCents - before);
}

async function handlePartialRefundWebhookEvent(db, purchase, charge, previousRefundedOfChargeCents = undefined) {
  const refundedOfChargeCents = charge.amount_refunded;
  if (typeof refundedOfChargeCents !== 'number') return;
  // #5139: in terms of the price (see above), so a refund of most of a charge that holds a card charge cannot be recorded
  // as more than the price itself.
  const newRefundedCents = priceTermsOfChargeRefund(purchase, refundedOfChargeCents);
  if (newRefundedCents <= purchase.refunded_amount_cents) return;

  // Same optimistic-concurrency shape as every other guarded purchases
  // write in this file (refunded_at above, paid_out_at elsewhere) -- if a
  // concurrent delivery of an even-newer amount_refunded already landed
  // between this function's own read and this write, this one loses and
  // no-ops; the newer delivery's own read already saw this one's value
  // (or will, on Stripe's automatic retry), so nothing is lost.
  const guard = await db.prepare(
    'UPDATE purchases SET refunded_amount_cents = ? WHERE purchase_id = ? AND refunded_at IS NULL AND refunded_amount_cents = ?',
  ).bind(newRefundedCents, purchase.purchase_id, purchase.refunded_amount_cents).run();
  if (guard.meta.changes === 0) return;

  // #1304: the buyer is told the newly refunded amount. #5139: what really went back to them, which for a charge that holds
  // more than the price is the amount Stripe refunded, less what earlier refunds already sent.
  await notifyBuyerOfRefund(db, purchase, chargeHeldCents(purchase) > purchase.total_cents
    ? newlyRefundedOfChargeCents(purchase, refundedOfChargeCents, previousRefundedOfChargeCents)
    : newRefundedCents - purchase.refunded_amount_cents, { partial: true });

  // #3072: the seller's share shrinks by the same refunded fraction the
  // payout and 1099-K math use -- tell them, whether or not a hosting builder exists.
  const reducedCents = purchaseSellerShareCents(purchase)
    - purchaseSellerShareCents({ ...purchase, refunded_amount_cents: newRefundedCents });
  if (reducedCents > 0) {
    await notifySellerOfSaleChange(db, purchase, (name) =>
      `A sale of "${name}" was partially refunded, so your earnings from it are reduced by ${formatCents(reducedCents)}.`);
  }

  // builder_id can be null (migrations/0062 -- SET NULL on the host
  // builder's self-delete), same guard clawBackPurchaseCommission's own
  // comment explains for the full-refund path.
  if (purchase.total_cents > 0) await settleSellerFraction(db, purchase.purchase_id, { refundedCents: newRefundedCents }); // #5811: the seller's carry, in the same proportion
  if (!purchase.builder_id || purchase.total_cents <= 0) return;

  // #1109's own commission_holds interaction (part of a sale's commission
  // may be escrowed, not yet actually credited to higgles_balance_cents)
  // applies here too -- only claw back what was actually credited, same as
  // clawBackPurchaseCommission. This does NOT shrink an active hold's own
  // amount_cents proportionally -- doing so safely would need to guard
  // against commission_holds' own CHECK (amount_cents > 0) once enough
  // cumulative partial refunds ate through it. That used to be flagged
  // here as a known, accepted residual gap, but #2902 closed it from the
  // other direction instead: releaseOrRevokeHold (worker/lib/
  // commission-caps.js) now independently recomputes the correct
  // proportional-remaining release straight from this same purchase's
  // refunded_amount_cents at release time, not from hold.amount_cents
  // alone, and clawBackPurchaseCommission's own full-refund path already
  // revokes the hold outright regardless of its amount_cents. So every
  // consumer treats hold.amount_cents purely as "the originally escrowed
  // amount" and derives the correct split from the live
  // refunded_amount_cents independently -- leaving amount_cents itself
  // un-shrunk has no incorrect downstream effect, so shrinking it is
  // unneeded, not merely deferred.
  const activeHold = await db.prepare(
    'SELECT amount_cents FROM commission_holds WHERE purchase_id = ? AND released_at IS NULL AND revoked_at IS NULL',
  ).bind(purchase.purchase_id).first();
  const creditedCents = activeHold ? purchase.builder_share_cents - activeHold.amount_cents : purchase.builder_share_cents;
  // #5248: the part of the share under a cent is taken back in the same proportion, cumulatively (the purchase keeps how much
  // has been taken, so a repeated delivery changes nothing). It runs before the cents returns below: a small sale may have
  // nothing but a fraction.
  const fractionTakenUnits = await settlePurchaseFraction(db, purchase.purchase_id, { refundedCents: newRefundedCents, ledgerKind: 'refund' }); // #5912
  if (creditedCents <= 0 && fractionTakenUnits <= 0) return;
  // Clawed back as the DIFFERENCE between two cumulative proportions
  // (rounded against the full refunded total each time), not a per-event
  // delta rounded on its own -- the same cumulative-then-diff shape
  // clawBackPurchaseCommission's own #2247 comment uses for the inverse
  // direction. This keeps repeated partial refunds on the same purchase
  // exactly consistent with each other and with any later full reversal:
  // summing several independently-rounded deltas can drift a cent or two
  // off the "true" proportional total, while re-deriving each cumulative
  // total from scratch and diffing never can.
  const clawbackSoFarCents = creditedCents > 0 ? Math.min(creditedCents, Math.round((creditedCents * purchase.refunded_amount_cents) / purchase.total_cents)) : 0;
  const clawbackTotalCents = creditedCents > 0 ? Math.min(creditedCents, Math.round((creditedCents * newRefundedCents) / purchase.total_cents)) : 0;
  const clawbackCents = Math.max(clawbackTotalCents - clawbackSoFarCents, 0);
  if (clawbackCents <= 0 && fractionTakenUnits <= 0) return;

  if (clawbackCents > 0) {
    await db.batch(withLedgerNote(db, purchase.builder_id, { kind: 'refund', purchaseId: purchase.purchase_id }, [ // #5912
      db.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents - ? WHERE builder_id = ?')
        .bind(clawbackCents, purchase.builder_id),
    ]));
  }
  const template = { name: await purchaseProductName(db, purchase) }; // #3776: the order's own record
  await fireNotification(db, purchase.builder_id,
    `A sale of "${template?.name || 'A product'}" was refunded in part, so ${formatCentsExact(clawbackCents * SHARE_UNITS_PER_CENT + Math.max(fractionTakenUnits, 0), SHARE_UNITS_PER_CENT)} comes off your higgles.`, null, 'orders'); // #4498
}

// #556 (docs/SPEC.md §6): credit-card-type detection at signup, the
// zero-new-vendor half of the registration gate (the other half, real
// government-ID verification via Didit, is #589, worker/lib/didit.js). A
// SetupIntent collects and confirms a card without charging it — Stripe
// doesn't bill for creating one, only for an actual payment_intent charge
// — so this tier costs nothing beyond the Stripe account this app already
// has for seller Connect payouts and checkout.
//
// Now that assertVerified (worker/index.js) actually gates real activity
// on this tier (owner: "force everyone through the new gates, no
// grandfathering in"), a deployment that never sets STRIPE_SECRET_KEY
// (local dev, this test suite, or a fresh install before the platform
// owner adds real keys) would otherwise lock every builder/seller action
// out entirely with no way to clear the gate. Same silent simulated-
// fallback convention this file already uses for real-money purchases and
// seller-payout onboarding when Stripe isn't configured (see
// handleInstancePurchase's own comment, worker/index.js) — `simulated:
// true` tells the frontend to skip loading Stripe.js/collecting a card at
// all and go straight to confirm-card.
export async function handleCardSetupIntent(request, env, db) {
  const user = await requireCurrentUser(request, db);
  // #948: same placement as #839's own precedent (checkRateLimit ahead of
  // the stripeConfigured check) — this is what makes the limiter itself
  // exercisable in a test suite that never configures Stripe at all, and it
  // matches every other authenticated mutation in this file, which all cap
  // near the top regardless of what happens further down.
  await checkRateLimit(db, `card-setup:${user.user_id}`, STRIPE_RATE_LIMIT_MAX);
  if (!stripeConfigured(env)) {
    return json({ clientSecret: null, publishableKey: null, simulated: true });
  }
  const setupIntent = await stripeRequest(env, 'POST', 'setup_intents', {
    'payment_method_types[]': 'card',
    metadata: { userId: user.user_id },
  });
  return json({ clientSecret: setupIntent.client_secret, publishableKey: env.STRIPE_PUBLISHABLE_KEY });
}

// #1072 (owner direction, Control Room 2026-10-01): "one card, one
// account, permanently" -- a PaymentMethod/SetupIntent id alone isn't a
// stable per-card identity (a caller can mint a fresh SetupIntent/
// PaymentMethod from the exact same physical card), but Stripe's own
// card.fingerprint is stable across all of them. migrations/0104's
// card_fingerprints is a dedicated claim table (not a column on users) for
// the same reason owned_avatar_purchases is its own table rather than a
// column (see that migration's own comment) -- INSERT OR IGNORE + an
// unconditional re-read is the same atomic claim idiom this file already
// uses for builders/sellers (see getOrCreateBuilderForUser's own comment,
// worker/lib/builder-profile.js) -- whichever caller's INSERT actually
// lands first wins the claim, and every later caller (this same account
// retrying, or a different account entirely) re-reads the same row rather
// than racing a separate SELECT-then-INSERT against card_fingerprints' own
// PRIMARY KEY. Returns whether this fingerprint is owned by a *different*
// account than `userId` -- false both for a brand-new fingerprint and for
// this same account re-confirming a card it already claimed.
export async function claimCardFingerprint(db, fingerprint, userId) {
  await db.prepare('INSERT OR IGNORE INTO card_fingerprints (fingerprint, user_id) VALUES (?, ?)')
    .bind(fingerprint, userId).run();
  const claim = await db.prepare('SELECT user_id FROM card_fingerprints WHERE fingerprint = ?')
    .bind(fingerprint).first();
  return claim.user_id !== userId;
}

// Reads back the card the frontend just collected/confirmed against the
// SetupIntent above and checks Stripe's own card.funding field — "credit"
// (not "debit"/"prepaid", per SPEC §6's own reasoning that those are too
// accessible to minors to serve as an age signal) is the only path this
// tier accepts. card_funding is recorded either way so a rejected
// debit/prepaid attempt is still visible on the account, not a silent
// no-op the builder has no way to explain to themselves later.
//
// Mirrors handleCardSetupIntent's own simulated fallback when Stripe isn't
// configured — no real card to check, so this tier is granted directly
// (the same "no real Stripe balance to ever hold against" reasoning
// simulated purchases already document) rather than the 400/503 a real
// deployment would ever actually see.
// #3565: the browser reports a refusal Stripe itself returned from
// confirmCardSetup (the server never sees those). Best effort and fail-open:
// the client ignores any failure here. Only Stripe's own short codes are kept.
const CARD_REFUSAL_CODE = /^[a-z0-9_]{1,64}$/;
export async function handleCardRefusal(request, env, db) {
  const user = await requireCurrentUser(request, db);
  await checkRateLimit(db, `card-refusal:${user.user_id}`, STRIPE_RATE_LIMIT_MAX);
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  const clean = (v) => (typeof v === 'string' && CARD_REFUSAL_CODE.test(v) ? v : null);
  const code = clean(body && body.code) || clean(body && body.type) || 'unknown';
  const decline = clean(body && body.declineCode);
  await db.prepare(`
    UPDATE users SET card_refusal_code = ?, card_refusal_decline_code = ?,
      card_refusal_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
      card_refusal_count = card_refusal_count + 1
    WHERE user_id = ?
  `).bind(code, decline, user.user_id).run();
  return json({ ok: true });
}

export async function handleConfirmCard(request, env, db, ctx = null) {
  const user = await requireCurrentUser(request, db);
  // #5320: the operator hears when an account passes the age step for the first time (neither tier held before this call).
  const passedAgeStepBefore = user.trust_tier === 'credit_card' || user.trust_tier === 'id_verified';
  // #948: same placement as #839's own precedent — see handleCardSetupIntent's
  // own comment above.
  await checkRateLimit(db, `confirm-card:${user.user_id}`, STRIPE_RATE_LIMIT_MAX);
  // #954: trust_tier is a one-way ratchet elsewhere in this file (see
  // handleDiditVerificationSession's own "already ID-verified" guard,
  // worker/lib/didit.js, and computeNextLandCap's land_cap_m2 ratchet,
  // worker/index.js) -- id_verified must never be written back down to
  // credit_card just because this endpoint fired again (a stale tab, a
  // retried flow, a direct API call).
  if (!stripeConfigured(env)) {
    await db.prepare(`
      UPDATE users SET card_funding = 'credit',
        trust_tier = CASE WHEN trust_tier = 'id_verified' THEN trust_tier ELSE 'credit_card' END,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_id = ?
    `).bind(user.user_id).run();
    const updated = await db.prepare('SELECT * FROM users WHERE user_id = ?').bind(user.user_id).first();
    // #2430: a concurrent account deletion (self-delete from another
    // session, or escalateExpiredSuspensions' own cascade) landing in the
    // await gap since the UPDATE above can remove this row before this
    // re-SELECT runs -- same race shape #2334/#2354/#2364/#2391/#2392
    // already fixed elsewhere, not an uncaught userFromRow(undefined) crash.
    if (!updated) return json({ error: 'Account no longer exists', code: ERROR_CODES.ACCOUNT_NOT_FOUND }, 404);
    if (!passedAgeStepBefore) ctx?.waitUntil(operatorAlert(env, db, 'age_step', user.user_id));
    return json({ user: userFromRow(updated) });
  }
  // #1072: this used to trust a client-supplied paymentMethodId directly,
  // never checking it against anything -- a GET on any PaymentMethod that
  // exists anywhere in this platform's own connected Stripe account
  // succeeds, so a replayed id (this user's own from a prior session,
  // another user's, or one obtained some other way) granted credit_card
  // trust tier with no real verification at all. Trusting the SetupIntent
  // id instead of the PaymentMethod id closes that: the SetupIntent was
  // created server-side by handleCardSetupIntent above with this specific
  // user's id stamped into its own metadata, and its payment_method is
  // only ever set by Stripe once a real card has actually been confirmed
  // against it -- so this endpoint now derives the PaymentMethod id itself
  // from a resource it already knows belongs to this user, rather than
  // trusting whatever id the caller happens to send.
  const input = await readJson(request);
  const setupIntentId = stringValue(input.setupIntentId, 'setupIntentId');
  const setupIntent = await stripeRequest(env, 'GET', `setup_intents/${encodeURIComponent(setupIntentId)}`);
  if (setupIntent.metadata?.userId !== user.user_id) {
    throw new HttpError('This card verification session does not belong to you.', 403, { code: ERROR_CODES.CARD_CHECK_MISMATCH });
  }
  if (setupIntent.status !== 'succeeded' || !setupIntent.payment_method) {
    throw new HttpError('Card verification is not complete yet.', 400, { code: ERROR_CODES.CARD_CHECK_INCOMPLETE });
  }
  const paymentMethod = await stripeRequest(env, 'GET', `payment_methods/${encodeURIComponent(setupIntent.payment_method)}`);
  const funding = paymentMethod.card?.funding || null;
  const fundingAccepted = funding === 'credit';
  // Only claimed for an otherwise-accepted (real credit) card -- a rejected
  // debit/prepaid attempt never grants the tier in the first place, so
  // there's nothing worth permanently locking the fingerprint against.
  const fingerprint = paymentMethod.card?.fingerprint || null;
  const fingerprintOwnedByAnotherAccount = fundingAccepted && fingerprint
    ? await claimCardFingerprint(db, fingerprint, user.user_id)
    : false;
  const accepted = fundingAccepted && !fingerprintOwnedByAnotherAccount;
  await db.prepare(`
    UPDATE users SET card_funding = ?,
      trust_tier = CASE WHEN trust_tier = 'id_verified' THEN trust_tier WHEN ? THEN 'credit_card' ELSE trust_tier END,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE user_id = ?
  `).bind(funding, accepted ? 1 : 0, user.user_id).run();
  if (fingerprintOwnedByAnotherAccount) {
    throw new HttpError(CARD_ALREADY_USED_MESSAGE, 409);
  }
  if (!accepted) {
    throw new HttpError(cardNotAcceptedMessage(funding), 400);
  }
  const updated = await db.prepare('SELECT * FROM users WHERE user_id = ?').bind(user.user_id).first();
  // #2430: same concurrent-account-deletion race as handleConfirmCard's own
  // re-SELECT above -- a concurrent delete landing in the await gap since
  // the UPDATE can remove this row before this re-SELECT runs.
  if (!updated) return json({ error: 'Account no longer exists', code: ERROR_CODES.ACCOUNT_NOT_FOUND }, 404);
  if (!passedAgeStepBefore) ctx?.waitUntil(operatorAlert(env, db, 'age_step', user.user_id));
  return json({ user: userFromRow(updated) });
}
