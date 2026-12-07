// #5111 (Washington sales tax 3/9, part of #1402): which sales are taxable. A pure function; nothing here reads a
// switch, the database or Stripe, and nothing calls it yet (SALES_TAX_ENABLED stays off; a later leaf wires it in).
//
// Owner decision 2026-12-06 (#1402): higglehaven works out Washington sales tax itself, on what is delivered to a
// Washington address. Goods, physical or digital, delivered there are taxable; delivery is inside the price already
// ("Shipping is inside the price"), so there is no separate shipping part to decide. A higgle redemption is a payout,
// not a sale, and is never taxed. Not tax advice: the owner's CPA confirms before the switch is turned on.
//
// The address a sale is taxed at:
//  - a physical good: the delivery address on the order;
//  - a digital good has no delivery address, so the buyer's default saved address, else the postal code on the payment
//    instrument's billing details, else nothing known: then the result is 'address_needed' (never "not taxable"), and
//    the checkout asks for one ZIP code, only when nothing is on file (higglehaven1 on #5111).
//
// Sourcing, RCW 82.32.730(1), read on the statute's own page (app.leg.wa.gov, 2026-12-07) and the Department of Revenue's
// pages "Digital products" and "Determine the location of my sale" (dor.wa.gov), which give the same order. A digital good has
// no rule of its own: it follows the same hierarchy as everything else.
//  (a) received at a business location of the seller; (b) where the buyer or the buyer's donee receives it, as designated by
//  the buyer, including delivery instructions known to the seller; (c) an address for the buyer in the seller's business
//  records, when using it is not bad faith; (d) an address obtained during the sale, "including the address of a purchaser's
//  payment instrument, if no other address is available", again not in bad faith; (e) when (a) to (d) do not apply, "including
//  the circumstance where the seller is without sufficient information", the place a digital good was first available for
//  transmission by the seller (a place that merely provided the transfer is disregarded). "Receipt" of a digital good is
//  taking possession or making first use of it, whichever comes first, (9)(f).
// This function covers (b) for a physical good, (c) for a saved address and (d) for the payment instrument's postal code. Tier
// (e) is the statute's own last resort, and it is NOT "not taxable": for higglehaven the place a digital good is first
// available would be the origin, in Washington. We do not apply it silently: with nothing known the result is
// 'address_needed' and the checkout asks for one ZIP code, because an address obtained during the sale (d) is the better
// source. What happens when a buyer will not give one is a decision for the owner and their CPA (#1402).

const WASHINGTON_NAMES = new Set(['wa', 'wash', 'washington', 'washington state', 'state of washington', 'us wa', 'usa wa']);
// Washington's ZIP codes run 98001-99403. Used when an address has no state, and to tell the state from Washington, DC.
function zipNumber(postalCode) {
  const match = /^(\d{5})(?:\s*-?\s*(\d{4}))?$/.exec(String(postalCode || '').trim()) || /^(\d{5})(\d{4})$/.exec(String(postalCode || '').trim());
  return match ? Number(match[1]) : null;
}
function washingtonZip(postalCode) {
  const zip = zipNumber(postalCode);
  return zip !== null && zip >= 98001 && zip <= 99403;
}

function isUnitedStates(country) {
  const c = String(country || '').trim().toLowerCase().replace(/[.,]/g, '').replace(/\s+/g, ' ');
  return c === 'us' || c === 'usa' || c === 'united states' || c === 'united states of america';
}

// An address with nothing in it that places it is not an address: it never counts as "on file".
function hasUsableAddress(address) {
  return !!address && typeof address === 'object' && (String(address.region || '').trim() !== '' || String(address.postalCode || '').trim() !== '');
}

// Whether one address is in Washington. A missing country is read as the United States only when the state or ZIP says
// Washington; any other country is not. The word "Washington" alone is also the District of Columbia, so with a ZIP
// that is not a Washington ZIP it does not count.
export function isWashingtonAddress(address) {
  if (!address || typeof address !== 'object') return false;
  const region = String(address.region || '').trim().toLowerCase().replace(/[.,]/g, '').replace(/[-\s]+/g, ' ');
  const hasCountry = String(address.country || '').trim() !== '';
  if (hasCountry && !isUnitedStates(address.country)) return false;
  if (region) {
    if (!WASHINGTON_NAMES.has(region)) return false;
    return zipNumber(address.postalCode) === null || washingtonZip(address.postalCode);
  }
  return washingtonZip(address.postalCode);
}

// The address a sale is taxed at, or null when there is none yet.
//   { isDigitalGood, shippingAddress, defaultSavedAddress, billingPostalCode, billingCountry }
//   billingCountry is the payment instrument's country when known; a bare postal code is read as a US ZIP only when the
//   country is United States or unknown and it has the shape of one.
export function taxAddressForSale({ isDigitalGood = false, shippingAddress = null, defaultSavedAddress = null, billingPostalCode = null, billingCountry = null } = {}) {
  if (!isDigitalGood) return hasUsableAddress(shippingAddress) ? shippingAddress : null;
  if (hasUsableAddress(defaultSavedAddress)) return defaultSavedAddress;
  if (String(billingPostalCode || '').trim() !== '') {
    if (billingCountry && !isUnitedStates(billingCountry)) return { country: billingCountry, postalCode: billingPostalCode };
    if (zipNumber(billingPostalCode) !== null) return { country: 'US', postalCode: billingPostalCode };
  }
  return null;
}

// 'taxable', 'not_taxable' or 'address_needed' (nothing is known about where the sale goes, so the checkout must ask).
// `kind` is 'sale' (the default) or 'higgle_redemption'.
export function taxStatusForSale({ kind = 'sale', ...rest } = {}) {
  if (kind === 'higgle_redemption') return 'not_taxable';
  // An explicit list: a mistyped kind in a later caller must fail loudly, never quietly stop tax being charged.
  if (kind !== 'sale') throw new Error(`taxStatusForSale: unknown kind ${JSON.stringify(kind)}`);
  const address = taxAddressForSale(rest);
  if (!address) return 'address_needed';
  return isWashingtonAddress(address) ? 'taxable' : 'not_taxable';
}

// Whether a sale is taxable now; a sale that still needs an address is not yet.
export function isTaxableSale(args = {}) {
  return taxStatusForSale(args) === 'taxable';
}
