import { describe, expect, it } from 'vitest';
import { computePurchaseAmounts, commissionRatesFor, paymentChoiceFor, bankPriceModelEnabled, LIVE_COMMISSION, THREE_SHARE_COMMISSION } from './lib/purchase-creation.js';
import { BANK_PRICE_COMMISSION, bankPriceOfProduct, cardPartsOfPayment, lacksBankPrice } from './lib/bank-price-amounts.js';
import { tabPurchasesEnabled } from './lib/tab-state.js';
import { cardTotalCents, bankPriceCents, leftOverOnCardUnits } from '../shared/bank-price.js';
import { splitCardCharge } from '../shared/payment-price.js';
import { SHARE_UNITS_PER_CENT as U } from '../shared/money.js';

// #5809 (leaf 3 of #5795): computePurchaseAmounts under the price model the owner decided on 2026-12-26, behind
// BANK_PRICE_MODEL_ENABLED (off). The figures are the design's worked cases (#5795). With the switch off every amount is
// exactly what it is today.
const ON = { PAYMENT_CHOICE_ENABLED: 'true', BANK_PRICE_MODEL_ENABLED: 'true' };
const CHOICE = { PAYMENT_CHOICE_ENABLED: 'true' };
// A stored product: both prices, as migration 0308 keeps them. `typedBank` is a seller who typed the bank price.
const typedBank = (bankCents) => ({ price_cents: cardTotalCents(bankCents), bank_price_cents: bankCents, price_typed: 'bank' });
const typedCard = (cardCents) => ({ price_cents: cardCents, bank_price_cents: bankPriceCents(cardCents), price_typed: 'card' });
const priced = (template, method, { quantity, shippingCents, tax, part, env = ON } = {}) => computePurchaseAmounts(
  template, quantity ? { quantity } : {}, null,
  shippingCents === undefined ? null : { enabled: true, fixedCents: shippingCents },
  commissionRatesFor(env), method ? paymentChoiceFor(env, method, part) : null, tax ?? null,
);
const WASHINGTON = { rateBps: 1035, locationCode: '1726' };

describe('the switch (#5809)', () => {
  it('is on only when BANK_PRICE_MODEL_ENABLED and PAYMENT_CHOICE_ENABLED are both exactly "true"', () => {
    expect(bankPriceModelEnabled(ON)).toBe(true);
    for (const env of [undefined, {}, CHOICE, { BANK_PRICE_MODEL_ENABLED: 'true' }, { ...CHOICE, BANK_PRICE_MODEL_ENABLED: '1' }, { ...CHOICE, BANK_PRICE_MODEL_ENABLED: 'TRUE' }, { ...CHOICE, BANK_PRICE_MODEL_ENABLED: true }]) {
      expect(bankPriceModelEnabled(env)).toBe(false);
    }
    expect(commissionRatesFor(ON)).toBe(BANK_PRICE_COMMISSION);
    expect(commissionRatesFor({})).toBe(LIVE_COMMISSION);
    expect(commissionRatesFor(CHOICE)).toBe(THREE_SHARE_COMMISSION);
    expect(commissionRatesFor({ BANK_PRICE_MODEL_ENABLED: 'true' })).toBe(LIVE_COMMISSION);
    expect(BANK_PRICE_COMMISSION.commissionRate).toBe(0.03);
    expect(BANK_PRICE_COMMISSION.builderSplitParts).toEqual({ num: 1, den: 3 });
  });

  it('off, leaves every amount exactly what it is today, whatever the product carries', () => {
    const envs = [[{}, { BANK_PRICE_MODEL_ENABLED: 'false' }], [CHOICE, { ...CHOICE, BANK_PRICE_MODEL_ENABLED: 'false' }], [{}, { BANK_PRICE_MODEL_ENABLED: 'true' }]];
    for (const cents of [0, 1, 31, 32, 49, 50, 99, 333, 2000, 2070, 4999, 123457]) {
      for (const [before, after] of envs) {
        for (const method of ['card', 'bank']) {
          for (const extra of [{}, { quantity: 3 }, { shippingCents: 600 }, { tax: WASHINGTON }, { quantity: 2, shippingCents: 250, tax: WASHINGTON }]) {
            const bare = { price_cents: cents };
            const stored = { price_cents: cents, bank_price_cents: bankPriceCents(cents), price_typed: 'card' };
            const was = priced(bare, method, { ...extra, env: before });
            expect(priced(stored, method, { ...extra, env: after })).toEqual(was);
            expect(priced(bare, method, { ...extra, env: after })).toEqual(was);
            expect('bankPriceModel' in was).toBe(false);
          }
        }
      }
    }
  });

  it('keeps the tab off while the model is on (the tab moves onto the model in its own leaf)', () => {
    expect(tabPurchasesEnabled({ TAB_PURCHASES_ENABLED: 'true' })).toBe(true);
    expect(tabPurchasesEnabled({ TAB_PURCHASES_ENABLED: 'true', ...CHOICE })).toBe(true);
    expect(tabPurchasesEnabled({ TAB_PURCHASES_ENABLED: 'true', BANK_PRICE_MODEL_ENABLED: 'true' })).toBe(true); // the model is not on without the choice
    expect(tabPurchasesEnabled({ TAB_PURCHASES_ENABLED: 'true', ...ON })).toBe(false);
    expect(tabPurchasesEnabled({ ...ON })).toBe(false);
  });
});

