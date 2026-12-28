// #5910 (leaf 1): the provider's payout charges and the break-even floor, on the figures of the design comment.
import { describe, it, expect } from 'vitest';
import {
  providerPayoutChargeCents, platformShareOnBalanceCents, payoutFloorCents, payoutNetCostCents,
} from './lib/provider-payout-charges.js';

describe('the provider charge for one payout', () => {
  it('is $2 + $0.25 + 0.25% for the first payout of a month, and without the $2 after', () => {
    expect(providerPayoutChargeCents(10000)).toBe(200 + 25 + 25); // $100: $2.50
    expect(providerPayoutChargeCents(10000, { firstThisMonth: false })).toBe(50);
    expect(providerPayoutChargeCents(2500)).toBe(200 + 25 + 7); // $25: 0.25% is 6.25 cents, rounded up to 7
    expect(providerPayoutChargeCents(3000)).toBe(233); // $30: $2.33, the owner's figure
  });
  it('is zero for nothing to pay out', () => {
    expect(providerPayoutChargeCents(0)).toBe(0);
    expect(providerPayoutChargeCents(-5)).toBe(0);
    expect(providerPayoutChargeCents(12.5)).toBe(0);
  });
});

describe('the break-even floor', () => {
  it('is about $288 at 1% of the bank price against the published charges', () => {
    expect(payoutFloorCents()).toBeGreaterThanOrEqual(28812);
    expect(payoutFloorCents()).toBeLessThanOrEqual(28920);
  });
  it('is the smallest balance at which the share covers the charge', () => {
    const floor = payoutFloorCents();
    expect(payoutNetCostCents(floor)).toBeLessThanOrEqual(0);
    expect(payoutNetCostCents(floor - 1)).toBeGreaterThan(0);
  });
  it('loses money on a $25 and a $100 payout and not at $300 (the design comment\'s table)', () => {
    expect(payoutNetCostCents(2500)).toBe(232 - 25); // charge $2.32 (0.25% of $25 rounded up), earned $0.25
    expect(payoutNetCostCents(10000)).toBe(250 - 103);
    expect(payoutNetCostCents(30000)).toBeLessThan(0);
  });
});
