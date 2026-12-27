// #5135 (tab, settlement 1/3): a tab's lines become one cart order, and once that order's payment has been recorded the tab is settled.
// A tabbed purchase is not a `purchases` row until here (see purchase_tab_lines' migration comment). The order is the ordinary cart order
// (basket_orders / basket_order_lines), so the existing finalize writes the purchases, pays the sellers and credits the builders from
// collected money only; this module adds nothing to that path. Not wired to any route yet, and all of it sits behind TAB_PURCHASES_ENABLED
// at its callers (off). The next slices: the route that charges the saved card (off-session) for the tab plus one more product, and the
// failure and write-off paths.
import { createBasketOrder } from './basket-orders.js';
import { computePurchaseAmounts, commissionRatesFor, paymentChoiceFor } from './purchase-creation.js';
import { splitCardCharge } from '../../shared/payment-price.js'; // #5126
import { tabPurchasesEnabled } from './tab-state.js';
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js';
import { bankPriceModelEnabled } from './bank-price-amounts.js'; // #5814
import { cardTotalCents } from '../../shared/bank-price.js';
import { tabCollection } from './tab-model.js';
import { frontedOrdersReady } from './tab-front.js'; // #5814 (used inside functions only: the two modules read each other)

// #5814: one order line priced by the price model, from a row in a tab line's shape. `amount_cents` is its bank price and `cardPartCents` its
// part of what the card adds to the payment. `storedTaxCents` is the tax a tab's own line was sold with, kept as it is; left out, the line is
// one being bought now and its tax is worked out on its price and its card part together, at the rate on the row.
function modelOrderLine(env, l, cardPartCents, storedTaxCents = null) {
  const tax = storedTaxCents === null && Number.isInteger(l.tax_rate_bps) ? { rateBps: l.tax_rate_bps, locationCode: Number.isInteger(l.tax_location_code) ? l.tax_location_code : null } : null;
  const amounts = computePurchaseAmounts(
    { price_cents: cardTotalCents(l.amount_cents), bank_price_cents: l.amount_cents }, { quantity: 1 }, l.buyer_label || null, null,
    commissionRatesFor(env), paymentChoiceFor(env, 'card', cardPartCents), tax,
  );
  const taxCents = storedTaxCents === null ? amounts.taxCents : storedTaxCents;
  return {
    instanceId: l.instance_id, templateId: l.template_id, sellerId: l.seller_id ?? null, landletOwnerBuilderId: l.landlet_owner_builder_id ?? null,
    productName: l.product_name ?? null, buyerLabel: l.buyer_label ?? null, quantity: 1,
    unitPriceCents: amounts.unitPriceCents, totalCents: amounts.totalCents, commissionCents: amounts.commissionCents,
    builderShareCents: amounts.builderShareCents, builderShareUnits: amounts.builderShareUnits, platformShareCents: amounts.platformShareCents,
    sellerShareUnits: amounts.sellerShareUnits, platformShareUnits: amounts.platformShareUnits,
    paymentMethod: 'card', cardChargeCents: amounts.cardChargeCents, bankDiscountCents: 0,
    taxCents, taxRateBps: Number.isInteger(l.tax_rate_bps) ? l.tax_rate_bps : null, taxLocationCode: Number.isInteger(l.tax_location_code) ? l.tax_location_code : null,
    chargeCents: amounts.totalCents + amounts.cardChargeCents + taxCents,
    isDigitalGood: true, isAvatarCategory: !!l.is_avatar_category, isAnimationCategory: !!l.is_animation_category, shippingCents: 0,
  };
}

// #5814: the order lines of the purchases that collect a tab off-session under the price model (the one product that brought it to a payment a
// card can take), `rows` in a tab line's shape with `amount_cents` their bank price. The card total is worked out on the tab's lines and these
// together, and these carry all of what the card adds (tabCollection): what the tab's own lines owe does not change. Called with the tab's
// lines as they stand once the tab is `charging`, so nothing can be added between the sum and the order.
export function collectingLinesUnderModel(env, tabLines, rows) {
  const sum = (key) => tabLines.reduce((total, l) => total + (Number.isInteger(l[key]) && l[key] > 0 ? l[key] : 0), 0);
  const collection = tabCollection({
    tabBankCents: sum('amount_cents'), tabTaxCents: sum('tax_cents'),
    lines: rows.map((r) => ({ bankCents: r.amount_cents, taxRateBps: Number.isInteger(r.tax_rate_bps) ? r.tax_rate_bps : null, key: r.instance_id })),
  });
  return rows.map((r, i) => modelOrderLine(env, r, collection.lines[i].cardPartCents));
}

