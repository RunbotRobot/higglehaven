import { describe, expect, it } from 'vitest';
import { saleSummaryText, sellerKeepsCents } from './saleEarnings.js';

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

// #5139: with the payment switch on a card payment carries the card companies' charge on top of the price.
describe('a sale that carried the card companies\' charge (#5139)', () => {
  const price = (cents) => `$${(cents / 100).toFixed(2)}`;
  const order = { buyerLabel: 'shopper', quantity: 1, totalCents: 941, cardChargeCents: 59, commissionCents: 28, refundCents: 932, refundedAmountCents: 0 };
  it('shows what the buyer paid and how much of it was the charge', () => {
    expect(saleSummaryText(order, price)).toBe("shopper — 1x, $10.00 total ($0.59 of it was the card companies' charge)");
    expect(saleSummaryText({ ...order, shippingCents: 250 }, price)).toBe("shopper — 1x, $10.00 total (includes $2.50 shipping; $0.59 of it was the card companies' charge)");
  });
  it('still works out what the seller keeps from the price', () => {
    expect(sellerKeepsCents(order)).toBe(913);
  });
  it('reads exactly as before for an order with no card charge', () => {
    expect(saleSummaryText({ ...order, totalCents: 1000, cardChargeCents: 0 }, price)).toBe('shopper — 1x, $10.00 total');
    expect(saleSummaryText({ buyerLabel: 'shopper', quantity: 1, totalCents: 1000 }, price)).toBe('shopper — 1x, $10.00 total');
  });
});

// #5142: an order paid by bank says so on the seller's row; the seller keeps the same either way.
describe('a sale paid by bank (#5142)', () => {
  const price = (cents) => `$${(cents / 100).toFixed(2)}`;
  const order = { buyerLabel: 'shopper', quantity: 1, totalCents: 941, cardChargeCents: 0, bankDiscountCents: 59, paymentMethod: 'bank', commissionCents: 28, refundCents: 932, refundedAmountCents: 0 };
  it('shows what the buyer paid and that it came by bank', () => {
    expect(saleSummaryText(order, price)).toBe('shopper — 1x, $9.41 total (paid by bank)');
    expect(saleSummaryText({ ...order, shippingCents: 250 }, price)).toBe('shopper — 1x, $9.41 total (paid by bank; includes $2.50 shipping)');
  });
  it('keeps the seller the same as the card sale of the same product', () => {
    expect(sellerKeepsCents(order)).toBe(913);
  });
  it('says nothing about how a card order was paid', () => {
    expect(saleSummaryText({ ...order, paymentMethod: 'card' }, price)).toBe('shopper — 1x, $9.41 total');
  });
});
