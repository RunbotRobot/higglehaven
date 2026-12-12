// #5113 (Washington sales tax 5/9, part of #1402): the one place a single-purchase checkout asks "what tax does this sale carry?".
// Behind SALES_TAX_ENABLED, which stays off (the owner's yes switches it on): off, every purchase is exactly what it was.
//
// Owner decision 2026-12-06 (#1402): higglehaven works out the tax itself, from the state's rate for the address the sale goes to.
// This reads the sale's tax address (taxStatusForSale), asks the state's rate service (lookupWashingtonRate, with its stored tiers),
// and hands computePurchaseAmounts `{ rateBps, locationCode }`, or null when nothing is owed.
//
// A sale whose tax cannot be worked out is refused before any card is touched ("You were not charged"), never charged at a guess and
// never let through untaxed: unlike an anti-abuse check this is a legal duty, so it does not fail open. Not tax advice: the owner's
// CPA confirms before the switch is turned on.
import { HttpError, ERROR_CODES } from './http.js';
import { addressFromRow } from './addresses.js';
import { taxStatusForSale, taxAddressForSale } from './sales-tax-taxable.js';
import { lookupWashingtonRate, d1RateStore } from './sales-tax-rate.js';
import { normalizeTaxZip, TAX_ZIP_REQUEST_MESSAGE, TAX_ZIP_INVALID_MESSAGE } from '../../shared/sales-tax-zip.js';

export function salesTaxEnabled(env) {
  return env?.SALES_TAX_ENABLED === 'true';
}

// The buyer's default saved address, for a digital good that has no delivery address (null when they have none).
async function defaultSavedAddressFor(db, userId) {
  const row = await db.prepare('SELECT * FROM user_addresses WHERE user_id = ? AND is_default = 1').bind(userId).first();
  return row ? addressFromRow(row) : null;
}

// -> { rateBps, locationCode } when tax is owed, null when none is (switch off, or the sale is not to Washington).
// `isDigitalGood` and `shippingAddress` are the order's own; `input.taxZip` is the one ZIP the buyer types when nothing is on file.
// `memo` (a Map the cart passes) keeps the cart to one rate lookup per distinct address: a cart of ten products sent to one address asks once.
export async function taxForPurchase(env, db, { userId, isDigitalGood, shippingAddress, input = {}, fetchFn = fetch, memo = null }) {
  if (!salesTaxEnabled(env)) return null;
  const memoKey = memo ? JSON.stringify([!!isDigitalGood, isDigitalGood ? null : (shippingAddress ?? null), input.taxZip ?? null]) : null;
  if (memo && memo.has(memoKey)) return memo.get(memoKey);
  const result = await taxForPurchaseUncached(db, { userId, isDigitalGood, shippingAddress, input, fetchFn });
  if (memo) memo.set(memoKey, result);
  return result;
}

async function taxForPurchaseUncached(db, { userId, isDigitalGood, shippingAddress, input, fetchFn }) {
  let billingPostalCode = null;
  if (input.taxZip !== undefined && input.taxZip !== null && String(input.taxZip).trim() !== '') {
    billingPostalCode = normalizeTaxZip(input.taxZip);
    if (!billingPostalCode) throw new HttpError(TAX_ZIP_INVALID_MESSAGE, 400, { code: ERROR_CODES.TAX_ZIP_INVALID });
  }
  const sale = { isDigitalGood, shippingAddress, defaultSavedAddress: isDigitalGood ? await defaultSavedAddressFor(db, userId) : null, billingPostalCode, billingCountry: billingPostalCode ? 'US' : null };
  const status = taxStatusForSale(sale);
  if (status === 'address_needed') throw new HttpError(TAX_ZIP_REQUEST_MESSAGE, 400, { code: ERROR_CODES.TAX_ZIP_NEEDED });
  if (status === 'not_taxable') return null;
  const rate = await lookupWashingtonRate(taxAddressForSale(sale), { fetchFn: (url, init) => fetchFn(url, init), store: d1RateStore(db) });
  if (!rate || rate.unplaced || rate.unavailable) {
    console.error('sales tax rate unavailable', rate ? JSON.stringify(rate) : 'null');
    throw new HttpError('Could not work out sales tax for this order.', 503, { code: ERROR_CODES.TAX_UNAVAILABLE });
  }
  return { rateBps: rate.rateBps, locationCode: rate.locationCode };
}