// The cart-order lines for a tab's lines, in the order they were added. Shares are worked out now, on the line's own price (what the buyer
// saw), with the commission in force at settlement. The sales tax is NOT worked out now: it is the tax the line was sold with (migration 0295),
// carried as it is, so the order charges exactly what the tab holds whatever the rate or the buyer's address has become since. It is on top of
// the price and no share is taken on it, as for every taxed line (#5112).
// #5814, under the price model: a line's `amount_cents` is its bank price and its shares are the model's exact ones; it carries no part of
// what the card adds (the purchases that collect the tab carry all of it), so with its tax it is charged exactly what it put on the tab.
// #5814: a tab's lines apart: those still to become orders when the tab is collected (`open`), and those written as orders at the sale
// (`fronted`, with what they owe between them: their bank prices and the tax they were sold with).
const owedOf = (l) => l.amount_cents + (Number.isInteger(l.tax_cents) && l.tax_cents > 0 ? l.tax_cents : 0);
export function splitFronted(tabLines) {
  const fronted = tabLines.filter((l) => l.order_purchase_id);
  return { open: tabLines.filter((l) => !l.order_purchase_id), fronted, collectedCents: fronted.reduce((sum, l) => sum + owedOf(l), 0) };
}

export function tabLinesAsOrderLines(env, tabLines) {
  if (bankPriceModelEnabled(env)) {
    return tabLines.map((l) => modelOrderLine(env, l, 0, Number.isInteger(l.tax_cents) && l.tax_cents > 0 ? l.tax_cents : 0));
  }
  return tabLines.map((l) => {
    const amounts = computePurchaseAmounts({ price_cents: l.amount_cents }, { quantity: 1 }, l.buyer_label || null, null, commissionRatesFor(env));
    const taxCents = Number.isInteger(l.tax_cents) && l.tax_cents > 0 ? l.tax_cents : 0;
    return {
      instanceId: l.instance_id, templateId: l.template_id, sellerId: l.seller_id ?? null, landletOwnerBuilderId: l.landlet_owner_builder_id ?? null,
      productName: l.product_name ?? null, buyerLabel: l.buyer_label ?? null, quantity: 1,
      unitPriceCents: amounts.unitPriceCents, totalCents: amounts.totalCents, chargeCents: amounts.totalCents + taxCents, commissionCents: amounts.commissionCents,
      taxCents, taxRateBps: Number.isInteger(l.tax_rate_bps) ? l.tax_rate_bps : null, taxLocationCode: Number.isInteger(l.tax_location_code) ? l.tax_location_code : null,
      builderShareCents: amounts.builderShareCents, builderShareUnits: amounts.builderShareUnits, platformShareCents: amounts.platformShareCents,
      isDigitalGood: true, isAvatarCategory: !!l.is_avatar_category, isAnimationCategory: !!l.is_animation_category, shippingCents: 0,
    };
  });
}

// #5126 ("one price"): collecting a tab is one card payment, so with PAYMENT_CHOICE_ENABLED on it is priced as every other one is. The
// card companies' charge is worked out once on what the payment collects (the prices; tax is not part of it, as for a cart) and split
// over the lines, and each line's commission and shares are taken on its price net of its part of the charge, which the line stores
// (`cardChargeCents`) the way a cart line does. What the card is charged does not change: price plus charge-share is the price again.
// Without this the shares were taken on the full price and higglehaven paid the charge itself: about 30 cents on every collection,
// on a sale it keeps a cent or two of. With the switch off `paymentChoiceFor` is null and the lines are returned as they were.
// `lines` are in cart-line shape, each one product at its listed price (a tab holds digital goods only: no shipping, quantity 1).
// #5814: under the price model the lines arrive already priced as one payment (the tab's lines with no part of what the card adds, the
// collecting purchases with all of it), so there is nothing to split here.
export function withTabCardCharge(env, lines) {
  if (bankPriceModelEnabled(env)) return lines;
  if (!paymentChoiceFor(env, 'card') || lines.length === 0) return lines;
  const split = splitCardCharge(lines.map((l) => ({ listedCents: l.unitPriceCents * l.quantity, key: l.instanceId })));
  return lines.map((l, i) => {
    const amounts = computePurchaseAmounts({ price_cents: l.unitPriceCents }, { quantity: l.quantity }, l.buyerLabel || null, null, commissionRatesFor(env), paymentChoiceFor(env, 'card', split.shares[i]));
    return {
      ...l,
      totalCents: amounts.totalCents, commissionCents: amounts.commissionCents,
      builderShareCents: amounts.builderShareCents, builderShareUnits: amounts.builderShareUnits, platformShareCents: amounts.platformShareCents,
      paymentMethod: 'card', cardChargeCents: amounts.cardChargeCents, bankDiscountCents: 0,
      chargeCents: amounts.totalCents + amounts.cardChargeCents + (l.taxCents || 0),
    };
  });
}

