import { describe, expect, it } from 'vitest';
import { orderCodeFor, randomOrderCode, isValidOrderCode, ORDER_CODE_LENGTH } from './lib/order-code.js';

// #5187: the code is a valid Stripe statement descriptor suffix and fits the room the prefix leaves.
describe('order code', () => {
  it('is deterministic per seed, and different for different seeds', async () => {
    expect(await orderCodeFor('a')).toBe(await orderCodeFor('a'));
    expect(await orderCodeFor('a')).not.toBe(await orderCodeFor('b'));
  });
  it('always meets Stripe\'s suffix rules and the 22-character limit', async () => {
    for (let i = 0; i < 500; i += 1) {
      const code = await randomOrderCode();
      expect(isValidOrderCode(code)).toBe(true);
      expect(code).toHaveLength(ORDER_CODE_LENGTH);
      expect(`HIGGLEHAVN* ${code}`.length).toBeLessThanOrEqual(22);
      expect(code).toMatch(/[A-Z]/);
      expect(code).not.toMatch(/[<>\\'"*0O1IL]/);
    }
  });
  it('rejects a malformed code', () => {
    expect(isValidOrderCode('abc')).toBe(false);
    expect(isValidOrderCode('12345678')).toBe(false);
    expect(isValidOrderCode(null)).toBe(false);
  });
});
