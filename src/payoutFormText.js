// #4339: the payout form and the tax paperwork form say what is wrong in the words on their own labels.
// The server names a field by its API name ("individual.ssnLast4 must be exactly 4 digits"); a seller reads
// "SSN (last 4 digits) must be exactly 4 digits". Checking before sending uses the same labels, so a blank
// field is refused on the step that holds it (docs: "A required field ... is validated on the step that holds it").
export const PAYOUT_FIELD_LABELS = {
  'individual.firstName': 'First name',
  'individual.lastName': 'Last name',
  'individual.dobDay': 'Birth day',
  'individual.dobMonth': 'Birth month',
  'individual.dobYear': 'Birth year',
  'individual.ssnLast4': 'SSN (last 4 digits)',
  'individual.idNumber': 'SSN or ITIN',
  'individual.phone': 'Phone number',
  'individual.addressLine1': 'Street address',
  'individual.addressCity': 'City',
  'individual.addressState': 'State',
  'individual.addressPostalCode': 'ZIP code',
  'individual.addressCountry': 'Country',
  'externalAccount.routingNumber': 'Bank routing number',
  'externalAccount.accountNumber': 'Bank account number',
  'externalAccount.currency': 'Currency',
  legalName: 'Legal name',
  addressLine1: 'Street address',
  city: 'City',
  state: 'State',
  postalCode: 'ZIP code',
  taxIdNumber: 'SSN or EIN',
  country: 'Country',
  countryOfCitizenship: 'Country of citizenship',
  foreignTaxId: 'Foreign tax ID',
};

// Longest names first so "individual.addressLine1" is never read as the bare "addressLine1".
const NAMES_LONGEST_FIRST = Object.keys(PAYOUT_FIELD_LABELS).sort((a, b) => b.length - a.length);

export function plainPayoutMessage(message) {
  if (typeof message !== 'string') return message;
  let out = message;
  for (const name of NAMES_LONGEST_FIRST) {
    const pattern = new RegExp(`(^|[^A-Za-z0-9.])${name.replace('.', '\\.')}(?![A-Za-z0-9])`, 'g');
    out = out.replace(pattern, (_m, lead) => `${lead}${PAYOUT_FIELD_LABELS[name]}`);
  }
  // A sentence starts with a capital whichever label led it.
  return out.charAt(0).toUpperCase() + out.slice(1);
}

// specs: [[key, label], ...] in the order they appear; values: { key: string }.
// Returns "First name is required." for the first blank one, or null.
export function firstBlankFieldMessage(specs, values) {
  for (const [key, label] of specs) {
    if (String(values[key] ?? '').trim() === '') return `${label} is required.`;
  }
  return null;
}

// #5228 (leaf 5): the two fields of "Change bank account", checked on the page with the server's own two sentences
// (worker/lib/seller-profile.js bankAccountNumbers), so the refusal is read where it can be acted on. Spaces and dashes are
// dropped, as the server drops them. Returns the sentence to show, or null when both are of the right shape.
export const BANK_ONLY_WHY = 'Only the bank account changes. Your other details stay as they are.';
export const BANK_ONLY_WORKING_LINE = 'Changing your bank account. This can take a few seconds.';
export function bankNumbersMessage(routingNumber, accountNumber) {
  const digits = (value) => String(value ?? '').replace(/[\s-]/g, '');
  if (!/^\d{9}$/.test(digits(routingNumber))) return 'The routing number is nine digits.';
  if (!/^\d{4,17}$/.test(digits(accountNumber))) return 'The account number is 4 to 17 digits.';
  return null;
}

// #5228 (leaf 4): what Stripe still needs, said with the labels on our own form and never with Stripe's requirement names
// ("individual.dob.day"). Several names can share one label (the three parts of a date of birth), so each label is said once.
// A name with no label here is something the form sends by itself (the terms acceptance, the business profile) or something only
// Stripe collects; it is left out, and the caller says a general sentence when nothing is left.
const REQUIREMENT_LABELS = [
  ['individual.first_name', 'First name'],
  ['individual.last_name', 'Last name'],
  ['individual.dob.', 'Date of birth'],
  ['individual.address.', 'Home address'],
  ['individual.ssn_last_4', 'SSN (last 4 digits)'],
  ['individual.phone', 'Phone number'],
  ['individual.email', 'Email address'],
  ['external_account', 'Bank account'],
  ['company.name', 'Legal name'],
  ['company.tax_id', 'EIN (tax number)'],
  ['company.structure', 'Business structure'],
  ['company.phone', 'Business phone number'],
  ['company.address.', 'Business address'],
];
export function requirementLabels(names) {
  const labels = [];
  for (const name of Array.isArray(names) ? names : []) {
    if (typeof name !== 'string') continue;
    const match = REQUIREMENT_LABELS.find(([key]) => (key.endsWith('.') ? name.startsWith(key) : name === key));
    if (match && !labels.includes(match[1])) labels.push(match[1]);
  }
  return labels;
}
// The status sentence for an account with something of ours due: the labels, or a general line when none of them has one.
export function ownRequirementsSentence(names) {
  const labels = requirementLabels(names);
  return labels.length > 0 ? `Stripe needs more information: ${labels.join(', ')}.` : 'Stripe needs a little more information to finish setting up your account.';
}

// #5228 (leaf 4): the two fields of "Correct business name or EIN", checked on the page with the server's own sentences
// (worker/lib/seller-profile.js businessTaxDetails). Returns the sentence to show, or null when both are of the right shape.
export const BUSINESS_ONLY_WHY = 'Only the business name and EIN change. Type the name exactly as it reads on the IRS letter that gave the EIN.';
export const BUSINESS_ONLY_WORKING_LINE = 'Sending the business name and EIN. This can take a few seconds.';
export function businessDetailsMessage(legalName, taxId) {
  const name = String(legalName ?? '').trim();
  if (!name) return 'The legal name is needed.';
  if (name.length > 200) return 'The legal name is at most 200 characters.';
  if (!/^\d{9}$/.test(String(taxId ?? '').replace(/[\s-]/g, ''))) return 'The EIN is nine digits.';
  return null;
}