// Open (or failed) -> charging, and the order for the tab's lines plus `extraLines` (the product that brought the tab to the minimum, already
// in cart-line shape). Returns { basketOrderId, totalCents } or { refused: reason }. The order's total must reach the card minimum: a tab
// is never charged below it.
// The state change comes FIRST and is the guard: once the tab is `charging` no line can be added to it (the ledger's add requires `open`), so the
// lines read next are the lines the order holds. Anything that stops the order puts the tab back in the state it had (a `failed` tab keeps
// blocking new lines). The order id is kept on the tab, so a retry after a lost answer is handed the same order.
export async function startTabSettlement(env, { userId, buyerBuilderId = null, tabId, extraLines = [], resume = false }) {
  const db = env.DB;
  const tab = await db.prepare('SELECT * FROM purchase_tabs WHERE tab_id = ? AND user_id = ?').bind(tabId, userId).first();
  if (!tab) return { refused: 'no_tab' };
  // A tab already charging belongs to the attempt that is making its payment: only a caller that is resuming it (the sweep) is handed its order.
  if (tab.state === 'charging' && tab.basket_order_id && resume) {
    const order = await db.prepare('SELECT basket_order_id, total_cents FROM basket_orders WHERE basket_order_id = ?').bind(tab.basket_order_id).first();
    if (order) return { basketOrderId: order.basket_order_id, totalCents: order.total_cents };
  }
  if (tab.state !== 'open' && tab.state !== 'failed') return { refused: 'tab_busy' };
  const prior = tab.state;
  const moved = await db.prepare("UPDATE purchase_tabs SET state = 'charging' WHERE tab_id = ? AND state = ?").bind(tabId, prior).run();
  if ((moved.meta?.changes ?? 0) === 0) return { refused: 'tab_busy' };
  const putBack = () => db.prepare("UPDATE purchase_tabs SET state = ?, basket_order_id = NULL WHERE tab_id = ? AND state = 'charging'").bind(prior, tabId).run();
  try {
    // #5814: a fronted line whose order row was never finished gets it first. One that cannot be finished stops this collection (the tab
    // goes back as it was and waits for a person); it is a refusal, not a failure, so the shopper's Buy answers in our words.
    if (!(await frontedOrdersReady(env, { tabId, userId, buyerBuilderId }))) { await putBack(); return { refused: 'tab_busy' }; }
    const { results: tabLines } = await db.prepare('SELECT * FROM purchase_tab_lines WHERE tab_id = ? ORDER BY created_at, purchase_id').bind(tabId).all();
    if (tabLines.length === 0 || tabLines.some((l) => !l.instance_id || !l.template_id)) { await putBack(); return { refused: 'no_lines' }; } // a line without its snapshot cannot become an order
    // #5814: `extraLines` may be a function of the tab's lines (the price model's: the collecting purchase is priced against the lines the order
    // really holds, read just above with the tab already `charging`).
    const extras = typeof extraLines === 'function' ? extraLines(tabLines) : extraLines;
    // #5814: a fronted line is already an order (written at the sale, its seller paid): it is not a line of this order. What it owes (its bank
    // price and its tax) is collected by this order's payment as `tabCollectedCents`, and its order gets the payment's id when it is paid.
    const { open, collectedCents } = splitFronted(tabLines);
    const lines = withTabCardCharge(env, [...tabLinesAsOrderLines(env, open), ...extras]);
    // What the card is charged: the lines' prices (net of the card companies' charge plus that charge, when the lines carry one) and
    // their tax, the same sum the order's own total is (createBasketOrder), and what the fronted orders owe.
    if (lines.length === 0) { await putBack(); return { refused: 'below_minimum' }; } // nothing to carry what the card adds
    if (lines.reduce((sum, l) => sum + l.totalCents + (l.cardChargeCents || 0) + (l.taxCents || 0), 0) + collectedCents < CARD_MINIMUM_CENTS) { await putBack(); return { refused: 'below_minimum' }; }
    const made = await createBasketOrder(env, { userId, buyerBuilderId, lines, tabCollectedCents: collectedCents });
    await db.prepare('UPDATE purchase_tabs SET basket_order_id = ? WHERE tab_id = ?').bind(made.basketOrderId, tabId).run();
    return made;
  } catch (error) {
    await putBack();
    throw error;
  }
}

