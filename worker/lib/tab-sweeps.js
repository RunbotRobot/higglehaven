// #5135 (tab, settlement 3/3): what the cron does for tabs, on the existing scheduled() run. Nothing happens while TAB_PURCHASES_ENABLED is off.
//  1. A tab left `charging` whose payment was started more than a quarter of an hour ago (a lost answer, a crash between creating the payment and
//     confirming it) is resumed: chargeTab reads the order's own PaymentIntent and confirms or finalizes it. A payment still processing is left,
//     and looked at again on the next run (it is never cancelled on a guess). The cart's own sweep (basket-sweeps.js) still closes an order whose
//     payment was cancelled or nobody paid in a day, and then calls failTabOfClosedOrder below so the tab is not left charging for good.
//  2. A tab still owed after TAB_WRITE_OFF_DAYS (open or failed) is written off: the debt is forgiven, the shopper keeps what they took, and no
//     seller or builder is paid for it (they are paid only from collected money). The lines stay as the record of what was written off.
import { chargeTab } from './tab-charge.js';
import { isWriteOffDue } from './tab-state.js';
import { adminActionLogStatement } from './admin-log.js';

const TAB_RESUME_AFTER_MS = 15 * 60 * 1000;
const SWEEP_BATCH = 25;

export async function failTabOfClosedOrder(db, basketOrderId) {
  // Only for an order that really is cancelled: a caller that has not cancelled it must not send a tab back to owed.
  await db.prepare("UPDATE purchase_tabs SET state = 'failed', basket_order_id = NULL WHERE basket_order_id = ? AND state = 'charging' AND EXISTS (SELECT 1 FROM basket_orders WHERE basket_order_id = ? AND status = 'cancelled')").bind(basketOrderId, basketOrderId).run();
}

export async function sweepTabs(env, nowMs = Date.now()) {
  // Gated on the tab switch alone, NOT on tabPurchasesEnabled: that is also off while sales tax is on, and a tab already owed must still be
  // resumed or written off then (turning tax on must never strand a shopper's open, charging or failed tab).
  if (env.TAB_PURCHASES_ENABLED !== 'true') return { resumed: 0, writtenOff: 0 };
  const db = env.DB;
  const { results: stuck } = await db.prepare(`
    SELECT t.tab_id, t.user_id, o.buyer_builder_id FROM purchase_tabs t
    JOIN basket_orders o ON o.basket_order_id = t.basket_order_id AND o.status = 'pending'
    WHERE t.state = 'charging' AND o.created_at < ? ORDER BY o.created_at LIMIT ?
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
  const { results: owed } = await db.prepare("SELECT tab_id, user_id, first_line_at, amount_cents FROM purchase_tabs WHERE state IN ('open', 'failed') ORDER BY first_line_at LIMIT ?").bind(SWEEP_BATCH).all();
  let writtenOff = 0;
  for (const tab of owed) {
    if (!isWriteOffDue(tab.first_line_at, new Date(nowMs))) continue;
    const done = await db.prepare("UPDATE purchase_tabs SET state = 'written_off', written_off_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE tab_id = ? AND state IN ('open', 'failed')").bind(tab.tab_id).run();
    if ((done.meta?.changes ?? 0) === 0) continue;
    writtenOff += 1;
    await adminActionLogStatement(db, null, 'tab_written_off', 'purchase_tab', tab.tab_id, { amountCents: tab.amount_cents }).run().catch((e) => console.error('tab: write-off not logged', tab.tab_id, e));
  }
  return { resumed, writtenOff };
}
