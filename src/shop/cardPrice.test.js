import { describe, expect, it } from 'vitest';
import { bankPriceCentsOf, cardPriceText, createCardPriceGate, withBankPrice, withTabPrice } from './cardPrice.js';
import { onSavedAddressesChange, notifySavedAddressesChanged } from './addressChange.js';

const money = (cents) => `$${(cents / 100).toFixed(2)}`;

describe('cardPriceText (#4958)', () => {
  it('says the one price, marked as including shipping, when the server gave a figure', () => {
    expect(cardPriceText('$20.00', { shippingIncluded: { totalCents: 2500 } }, money)).toBe('$25.00 (shipping included)');
  });
  it('leaves the card\'s own price alone with no figure: switch off, no saved address, a digital good, no cost', () => {
    for (const quote of [{}, null, undefined, { shippingIncluded: null }, { shippingIncluded: {} }, { shippingIncluded: { totalCents: 0 } }, { shippingIncluded: { totalCents: '2500' } }]) {
      expect(cardPriceText('$20.00', quote, money)).toBe('$20.00');
    }
  });
  it('adds nothing to a card that shows no price', () => {
    expect(cardPriceText(null, { shippingIncluded: { totalCents: 2500 } }, money)).toBeNull();
    expect(cardPriceText('', { shippingIncluded: { totalCents: 2500 } }, money)).toBe('');
  });
});

describe('createCardPriceGate (#4958): which answer may paint', () => {
  const a = { id: 'a' };
  const b = { id: 'b' };
  it('lets the latest ask for the open card paint', () => {
    const gate = createCardPriceGate();
    expect(gate.accepts(gate.begin(), a, a)).toBe(true);
  });
  it('refuses a late answer for a card that closed or was replaced by another product\'s', () => {
    const gate = createCardPriceGate();
    const ticket = gate.begin();
    expect(gate.accepts(ticket, a, null)).toBe(false);
    expect(gate.accepts(ticket, a, b)).toBe(false);
  });
  it('refuses an answer overtaken by a newer ask for the same card (an address change), so the stale one never repaints over it', () => {
    const gate = createCardPriceGate();
    const first = gate.begin();
    const second = gate.begin();
    expect(gate.accepts(first, a, a)).toBe(false);
    expect(gate.accepts(second, a, a)).toBe(true);
  });
  it('repaints the goods price when the latest answer has no figure, after a marked one', () => {
    // the decision the card makes on each accepted answer: the same function either way, no "unchanged" shortcut
    expect(cardPriceText('$20.00', { shippingIncluded: { totalCents: 2500 } }, money)).toBe('$25.00 (shipping included)');
    expect(cardPriceText('$20.00', { paysWithCard: true }, money)).toBe('$20.00');
  });
});

describe('onSavedAddressesChange (#4958)', () => {
  it('tells every listener, and stops after unsubscribing', () => {
    let calls = 0;
    const off = onSavedAddressesChange(() => { calls += 1; });
    notifySavedAddressesChanged();
    off();
    notifySavedAddressesChanged();
    expect(calls).toBe(1);
  });
});

describe('withBankPrice (#5813)', () => {
  it('follows the card price with the bank price when the quote carries one', () => {
    expect(withBankPrice('$20.70', { unitBankPriceCents: 2000 }, money)).toBe('$20.70 \u00b7 $20.00 by bank');
  });
  it('uses the bank price with shipping in it when the price includes shipping', () => {
    const quote = { unitBankPriceCents: 2000, shippingIncluded: { totalCents: 2682, bankCents: 2600 } };
    expect(withBankPrice('$26.82 (shipping included)', quote, money)).toBe('$26.82 (shipping included) \u00b7 $26.00 by bank');
  });
  it('adds nothing with the model off, for a free product, or under the 50 cent bank minimum', () => {
    expect(withBankPrice('$20.00', {}, money)).toBe('$20.00');
    expect(withBankPrice('Free', { unitBankPriceCents: 0 }, money)).toBe('Free');
    expect(bankPriceCentsOf({ unitBankPriceCents: 49 })).toBeNull();
    expect(bankPriceCentsOf({ unitBankPriceCents: 50 })).toBe(50);
    expect(withBankPrice(null, { unitBankPriceCents: 2000 }, money)).toBeNull();
  });
});

describe('what goes on a tab, beside the card price (#5813)', () => {
  it('a product the quote offers a tab for shows its price without what a card adds', () => {
    const quote = { unitBankPriceCents: 10, tabOffer: { action: 'add', hasCard: true, tabCents: 0, newTabCents: 10, bankCents: 10, capCents: 18 } };
    expect(withTabPrice('$0.41', quote, money)).toBe('$0.41 \u00b7 $0.10 on your tab');
    // Under the bank minimum there is no bank price to show, so the two never stand together.
    expect(withTabPrice(withBankPrice('$0.41', quote, money), quote, money)).toBe('$0.41 \u00b7 $0.10 on your tab');
  });
  it('adds nothing when the purchase would collect the tab, when the offer is the old kind, when there is none, or for no price', () => {
    expect(withTabPrice('$0.43', { tabOffer: { action: 'charge', chargeCents: 54, bankCents: 12, capCents: 18 } }, money)).toBe('$0.43');
    expect(withTabPrice('$0.30', { tabOffer: { action: 'add', hasCard: true, tabCents: 0, newTabCents: 30 } }, money)).toBe('$0.30');
    expect(withTabPrice('$0.41', { tabOffer: { action: 'refuse', reason: 'tab_failed' } }, money)).toBe('$0.41');
    expect(withTabPrice('$20.70', { unitBankPriceCents: 2000 }, money)).toBe('$20.70');
    expect(withTabPrice(null, { tabOffer: { action: 'add', bankCents: 10 } }, money)).toBeNull();
  });
});
