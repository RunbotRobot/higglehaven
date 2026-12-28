import { describe, it, expect, vi } from 'vitest';

vi.mock('../main.js', () => ({ formatHiggles: (cents) => `$${(cents / 100).toFixed(2)}` }));
vi.mock('../api.js', () => ({ fetchMyHigglesHistory: vi.fn() }));
const { historyLineText, historyWhat } = await import('./higglesHistory.js');

const day = (iso) => new Date(iso).toLocaleDateString();

// #5912: the lines of Settings > Build > Higgles and auctions > Balance history.
describe('balance history lines (#5912)', () => {
  it('say what changed, the signed amount, the balance after and the day', () => {
    expect(historyLineText({ kind: 'sale', productName: 'Oak Bookshelf', deltaUnits: 5000000, balanceAfterCents: 105, createdAt: '2026-12-28T10:00:00.000Z' }))
      .toBe(`Sale of Oak Bookshelf: +$0.05 · balance $1.05 · ${day('2026-12-28T10:00:00.000Z')}`);
    expect(historyLineText({ kind: 'redemption', deltaUnits: -100000000, balanceAfterCents: 5, createdAt: '2026-12-28T10:00:00.000Z' }))
      .toBe(`Cashed out: -$1.00 · balance $0.05 · ${day('2026-12-28T10:00:00.000Z')}`);
  });
  it('shows a change under a cent as it is, not as $0.00', () => {
    expect(historyLineText({ kind: 'sale', productName: 'Paper Clip', deltaUnits: 500000, balanceAfterCents: 0, createdAt: '2026-12-28T10:00:00.000Z' })).toContain(': +$0.005 ·');
  });
  it('reads a change no site has named, and a kind this build does not know, as a plain balance change', () => {
    expect(historyWhat({ kind: null })).toBe('Balance change');
    expect(historyWhat({ kind: 'something_later' })).toBe('Balance change');
    expect(historyWhat({ kind: 'sale', productName: null })).toBe('Sale of a product');
  });
  it('names every kind the server can write', async () => {
    const { LEDGER_KINDS } = await import('../../worker/lib/higgles-ledger.js');
    for (const kind of LEDGER_KINDS) expect(historyWhat({ kind, productName: 'X' })).not.toBe('Balance change');
  });
});
