// #5140 (part of #5126), slice 2: a bank payment while it settles (migration 0277).
//
// A card payment succeeds while the shopper is on the sheet. A bank payment (ACH Direct Debit) is `processing` for up to four
// business days, and for one product nothing is written until the payment is finalized. This keeps one row per bank payment
// so My purchases can list what is on its way and a failure reaches the right person. Nothing here delivers a product or
// pays anyone: the order is made by the usual finalize when Stripe says the payment succeeded, and a failed one makes none.
//
// Every row comes from a PaymentIntent this server created (its metadata says `paymentMethod: 'bank'`, which is only ever
// written with the payment switch on), read either from a signed Stripe webhook or from Stripe itself by id. One product's
// payment carries the product in its metadata; a cart's one payment carries only its order's id, and what it pays for is
// read from the order (slice 3).
import { fireNotification } from './notifications.js';
import { bankPaymentArrivedNotice, bankPaymentFailedNotice } from '../../shared/payment-copy.js';

export const BANK_PAYMENT_STATUSES = ['processing', 'succeeded', 'failed'];
const UNNAMED_PRODUCT = 'A product';
const WAITING_LIST_LIMIT = 20;

export function isBankPaymentIntent(paymentIntent) {
  const meta = paymentIntent?.metadata;
  return typeof paymentIntent?.id === 'string' && meta?.paymentMethod === 'bank'
    && ((!!meta.instanceId && !!meta.templateId) || !!meta.basketOrderId);
}

// Which account is paying: the one locked into the payment when it was created, or the account behind the buyer's builder
// profile for a payment that carries only that.
async function buyerOf(db, meta) {
  const builderId = meta.buyerBuilderId || null;
  if (meta.buyerUserId) return { userId: meta.buyerUserId, builderId };
  if (!builderId) return null;
  const row = await db.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(builderId).first();
  return row?.user_id ? { userId: row.user_id, builderId } : null;
}

// A status may replace another only forwards: `succeeded` is final and always wins; otherwise the event must be newer
// than the newest one already applied (Stripe does not promise delivery order), and a repeat of the same status changes
// nothing. Two events in the same second: the one that ended the payment wins, so `failed` may replace `processing` on a
// tie and `processing` may not replace `failed` (a retried debit is always a later second). `eventAtS` is the Stripe
// event's `created` (seconds); 0 is for a caller with no event (the buyer's own finalize call), which can therefore create
// a row but never overrule what a webhook wrote.
// Two states stand outside that ordering (migration 0280). `started` is a payment made and not yet on its way: nothing has
// been heard about it, so whatever is heard first applies. `cancelled` is a payment this server cancelled at Stripe, which
// can go nowhere after that: it is final, like `succeeded`.
const forwardOnly = (incoming) => `bank_payments.status != ${incoming}.status AND bank_payments.status NOT IN ('succeeded', 'cancelled')
  AND (${incoming}.status = 'succeeded' OR bank_payments.status = 'started' OR ${incoming}.status_event_at > bank_payments.status_event_at
    OR (${incoming}.status = 'failed' AND ${incoming}.status_event_at = bank_payments.status_event_at))`;

// What a new row says the payment is for. One product: the product named in the payment. A cart: its order's first line and
// how many lines it has, read from the order this payment belongs to (null if it is not that order's payment).
async function describePayment(db, paymentIntent) {
  const meta = paymentIntent.metadata;
  const amountCents = Number.isInteger(paymentIntent.amount) && paymentIntent.amount >= 0 ? paymentIntent.amount : 0;
  if (meta.basketOrderId) {
    const order = await db.prepare('SELECT user_id, buyer_builder_id, payment_intent_id FROM basket_orders WHERE basket_order_id = ?').bind(meta.basketOrderId).first();
    if (!order || order.payment_intent_id !== paymentIntent.id) return null;
    const first = await db.prepare('SELECT product_name FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no LIMIT 1').bind(meta.basketOrderId).first();
    const { n } = await db.prepare('SELECT count(*) AS n FROM basket_order_lines WHERE basket_order_id = ?').bind(meta.basketOrderId).first();
    return { userId: order.user_id, builderId: order.buyer_builder_id || null, basketOrderId: meta.basketOrderId, instanceId: null, templateId: null, productName: first?.product_name || UNNAMED_PRODUCT, productCount: Math.max(1, n), quantity: 1, amountCents };
  }
  const buyer = await buyerOf(db, meta);
  if (!buyer) return null;
  const template = await db.prepare('SELECT name FROM catalog_templates WHERE template_id = ?').bind(meta.templateId).first();
  const quantity = /^\d+$/.test(meta.quantity || '') && Number(meta.quantity) >= 1 ? Number(meta.quantity) : 1;
  return { userId: buyer.userId, builderId: buyer.builderId, basketOrderId: null, instanceId: meta.instanceId, templateId: meta.templateId, productName: template?.name || UNNAMED_PRODUCT, productCount: 1, quantity, amountCents };
}

