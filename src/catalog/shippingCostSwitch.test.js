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

// #4970: one dropped request must not leave the switch off for the rest of the page, and an answer in hand is never asked for twice.
describe('a failed read of the switch is retried, an answer is kept', () => {
  const load = async (fetchShippingConfig) => {
    vi.resetModules();
    vi.doMock('../api.js', () => ({ fetchShippingConfig }));
    return import('./shippingCostSwitch.js');
  };
  it('asks again after a failure and then keeps the answer', async () => {
    const ask = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ costsEnabled: true });
    const mod = await load(ask);
    expect(await mod.loadShippingConfig()).toBe(false); // the failed read fails closed
    expect(mod.shippingCostFieldsOn()).toBe(false);
    expect(await mod.loadShippingConfig()).toBe(true); // the next ask tries again
    expect(mod.shippingCostFieldsOn()).toBe(true);
    expect(await mod.loadShippingConfig()).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2); // the answer is kept: no third request
  });
  it('with the switch off (a plain no), or an answer already in, asks exactly once however often it is asked', async () => {
    for (const answer of [{ costsEnabled: false }, { costsEnabled: true }]) {
      const ask = vi.fn().mockResolvedValue(answer);
      const mod = await load(ask);
      await Promise.all([mod.loadShippingConfig(), mod.loadShippingConfig()]);
      await mod.loadShippingConfig();
      expect(ask).toHaveBeenCalledTimes(1);
    }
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
    expect(shippingAdditionalProblem(500, Number.NaN)).toMatch(/Enter each additional product/);
  });
  it('stores only an amount that says something', () => {
    expect(shippingAdditionalToStore(500, 200)).toBe(200);
    expect(shippingAdditionalToStore(500, 0)).toBe(0);
    expect(shippingAdditionalToStore(500, 500)).toBeNull();
    expect(shippingAdditionalToStore(500, null)).toBeNull();
    expect(shippingAdditionalToStore(0, 0)).toBeNull();
  });
});
