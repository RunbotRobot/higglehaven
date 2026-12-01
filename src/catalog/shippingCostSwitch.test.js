import { describe, expect, it, vi } from 'vitest';
import { shippingCostCentsFromInput } from './shippingCostSwitch.js';

// #4603 (slice 5): the cost fields are drawn only while the server says a stored cost can be charged.
describe('the shipping-cost switch reads the server, once, and fails closed', () => {
  const load = async (fetchShippingConfig) => {
    vi.resetModules();
    vi.doMock('../api.js', () => ({ fetchShippingConfig }));
    return import('./shippingCostSwitch.js');
  };
  it('is off before the answer is in, on when the server says yes, and tells a surface built early', async () => {
    const mod = await load(async () => ({ costsEnabled: true }));
    expect(mod.shippingCostFieldsOn()).toBe(false);
    const heard = vi.fn();
    mod.onShippingConfig(heard);
    expect(await mod.loadShippingConfig()).toBe(true);
    expect(mod.shippingCostFieldsOn()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
    await mod.loadShippingConfig(); // once per page
    expect(heard).toHaveBeenCalledTimes(1);
  });
  it('stays off when the server says no, answers anything but a plain yes, or cannot be read', async () => {
    for (const answer of [{ costsEnabled: false }, {}, null, { costsEnabled: 'true' }]) {
      const mod = await load(async () => answer);
      expect(await mod.loadShippingConfig()).toBe(false);
      expect(mod.shippingCostFieldsOn()).toBe(false);
    }
    const broken = await load(async () => { throw new Error('offline'); });
    expect(await broken.loadShippingConfig()).toBe(false);
    expect(broken.shippingCostFieldsOn()).toBe(false);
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
