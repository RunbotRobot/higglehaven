// #5807 (leaf 1 of #5795): the price model's arithmetic. The figures here are the design comment's own table on #5795; if one
// of them changes, the design has changed.
import { describe, expect, it } from 'vitest';
import { SHARE_UNITS_PER_CENT } from './money.js';
import { cardChargeCents } from './payment-price.js';
import {
  LEAST_CARD_PRICE_CENTS, SHARE_PERCENT, bankCostCents, bankPriceCents, cardPayment, cardTotalCents, hasBankPrice, leftOverOnCardUnits,
  pricesFromTyped, sellerTransfer, sharesOfBankPrice,
} from './bank-price.js';

const U = SHARE_UNITS_PER_CENT;
const cents = (units) => units / U;

describe('the card total for a bank price', () => {
  it('is the design table: $20.00 by bank is $20.70 by card, and the small prices', () => {
    const table = [[1, 32], [18, 49], [19, 50], [30, 62], [49, 81], [50, 82], [100, 133], [2000, 2070], [2600, 2682], [50000, 51009]];
    for (const [bank, card] of table) expect([bank, cardTotalCents(bank)]).toEqual([bank, card]);
    expect(cardTotalCents(0)).toBe(0);
  });

  it('leaves 99% of the bank price after the card companies\' charge, with under a cent over, and is the least amount that does', () => {
    for (let bank = 1; bank <= 60000; bank += 1) {
      const card = cardTotalCents(bank);
      const left = 100 * (card - cardChargeCents(card)) - 99 * bank; // hundredths of a cent beyond the 99%
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left).toBeLessThan(100);
      expect(100 * (card - 1 - cardChargeCents(card - 1))).toBeLessThan(99 * bank);
    }
  });

  it('never falls as the bank price rises', () => {
    let last = 0;
    for (let bank = 0; bank <= 60000; bank += 1) {
      const card = cardTotalCents(bank);
      expect(card).toBeGreaterThanOrEqual(last);
      last = card;
    }
  });

  it('the card companies take $0.90 of $20.70, which with the processing share\'s $0.20 is what the card adds, $0.70', () => {
    expect(cardChargeCents(2070)).toBe(90);
    expect(2070 - 2000).toBe(90 - cents(sharesOfBankPrice(2000).processingUnits));
  });

  it('refuses anything that is not a whole number of cents', () => {
    for (const bad of [-1, 1.5, NaN, null, undefined, '100']) expect(() => cardTotalCents(bad)).toThrow(RangeError);
  });
});

describe('the bank price for a price typed in the world', () => {
  it('is the design table: $20.00 in the world is $19.31 by bank, and the seller is owed $18.7307', () => {
    const table = [[50, 19], [99, 66], [100, 67], [500, 459], [999, 949], [1000, 950], [2000, 1931], [4999, 4872], [10000, 9777], [50000, 49010]];
    for (const [card, bank] of table) expect([card, bankPriceCents(card)]).toEqual([card, bank]);
    expect(sharesOfBankPrice(1931).sellerUnits).toBe(1873.07 * U);
  });

  it('never has a card total above what was typed, and is the greatest bank price of which that is true', () => {
    let oneUnder = 0;
    for (let card = LEAST_CARD_PRICE_CENTS; card <= 60000; card += 1) {
      const bank = bankPriceCents(card);
      const back = cardTotalCents(bank);
      expect(back).toBeLessThanOrEqual(card);
      expect(card - back).toBeLessThanOrEqual(1);
      expect(cardTotalCents(bank + 1)).toBeGreaterThan(card);
      if (back < card) oneUnder += 1;
    }
    expect(oneUnder).toBeGreaterThan(0); // $5.00 in the world is $4.59 by bank, whose card total is $4.99
    expect(cardTotalCents(bankPriceCents(500))).toBe(499);
  });

  it('a price in the world is free or at least 32 cents: the flat 30 cents leaves nothing for a bank price under that', () => {
    expect(LEAST_CARD_PRICE_CENTS).toBe(32);
    expect(bankPriceCents(32)).toBe(1);
    for (let card = 1; card < 32; card += 1) {
      expect(bankPriceCents(card)).toBe(0);
      expect(hasBankPrice(card)).toBe(false);
    }
    expect(hasBankPrice(0)).toBe(true);
    expect(hasBankPrice(32)).toBe(true);
    expect(bankPriceCents(0)).toBe(0);
  });

  it('keeps the typed price exactly and derives the other', () => {
    expect(pricesFromTyped('bank', 2000)).toEqual({ typed: 'bank', bankCents: 2000, cardCents: 2070 });
    expect(pricesFromTyped('card', 2000)).toEqual({ typed: 'card', bankCents: 1931, cardCents: 2000 });
    expect(pricesFromTyped('card', 500)).toEqual({ typed: 'card', bankCents: 459, cardCents: 500 }); // the typed one stays round
    expect(pricesFromTyped('bank', 10)).toEqual({ typed: 'bank', bankCents: 10, cardCents: 41 });
    expect(pricesFromTyped('card', 0)).toEqual({ typed: 'card', bankCents: 0, cardCents: 0 });
    expect(() => pricesFromTyped('card', 31)).toThrow(/at least 32 cents/);
    expect(() => pricesFromTyped('either', 100)).toThrow(RangeError);
  });
});

