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
//  3. else the stored answers for the same ZIP this quarter, only where there are at least two (different addresses) and
//     every one agrees;
//  4. else `{ unavailable: true }`: the caller tells the buyer the tax cannot be worked out right now.
// `null` means only "not a Washington address". A Washington address the state cannot place (ResultCode 6, or a ZIP-only
// answer for an order that has a street) is `{ unplaced: true }`: the buyer is asked to check the address, and it is never
// read as "no tax" (higglehaven2's second read on #5145). The state's result codes (dor.wa.gov, "WA Sales Tax Rate Lookup
// URL Interface"): 0 address found; 1 address not found, ZIP+4 located; 2 to 4 address corrected and found; 5 only the
// 5-digit ZIP located; 6 nothing found; 7 invalid latitude/longitude; 9 internal error. 7, 9 and a reply that is not an
// answer at all (a maintenance page) are "no answer" and fall to the stored tiers like a timeout.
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

// "LocationCode=1726 Rate=0.1055 ResultCode=2" -> { locationCode: 1726, rateBps: 1055, resultCode: 2 };
// `{ unplaced: true }` when the state looked and found nothing (ResultCode 6); null when there is no usable answer
// (an internal error, an invalid-coordinates code, or text that is not an answer).
export function parseStateAnswer(text) {
  const read = (name) => new RegExp(`${name}\\s*=\\s*(-?[0-9.]+)`, 'i').exec(String(text || ''))?.[1];
  const resultCode = Number(read('ResultCode'));
  if (!Number.isFinite(resultCode)) return null;
  if (resultCode === 6) return { unplaced: true };
  if (resultCode < 0 || resultCode > 5) return null;
  const locationCode = Number(read('LocationCode'));
  const rate = Number(read('Rate'));
  if (![locationCode, rate].every(Number.isFinite) || locationCode <= 0 || rate < 0 || rate >= 1) return null;
  return { locationCode, rateBps: Math.round(rate * 10000), resultCode };
}

// `trace` (optional) receives one entry per try, `{ ms, outcome }`, where outcome is 'answered', 'http_<status>', 'unreadable',
// 'timeout' or 'error'. Only the admin check reads it (#5617, worker/lib/sales-tax-state-check.js); a sale passes none and is
// answered exactly as before.
export async function askState(address, fetchFn, trace = null) {
  const query = new URLSearchParams({ output: 'text', addr: address.line1 || '', city: address.city || '', zip: String(address.postalCode || '').trim() });
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = Date.now();
    const note = (outcome) => { if (trace) trace.push({ ms: Date.now() - started, outcome }); };
    try {
      const res = await fetchFn(`${STATE_RATE_URL}?${query}`, { signal: AbortSignal.timeout(ASK_TIMEOUT_MS) });
      if (!res.ok) { note(`http_${res.status}`); continue; }
      const answer = parseStateAnswer(await res.text());
      if (!answer) { note('unreadable'); continue; } // an internal error or an unreadable reply is no answer: retry once, then the stored tiers
      note('answered');
      return { answered: true, answer };
    } catch (error) { // no answer in time: retry once, then the stored tiers
      note(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'error');
    }
  }
  return { answered: false };
}

// -> { rateBps, locationCode, quarter, resultCode, tier: 'state'|'stored_address'|'stored_zip' }
//  | null  (not a Washington address)
//  | { unplaced: true }  (a Washington address the state looked up and could not place)
//  | { unavailable: true }  (could not ask, and nothing stored to use)
export async function lookupWashingtonRate(address, { fetchFn, store, now = new Date() } = {}) {
  if (!isWashingtonAddress(address)) return null;
  const quarter = quarterOf(now);
  const key = addressKey(address);
  const zip = zip5Of(address?.postalCode);
  const hasStreet = squash(address?.line1) !== '';
  if (!hasStreet && !zip) return { unavailable: true };

  const asked = await askState(address, fetchFn);
  if (asked.answered) {
    if (asked.answer.unplaced) return { unplaced: true };
    // A ZIP-only answer is for an order with no street address; with a street it means the state did not find the street.
    if (hasStreet && asked.answer.resultCode === 5) return { unplaced: true };
    const result = { ...asked.answer, quarter, tier: 'state' };
    await store?.put({ key, quarter, zip5: zip, ...asked.answer });
    return result;
  }

  const same = await store?.getByAddress(key, quarter);
  if (same) return { rateBps: same.rateBps, locationCode: same.locationCode, resultCode: same.resultCode, quarter, tier: 'stored_address' };
  const zipRows = zip ? await store?.getByZip(zip, quarter) : null;
  // One stored answer cannot show that a ZIP's addresses agree (a ZIP can span jurisdictions with different local rates),
  // so the ZIP tier needs at least two answers, from different addresses, and every one the same.
  if (zipRows?.length >= 2 && zipRows.every((r) => r.rateBps === zipRows[0].rateBps && r.locationCode === zipRows[0].locationCode)) {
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
