import { describe, expect, it } from 'vitest';
import { computePurchaseAmounts, commissionRatesFor, paymentChoiceEnabled, LIVE_COMMISSION, THREE_SHARE_COMMISSION } from './lib/purchase-creation.js';

// #5139 (leaf 1 of #5126): the 3% commission in three equal shares, behind PAYMENT_CHOICE_ENABLED (off). With the switch off every
// amount is exactly what it was before; with it on the builder keeps 1%, higglehaven 1% and the bank 1% (so the platform's part of the
// commission is 2%) and the seller keeps 97%.
const template = (priceCents) => ({ price_cents: priceCents });

describe('the commission rates in force (#5139)', () => {
  it('are the live 2% and 50/50 unless PAYMENT_CHOICE_ENABLED is exactly "true"', () => {
    expect(paymentChoiceEnabled({})).toBe(false);
    expect(paymentChoiceEnabled(undefined)).toBe(false);
    expect(paymentChoiceEnabled({ PAYMENT_CHOICE_ENABLED: 'false' })).toBe(false);
    expect(paymentChoiceEnabled({ PAYMENT_CHOICE_ENABLED: '1' })).toBe(false);
    expect(commissionRatesFor({})).toBe(LIVE_COMMISSION);
    expect(commissionRatesFor({ PAYMENT_CHOICE_ENABLED: 'true' })).toBe(THREE_SHARE_COMMISSION);
  });

  it('leave every amount as it was when the argument is left out or the switch is off', () => {
    for (const cents of [1, 99, 333, 1000, 4999, 123457]) {
      const before = computePurchaseAmounts(template(cents), {}, null);
      const live = computePurchaseAmounts(template(cents), {}, null, null, commissionRatesFor({}));
      expect(live).toEqual(before);
      expect(before.commissionCents).toBe(Math.round(cents * 0.02));
    }
    const a = computePurchaseAmounts(template(1000), {}, null);
    expect([a.commissionCents, a.builderShareCents, a.platformShareCents]).toEqual([20, 10, 10]);
  });

  it('split 3% into a builder third and a platform two thirds when the switch is on', () => {
    const rates = commissionRatesFor({ PAYMENT_CHOICE_ENABLED: 'true' });
    const a = computePurchaseAmounts(template(1000), {}, null, null, rates);
    expect([a.commissionCents, a.builderShareCents, a.platformShareCents]).toEqual([30, 10, 20]);
    expect(a.totalCents - a.commissionCents).toBe(970); // the seller keeps 97%
    const b = computePurchaseAmounts(template(10000), { quantity: 3 }, null, null, rates);
    expect([b.totalCents, b.commissionCents, b.builderShareCents, b.platformShareCents]).toEqual([30000, 900, 300, 600]);
  });

  it('keep the builder at 1% (the refund haircut of 99% rests on it) and the parts adding up, at every size', () => {
    const rates = THREE_SHARE_COMMISSION;
    for (const cents of [50, 99, 100, 333, 1000, 1999, 5000, 123457, 987654]) {
      const a = computePurchaseAmounts(template(cents), {}, null, null, rates);
      expect(a.builderShareCents + a.platformShareCents).toBe(a.commissionCents);
      expect(Math.abs(a.builderShareCents - cents * 0.01)).toBeLessThanOrEqual(1);
      expect(Math.abs(a.commissionCents - cents * 0.03)).toBeLessThanOrEqual(0.5);
    }
  });
});
