import { describe, it, expect } from 'vitest';
import { isWashingtonAddress, taxAddressForSale, isTaxableSale, taxStatusForSale } from './lib/sales-tax-taxable.js';

const wa = { country: 'US', region: 'WA', postalCode: '98188' };
const ca = { country: 'US', region: 'CA', postalCode: '90001' };

describe('isWashingtonAddress (#5111)', () => {
  it('reads the state, however it is written', () => {
    for (const region of ['WA', 'wa', 'Washington', ' washington ']) {
      expect(isWashingtonAddress({ country: 'US', region, postalCode: '98188' })).toBe(true);
    }
  });
  it('a state that is present wins over the ZIP', () => {
    expect(isWashingtonAddress({ country: 'US', region: 'OR', postalCode: '98188' })).toBe(false);
  });
  it('uses the ZIP only when there is no state', () => {
    expect(isWashingtonAddress({ country: 'US', postalCode: '98188-1234' })).toBe(true);
    expect(isWashingtonAddress({ country: 'US', postalCode: '97201' })).toBe(false);
    expect(isWashingtonAddress({ postalCode: '99403' })).toBe(true);
    expect(isWashingtonAddress({ postalCode: '98000' })).toBe(false);
  });
  it('a Washington state elsewhere is not Washington', () => {
    expect(isWashingtonAddress({ country: 'GB', region: 'WA', postalCode: '98188' })).toBe(false);
  });
  it('nothing is not taxable', () => {
    expect(isWashingtonAddress(null)).toBe(false);
    expect(isWashingtonAddress({})).toBe(false);
  });
});

describe('isTaxableSale (#5111)', () => {
  it('a physical good is taxed at its delivery address', () => {
    expect(isTaxableSale({ shippingAddress: wa })).toBe(true);
    expect(isTaxableSale({ shippingAddress: ca })).toBe(false);
    expect(isTaxableSale({ shippingAddress: null })).toBe(false);
  });
  it('a physical good ignores the buyer\'s saved address and billing code', () => {
    expect(isTaxableSale({ shippingAddress: ca, defaultSavedAddress: wa, billingPostalCode: '98188' })).toBe(false);
  });
  it('a digital good uses the default saved address first', () => {
    expect(isTaxableSale({ isDigitalGood: true, defaultSavedAddress: wa, billingPostalCode: '90001' })).toBe(true);
    expect(isTaxableSale({ isDigitalGood: true, defaultSavedAddress: ca, billingPostalCode: '98188' })).toBe(false);
  });
  it('a digital good falls back to the billing postal code, then to address needed', () => {
    expect(isTaxableSale({ isDigitalGood: true, billingPostalCode: '98188' })).toBe(true);
    expect(isTaxableSale({ isDigitalGood: true, billingPostalCode: '90001' })).toBe(false);
    expect(isTaxableSale({ isDigitalGood: true })).toBe(false);
    expect(taxStatusForSale({ isDigitalGood: true })).toBe('address_needed');
    expect(taxStatusForSale({ isDigitalGood: true, billingPostalCode: '90001' })).toBe('not_taxable');
    expect(taxStatusForSale({ isDigitalGood: true, billingPostalCode: '98188' })).toBe('taxable');
    expect(taxStatusForSale({ shippingAddress: null })).toBe('address_needed');
  });
  it('a digital good is never taxed at a delivery address it does not have', () => {
    expect(taxAddressForSale({ isDigitalGood: true, shippingAddress: wa })).toBeNull();
  });
  it('a higgle redemption is a payout, never taxed', () => {
    expect(isTaxableSale({ kind: 'higgle_redemption', shippingAddress: wa })).toBe(false);
    expect(taxStatusForSale({ kind: 'higgle_redemption' })).toBe('not_taxable');
  });
});
