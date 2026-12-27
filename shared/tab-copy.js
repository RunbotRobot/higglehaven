// #5135: what a shopper is told, in plain words, before a card is saved for a tab (a purchase too small for a card goes on
// a running tab; the card is charged for what is owed). Both figures come from the caller: the minimum from
// shared/card-minimum.js, and `formatCents` is the page's own money formatter, so nothing here is a second copy of either.
//
// #5813, under the price model (`capCents` given: the most a tab holds, from the server): a product's price in the world is its card
// price, and it goes on the tab at its price without what a card adds. The card companies' charge is added once, to the whole payment,
// when the tab is paid: with the shopper's next payment by card, or when a purchase would take the tab past its cap. Both are said,
// because the second charges the saved card with no sheet in between.
export function tabAgreementSentence(minimumCents, formatCents, { capCents = null } = {}) {
  const minimum = formatCents(minimumCents);
  if (Number.isInteger(capCents)) {
    return `A product priced under ${minimum} is too small to charge to a card on its own, so it goes on a tab and is yours at once. `
      + "It goes on at its price without the card companies' charge. "
      + `Your saved card is charged for what you owe, with the card companies' charge added once to the whole payment, when a purchase would take your tab past ${formatCents(capCents)}, `
      + 'or with your next payment by card, whichever comes first. Nothing is charged until then.';
  }
  return `A purchase under ${minimum} is too small to charge to a card on its own, so it goes on a tab and the product is yours at once. `
    + `Your card is charged for what you owe when the tab reaches ${minimum}, or when you next pay for a cart by card, whichever comes first. `
    + 'Nothing is charged until then.';
}

// What My purchases says under a tab still owed (GET /api/purchases/mine's `tab`), by its state. The same two moments as the agreement
// above, which are the two the server acts on: a small purchase that brings the tab to the minimum, and a cart paid by card. A product
// of the minimum or more bought alone is its own card payment and does not collect the tab.
// #5813: with `capCents` (the tab's answer carries it while the price model is on) the two moments are the model's: the next payment by
// card of any kind, and the purchase that would take the tab past its cap.
export function tabOwedNote(state, minimumCents, formatCents, { capCents = null } = {}) {
  const minimum = formatCents(minimumCents);
  if (state === 'charging') return 'Your card is being charged for this now.';
  if (Number.isInteger(capCents)) {
    const cap = formatCents(capCents);
    if (state === 'failed') {
      return `Your saved card did not go through for this. It is collected with your next payment by card, or with a purchase that would take your tab past ${cap}, where you can save a different card. `
        + 'Until then nothing new can go on your tab.';
    }
    return `Nothing is charged yet. Your saved card is charged for this, with the card companies' charge added once, when a purchase would take your tab past ${cap}, or with your next payment by card, whichever comes first.`;
  }
  if (state === 'failed') {
    return `Your saved card did not go through for this. It is collected when you next pay for a cart by card, or with a small purchase that brings it to ${minimum}, where you can save a different card. `
      + 'Until then nothing new can go on your tab.';
  }
  return `Nothing is charged yet. Your card is charged for this when your tab reaches ${minimum}, or when you next pay for a cart by card, whichever comes first.`;
}

// What the tab's window says first when it opens because the saved card refused the charge that collects the tab. Nothing was bought and
// nothing was charged; the card saved here replaces the old one and the same Buy is then made again.
export const TAB_CARD_REFUSED_LEAD = "Your saved card didn't go through, so nothing was bought and you were not charged. Save another card to pay what is on your tab and buy this.";

export const TAB_AGREE_LABEL = 'I agree to put small purchases on a tab';
export const TAB_SAVE_LABEL = 'Save this card for my tab';
export const TAB_NOT_AGREED = 'Tick the box to agree before saving a card for your tab.';
export const TAB_SAVE_FAILED = "We couldn't save your card for the tab. You were not charged. Try again in a moment.";
