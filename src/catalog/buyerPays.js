// #4985 (part of #4603, shipping 6/8): the seller's own view of what a buyer pays. The product shows the price and, elsewhere, the shipping
// fields, so a seller had to add them up in their head and could not tell that the amount varies by region. This builds one plain
// sentence for Sell only. It does not touch the shopper's card: how an amount shows in the price a shopper sees is the owner's call.
// Nothing is said while the shipping-cost switch is off (the caller's check) or when the product has no stored amount above zero.
import { shippingZonesOf, US_SHIPPING_REGIONS } from '../../shared/shipping-zones.js';

const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;
const isAmount = (cents) => Number.isInteger(cents) && cents >= 0;

// Every first-item amount a buyer could be charged: each zone the product ships to, and inside the United States each region
// (a region left empty costs the zone's amount).
export function shippingAmountsCents(metadata) {
  const costs = metadata?.shippingZoneCosts || {};
  const regional = metadata?.shippingUsRegionCosts || {};
  const amounts = [];
  for (const zone of shippingZonesOf(metadata)) {
    const zoneCents = isAmount(costs[zone]) ? costs[zone] : 0;
    if (zone === 'us' && Object.keys(regional).length > 0) {
      for (const region of US_SHIPPING_REGIONS) amounts.push(isAmount(regional[region.id]) ? regional[region.id] : zoneCents);
    } else {
      amounts.push(zoneCents);
    }
  }
  return amounts;
}

// The sentence, or '' when there is nothing to say. `priceCents` is the product's own price.
export function buyerPaysSentence(metadata, priceCents) {
  if (!isAmount(priceCents)) return '';
  const stored = Object.keys(metadata?.shippingZoneCosts || {}).length + Object.keys(metadata?.shippingUsRegionCosts || {}).length;
  if (stored === 0) return '';
  const amounts = shippingAmountsCents(metadata);
  if (amounts.length === 0) return '';
  const lowest = Math.min(...amounts);
  const highest = Math.max(...amounts);
  if (highest === 0) return '';
  if (lowest === highest) return `Buyers pay ${dollars(priceCents)} plus ${dollars(lowest)} shipping.`;
  return `Buyers pay ${dollars(priceCents)} plus shipping, ${dollars(lowest)} to ${dollars(highest)} depending on where it goes.`;
}

// #5264: the same sentence while the seller is still typing the price in Edit price. `typed` is the field's text; nothing is said until
// it reads as an amount (a blank, a stray character or a fraction of a cent says nothing rather than a wrong figure).
export function buyerPaysSentenceForTyped(metadata, typed) {
  const cleaned = String(typed ?? '').trim().replace(/[$,]/g, '');
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) return '';
  return buyerPaysSentence(metadata, Math.round(Number(cleaned) * 100));
}
