// #4812 (slice 3a): computePurchaseAmounts adds a zone's shipping cost apart from the goods, only when asked and enabled.
import { describe, expect, it } from 'vitest';
import { computePurchaseAmounts } from './lib/purchase-creation.js';

const template = (metadata) => ({ price_cents: 2000, metadata_json: JSON.stringify(metadata) });
const withCosts = template({ shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500, ca: 1250 } });

describe('computePurchaseAmounts shipping (#4812)', () => {
  it('changes nothing when no destination is passed or the switch is off', () => {
    const plain = computePurchaseAmounts(withCosts, { quantity: 2 }, 'b');
    expect(plain).toMatchObject({ totalCents: 4000, shippingCents: 0, chargeCents: 4000 });
    expect(computePurchaseAmounts(withCosts, { quantity: 2 }, 'b', { enabled: false, destinationCountry: 'US' }).chargeCents).toBe(4000);
  });
  it('adds the destination zone\'s cost apart from the goods when enabled, and leaves the commission on the goods alone', () => {
    const off = computePurchaseAmounts(withCosts, { quantity: 2 }, 'b');
    const us = computePurchaseAmounts(withCosts, { quantity: 2 }, 'b', { enabled: true, destinationCountry: 'US' });
    expect(us).toMatchObject({ totalCents: 4000, shippingCents: 1000, chargeCents: 5000 }); // 500 for each of 2 items
    expect(us.commissionCents).toBe(off.commissionCents);
    expect(us.builderShareCents).toBe(off.builderShareCents);
    expect(us.platformShareCents).toBe(off.platformShareCents);
    expect(computePurchaseAmounts(withCosts, { quantity: 1 }, 'b', { enabled: true, destinationCountry: 'ca' }).chargeCents).toBe(3250);
    expect(computePurchaseAmounts(withCosts, { quantity: 3 }, 'b', { enabled: true, destinationCountry: 'ca' }).shippingCents).toBe(3750);
  });
  it('is zero for a zone with no cost or an unknown country', () => {
    expect(computePurchaseAmounts(template({ shippingZones: ['us', 'gb'], shippingZoneCosts: { us: 500 } }), {}, 'b', { enabled: true, destinationCountry: 'GB' }).shippingCents).toBe(0);
    expect(computePurchaseAmounts(withCosts, {}, 'b', { enabled: true, destinationCountry: 'ZZ' }).shippingCents).toBe(0);
  });
});