describe('one product under the model: the design\'s worked cases', () => {
  // [bank price, in the world, seller's exact share in units, card companies' modelled charge]
  const rows = [
    [1, 32, 970_000],
    [18, 49, 17_460_000],
    [19, 50, 18_430_000],
    [30, 62, 29_100_000],
    [49, 81, 47_530_000],
    [100, 133, 97_000_000],
    [2000, 2070, 1_940_000_000],
    [50000, 51009, 48_500_000_000],
  ];
  it('by card pays the price in the world; by bank the bank price; the shares are the same either way', () => {
    for (const [bank, world, sellerUnits] of rows) {
      const product = typedBank(bank);
      expect(product.price_cents).toBe(world);
      const card = priced(product, 'card');
      const byBank = priced(product, 'bank');
      expect([card.chargeCents, card.totalCents, card.listedCents, card.cardChargeCents, card.bankDiscountCents]).toEqual([world, bank, world, world - bank, 0]);
      expect([byBank.chargeCents, byBank.totalCents, byBank.listedCents, byBank.cardChargeCents, byBank.bankDiscountCents]).toEqual([bank, bank, world, 0, world - bank]);
      for (const a of [card, byBank]) {
        expect(a.bankPriceModel).toBe(true);
        expect(a.unitBankCents).toBe(bank);
        expect(a.unitPriceCents).toBe(world);
        expect(a.sellerShareUnits).toBe(sellerUnits);
        expect([a.builderShareUnits, a.platformShareUnits, a.processingShareUnits]).toEqual([bank * 10_000, bank * 10_000, bank * 10_000]);
        expect(a.sellerShareUnits + a.builderShareUnits + a.platformShareUnits + a.processingShareUnits).toBe(bank * U);
        expect(a.sellerReceivesCents).toBe(Math.floor(sellerUnits / U));
        expect(a.commissionCents).toBe(bank - a.sellerReceivesCents);
        expect(a.builderShareCents + a.platformShareCents).toBe(a.commissionCents);
        expect(a.applicationFeeCents).toBe(a.chargeCents - a.sellerReceivesCents);
      }
      // With no way of paying given nothing is charged (a quote's line, a no-card purchase): the shares are the same, the line
      // still reads what a card would pay, and nothing is recorded as added or taken off.
      const none = priced(product, null);
      expect([none.totalCents, none.listedCents, none.cardChargeCents, none.bankDiscountCents, none.chargeCents, none.paymentMethod]).toEqual([bank, world, 0, 0, bank, 'card']);
      expect([none.sellerShareUnits, none.commissionCents, none.builderShareUnits]).toEqual([card.sellerShareUnits, card.commissionCents, card.builderShareUnits]);
    }
  });

  it('$20.00 by bank is $20.70 by card: the seller $19.40, the builder 20 cents, the commission 60', () => {
    const a = priced(typedBank(2000), 'card');
    expect([a.chargeCents, a.sellerReceivesCents, a.commissionCents, a.builderShareCents, a.platformShareCents, a.applicationFeeCents]).toEqual([2070, 1940, 60, 20, 40, 130]);
    const b = priced(typedBank(2000), 'bank');
    expect([b.chargeCents, b.sellerReceivesCents, b.commissionCents, b.builderShareCents, b.platformShareCents, b.applicationFeeCents]).toEqual([2000, 1940, 60, 20, 40, 60]);
  });

  it('a price typed in the world is charged as typed, and the shares are taken on its bank price', () => {
    // [typed in the world, bank price, the seller's exact share in units]
    for (const [world, bank, sellerUnits] of [[50, 19, 18_430_000], [100, 67, 64_990_000], [500, 459, 445_230_000], [1000, 950, 921_500_000], [2000, 1931, 1_873_070_000], [10000, 9777, 9_483_690_000], [50000, 49010, 47_539_700_000]]) {
      for (const product of [typedCard(world), { price_cents: world }]) { // stored, and a price being tried before it is saved
        const card = priced(product, 'card');
        expect([card.chargeCents, card.totalCents, card.sellerShareUnits]).toEqual([world, bank, sellerUnits]);
        expect(priced(product, 'bank').chargeCents).toBe(bank);
        // Never short: what the card leaves covers the three payees.
        expect(leftOverOnCardUnits(bank, card.chargeCents)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('with shipping, and more than one of it, pays the card total of the whole bank price (one flat 30 cents)', () => {
    const shipped = priced(typedBank(2000), 'card', { shippingCents: 600 });
    expect([shipped.totalCents, shipped.chargeCents, shipped.sellerReceivesCents, shipped.builderShareCents, shipped.shippingCents]).toEqual([2600, 2682, 2522, 26, 600]);
    expect(priced(typedBank(2000), 'bank', { shippingCents: 600 }).chargeCents).toBe(2600);
    const two = priced(typedBank(2000), 'card', { quantity: 2 });
    expect([two.totalCents, two.chargeCents]).toEqual([4000, cardTotalCents(4000)]);
    expect(two.chargeCents).toBeLessThan(2 * 2070);
    // A price typed in the world: two of it is the card total of two bank prices, not twice the typed price.
    const twoTyped = priced(typedCard(2000), 'card', { quantity: 2 });
    expect([twoTyped.totalCents, twoTyped.chargeCents]).toEqual([3862, cardTotalCents(3862)]);
  });

  it('a Washington buyer pays tax on what they pay before tax, and no share is taken on it', () => {
    const card = priced(typedBank(2000), 'card', { tax: WASHINGTON });
    expect([card.taxCents, card.chargeCents, card.sellerReceivesCents, card.commissionCents, card.applicationFeeCents]).toEqual([214, 2284, 1940, 60, 130]);
    const bank = priced(typedBank(2000), 'bank', { tax: WASHINGTON });
    expect([bank.taxCents, bank.chargeCents, bank.sellerReceivesCents, bank.commissionCents]).toEqual([207, 2207, 1940, 60]);
    expect([card.taxRateBps, card.taxLocationCode]).toEqual([1035, '1726']);
  });

  it('a free product is free either way', () => {
    for (const product of [{ price_cents: 0 }, { price_cents: 0, bank_price_cents: 0, price_typed: 'card' }]) {
      for (const method of ['card', 'bank', null]) {
        const a = priced(product, method);
        expect([a.chargeCents, a.totalCents, a.commissionCents, a.sellerReceivesCents, a.builderShareUnits, a.cardChargeCents, a.bankDiscountCents]).toEqual([0, 0, 0, 0, 0, 0, 0]);
      }
    }
  });

  it('refuses a price in the world that has no bank price (1 to 31 cents), in words a shopper can read', () => {
    for (const cents of [1, 20, 31]) {
      for (const product of [{ price_cents: cents }, { price_cents: cents, bank_price_cents: 0, price_typed: 'card' }]) {
        expect(lacksBankPrice(product)).toBe(true);
        let thrown = null;
        try { priced(product, 'card'); } catch (error) { thrown = error; }
        expect(thrown?.status).toBe(409);
        expect(thrown?.code).toBe('not_for_sale');
        expect(thrown?.message).toMatch(/You were not charged\.$/);
      }
    }
    expect(lacksBankPrice({ price_cents: 32 })).toBe(false);
    expect(lacksBankPrice({ price_cents: 0 })).toBe(false);
    expect(lacksBankPrice(typedBank(1))).toBe(false); // a bank price of one cent is 32 cents in the world
  });

  it('never charges a card less than the card total of the bank price, whatever is stored', () => {
    const stale = { price_cents: 2000, bank_price_cents: 2000, price_typed: 'bank' }; // a world price that fell behind its bank price
    const a = priced(stale, 'card');
    expect(a.chargeCents).toBe(2070);
    expect(leftOverOnCardUnits(a.totalCents, a.chargeCents)).toBeGreaterThanOrEqual(0);
  });

  it('holds the money ceiling on what a card would pay', () => {
    expect(() => priced(typedBank(99_000_000), 'bank')).toThrow(/total price must be/);
    expect(priced(typedBank(90_000_000), 'bank').chargeCents).toBe(90_000_000);
  });

  it('reads a product\'s bank price from the stored column, and works it out for a price not yet stored', () => {
    expect(bankPriceOfProduct({ price_cents: 2070, bank_price_cents: 2000 })).toBe(2000);
    expect(bankPriceOfProduct({ price_cents: 2000 })).toBe(1931);
    expect(bankPriceOfProduct({ price_cents: 2000, bank_price_cents: null })).toBe(1931);
    expect(bankPriceOfProduct({ price_cents: null })).toBe(0);
  });

  it('over every bank price to $60: the shares add up, the seller is never sent more than 97%, a card is never short', () => {
    for (let bank = 1; bank <= 6000; bank += 1) {
      const a = priced(typedBank(bank), 'card');
      expect(a.sellerShareUnits + a.builderShareUnits + a.platformShareUnits + a.processingShareUnits).toBe(bank * U);
      expect(a.sellerReceivesCents * 100).toBeLessThanOrEqual(bank * 97);
      expect(a.sellerReceivesCents * 100).toBeGreaterThan(bank * 97 - 100);
      expect(leftOverOnCardUnits(bank, a.chargeCents)).toBeGreaterThanOrEqual(0);
      expect(leftOverOnCardUnits(bank, a.chargeCents)).toBeLessThan(U);
    }
  });
});

describe('a cart under the model: one payment, one flat 30 cents', () => {
  const lineOf = (product, extra = {}) => priced(product, null, extra);
  const cartBy = (method, products, keys = products.map((_, i) => `k${i}`)) => {
    const alone = products.map((p) => lineOf(p));
    const parts = cardPartsOfPayment(commissionRatesFor(ON), alone, keys);
    return { alone, parts, lines: products.map((p, i) => priced(p, method, { part: parts[i] })) };
  };
  const sum = (lines, key) => lines.reduce((total, line) => total + line[key], 0);

  it('two sellers, $12.00 and $7.50 by bank: $20.20 by card (43 and 27 cents added), $19.50 by bank', () => {
    const card = cartBy('card', [typedBank(1200), typedBank(750)]);
    expect(card.alone.map((a) => a.listedCents)).toEqual([1254, 796]); // each alone in the world: $20.50 together
    expect(card.parts).toEqual([43, 27]);
    expect(sum(card.lines, 'chargeCents')).toBe(2020);
    expect(card.lines.map((l) => l.sellerShareUnits)).toEqual([1_164_000_000, 727_500_000]); // $11.64 and $7.275
    expect(card.lines.map((l) => l.builderShareUnits)).toEqual([12_000_000, 7_500_000]);
    const bank = cartBy('bank', [typedBank(1200), typedBank(750)]);
    expect(sum(bank.lines, 'chargeCents')).toBe(1950);
    expect(sum(bank.lines, 'bankDiscountCents')).toBe(70);
    expect(bank.lines.map((l) => [l.sellerShareUnits, l.commissionCents])).toEqual(card.lines.map((l) => [l.sellerShareUnits, l.commissionCents]));
  });

  it('twenty products at 10 cents by bank: $2.35 by card, $2.00 by bank, though none can be charged to a card alone', () => {
    const products = Array.from({ length: 20 }, () => typedBank(10));
    const card = cartBy('card', products);
    expect(card.alone[0].listedCents).toBe(41);
    expect(sum(card.lines, 'chargeCents')).toBe(235);
    expect(sum(card.lines, 'sellerShareUnits')).toBe(194 * U);
    expect(sum(cartBy('bank', products).lines, 'chargeCents')).toBe(200);
  });

  it('a cart of one priced product is charged its price in the world, with or without a free product beside it', () => {
    // A typed price one cent above its bank price's card total (about 3 in 100 typed prices are).
    let world = 2000;
    while (cardTotalCents(bankPriceCents(world)) === world) world += 1;
    const typed = typedCard(world);
    expect(cardTotalCents(typed.bank_price_cents)).toBe(world - 1);
    expect(sum(cartBy('card', [typed]).lines, 'chargeCents')).toBe(world);
    const withFree = cartBy('card', [typed, { price_cents: 0, bank_price_cents: 0 }]);
    expect(withFree.parts).toEqual([world - typed.bank_price_cents, 0]);
    expect(sum(withFree.lines, 'chargeCents')).toBe(world);
    // Two priced products: the card total of the two bank prices.
    const two = cartBy('card', [typed, typedBank(500)]);
    expect(sum(two.lines, 'chargeCents')).toBe(cardTotalCents(typed.bank_price_cents + 500));
  });

  it('is never short and never dearer than its lines bought one by one, over many carts', () => {
    let seed = 5809;
    const next = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 400; round += 1) {
      const products = Array.from({ length: 1 + next(6) }, () => (next(2) ? typedBank(1 + next(5000)) : typedCard(32 + next(5000))));
      const card = cartBy('card', products);
      const bankTotal = sum(card.lines, 'totalCents');
      const cardTotal = sum(card.lines, 'chargeCents');
      expect(card.parts.reduce((a, b) => a + b, 0)).toBe(cardTotal - bankTotal);
      expect(leftOverOnCardUnits(bankTotal, cardTotal)).toBeGreaterThanOrEqual(0);
      expect(cardTotal).toBeLessThanOrEqual(sum(card.alone, 'listedCents'));
      if (products.length > 1) expect(cardTotal).toBe(cardTotalCents(bankTotal));
      expect(sum(cartBy('bank', products).lines, 'chargeCents')).toBe(bankTotal);
    }
  });

  it('before the model, the parts are the card companies\' charge split by price, as they were (#5139)', () => {
    const products = [{ price_cents: 1000 }, { price_cents: 2500 }, { price_cents: 333 }];
    const alone = products.map((p) => priced(p, null, { env: CHOICE }));
    const keys = ['b', 'a', 'c'];
    expect(cardPartsOfPayment(commissionRatesFor(CHOICE), alone, keys))
      .toEqual(splitCardCharge(products.map((p, i) => ({ listedCents: p.price_cents, key: keys[i] }))).shares);
  });
});
