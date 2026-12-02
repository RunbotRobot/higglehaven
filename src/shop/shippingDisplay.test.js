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
});
