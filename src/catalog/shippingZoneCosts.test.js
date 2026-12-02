// #4812: a cost per shipping zone, stored in metadata and read by destination country.
import { describe, expect, it } from 'vitest';
import {
  shippingCostCents, shippingZoneCostsProblem, shippingZoneAdditionalCostsProblem, shippingAdditionalCostCents, shippingCostCentsForQuantity,
} from '../../shared/shipping-zones.js';

describe('shippingZoneCostsProblem', () => {
  const meta = { shippingZones: ['us', 'ca'] };
  it('accepts whole-cent costs for zones the product ships to', () => {
    expect(shippingZoneCostsProblem({ us: 0, ca: 1250 }, meta)).toBeNull();
  });
  it('refuses unknown zones, zones not shipped to, fractions, negatives and non-objects', () => {
    expect(shippingZoneCostsProblem({ xx: 100 }, meta)).toMatch(/may only hold/);
    expect(shippingZoneCostsProblem({ gb: 100 }, meta)).toMatch(/does not ship to: gb/);
    expect(shippingZoneCostsProblem({ us: 1.5 }, meta)).toMatch(/whole number of cents/);
    expect(shippingZoneCostsProblem({ us: -1 }, meta)).toMatch(/whole number of cents/);
    expect(shippingZoneCostsProblem([], meta)).toMatch(/must be an object/);
  });
});

describe('shippingCostCents', () => {
  const meta = { shippingZones: ['us', 'eu'], shippingZoneCosts: { us: 500, eu: 1800 } };
  it('reads the cost of the destination country\'s zone', () => {
    expect(shippingCostCents(meta, 'US')).toBe(500);
    expect(shippingCostCents(meta, 'de')).toBe(1800);
  });
  it('is zero with no cost set, an unknown country or no metadata', () => {
    expect(shippingCostCents({ shippingZones: ['us'] }, 'US')).toBe(0);
    expect(shippingCostCents(meta, 'ZZ')).toBe(0);
    expect(shippingCostCents(undefined, 'US')).toBe(0);
  });
});

describe('the each-additional-item amount (#4603)', () => {
  const meta = { shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500, ca: 1250 }, shippingZoneAdditionalCosts: { us: 200 } };
  it('accepts whole-cent amounts not more than the zone\'s own amount, for zones the product ships to', () => {
    expect(shippingZoneAdditionalCostsProblem({ us: 200, ca: 0 }, meta)).toBeNull();
    expect(shippingZoneAdditionalCostsProblem({ us: 500 }, meta)).toBeNull();
  });
  it('refuses more than the zone amount, a zone with no amount, unknown or unshipped zones, fractions and non-objects', () => {
    expect(shippingZoneAdditionalCostsProblem({ us: 501 }, meta)).toMatch(/must not be more than/);
    expect(shippingZoneAdditionalCostsProblem({ us: 1 }, { shippingZones: ['us'] })).toMatch(/must not be more than/);
    expect(shippingZoneAdditionalCostsProblem({ xx: 1 }, meta)).toMatch(/may only hold/);
    expect(shippingZoneAdditionalCostsProblem({ gb: 0 }, meta)).toMatch(/does not ship to: gb/);
    expect(shippingZoneAdditionalCostsProblem({ us: 1.5 }, meta)).toMatch(/whole number of cents/);
    expect(shippingZoneAdditionalCostsProblem([], meta)).toMatch(/must be an object/);
  });
  it('reads null when none is set, and prices a quantity as first plus each additional', () => {
    expect(shippingAdditionalCostCents(meta, 'US')).toBe(200);
    expect(shippingAdditionalCostCents(meta, 'CA')).toBeNull();
    expect(shippingAdditionalCostCents(meta, 'ZZ')).toBeNull();
    expect(shippingCostCentsForQuantity(meta, 'US', 3)).toBe(500 + 200 * 2);
    expect(shippingCostCentsForQuantity(meta, 'CA', 3)).toBe(1250 * 3);
    expect(shippingCostCentsForQuantity(meta, 'US', 0)).toBe(0);
    // The zone amount was lowered after the additional one was stored: the stale figure reads as the zone amount, never more.
    const stale = { shippingZones: ['us'], shippingZoneCosts: { us: 100 }, shippingZoneAdditionalCosts: { us: 400 } };
    expect(shippingAdditionalCostCents(stale, 'US')).toBe(100);
    expect(shippingCostCentsForQuantity(stale, 'US', 3)).toBe(300);
  });
});
