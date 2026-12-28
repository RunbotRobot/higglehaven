// #5135: the Buy of a small product on the shopper's tab, as the page runs it, kept free of the DOM and the network (both are passed in) so each
// outcome is unit-tested. With sales tax, the server may ask for the one ZIP a sale with no address on file is taxed at; the question is the
// one every purchase uses (withTaxZip), and the same Buy is made again with the answer.
//
// buy(taxZip): makes the request (taxZip is undefined the first time). askZip(code, previous): asks for the ZIP, null when they cancel.
// askAnotherCard(): the saved card refused the charge that collects the tab (`tab_card_declined`: nothing was bought, nothing was charged);
// it offers to save another card and answers { outcome: 'saved' | 'simulated' | 'cancelled' }. With another card saved the same Buy is made
// once more, with the ZIP already typed. Without it (or when the second card refuses too) the refusal is thrown for the caller's notice.
// Answers one of:
//   { outcome: 'bought', tab }        it is theirs: `tab` is the server's answer ({ onTab, tabCents, taxCents?, charged? })
//   { outcome: 'cancelled' }          they closed the ZIP question, or the window that takes another card: nothing was bought, and
//                                     nothing more is owed than before
//   { outcome: 'use_card', taxZip }   with its sales tax the product reaches the card minimum by itself, so it is not a tab purchase:
//                                     the ordinary card payment is the way to buy it (taxZip is the ZIP they typed, if any, so it is not asked twice)
// Any other refusal is thrown as it is, for the caller's own error line.
import { withTaxZip } from './taxZip.js';

export async function buyOnTab({ buy, askZip, askAnotherCard }) {
  let typedZip;
  const attempt = () => withTaxZip((taxZip) => { typedZip = taxZip ?? typedZip; return buy(typedZip); }, askZip);
  try {
    let result;
    try {
      result = await attempt();
    } catch (err) {
      if (err?.code !== 'tab_card_declined' || !askAnotherCard) throw err;
      const card = await askAnotherCard();
      if (!card || card.outcome === 'cancelled') return { outcome: 'cancelled' };
      result = await attempt();
    }
    if (result === null || result === undefined) return { outcome: 'cancelled' };
    // #5784: a cart on the tab may have taken its free products with it; they are handed on for the same celebration.
    return { outcome: 'bought', tab: result.tab ?? null, ...(Array.isArray(result.freePurchases) ? { freePurchases: result.freePurchases } : {}) };
  } catch (err) {
    if (err?.code === 'tab_not_available' && err?.body?.reason === 'card_can_take_it') return { outcome: 'use_card', taxZip: typedZip };
    throw err;
  }
}

// What the product's card says once it is bought. With no tax it is what it always was. With tax, the cost is named for what it is, in
// dollars, where the result of the purchase is read: on the tab with the product, or charged with it when the tab was collected at once.
// #5813, under the price model (the answer then says `addedCents` or `chargedCents`): the product's price in the world was its card price,
// so the line says in dollars what went on the tab, or what the card was charged for this and the tab together.
export function tabBoughtLine(tab, money) {
  const taxCents = Number.isInteger(tab?.taxCents) && tab.taxCents > 0 ? tab.taxCents : 0;
  if (tab?.charged && Number.isInteger(tab.chargedCents)) {
    return `Yours now. Your card was charged ${money(tab.chargedCents)} for this and what was on your tab.${taxCents > 0 ? ` ${money(taxCents)} of that is Washington sales tax on this product.` : ''}`;
  }
  if (!tab?.charged && Number.isInteger(tab?.addedCents)) {
    const went = taxCents > 0 ? `${money(tab.addedCents - taxCents)} and ${money(taxCents)} Washington sales tax` : money(tab.addedCents);
    return `Yours now. ${went} went on your tab; nothing is charged yet.`;
  }
  if (taxCents === 0) return 'Yours now.';
  return tab.charged
    ? `Yours now. ${money(taxCents)} Washington sales tax was charged with it.`
    : `Yours now. ${money(taxCents)} Washington sales tax went on your tab with it.`;
}
