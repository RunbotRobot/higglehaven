// #5135: Buy on a tab. A small digital product goes on the shopper's tab and is theirs at once; nothing is charged and nobody is paid yet,
// because the tab is settled by one card charge later (a later slice). Behind TAB_PURCHASES_ENABLED (off): the route answers 404 while it is.
//
// Per the design addendum on the issue, this writes NO `purchases` row (about 98 queries read that table, and each would have to skip an
// uncollected sale): only a tab line (worker/lib/tab-ledger.js) plus the ownership an avatar or animation grants, with a NULL purchase id
// (owned_avatars / owned_animations allow it). Seller Orders, payouts, tax figures and the builder's earnings therefore see nothing until the
// tab settles. The quote's `tabOffer` is advisory: the plan is recomputed here, at the moment of buying, from the live tab and card.
import { json, HttpError, ERROR_CODES } from './http.js';
import { tabPurchasesEnabled } from './tab-state.js';
import { tabOfferFor } from './tab-offer.js';
import { addLineToTab } from './tab-ledger.js';
import { chargeTab } from './tab-charge.js';
import { checkRateLimit } from './rate-limit.js';
import { tabLinesAsOrderLines } from './tab-settle.js';

// The ownership an avatar or an animation grants, written after the line is on the tab (never before) and idempotent, so a retry that finds the
// line already there grants again harmlessly if the first attempt stopped between the two. The per-purchase side tables
// (owned_*_purchases) need a real purchase row and are written at settlement.
function grantOwnershipStatement(db, template, buyerBuilderId) {
  if (template.category === 'avatar') return db.prepare('INSERT OR IGNORE INTO owned_avatars (builder_id, template_id, purchase_id) VALUES (?, ?, NULL)').bind(buyerBuilderId, template.template_id);
  if (template.category === 'animation') return db.prepare('INSERT OR IGNORE INTO owned_animations (builder_id, template_id, purchase_id) VALUES (?, ?, NULL)').bind(buyerBuilderId, template.template_id);
  return null;
}

// How many times a window a failed tab's card is tried again (a first charge on an open tab is not counted: it is one try).
const TAB_RETRY_RATE_LIMIT_MAX = 3;

export async function buyOnTab(env, db, { user, buyerBuilder, instance, template, landlet }) {
  if (!tabPurchasesEnabled(env)) throw new HttpError('Not found', 404);
  const offer = await tabOfferFor(env, db, { userId: user.user_id, template });
  if (!offer) throw new HttpError('This product cannot go on a tab.', 400, { code: ERROR_CODES.TAB_NOT_AVAILABLE });
  // The offer says what would happen. A "charge" (the tab plus this product reaches the card minimum) collects the whole tab and this product in one card payment.
  if (offer.action !== 'add' && offer.action !== 'charge') throw new HttpError('This purchase cannot go on your tab right now.', 409, { code: ERROR_CODES.TAB_BUSY, reason: offer.reason });
  if (!offer.hasCard) throw new HttpError('A card has to be saved for your tab first.', 409, { code: ERROR_CODES.TAB_NEEDS_CARD });
  const agreed = await db.prepare('SELECT 1 AS ok FROM tab_cards WHERE user_id = ? AND agreed_at IS NOT NULL').bind(user.user_id).first();
  if (!agreed) throw new HttpError('A card has to be saved for your tab first.', 409, { code: ERROR_CODES.TAB_NEEDS_CARD });

  if (offer.action === 'charge') return chargeOnTab(env, db, { user, buyerBuilder, instance, template, landlet });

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
    priceCents: template.price_cents,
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
  const tab = await db.prepare('SELECT amount_cents FROM purchase_tabs WHERE tab_id = ?').bind(added.tabId).first();
  return json({ tab: { onTab: true, tabId: added.tabId, tabCents: tab?.amount_cents ?? null, productName: template.name } }, added.added ? 201 : 200);
}

// The tab plus this product is at least the card minimum: the product becomes the extra line of the tab's cart order and the saved card is charged for all
// of it (worker/lib/tab-charge.js), off-session. The cart finalize then writes a real purchase for every line, pays the sellers and credits the builders
// from the money collected, and grants this product's ownership with its purchase. A card that refuses leaves the tab as it was and nothing bought.
async function chargeOnTab(env, db, { user, buyerBuilder, instance, template, landlet }) {
  const tab = await db.prepare("SELECT tab_id, state FROM purchase_tabs WHERE user_id = ? AND state IN ('open', 'failed')").bind(user.user_id).first();
  if (!tab) throw new HttpError('This purchase cannot go on your tab right now.', 409, { code: ERROR_CODES.TAB_BUSY, reason: 'tab_charging' });
  // A tab whose card already refused is tried again only a few times a window, so repeated declines do not pile up on one card. The answer says how long to wait.
  if (tab.state === 'failed') await checkRateLimit(db, `tab-retry:${user.user_id}`, TAB_RETRY_RATE_LIMIT_MAX);
  const extraLines = tabLinesAsOrderLines(env, [{
    amount_cents: template.price_cents, instance_id: instance.instance_id, template_id: template.template_id, seller_id: template.seller_id,
    landlet_owner_builder_id: landlet.owner_builder_id, product_name: template.name, buyer_label: buyerBuilder.label,
    is_avatar_category: template.category === 'avatar' ? 1 : 0, is_animation_category: template.category === 'animation' ? 1 : 0,
  }]);
  const out = await chargeTab(env, { userId: user.user_id, buyerBuilderId: buyerBuilder.builder_id, tabId: tab.tab_id, extraLines });
  if (out.paid) return json({ tab: { onTab: false, charged: true, productName: template.name } }, 201);
  if (out.reason === 'card_declined' || out.reason === 'needs_action') throw new HttpError('Your card did not go through.', 402, { code: ERROR_CODES.TAB_CARD_DECLINED });
  if (out.reason === 'no_card') throw new HttpError('A card has to be saved for your tab first.', 409, { code: ERROR_CODES.TAB_NEEDS_CARD });
  throw new HttpError('This purchase cannot go on your tab right now.', 409, { code: ERROR_CODES.TAB_BUSY, reason: out.reason });
}
