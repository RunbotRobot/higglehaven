// #5135: the page's Buy on a tab, with the ZIP question sales tax can ask and the product a card can take once it is taxed.
import { describe, expect, it } from 'vitest';
import { buyOnTab, tabBoughtLine } from './tabBuy.js';

const refusal = (code, body = {}) => Object.assign(new Error(code), { code, body: { code, ...body } });
const money = (cents) => `$${(cents / 100).toFixed(2)}`;

describe('buyOnTab (#5135)', () => {
  it('buys at once when the server asks nothing, and never asks for a ZIP', async () => {
    const asked = [];
    const out = await buyOnTab({ buy: async (zip) => ({ tab: { onTab: true, tabCents: 30, zip } }), askZip: async (...a) => { asked.push(a); return '98101'; } });
    expect(out).toEqual({ outcome: 'bought', tab: { onTab: true, tabCents: 30, zip: undefined } });
    expect(asked).toHaveLength(0);
  });

  it('asks for the ZIP when the server needs one, buys again with it, and asks again when it was not a ZIP', async () => {
    const sent = [];
    const asked = [];
    const buy = async (zip) => {
      sent.push(zip);
      if (zip === undefined) throw refusal('tax_zip_needed');
      if (zip === 'abc') throw refusal('tax_zip_invalid');
      return { tab: { onTab: true, tabCents: 33, taxCents: 3 } };
    };
    const answers = ['abc', '98101'];
    const out = await buyOnTab({ buy, askZip: async (code, previous) => { asked.push([code, previous]); return answers.shift(); } });
    expect(out).toEqual({ outcome: 'bought', tab: { onTab: true, tabCents: 33, taxCents: 3 } });
    expect(sent).toEqual([undefined, 'abc', '98101']);
    expect(asked).toEqual([['tax_zip_needed', undefined], ['tax_zip_invalid', 'abc']]);
  });

  it('closing the ZIP question buys nothing', async () => {
    let buys = 0;
    const out = await buyOnTab({ buy: async () => { buys += 1; throw refusal('tax_zip_needed'); }, askZip: async () => null });
    expect(out).toEqual({ outcome: 'cancelled' });
    expect(buys).toBe(1);
  });

  it('hands a product a card can take, once taxed, to the card payment, with the ZIP already typed', async () => {
    const buy = async (zip) => { if (!zip) throw refusal('tax_zip_needed'); throw refusal('tab_not_available', { reason: 'card_can_take_it' }); };
    expect(await buyOnTab({ buy, askZip: async () => '98101' })).toEqual({ outcome: 'use_card', taxZip: '98101' });
    // With an address on file no ZIP was typed, and none is passed on.
    expect(await buyOnTab({ buy: async () => { throw refusal('tab_not_available', { reason: 'card_can_take_it' }); }, askZip: async () => '98101' })).toEqual({ outcome: 'use_card', taxZip: undefined });
  });

  it('offers another card when the saved one refuses, then makes the same Buy once more with the ZIP already typed', async () => {
    const sent = [];
    let cards = 0;
    const buy = async (zip) => {
      sent.push(zip);
      if (zip === undefined) throw refusal('tax_zip_needed');
      if (cards === 0) throw refusal('tab_card_declined');
      return { tab: { onTab: false, charged: true, taxCents: 3 } };
    };
    const asked = [];
    const out = await buyOnTab({ buy, askZip: async (code) => { asked.push(code); return '98109'; }, askAnotherCard: async () => { cards += 1; return { outcome: 'saved' }; } });
    expect(out).toEqual({ outcome: 'bought', tab: { onTab: false, charged: true, taxCents: 3 } });
    expect(sent).toEqual([undefined, '98109', '98109']); // the ZIP is asked once
    expect(asked).toEqual(['tax_zip_needed']);
    expect(cards).toBe(1);
  });

  it('buys nothing when the window for another card is closed, and throws when the second card refuses too', async () => {
    const declined = refusal('tab_card_declined');
    let buys = 0;
    const buy = async () => { buys += 1; throw declined; };
    expect(await buyOnTab({ buy, askZip: async () => null, askAnotherCard: async () => ({ outcome: 'cancelled' }) })).toEqual({ outcome: 'cancelled' });
    expect(buys).toBe(1);
    let offers = 0;
    await expect(buyOnTab({ buy, askZip: async () => null, askAnotherCard: async () => { offers += 1; return { outcome: 'saved' }; } })).rejects.toBe(declined);
    expect(offers).toBe(1); // offered once a Buy: the second refusal is the caller's notice
    await expect(buyOnTab({ buy, askZip: async () => null })).rejects.toBe(declined); // no window to offer: as before
  });

  it('throws every other refusal as it is', async () => {
    for (const err of [refusal('tab_not_available'), refusal('tab_busy'), refusal('tax_unavailable'), refusal('tab_needs_card')]) {
      await expect(buyOnTab({ buy: async () => { throw err; }, askZip: async () => '98101' })).rejects.toBe(err);
    }
  });
});

describe('tabBoughtLine (#5135)', () => {
  it('is what it always was with no tax', () => {
    expect(tabBoughtLine({ onTab: true, tabCents: 30 }, money)).toBe('Yours now.');
    expect(tabBoughtLine({ onTab: false, charged: true }, money)).toBe('Yours now.');
    expect(tabBoughtLine(null, money)).toBe('Yours now.');
    expect(tabBoughtLine({ onTab: true, tabCents: 30, taxCents: 0 }, money)).toBe('Yours now.');
  });
  it('names the tax in dollars, on the tab or charged', () => {
    expect(tabBoughtLine({ onTab: true, tabCents: 33, taxCents: 3 }, money)).toBe('Yours now. $0.03 Washington sales tax went on your tab with it.');
    expect(tabBoughtLine({ onTab: false, charged: true, taxCents: 1 }, money)).toBe('Yours now. $0.01 Washington sales tax was charged with it.');
  });
});

describe('tabBoughtLine under the price model (#5813)', () => {
  it('says in dollars what went on the tab: the bank price, not the card price the product showed', () => {
    expect(tabBoughtLine({ onTab: true, tabCents: 10, addedCents: 10 }, money)).toBe('Yours now. $0.10 went on your tab; nothing is charged yet.');
    expect(tabBoughtLine({ onTab: true, tabCents: 21, addedCents: 11, taxCents: 1 }, money)).toBe('Yours now. $0.10 and $0.01 Washington sales tax went on your tab; nothing is charged yet.');
  });
  it('says what the card was charged when this purchase collected the tab', () => {
    expect(tabBoughtLine({ onTab: false, charged: true, chargedCents: 54 }, money)).toBe('Yours now. Your card was charged $0.54 for this and what was on your tab.');
    expect(tabBoughtLine({ onTab: false, charged: true, chargedCents: 58, taxCents: 4 }, money))
      .toBe('Yours now. Your card was charged $0.58 for this and what was on your tab. $0.04 of that is Washington sales tax on this product.');
  });
  it('an answer without those figures (the model off) reads as it always did', () => {
    expect(tabBoughtLine({ onTab: true, tabCents: 41 }, money)).toBe('Yours now.');
    expect(tabBoughtLine({ onTab: false, charged: true, taxCents: 1 }, money)).toBe('Yours now. $0.01 Washington sales tax was charged with it.');
  });
});
