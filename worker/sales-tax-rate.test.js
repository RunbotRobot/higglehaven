import { describe, it, expect } from 'vitest';
import { lookupWashingtonRate, parseStateAnswer, quarterOf, addressKey } from './lib/sales-tax-rate.js';

const NOW = new Date('2026-12-07T12:00:00Z');
// The state's real answers, read 2026-12-07 (higglehaven8 on #5109).
const REAL = [
  ['600 4th Ave', 'Seattle', '98104', 'LocationCode=1726 Rate=0.1055 ResultCode=2', 1726, 1055],
  ['808 W Spokane Falls Blvd', 'Spokane', '99201', 'LocationCode=3210 Rate=0.091 ResultCode=2', 3210, 910],
  ['416 Sid Snyder Ave SW', 'Olympia', '98504', 'LocationCode=3403 Rate=0.1 ResultCode=2', 3403, 1000],
  ['128 N 2nd St', 'Yakima', '98901', 'LocationCode=3913 Rate=0.086 ResultCode=2', 3913, 860],
];
const answering = (text) => async () => ({ ok: true, text: async () => text });
const silent = async () => { throw new Error('timeout'); };
function memoryStore() {
  const rows = [];
  return { rows,
    put: async (r) => { rows.push(r); },
    getByAddress: async (key, quarter) => rows.find((r) => r.key === key && r.quarter === quarter) || null,
    getByZip: async (zip5, quarter) => rows.filter((r) => r.zip5 === zip5 && r.quarter === quarter) };
}

describe('parseStateAnswer (#5109)', () => {
  it('reads the six real answers', () => {
    for (const [, , , text, code, bps] of REAL) expect(parseStateAnswer(text)).toMatchObject({ locationCode: code, rateBps: bps });
    expect(parseStateAnswer('LocationCode=1726 Rate=0.1055 ResultCode=5')).toMatchObject({ resultCode: 5 });
  });
  it('reads the rate as the state writes it, with no zero before the point (read 2026-12-23, higglehaven3 on #1402)', () => {
    // The two replies, character for character: 400 Broad St, Seattle 98109, and the same ZIP asked alone.
    expect(parseStateAnswer('LocationCode=1726 Rate=.1055 ResultCode=2')).toEqual({ locationCode: 1726, rateBps: 1055, resultCode: 2 });
    expect(parseStateAnswer('LocationCode=1726 Rate=.1055 ResultCode=5')).toEqual({ locationCode: 1726, rateBps: 1055, resultCode: 5 });
  });
  it('code 6 is the state finding nothing; 9, 7 and an unreadable reply are no answer', () => {
    expect(parseStateAnswer('LocationCode=-1 Rate=-1 ResultCode=6')).toEqual({ unplaced: true });
    expect(parseStateAnswer('LocationCode=-1 Rate=-1 ResultCode=9')).toBeNull();
    expect(parseStateAnswer('LocationCode=-1 Rate=-1 ResultCode=7')).toBeNull();
    expect(parseStateAnswer('<html>oops</html>')).toBeNull();
    expect(parseStateAnswer('')).toBeNull();
  });
});

