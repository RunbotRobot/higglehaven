// #5135: whether a product can be bought on this shopper's tab, said in the purchase quote so the page knows what Buy should do. Read only:
// it writes nothing and moves no money. Answered only while TAB_PURCHASES_ENABLED is on (off today), so with the switch off the quote is what it
// always was. The rules are the design's (planTabbedPurchase in worker/lib/tab-state.js): a product that needs no shipping, under the card
// minimum, from a seller who has not turned tabs off, and an account whose tab is not charging or failed and has room for it.
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js';
import { isDigitalGoodTemplate } from './shipping-address.js';
import { planTabbedPurchase, tabPurchasesEnabled } from './tab-state.js';
import { HttpError, ERROR_CODES } from './http.js';
import { taxForPurchase } from './sales-tax-checkout.js';
import { salesTaxCents } from './sales-tax-amount.js';
import { bankPriceModelEnabled, bankPriceOfProduct } from './bank-price-amounts.js'; // #5814
import { TAB_CAP_BANK_CENTS, planTabbedPurchaseUnderModel, tabCollection } from './tab-model.js';

// #5814: what a product puts on a tab, before tax. Its price in the world as the tab was built; under the price model
// (BANK_PRICE_MODEL_ENABLED) its bank price, because a tab then holds bank prices and is collected at their card total.
export function tabPriceOf(env, template) {
  return bankPriceModelEnabled(env) ? bankPriceOfProduct(template) : template.price_cents;
}
// What a tab's lines hold, apart: their prices and the tax they were sold with. The tab's own figure is the two together.
export async function tabLineSums(db, tabId) {
  const row = await db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS price_cents, COALESCE(SUM(tax_cents), 0) AS tax_cents FROM purchase_tab_lines WHERE tab_id = ?').bind(tabId).first();
  return { priceCents: row?.price_cents ?? 0, taxCents: row?.tax_cents ?? 0 };
}

// The sales tax a small digital product is sold with, as a tab line keeps it: { taxCents, rateBps, locationCode }, or null when none is owed
// (sales tax off, or the sale is not to Washington). The address is the one every digital good uses: the buyer's saved default address, else the
// ZIP they type (`input.taxZip`). Throws the refusals of any purchase when the tax cannot be worked out (a ZIP is needed, the ZIP is not one, the
// rate is unavailable), so a Buy stops before anything is written. The tax is on the price alone: a tab line is one unit with no shipping.
// (#5814: under the price model that price is the bank price, which is what the line puts on the tab.)
export async function smallProductTax(env, db, { userId, template, input = {}, memo = undefined }) {
  const tax = await taxForPurchase(env, db, { userId, isDigitalGood: true, shippingAddress: null, input, ...(memo ? { memo } : {}) });
  return tax ? { taxCents: salesTaxCents(tabPriceOf(env, template), tax.rateBps), rateBps: tax.rateBps, locationCode: tax.locationCode ?? null } : null;
}

// The same for the quote, which is only a look and has no ZIP to offer: it never refuses. `unknown` says the tax could not be worked out yet
// (the Buy will ask for the ZIP, or refuse if the rate cannot be had), so the page does not promise a figure.
export async function smallProductTaxForQuote(env, db, { userId, template }) {
  try {
    return { tax: await smallProductTax(env, db, { userId, template }), unknown: false };
  } catch (err) {
    if (err instanceof HttpError && [ERROR_CODES.TAX_ZIP_NEEDED, ERROR_CODES.TAX_ZIP_INVALID, ERROR_CODES.TAX_UNAVAILABLE].includes(err.code)) return { tax: null, unknown: true };
    throw err;
  }
}

