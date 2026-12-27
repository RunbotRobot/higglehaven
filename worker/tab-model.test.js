// #5814 (leaf 8 of #5795, slice a): the tab's rules under the price model, pure. Every figure is checked against the model's own
// arithmetic (shared/bank-price.js) over every amount a tab can hold, not against typed-in examples alone.
import { describe, expect, it } from 'vitest';
import { CARD_MINIMUM_CENTS } from '../shared/card-minimum.js';
import { cardPayment, cardTotalCents, leftOverOnCardUnits } from '../shared/bank-price.js';
import { salesTaxCents } from './lib/sales-tax-amount.js';
import {
  TAB_CAP_BANK_CENTS, TAB_MAX_LOSS_UNITS, TAB_FRONT_CAP_CENTS, TAB_FLOAT_CENTS,
  planTabbedPurchaseUnderModel, tabLineTaxCents, tabCollection, tabFrontingFor,
} from './lib/tab-model.js';

describe('what a tab holds under the price model (#5814)', () => {
  it('holds at most 18 cents of bank prices: the largest amount a card cannot be charged for', () => {
    expect(TAB_CAP_BANK_CENTS).toBe(18);
    expect(cardTotalCents(TAB_CAP_BANK_CENTS)).toBe(49);
    expect(cardTotalCents(TAB_CAP_BANK_CENTS + 1)).toBe(CARD_MINIMUM_CENTS);
  });

  it('can cost higglehaven at most 17.64 cents an account: the seller\'s 97% and the builder\'s 1% of 18 cents', () => {
    expect(TAB_MAX_LOSS_UNITS).toBe(17_640_000);
    expect(TAB_FRONT_CAP_CENTS).toBe(500);
    expect(TAB_FLOAT_CENTS).toBe(2000);
  });

  it('adds a purchase exactly while the card total of the tab and it together is under the minimum, and collects otherwise', () => {
    for (let tab = 0; tab <= TAB_CAP_BANK_CENTS; tab += 1) {
      for (let bank = 1; bank <= TAB_CAP_BANK_CENTS; bank += 1) {
        const plan = planTabbedPurchaseUnderModel({ tabBankCents: tab, tabState: tab ? 'open' : null, bankCents: bank, agreed: true });
        if (cardTotalCents(tab + bank) < CARD_MINIMUM_CENTS) {
          expect(plan).toEqual({ action: 'add', tabBankCents: tab + bank });
        } else {
          expect(plan).toEqual({ action: 'charge', bankCents: tab + bank, cardTotalCents: cardTotalCents(tab + bank) });
          expect(plan.cardTotalCents).toBeGreaterThanOrEqual(CARD_MINIMUM_CENTS);
        }
      }
    }
    // The design's example: 10 cents on the tab and a 9-cent product is 19 cents of bank prices, one card payment of 50 cents.
    expect(planTabbedPurchaseUnderModel({ tabBankCents: 10, tabState: 'open', bankCents: 9, agreed: true })).toEqual({ action: 'charge', bankCents: 19, cardTotalCents: 50 });
  });

  it('refuses what the tab as built refuses: no agreement, a tab being charged, a failed tab this would not clear, not a tab\'s product', () => {
    const plan = (over) => planTabbedPurchaseUnderModel({ tabBankCents: 0, tabState: null, bankCents: 5, agreed: true, ...over });
    expect(plan({ agreed: false })).toEqual({ action: 'refuse', reason: 'not_agreed' });
    expect(plan({ agreed: undefined })).toEqual({ action: 'refuse', reason: 'not_agreed' });
    expect(plan({ tabBankCents: 5, tabState: 'charging' })).toEqual({ action: 'refuse', reason: 'tab_charging' });
    expect(plan({ tabBankCents: 5, tabState: 'failed' })).toEqual({ action: 'refuse', reason: 'tab_failed' });
    // A failed tab is collected by the purchase that brings it to a payment a card can take.
    expect(plan({ tabBankCents: 14, tabState: 'failed' })).toEqual({ action: 'charge', bankCents: 19, cardTotalCents: 50 });
    for (const bankCents of [0, -1, 1.5, NaN, null, undefined, '5']) expect(plan({ bankCents })).toEqual({ action: 'refuse', reason: 'not_tabbable' });
    // 19 cents and up with nothing owed is a card's own payment, not a tab's; with a tab owed it collects the tab.
    expect(plan({ bankCents: 19 })).toEqual({ action: 'refuse', reason: 'not_tabbable' });
    expect(plan({ bankCents: 19, tabBankCents: 1, tabState: 'open' })).toEqual({ action: 'charge', bankCents: 20, cardTotalCents: cardTotalCents(20) });
    for (const tabBankCents of [-1, 50, 2.5]) expect(plan({ tabBankCents, tabState: 'open' })).toEqual({ action: 'refuse', reason: 'invalid_tab' });
    // A tab opened before the model (it may hold up to 49 cents) takes no more lines: the next purchase collects what it holds.
    expect(plan({ tabBankCents: 30, tabState: 'open', bankCents: 1 })).toEqual({ action: 'charge', bankCents: 31, cardTotalCents: cardTotalCents(31) });
  });

  it('a line\'s tax is on its bank price, at the rate of the sale', () => {
    expect(tabLineTaxCents(18, 1035)).toBe(2); // 1.863
    expect(tabLineTaxCents(4, 1035)).toBe(0); // 0.414
    expect(tabLineTaxCents(5, 1035)).toBe(1); // 0.5175
    expect(tabLineTaxCents(18, null)).toBe(0);
  });
});

