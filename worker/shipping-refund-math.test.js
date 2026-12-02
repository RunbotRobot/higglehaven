// #4812 / #4603: shipping is part of the order's total (one price), so refunds, the seller's share and the yearly gross read that
// one amount with no special case for shipping. Worked example: $24.00 + $5.00 shipping = a $29.00 order, 2% commission = $0.58.
import { describe, expect, it } from 'vitest';
import { refundAmountCents } from './lib/purchase-record.js';
import { purchaseSellerShareCents } from './lib/seller-payouts-tax.js';

const order = { total_cents: 2900, commission_cents: 58, shipping_cents: 500, refunded_amount_cents: 0 };

describe('an order whose price includes shipping', () => {
  it('refunds 99% of the whole amount', () => {
    expect(refundAmountCents(2900)).toBe(2871);
  });
  it('gives the seller the whole amount less the 2% on all of it', () => {
    expect(purchaseSellerShareCents(order)).toBe(2842);
  });
  it('treats a partial refund proportionally over the whole amount, and a full one as nothing left for the seller', () => {
    const half = { ...order, refunded_amount_cents: 1450 };
    expect(purchaseSellerShareCents(half)).toBe(1421);
    const full = { ...order, refunded_amount_cents: 2900 };
    expect(purchaseSellerShareCents(full)).toBe(0);
  });
});
