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

// #4603 (slice 3): the each-additional-item amount.
import { shippingAdditionalCentsFromInput, shippingAdditionalProblem, shippingAdditionalToStore } from './shippingCostSwitch.js';
describe('the each-additional-item amount (#4603)', () => {
  it('reads empty as none (not free), and 0 as free', () => {
    expect(shippingAdditionalCentsFromInput('')).toBeNull();
    expect(shippingAdditionalCentsFromInput('  ')).toBeNull();
    expect(shippingAdditionalCentsFromInput('0')).toBe(0);
    expect(shippingAdditionalCentsFromInput('$2.50')).toBe(250);
    expect(Number.isNaN(shippingAdditionalCentsFromInput('two'))).toBe(true);
  });
  it('says why a pair is refused, in the seller\'s words, and accepts a lower or equal amount', () => {
    expect(shippingAdditionalProblem(500, null)).toBeNull();
    expect(shippingAdditionalProblem(500, 200)).toBeNull();
    expect(shippingAdditionalProblem(500, 500)).toBeNull();
    expect(shippingAdditionalProblem(500, 600)).toMatch(/cannot cost more than the first/);
    expect(shippingAdditionalProblem(0, 100)).toMatch(/Set the shipping cost first/);
    expect(shippingAdditionalProblem(500, Number.NaN)).toMatch(/Enter each additional item/);
  });
  it('stores only an amount that says something', () => {
    expect(shippingAdditionalToStore(500, 200)).toBe(200);
    expect(shippingAdditionalToStore(500, 0)).toBe(0);
    expect(shippingAdditionalToStore(500, 500)).toBeNull();
    expect(shippingAdditionalToStore(500, null)).toBeNull();
    expect(shippingAdditionalToStore(0, 0)).toBeNull();
  });
});