describe('the shares of a bank price', () => {
  it('are 97, 1, 1 and 1 hundredths, exact, and add up to the price at every price', () => {
    expect(SHARE_PERCENT).toEqual({ seller: 97, builder: 1, platform: 1, processing: 1 });
    expect(sharesOfBankPrice(2000)).toEqual({ sellerUnits: 1940 * U, builderUnits: 20 * U, platformUnits: 20 * U, processingUnits: 20 * U });
    expect(sharesOfBankPrice(1)).toEqual({ sellerUnits: 970000, builderUnits: 10000, platformUnits: 10000, processingUnits: 10000 });
    for (const bank of [0, 1, 7, 16, 17, 33, 49, 99, 1931, 50000, 99_999_999]) {
      const s = sharesOfBankPrice(bank);
      expect(s.sellerUnits + s.builderUnits + s.platformUnits + s.processingUnits).toBe(bank * U);
      for (const units of Object.values(s)) expect(Number.isInteger(units)).toBe(true);
    }
  });

  it('a 30-cent bank price is 62 cents in the world and its seller is owed 29.1 cents', () => {
    expect(cardTotalCents(30)).toBe(62);
    expect(cents(sharesOfBankPrice(30).sellerUnits)).toBe(29.1);
  });
});

describe('the seller\'s whole cents: a carry, as the builder has', () => {
  const thousandSales = (bank) => {
    let carry = 0;
    let sent = 0;
    const sizes = new Map();
    for (let i = 0; i < 1000; i += 1) {
      const transfer = sellerTransfer(carry, sharesOfBankPrice(bank).sellerUnits);
      carry = transfer.carryUnits;
      sent += transfer.cents;
      sizes.set(transfer.cents, (sizes.get(transfer.cents) || 0) + 1);
    }
    return { sent, carry, sizes: Object.fromEntries(sizes) };
  };

  it('a thousand sales at 1, 10, 16, 17, 33 and 49 cents: the seller ends with 97% to the cent', () => {
    expect(thousandSales(1)).toEqual({ sent: 970, carry: 0, sizes: { 0: 30, 1: 970 } });
    expect(thousandSales(10)).toEqual({ sent: 9700, carry: 0, sizes: { 9: 300, 10: 700 } });
    expect(thousandSales(16)).toEqual({ sent: 15520, carry: 0, sizes: { 15: 480, 16: 520 } });
    expect(thousandSales(17)).toEqual({ sent: 16490, carry: 0, sizes: { 16: 510, 17: 490 } });
    expect(thousandSales(33)).toEqual({ sent: 32010, carry: 0, sizes: { 32: 990, 33: 10 } });
    expect(thousandSales(49)).toEqual({ sent: 47530, carry: 0, sizes: { 47: 470, 48: 530 } });
  });

  it('and the builder and higglehaven each end with 1%: $4.90 from a thousand 49-cent avatars', () => {
    for (const [bank, total] of [[1, 10], [10, 100], [16, 160], [17, 170], [33, 330], [49, 490]]) {
      expect(cents(sharesOfBankPrice(bank).builderUnits * 1000)).toBe(total);
      expect(cents(sharesOfBankPrice(bank).platformUnits * 1000)).toBe(total);
    }
  });

  it('never sends more than has been earned so far, at any point, and the carry stays under a cent', () => {
    for (const bank of [1, 3, 10, 33, 49, 1931, 4872]) {
      let carry = 0;
      let sent = 0;
      for (let i = 1; i <= 500; i += 1) {
        const transfer = sellerTransfer(carry, sharesOfBankPrice(bank).sellerUnits);
        carry = transfer.carryUnits;
        sent += transfer.cents;
        expect(sent * U + carry).toBe(i * sharesOfBankPrice(bank).sellerUnits);
        expect(carry).toBeGreaterThanOrEqual(0);
        expect(carry).toBeLessThan(U);
      }
    }
  });

  it('a carry a refund took below zero is made up before a cent is sent, and nothing negative is ever sent', () => {
    expect(sellerTransfer(-400000, 300000)).toEqual({ cents: 0, carryUnits: -100000 });
    expect(sellerTransfer(-100000, 970000)).toEqual({ cents: 0, carryUnits: 870000 });
    expect(sellerTransfer(870000, 970000)).toEqual({ cents: 1, carryUnits: 840000 });
    expect(() => sellerTransfer(U, 1)).toThrow(RangeError);
    expect(() => sellerTransfer(0, -1)).toThrow(RangeError);
    expect(() => sellerTransfer(0.5, 1)).toThrow(RangeError);
  });
});

