// #5228: while Stripe is only checking what it was given, the account is `pending` (nothing is asked of the person), not
// `action_needed`. Anything Stripe actually asks for, or a real stop, reads as before.
import { describe, expect, it } from 'vitest';
import { deriveStripeOnboardingStatus } from './index.js';

const account = (requirements, enabled = false) => ({ requirements, charges_enabled: enabled, payouts_enabled: enabled });

describe('deriveStripeOnboardingStatus while Stripe is checking', () => {
  it('is pending for a pending verification or a review with nothing due', () => {
    expect(deriveStripeOnboardingStatus(account({ disabled_reason: 'requirements.pending_verification', currently_due: [], pending_verification: ['company.tax_id'] }))).toBe('pending');
    expect(deriveStripeOnboardingStatus(account({ disabled_reason: 'under_review', currently_due: [] }))).toBe('pending');
    expect(deriveStripeOnboardingStatus(account({ disabled_reason: 'requirements.pending_verification' }))).toBe('pending');
  });
  it('is still action_needed when something is due or past due alongside it', () => {
    expect(deriveStripeOnboardingStatus(account({ disabled_reason: 'requirements.pending_verification', currently_due: ['company.tax_id'] }))).toBe('action_needed');
    expect(deriveStripeOnboardingStatus(account({ disabled_reason: 'under_review', currently_due: [], past_due: ['person_x.id_number'] }))).toBe('action_needed');
  });
  it('leaves every other answer as it was', () => {
    expect(deriveStripeOnboardingStatus(account({ disabled_reason: 'requirements.past_due', currently_due: ['individual.id_number'] }))).toBe('action_needed');
    expect(deriveStripeOnboardingStatus(account({ disabled_reason: 'rejected.fraud', currently_due: [] }))).toBe('action_needed');
    expect(deriveStripeOnboardingStatus(account({ disabled_reason: null, currently_due: ['external_account'] }))).toBe('requirements_due');
    expect(deriveStripeOnboardingStatus(account({ disabled_reason: null, currently_due: [] }, true))).toBe('complete');
    expect(deriveStripeOnboardingStatus(account({ disabled_reason: null, currently_due: [] }))).toBe('pending');
  });
});
