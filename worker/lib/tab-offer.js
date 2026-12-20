// #5135: whether a product can be bought on this shopper's tab, said in the purchase quote so the page knows what Buy should do. Read only:
// it writes nothing and moves no money. Answered only while TAB_PURCHASES_ENABLED is on (off today), so with the switch off the quote is what it
// always was. The rules are the design's (planTabbedPurchase in worker/lib/tab-state.js): a product that needs no shipping, under the card
// minimum, from a seller who has not turned tabs off, and an account whose tab is not charging or failed and has room for it.
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js';
import { isDigitalGoodTemplate } from './shipping-address.js';
import { planTabbedPurchase, tabPurchasesEnabled } from './tab-state.js';

// Answers null (nothing to say: tabs are off, or the product is not one a tab could ever apply to), or
//   { action: 'add', hasCard, tabCents, newTabCents }   the product goes on the tab, which will then owe newTabCents
//   { action: 'charge', hasCard, tabCents, chargeCents } tab plus this product reaches the minimum: one card payment of chargeCents
//   { action: 'refuse', hasCard, reason }                reason is one of planTabbedPurchase's ('tab_failed', 'tab_charging', 'invalid_tab')
// `hasCard` is whether a card the shopper agreed to is saved (a confirmed tab_cards row); with none, the page first asks for it
// (src/shop/tabCardModal.js), which is also where the agreement is given, so planning here assumes it will be.
export async function tabOfferFor(env, db, { userId, template }) {
  if (!tabPurchasesEnabled(env)) return null;
  const price = template.price_cents;
  if (!Number.isInteger(price) || price <= 0 || price >= CARD_MINIMUM_CENTS) return null;
  if (!isDigitalGoodTemplate(template) || !template.seller_id) return null;
  if (template.stock_quantity != null) return null; // a stocked product is bought through the stock-checked path, not on a tab (yet)
  // Avatars and animations only: they are the products that are the shopper's at once through an ownership row. Any other digital good would get a
  // tab line and nothing to show for it, so it waits until it is decided what such a buyer owns before the page says "yours at once".
  if (template.category !== 'avatar' && template.category !== 'animation') return null;
  const seller = await db.prepare('SELECT accepts_tab FROM sellers WHERE seller_id = ?').bind(template.seller_id).first();
  if (!seller || seller.accepts_tab !== 1) return null;
  const [tab, card] = await Promise.all([
    db.prepare("SELECT state, amount_cents FROM purchase_tabs WHERE user_id = ? AND state IN ('open', 'charging', 'failed')").bind(userId).first(),
    db.prepare('SELECT 1 AS ok FROM tab_cards WHERE user_id = ? AND payment_method_id IS NOT NULL AND confirmed_at IS NOT NULL').bind(userId).first(),
  ]);
  const hasCard = Boolean(card);
  const tabCents = tab ? tab.amount_cents : 0;
  const plan = planTabbedPurchase({ tabCents, tabState: tab ? tab.state : null, priceCents: price, agreed: true });
  if (plan.action === 'add') return { action: 'add', hasCard, tabCents, newTabCents: plan.tabCents };
  if (plan.action === 'charge') return { action: 'charge', hasCard, tabCents, chargeCents: plan.chargeCents };
  if (plan.reason === 'not_tabbable') return null;
  return { action: 'refuse', hasCard, reason: plan.reason };
}
