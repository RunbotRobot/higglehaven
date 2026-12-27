// #5135: Buy on a tab. A small digital product goes on the shopper's tab and is theirs at once; nothing is charged and nobody is paid yet,
// because the tab is settled by one card charge later (a later slice). Behind TAB_PURCHASES_ENABLED (off): the route answers 404 while it is.
//
// Per the design addendum on the issue, this writes NO `purchases` row (about 98 queries read that table, and each would have to skip an
// uncollected sale): only a tab line (worker/lib/tab-ledger.js) plus the ownership an avatar or animation grants, with a NULL purchase id
// (owned_avatars / owned_animations allow it). Seller Orders, payouts, tax figures and the builder's earnings therefore see nothing until the
// tab settles. The quote's `tabOffer` is advisory: the plan is recomputed here, at the moment of buying, from the live tab and card.
import { json, HttpError, ERROR_CODES } from './http.js';
import { tabPurchasesEnabled } from './tab-state.js';
import { tabOfferFor, smallProductTax, tabPriceOf } from './tab-offer.js';
import { bankPriceModelEnabled } from './bank-price-amounts.js'; // #5814
import { TAB_CAP_BANK_CENTS } from './tab-model.js';
import { frontTabSale } from './tab-front.js'; // #5814
import { addLineToTab } from './tab-ledger.js';
import { chargeTab } from './tab-charge.js';
import { tabLinesAsOrderLines, collectingLinesUnderModel } from './tab-settle.js';
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js';

// The ownership an avatar or an animation grants, written after the line is on the tab (never before) and idempotent, so a retry that finds the
// line already there grants again harmlessly if the first attempt stopped between the two. The per-purchase side tables
// (owned_*_purchases) need a real purchase row and are written at settlement.
function grantOwnershipStatement(db, template, buyerBuilderId) {
  if (template.category === 'avatar') return db.prepare('INSERT OR IGNORE INTO owned_avatars (builder_id, template_id, purchase_id) VALUES (?, ?, NULL)').bind(buyerBuilderId, template.template_id);
  if (template.category === 'animation') return db.prepare('INSERT OR IGNORE INTO owned_animations (builder_id, template_id, purchase_id) VALUES (?, ?, NULL)').bind(buyerBuilderId, template.template_id);
  return null;
}