// Answers null (nothing to say: tabs are off, or the product is not one a tab could ever apply to), or
//   { action: 'add', hasCard, tabCents, newTabCents }   the product goes on the tab, which will then owe newTabCents
//   { action: 'charge', hasCard, tabCents, chargeCents } tab plus this product reaches the minimum: one card payment of chargeCents
//   { action: 'refuse', hasCard, reason }                reason is one of planTabbedPurchase's ('tab_failed', 'tab_charging', 'invalid_tab')
// `tax` is the product's sales tax (smallProductTax above) and the plan is made on price plus tax, which is what the tab would owe: `add` and
// `charge` then also say `taxCents` (the part of newTabCents or chargeCents that is this product's tax) when there is any. `taxUnknown` is
// passed on from the quote when the tax could not be worked out yet; the plan is then made on the price alone and the Buy plans again.
// A product whose price plus tax reaches the card minimum with nothing owed is not a tab purchase (a card can take it alone): null.
// `hasCard` is whether a card the shopper agreed to is saved (a confirmed tab_cards row); with none, the page first asks for it
// (src/shop/tabCardModal.js), which is also where the agreement is given, so planning here assumes it will be.
// #5814, under the price model: the same answers on bank prices. The product's bank price goes on the tab while the tab then holds 18 cents of
// bank prices or fewer; past that the purchase collects the tab, and `chargeCents` is the one card payment that does it (the card total of every
// bank price in it, the tax the tab's lines were sold with, and this product's tax on its price and what the card adds), `taxCents` this
// product's tax in that payment. `tabCents` and `newTabCents` stay what the tab owes in all (bank prices and their tax).
// #5813: both answers then also say `bankCents` (what this product puts on the tab: its price without what a card adds) and `capCents`
// (the most a tab holds of such prices), which is how the page knows to say the tab in the model's words (shared/tab-copy.js).
export async function tabOfferFor(env, db, { userId, template, tax = null, taxUnknown = false }) {
  return tabOfferForProducts(env, db, { userId, templates: [template], taxes: [tax], taxUnknown });
}

// A product a tab could ever take, its price apart: an avatar or an animation with no stock count, from a seller.
// Avatars and animations only: they are the products that are the shopper's at once through an ownership row. Any other digital good would get a
// tab line and nothing to show for it, so it waits until it is decided what such a buyer owns before the page says "yours at once".
function isTabKind(template) {
  if (!isDigitalGoodTemplate(template) || !template.seller_id) return false;
  if (template.stock_quantity != null) return false; // a stocked product is bought through the stock-checked path, not on a tab (yet)
  return template.category === 'avatar' || template.category === 'animation';
}

