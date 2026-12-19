// #5135: what a shopper is told, in plain words, before a card is saved for a tab (a purchase too small for a card goes on
// a running tab; the card is charged for what is owed). Both figures come from the caller: the minimum from
// shared/card-minimum.js, and `formatCents` is the page's own money formatter, so nothing here is a second copy of either.
export function tabAgreementSentence(minimumCents, formatCents) {
  const minimum = formatCents(minimumCents);
  return `A purchase under ${minimum} is too small to charge to a card on its own, so it goes on a tab and the product is yours at once. `
    + `Your card is charged for what you owe when the tab reaches ${minimum}, or with your next purchase, whichever comes first. `
    + 'Nothing is charged until then.';
}

export const TAB_AGREE_LABEL = 'I agree to put small purchases on a tab';
export const TAB_SAVE_LABEL = 'Save this card for my tab';
export const TAB_NOT_AGREED = 'Tick the box to agree before saving a card for your tab.';
export const TAB_SAVE_FAILED = "We couldn't save your card for the tab. You were not charged. Try again in a moment.";