describe('one card payment that collects a tab (#5814)', () => {
  it('the design\'s example: 10 cents owed and a 9-cent product is 50 cents; the product carries all 31 cents the card adds', () => {
    expect(tabCollection({ tabBankCents: 10, lines: [{ bankCents: 9, key: 'a' }] })).toEqual({
      bankCents: 19, cardTotalCents: 50, addedCents: 31, lines: [{ bankCents: 9, cardPartCents: 31, taxCents: 0 }], taxCents: 0, chargeCents: 50,
    });
  });

  it('with Washington tax: the tab\'s lines keep the tax they were sold with, and the collecting product is taxed on its price and the card\'s addition', () => {
    // 10 cents on the tab was sold with 1 cent of tax (10.35%); the 9-cent product is taxed on 9 + 31 = 40 cents: 4 cents.
    const out = tabCollection({ tabBankCents: 10, tabTaxCents: 1, lines: [{ bankCents: 9, taxRateBps: 1035, key: 'a' }] });
    expect(out.lines).toEqual([{ bankCents: 9, cardPartCents: 31, taxCents: 4 }]);
    expect(out).toMatchObject({ cardTotalCents: 50, taxCents: 4, chargeCents: 55 });
    // Tax was taken on all 50 cents paid before tax (10 at the sale, 40 now), to within a cent of taxing it whole.
    expect(Math.abs(1 + 4 - salesTaxCents(50, 1035))).toBeLessThanOrEqual(1);
  });

  it('for every tab and every collecting product: the card total is that of all the bank prices, the product carries the whole addition, and the charge covers every share', () => {
    for (let tab = 0; tab <= TAB_CAP_BANK_CENTS; tab += 1) {
      for (const bank of [1, 2, 9, 18, 19, 50, 99, 100, 101, 1931, 2000, 200_000]) {
        if (cardTotalCents(tab + bank) < CARD_MINIMUM_CENTS) continue; // not a collection: it goes on the tab
        const out = tabCollection({ tabBankCents: tab, lines: [{ bankCents: bank, key: 'p' }] });
        expect(out.cardTotalCents).toBe(cardTotalCents(tab + bank));
        expect(out.lines[0].cardPartCents).toBe(out.cardTotalCents - tab - bank);
        expect(out.lines[0].cardPartCents).toBeGreaterThan(0);
        expect(tab + bank + out.addedCents).toBe(out.chargeCents);
        expect(out.chargeCents).toBeGreaterThanOrEqual(CARD_MINIMUM_CENTS);
        // After the card companies' charge, at least 99% of every bank price in the payment is left.
        expect(leftOverOnCardUnits(tab + bank, out.cardTotalCents)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('a 1-cent tab collected by a 99-cent product: the card total of $1.00 is the card total of 99 cents, so the product\'s part is a cent less than alone', () => {
    // card(99) and card(100) are the same amount: the payment is not "the product's own card total plus the tab".
    expect(cardTotalCents(100)).toBe(cardTotalCents(99));
    const out = tabCollection({ tabBankCents: 1, lines: [{ bankCents: 99, key: 'p' }] });
    expect(out.cardTotalCents).toBe(cardTotalCents(100));
    expect(99 + out.lines[0].cardPartCents).toBe(cardTotalCents(99) - 1);
  });

  it('a cart collects it: the addition is split over the cart\'s own lines by bank price, the parts add up, and the order of the lines does not matter', () => {
    const lines = [{ bankCents: 1200, taxRateBps: 1035, key: 'a' }, { bankCents: 750, taxRateBps: 1035, key: 'b' }, { bankCents: 3, key: 'c' }];
    const out = tabCollection({ tabBankCents: 18, tabTaxCents: 2, lines });
    expect(out.cardTotalCents).toBe(cardTotalCents(18 + 1953));
    expect(out.lines.reduce((sum, l) => sum + l.cardPartCents, 0)).toBe(out.addedCents);
    expect(out.chargeCents).toBe(out.cardTotalCents + 2 + out.taxCents);
    const reversed = tabCollection({ tabBankCents: 18, tabTaxCents: 2, lines: [...lines].reverse() });
    expect([...reversed.lines].reverse()).toEqual(out.lines);
    // With nothing owed it is the cart's own payment, exactly.
    const plain = tabCollection({ tabBankCents: 0, lines });
    expect(plain.lines.map((l) => l.cardPartCents)).toEqual(cardPayment(lines).added);
  });

  it('refuses figures that are not whole cents, and a payment with no line to carry what the card adds', () => {
    expect(() => tabCollection({ tabBankCents: 1.5, lines: [{ bankCents: 20, key: 'a' }] })).toThrow(RangeError);
    expect(() => tabCollection({ tabBankCents: 5, tabTaxCents: -1, lines: [{ bankCents: 20, key: 'a' }] })).toThrow(RangeError);
    expect(() => tabCollection({ tabBankCents: 18, lines: [] })).toThrow(RangeError);
    expect(() => tabCollection({ tabBankCents: 18, lines: [{ bankCents: 0, key: 'free' }] })).toThrow(RangeError);
    // A free line alone with nothing owed is free by card too.
    expect(tabCollection({ tabBankCents: 0, lines: [{ bankCents: 0, key: 'free' }] })).toMatchObject({ cardTotalCents: 0, chargeCents: 0 });
  });
});

describe('whether a tab sale\'s seller is paid at the sale (#5814)', () => {
  it('fronts a seller who can be paid, up to $5.00 of sales not yet collected, and not past it', () => {
    expect(tabFrontingFor({ sellerCanBePaid: true, sellerFrontedCents: 0, sellerCents: 9 })).toEqual({ front: true, transferCents: 9 });
    expect(tabFrontingFor({ sellerCanBePaid: true, sellerFrontedCents: 483, sellerCents: 17 })).toEqual({ front: true, transferCents: 17 }); // exactly $5.00
    expect(tabFrontingFor({ sellerCanBePaid: true, sellerFrontedCents: 484, sellerCents: 17 })).toEqual({ front: false, reason: 'seller_cap' });
    expect(tabFrontingFor({ sellerCanBePaid: true, sellerFrontedCents: 500, sellerCents: 1 })).toEqual({ front: false, reason: 'seller_cap' });
  });

  it('a sale that sends nothing yet (under a cent owed, kept in the carry) is still the seller\'s sale at the sale', () => {
    expect(tabFrontingFor({ sellerCanBePaid: true, sellerFrontedCents: 500, sellerCents: 0 })).toEqual({ front: true, transferCents: 0 });
  });

  it('does not front a seller who cannot be paid yet, whatever the amount', () => {
    for (const sellerCanBePaid of [false, undefined, null, 1, 'true']) {
      expect(tabFrontingFor({ sellerCanBePaid, sellerCents: 9 })).toEqual({ front: false, reason: 'seller_not_payable' });
    }
  });

  it('refuses figures that are not whole cents', () => {
    expect(() => tabFrontingFor({ sellerCanBePaid: true, sellerCents: 1.5 })).toThrow(RangeError);
    expect(() => tabFrontingFor({ sellerCanBePaid: true, sellerCents: 5, sellerFrontedCents: -1 })).toThrow(RangeError);
  });
});
