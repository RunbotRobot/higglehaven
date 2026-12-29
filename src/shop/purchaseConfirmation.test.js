import { describe, it, expect } from 'vitest';
import { boughtThings, whatWasBought, whatWasPaid, whatComesNext, purchaseConfirmation, bankConfirmation, CONFIRMATION_TITLE, MY_AVATARS_PLACE } from './purchaseConfirmation.js';

const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const avatar = { templateId: 't-avatar', productName: 'Moss Walker', productKind: 'avatar', quantity: 1, isDigitalGood: true };
const animation = { templateId: 't-anim', productName: 'Gentle Sway', productKind: 'animation', quantity: 1, isDigitalGood: true };
const crate = { templateId: 't-crate', productName: 'Card Crate', productKind: 'decor', quantity: 2, isDigitalGood: false };

describe('the confirmation after a purchase (#5804)', () => {
  it('names one product, and how many of it', () => {
    expect(whatWasBought(boughtThings([avatar]))).toBe('Moss Walker is yours.');
    expect(whatWasBought(boughtThings([crate]))).toBe('2 of Card Crate are yours.');
  });

  it('adds up the same product bought on two lines, and names several products', () => {
    expect(boughtThings([crate, { ...crate, quantity: 1 }])).toHaveLength(1);
    expect(whatWasBought(boughtThings([crate, { ...crate, quantity: 1 }]))).toBe('3 of Card Crate are yours.');
    expect(whatWasBought(boughtThings([avatar, animation, crate]))).toBe('These 4 products are yours: Moss Walker, Gentle Sway and Card Crate.');
  });

  it('names three of a long cart and counts the rest', () => {
    const many = ['A', 'B', 'C', 'D', 'E'].map((name) => ({ templateId: name, productName: name, productKind: 'decor', quantity: 1, isDigitalGood: false }));
    expect(whatWasBought(boughtThings(many))).toBe('These 5 products are yours: A, B, C and 2 more.');
  });

  it('never fails on an order with no name: it says a product is theirs', () => {
    expect(whatWasBought(boughtThings([{ purchaseId: 'p1', quantity: 1 }]))).toBe('Your product is yours.');
    expect(whatWasBought([])).toBe('Your purchase is complete.');
  });

  it('says what the card was charged only when a card was charged', () => {
    expect(whatWasPaid({ paid: { cents: 2070 }, money })).toBe('Your card was charged $20.70.');
    expect(whatWasPaid({ paid: { cents: 80, tabCents: 30 }, money })).toBe('Your card was charged $0.80, $0.30 of it for what was on your tab.');
    expect(whatWasPaid({ paid: null, money })).toBe('Nothing was charged.');
    // #5924: a cart paid from the buyer's own seller earnings says where the money came from, and never names a card.
    expect(whatWasPaid({ paid: { cents: 2000, fromEarnings: true }, money })).toBe('You paid $20.00 from your earnings. No card or bank was charged.');
    expect(whatWasPaid({ paid: { cents: 0 }, money })).toBe('Nothing was charged.');
  });

  it('uses the tab\'s own sentence for a cart that went on the tab', () => {
    expect(whatWasPaid({ tabMessage: '$0.25 went on your tab; nothing is charged yet.', money })).toBe('$0.25 went on your tab; nothing is charged yet.');
  });

  it('offers to wear one bought avatar, and says where it is', () => {
    const c = purchaseConfirmation({ purchases: [avatar], paid: { cents: 57 }, money });
    expect(c.title).toBe(CONFIRMATION_TITLE);
    expect(c.lines).toEqual([
      'Moss Walker is yours.',
      'Your card was charged $0.57.',
      `Wear it now, or later from ${MY_AVATARS_PLACE}.`,
      'It is listed in My purchases.',
    ]);
    expect(c.wear).toEqual({ templateId: 't-avatar', name: 'Moss Walker' });
    expect(c.copyText).toBeNull();
  });

  it('does not offer to wear what the order did not grant (#5798): the kind comes from the order', () => {
    const placeholder = { ...avatar, productKind: 'placeholder' };
    const c = purchaseConfirmation({ purchases: [placeholder], paid: { cents: 57 }, money });
    expect(c.wear).toBeNull();
    expect(c.message).not.toMatch(/Wear|My avatars/);
    expect(c.lines.at(-1)).toBe('It is listed in My purchases.');
  });

  it('does not pick one of two avatars to wear', () => {
    const c = purchaseConfirmation({ purchases: [avatar, { ...avatar, templateId: 't-other', productName: 'Fern Runner' }], paid: { cents: 114 }, money });
    expect(c.wear).toBeNull();
    expect(c.lines).toContain(`Your new avatars are in ${MY_AVATARS_PLACE}.`);
  });

  it('says where a bought animation is', () => {
    expect(whatComesNext(boughtThings([animation]))[0]).toBe('Apply it from Settings, on the Shop tab, under My animations.');
    expect(whatComesNext(boughtThings([avatar, animation]))[1]).toBe('Apply Gentle Sway from Settings, on the Shop tab, under My animations.');
  });

  it('folds a shipped product\'s delivery link into the one confirmation', () => {
    const c = purchaseConfirmation({ purchases: [crate], paid: { cents: 1234 }, links: [{ productName: 'Card Crate', url: 'https://example.test/confirm/abc' }], money });
    expect(c.lines).toEqual([
      '2 of Card Crate are yours.',
      'Your card was charged $12.34.',
      'The seller has your address. Once you receive it, confirm delivery with this link so the seller gets paid. It is shown only once, so copy it now.',
      'They are listed in My purchases.',
    ]);
    expect(c.copyText).toBe('https://example.test/confirm/abc');
  });

  it('names each link of a cart with several shipped products', () => {
    const c = purchaseConfirmation({
      purchases: [crate, { ...crate, templateId: 't-lamp', productName: 'Desk Lamp', quantity: 1 }],
      paid: { cents: 5000 },
      links: [{ productName: 'Card Crate', url: 'https://example.test/a' }, { productName: 'Desk Lamp', url: 'https://example.test/b' }],
      money,
    });
    expect(c.copyText).toBe('Card Crate: https://example.test/a\nDesk Lamp: https://example.test/b');
    expect(c.message).toMatch(/confirm delivery with its link/);
  });

  it('says only that the seller has the address when this payment recorded no link', () => {
    const c = purchaseConfirmation({ purchases: [{ ...crate, quantity: 1 }], paid: { cents: 500 }, links: [], money });
    expect(c.lines[2]).toBe('The seller has your address.');
    expect(c.copyText).toBeNull();
  });

  it('reads a cart line that went on the tab the way it reads an order', () => {
    const line = { instanceId: 'i1', templateId: 't-avatar', productName: 'Moss Walker', productKind: 'avatar', quantity: 1, requiresShippingAddress: false };
    const c = purchaseConfirmation({ purchases: [line], tabMessage: '$0.18 went on your tab; nothing is charged yet. Your tab is now $0.18.', money });
    expect(c.lines[1]).toBe('$0.18 went on your tab; nothing is charged yet. Your tab is now $0.18.');
    expect(c.wear).toEqual({ templateId: 't-avatar', name: 'Moss Walker' });
  });

  it('says a free product cost nothing', () => {
    const c = purchaseConfirmation({ purchases: [{ ...avatar }], money });
    expect(c.lines[1]).toBe('Nothing was charged.');
  });

  it('says nothing is theirs yet for a bank payment that has only started', () => {
    const c = bankConfirmation({ title: 'Your bank payment is on its way', message: 'It takes a few days.' });
    expect(c).toEqual({ title: 'Your bank payment is on its way', lines: ['It takes a few days.'], message: 'It takes a few days.', copyText: null, wear: null });
  });
});
