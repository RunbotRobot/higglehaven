// #2928 (part 1, "detect"): which of Stripe's outstanding requirements can
// our own onboarding forms satisfy, and which must go to Stripe's own step?
//
// Owner decision (2026-11-05, recorded in AGENTS.md as "Sensitive identity
// data that only a provider needs goes directly to that provider"): the
// platform never collects a full SSN/ITIN, an ID document, proof of address,
// or business/company details itself, not even in transit. When Stripe's
// account.requirements asks for more than our base form, the person is
// handed to Stripe's own onboarding step. This module is only the
// classifier; creating Stripe's onboarding session and the UI step are the
// "hand off" half, and re-reading requirements on return is "resume".
//
// Keys are Stripe's own requirement names (v1-shaped, which is the snapshot
// shape worker/lib/seller-profile.js reads back from a v2 account too).
// An item is "ours" when a field/prefix below is something our forms or
// buildStripeAccountParams actually send; everything else due is Stripe's.
// `individual.id_number` is deliberately NOT in this list: buildStripeAccountParams
// accepts it only from the real-Stripe e2e test's test-mode value, never from
// a real form, so in production it is always Stripe's to collect.
const OUR_REQUIREMENT_PREFIXES = [
  'individual.first_name',
  'individual.last_name',
  'individual.dob.',
  'individual.address.',
  'individual.ssn_last_4',
  'individual.phone',
  'individual.email',
  'business_type',
  'business_profile.',
  'settings.payments.statement_descriptor',
  'external_account',
  'tos_acceptance.',
  'capabilities',
];

export function isRequirementCollectedByUs(requirement) {
  return OUR_REQUIREMENT_PREFIXES.some((prefix) => (
    prefix.endsWith('.') ? requirement.startsWith(prefix) : requirement === prefix
  ));
}

// currentlyDue is the stored/Stripe `requirements.currently_due` array (or
// anything else; non-strings are ignored). Returns the items our forms can
// satisfy and the items that need Stripe's own step, in input order.
export function classifyStripeRequirements(currentlyDue) {
  const ours = [];
  const needsStripeStep = [];
  for (const requirement of Array.isArray(currentlyDue) ? currentlyDue : []) {
    if (typeof requirement !== 'string' || !requirement) continue;
    (isRequirementCollectedByUs(requirement) ? ours : needsStripeStep).push(requirement);
  }
  return { ours, needsStripeStep };
}

function parseStoredList(stored) {
  if (Array.isArray(stored)) return stored;
  try {
    const parsed = JSON.parse(stored || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// #2928 (early heads-up): Stripe's `requirements.eventually_due` repeats
// everything in `currently_due` and adds what it will ask for later (volume
// or time thresholds). Takes the stored JSON columns (or arrays) and returns
// only the later-only items, so the heads-up never repeats what is already
// due. Unknown/NULL columns (rows from before the column existed) read empty.
export function eventuallyDueOnly(storedCurrentlyDue, storedEventuallyDue) {
  const dueNow = new Set(parseStoredList(storedCurrentlyDue));
  return parseStoredList(storedEventuallyDue).filter((item) => typeof item === 'string' && item && !dueNow.has(item));
}

// The later-only items that only Stripe may collect (same classifier).
export function stripeStepEventuallyDueOnly(storedCurrentlyDue, storedEventuallyDue) {
  return classifyStripeRequirements(eventuallyDueOnly(storedCurrentlyDue, storedEventuallyDue)).needsStripeStep;
}

// #5228: Stripe's own checks name what failed in `requirements.errors` ({ code, requirement, reason }). The seller reads one plain
// line per known code; an unknown code gets a general line, never Stripe's own reason text (it can echo what was typed).
// Only the code and the requirement name are used, and nothing here is stored.
const PLAIN_REQUIREMENT_PROBLEMS = {
  verification_failed_tax_id_match: 'The tax number (EIN) did not match IRS records for this business name.',
  verification_failed_keyed_identity: "Stripe could not confirm the representative's identity from the typed details; it needs a full SSN or a photo ID.",
  verification_failed_keyed_match: 'The details typed did not match Stripe\'s records; check them or continue with Stripe.',
  verification_document_name_mismatch: "The name on the document did not match the name on the account.",
  verification_document_expired: 'The document that was uploaded has expired.',
  verification_document_failed_greyscale: 'The document photo must be in colour.',
  verification_failed_address_match: 'The address did not match Stripe\'s records.',
  verification_failed_id_number_match: 'The ID number did not match Stripe\'s records.',
  verification_failed_residential_address: 'The address given must be a home address, not a business one.',
  verification_requires_additional_memberships: 'Stripe needs more people on the account, such as owners or directors.',
  invalid_address_po_box_not_allowed: 'A P.O. box cannot be used as the address.',
  invalid_dob_age_under_minimum: 'The date of birth is below the minimum age.',
  invalid_tos_acceptance: 'The terms of service acceptance was not valid.',
};
const GENERAL_REQUIREMENT_PROBLEM = 'Stripe could not verify part of your details.';

export function plainRequirementProblems(errors) {
  const lines = [];
  for (const error of Array.isArray(errors) ? errors : []) {
    if (!error || typeof error.code !== 'string') continue;
    const line = PLAIN_REQUIREMENT_PROBLEMS[error.code] || GENERAL_REQUIREMENT_PROBLEM;
    if (!lines.includes(line)) lines.push(line);
  }
  return lines;
}
