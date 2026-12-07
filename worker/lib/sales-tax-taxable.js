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
// Sourcing, RCW 82.32.730(1), from a summary of the statute that still needs checking against the page itself, and the
// Department of Revenue's page on sourcing digital products: (a)-(b) where the buyer receives it; (c) an address for the
// buyer in the seller's records; (d) an address obtained during the sale, including the payment instrument's; (e) the
// origin. A digital good's "receipt" is first use or taking possession (9)(f). Tiers (a)-(d) are what the platform can
// hold; (e) is not used because a sale with no address is better asked than guessed.

const WASHINGTON_NAMES = new Set(['wa', 'washington']);
// Washington's ZIP codes run 98001-99403. Used only when an address has no state, so a bare postal code can still place
// a sale; a state that is present always wins.
function washingtonZip(postalCode) {
  const match = /^(\d{5})(?:-\d{4})?$/.exec(String(postalCode || '').trim());
  if (!match) return false;
  const zip = Number(match[1]);
  return zip >= 98001 && zip <= 99403;
}

function isUnitedStates(country) {
  const c = String(country || '').trim().toLowerCase();
  return c === 'us' || c === 'usa' || c === 'united states';
}

// Whether one address is in Washington. A missing country is read as the United States only when the state or ZIP says
// Washington; any other country is not.
export function isWashingtonAddress(address) {
  if (!address || typeof address !== 'object') return false;
  const region = String(address.region || '').trim().toLowerCase().replace(/\./g, '');
  const hasCountry = String(address.country || '').trim() !== '';
  if (hasCountry && !isUnitedStates(address.country)) return false;
  if (region) return WASHINGTON_NAMES.has(region);
  return washingtonZip(address.postalCode);
}

// The address a sale is taxed at, or null when there is none yet.
//   { isDigitalGood, shippingAddress, defaultSavedAddress, billingPostalCode }
export function taxAddressForSale({ isDigitalGood = false, shippingAddress = null, defaultSavedAddress = null, billingPostalCode = null } = {}) {
  if (!isDigitalGood) return shippingAddress || null;
  if (defaultSavedAddress) return defaultSavedAddress;
  if (billingPostalCode) return { country: 'US', postalCode: billingPostalCode };
  return null;
}

// 'taxable', 'not_taxable' or 'address_needed' (nothing is known about where the sale goes, so the checkout must ask).
// `kind` is 'sale' (the default) or 'higgle_redemption'.
export function taxStatusForSale({ kind = 'sale', ...rest } = {}) {
  if (kind !== 'sale') return 'not_taxable';
  const address = taxAddressForSale(rest);
  if (!address) return 'address_needed';
  return isWashingtonAddress(address) ? 'taxable' : 'not_taxable';
}

// Whether a sale is taxable now; a sale that still needs an address is not yet.
export function isTaxableSale(args = {}) {
  return taxStatusForSale(args) === 'taxable';
}
