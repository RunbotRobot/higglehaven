// #4674 (walk of a buyer's addresses): the two places an address is taken (Settings > Addresses, #4598, and the checkout
// form, #4599) read these rules from one definition, so an address one accepts the other does not refuse, and the client
// can say what is wrong where the person is typing instead of after Continue. A light check by country, only to catch a
// typo: the carrier is the real judge.

// Countries whose address is not complete without a state, province or region.
export const REGION_REQUIRED = Object.freeze(['US', 'CA', 'AU']);

export function regionRequired(country) {
  return REGION_REQUIRED.includes(country);
}

const POSTAL_PATTERNS = {
  US: { regex: /^\d{5}(-\d{4})?$/, hint: ' (5 digits, like 98101)' },
  CA: { regex: /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/, hint: ' (like K1A 0B1)' },
};
const POSTAL_OTHER = /^[A-Za-z0-9][A-Za-z0-9 -]{1,10}[A-Za-z0-9]$/;

// null when the postal code looks right for the country, else the sentence that says it does not.
export function postalCodeProblem(postalCode, country) {
  const pattern = POSTAL_PATTERNS[country];
  const ok = pattern ? pattern.regex.test(postalCode) : POSTAL_OTHER.test(postalCode);
  return ok ? null : `That postal code does not look right for this country${pattern ? pattern.hint : ''}`;
}
