// #5905 (slice 1): the admin dashboard's Orders read. The owner, after refunding an order: "I would like an orders tab in the admin dashboard that
// breaks this down clearly." Two reads, both admin or look-only, both changing nothing:
//   GET /auth/admin-orders?q=   the newest orders, found by order code, product, seller or buyer username (or an order's id)
//   GET /auth/admin-order?id=   one order's breakdown in dollars, every line labelled, from the order's own stored columns
//
// Built for today's size ("An admin tool is built for today's size"): the list returns the newest ADMIN_ORDERS_LIMIT rows that match and
// says how many matched; at a few thousand orders it must be paged by a cursor on created_at, which is the place a bigger table breaks.
//
// The breakdown never works money out a second way. Stored figures are shown as stored (marked `stored`). The only figures worked out here
// are the ones a refund works out, and they come from the same functions the refund uses (refundAmountCents, cardChargeKeptOnRefund in
// worker/lib/refund-amounts.js), marked `worked_out`, so a line that did not come from a column says so. Never returned: a shipping
// address, a tracking number, a delivery token, any email, a card detail.
import { json, HttpError } from './http.js';
import { requireAdminOrViewer } from './auth.js';
import { refundAmountCents } from './purchase-record.js';
import { cardChargeKeptOnRefund } from './refund-amounts.js';

export const ADMIN_ORDERS_LIMIT = 200;

const whole = (value) => (Number.isInteger(value) ? value : 0);

// The money lines of one stored order. `line(label, cents, source)`: every line has its label, whole cents and where the figure came from.
const line = (key, label, cents, source = 'stored') => ({ key, label, cents, source });

// The breakdown of one purchases row (as selected by ORDER_SQL). Pure: no database, no clock.
export function orderBreakdown(row) {
  const price = whole(row.total_cents);
  const tax = whole(row.tax_cents);
  const cardCharge = whole(row.card_charge_cents);
  const commission = whole(row.commission_cents);
  const builder = whole(row.builder_share_cents);
  const platform = whole(row.platform_share_cents);
  const method = row.payment_intent_id ? (row.payment_method === 'bank' ? 'bank' : 'card') : null;

  // What the buyer paid: the price the shares are taken on, the sales tax and, for a card, the charge a card adds. Their sum is what the
  // payment was made for (worker/lib/purchase-creation.js: chargeCents = totalCents + cardChargeCents + taxCents).
  const paid = [line('price', 'Price', price)];
  if (tax > 0) paid.push(line('tax', 'Sales tax', tax));
  if (cardCharge > 0) paid.push(line('card_charge', 'What a card added (the card companies\' charge)', cardCharge));
  const chargedCents = price + tax + cardCharge;
  if (whole(row.bank_discount_cents) > 0) paid.push(line('bank_discount', 'Saved by paying by bank (already out of the price above)', whole(row.bank_discount_cents)));

  // Where the price went: the seller is sent the price less the commission; the commission is the builder's share and higglehaven's.
  const shares = [
    line('seller', 'Seller (the price less the commission)', price - commission),
    line('builder', 'Builder (the lándlet it stood on)', builder),
    line('platform', 'higglehaven', platform),
  ];
  const sharesAddUp = price - commission + builder + platform === price;
  if (row.stripe_fee_cents != null) shares.push(line('stripe_fee', 'What the payment provider kept as its fee', whole(row.stripe_fee_cents)));

  const out = {
    purchaseId: row.purchase_id,
    orderCode: row.order_code ?? null,
    product: row.product_name ?? null,
    quantity: whole(row.quantity),
    method,
    paid: { lines: paid, chargedCents },
    shares: { lines: shares, addUp: sharesAddUp },
    states: orderStates(row),
  };
  // #5905 slice 2b: the actions the old Purchases (admin fallback) panel had, for the one case they exist for: an order whose seller deleted
  // their account (an ordinary order's refund and shipping are the seller's own, in their own screen). The same two rules the routes check
  // (handlePurchaseRefund, handleMarkShipped), only to say which button is live; the server still decides.
  if (row.seller_gone) {
    out.sellerGone = true;
    out.actions = {
      refund: !row.refunded_at,
      markShipped: !row.refunded_at && !row.shipped_at && !row.is_digital_good && !!row.payment_intent_id,
    };
  }

  if (row.refunded_at) {
    const grossCents = Number.isInteger(row.refund_gross_cents) ? row.refund_gross_cents : price;
    const refundCents = refundAmountCents(grossCents);
    const sentBack = row.payment_intent_id ? refundCents + tax : 0;
    const kept = row.payment_intent_id ? cardChargeKeptOnRefund(row, { grossCents, refundCents }) : 0;
    const lines = [
      line('gross', 'The amount the refund is worked out from', grossCents, 'worked_out'),
      line('sent_back', 'Sent back to the buyer: 99% of it, and all the sales tax', sentBack, 'worked_out'),
    ];
    if (row.payment_intent_id) {
      lines.push(line('not_back', 'Did not come back to the buyer', Math.max(0, chargedCents - sentBack), 'worked_out'));
      if (kept > 0) lines.push(line('card_companies_keep', 'Of that, what the card companies keep', kept, 'worked_out'));
    }
    if (row.platform_refund_cents != null) lines.push(line('platform_refund', 'Repaid from higglehaven\'s own balance', whole(row.platform_refund_cents)));
    out.refund = { refundedAt: row.refunded_at, lines };
  }
  if (whole(row.refunded_amount_cents) > 0) {
    out.stripeRefundedCents = whole(row.refunded_amount_cents); // Stripe's own running total refunded, for a part refund made outside the app too
  }
  return out;
}