export async function buyOnTab(env, db, { user, buyerBuilder, instance, template, landlet, input = {} }) {
  if (!tabPurchasesEnabled(env)) throw new HttpError('Not found', 404);
  // Whether a tab could ever apply to this product is settled first, on its price, so a product that cannot go on a tab is told so without being
  // asked for a ZIP it has no use for.
  if (!(await tabOfferFor(env, db, { userId: user.user_id, template }))) throw new HttpError('This product cannot go on a tab.', 400, { code: ERROR_CODES.TAB_NOT_AVAILABLE });
  // The sales tax this product is sold with, worked out now (the moment of the sale) and kept on the line. A tax that cannot be worked out refuses
  // the Buy here, before anything is written: the page asks for the ZIP and buys again, or says the rate could not be had.
  const tax = await smallProductTax(env, db, { userId: user.user_id, template, input });
  const offer = await tabOfferFor(env, db, { userId: user.user_id, template, tax });
  if (!offer) {
    // With its tax the product reaches the card minimum by itself, and nothing is owed to collect with it: a card can take it alone, on the sheet.
    // (Not under the price model: there the tax never decides it. A bank price of 18 cents or less cannot be charged to a card alone.)
    const cardCanTakeIt = !bankPriceModelEnabled(env) && tax && template.price_cents + tax.taxCents >= CARD_MINIMUM_CENTS;
    throw new HttpError('This product cannot go on a tab.', 400, { code: ERROR_CODES.TAB_NOT_AVAILABLE, ...(cardCanTakeIt ? { reason: 'card_can_take_it' } : {}) });
  }
  // The offer says what would happen. A "charge" (the tab plus this product reaches the card minimum) collects the whole tab and this product in one card payment.
  if (offer.action !== 'add' && offer.action !== 'charge') throw new HttpError('This purchase cannot go on your tab right now.', 409, { code: ERROR_CODES.TAB_BUSY, reason: offer.reason });
  if (!offer.hasCard) throw new HttpError('A card has to be saved for your tab first.', 409, { code: ERROR_CODES.TAB_NEEDS_CARD });
  const agreed = await db.prepare('SELECT 1 AS ok FROM tab_cards WHERE user_id = ? AND agreed_at IS NOT NULL').bind(user.user_id).first();
  if (!agreed) throw new HttpError('A card has to be saved for your tab first.', 409, { code: ERROR_CODES.TAB_NEEDS_CARD });

  if (offer.action === 'charge') return chargeOnTab(env, db, { user, buyerBuilder, instance, template, landlet, tax });

  // The line's key is the buyer and the product, not anything the client sends: an avatar or an animation can be owned once, so one line per
  // buyer and product is the right number, and two Buys at the same moment (with or without a client key) both name the same line, which the
  // ledger's primary key collapses to one. (The ownership check at the top of the purchase route runs before either has written anything.)
  // Settlement (a later slice) must delete or re-key the lines it turns into purchases: this key is reused if the shopper ever buys the product
  // again (after a refund revokes the ownership), and a line left behind would answer that Buy as `already_on_tab` without adding anything.
  const purchaseId = `tabline:${template.template_id}:${buyerBuilder.builder_id}`;
  const added = await addLineToTab(db, {
    userId: user.user_id,
    purchaseId,
    sellerId: template.seller_id,
    // #5814: under the price model the line holds the product's bank price, and the tab's lines at most 18 cents of them.
    priceCents: tabPriceOf(env, template),
    capPriceCents: bankPriceModelEnabled(env) ? TAB_CAP_BANK_CENTS : null,
    tax,
    line: {
      instanceId: instance.instance_id,
      templateId: template.template_id,
      buyerBuilderId: buyerBuilder.builder_id,
      landletOwnerBuilderId: landlet.owner_builder_id,
      productName: template.name,
      buyerLabel: buyerBuilder.label,
      isAvatarCategory: template.category === 'avatar',
      isAnimationCategory: template.category === 'animation',
    },
  });
  if (!added.added && added.reason !== 'already_on_tab') {
    throw new HttpError('This purchase cannot go on your tab right now.', 409, { code: ERROR_CODES.TAB_BUSY, reason: added.reason });
  }
  const grant = grantOwnershipStatement(db, template, buyerBuilder.builder_id);
  if (grant) await grant.run();
  // #5814: under the price model the seller is paid at the sale. The line is written as an order now and its seller sent their cents from
  // higglehaven's balance (worker/lib/tab-front.js), unless the seller cannot be paid or is at their cap of uncollected sales: then the line
  // stays as it is and is paid when the tab is collected. Never a reason to fail the Buy: the product is on the tab and is the shopper's,
  // and a step that stopped half way is finished before the tab is collected (ensureFrontedOrders). A retry of the Buy tries again.
  if (bankPriceModelEnabled(env)) {
    try {
      await frontTabSale(env, { userId: user.user_id, buyerBuilderId: buyerBuilder.builder_id, tabId: added.tabId, linePurchaseId: purchaseId });
    } catch (error) {
      console.error('tab: the sale went on the tab but was not written as an order now', purchaseId, error?.message || error);
    }
  }
  const tab = await db.prepare('SELECT amount_cents FROM purchase_tabs WHERE tab_id = ?').bind(added.tabId).first();
  // `taxCents` is the part of what this product put on the tab that is sales tax, said only when there is any (read back from the line, so a retry
  // that finds the line already there says what it holds, not what would be worked out today).
  const line = await db.prepare('SELECT amount_cents, tax_cents FROM purchase_tab_lines WHERE purchase_id = ?').bind(purchaseId).first();
  const saidTax = line && line.tax_cents > 0 ? { taxCents: line.tax_cents } : {};
  // #5813: under the price model the product's price in the world is its card price, and what went on the tab is its bank price (and
  // its tax). `addedCents` says that figure, so the page can name it where the result is read.
  const saidAdded = bankPriceModelEnabled(env) && line ? { addedCents: line.amount_cents + (line.tax_cents ?? 0) } : {};
  return json({ tab: { onTab: true, tabId: added.tabId, tabCents: tab?.amount_cents ?? null, productName: template.name, ...saidTax, ...saidAdded } }, added.added ? 201 : 200);
}

