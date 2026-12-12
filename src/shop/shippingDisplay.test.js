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