describe('one payment by card', () => {
  it('a cart of two sellers, $12.00 and $7.50 by bank: $20.20 by card, 30 cents less than the two alone', () => {
    const cart = cardPayment([{ bankCents: 1200, key: 'a' }, { bankCents: 750, key: 'b' }]);
    expect(cart).toEqual({ bankTotalCents: 1950, cardTotalCents: 2020, addedCents: 70, cardChargeCents: 89, added: [43, 27] });
    expect(cardTotalCents(1200) + cardTotalCents(750)).toBe(2050);
    expect(cents(leftOverOnCardUnits(1950, 2020))).toBe(0.5);
  });

  it('a cart of twenty 10-cent products: $2.35 by card, where each alone is 41 cents and under the card minimum', () => {
    const lines = Array.from({ length: 20 }, (_, i) => ({ bankCents: 10, key: `line-${String(i).padStart(2, '0')}` }));
    const cart = cardPayment(lines);
    expect(cart.bankTotalCents).toBe(200);
    expect(cart.cardTotalCents).toBe(235);
    expect(cart.cardChargeCents).toBe(37);
    expect(cart.added.reduce((sum, c) => sum + c, 0)).toBe(35);
    expect(cart.added.filter((c) => c === 2)).toHaveLength(15); // 35 cents over 20 equal lines: fifteen carry 2, five carry 1
    expect(cart.added.slice(0, 15)).toEqual(Array(15).fill(2)); // equal remainders: the key decides, not the order they came in
    expect(cardTotalCents(10)).toBe(41);
  });

  it('what the card adds is split by bank price and adds up exactly, whatever the order of the lines', () => {
    const lines = [{ bankCents: 333, key: 'c' }, { bankCents: 1, key: 'a' }, { bankCents: 4999, key: 'b' }, { bankCents: 0, key: 'd' }];
    const one = cardPayment(lines);
    const other = cardPayment([...lines].reverse());
    expect(one.added.reduce((sum, c) => sum + c, 0)).toBe(one.addedCents);
    expect([...other.added].reverse()).toEqual(one.added);
    expect(one.added[3]).toBe(0);
  });

  it('one product bought alone is charged its price in the world, never less than the card total of its bank price', () => {
    const typedInTheWorld = pricesFromTyped('card', 500); // $4.59 by bank, whose card total is $4.99
    const alone = cardPayment([{ bankCents: typedInTheWorld.bankCents, key: 'x' }], { chargedCents: typedInTheWorld.cardCents });
    expect(alone).toEqual({ bankTotalCents: 459, cardTotalCents: 500, addedCents: 41, cardChargeCents: 45, added: [41] });
    expect(leftOverOnCardUnits(459, 500)).toBeGreaterThanOrEqual(0);
    expect(() => cardPayment([{ bankCents: 459, key: 'x' }], { chargedCents: 498 })).toThrow(/may not be less/);
  });

  it('a payment of nothing costs nothing', () => {
    expect(cardPayment([{ bankCents: 0, key: 'free' }])).toEqual({ bankTotalCents: 0, cardTotalCents: 0, addedCents: 0, cardChargeCents: 0, added: [0] });
    expect(cardPayment([])).toEqual({ bankTotalCents: 0, cardTotalCents: 0, addedCents: 0, cardChargeCents: 0, added: [] });
  });
});

