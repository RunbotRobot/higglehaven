// #5815 (leaf 9 of #5795, slice a): the owner's list of what Stripe really took on each payment beside what the price model reckoned.
//
//   GET /api/auth/admin-stripe-fees   full admin only: it is orders and money, so a look-only account is refused (worker/admin-viewer.test.js)
//
// The model works the card companies' charge out in advance (2.9% and 30 cents on a card payment, the bank's 0.8% on a bank payment) and spends the
// 1% processing share on it. The real fee can differ (a card from abroad costs 1.5% more; the card companies' charge also falls on the sales tax),
// and the difference comes out of higglehaven's own 1%. basket_orders.stripe_fee_cents holds the real figure once a payment priced by the model is
// finished (worker/lib/basket-checkout.js storeStripeFee, PR #5847); it is NULL for an order before that or while the switch is off, which is
// "not known" and never counted here as zero. Nothing here changes anything.
//
// Built for today's size ("An admin tool is built for today's size, and says when that stops being true"): the totals read the most recent
// ADMIN_STRIPE_FEES_ORDERS paid orders that have a fee, and the list shows the latest ADMIN_STRIPE_FEES_SHOWN of them. Past that the totals need a
// SQL sum over a modelled-charge column, or paging.
import { json } from './http.js';
import { requireAdmin } from './auth.js';
import { bankPriceModelEnabled } from './bank-price-amounts.js';
import { cardChargeCents } from '../../shared/payment-price.js';
import { bankCostCents } from '../../shared/bank-price.js';

export const ADMIN_STRIPE_FEES_ORDERS = 500;
export const ADMIN_STRIPE_FEES_SHOWN = 50;

// What the model reckoned the payment processor would take on a payment of `totalCents` (the amount charged, tax included).
export function modelledFeeCents(paymentMethod, totalCents) {
  return paymentMethod === 'bank' ? bankCostCents(totalCents) : cardChargeCents(totalCents);
}

export async function stripeFeesOverview(env, db) {
  const { results } = await db.prepare(`
    SELECT basket_order_id, payment_method, total_cents, paid_at, stripe_fee_cents
    FROM basket_orders
    WHERE status = 'paid' AND stripe_fee_cents IS NOT NULL
    ORDER BY paid_at DESC, basket_order_id DESC LIMIT ?
  `).bind(ADMIN_STRIPE_FEES_ORDERS).all();
  const orders = results.map((row) => {
    const modelledCents = modelledFeeCents(row.payment_method, row.total_cents);
    return {
      basketOrderId: row.basket_order_id,
      paidAt: row.paid_at,
      method: row.payment_method === 'bank' ? 'bank' : 'card',
      paidCents: row.total_cents,
      stripeFeeCents: row.stripe_fee_cents,
      modelledFeeCents: modelledCents,
      // Positive: Stripe took more than the model reckoned, so the difference came out of higglehaven's own 1%.
      differenceCents: row.stripe_fee_cents - modelledCents,
    };
  });
  const sum = (key) => orders.reduce((total, order) => total + order[key], 0);
  const unknown = await db.prepare(`SELECT COUNT(*) AS n FROM basket_orders WHERE status = 'paid' AND stripe_fee_cents IS NULL AND payment_intent_id IS NOT NULL`).first();
  return {
    enabled: bankPriceModelEnabled(env),
    totals: {
      orders: orders.length,
      stripeFeeCents: sum('stripeFeeCents'),
      modelledFeeCents: sum('modelledFeeCents'),
      differenceCents: sum('differenceCents'),
      // Paid orders with no fee stored: before the model, or a fee Stripe had not worked out. Not counted above.
      paidOrdersWithoutFee: unknown?.n ?? 0,
      readLimit: ADMIN_STRIPE_FEES_ORDERS,
    },
    shown: Math.min(orders.length, ADMIN_STRIPE_FEES_SHOWN),
    orders: orders.slice(0, ADMIN_STRIPE_FEES_SHOWN),
  };
}

export async function handleAdminStripeFees(request, env, db) {
  await requireAdmin(request, db);
  return json({ stripeFees: await stripeFeesOverview(env, db) });
}
