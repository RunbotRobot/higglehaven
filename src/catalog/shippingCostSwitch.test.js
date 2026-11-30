import { describe, expect, it } from 'vitest';
import { shippingCostCentsFromInput, shippingCostDisplayFromSearch } from './shippingCostSwitch.js';

describe('shippingCostDisplayFromSearch (#4812)', () => {
  it('is off unless the address names one of the two displays', () => {
    expect(shippingCostDisplayFromSearch('')).toBeNull();
    expect(shippingCostDisplayFromSearch('?shipcost=1')).toBeNull();
    expect(shippingCostDisplayFromSearch('?shipcost=included')).toBe('included');
    expect(shippingCostDisplayFromSearch('?shipcost=separate')).toBeNull(); // the separate line was not chosen (#4603)
  });
});

describe('shippingCostCentsFromInput', () => {
  it('reads dollars as whole cents, empty as zero, and refuses what is not an amount', () => {
    expect(shippingCostCentsFromInput('12.50')).toBe(1250);
    expect(shippingCostCentsFromInput('$12')).toBe(1200);
    expect(shippingCostCentsFromInput('')).toBe(0);
    expect(shippingCostCentsFromInput('0.1')).toBe(10);
    expect(shippingCostCentsFromInput('abc')).toBeNaN();
    expect(shippingCostCentsFromInput('-3')).toBeNaN();
    expect(shippingCostCentsFromInput('1.234')).toBeNaN();
  });
});