// #5784: the same offer for several products bought together (a cart's lines), which is how a cart does what Buy does for one product:
// Buy of one tab product is a tab cart of one. Every product must be one a tab takes, from a seller who takes tabs, and together they must be
// too small for a card alone (under the model: their bank prices at most the tab's cap; before it: their prices under the card minimum, and
// the plan then made on prices plus tax). The plan is made once, on the sum: together they go on the tab, or together they collect it in one
// card payment. `taxes` is each product's sales tax in the order of `templates` (null where none); `bankCents` and `taxCents` are sums.
export async function tabOfferForProducts(env, db, { userId, templates, taxes = [], taxUnknown = false }) {
  if (!tabPurchasesEnabled(env)) return null;
  if (!Array.isArray(templates) || templates.length === 0) return null;
  const model = bankPriceModelEnabled(env);
  const prices = templates.map((template) => tabPriceOf(env, template));
  if (prices.some((cents) => !Number.isInteger(cents) || cents <= 0)) return null;
  const price = prices.reduce((sum, cents) => sum + cents, 0);
  if (model ? price > TAB_CAP_BANK_CENTS : price >= CARD_MINIMUM_CENTS) return null;
  if (!templates.every(isTabKind)) return null;
  for (const sellerId of new Set(templates.map((template) => template.seller_id))) {
    const seller = await db.prepare('SELECT accepts_tab FROM sellers WHERE seller_id = ?').bind(sellerId).first();
    if (!seller || seller.accepts_tab !== 1) return null;
  }
  const [tab, card] = await Promise.all([
    db.prepare("SELECT tab_id, state, amount_cents FROM purchase_tabs WHERE user_id = ? AND state IN ('open', 'charging', 'failed')").bind(userId).first(),
    db.prepare('SELECT 1 AS ok FROM tab_cards WHERE user_id = ? AND payment_method_id IS NOT NULL AND confirmed_at IS NOT NULL').bind(userId).first(),
  ]);
  const hasCard = Boolean(card);
  const tabCents = tab ? tab.amount_cents : 0;
  const taxOf = (i) => (taxes[i] && Number.isInteger(taxes[i].taxCents) && taxes[i].taxCents > 0 ? taxes[i].taxCents : 0);
  const taxCents = templates.reduce((sum, _template, i) => sum + taxOf(i), 0);
  if (model) {
    const held = tab ? await tabLineSums(db, tab.tab_id) : { priceCents: 0, taxCents: 0 };
    const plan = planTabbedPurchaseUnderModel({ tabBankCents: held.priceCents, tabState: tab ? tab.state : null, bankCents: price, agreed: true });
    const unknown = taxUnknown ? { taxUnknown: true } : {};
    const said = { bankCents: price, capCents: TAB_CAP_BANK_CENTS };
    if (plan.action === 'add') return { action: 'add', hasCard, tabCents, newTabCents: tabCents + price + taxCents, ...said, ...(taxCents > 0 ? { taxCents } : {}), ...unknown };
    if (plan.action === 'charge') {
      const collection = tabCollection({
        tabBankCents: held.priceCents, tabTaxCents: held.taxCents,
        lines: templates.map((template, i) => ({ bankCents: prices[i], taxRateBps: taxes[i] ? taxes[i].rateBps : null, key: template.template_id })),
      });
      return { action: 'charge', hasCard, tabCents, chargeCents: collection.chargeCents, ...said, ...(collection.taxCents > 0 ? { taxCents: collection.taxCents } : {}), ...unknown };
    }
    if (plan.reason === 'not_tabbable') return null;
    return { action: 'refuse', hasCard, reason: plan.reason };
  }
  const said = { ...(taxCents > 0 ? { taxCents } : {}), ...(taxUnknown ? { taxUnknown: true } : {}) };
  const plan = planTabbedPurchase({ tabCents, tabState: tab ? tab.state : null, priceCents: price + taxCents, agreed: true });
  if (plan.action === 'add') return { action: 'add', hasCard, tabCents, newTabCents: plan.tabCents, ...said };
  if (plan.action === 'charge') return { action: 'charge', hasCard, tabCents, chargeCents: plan.chargeCents, ...said };
  if (plan.reason === 'not_tabbable') return null;
  return { action: 'refuse', hasCard, reason: plan.reason };
}

// #5784: what the cart's quote says about a tab, from the lines the quote itself judged (worker/lib/basket-quote.js hands them over, so
// nothing is looked up twice). `lines` are the cart's buyable lines, [{ template, paysWithCard, held, quantity }]. A line the checkout takes
// with no payment (priced 0, no card) is not part of any payment and is left out; any other line must be one unit of a product bought by
// card and not held. Null when tabs are off or the cart is not a tab cart, and then the quote is what it always was. Never a refusal: a tax
// that cannot be worked out yet is `taxUnknown`, and paying asks for the ZIP.
export async function tabOfferForCartLines(env, db, { userId, lines }) {
  if (!tabPurchasesEnabled(env) || !Array.isArray(lines)) return null;
  const paying = lines.filter((line) => !(line.paysWithCard === false && line.template.price_cents === 0 && line.template.seller_id));
  if (paying.length === 0 || paying.some((line) => line.paysWithCard !== true || line.held === true || line.quantity !== 1)) return null;
  const templates = paying.map((line) => line.template);
  // Settled on price first, so a cart no tab could take costs no tax lookup.
  if (!(await tabOfferForProducts(env, db, { userId, templates }))) return null;
  const taxes = [];
  let taxUnknown = false;
  const memo = new Map();
  for (const template of templates) {
    try {
      taxes.push(await smallProductTax(env, db, { userId, template, memo }));
    } catch (err) {
      if (!(err instanceof HttpError) || ![ERROR_CODES.TAX_ZIP_NEEDED, ERROR_CODES.TAX_ZIP_INVALID, ERROR_CODES.TAX_UNAVAILABLE].includes(err.code)) throw err;
      taxes.push(null);
      taxUnknown = true;
    }
  }
  return tabOfferForProducts(env, db, { userId, templates, taxes, taxUnknown });
}
