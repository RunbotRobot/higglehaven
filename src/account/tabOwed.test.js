// #5135: what My purchases says about a tab still owed. The words, not the drawing.
import { describe, expect, it } from 'vitest';
import { tabOwedHeadText, tabOwedLineText } from './myPurchases.js';
import { tabOwedNote, tabAgreementSentence } from '../../shared/tab-copy.js';

const money = (cents) => `$${(cents / 100).toFixed(2)}`;

describe('a tab still owed, in My purchases', () => {
  it('heads it with what is owed', () => {
    expect(tabOwedHeadText({ owedCents: 43 })).toBe('On your tab · $0.43');
  });

  it('names each product with its seller and price, and its sales tax for what it is', () => {
    expect(tabOwedLineText({ productName: 'Pocket Sprite', sellerName: 'neighbor', createdAt: null, priceCents: 30, taxCents: 3 })).toBe('Pocket Sprite · neighbor · $0.30 + $0.03 Washington sales tax');
    expect(tabOwedLineText({ productName: 'Tiny Wisp', sellerName: null, createdAt: null, priceCents: 10, taxCents: 0 })).toBe('Tiny Wisp · $0.10');
  });

  it('says when the card is charged, with the same two moments the agreement names', () => {
    const open = tabOwedNote('open', 50, money);
    expect(open).toBe('Nothing is charged yet. Your card is charged for this when your tab reaches $0.50, or when you next pay for a cart by card, whichever comes first.');
    expect(tabAgreementSentence(50, money)).toContain('when the tab reaches $0.50, or when you next pay for a cart by card, whichever comes first');
  });

  it('says so while it is being charged, and says what a failed card means and when it is collected', () => {
    expect(tabOwedNote('charging', 50, money)).toBe('Your card is being charged for this now.');
    expect(tabOwedNote('failed', 50, money)).toBe('Your saved card did not go through for this. It is collected when you next pay for a cart by card, or with a small purchase that brings it to $0.50, where you can save a different card. Until then nothing new can go on your tab.');
  });
});

// #5813: under the price model a tab holds prices without what a card adds, and is paid with the next payment by card or when a purchase
// would take it past its cap (18 cents). The answer carries the cap, and the words follow it.
describe('a tab still owed, under the price model', () => {
  it('says the two moments the server acts on, and that the card companies\' charge is added once', () => {
    expect(tabOwedNote('open', 50, money, { capCents: 18 }))
      .toBe("Nothing is charged yet. Your saved card is charged for this, with the card companies' charge added once, when a purchase would take your tab past $0.18, or with your next payment by card, whichever comes first.");
    expect(tabOwedNote('charging', 50, money, { capCents: 18 })).toBe('Your card is being charged for this now.');
    expect(tabOwedNote('failed', 50, money, { capCents: 18 }))
      .toBe('Your saved card did not go through for this. It is collected with your next payment by card, or with a purchase that would take your tab past $0.18, where you can save a different card. Until then nothing new can go on your tab.');
  });
  it('the agreement says what goes on the tab and when the saved card is charged, before a card is saved', () => {
    expect(tabAgreementSentence(50, money, { capCents: 18 })).toBe(
      "A product priced under $0.50 is too small to charge to a card on its own, so it goes on a tab and is yours at once. It goes on at its price without the card companies' charge. "
      + "Your saved card is charged for what you owe, with the card companies' charge added once to the whole payment, when a purchase would take your tab past $0.18, or with your next payment by card, whichever comes first. "
      + 'Nothing is charged until then.',
    );
  });
  it('with no cap in the answer (the model off) both read as they always did', () => {
    expect(tabOwedNote('open', 50, money, { capCents: null })).toBe(tabOwedNote('open', 50, money));
    expect(tabAgreementSentence(50, money, {})).toBe(tabAgreementSentence(50, money));
  });
});