// The states an order is in, in words an owner reads, from its own columns.
export function orderStates(row) {
  const states = [];
  if (row.refunded_at) states.push('refunded');
  else if (whole(row.refunded_amount_cents) > 0) states.push('part refunded');
  else states.push(row.payment_intent_id ? 'paid' : (row.tab_id ? 'on a tab' : 'no payment (free)'));
  if (row.tab_id && !row.tab_collected_at && !row.payment_intent_id) states.push('tab not yet collected');
  if (row.shipped_at) states.push('shipped');
  if (row.delivery_confirmed_at) states.push('delivery confirmed');
  if (row.paid_out_at) states.push('seller paid out');
  else if (row.stripe_transfer_id) states.push('sent to the seller');
  if (row.seller_gone) states.push('seller account deleted');
  if (row.last_dispute_event_at) states.push(row.pre_dispute_refunded_amount_cents != null ? 'dispute: money withdrawn' : 'dispute');
  return states;
}

const ORDER_SELECT = `
  SELECT p.purchase_id, p.order_code, p.product_name, p.product_kind, p.quantity, p.total_cents, p.commission_cents, p.builder_share_cents,
         p.platform_share_cents, p.tax_cents, p.card_charge_cents, p.bank_discount_cents, p.payment_method, p.payment_intent_id,
         p.stripe_fee_cents, p.refunded_at, p.refund_gross_cents, p.refunded_amount_cents, p.platform_refund_cents,
         p.pre_dispute_refunded_amount_cents, p.last_dispute_event_at, p.shipped_at, p.delivery_confirmed_at, p.paid_out_at,
         p.stripe_transfer_id, p.seller_share_units, p.is_digital_good, p.tab_id, p.tab_collected_at, p.created_at,
         (p.seller_id IS NOT NULL AND p.seller_id NOT IN (SELECT seller_id FROM sellers)) AS seller_gone,
         COALESCE(su.username, p.seller_name) AS seller_label, bu.username AS buyer_username
  FROM purchases p
  LEFT JOIN users su ON su.user_id = p.seller_user_id
  LEFT JOIN users bu ON bu.user_id = p.buyer_user_id
`;

export async function handleAdminOrders(request, db, url) {
  await requireAdminOrViewer(request, db);
  const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const conditions = [];
  if (q) conditions.push(`(p.purchase_id = ?1 OR p.order_code = ?1 OR p.product_name LIKE ?2 ESCAPE '\\' OR su.username LIKE ?2 ESCAPE '\\' OR p.seller_name LIKE ?2 ESCAPE '\\' OR bu.username LIKE ?2 ESCAPE '\\')`);
  // #5905 slice 2b: only the orders whose seller deleted their account (the ones the refund and ship actions here exist for).
  if (url.searchParams.get('sellerGone')) conditions.push('(p.seller_id IS NOT NULL AND p.seller_id NOT IN (SELECT seller_id FROM sellers))');
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const bind = q ? [q, like] : [];
  const { results } = await db.prepare(`${ORDER_SELECT} ${where} ORDER BY p.created_at DESC, p.purchase_id LIMIT ${ADMIN_ORDERS_LIMIT}`).bind(...bind).all();
  const total = await db.prepare(`SELECT COUNT(*) AS count FROM purchases p LEFT JOIN users su ON su.user_id = p.seller_user_id LEFT JOIN users bu ON bu.user_id = p.buyer_user_id ${where}`).bind(...bind).first();
  return json({
    orders: results.map((row) => ({
      purchaseId: row.purchase_id,
      orderCode: row.order_code ?? null,
      createdAt: row.created_at,
      product: row.product_name ?? null,
      seller: row.seller_label ?? null,
      buyer: row.buyer_username ?? null,
      priceCents: whole(row.total_cents),
      chargedCents: whole(row.total_cents) + whole(row.tax_cents) + whole(row.card_charge_cents),
      states: orderStates(row),
    })),
    totalCount: total.count,
    limit: ADMIN_ORDERS_LIMIT,
  });
}

export async function handleAdminOrder(request, db, url) {
  await requireAdminOrViewer(request, db);
  const id = (url.searchParams.get('id') || '').trim();
  if (!id) throw new HttpError('id is required', 400);
  const row = await db.prepare(`${ORDER_SELECT} WHERE p.purchase_id = ? OR p.order_code = ? LIMIT 1`).bind(id, id).first();
  if (!row) throw new HttpError('Order not found', 404);
  return json({
    ...orderBreakdown(row),
    createdAt: row.created_at,
    seller: row.seller_label ?? null,
    buyer: row.buyer_username ?? null,
  });
}
