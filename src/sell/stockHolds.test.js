import { beforeEach, describe, expect, it } from 'vitest';
import { forgetStockHolds, heldForBank, refreshStockHolds, stockHintText, stockLineText, stockWithHolds } from './stockHolds.js';

// #5142: what a seller's card says about stock held for bank payments on their way (src/sell/productCard.js draws it).
describe('the seller\'s stock line', () => {
  it('reads as it always has when nothing is held', () => {
    expect(stockLineText(null)).toBe('No limit on stock');
    expect(stockLineText(undefined)).toBe('No limit on stock');
    expect(stockLineText(0)).toBe('Sold out');
    expect(stockLineText(4)).toBe('4 in stock');
    expect(stockLineText(4, 0)).toBe('4 in stock');
  });

  it('says what is held, and never calls held stock sold', () => {
    expect(stockLineText(4, 1)).toBe('4 in stock. 1 more is held for a bank payment on its way.');
    expect(stockLineText(4, 3)).toBe('4 in stock. 3 more are held for a bank payment on its way.');
    expect(stockLineText(0, 1)).toBe('None in stock. 1 is held for a bank payment on its way.');
    expect(stockLineText(0, 2)).toBe('None in stock. 2 are held for a bank payment on its way.');
    expect(stockLineText(0, 1)).not.toMatch(/sold/i);
  });

  it('says nothing of holds for a product with no limit', () => {
    expect(stockLineText(null, 2)).toBe('No limit on stock');
  });
});

describe('the hint under the stock field', () => {
  it('is the plain hint when nothing is held', () => {
    expect(stockHintText(4)).toBe('Leave it blank for no limit.');
    expect(stockHintText(null, 2)).toBe('Leave it blank for no limit.');
  });
  it('says the held units are not in the number and what becomes of them', () => {
    expect(stockHintText(4, 1)).toBe('Leave it blank for no limit. 1 held for a bank payment is not counted in this number. It comes back if the payment does not arrive.');
    expect(stockHintText(0, 2)).toBe('Leave it blank for no limit. 2 held for bank payments are not counted in this number. They come back if the payment does not arrive.');
  });
});

describe('the stock drawn beside what is held (#5542)', () => {
  beforeEach(() => forgetStockHolds());

  it('takes the server\'s stock for a held product, not the page\'s older one, so a unit is not counted twice', async () => {
    // The page loaded when the stock was 5; a bank payment then held one unit, taking the stored stock to 4.
    await refreshStockHolds({ fetchHolds: async () => ({ shown: true, holds: [{ templateId: 't1', quantity: 1, stockQuantity: 4 }] }), now: 0 });
    expect(stockWithHolds('t1', 5)).toBe(4);
    expect(stockLineText(stockWithHolds('t1', 5), heldForBank('t1'))).toBe('4 in stock. 1 more is held for a bank payment on its way.');
  });

  it('keeps the page\'s stock for a product nothing is held for, or when the server sent none', async () => {
    await refreshStockHolds({ fetchHolds: async () => ({ shown: true, holds: [{ templateId: 't1', quantity: 1 }] }), now: 0 });
    expect(stockWithHolds('t1', 5)).toBe(5);
    expect(stockWithHolds('t2', 3)).toBe(3);
  });
});

describe('asking what is held', () => {
  beforeEach(() => forgetStockHolds());

  it('keeps the server\'s counts, and does not ask again while they are fresh', async () => {
    let asked = 0;
    const fetchHolds = async () => { asked += 1; return { shown: true, holds: [{ templateId: 't1', quantity: 2 }] }; };
    expect(await refreshStockHolds({ fetchHolds, now: 1000 })).toBe(true);
    expect(heldForBank('t1')).toBe(2);
    expect(heldForBank('t2')).toBe(0);
    expect(await refreshStockHolds({ fetchHolds, now: 20_000 })).toBe(false);
    expect(asked).toBe(1);
  });

  it('asks again once they are old, and forgets a hold that has gone', async () => {
    const answers = [{ shown: true, holds: [{ templateId: 't1', quantity: 1 }] }, { shown: true, holds: [] }];
    const fetchHolds = async () => answers.shift();
    await refreshStockHolds({ fetchHolds, now: 0 });
    expect(heldForBank('t1')).toBe(1);
    expect(await refreshStockHolds({ fetchHolds, now: 31_000 })).toBe(true);
    expect(heldForBank('t1')).toBe(0);
  });

  it('never asks again once the server says nothing is shown', async () => {
    let asked = 0;
    const fetchHolds = async () => { asked += 1; return { shown: false, holds: [] }; };
    await refreshStockHolds({ fetchHolds, now: 0 });
    await refreshStockHolds({ fetchHolds, now: 10_000_000 });
    expect(asked).toBe(1);
    expect(heldForBank('t1')).toBe(0);
  });

  it('says nothing after a failed request, keeps what it knew, and asks again next time', async () => {
    await refreshStockHolds({ fetchHolds: async () => ({ shown: true, holds: [{ templateId: 't1', quantity: 1 }] }), now: 0 });
    let asked = 0;
    const failing = async () => { asked += 1; throw new Error('offline'); };
    expect(await refreshStockHolds({ fetchHolds: failing, now: 40_000 })).toBe(false);
    expect(heldForBank('t1')).toBe(1);
    expect(await refreshStockHolds({ fetchHolds: failing, now: 41_000 })).toBe(false);
    expect(asked).toBe(2);
  });

  it('asks once when two cards open at the same moment', async () => {
    let asked = 0;
    const fetchHolds = async () => { asked += 1; return { shown: true, holds: [] }; };
    await Promise.all([refreshStockHolds({ fetchHolds, now: 0 }), refreshStockHolds({ fetchHolds, now: 0 })]);
    expect(asked).toBe(1);
  });
});
