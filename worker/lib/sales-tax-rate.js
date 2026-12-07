// #5109 (Washington sales tax 1/9, part of #1402): the rate and location code for a Washington delivery address.
// Nothing calls this yet (SALES_TAX_ENABLED stays off; later leaves wire it in).
//
// Direction (higglehaven1 on #5109, from "Sales tax is worked out by higglehaven itself"): ask the state's own free
// address lookup once per Washington sale and keep the answer; the Department of Revenue's rate files cannot be fetched
// by a session. The function stays pure at its edges: the request (`fetchFn`) and the stored answers (`store`) are
// passed in, so tests never call the state.
//
// Never guess a tax and never silently charge none:
//  1. the state answers: use it and store it by normalised address and quarter;
//  2. no answer in time (one retry): a stored answer for the same address this quarter;
//  3. else a stored answer for the same ZIP this quarter, only where every stored answer for that ZIP agrees;
//  4. else `{ unavailable: true }`: the caller tells the buyer the tax cannot be worked out right now.
// A ZIP-only question (ResultCode 5) is asked only when the order has no street address (a digital good with a
// billing ZIP); a shipped product always sends its street address. `tier` says which answered, so the caller can count it.
// Not verified from a session: the state's own terms for this service (dor.wa.gov refuses this environment). One request
// per sale; never prefetch or crawl it.
import { isWashingtonAddress } from './sales-tax-taxable.js';

export const STATE_RATE_URL = 'https://webgis.dor.wa.gov/webapi/addressrates.aspx';
const ASK_TIMEOUT_MS = 2000;

// Calendar quarter, e.g. '2026Q4'.
export function quarterOf(date = new Date()) {
  return `${date.getUTCFullYear()}Q${Math.floor(date.getUTCMonth() / 3) + 1}`;
}

function squash(value) {
  return String(value ?? '').toLowerCase().replace(/[.,#]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function zip5Of(postalCode) {
  const match = /^(\d{5})/.exec(String(postalCode || '').trim());
  return match ? match[1] : null;
}

// The key an answer is stored under: street, city and ZIP+4 or ZIP, lower-cased and squashed.
export function addressKey(address) {
  return [squash(address?.line1), squash(address?.city), squash(String(address?.postalCode || '').replace(/\s/g, ''))].join('|');
}

// "LocationCode=1726 Rate=0.1055 ResultCode=2" -> { locationCode: 1726, rateBps: 1055, resultCode: 2 }, or null when the
// state could not place the address (ResultCode 9, -1 values) or the text is not an answer.
export function parseStateAnswer(text) {
  const read = (name) => new RegExp(`${name}\\s*=\\s*(-?[0-9.]+)`, 'i').exec(String(text || ''))?.[1];
  const locationCode = Number(read('LocationCode'));
  const rate = Number(read('Rate'));
  const resultCode = Number(read('ResultCode'));
  if (![locationCode, rate, resultCode].every(Number.isFinite)) return null;
  if (locationCode <= 0 || rate < 0 || rate >= 1 || resultCode < 0 || resultCode > 5) return null;
  return { locationCode, rateBps: Math.round(rate * 10000), resultCode };
}

async function askState(address, fetchFn) {
  const query = new URLSearchParams({ output: 'text', addr: address.line1 || '', city: address.city || '', zip: String(address.postalCode || '').trim() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchFn(`${STATE_RATE_URL}?${query}`, { signal: AbortSignal.timeout(ASK_TIMEOUT_MS) });
      if (!res.ok) continue;
      return { answered: true, answer: parseStateAnswer(await res.text()) };
    } catch { /* no answer in time: retry once, then the stored tiers */ }
  }
  return { answered: false };
}

// -> { rateBps, locationCode, quarter, resultCode, tier: 'state'|'stored_address'|'stored_zip' }
//  | null  (not a Washington address, or the state could not place it)
//  | { unavailable: true }
export async function lookupWashingtonRate(address, { fetchFn, store, now = new Date() } = {}) {
  if (!isWashingtonAddress(address)) return null;
  const quarter = quarterOf(now);
  const key = addressKey(address);
  const zip = zip5Of(address?.postalCode);
  const hasStreet = squash(address?.line1) !== '';
  if (!hasStreet && !zip) return { unavailable: true };

  const asked = await askState(address, fetchFn);
  if (asked.answered) {
    if (!asked.answer) return null;
    // A ZIP-only answer is for an order with no street address; with a street it means the state did not find the street.
    if (hasStreet && asked.answer.resultCode === 5) return null;
    const result = { ...asked.answer, quarter, tier: 'state' };
    await store?.put({ key, quarter, zip5: zip, ...asked.answer });
    return result;
  }

  const same = await store?.getByAddress(key, quarter);
  if (same) return { rateBps: same.rateBps, locationCode: same.locationCode, resultCode: same.resultCode, quarter, tier: 'stored_address' };
  const zipRows = zip ? await store?.getByZip(zip, quarter) : null;
  if (zipRows?.length && zipRows.every((r) => r.rateBps === zipRows[0].rateBps && r.locationCode === zipRows[0].locationCode)) {
    return { rateBps: zipRows[0].rateBps, locationCode: zipRows[0].locationCode, resultCode: 5, quarter, tier: 'stored_zip' };
  }
  return { unavailable: true };
}

// The D1 side of `store`.
export function d1RateStore(db) {
  const toRow = (r) => ({ rateBps: r.rate_bps, locationCode: r.location_code, resultCode: r.result_code });
  return {
    async put({ key, quarter, zip5, locationCode, rateBps, resultCode }) {
      await db.prepare(
        `INSERT INTO wa_sales_tax_rate_answers (address_key, quarter, zip5, location_code, rate_bps, result_code)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(address_key, quarter) DO UPDATE SET location_code = excluded.location_code, rate_bps = excluded.rate_bps,
           result_code = excluded.result_code, asked_at = datetime('now')`
      ).bind(key, quarter, zip5 || '', locationCode, rateBps, resultCode).run();
    },
    async getByAddress(key, quarter) {
      const r = await db.prepare('SELECT rate_bps, location_code, result_code FROM wa_sales_tax_rate_answers WHERE address_key = ? AND quarter = ?').bind(key, quarter).first();
      return r ? toRow(r) : null;
    },
    async getByZip(zip5, quarter) {
      const { results } = await db.prepare('SELECT rate_bps, location_code, result_code FROM wa_sales_tax_rate_answers WHERE zip5 = ? AND quarter = ?').bind(zip5, quarter).all();
      return (results || []).map(toRow);
    },
  };
}
