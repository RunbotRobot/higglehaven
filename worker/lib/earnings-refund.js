// #5924 (leaf 3, #5992): the way back for an order paid from the buyer's own seller earnings. It had no card or bank behind it (one account
// debit took the money from the buyer's connected account onto the platform: worker/lib/earnings-checkout.js), so a refund is never a refund
// at the provider: it is a Transfer from the platform's balance to that same connected account, for what the buyer is owed (the price part
// the refund rules allow, and any sales tax in full). Behind SELLER_SPEND_EARNINGS_ENABLED like everything of the leaf: no such order can
// exist while it is off.
import { HttpError, ERROR_CODES } from './http.js';
import { stripeRequest } from '../index.js';
import { formatCents } from '../../shared/money.js';

// The Transfer of one order line's refund, made once. The provider keeps an idempotency key for 24 hours only and a refund is released for
// another try when a later call fails, so, as sendLineRefundOnce does for a card, the order's Transfers are read first: one carrying this
// line's id means it was already made. The key covers the rest.
export async function sendEarningsRefundOnce(env, purchase, amountCents) {
  if (!(amountCents > 0)) return;
  const order = await env.DB.prepare('SELECT earnings_account_id FROM basket_orders WHERE basket_order_id = ?').bind(purchase.basket_order_id).first();
  if (!order?.earnings_account_id) {
    // Cannot happen for a line paid from earnings; refused cleanly rather than sent anywhere else.
    throw new HttpError('This order\'s payment could not be read just now, so nothing was refunded. Try again in a moment.', 503, { code: ERROR_CODES.SERVICE_UNAVAILABLE });
  }
  const list = await stripeRequest(env, 'GET', `transfers?transfer_group=${encodeURIComponent(purchase.basket_order_id)}&limit=100`);
  if ((list?.data || []).some((t) => t?.metadata?.earningsRefundFor === purchase.purchase_id)) return;
  await stripeRequest(env, 'POST', 'transfers', {
    amount: amountCents,
    currency: 'usd',
    destination: order.earnings_account_id,
    transfer_group: purchase.basket_order_id,
    metadata: { earningsRefundFor: purchase.purchase_id, basketOrderId: purchase.basket_order_id },
  }, `earnings-refund:${purchase.purchase_id}`);
}

// What the buyer reads: where the money went. A function of the product's name, as the clawback's `buyerMessage` takes.
export function earningsRefundMessage(amountCents) {
  return (name) => `Your payment for "${name}" was refunded: ${formatCents(amountCents)} was sent back to your earnings on higglehaven.`;
}
