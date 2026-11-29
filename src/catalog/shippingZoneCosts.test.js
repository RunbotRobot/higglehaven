// #4812: a cost per shipping zone, stored in metadata and read by destination country.
import { describe, expect, it } from 'vitest';
import { shippingCostCents, shippingZoneCostsProblem } from '../../shared/shipping-zones.js';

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
