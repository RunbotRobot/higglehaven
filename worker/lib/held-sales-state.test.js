import { describe, it, expect } from 'vitest';
import {
  HELD_CAP_CENTS, HELD_CAP_SALES, canHoldAnother, canTransition, transition, reminderDue, holdExpired, heldSalesEnabled,
} from './held-sales-state.js';

describe('held sales rules (#5272)', () => {
  it('is off unless the variable is exactly true', () => {
    expect(heldSalesEnabled({})).toBe(false);
    expect(heldSalesEnabled({ HELD_SALES_ENABLED: '1' })).toBe(false);
    expect(heldSalesEnabled({ HELD_SALES_ENABLED: 'true' })).toBe(true);
  });
  it('held ends in transferred or voided and nothing leaves those', () => {
    expect(canTransition('held', 'transferred')).toBe(true);
    expect(canTransition('held', 'voided')).toBe(true);
    expect(canTransition('transferred', 'voided')).toBe(false);
    expect(canTransition('voided', 'held')).toBe(false);
    expect(() => transition('voided', 'transferred')).toThrow();
  });
  it('caps dollars and sales', () => {
    expect(canHoldAnother({ heldCents: 0, heldCount: 0, shareCents: 100000 })).toBe(true);
    expect(canHoldAnother({ heldCents: 29000, heldCount: 2, shareCents: 1000 })).toBe(true);
    expect(canHoldAnother({ heldCents: 29000, heldCount: 2, shareCents: 1001 })).toBe(false);
    expect(canHoldAnother({ heldCents: 100, heldCount: HELD_CAP_SALES, shareCents: 1 })).toBe(false);
    expect(HELD_CAP_CENTS).toBe(30000);
    expect(canHoldAnother({ heldCents: 'x', heldCount: 0, shareCents: 1 })).toBe(false);
  });
  it('reminds once per threshold', () => {
    expect(reminderDue(0, null)).toBe(0);
    expect(reminderDue(3, 0)).toBe(null);
    expect(reminderDue(8, 0)).toBe(7);
    expect(reminderDue(45, 7)).toBe(30);
    expect(reminderDue(90, 60)).toBe(null);
  });
  it('has no automatic end while the longest hold is empty', () => {
    expect(holdExpired(10000)).toBe(false);
    expect(holdExpired(121, 120)).toBe(true);
    expect(holdExpired(120, 120)).toBe(false);
  });
});
