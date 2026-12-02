// #4603 (slice 4): the United States stays one zone by default; a seller may opt into four regional amounts, read by ZIP.
import { describe, expect, it } from 'vitest';
import {
  usShippingRegionOfPostalCode, shippingCostCents, shippingAdditionalCostCents, shippingCostCentsForQuantity, shippingUsRegionCostsProblem,
} from '../../shared/shipping-zones.js';

describe('usShippingRegionOfPostalCode', () => {
  it('maps a ZIP by its first digit: East 0-2, South 3 and 7, Midwest 4-6, West 8-9', () => {
    const table = { '02108': 'east', '10001': 'east', '20001': 'east', '30301': 'south', '77001': 'south', '48201': 'midwest', '60601': 'midwest', '55401': 'midwest', '80202': 'west', '97201': 'west', '99501': 'west' };
    for (const [zip, region] of Object.entries(table)) expect(usShippingRegionOfPostalCode('US', zip), zip).toBe(region);
    expect(usShippingRegionOfPostalCode('us', ' 97201-1234 ')).toBe('west');
  });
  it('is null outside the United States, or with no readable ZIP', () => {
    expect(usShippingRegionOfPostalCode('CA', 'V6B 1A1')).toBeNull();
    expect(usShippingRegionOfPostalCode('US', '')).toBeNull();
    expect(usShippingRegionOfPostalCode('US', 'abc')).toBeNull();
    expect(usShippingRegionOfPostalCode('US', 972)).toBeNull();
    expect(usShippingRegionOfPostalCode(null, '97201')).toBeNull();
  });
});

describe('regional amounts inside the United States zone', () => {
  const plain = { shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500, ca: 1250 } };
  const regional = { ...plain, shippingUsRegionCosts: { west: 900, east: 0 }, shippingUsRegionAdditionalCosts: { west: 300 } };
  it('changes nothing for a product with no regional amounts, with or without a ZIP', () => {
    expect(shippingCostCents(plain, 'US')).toBe(500);
    expect(shippingCostCents(plain, 'US', '97201')).toBe(500);
  });
  it('uses the region\'s amount where the seller set one (0 is a real "free here"), the zone amount elsewhere, and ignores a ZIP outside the United States', () => {
    expect(shippingCostCents(regional, 'US', '97201')).toBe(900); // West
    expect(shippingCostCents(regional, 'US', '02108')).toBe(0); // East, free
    expect(shippingCostCents(regional, 'US', '60601')).toBe(500); // Midwest: no entry, the zone amount
    expect(shippingCostCents(regional, 'US')).toBe(500); // no ZIP
    expect(shippingCostCents(regional, 'CA', '97201')).toBe(1250);
  });
  it('reads each-additional by region, falling back to the zone\'s when the region has none', () => {
    expect(shippingAdditionalCostCents(regional, 'US', '97201')).toBe(300);
    expect(shippingAdditionalCostCents(regional, 'US', '02108')).toBeNull();
    expect(shippingCostCentsForQuantity(regional, 'US', 3, '97201')).toBe(900 + 300 * 2);
    expect(shippingCostCentsForQuantity(regional, 'US', 3, '60601')).toBe(500 * 3);
    expect(shippingCostCentsForQuantity(regional, 'US', 2, '02108')).toBe(0);
  });
  it('never charges an each-additional amount above its region\'s own amount', () => {
    const stale = { shippingZones: ['us'], shippingUsRegionCosts: { west: 200 }, shippingUsRegionAdditionalCosts: { west: 900 } };
    expect(shippingAdditionalCostCents(stale, 'US', '97201')).toBe(200);
  });
});

describe('shippingUsRegionCostsProblem', () => {
  const meta = { shippingZones: ['us'], shippingZoneCosts: { us: 500 }, shippingUsRegionCosts: { west: 900 } };
  it('accepts known regions in whole cents, on a product that ships to the United States', () => {
    expect(shippingUsRegionCostsProblem({ west: 900, east: 0 }, meta)).toBeNull();
    expect(shippingUsRegionCostsProblem({ west: 300 }, meta, true)).toBeNull();
  });
  it('refuses unknown regions, fractions, negatives, non-objects, and a product that does not ship to the United States', () => {
    expect(shippingUsRegionCostsProblem({ north: 100 }, meta)).toMatch(/may only hold/);
    expect(shippingUsRegionCostsProblem({ west: 1.5 }, meta)).toMatch(/whole number of cents/);
    expect(shippingUsRegionCostsProblem({ west: -1 }, meta)).toMatch(/whole number of cents/);
    expect(shippingUsRegionCostsProblem([], meta)).toMatch(/must be an object/);
    expect(shippingUsRegionCostsProblem({ west: 100 }, { shippingZones: ['ca'] })).toMatch(/ships to the United States/);
  });
  it('refuses an each-additional amount above its region\'s amount (or the zone\'s when the region has none)', () => {
    expect(shippingUsRegionCostsProblem({ west: 901 }, meta, true)).toMatch(/must not be more than/);
    expect(shippingUsRegionCostsProblem({ east: 501 }, meta, true)).toMatch(/must not be more than/);
    expect(shippingUsRegionCostsProblem({ east: 500 }, meta, true)).toBeNull();
  });
});
