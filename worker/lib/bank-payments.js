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
import { bankPaymentArrivedNotice, bankPaymentFailedNotice, BANK_FAILED_EARLY_USE_ENDED } from '../../shared/payment-copy.js';
import { grantEarlyUse, endEarlyUse, hasOpenEarlyUse } from './bank-early-use.js'; // #5141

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
export async function recordBankPaymentStatus(db, paymentIntent, status, eventAtS = 0, { quiet = false } = {}) {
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
  // #5141: the stock this payment pays for follows where the payment stands. On its way: held (so nobody else is sold the
  // unit in the days it takes). Failed: given back. Arrived: whatever its orders did not consume is given back (they are
  // written before this is called; were they not, giving it back first and taking it again with the order comes to the
  // same). Each step keeps its own record and may be repeated, so it also runs for a delivery that changed nothing here but
  // repeats where the payment already stands: a hold that failed the first time is then made by the redelivery. A stale
  // event (an old `processing` after a `failed`, anything after `succeeded`) is neither, and touches nothing.
  // The same goes for an avatar or animation the buyer may use while the payment is on its way (worker/lib/bank-early-use.js):
  // granted when it is on its way, and ended with the payment, when whatever no order backs leaves what they own.
  // A step that throws must not cost the buyer their notice (only the call that moves the row sends it), so its error is
  // kept and thrown at the end: the caller's delivery then fails and its redelivery repeats the steps.
  const standsAt = changed ? status : previousStatus;
  let earlyUseWithdrawn = 0;
  let stepError = null;
  if (standsAt === status) {
    try {
      if (status === 'processing') {
        await holdStockForBankPayment(db, paymentIntent);
        await grantEarlyUse(db, paymentIntent, { userId: told.user_id, builderId: told.buyer_builder_id });
      } else {
        await releaseStockHolds(db, paymentIntent.id);
        earlyUseWithdrawn = await endEarlyUse(db, paymentIntent.id);
      }
    } catch (err) {
      stepError = err;
      // The withdrawal still to come (on the redelivery) is told now, with the failure, since nothing tells it later.
      if (status === 'failed' && await hasOpenEarlyUse(db, paymentIntent.id).catch(() => false)) earlyUseWithdrawn = 1;
    }
  }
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
  // `quiet` (#5141): the caller has already told the buyer how an arrived payment ended (it was refunded at once because its
  // seller was stopped), so "arrived and your order is placed" is not said. A failure is always said.
  if (changed && told.buyer_builder_id && status !== 'processing' && !(quiet && status === 'succeeded')) {
    const more = (told.product_count ?? 1) - 1;
    // No silent loss: a failure that took back what the buyer could use while the payment was on its way says so.
    const message = status === 'failed'
      ? `${bankPaymentFailedNotice(told.product_name, told.amount_cents, { moreCount: more, inCart: !!told.basket_order_id })}${earlyUseWithdrawn > 0 ? ` ${BANK_FAILED_EARLY_USE_ENDED}` : ''}`
      : bankPaymentArrivedNotice(told.product_name, more);
    await fireNotification(db, told.buyer_builder_id, message, null, 'purchases')
      .catch((err) => console.error('bank payment notice failed', paymentIntent.id, err));
  }
  if (stepError) throw stepError;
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

// #5141 (migration 0286): stock held while a bank payment is on its way.
//
// What the payment pays for, as [{ templateId, quantity }] with one entry per product: one product from the payment's own
// metadata, a cart from its order's lines (two placed copies of one product are one entry).
async function productsPaidFor(db, paymentIntent) {
  const meta = paymentIntent.metadata;
  if (meta.basketOrderId) {
    const { results } = await db.prepare(
      'SELECT template_id AS templateId, SUM(quantity) AS quantity FROM basket_order_lines WHERE basket_order_id = ? AND template_id IS NOT NULL GROUP BY template_id',
    ).bind(meta.basketOrderId).all();
    return results.filter((row) => row.quantity > 0);
  }
  const quantity = /^\d+$/.test(meta.quantity || '') && Number(meta.quantity) >= 1 ? Number(meta.quantity) : 1;
  return meta.templateId ? [{ templateId: meta.templateId, quantity }] : [];
}

// Takes the paid quantity of each product with a stock count out of stock and records it, once per payment and product
// however often it is called. Each product is one batch: the row is written with what can be taken (the lesser of what is
// paid for and what is left), the stock is reduced by exactly that, and the row is marked applied. A second call finds the row
// and changes nothing. A product with no stock count (unlimited) gets no row. Nothing else happens when this takes a
// product to zero: it is refused to everyone else as sold out, and what a sale that sells a product out does to its placed
// copies waits for the order (worker/lib/purchase-creation.js), because this payment may still fail.
export async function holdStockForBankPayment(db, paymentIntent) {
  for (const { templateId, quantity } of await productsPaidFor(db, paymentIntent)) {
    await db.batch([
      db.prepare(`
        INSERT INTO bank_stock_holds (payment_intent_id, template_id, quantity)
        SELECT ?, template_id, MIN(?, stock_quantity) FROM catalog_templates WHERE template_id = ? AND stock_quantity IS NOT NULL
        ON CONFLICT (payment_intent_id, template_id) DO NOTHING
      `).bind(paymentIntent.id, quantity, templateId),
      db.prepare(`
        UPDATE catalog_templates
        SET stock_quantity = stock_quantity - (SELECT quantity FROM bank_stock_holds WHERE payment_intent_id = ? AND template_id = ? AND applied = 0)
        WHERE template_id = ? AND stock_quantity IS NOT NULL
          AND EXISTS (SELECT 1 FROM bank_stock_holds WHERE payment_intent_id = ? AND template_id = ? AND applied = 0)
      `).bind(paymentIntent.id, templateId, templateId, paymentIntent.id, templateId),
      db.prepare('UPDATE bank_stock_holds SET applied = 1 WHERE payment_intent_id = ? AND template_id = ? AND applied = 0')
        .bind(paymentIntent.id, templateId),
    ]);
  }
}

// Gives back whatever this payment still holds and forgets it: all of it when the payment failed, and what no order consumed
// when it arrived (a cart line that could not be bought by then). One batch, so a second call finds nothing. A product that
// has become unlimited since, or is gone, gets nothing back.
// `onlyIfEnded` is for the sweep, which acts on what it read a moment ago: both statements then also require that the
// payment's own record still says it has ended, so a payment tried again in that moment keeps the hold it has just made.
export async function releaseStockHolds(db, paymentIntentId, { onlyIfEnded = false } = {}) {
  const ended = onlyIfEnded
    ? " AND EXISTS (SELECT 1 FROM bank_payments b WHERE b.payment_intent_id = ? AND b.status IN ('succeeded', 'failed', 'cancelled'))"
    : '';
  const also = onlyIfEnded ? [paymentIntentId] : [];
  await db.batch([
    db.prepare(`
      UPDATE catalog_templates
      SET stock_quantity = stock_quantity + (SELECT quantity FROM bank_stock_holds h WHERE h.payment_intent_id = ? AND h.template_id = catalog_templates.template_id AND h.applied = 1)
      WHERE stock_quantity IS NOT NULL
        AND template_id IN (SELECT template_id FROM bank_stock_holds WHERE payment_intent_id = ? AND applied = 1 AND quantity > 0)${ended}
    `).bind(paymentIntentId, paymentIntentId, ...also),
    db.prepare(`DELETE FROM bank_stock_holds WHERE payment_intent_id = ?${ended}`).bind(paymentIntentId, ...also),
  ]);
}

// A hold whose payment has not ended long after any bank payment does (the sweep, worker/lib/bank-payment-sweeps.js): what
// it holds goes back on sale and the row is KEPT with nothing in it. Kept, so that the payment being read as on its way
// again does not take the stock a second time; with nothing in it, an order that does arrive takes its quantity from stock
// like a card payment's (floored at zero), and the row goes when the payment ends. Returns how many units went back.
export async function expireStockHolds(db, paymentIntentId, madeBeforeIso) {
  const old = 'payment_intent_id = ? AND applied = 1 AND quantity > 0 AND created_at < ?';
  const [given] = await db.batch([
    db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS units FROM bank_stock_holds WHERE ${old}`).bind(paymentIntentId, madeBeforeIso),
    db.prepare(`
      UPDATE catalog_templates
      SET stock_quantity = stock_quantity + (SELECT quantity FROM bank_stock_holds h WHERE h.template_id = catalog_templates.template_id AND h.${old})
      WHERE stock_quantity IS NOT NULL AND template_id IN (SELECT template_id FROM bank_stock_holds WHERE ${old})
    `).bind(paymentIntentId, madeBeforeIso, paymentIntentId, madeBeforeIso),
    db.prepare(`UPDATE bank_stock_holds SET quantity = 0 WHERE ${old}`).bind(paymentIntentId, madeBeforeIso),
  ]);
  return given.results?.[0]?.units ?? 0;
}

// The two statements an order's own batch runs in place of a plain "take `quantity` out of stock" (writePurchaseRow): what
// this payment already holds for the product is consumed first and only the rest is taken from stock, floored at zero as
// before. For a payment with no hold (every card payment) the first statement is exactly the plain one and the second
// changes nothing.
export function consumeStockStatements(db, { paymentIntentId, templateId, quantity }) {
  const held = '(SELECT quantity FROM bank_stock_holds WHERE payment_intent_id = ? AND template_id = ? AND applied = 1)';
  return [
    db.prepare(`UPDATE catalog_templates SET stock_quantity = MAX(stock_quantity - MAX(? - COALESCE(${held}, 0), 0), 0) WHERE template_id = ?`)
      .bind(quantity, paymentIntentId ?? '', templateId, templateId),
    db.prepare('UPDATE bank_stock_holds SET quantity = MAX(quantity - ?, 0) WHERE payment_intent_id = ? AND template_id = ? AND applied = 1')
      .bind(quantity, paymentIntentId ?? '', templateId),
  ];
}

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
    SELECT b.product_name, b.product_count, b.quantity, b.amount_cents, b.created_at,
      EXISTS (SELECT 1 FROM bank_early_grants g WHERE g.payment_intent_id = b.payment_intent_id AND g.ended_at IS NULL AND g.applied = 1) AS usable_now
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
    // #5141: an avatar or animation in it is already the buyer's to use (worker/lib/bank-early-use.js).
    usableNow: !!row.usable_now,
  };
}
