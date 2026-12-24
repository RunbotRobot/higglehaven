import { describe, expect, it } from 'vitest';
import {
  orderThreadTitle, orderThreadWith, orderThreadLines, orderThreadEmptyLine, orderThreadClosedLine, orderThreadGoneLine,
  canWriteToThread, messageButtonText, orderOffersMessages,
} from './orderThreadText.js';

describe('order thread words (#5602)', () => {
  it('names the product and the other side from the reader\'s point of view', () => {
    expect(orderThreadTitle({ productName: 'Oak Bookshelf' })).toBe('Messages: Oak Bookshelf');
    expect(orderThreadTitle({})).toBe('Messages about this order');
    expect(orderThreadWith({ otherPartyName: 'Mossy' })).toBe('With Mossy');
    expect(orderThreadWith({ role: 'seller' })).toBe('With the buyer');
    expect(orderThreadWith({ role: 'buyer' })).toBe('With the seller');
    expect(orderThreadLines({ lineCount: 3 })).toBe('3 products in this order');
    expect(orderThreadLines({ lineCount: 1 })).toBe('');
  });

  it('says why there is nothing to write, with the date the server gave', () => {
    expect(orderThreadClosedLine({ closed: true, closesAt: '2026-12-01T00:00:00Z' })).toMatch(/^Messages for this order closed on .+ What was said stays here to read\.$/);
    expect(orderThreadClosedLine({ closed: true })).toBe('Messages for this order are closed. What was said stays here to read.');
    expect(orderThreadClosedLine({ closed: false, closesAt: '2027-02-01T00:00:00Z' })).toBe('');
    expect(orderThreadGoneLine({ otherPartyGone: true })).toMatch(/has left higglehaven/);
    expect(orderThreadGoneLine({})).toBe('');
    expect(orderThreadEmptyLine({ role: 'seller' })).toMatch(/buyer/);
    expect(orderThreadEmptyLine({ role: 'buyer' })).toMatch(/seller/);
    expect(orderThreadEmptyLine({ closed: true })).toBe('No messages were sent about this order.');
  });

  it('writes only to an open thread whose other person is still here', () => {
    expect(canWriteToThread({ closed: false, otherPartyGone: false })).toBe(true);
    expect(canWriteToThread({ closed: true })).toBe(false);
    expect(canWriteToThread({ otherPartyGone: true })).toBe(false);
    expect(canWriteToThread(null)).toBe(false);
  });

  it('offers a thread only for an order that moved money, and not a test order', () => {
    expect(messageButtonText('seller')).toBe('Message the buyer');
    expect(messageButtonText('buyer')).toBe('Message the seller');
    expect(orderOffersMessages({ totalCents: 500 })).toBe(true);
    expect(orderOffersMessages({ totalCents: 0 })).toBe(false);
    expect(orderOffersMessages({ totalCents: 500, testPurchase: true }, (p) => p.testPurchase === true)).toBe(false);
    expect(orderOffersMessages(null)).toBe(false);
  });
});
