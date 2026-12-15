// #4985: the seller's "what a buyer pays" sentence.
import { describe, expect, it } from 'vitest';
import { buyerPaysSentence, buyerPaysSentenceForTyped, shippingAmountsCents } from './buyerPays.js';

describe('buyerPaysSentence', () => {
  it('says nothing for a product with no stored shipping amount', () => {
    expect(buyerPaysSentence({}, 15900)).toBe('');
    expect(buyerPaysSentence({ shippingZones: ['us'] }, 15900)).toBe('');
    expect(buyerPaysSentence(undefined, 15900)).toBe('');
  });
  it('says nothing when the price is not set or every amount is zero', () => {
    expect(buyerPaysSentence({ shippingZoneCosts: { us: 1000 } }, null)).toBe('');
    expect(buyerPaysSentence({ shippingZoneCosts: { us: 0 } }, 15900)).toBe('');
  });
  it('adds one amount to the price', () => {
    expect(buyerPaysSentence({ shippingZones: ['us'], shippingZoneCosts: { us: 1000 } }, 15900)).toBe('Buyers pay $159.00 plus $10.00 shipping.');
  });
  it('gives a range when zones differ, counting a shipped zone with no amount as zero', () => {
    expect(buyerPaysSentence({ shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 1000 } }, 15900))
      .toBe('Buyers pay $159.00 plus shipping, $0.00 to $10.00 depending on where it goes.');
  });
  it('gives a range across United States regions, a region left empty costing the zone amount', () => {
    const metadata = { shippingZones: ['us'], shippingZoneCosts: { us: 1000 }, shippingUsRegionCosts: { west: 1200, east: 800 } };
    expect(shippingAmountsCents(metadata)).toEqual([800, 1000, 1000, 1200]);
    expect(buyerPaysSentence(metadata, 15900)).toBe('Buyers pay $159.00 plus shipping, $8.00 to $12.00 depending on where it goes.');
  });
  it('ignores a zone the product does not ship to', () => {
    expect(buyerPaysSentence({ shippingZones: ['us'], shippingZoneCosts: { us: 500, eu: 1800 } }, 1000)).toBe('Buyers pay $10.00 plus $5.00 shipping.');
  });
});

describe('buyerPaysSentenceForTyped (#5264)', () => {
  const metadata = { shippingZoneCosts: { us: 1400 } };
  it('says the same sentence as the saved price does, as the seller types', () => {
    expect(buyerPaysSentenceForTyped(metadata, '$19.99')).toBe(buyerPaysSentence(metadata, 1999));
    expect(buyerPaysSentenceForTyped(metadata, '20')).toBe(buyerPaysSentence(metadata, 2000));
    expect(buyerPaysSentenceForTyped(metadata, ' 1,250.50 ')).toBe(buyerPaysSentence(metadata, 125050));
  });
  it('says nothing for text that is not an amount yet, or a fraction of a cent', () => {
    for (const typed of ['', '  ', '$', 'abc', '12.345', '-5', '1.2.3', null, undefined]) expect(buyerPaysSentenceForTyped(metadata, typed)).toBe('');
  });
  it('says nothing for a product with no shipping amount', () => {
    expect(buyerPaysSentenceForTyped({}, '10')).toBe('');
  });
});
