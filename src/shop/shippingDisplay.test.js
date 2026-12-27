import { describe, expect, it } from 'vitest';
import { checkoutSummaryLines, orderAmountText } from './shippingDisplay.js';

const money = (cents) => `$${(cents / 100).toFixed(2)}`;

describe('the shipping display (#4603)', () => {
  it('says what it always said when there is no shipping', () => {
    expect(checkoutSummaryLines({ name: 'Lamp', totalCents: 2000, shippingCents: 0 }, money)).toEqual(['Lamp — $20.00']);
    expect(orderAmountText({ totalCents: 2000, shippingCents: 0 }, money)).toBe('$20.00');
    expect(orderAmountText({ totalCents: 2000 }, money)).toBe('$20.00');
  });
  it('folds shipping into the one figure, never a line of its own', () => {
    const order = { name: 'Lamp', shippingCents: 500, totalCents: 2500 }; // the server's total already includes the shipping
    expect(checkoutSummaryLines(order, money)).toEqual(['Lamp — $25.00 (shipping included)']);
    expect(orderAmountText(order, money)).toBe('$25.00');
  });

  // #5116: the server's charge includes any Washington sales tax; the sheet names it as its own line and the lines add up to the Pay amount.
  it('names the sales tax as its own line, and the price line plus the tax is the charge', () => {
    expect(checkoutSummaryLines({ name: 'Lamp', totalCents: 2211, shippingCents: 0, taxCents: 211 }, money)).toEqual(['Lamp — $20.00', 'Washington sales tax — $2.11']);
    expect(checkoutSummaryLines({ name: 'Lamp', totalCents: 2711, shippingCents: 500, taxCents: 211 }, money)).toEqual(['Lamp — $25.00 (shipping included)', 'Washington sales tax — $2.11']);
  });
  it('with no tax (zero, missing or not a number) says exactly what it said before', () => {
    for (const taxCents of [0, undefined, null, NaN, -5, 1.5]) {
      expect(checkoutSummaryLines({ name: 'Lamp', totalCents: 2000, shippingCents: 0, taxCents }, money)).toEqual(['Lamp — $20.00']);
    }
  });
  it('shows the sales tax an order carried beside its price in My purchases, and nothing for an order with none', () => {
    expect(orderAmountText({ totalCents: 2000, taxCents: 211 }, money)).toBe('$20.00 + $2.11 Washington sales tax');
    for (const taxCents of [0, undefined, null, -1, 2.5]) expect(orderAmountText({ totalCents: 2000, taxCents }, money)).toBe('$20.00');
  });
});

describe('orderAmountText and how an order was paid (#5142)', () => {
  it('shows what a card was charged when the order carries a card charge on top of its total', () => {
    // The payment switch on: the total is the price net of the card companies' charge; the buyer paid the price in the world.
    expect(orderAmountText({ totalCents: 941, chargedCents: 1000, cardChargeCents: 59, paymentMethod: 'card' }, money)).toBe('$10.00');
    expect(orderAmountText({ totalCents: 941, chargedCents: 1000, paymentMethod: 'card', taxCents: 105 }, money)).toBe('$10.00 + $1.05 Washington sales tax');
  });
  it('says an order was paid by bank and names what it did not cost as the card companies\' charge', () => {
    expect(orderAmountText({ totalCents: 941, chargedCents: 941, paymentMethod: 'bank', bankDiscountCents: 59 }, money)).toBe("$9.41 paid by bank (you saved the card companies' charge, $0.59)");
    expect(orderAmountText({ totalCents: 941, chargedCents: 941, paymentMethod: 'bank', bankDiscountCents: 0 }, money)).toBe('$9.41 paid by bank');
    expect(orderAmountText({ totalCents: 941, chargedCents: 941, paymentMethod: 'bank', bankDiscountCents: 59, taxCents: 99 }, money)).toBe("$9.41 paid by bank (you saved the card companies' charge, $0.59) + $0.99 Washington sales tax");
  });
  // #5813: an order priced by the bank-price model saved part of the card companies' charge, not all of it.
  it('names the saving of an order priced by the model as part of the card companies\' charge', () => {
    expect(orderAmountText({ totalCents: 2000, chargedCents: 2000, paymentMethod: 'bank', bankDiscountCents: 70, priceModel: true }, money)).toBe("$20.00 paid by bank (you saved $0.70 of the card companies' charge)");
    expect(orderAmountText({ totalCents: 2000, chargedCents: 2000, paymentMethod: 'bank', bankDiscountCents: 70, priceModel: true, taxCents: 207 }, money)).toBe("$20.00 paid by bank (you saved $0.70 of the card companies' charge) + $2.07 Washington sales tax");
    expect(orderAmountText({ totalCents: 2000, chargedCents: 2000, paymentMethod: 'bank', bankDiscountCents: 0, priceModel: true }, money)).toBe('$20.00 paid by bank');
    // By card the flag changes nothing: the figure is what the card was charged.
    expect(orderAmountText({ totalCents: 2000, chargedCents: 2070, paymentMethod: 'card', cardChargeCents: 70, priceModel: true }, money)).toBe('$20.70');
  });
  it('reads as before for an order with no way of paying on record', () => {
    expect(orderAmountText({ totalCents: 2000 }, money)).toBe('$20.00');
    expect(orderAmountText({ totalCents: 2000, chargedCents: 2000, paymentMethod: 'card', bankDiscountCents: 0 }, money)).toBe('$20.00');
  });

  it('names a carried tab as its own line, so the sheet adds up to Pay (#5135)', () => {
    expect(checkoutSummaryLines({ name: 'Your cart', totalCents: 50, tabCents: 30 }, money)).toEqual(['Your cart — $0.20', 'Your tab — $0.30']);
    expect(checkoutSummaryLines({ name: 'Your cart', totalCents: 50, tabCents: 0 }, money)).toEqual(['Your cart — $0.50']);
  });
});