// Records where a bank payment stands and, when this call is the one that ended it, tells the buyer. Returns null for a
// payment that is not one of ours by bank (or whose buyer cannot be found), else { changed, previousStatus }. Safe to call
// again with the same event: the second call changes nothing and tells nobody.
export async function recordBankPaymentStatus(db, paymentIntent, status, eventAtS = 0) {
  if (!isBankPaymentIntent(paymentIntent) || !BANK_PAYMENT_STATUSES.includes(status)) return null;
  const at = Number.isInteger(eventAtS) && eventAtS > 0 ? eventAtS : 0;
  const previous = await db.prepare('SELECT status, user_id, buyer_builder_id, basket_order_id, product_name, product_count, amount_cents FROM bank_payments WHERE payment_intent_id = ?')
    .bind(paymentIntent.id).first();
  let told = previous;
  let written;
  if (previous) {
    written = await db.prepare(`
      UPDATE bank_payments SET status = incoming.status, status_event_at = incoming.status_event_at, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      FROM (SELECT ? AS status, ? AS status_event_at) AS incoming
      WHERE bank_payments.payment_intent_id = ? AND ${forwardOnly('incoming')}
    `).bind(status, at, paymentIntent.id).run();
  } else {
    const described = await describePayment(db, paymentIntent);
    if (!described) {
      console.error('bank payment has no buyer or order on record', paymentIntent.id);
      return null;
    }
    told = { user_id: described.userId, buyer_builder_id: described.builderId, basket_order_id: described.basketOrderId, product_name: described.productName, product_count: described.productCount, amount_cents: described.amountCents };
    written = await db.prepare(`
      INSERT INTO bank_payments (payment_intent_id, user_id, buyer_builder_id, basket_order_id, instance_id, template_id, product_name, product_count, quantity, amount_cents, status, status_event_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(payment_intent_id) DO UPDATE SET status = excluded.status, status_event_at = excluded.status_event_at, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE ${forwardOnly('excluded')}
    `).bind(paymentIntent.id, described.userId, described.builderId, described.basketOrderId, described.instanceId, described.templateId, described.productName, described.productCount, described.quantity, described.amountCents, status, at).run();
  }
  const changed = (written.meta?.changes ?? 0) > 0;
  const previousStatus = previous?.status ?? null;
  // A cart's products would otherwise sit in the cart for the days its payment settles, where they could be paid for a second
  // time. So they leave the cart when its payment is first on its way (as they do when a card payment succeeds), and a
  // payment that then fails puts back exactly what it took (never over a line the shopper has added again since; the cap
  // on a cart's size is for adding, so what a failed payment returns is returned whatever the cart holds by then).
  if (changed && told.basket_order_id) {
    if (status === 'processing') {
      await db.prepare('DELETE FROM basket_lines WHERE user_id = ? AND instance_id IN (SELECT instance_id FROM basket_order_lines WHERE basket_order_id = ?)')
        .bind(told.user_id, told.basket_order_id).run();
    } else if (status === 'failed' && previousStatus === 'processing') {
      await db.prepare('INSERT OR IGNORE INTO basket_lines (user_id, instance_id, quantity) SELECT ?, instance_id, quantity FROM basket_order_lines WHERE basket_order_id = ?')
        .bind(told.user_id, told.basket_order_id).run();
    }
  }
  // No silent loss: whichever call ends a bank payment tells the buyer how it ended, whatever the row said before (it may
  // never have been seen on its way: that delivery can be the one that was lost). The price is that a payment that fails
  // while the buyer is still on the sheet says so twice, there and here. `changed` keeps it to once per ending.
  if (changed && told.buyer_builder_id && status !== 'processing') {
    const more = (told.product_count ?? 1) - 1;
    const message = status === 'failed'
      ? bankPaymentFailedNotice(told.product_name, told.amount_cents, { moreCount: more, inCart: !!told.basket_order_id })
      : bankPaymentArrivedNotice(told.product_name, more);
    await fireNotification(db, told.buyer_builder_id, message, null, 'purchases')
      .catch((err) => console.error('bank payment notice failed', paymentIntent.id, err));
  }
  return { changed, previousStatus };
}

