import { describe, expect, it } from 'vitest';
import { cardPriceText, createCardPriceGate } from './cardPrice.js';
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
