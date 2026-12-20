// #5135 (tab, settlement 1/3): a tab's lines become one cart order, and once that order's payment has been recorded the tab is settled.
// A tabbed purchase is not a `purchases` row until here (see purchase_tab_lines' migration comment). The order is the ordinary cart order
// (basket_orders / basket_order_lines), so the existing finalize writes the purchases, pays the sellers and credits the builders from
// collected money only; this module adds nothing to that path. Not wired to any route yet, and all of it sits behind TAB_PURCHASES_ENABLED
// at its callers (off). The next slices: the route that charges the saved card (off-session) for the tab plus one more product, and the
// failure and write-off paths.
import { createBasketOrder } from './basket-orders.js';
import { computePurchaseAmounts, commissionRatesFor } from './purchase-creation.js';

// The cart-order lines for a tab's lines, in the order they were added. Shares are worked out now, on the line's own price (what the buyer
// saw and the tab holds), with the commission in force at settlement.
export function tabLinesAsOrderLines(env, tabLines) {
  return tabLines.map((l) => {
    const amounts = computePurchaseAmounts({ price_cents: l.amount_cents }, { quantity: 1 }, l.buyer_label || null, null, commissionRatesFor(env));
    return {
      instanceId: l.instance_id, templateId: l.template_id, sellerId: l.seller_id ?? null, landletOwnerBuilderId: l.landlet_owner_builder_id ?? null,
      productName: l.product_name ?? null, buyerLabel: l.buyer_label ?? null, quantity: 1,
      unitPriceCents: amounts.unitPriceCents, totalCents: amounts.totalCents, commissionCents: amounts.commissionCents,
      builderShareCents: amounts.builderShareCents, builderShareUnits: amounts.builderShareUnits, platformShareCents: amounts.platformShareCents,
      isDigitalGood: true, isAvatarCategory: !!l.is_avatar_category, isAnimationCategory: !!l.is_animation_category, shippingCents: 0,
    };
  });
}

// Open (or failed) -> charging, and the order for the tab's lines plus `extraLines` (the product that brought the tab to the minimum, already
// in cart-line shape). Returns { basketOrderId, totalCents } or { refused: reason }. The order's total must reach the card minimum: a tab
// is never charged below it. The state change is the guard (one caller wins); an order that cannot be made puts the tab back.
export async function startTabSettlement(env, { userId, buyerBuilderId = null, tabId, extraLines = [] }) {
  const db = env.DB;
  const tab = await db.prepare('SELECT * FROM purchase_tabs WHERE tab_id = ? AND user_id = ?').bind(tabId, userId).first();
  if (!tab) return { refused: 'no_tab' };
  const { results: tabLines } = await db.prepare('SELECT * FROM purchase_tab_lines WHERE tab_id = ? ORDER BY created_at, purchase_id').bind(tabId).all();
  if (tabLines.length === 0 || tabLines.some((l) => !l.instance_id || !l.template_id)) return { refused: 'no_lines' }; // a line without its snapshot cannot become an order
  const lines = [...tabLinesAsOrderLines(env, tabLines), ...extraLines];
  const total = lines.reduce((sum, l) => sum + l.totalCents, 0);
  if (total < 50) return { refused: 'below_minimum' };
  const moved = await db.prepare("UPDATE purchase_tabs SET state = 'charging' WHERE tab_id = ? AND state IN ('open', 'failed')").bind(tabId).run();
  if ((moved.meta?.changes ?? 0) === 0) return { refused: 'tab_busy' };
  try {
    return await createBasketOrder(env, { userId, buyerBuilderId, lines });
  } catch (error) {
    await db.prepare("UPDATE purchase_tabs SET state = 'open' WHERE tab_id = ? AND state = 'charging'").bind(tabId).run();
    throw error;
  }
}

// Called once the order's payment has been recorded: the lines are done (their purchases exist), so they go, the tab is settled with the
// payment that paid it, and the early ownership grants (made with no purchase behind them) are pointed at their real purchase. Safe to
// repeat: a settled tab has no lines and the guard matches nothing.
export async function completeTabSettlement(env, { tabId, paymentIntentId }) {
  const db = env.DB;
  const { results: tabLines } = await db.prepare('SELECT * FROM purchase_tab_lines WHERE tab_id = ?').bind(tabId).all();
  const settled = await db.prepare(
    "UPDATE purchase_tabs SET state = 'settled', settled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), payment_intent_id = ? WHERE tab_id = ? AND state = 'charging'",
  ).bind(paymentIntentId, tabId).run();
  if ((settled.meta?.changes ?? 0) === 0) return { settled: false };
  const statements = [];
  for (const l of tabLines) {
    const [grants, via] = l.is_animation_category ? ['owned_animations', 'owned_animation_purchases'] : ['owned_avatars', 'owned_avatar_purchases'];
    if (!l.is_animation_category && !l.is_avatar_category) continue;
    statements.push(db.prepare(
      `UPDATE ${grants} SET purchase_id = (SELECT purchase_id FROM ${via} WHERE builder_id = ? AND template_id = ? LIMIT 1) WHERE builder_id = ? AND template_id = ? AND purchase_id IS NULL`,
    ).bind(l.buyer_builder_id, l.template_id, l.buyer_builder_id, l.template_id));
  }
  statements.push(db.prepare('DELETE FROM purchase_tab_lines WHERE tab_id = ?').bind(tabId));
  await db.batch(statements);
  return { settled: true, lines: tabLines.length };
}
