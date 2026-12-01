import { describe, expect, it } from 'vitest';
import { saleSummaryText } from './saleEarnings.js';

// #4984: the line a seller reads on a sale row (src/sell/saleRow.js), kept pure in saleEarnings.js so it needs no page.
describe('saleSummaryText', () => {
  const price = (cents) => `$${(cents / 100).toFixed(2)}`;
  const order = { buyerLabel: 'shopper', quantity: 2, totalCents: 19200 };

  it('reads as before when no part of the total was shipping', () => {
    expect(saleSummaryText(order, price)).toBe('shopper — 2x, $192.00 total');
    expect(saleSummaryText({ ...order, shippingCents: 0 }, price)).toBe('shopper — 2x, $192.00 total');
    expect(saleSummaryText({ ...order, shippingCents: null }, price)).toBe('shopper — 2x, $192.00 total');
  });

  it('says what part of the total was shipping', () => {
    expect(saleSummaryText({ ...order, shippingCents: 1400 }, price)).toBe('shopper — 2x, $192.00 total (includes $14.00 shipping)');
  });

  it('names an anonymous buyer', () => {
    expect(saleSummaryText({ ...order, buyerLabel: '' }, price)).toBe('Anonymous — 2x, $192.00 total');
  });
});
