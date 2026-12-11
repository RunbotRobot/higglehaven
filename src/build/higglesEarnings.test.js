import { describe, it, expect, vi } from 'vitest';

vi.mock('../main.js', () => ({ formatHiggles: (cents) => `$${(cents / 100).toFixed(2)}` }));
vi.mock('../api.js', () => ({ fetchMyHigglesEarnings: vi.fn() }));
const { earningLineText, holdLineText } = await import('./higglesEarnings.js');

const day = (iso) => new Date(iso).toLocaleDateString();

// #4709: the lines of Settings > Build > Higgles and auctions > Where your higgles came from. The list itself is walked
// in e2e/settings-higgles-earnings.test.mjs.
describe('lines (#4709)', () => {
  it('say what happened, the amount and the day', () => {
    expect(earningLineText({ source: 'sale', productName: 'Oak Bookshelf', amountCents: 5, createdAt: '2026-11-01T10:00:00.000Z' }))
      .toBe(`Sale of Oak Bookshelf: $0.05 · ${day('2026-11-01T10:00:00.000Z')}`);
    expect(earningLineText({ source: 'sale', productName: null, amountCents: 5, createdAt: '2026-11-01T10:00:00.000Z' })).toContain('Sale of a product');
    expect(earningLineText({ source: 'auction', amountCents: 250, createdAt: '2026-11-01T10:00:00.000Z' })).toContain('An auction you ran paid out');
    expect(earningLineText({ source: 'grant', amountCents: 100, createdAt: '2026-11-01T10:00:00.000Z' })).toContain('Added by higglehaven');
    expect(earningLineText({ source: 'other', amountCents: 1, createdAt: '2026-11-01T10:00:00.000Z' })).toContain('Earned');
    // #5248: a small sale's earning shows the part under a cent; whole cents read as before.
    expect(earningLineText({ source: 'sale', productName: 'Paper Clip', amountCents: 0, amountUnits: 500000, createdAt: '2026-12-11T10:00:00.000Z' })).toContain('Sale of Paper Clip: $0.005 ·');
    expect(earningLineText({ source: 'sale', productName: 'Desk', amountCents: 7, amountUnits: 500000, createdAt: '2026-12-11T10:00:00.000Z' })).toContain(': $0.075 ·');
    expect(earningLineText({ source: 'sale', productName: 'Desk', amountCents: 24, createdAt: '2026-12-11T10:00:00.000Z' })).toContain(': $0.24 ·');
  });
  it('say when a held commission becomes available', () => {
    expect(holdLineText({ amountCents: 30, productName: 'Oak Bookshelf', releaseAt: '2026-12-10T00:00:00.000Z' }))
      .toBe(`$0.30 from Oak Bookshelf · becomes available ${day('2026-12-10T00:00:00.000Z')}`);
  });
  it('name no product when the order has none', () => {
    expect(holdLineText({ amountCents: 30, productName: null, releaseAt: '2026-12-10T00:00:00.000Z' })).toMatch(/^\$0\.30 · becomes available/);
  });
});
