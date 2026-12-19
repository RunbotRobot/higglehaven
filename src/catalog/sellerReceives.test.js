// #5142: the line under a price field that says what the seller receives. It asks the server (never works a figure out),
// waits for the typing to stop, ignores an answer for a price since changed, and stops asking once told the line is not shown.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { attachSellerReceivesLine, typedPriceCents, forgetSellerReceivesSwitch } from './sellerReceives.js';
import { sellerReceivesLine } from '../../shared/payment-copy.js';

const QUOTE = { shown: true, priceCents: 1000, cardChargeCents: 59, netPriceCents: 941, commissionCents: 28, commissionPercent: 3, receiveCents: 913 };
function field(value = '') {
  const listeners = [];
  return { value, addEventListener: (type, fn) => { if (type === 'input') listeners.push(fn); }, type: () => listeners.forEach((fn) => fn()) };
}
const line = () => ({ textContent: '', hidden: true });
const settle = async () => { await vi.runAllTimersAsync(); await Promise.resolve(); };

beforeEach(() => { vi.useFakeTimers(); forgetSellerReceivesSwitch(); });

describe('typedPriceCents', () => {
  it('reads an amount above zero and nothing else', () => {
    expect(typedPriceCents('10')).toBe(1000);
    expect(typedPriceCents('$1,234.50')).toBe(123450);
    expect(typedPriceCents(' 0.5 ')).toBe(50);
    for (const typed of ['', '0', '0.00', 'abc', '1.234', '-3', '1e3', null]) expect(typedPriceCents(typed), String(typed)).toBeNull();
  });
});

describe('the seller receives line', () => {
  it('says the server\'s figures once the typing stops, and hides again for a price that says nothing', async () => {
    const input = field();
    const el = line();
    const fetchQuote = vi.fn(async () => QUOTE);
    attachSellerReceivesLine(input, el, { fetchQuote });
    input.value = '1'; input.type();
    input.value = '10'; input.type();
    expect(fetchQuote).not.toHaveBeenCalled(); // still typing
    await settle();
    expect(fetchQuote).toHaveBeenCalledTimes(1);
    expect(fetchQuote).toHaveBeenCalledWith(1000);
    expect(el.hidden).toBe(false);
    expect(el.textContent).toBe(sellerReceivesLine(QUOTE));
    input.value = '0'; input.type();
    expect(el.hidden).toBe(true);
    expect(el.textContent).toBe('');
  });

  it('never shows an answer for a price that has changed since it was asked', async () => {
    const input = field('10');
    const el = line();
    let release;
    const fetchQuote = vi.fn(() => new Promise((resolve) => { release = () => resolve(QUOTE); }));
    const refresh = attachSellerReceivesLine(input, el, { fetchQuote });
    refresh();
    await vi.advanceTimersByTimeAsync(400); // asked for $10.00, not yet answered
    input.value = ''; input.type(); // emptied meanwhile
    release();
    await settle();
    expect(el.hidden).toBe(true);
  });

  it('stops asking once the server says the line is not shown, and says nothing', async () => {
    const input = field('10');
    const el = line();
    const fetchQuote = vi.fn(async () => ({ shown: false }));
    const refresh = attachSellerReceivesLine(input, el, { fetchQuote });
    refresh();
    await settle();
    input.value = '12'; input.type();
    await settle();
    // Another field on the same page does not ask either.
    const other = field('5');
    attachSellerReceivesLine(other, line(), { fetchQuote })();
    await settle();
    expect(fetchQuote).toHaveBeenCalledTimes(1);
    expect(el.hidden).toBe(true);
  });

  it('says nothing when the request fails, and asks again next time', async () => {
    const input = field('10');
    const el = line();
    const fetchQuote = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(QUOTE);
    const refresh = attachSellerReceivesLine(input, el, { fetchQuote });
    refresh();
    await settle();
    expect(el.hidden).toBe(true);
    refresh();
    await settle();
    expect(el.hidden).toBe(false);
  });
});