// Called once the order's payment has been recorded: the lines are done (their purchases exist), so they go, the tab is settled with the
// payment that paid it, and the early ownership grants (made with no purchase behind them) are pointed at their real purchase. Safe to
// repeat: a settled tab has no lines and the guard matches nothing. It checks for itself that the tab's order is paid and that every line of
// it has its purchase, because deleting the lines before the purchases exist would lose the only record of what was owed.
export async function completeTabSettlement(env, { tabId, paymentIntentId }) {
  const db = env.DB;
  const tab = await db.prepare('SELECT state, basket_order_id FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first();
  if (!tab || tab.state !== 'charging' || !tab.basket_order_id) return { settled: false };
  const order = await db.prepare("SELECT status, (SELECT COUNT(*) FROM basket_order_lines WHERE basket_order_id = o.basket_order_id) AS lines, (SELECT COUNT(*) FROM purchases WHERE basket_order_id = o.basket_order_id) AS purchases FROM basket_orders o WHERE basket_order_id = ?").bind(tab.basket_order_id).first();
  if (!order || order.status !== 'paid' || order.purchases < order.lines) return { settled: false, reason: 'order_not_recorded' };
  const { results: tabLines } = await db.prepare('SELECT * FROM purchase_tab_lines WHERE tab_id = ?').bind(tabId).all();
  // One batch, so the tab cannot be left settled with its lines half done: every statement acts only while the tab is still charging on
  // this order, and the last one settles it. A second call (the webhook beside the buyer's own finalize) finds the tab settled and every
  // statement of its batch matches nothing.
  const charging = "EXISTS (SELECT 1 FROM purchase_tabs WHERE tab_id = ?1 AND state = 'charging' AND basket_order_id = ?2)";
  const statements = [];
  for (const l of tabLines) {
    if (l.order_purchase_id) {
      // #5814: a line written as an order at the sale. Its order is collected now: it gets the payment's id (so a later refund or dispute
      // finds the charge), and its seller's room under the fronting cap comes back (first, while the order still reads as uncollected).
      statements.push(db.prepare(`
        UPDATE sellers SET tab_fronted_units = MAX(tab_fronted_units - COALESCE((SELECT seller_share_units FROM purchases WHERE purchase_id = ?3 AND tab_id = ?1 AND payment_intent_id IS NULL), 0), 0)
        WHERE seller_id = (SELECT seller_id FROM purchases WHERE purchase_id = ?3) AND ${charging}
      `).bind(tabId, tab.basket_order_id, l.order_purchase_id));
      statements.push(db.prepare(`UPDATE purchases SET payment_intent_id = ?4, tab_collected_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE purchase_id = ?3 AND tab_id = ?1 AND payment_intent_id IS NULL AND ${charging}`)
        .bind(tabId, tab.basket_order_id, l.order_purchase_id, paymentIntentId));
      continue;
    }
    const [grants, via] = l.is_animation_category ? ['owned_animations', 'owned_animation_purchases'] : ['owned_avatars', 'owned_avatar_purchases'];
    if (!l.is_animation_category && !l.is_avatar_category) continue;
    statements.push(db.prepare(
      `UPDATE ${grants} SET purchase_id = (SELECT purchase_id FROM ${via} WHERE builder_id = ?3 AND template_id = ?4 LIMIT 1) WHERE builder_id = ?3 AND template_id = ?4 AND purchase_id IS NULL AND ${charging}`,
    ).bind(tabId, tab.basket_order_id, l.buyer_builder_id, l.template_id));
  }
  statements.push(db.prepare(`DELETE FROM purchase_tab_lines WHERE tab_id = ?1 AND ${charging}`).bind(tabId, tab.basket_order_id));
  statements.push(db.prepare(
    "UPDATE purchase_tabs SET state = 'settled', settled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), payment_intent_id = ?3 WHERE tab_id = ?1 AND state = 'charging' AND basket_order_id = ?2",
  ).bind(tabId, tab.basket_order_id, paymentIntentId));
  const results = await db.batch(statements);
  if ((results.at(-1)?.meta?.changes ?? 0) === 0) return { settled: false };
  return { settled: true, lines: tabLines.length };
}

// #5135: the tab an ordinary card payment of the cart carries, as its order lines, or null (tabs off, a bank payment, no tab, a line without its snapshot).
// A tab that is `open` or `failed` is carried by a new order; one already `charging` for a cart sheet (charge_mode 'interactive') is returned only so the
// caller can match the sheet it belongs to again, and is never carried by a second order. A tab charging off-session is never touched here.
export async function tabToCarry(env, db, userId, method) {
  if (method !== 'card' || !tabPurchasesEnabled(env)) return null;
  const tab = await db.prepare("SELECT * FROM purchase_tabs WHERE user_id = ? AND state IN ('open', 'failed', 'charging')").bind(userId).first();
  if (!tab) return null;
  if (tab.state === 'charging' && tab.charge_mode !== 'interactive') return null;
  // #5814: a fronted line whose order row was never finished gets it before anything is priced on it. Only on a tab not yet being paid.
  // If one cannot be finished the tab is not carried by this payment: the shopper still pays for their cart, and the tab waits.
  if (tab.state !== 'charging' && !(await frontedOrdersReady(env, { tabId: tab.tab_id, userId, buyerBuilderId: null }))) return null;
  const { results } = await db.prepare('SELECT * FROM purchase_tab_lines WHERE tab_id = ? ORDER BY created_at, purchase_id').bind(tab.tab_id).all();
  if (results.length === 0 || results.some((l) => !l.instance_id || !l.template_id)) return null;
  // `lines`: the tab's lines that become order lines of the carrying order. `collectedCents`: what the lines already written as orders owe
  // (#5814; 0 before the price model, where no line is). `owedCents`: all the tab owes; `bankCents`: its lines' prices, tax apart.
  const { open, collectedCents } = splitFronted(results);
  return {
    tab, lines: tabLinesAsOrderLines(env, open), collectedCents,
    owedCents: results.reduce((sum, l) => sum + owedOf(l), 0), bankCents: results.reduce((sum, l) => sum + l.amount_cents, 0),
  };
}

// open | failed -> charging on this order, as an interactive (sheet) payment. False when another payment took the tab first.
// `owedCents` (#5814): what the order carries for the tab (its lines' prices and tax, as read when the order was made). The tab is held only
// if it still owes exactly that: a product bought on the tab between that read and this hold is a line the order does not carry, and settling
// would delete it unpaid (completeTabSettlement clears every line of the tab). Then the hold fails and the caller closes the order.
export async function holdTabForOrder(env, { tabId, basketOrderId, owedCents = null }) {
  const moved = await env.DB.prepare(
    `UPDATE purchase_tabs SET state = 'charging', charge_mode = 'interactive', basket_order_id = ? WHERE tab_id = ? AND state IN ('open', 'failed')${owedCents === null ? '' : ' AND amount_cents = ?'}`,
  ).bind(...(owedCents === null ? [basketOrderId, tabId] : [basketOrderId, tabId, owedCents])).run();
  return (moved.meta?.changes ?? 0) > 0;
}

// The order that held a tab is closed (cancelled): an abandoned sheet frees the tab (open: nothing was refused), an off-session charge that closed
// without being paid leaves it owed again (failed). Acts only on an order that really is cancelled, and only on a tab still charging for it.
export async function releaseTabOfClosedOrder(db, basketOrderId) {
  await db.prepare(`UPDATE purchase_tabs
    SET state = CASE WHEN charge_mode = 'interactive' THEN 'open' ELSE 'failed' END, charge_mode = NULL, basket_order_id = NULL
    WHERE basket_order_id = ? AND state = 'charging' AND EXISTS (SELECT 1 FROM basket_orders WHERE basket_order_id = ? AND status = 'cancelled')`,
  ).bind(basketOrderId, basketOrderId).run();
}
