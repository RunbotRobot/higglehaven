// #5140 (part of #5126), slice 2: a bank payment while it settles (migration 0276).
//
// A card payment succeeds while the shopper is on the sheet. A bank payment (ACH Direct Debit) is `processing` for up to four
// business days, and for one product nothing is written until the payment is finalized. This keeps one row per bank payment
// so My purchases can list what is on its way and a failure reaches the right person. Nothing here delivers a product or
// pays anyone: the order is made by the usual finalize when Stripe says the payment succeeded, and a failed one makes none.
//
// Every row comes from a PaymentIntent this server created (its metadata says `paymentMethod: 'bank'`, which is only ever
// written with the payment switch on), read either from a signed Stripe webhook or from Stripe itself by id. A cart's one
// payment is a later slice; this handles one product.
import { fireNotification } from './notifications.js';
import { bankPaymentArrivedNotice, bankPaymentFailedNotice } from '../../shared/payment-copy.js';

export const BANK_PAYMENT_STATUSES = ['processing', 'succeeded', 'failed'];
const UNNAMED_PRODUCT = 'A product';
const WAITING_LIST_LIMIT = 20;

export function isBankPaymentIntent(paymentIntent) {
  const meta = paymentIntent?.metadata;
  return typeof paymentIntent?.id === 'string' && meta?.paymentMethod === 'bank' && !!meta.instanceId && !!meta.templateId;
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

// A status may replace another only forwards: `succeeded` is final and always wins; otherwise the event must not be older
// than the newest one already applied (Stripe does not promise delivery order), and a repeat of the same status changes
// nothing. `eventAtS` is the Stripe event's `created` (seconds); 0 is for a caller with no event (the buyer's own finalize
// call), which can therefore create a row but never overrule what a webhook wrote.
const forwardOnly = (incoming) => `bank_payments.status != ${incoming}.status AND bank_payments.status != 'succeeded'
  AND (${incoming}.status = 'succeeded' OR ${incoming}.status_event_at >= bank_payments.status_event_at)`;

// Records where a bank payment stands and, when this call is the one that moved it out of `processing`, tells the buyer.
// Returns null for a payment that is not one of ours by bank (or whose buyer cannot be found), else
// { changed, previousStatus }. Safe to call again with the same event: the second call changes nothing and tells nobody.
export async function recordBankPaymentStatus(db, paymentIntent, status, eventAtS = 0) {
  if (!isBankPaymentIntent(paymentIntent) || !BANK_PAYMENT_STATUSES.includes(status)) return null;
  const meta = paymentIntent.metadata;
  const at = Number.isInteger(eventAtS) && eventAtS > 0 ? eventAtS : 0;
  const previous = await db.prepare('SELECT status, buyer_builder_id, product_name, amount_cents FROM bank_payments WHERE payment_intent_id = ?')
    .bind(paymentIntent.id).first();
  let row = previous;
  if (!row) {
    const buyer = await buyerOf(db, meta);
    if (!buyer) {
      console.error('bank payment has no buyer on record', paymentIntent.id);
      return null;
    }
    const template = await db.prepare('SELECT name FROM catalog_templates WHERE template_id = ?').bind(meta.templateId).first();
    row = {
      buyer_builder_id: buyer.builderId,
      product_name: template?.name || UNNAMED_PRODUCT,
      amount_cents: Number.isInteger(paymentIntent.amount) && paymentIntent.amount >= 0 ? paymentIntent.amount : 0,
      userId: buyer.userId,
    };
  }
  const quantity = /^\d+$/.test(meta.quantity || '') && Number(meta.quantity) >= 1 ? Number(meta.quantity) : 1;
  const written = previous
    ? await db.prepare(`
        UPDATE bank_payments SET status = incoming.status, status_event_at = incoming.status_event_at, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM (SELECT ? AS status, ? AS status_event_at) AS incoming
        WHERE bank_payments.payment_intent_id = ? AND ${forwardOnly('incoming')}
      `).bind(status, at, paymentIntent.id).run()
    : await db.prepare(`
        INSERT INTO bank_payments (payment_intent_id, user_id, buyer_builder_id, product_name, quantity, amount_cents, status, status_event_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(payment_intent_id) DO UPDATE SET status = excluded.status, status_event_at = excluded.status_event_at, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE ${forwardOnly('excluded')}
      `).bind(paymentIntent.id, row.userId, row.buyer_builder_id, row.product_name, quantity, row.amount_cents, status, at).run();
  const changed = (written.meta?.changes ?? 0) > 0;
  const previousStatus = previous?.status ?? null;
  // No silent loss: a payment the buyer left on its way is told when it lands and when it does not. A payment that failed
  // or succeeded without ever being seen as on its way happened while the buyer was at the sheet, which says so itself.
  if (changed && previousStatus === 'processing' && row.buyer_builder_id) {
    const message = status === 'failed' ? bankPaymentFailedNotice(row.product_name, row.amount_cents)
      : status === 'succeeded' ? bankPaymentArrivedNotice(row.product_name) : null;
    if (message) {
      await fireNotification(db, row.buyer_builder_id, message, null, 'purchases')
        .catch((err) => console.error('bank payment notice failed', paymentIntent.id, err));
    }
  }
  return { changed, previousStatus };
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
