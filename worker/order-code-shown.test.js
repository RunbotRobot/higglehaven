// #5187 (leaf 3): the order's code is on every purchase a person reads (null for an order made before it existed), and the
// two screens that list orders print it as plain selectable text under the label "Order".
import { describe, expect, it } from 'vitest';
import { purchaseFromRow } from './lib/purchase-creation.js';
import purchasesSource from '../src/account/myPurchases.js?raw';
import saleRowSource from '../src/sell/saleRow.js?raw';

describe('the order code on a purchase', () => {
  it('comes through purchaseFromRow, null when the order has none', () => {
    expect(purchaseFromRow({ purchase_id: 'p1', order_code: 'K7M2Q9XA' }).orderCode).toBe('K7M2Q9XA');
    expect(purchaseFromRow({ purchase_id: 'p2', order_code: null }).orderCode).toBeNull();
    expect(purchaseFromRow({ purchase_id: 'p3' }).orderCode).toBeNull();
  });
  it('is printed by My purchases and the seller\'s Orders row, only when there is one', () => {
    for (const source of [purchasesSource, saleRowSource]) {
      expect(source).toContain('if (purchase.orderCode)');
      expect(source).toContain('`Order ${purchase.orderCode}`');
    }
  });
});

// #5187: the receipt email names the order's code, and says nothing about one when there is none.
import { basketReceiptMessage } from './lib/email-layout.js';
describe('the order code on the receipt email', () => {
  const sections = [{ sellerName: 'Shop', lines: [{ name: 'Chair', quantity: 1, totalCents: 500 }] }];
  it('is printed when the order has one', () => {
    expect(basketReceiptMessage(sections, 500, 'K7M2Q9XA').text).toContain('Order K7M2Q9XA');
  });
  it('is left out when it does not', () => {
    expect(basketReceiptMessage(sections, 500).text).not.toContain('Order ');
  });
});
