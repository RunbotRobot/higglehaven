// #5135 (tab, settlement 3/3): what the cron does for tabs, on the existing scheduled() run. Nothing happens while TAB_PURCHASES_ENABLED is off.
//  1. A tab left `charging` whose payment was started more than a quarter of an hour ago (a lost answer, a crash between creating the payment and
//     confirming it) is resumed: chargeTab reads the order's own PaymentIntent and confirms or finalizes it. A payment still processing is left,
//     and looked at again on the next run (it is never cancelled on a guess). The cart's own sweep (basket-sweeps.js) still closes an order whose
//     payment was cancelled or nobody paid in a day, and then calls failTabOfClosedOrder below so the tab is not left charging for good.
//  A tab never expires for the shopper (owner, 2026-12-26, #5135): what is owed stays on the tab, open or failed, until a purchase or a cart collects it,
//  however long that takes, and "My purchases" keeps showing it. Nobody is paid for it before then (sellers and builders are paid only from collected
//  money). Writing an old tab off is bookkeeping, not something done to the shopper's account, and is not done here.
import { chargeTab } from './tab-charge.js';
import { releaseTabOfClosedOrder } from './tab-settle.js';
import { payFrontedSeller } from './tab-front.js'; // #5814
import { heldTransferTryDue } from './held-sales-transfer.js';

const TAB_RESUME_AFTER_MS = 15 * 60 * 1000;
const SWEEP_BATCH = 25;

export async function failTabOfClosedOrder(db, basketOrderId) {
  await releaseTabOfClosedOrder(db, basketOrderId); // an abandoned cart sheet frees the tab (open); an unpaid off-session charge leaves it owed (failed)
}

export async function sweepTabs(env, nowMs = Date.now()) {
  // Gated on the tab switch alone, whatever else is on: a tab already left charging must always be resumed.
  if (env.TAB_PURCHASES_ENABLED !== 'true') return { resumed: 0 };
  const db = env.DB;
  const { results: stuck } = await db.prepare(`
    SELECT t.tab_id, t.user_id, o.buyer_builder_id FROM purchase_tabs t
    JOIN basket_orders o ON o.basket_order_id = t.basket_order_id AND o.status = 'pending'
    WHERE t.state = 'charging' AND coalesce(t.charge_mode, '') != 'interactive' AND o.created_at < ? ORDER BY o.created_at LIMIT ?
  `).bind(new Date(nowMs - TAB_RESUME_AFTER_MS).toISOString(), SWEEP_BATCH).all();
  let resumed = 0;
  for (const tab of stuck) {
    try {
      const out = await chargeTab(env, { userId: tab.user_id, buyerBuilderId: tab.buyer_builder_id, tabId: tab.tab_id, resume: true });
      if (out.paid) resumed += 1;
    } catch (error) {
      console.error('sweepTabs: left charging for the next run', tab.tab_id, error?.message || error); // one tab's failure never stops the rest
    }
  }
  // #5814 (the price model): a tab sale written as an order at the sale whose seller has not been sent their cents yet, because Stripe
  // refused the Transfer (higglehaven's balance was short) or the step stopped before it. It is tried again here until it goes: at once
  // for the first few refusals, then once an hour (the pacing a held sale's late Transfer has, #5668). `frontedPaid` is said only when
  // there were any, so the answer is what it was while no such order exists.
  const { results: unpaid } = await db.prepare(`
    SELECT p.purchase_id, o.tab_transfer_attempts AS attempts FROM purchases p JOIN basket_orders o ON o.basket_order_id = p.basket_order_id
    WHERE p.tab_id IS NOT NULL AND o.tab_id IS NOT NULL AND p.stripe_transfer_id IS NULL AND p.refunded_at IS NULL AND p.total_cents > p.commission_cents
    ORDER BY p.created_at LIMIT ?
  `).bind(SWEEP_BATCH).all();
  let frontedPaid = 0;
  for (const order of unpaid) {
    if (!heldTransferTryDue(Number(order.attempts) || 0, nowMs)) continue;
    try {
      if ((await payFrontedSeller(env, order.purchase_id)).transferred) frontedPaid += 1;
    } catch (error) {
      console.error('sweepTabs: a fronted seller is still unpaid, tried again next run', order.purchase_id, error?.message || error);
    }
  }
  return { resumed, ...(unpaid.length ? { frontedPaid } : {}) };
}
