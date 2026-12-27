// #5814 (leaf 8 of #5795, slice a): the tab's rules under the price model, as pure functions. Nothing reads them yet: the tab is
// still off while BANK_PRICE_MODEL_ENABLED is on (tabPurchasesEnabled in worker/lib/tab-state.js), and both switches are off.
//
// What changes against the tab as built (#5135, worker/lib/tab-state.js), from the owner's decision "A bank price and a card
// price" (2026-12-26) and section 9 of the design on #5795:
//  - a tab holds BANK prices. A purchase goes on it while the card total of the tab and it together is under the card minimum,
//    so an open tab never holds more than 18 cents of bank prices (today: 49 cents of prices in the world);
//  - the purchase that takes it past that collects the lot in one card payment of `cardTotalCents(the bank prices together)`:
//    one payment, one flat 30 cents;
//  - the seller is paid at the sale, from higglehaven's balance, and the builder credited; higglehaven's own share waits for
//    the collection. A seller is fronted only up to a cap of what is still uncollected, and past it is paid at collection.
//
// A line keeps the sales tax worked out at the sale on its bank price, as a tab line keeps its tax today, so the figure a
// shopper is told they owe never changes. All of what a card adds at collection is charged with, and taxed with, the
// purchases that collect the tab, so tax is still taken on everything paid before tax.
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js';
import { SHARE_UNITS_PER_CENT } from '../../shared/money.js';
import { SHARE_PERCENT, cardPayment, cardTotalCents } from '../../shared/bank-price.js';
import { salesTaxCents } from './sales-tax-amount.js';
import { TAB_STATES, TAB_CAP_CENTS } from './tab-state.js';

// The most bank prices an open tab can hold: the largest amount whose card total is still under what a card can be charged.
// Worked out from the arithmetic, not typed, so it moves with the card rate (18 cents today: its card total is 49).
export const TAB_CAP_BANK_CENTS = (() => {
  let cents = 0;
  while (cardTotalCents(cents + 1) < CARD_MINIMUM_CENTS) cents += 1;
  return cents;
})();

// What higglehaven has sent for a sale before it is collected: the seller's 97% and the builder's 1% of the bank price. Its own
// share and the processing share are not out of pocket. So the most one account's tab can cost, in units (17.64 cents today).
const FRONTED_PERCENT = SHARE_PERCENT.seller + SHARE_PERCENT.builder;
export const TAB_MAX_LOSS_UNITS = TAB_CAP_BANK_CENTS * FRONTED_PERCENT * (SHARE_UNITS_PER_CENT / 100);

// The most one seller is fronted on tabs not yet collected (owner's default 3 on #5795). Past it that seller's tab sales are
// paid at collection, as every tab sale is today; the shopper is never refused and sees no difference.
export const TAB_FRONT_CAP_CENTS = 500;
// What the safe-payout figure (#5098) keeps back while tabs are on, so a fronting Transfer does not fail for want of balance.
export const TAB_FLOAT_CENTS = 2000;

// What to do with a purchase of a product whose bank price is `bankCents` when the shopper's tab holds `tabBankCents` of bank
// prices (0 when none; the lines' prices, without their tax). The same answers as planTabbedPurchase, on bank prices:
//  - { action: 'add', tabBankCents }  it goes on the tab, which stays under the minimum;
//  - { action: 'charge', bankCents, cardTotalCents }  together they reach it: one card payment now of the card total (plus tax);
//  - { action: 'refuse', reason }  not agreed, a tab being charged, a failed tab this would not clear, or not a tab's product.
export function planTabbedPurchaseUnderModel({ tabBankCents = 0, tabState = null, bankCents, agreed }) {
  if (!Number.isInteger(bankCents) || bankCents <= 0) return { action: 'refuse', reason: 'not_tabbable' };
  if (bankCents > TAB_CAP_BANK_CENTS && tabBankCents === 0) return { action: 'refuse', reason: 'not_tabbable' }; // a card can take this one alone
  if (agreed !== true) return { action: 'refuse', reason: 'not_agreed' };
  if (tabState === TAB_STATES.CHARGING) return { action: 'refuse', reason: 'tab_charging' };
  // A tab opened before the model holds prices in the world, up to the old cap. What it holds is what the shopper owes, so it is read as bank
  // prices owed: it takes no more lines (it is over this cap) and the next purchase collects it.
  if (!Number.isInteger(tabBankCents) || tabBankCents < 0 || tabBankCents > TAB_CAP_CENTS) return { action: 'refuse', reason: 'invalid_tab' };
  const total = tabBankCents + bankCents;
  // A failed tab (its card refused) takes no new lines: only a purchase that brings it to a payment a card can take collects it.
  if (tabState === TAB_STATES.FAILED && total <= TAB_CAP_BANK_CENTS) return { action: 'refuse', reason: 'tab_failed' };
  if (total <= TAB_CAP_BANK_CENTS) return { action: 'add', tabBankCents: total };
  return { action: 'charge', bankCents: total, cardTotalCents: cardTotalCents(total) };
}