// The tab plus this product is at least the card minimum: the product becomes the extra line of the tab's cart order and the saved card is charged for all
// of it (worker/lib/tab-charge.js), off-session. The cart finalize then writes a real purchase for every line, pays the sellers and credits the builders
// from the money collected, and grants this product's ownership with its purchase. A card that refuses leaves the tab as it was and nothing bought.
async function chargeOnTab(env, db, { user, buyerBuilder, instance, template, landlet, tax = null }) {
  const tab = await db.prepare("SELECT tab_id FROM purchase_tabs WHERE user_id = ? AND state IN ('open', 'failed')").bind(user.user_id).first();
  if (!tab) throw new HttpError('This purchase cannot go on your tab right now.', 409, { code: ERROR_CODES.TAB_BUSY, reason: 'tab_charging' });
  const row = {
    amount_cents: tabPriceOf(env, template), instance_id: instance.instance_id, template_id: template.template_id, seller_id: template.seller_id,
    landlet_owner_builder_id: landlet.owner_builder_id, product_name: template.name, buyer_label: buyerBuilder.label,
    is_avatar_category: template.category === 'avatar' ? 1 : 0, is_animation_category: template.category === 'animation' ? 1 : 0,
    // The product that brings the tab to the minimum is taxed like the lines before it; its order line carries the tax on top of its price.
    tax_cents: tax ? tax.taxCents : 0, tax_rate_bps: tax ? tax.rateBps : null, tax_location_code: tax ? tax.locationCode : null,
  };
  // #5814: under the price model this product carries all of what the card adds to the payment and is taxed on its price and that together,
  // so it is priced against the tab's lines once they are fixed (startTabSettlement calls this with them).
  const extraLines = bankPriceModelEnabled(env) ? (tabLines) => collectingLinesUnderModel(env, tabLines, [row]) : tabLinesAsOrderLines(env, [row]);
  const out = await chargeTab(env, { userId: user.user_id, buyerBuilderId: buyerBuilder.builder_id, tabId: tab.tab_id, extraLines });
  if (out.paid) {
    // #5813: under the price model the page says what the card was charged for this product and the tab together (`chargedCents`, the
    // order's own total, tax included) and the sales tax this product carried in it (the order line's, which is on its price and what
    // the card added; `tax.taxCents` is on its bank price alone).
    let model = {};
    if (bankPriceModelEnabled(env)) {
      const order = await db.prepare('SELECT total_cents FROM basket_orders WHERE basket_order_id = ?').bind(out.basketOrderId).first();
      const own = await db.prepare('SELECT tax_cents FROM purchases WHERE basket_order_id = ? AND instance_id = ? AND tab_id IS NULL ORDER BY basket_line_no DESC LIMIT 1').bind(out.basketOrderId, instance.instance_id).first();
      model = { ...(order ? { chargedCents: order.total_cents } : {}), ...(own && own.tax_cents > 0 ? { taxCents: own.tax_cents } : {}) };
    }
    return json({ tab: { onTab: false, charged: true, productName: template.name, ...(tax && tax.taxCents > 0 ? { taxCents: tax.taxCents } : {}), ...model } }, 201);
  }
  if (out.reason === 'card_declined' || out.reason === 'needs_action') throw new HttpError('Your card did not go through.', 402, { code: ERROR_CODES.TAB_CARD_DECLINED });
  if (out.reason === 'no_card') throw new HttpError('A card has to be saved for your tab first.', 409, { code: ERROR_CODES.TAB_NEEDS_CARD });
  if (out.reason === 'provider_rejected') throw new HttpError('This purchase could not be completed right now.', 503, { code: ERROR_CODES.TAB_PAYMENT_UNAVAILABLE }); // #5608: ours, not the card
  throw new HttpError('This purchase cannot go on your tab right now.', 409, { code: ERROR_CODES.TAB_BUSY, reason: out.reason });
}
