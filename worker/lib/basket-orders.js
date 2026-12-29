// #4614 (Basket 4/7, part of #4604): the records behind paying a basket. A basket is paid by one PaymentIntent on the
// platform's own account; what it is paying for is kept here (not in Stripe metadata, which is far too small for twenty
// lines), and the PaymentIntent carries only `basketOrderId`. Lines are snapshots taken at payment creation.

export function newBasketOrderId() {
  return `bko_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
}

// lines: [{ instanceId, templateId, sellerId, landletOwnerBuilderId, productName, buyerLabel, quantity, unitPriceCents,
//           totalCents, commissionCents, builderShareCents, builderShareUnits, platformShareCents, isDigitalGood, isAvatarCategory,
//           isAnimationCategory, shippingCents, shippingFirstCents, shippingAdditionalCents, paymentMethod, cardChargeCents,
//           bankDiscountCents }] in basket order; line numbers are 1.. in that order.
// #5139: a line's `totalCents` stays the price the shares are taken on; with the payment switch on a card payment carries the
// line's share of the card companies' charge on top (`card_charge_cents`). The ORDER's `total_cents` is what its one payment
// charges: the lines' totals, their tax and their card charge (the same number as before with both switches off).
// `tabCollectedCents` (#5814): on an order that collects a tab, what it also charges for orders already written at the sale (their bank
// prices and the tax they were sold with). They are not lines of it; the amount is part of its total and kept on the order.
// `earningsAccountId` (#5924): on an order paid from the buyer's own seller balance, the connected account that is debited. Such an order is
// priced and recorded as a bank payment; this is what says where the money came from. One may be open per account (a unique index), so the
// insert fails, and nothing is written, when another is already being paid.
export async function createBasketOrder(env, { userId, buyerBuilderId = null, lines, tabCollectedCents = 0, earningsAccountId = null }) {
  if (!Array.isArray(lines) || lines.length === 0) throw new Error('A basket order needs at least one line.');
  const basketOrderId = newBasketOrderId();
  // #4812: the order's total is what is charged, goods plus each line's shipping (0 while the switch is off).
  // #5114: plus each line's sales tax (0 while that switch is off), so the one PaymentIntent and the order agree; every seller's Transfer
  // reads the line's total_cents less its commission, never the tax, which stays on the platform's balance for remittance.
  // #5139: and plus each line's share of the card companies' charge (0 while the payment switch is off, and for a bank payment), for
  // the same reason: the order's total is what its one payment charges. A line's own total_cents stays the price the shares are taken on.
  const cents = (value) => (Number.isInteger(value) && value > 0 ? value : 0);
  const cardChargeCents = lines.reduce((sum, l) => sum + cents(l.cardChargeCents), 0);
  const bankDiscountCents = lines.reduce((sum, l) => sum + cents(l.bankDiscountCents), 0);
  const paymentMethod = lines.some((l) => l.paymentMethod === 'bank') ? 'bank' : 'card';
  const totalCents = lines.reduce((sum, l) => sum + l.totalCents + cents(l.taxCents), 0) + cardChargeCents + cents(tabCollectedCents);
  const db = env.DB;
  const statements = [
    db.prepare(`INSERT INTO basket_orders (basket_order_id, user_id, buyer_builder_id, total_cents, payment_method, card_charge_cents, bank_discount_cents, tab_collected_cents, earnings_account_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(basketOrderId, userId, buyerBuilderId, totalCents, paymentMethod, cardChargeCents, bankDiscountCents, cents(tabCollectedCents), earningsAccountId || null),
    ...lines.map((l, i) => db.prepare(`
      INSERT INTO basket_order_lines
        (basket_order_id, line_no, instance_id, template_id, seller_id, landlet_owner_builder_id, product_name, buyer_label,
         quantity, unit_price_cents, total_cents, commission_cents, builder_share_cents, platform_share_cents,
         is_digital_good, is_avatar_category, is_animation_category, shipping_cents, shipping_first_cents, shipping_additional_cents,
         builder_share_units, tax_cents, tax_rate_bps, tax_location_code, card_charge_cents, bank_discount_cents, held,
         seller_share_units, platform_share_units)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(basketOrderId, i + 1, l.instanceId, l.templateId, l.sellerId ?? null, l.landletOwnerBuilderId ?? null,
      l.productName ?? null, l.buyerLabel ?? null, l.quantity, l.unitPriceCents, l.totalCents, l.commissionCents,
      l.builderShareCents, l.platformShareCents, l.isDigitalGood ? 1 : 0, l.isAvatarCategory ? 1 : 0, l.isAnimationCategory ? 1 : 0, l.shippingCents || 0,
      // #4982: the amounts the line was charged with, so a refund can re-split the seller's shipping over the lines that remain.
      Number.isInteger(l.shippingFirstCents) ? l.shippingFirstCents : null, Number.isInteger(l.shippingAdditionalCents) ? l.shippingAdditionalCents : null,
      // #5248: the builder's exact share of the line (NULL if the caller has none: whole cents, no fraction).
      Number.isInteger(l.builderShareUnits) ? l.builderShareUnits : null,
      // #5112: the sales tax the line was charged (0 and NULL until the cart leaf passes a rate).
      Number.isInteger(l.taxCents) && l.taxCents > 0 ? l.taxCents : 0, Number.isInteger(l.taxRateBps) ? l.taxRateBps : null, Number.isInteger(l.taxLocationCode) ? l.taxLocationCode : null,
      // #5139: the line's share of the payment's one card charge (on top of its total), and what a bank payment did not pay.
      cents(l.cardChargeCents), cents(l.bankDiscountCents),
      l.held ? 1 : 0, // #5272: sold as a held sale
      // #5810: under the price model, the line's exact seller and platform shares, locked in like the builder's (NULL before it).
      Number.isInteger(l.sellerShareUnits) ? l.sellerShareUnits : null, Number.isInteger(l.platformShareUnits) ? l.platformShareUnits : null)),
  ];
  await db.batch(statements);
  return { basketOrderId, totalCents };
}

// #4789: this buyer's pending order for exactly these lines (same products, quantities and line totals, in order),
// started in the last few minutes and already holding a PaymentIntent: what a double tap or a retry after a lost
// response should be handed again instead of a second order. Returns { basketOrderId, totalCents, paymentIntentId } or null.
export const BASKET_RETRY_WINDOW_MINUTES = 15;
// #5140: how long an unpaid cart order paid by bank is kept. A bank account that could not be confirmed at once waits on two
// small deposits, which take one to two business days to arrive and which Stripe lets the shopper confirm for ten days, so
// the order is kept (and can be picked up again) until Stripe's own window has closed.
export const BANK_ORDER_WINDOW_MS = 11 * 24 * 60 * 60 * 1000;
// `windowMinutes`: how far back to look. A card order is only ever a double tap or a lost response (minutes); a bank order
// may be waiting on its bank account being confirmed (days), so the checkout passes the longer window for a bank payment.
export async function findPendingBasketOrderForLines(env, { userId, lines, windowMinutes = BASKET_RETRY_WINDOW_MINUTES }) {
  const { results: candidates } = await env.DB.prepare(`
    SELECT basket_order_id, total_cents, payment_intent_id FROM basket_orders
    WHERE user_id = ? AND status = 'pending' AND payment_intent_id IS NOT NULL
      AND earnings_account_id IS NULL -- #5924: an order paid from earnings has no payment to hand back; its own code settles it
      AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
    ORDER BY created_at DESC LIMIT 5
  `).bind(userId, `-${windowMinutes} minutes`).all();
  for (const candidate of candidates) {
    const { results: stored } = await env.DB.prepare(
      'SELECT instance_id, quantity, total_cents, shipping_cents, tax_cents, tax_rate_bps, tax_location_code, card_charge_cents, bank_discount_cents FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no',
    ).bind(candidate.basket_order_id).all();
    const same = stored.length === lines.length
      && stored.every((row, i) => row.instance_id === lines[i].instanceId && row.quantity === lines[i].quantity && row.total_cents === lines[i].totalCents
        && row.shipping_cents === (lines[i].shippingCents || 0) && row.tax_cents === (lines[i].taxCents || 0) // #5114: a changed rate is a different order
        // #5117 (second read of the whole, higglehaven4): the same cents under another rate or location code is a different order too, or the report would keep the old code
        && (row.tax_rate_bps ?? null) === (lines[i].taxRateBps ?? null) && (row.tax_location_code ?? null) === (lines[i].taxLocationCode ?? null)
        && (row.card_charge_cents || 0) === (lines[i].cardChargeCents || 0) // #5139: so is a cart priced on the other side of the payment switch
        && (row.bank_discount_cents || 0) === (lines[i].bankDiscountCents || 0)); // #5140: and one started the other way of paying (a card payment is never handed to a shopper who chose bank)
    if (same) return { basketOrderId: candidate.basket_order_id, totalCents: candidate.total_cents, paymentIntentId: candidate.payment_intent_id };
  }
  return null;
}

export async function attachBasketPaymentIntent(env, basketOrderId, paymentIntentId) {
  await env.DB.prepare(`UPDATE basket_orders SET payment_intent_id = ? WHERE basket_order_id = ? AND status = 'pending'`)
    .bind(paymentIntentId, basketOrderId).run();
}

export async function getBasketOrder(env, basketOrderId) {
  const order = await env.DB.prepare(`SELECT * FROM basket_orders WHERE basket_order_id = ?`).bind(basketOrderId).first();
  if (!order) return null;
  const { results } = await env.DB.prepare(`SELECT * FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no`)
    .bind(basketOrderId).all();
  return { order, lines: results };
}

// Pending -> paid, once. Returns true only for the call that made the change, so a retried webhook does not repeat it.
export async function markBasketOrderPaid(env, basketOrderId) {
  const r = await env.DB.prepare(`
    UPDATE basket_orders SET status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE basket_order_id = ? AND status = 'pending'
  `).bind(basketOrderId).run();
  return (r.meta?.changes ?? 0) > 0;
}

// #5140: this buyer's unpaid cart orders paid by bank that hold any of these placed products (`instanceIds`) or, for a product
// a buyer owns only once wherever it was placed, the product itself (`ownedOnceTemplateIds`), newest first: the payments that
// could still be completed for something a new checkout is about to charge for. At most five; an order past the bank window
// has been or will be closed by the sweep.
export async function pendingBankOrdersHolding(env, { userId, instanceIds = [], ownedOnceTemplateIds = [], nowMs = Date.now() }) {
  if (!instanceIds.length && !ownedOnceTemplateIds.length) return [];
  const marks = (values) => values.map(() => '?').join(',');
  const matches = [
    ...(instanceIds.length ? [`l.instance_id IN (${marks(instanceIds)})`] : []),
    ...(ownedOnceTemplateIds.length ? [`l.template_id IN (${marks(ownedOnceTemplateIds)})`] : []),
  ].join(' OR ');
  const { results } = await env.DB.prepare(`
    SELECT o.basket_order_id, o.payment_intent_id, o.total_cents FROM basket_orders o
    WHERE o.user_id = ? AND o.status = 'pending' AND o.payment_method = 'bank' AND o.payment_intent_id IS NOT NULL AND o.created_at > ?
      AND o.earnings_account_id IS NULL -- #5924: priced as a bank payment, but it is no bank payment (worker/lib/earnings-checkout.js settles it)
      AND EXISTS (SELECT 1 FROM basket_order_lines l WHERE l.basket_order_id = o.basket_order_id AND (${matches}))
    ORDER BY o.created_at DESC LIMIT 5
  `).bind(userId, new Date(nowMs - BANK_ORDER_WINDOW_MS).toISOString(), ...instanceIds, ...ownedOnceTemplateIds).all();
  return results;
}

// Pending -> cancelled, once (an order that has been paid in the meantime is left alone).
export async function cancelPendingBasketOrder(env, basketOrderId) {
  await env.DB.prepare(`UPDATE basket_orders SET status = 'cancelled' WHERE basket_order_id = ? AND status = 'pending'`).bind(basketOrderId).run();
}

// #5924: whether this order line belongs to a cart that was paid from the buyer's own seller earnings. The order is the one place that
// says so (`earnings_account_id`); a line outside a cart never was.
export async function paidFromEarnings(db, purchase) {
  if (!purchase?.basket_order_id) return false;
  const order = await db.prepare('SELECT earnings_account_id FROM basket_orders WHERE basket_order_id = ?').bind(purchase.basket_order_id).first();
  return !!order?.earnings_account_id;
}
