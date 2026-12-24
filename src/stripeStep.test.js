// #5228: the pieces of the Stripe step that need no page: which panel a return from Stripe opens, when an account counts as
// "Stripe is checking", and the watch that asks again while it is.
import { describe, expect, it } from 'vitest';
import { stripeReturnRole, stripeStepIsDue, isStripeChecking, watchStripeCheck, STRIPE_CHECK_DELAYS_MS } from './stripeStep.js';

const checking = { configured: true, connected: true, status: 'pending' };

describe('stripeReturnRole', () => {
  it('names the panel Stripe sent the person back to', () => {
    expect(stripeReturnRole('?stripe=return&role=seller')).toBe('seller');
    expect(stripeReturnRole('?stripe=refresh&role=builder')).toBe('builder');
    expect(stripeReturnRole('?stripe=return')).toBe('seller');
  });
  it('is null on any other load', () => {
    expect(stripeReturnRole('')).toBeNull();
    expect(stripeReturnRole('?role=builder')).toBeNull();
  });
});

describe('isStripeChecking', () => {
  it('is true only for a connected account whose status is pending', () => {
    expect(isStripeChecking(checking)).toBe(true);
    expect(isStripeChecking({ ...checking, status: 'action_needed' })).toBe(false);
    expect(isStripeChecking({ ...checking, status: 'complete' })).toBe(false);
    expect(isStripeChecking({ ...checking, connected: false })).toBe(false);
    expect(isStripeChecking(null)).toBe(false);
  });
});

// A hand-cranked timer: each call to run() fires the one pending tick and waits for it.
function crank() {
  const pending = [];
  const delays = [];
  return {
    setTimer: (fn, ms) => { pending.push(fn); delays.push(ms); },
    delays,
    waiting: () => pending.length,
    run: async () => { await pending.shift()(); },
  };
}

describe('watchStripeCheck', () => {
  it('asks again at each delay and hands over the first answer that is no longer checking', async () => {
    const timer = crank();
    const answers = [checking, checking, { ...checking, status: 'complete' }];
    const settled = [];
    watchStripeCheck({ read: async () => answers.shift(), isStale: () => false, onSettled: (a) => settled.push(a), setTimer: timer.setTimer });
    await timer.run();
    await timer.run();
    expect(settled).toEqual([]);
    await timer.run();
    expect(settled).toEqual([{ ...checking, status: 'complete' }]);
    expect(timer.waiting()).toBe(0);
    expect(timer.delays).toEqual(STRIPE_CHECK_DELAYS_MS.slice(0, 3));
  });

  it('stops after the last delay, and a failed read is only the next wait', async () => {
    const timer = crank();
    let reads = 0;
    const settled = [];
    watchStripeCheck({
      read: async () => { reads += 1; if (reads === 1) throw new Error('offline'); return checking; },
      isStale: () => false, onSettled: (a) => settled.push(a), setTimer: timer.setTimer,
    });
    while (timer.waiting() > 0) await timer.run();
    expect(reads).toBe(STRIPE_CHECK_DELAYS_MS.length);
    expect(settled).toEqual([]);
  });

  it('asks nothing once the panel is gone, and nothing after it is stopped', async () => {
    const gone = crank();
    let reads = 0;
    watchStripeCheck({ read: async () => { reads += 1; return checking; }, isStale: () => true, onSettled: () => {}, setTimer: gone.setTimer });
    await gone.run();
    expect(reads).toBe(0);
    expect(gone.waiting()).toBe(0);

    const stopped = crank();
    const stop = watchStripeCheck({ read: async () => { reads += 1; return checking; }, isStale: () => false, onSettled: () => {}, setTimer: stopped.setTimer });
    stop();
    await stopped.run();
    expect(reads).toBe(0);
  });
});

// #5492: the one test that says whether Stripe's own step is what is due now.
describe('stripeStepIsDue', () => {
  it('is due when Stripe lists something only it collects, or has flagged the account', () => {
    expect(stripeStepIsDue({ stripeStepRequirements: ['x'] })).toBe(true);
    expect(stripeStepIsDue({ status: 'action_needed' })).toBe(true);
  });
  it('is not due for an account with nothing for Stripe, or none at all', () => {
    expect(stripeStepIsDue({ stripeStepRequirements: [], status: 'requirements_due' })).toBe(false);
    expect(stripeStepIsDue(null)).toBe(false);
  });
  // #5228 (leaf 4): what Stripe's test mode answers for a fresh EIN mismatch: a failed check, the EIN due, the status only "needs more".
  it('is due when Stripe reports a failed check and something is due, whatever the status reads', () => {
    const mismatch = { status: 'requirements_due', stripeStepRequirements: [], requirementsCurrentlyDue: ['company.tax_id'], requirementProblems: ['Stripe could not match the tax number (EIN)...'] };
    expect(stripeStepIsDue(mismatch)).toBe(true);
    expect(stripeStepIsDue({ ...mismatch, requirementProblems: [] })).toBe(false);
    expect(stripeStepIsDue({ ...mismatch, requirementsCurrentlyDue: [] })).toBe(false);
  });
});