// #5140 (migration 0280): a bank payment for ONE product, recorded the moment it is made and before anything is known of it,
// so that a later purchase of the same product can find it (worker/lib/bank-payment-guard.js). A cart's payment has its
// order row for that and gets no `started` row. Written from what the checkout itself knows, never from Stripe's answer.
// A payment already recorded (the same payment handed back by Stripe for a retried request) is left as it is.
export async function recordStartedBankPayment(db, { paymentIntentId, userId, builderId = null, instanceId, templateId = null, productName, quantity, amountCents }) {
  if (!paymentIntentId || !userId || !instanceId) return;
  await db.prepare(`
    INSERT OR IGNORE INTO bank_payments (payment_intent_id, user_id, buyer_builder_id, instance_id, template_id, product_name, quantity, amount_cents, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'started')
  `).bind(paymentIntentId, userId, builderId, instanceId, templateId, productName || UNNAMED_PRODUCT, Number.isInteger(quantity) && quantity >= 1 ? quantity : 1, Number.isInteger(amountCents) && amountCents >= 0 ? amountCents : 0).run();
}

const marks = (values) => values.map(() => '?').join(',');

// This buyer's one-product bank payments that were made and never heard of again, for any of these placed products
// (`instanceIds`) or, for a product a buyer owns only once wherever it was placed, for the product itself
// (`ownedOnceTemplateIds`), newest first: the ones that could still be completed beside a payment made now. At most five;
// older ones are the sweep's.
export async function startedBankPaymentsFor(db, userId, { instanceIds = [], ownedOnceTemplateIds = [] } = {}) {
  if (!userId || (!instanceIds.length && !ownedOnceTemplateIds.length)) return [];
  const matches = [
    ...(instanceIds.length ? [`instance_id IN (${marks(instanceIds)})`] : []),
    ...(ownedOnceTemplateIds.length ? [`template_id IN (${marks(ownedOnceTemplateIds)})`] : []),
  ].join(' OR ');
  const { results } = await db.prepare(`
    SELECT payment_intent_id, instance_id, quantity, amount_cents FROM bank_payments
    WHERE user_id = ? AND status = 'started' AND (${matches}) ORDER BY created_at DESC LIMIT 5
  `).bind(userId, ...instanceIds, ...ownedOnceTemplateIds).all();
  return results;
}

// Whether this buyer has a bank payment recorded as on its way that pays for any of these products: a one-product
// payment for the product, or a cart's payment with a line for it. For a product that can be bought again this is the
// shopper's own business (it is listed in My purchases); for one a buyer owns only once it means a second payment would
// buy nothing, and the ownership check cannot see it yet because nothing is owned until the payment arrives.
export async function bankPaymentOnItsWayFor(db, userId, templateIds) {
  if (!userId || !templateIds.length) return false;
  const row = await db.prepare(`
    SELECT 1 AS found FROM bank_payments b
    WHERE b.user_id = ? AND b.status = 'processing' AND (
      b.template_id IN (${marks(templateIds)})
      OR EXISTS (SELECT 1 FROM basket_order_lines l WHERE l.basket_order_id = b.basket_order_id AND l.template_id IN (${marks(templateIds)}))
    ) LIMIT 1
  `).bind(userId, ...templateIds, ...templateIds).first();
  return !!row;
}

// started -> cancelled, once, after Stripe has cancelled the payment (or says it already is). Tells nobody: nothing was on
// its way and nothing was paid. A row that has moved on in the meantime is left alone.
export async function markBankPaymentCancelled(db, paymentIntentId) {
  await db.prepare(`UPDATE bank_payments SET status = 'cancelled', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE payment_intent_id = ? AND status = 'started'`)
    .bind(paymentIntentId).run();
}

// The statement that lists an account's bank payments still on their way, for My purchases (newest first). One that already
// has its order is left out whatever its row says, so a missed status write can never show a paid order as still waiting.
export function waitingBankPaymentsStatement(db, userId) {
  return db.prepare(`
    SELECT b.product_name, b.product_count, b.quantity, b.amount_cents, b.created_at
    FROM bank_payments b
    WHERE b.user_id = ? AND b.status = 'processing'
      AND NOT EXISTS (SELECT 1 FROM purchases p WHERE p.payment_intent_id = b.payment_intent_id)
    ORDER BY b.created_at DESC, b.payment_intent_id DESC LIMIT ?
  `).bind(userId, WAITING_LIST_LIMIT);
}

// What My purchases is given for each: no payment id, nothing of the bank account (this server never has it).
export function waitingBankPaymentFromRow(row) {
  return {
    productName: row.product_name,
    productCount: row.product_count,
    quantity: row.quantity,
    amountCents: row.amount_cents,
    startedAt: row.created_at,
  };
}