describe('lookupWashingtonRate (#5109)', () => {
  it('asks the state for each real address and stores the answer', async () => {
    for (const [line1, city, postalCode, text, code, bps] of REAL) {
      const store = memoryStore();
      const out = await lookupWashingtonRate({ line1, city, region: 'WA', postalCode, country: 'US' }, { fetchFn: answering(text), store, now: NOW });
      expect(out).toMatchObject({ rateBps: bps, locationCode: code, quarter: '2026Q4', tier: 'state' });
      expect(store.rows).toHaveLength(1);
    }
  });
  it('is null for a place that is not Washington, and never asks', async () => {
    let asked = 0;
    const out = await lookupWashingtonRate({ line1: '1120 SW 5th Ave', city: 'Portland', region: 'OR', postalCode: '97204', country: 'US' },
      { fetchFn: async () => { asked++; return { ok: true, text: async () => '' }; }, now: NOW });
    expect(out).toBeNull();
    expect(asked).toBe(0);
  });
  it('is unplaced, never null, when the state cannot place a street address; a ZIP-only answer for one is not used', async () => {
    const a = { line1: '1 Nowhere Rd', city: 'Seattle', region: 'WA', postalCode: '98104', country: 'US' };
    expect(await lookupWashingtonRate(a, { fetchFn: answering('LocationCode=-1 Rate=-1 ResultCode=6'), now: NOW })).toEqual({ unplaced: true });
    expect(await lookupWashingtonRate(a, { fetchFn: answering('LocationCode=1726 Rate=0.1055 ResultCode=5'), now: NOW })).toEqual({ unplaced: true });
  });
  it('an internal error or a maintenance page is no answer: it falls to the stored tiers', async () => {
    const a = { line1: '600 4th Ave', city: 'Seattle', region: 'WA', postalCode: '98104', country: 'US' };
    const store = memoryStore();
    await lookupWashingtonRate(a, { fetchFn: answering(REAL[0][3]), store, now: NOW });
    for (const body of ['LocationCode=-1 Rate=-1 ResultCode=9', '<html>maintenance</html>']) {
      expect(await lookupWashingtonRate(a, { fetchFn: answering(body), store, now: NOW })).toMatchObject({ rateBps: 1055, tier: 'stored_address' });
      expect(await lookupWashingtonRate({ ...a, line1: '9 Other St' }, { fetchFn: answering(body), store: memoryStore(), now: NOW })).toEqual({ unavailable: true });
    }
  });
  it('uses a ZIP-only answer when the order has no street address', async () => {
    const out = await lookupWashingtonRate({ region: 'WA', postalCode: '98104', country: 'US' },
      { fetchFn: answering('LocationCode=1726 Rate=0.1055 ResultCode=5'), store: memoryStore(), now: NOW });
    expect(out).toMatchObject({ rateBps: 1055, resultCode: 5, tier: 'state' });
  });
  it('falls back to the same address this quarter when the state does not answer', async () => {
    const a = { line1: '600 4th Ave', city: 'Seattle', region: 'WA', postalCode: '98104', country: 'US' };
    const store = memoryStore();
    await lookupWashingtonRate(a, { fetchFn: answering(REAL[0][3]), store, now: NOW });
    const out = await lookupWashingtonRate({ ...a, line1: '600  4TH ave.' }, { fetchFn: silent, store, now: NOW });
    expect(out).toMatchObject({ rateBps: 1055, tier: 'stored_address' });
  });
  it('never uses last quarter\'s answer', async () => {
    const a = { line1: '600 4th Ave', city: 'Seattle', region: 'WA', postalCode: '98104', country: 'US' };
    const store = memoryStore();
    await lookupWashingtonRate(a, { fetchFn: answering(REAL[0][3]), store, now: new Date('2026-09-30T00:00:00Z') });
    expect(await lookupWashingtonRate(a, { fetchFn: silent, store, now: NOW })).toEqual({ unavailable: true });
  });
  it('falls back to the ZIP only where every stored answer for it agrees', async () => {
    const store = memoryStore();
    const seattle = (line1) => ({ line1, city: 'Seattle', region: 'WA', postalCode: '98104', country: 'US' });
    await lookupWashingtonRate(seattle('600 4th Ave'), { fetchFn: answering(REAL[0][3]), store, now: NOW });
    expect(await lookupWashingtonRate(seattle('1 Unseen St'), { fetchFn: silent, store, now: NOW })).toEqual({ unavailable: true }); // one answer is not agreement
    await lookupWashingtonRate(seattle('700 5th Ave'), { fetchFn: answering(REAL[0][3]), store, now: NOW });
    expect(await lookupWashingtonRate(seattle('1 Unseen St'), { fetchFn: silent, store, now: NOW })).toMatchObject({ rateBps: 1055, tier: 'stored_zip' });
    await lookupWashingtonRate(seattle('800 6th Ave'), { fetchFn: answering('LocationCode=1727 Rate=0.104 ResultCode=2'), store, now: NOW });
    expect(await lookupWashingtonRate(seattle('1 Unseen St'), { fetchFn: silent, store, now: NOW })).toEqual({ unavailable: true });
  });
  it('is unavailable, never a made-up rate, with nothing stored and no answer', async () => {
    expect(await lookupWashingtonRate({ line1: '600 4th Ave', city: 'Seattle', region: 'WA', postalCode: '98104', country: 'US' },
      { fetchFn: silent, store: memoryStore(), now: NOW })).toEqual({ unavailable: true });
  });
  it('retries once, and treats a non-ok reply as no answer', async () => {
    let calls = 0;
    const a = { line1: '600 4th Ave', city: 'Seattle', region: 'WA', postalCode: '98104', country: 'US' };
    const out = await lookupWashingtonRate(a, { fetchFn: async () => (++calls === 1 ? { ok: false } : { ok: true, text: async () => REAL[0][3] }), now: NOW });
    expect(calls).toBe(2);
    expect(out).toMatchObject({ rateBps: 1055 });
  });
});

describe('quarterOf and addressKey', () => {
  it('names the calendar quarter', () => {
    expect(quarterOf(new Date('2026-12-31T23:59:00Z'))).toBe('2026Q4');
    expect(quarterOf(new Date('2027-01-01T00:00:00Z'))).toBe('2027Q1');
    expect(quarterOf(new Date('2026-06-30T00:00:00Z'))).toBe('2026Q2');
  });
  it('squashes case, spacing and punctuation', () => {
    expect(addressKey({ line1: '600  4th Ave.', city: 'SEATTLE', postalCode: '98104-1234' })).toBe(addressKey({ line1: '600 4th ave', city: 'Seattle', postalCode: '98104-1234' }));
  });
});
