// #4812 / #4603: computePurchaseAmounts adds a zone's shipping cost INTO the order's total (one price), only when asked and enabled.
// The owner's answer (2026-11-30): shipping is included in the price, and higglehaven's 2% and the builder's share are taken on the
// full amount charged, shipping included.
import { describe, expect, it } from 'vitest';
import { computePurchaseAmounts } from './lib/purchase-creation.js';

const template = (metadata) => ({ price_cents: 2000, metadata_json: JSON.stringify(metadata) });
const withCosts = template({ shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500, ca: 1250 } });

describe('computePurchaseAmounts shipping (#4812, #4603)', () => {
  it('changes nothing when no destination is passed or the switch is off', () => {
    const plain = computePurchaseAmounts(withCosts, { quantity: 2 }, 'b');
    expect(plain).toMatchObject({ totalCents: 4000, shippingCents: 0, chargeCents: 4000 });
    expect(computePurchaseAmounts(withCosts, { quantity: 2 }, 'b', { enabled: false, destinationCountry: 'US' }).chargeCents).toBe(4000);
  });

  // #4951: a basket line's share (`fixedCents`) is honoured only with the switch on, so a caller cannot charge shipping while it is off.
  it('a given share (fixedCents) charges nothing with the switch off, and is the shipping with it on', () => {
    expect(computePurchaseAmounts(withCosts, { quantity: 1 }, 'b', { fixedCents: 700 })).toMatchObject({ totalCents: 2000, shippingCents: 0 });
    expect(computePurchaseAmounts(withCosts, { quantity: 1 }, 'b', { fixedCents: 700, enabled: false })).toMatchObject({ totalCents: 2000, shippingCents: 0 });
    expect(computePurchaseAmounts(withCosts, { quantity: 1 }, 'b', { fixedCents: 700, enabled: true })).toMatchObject({ totalCents: 2700, shippingCents: 700 });
  });

  // The worked examples: price $20.00, 2 items, shipping $5.00 each to the US = $10.00. One price, $50.00.
  it('worked example: $20 x 2 + $5 shipping each = one $50 price, 2% on all of it, split 50/50', () => {
    const us = computePurchaseAmounts(withCosts, { quantity: 2 }, 'b', { enabled: true, destinationCountry: 'US' });
    expect(us).toMatchObject({
      totalCents: 5000, // 4000 goods + 1000 shipping, the one price
      shippingCents: 1000, // the part of it that was shipping
      chargeCents: 5000, // what the card is charged
      commissionCents: 100, // 2% of 5000 (on the goods alone it was 80)
      builderShareCents: 50, // half the commission (the floor, 0.5% of 5000 = 25, is lower)
      platformShareCents: 50,
    });
    // what the seller keeps = total - commission
    expect(us.totalCents - us.commissionCents).toBe(4900);
  });
  it('worked example: Canada, 1 item, $20 + $12.50 = $32.50; 2% = $0.65', () => {
    const ca = computePurchaseAmounts(withCosts, { quantity: 1 }, 'b', { enabled: true, destinationCountry: 'ca' });
    expect(ca).toMatchObject({ totalCents: 3250, shippingCents: 1250, chargeCents: 3250, commissionCents: 65, builderShareCents: 32, builderShareUnits: 32_500_000, platformShareCents: 33 }); // #5248: 32.5 cents exactly, not 33 rounded up
  });
  it('a cheap item cannot dodge the 2% by putting its price in the shipping', () => {
    const sneaky = computePurchaseAmounts({ price_cents: 1, metadata_json: JSON.stringify({ shippingZones: ['us'], shippingZoneCosts: { us: 9999 } }) }, {}, 'b', { enabled: true, destinationCountry: 'US' });
    expect(sneaky.totalCents).toBe(10000);
    expect(sneaky.commissionCents).toBe(200);
  });
  it('scales with quantity and is zero for a zone with no cost or an unknown country', () => {
    expect(computePurchaseAmounts(withCosts, { quantity: 3 }, 'b', { enabled: true, destinationCountry: 'ca' }).shippingCents).toBe(3750);
    expect(computePurchaseAmounts(template({ shippingZones: ['us', 'gb'], shippingZoneCosts: { us: 500 } }), {}, 'b', { enabled: true, destinationCountry: 'GB' }).shippingCents).toBe(0);
    expect(computePurchaseAmounts(withCosts, {}, 'b', { enabled: true, destinationCountry: 'ZZ' }).shippingCents).toBe(0);
  });

  // #4603: the seller's optional lower amount for each item after the first.
  it('each additional product costs the seller\'s lower amount when one is set: $5 first, $2 each after, 3 items = $9', () => {
    const lower = template({ shippingZones: ['us'], shippingZoneCosts: { us: 500 }, shippingZoneAdditionalCosts: { us: 200 } });
    const three = computePurchaseAmounts(lower, { quantity: 3 }, 'b', { enabled: true, destinationCountry: 'US' });
    expect(three).toMatchObject({ shippingCents: 900, totalCents: 6900, chargeCents: 6900, commissionCents: 138 }); // 3 x 2000 + 900; 2% of 6900
    expect(computePurchaseAmounts(lower, { quantity: 1 }, 'b', { enabled: true, destinationCountry: 'US' }).shippingCents).toBe(500);
  });
  it('with no additional amount every item costs the zone amount, and an amount for another zone is ignored', () => {
    const other = template({ shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500, ca: 1250 }, shippingZoneAdditionalCosts: { ca: 300 } });
    expect(computePurchaseAmounts(other, { quantity: 3 }, 'b', { enabled: true, destinationCountry: 'US' }).shippingCents).toBe(1500);
    expect(computePurchaseAmounts(other, { quantity: 3 }, 'b', { enabled: true, destinationCountry: 'CA' }).shippingCents).toBe(1250 + 300 * 2);
  });
  it('an additional amount of zero makes every item after the first ship free; the switch off still charges nothing', () => {
    const free = template({ shippingZones: ['us'], shippingZoneCosts: { us: 500 }, shippingZoneAdditionalCosts: { us: 0 } });
    expect(computePurchaseAmounts(free, { quantity: 4 }, 'b', { enabled: true, destinationCountry: 'US' }).shippingCents).toBe(500);
    expect(computePurchaseAmounts(free, { quantity: 4 }, 'b', { enabled: false, destinationCountry: 'US' }).shippingCents).toBe(0);
  });
  it('a card purchase and a one-line basket price the same shipping', async () => {
    const { shippingAmountsFor, combinedShippingCents } = await import('./lib/basket-quote.js');
    const lower = template({ shippingZones: ['us'], shippingZoneCosts: { us: 500 }, shippingZoneAdditionalCosts: { us: 200 } });
    for (const quantity of [1, 2, 5]) {
      const card = computePurchaseAmounts(lower, { quantity }, 'b', { enabled: true, destinationCountry: 'US' }).shippingCents;
      const amounts = shippingAmountsFor(lower, 'US', true);
      expect(combinedShippingCents([{ quantity, ...amounts }])).toBe(card);
    }
    expect(shippingAmountsFor(lower, 'US', false)).toEqual({ firstCents: 0, additionalCents: null });
  });

  // #4603 (slice 4): worked example with a regional amount. $20 x 2, the zone amount $5 an item, West set to $9 an item with $3 each additional.
  it('worked example: a seller who opted into regions is charged by the destination ZIP; one who did not is charged the zone amount', () => {
    const regional = template({ shippingZones: ['us'], shippingZoneCosts: { us: 500 }, shippingUsRegionCosts: { west: 900 }, shippingUsRegionAdditionalCosts: { west: 300 } });
    const west = computePurchaseAmounts(regional, { quantity: 2 }, 'b', { enabled: true, destinationCountry: 'US', destinationPostalCode: '97201' });
    // shipping = 9.00 for the first + 3.00 for the second = 12.00; one price 52.00; 2% = 1.04; builder 0.52, higglehaven 0.52; seller keeps 50.96
    expect(west).toMatchObject({ shippingCents: 1200, totalCents: 5200, commissionCents: 104, builderShareCents: 52, platformShareCents: 52 });
    expect(west.totalCents - west.commissionCents).toBe(5096);
    const midwest = computePurchaseAmounts(regional, { quantity: 2 }, 'b', { enabled: true, destinationCountry: 'US', destinationPostalCode: '60601' });
    expect(midwest).toMatchObject({ shippingCents: 1000, totalCents: 5000 }); // no Midwest entry: the zone's $5 an item
    const noZip = computePurchaseAmounts(regional, { quantity: 2 }, 'b', { enabled: true, destinationCountry: 'US' });
    expect(noZip.shippingCents).toBe(1000);
    const plain = computePurchaseAmounts(withCosts, { quantity: 2 }, 'b', { enabled: true, destinationCountry: 'US', destinationPostalCode: '97201' });
    expect(plain.shippingCents).toBe(1000); // a seller who did not opt in is unchanged
  });
});