describe('a card payment that also collects bank prices that are no line of it (a tab, #5814)', () => {
  it('works the card total out on all of it and puts the whole addition on its own lines', () => {
    const out = cardPayment([{ bankCents: 9, key: 'a' }], { alsoCollectedCents: 10 });
    expect(out).toEqual({ bankTotalCents: 19, cardTotalCents: 50, addedCents: 31, cardChargeCents: 31, added: [31] });
    const two = cardPayment([{ bankCents: 1200, key: 'a' }, { bankCents: 750, key: 'b' }], { alsoCollectedCents: 18 });
    expect(two.cardTotalCents).toBe(cardTotalCents(1968));
    expect(two.added.reduce((sum, c) => sum + c, 0)).toBe(two.addedCents);
  });

  it('with nothing more to collect it is the payment it was', () => {
    const lines = [{ bankCents: 1200, key: 'a' }, { bankCents: 750, key: 'b' }];
    expect(cardPayment(lines, { alsoCollectedCents: 0 })).toEqual(cardPayment(lines));
  });

  it('needs a line to carry what the card adds, and a whole number of cents', () => {
    expect(() => cardPayment([], { alsoCollectedCents: 18 })).toThrow(RangeError);
    expect(() => cardPayment([{ bankCents: 0, key: 'free' }], { alsoCollectedCents: 18 })).toThrow(RangeError);
    expect(() => cardPayment([{ bankCents: 9, key: 'a' }], { alsoCollectedCents: 1.5 })).toThrow(RangeError);
    expect(() => cardPayment([{ bankCents: 9, key: 'a' }], { alsoCollectedCents: -1 })).toThrow(RangeError);
  });
});

describe('what is left on higglehaven\'s side of a card payment beyond its own 1%', () => {
  it('is zero or more, and under a cent, on the modelled charge', () => {
    for (let bank = 1; bank <= 60000; bank += 7) {
      const left = leftOverOnCardUnits(bank, cardTotalCents(bank));
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left).toBeLessThan(U);
    }
  });

  it('a Washington buyer at 10.35%: the charge on the tax, 6 cents, comes off higglehaven\'s 20', () => {
    const card = cardTotalCents(2000);
    const tax = Math.round(card * 0.1035); // $2.14
    expect(tax).toBe(214);
    const taken = cardChargeCents(card + tax); // on the whole payment, tax included
    expect(taken).toBe(96);
    expect(cents(leftOverOnCardUnits(2000, card, taken))).toBe(-6);
  });

  it('a card from abroad on $20.70 costs 31 cents more, 11 more than higglehaven\'s 20', () => {
    const extra = Math.round(2070 * 0.015);
    expect(extra).toBe(31);
    expect(cents(leftOverOnCardUnits(2000, 2070, cardChargeCents(2070) + extra)) + cents(sharesOfBankPrice(2000).platformUnits)).toBe(-11);
  });
});

describe('the bank\'s cost', () => {
  it('is 0.8% to the nearest cent, at most $5.00, and comes out of the processing share', () => {
    expect(bankCostCents(2000)).toBe(16);
    expect(bankCostCents(50000)).toBe(400);
    expect(bankCostCents(62500)).toBe(500);
    expect(bankCostCents(1_000_000)).toBe(500);
    expect(bankCostCents(2207)).toBe(18); // $20.00 and its Washington tax
    expect(bankCostCents(0)).toBe(0);
    expect(cents(sharesOfBankPrice(2000).processingUnits) - bankCostCents(2000)).toBe(4);
  });

  it('rounds to a whole cent, so from 63 to 99 cents it is at most 0.37 of a cent more than the processing share', () => {
    expect(bankCostCents(62)).toBe(0);
    expect(bankCostCents(63)).toBe(1);
    let worst = 0;
    for (let bank = 50; bank <= 200; bank += 1) worst = Math.max(worst, bankCostCents(bank) * U - sharesOfBankPrice(bank).processingUnits);
    expect(worst).toBe(370000);
  });
});

describe('the two minimums against the new figures', () => {
  it('a card can be charged alone from a bank price of 19 cents; a tab holds at most 18', () => {
    expect(cardTotalCents(18)).toBeLessThan(50);
    expect(cardTotalCents(19)).toBe(50);
    // what higglehaven can have sent to sellers and credited to builders on one uncollected tab: 98% of 18 cents
    const owed = sharesOfBankPrice(18);
    expect(cents(owed.sellerUnits + owed.builderUnits)).toBe(17.64);
  });
});