// The sales tax a tab line is sold with: on its bank price, at the rate of the sale (null when none is owed).
export function tabLineTaxCents(bankCents, rateBps) {
  return salesTaxCents(bankCents, rateBps);
}

// One card payment that collects a tab. `tabBankCents` and `tabTaxCents` are what the tab's lines owe (their bank prices and
// the tax they were sold with); `lines` are the purchases making the payment, [{ bankCents, taxRateBps, key }] (the one
// product that brought the tab to the minimum, or a cart's own lines). Answers:
//   cardTotalCents  the card total of every bank price in the payment, the tab's included
//   addedCents      what the card adds to them, all of it carried by `lines`
//   lines           [{ bankCents, cardPartCents, taxCents }] in the order given: each line's part of the addition, and its tax
//                   on its bank price and that part together (what the shopper pays for it before tax)
//   taxCents        the lines' tax; chargeCents: what the card is charged, tax and the tab's own tax included
export function tabCollection({ tabBankCents, tabTaxCents = 0, lines }) {
  if (!Number.isInteger(tabBankCents) || tabBankCents < 0) throw new RangeError('tabBankCents must be a whole number of cents');
  if (!Number.isInteger(tabTaxCents) || tabTaxCents < 0) throw new RangeError('tabTaxCents must be a whole number of cents');
  const payment = cardPayment(lines, { alsoCollectedCents: tabBankCents });
  const out = lines.map((line, index) => {
    const cardPartCents = payment.added[index];
    return { bankCents: line.bankCents, cardPartCents, taxCents: salesTaxCents(line.bankCents + cardPartCents, line.taxRateBps ?? null) };
  });
  const taxCents = out.reduce((sum, line) => sum + line.taxCents, 0);
  return {
    bankCents: payment.bankTotalCents,
    cardTotalCents: payment.cardTotalCents,
    addedCents: payment.addedCents,
    lines: out,
    taxCents,
    chargeCents: payment.cardTotalCents + tabTaxCents + taxCents,
  };
}

// Whether the seller of a tab sale is paid at the sale. `sellerCents` is what the sale sends them (the whole cents their carry
// decides, which can be nothing on a very small price), `sellerFrontedCents` what they have already been sent for tab sales not
// yet collected. Not fronted: a seller who cannot be paid yet (their share would be held, #5272), or one this sale would take
// past the cap. (A Transfer Stripe refuses for want of balance is the third case; that is Stripe's answer, not a rule here.)
// A sale that is not fronted is a tab line as it is today: no order until collection, paid from the collected money.
export function tabFrontingFor({ sellerCanBePaid, sellerFrontedCents = 0, sellerCents, capCents = TAB_FRONT_CAP_CENTS }) {
  if (!Number.isInteger(sellerCents) || sellerCents < 0) throw new RangeError('sellerCents must be a whole number of cents');
  if (!Number.isInteger(sellerFrontedCents) || sellerFrontedCents < 0) throw new RangeError('sellerFrontedCents must be a whole number of cents');
  if (sellerCanBePaid !== true) return { front: false, reason: 'seller_not_payable' };
  if (sellerFrontedCents + sellerCents > capCents) return { front: false, reason: 'seller_cap' };
  return { front: true, transferCents: sellerCents };
}
