// #4812 (slice 3c): shipping rides on an order apart from the goods; these pin how it moves through a refund, the seller's
// share and the yearly gross.
import { describe, expect, it } from 'vitest';
import { refundAmountCents } from './lib/purchase-record.js';
import { purchaseSellerShareCents, purchaseGrossCents } from './lib/seller-payouts-tax.js';

describe('refundAmountCents with shipping', () => {
  it('is 99% of the goods plus all of the shipping, and unchanged with none', () => {
    expect(refundAmountCents(1000)).toBe(990);
    expect(refundAmountCents(1000, 0)).toBe(990);
    expect(refundAmountCents(1000, 500)).toBe(1490);
    expect(refundAmountCents(1000, null)).toBe(990);
  });
});

describe('the seller\'s share and the gross with shipping', () => {
  const order = { total_cents: 1000, commission_cents: 20, shipping_cents: 500, refunded_amount_cents: 0 };
  it('adds shipping whole to the seller\'s share and to the gross', () => {
    expect(purchaseSellerShareCents(order)).toBe(1480);
    expect(purchaseGrossCents(order)).toBe(1500);
  });
  it('keeps shipping through a partial refund of the goods, and drops it with a full refund', () => {
    const half = { ...order, refunded_amount_cents: 500 };
    expect(purchaseSellerShareCents(half)).toBe(490 + 500);
    expect(purchaseGrossCents(half)).toBe(500 + 500);
    const full = { ...order, refunded_amount_cents: 1000 };
    expect(purchaseSellerShareCents(full)).toBe(0);
    expect(purchaseGrossCents(full)).toBe(0);
  });
  it('is unchanged for an order with no shipping', () => {
    const plain = { total_cents: 1000, commission_cents: 20, refunded_amount_cents: 0 };
    expect(purchaseSellerShareCents(plain)).toBe(980);
    expect(purchaseGrossCents(plain)).toBe(1000);
  });
});
