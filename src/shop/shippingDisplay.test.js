import { describe, expect, it } from 'vitest';
import { checkoutSummaryLines, orderAmountText, effectiveShippingDisplay } from './shippingDisplay.js';

const money = (cents) => `$${(cents / 100).toFixed(2)}`;

describe('the shipping displays (#4812)', () => {
  it('say what they always said when there is no shipping', () => {
    for (const display of ['included', 'separate', null]) {
      expect(checkoutSummaryLines({ name: 'Lamp', goodsCents: 2000, shippingCents: 0 }, money, display)).toEqual(['Lamp — $20.00']);
      expect(orderAmountText({ totalCents: 2000, shippingCents: 0 }, money, display)).toBe('$20.00');
      expect(orderAmountText({ totalCents: 2000 }, money, display)).toBe('$20.00');
    }
  });
  it('Included folds shipping into the one figure; Separate shows it on its own line; both are the same charge', () => {
    const order = { name: 'Lamp', goodsCents: 2000, shippingCents: 500, totalCents: 2000 };
    expect(checkoutSummaryLines(order, money, 'included')).toEqual(['Lamp — $25.00 (shipping included)']);
    expect(checkoutSummaryLines(order, money, 'separate')).toEqual(['Lamp — $20.00', 'Shipping $5.00']);
    expect(orderAmountText(order, money, 'included')).toBe('$25.00');
    expect(orderAmountText(order, money, 'separate')).toBe('$20.00 + $5.00 shipping');
  });
  it('shows the separate line when shipping is charged but no display was chosen', () => {
    expect(effectiveShippingDisplay(null)).toBe('separate');
    expect(checkoutSummaryLines({ name: 'Lamp', goodsCents: 2000, shippingCents: 500 }, money, null)).toEqual(['Lamp — $20.00', 'Shipping $5.00']);
  });
});
