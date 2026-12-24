// #2928: when Stripe needs something our own payout forms never collect (a
// full SSN/ITIN, an ID document...), the person is handed to Stripe's own
// onboarding step, so that data goes from their browser straight to Stripe.
// This module is the shared UI for that step on both the seller and builder
// payout panels. Copy says what the person sees; nothing internal.
import { startSellerStripeStep, startBuilderStripeStep } from './api.js';

// True when Stripe has just sent the person back (the return/refresh URL we
// gave it carries ?stripe=...). The panel then re-reads Stripe's view once,
// and the marker is dropped from the address bar so a reload doesn't repeat it.
export function consumeStripeReturnMarker() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (!params.get('stripe')) return false;
    params.delete('stripe');
    params.delete('role');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    return true;
  } catch {
    return false;
  }
}

// #5228: which payout panel Stripe sent the person back to ('seller' or 'builder'), or null when this load is not a
// return from Stripe. It only reads the address: the panel that opens consumes the marker when it re-reads Stripe.
export function stripeReturnRole(search) {
  try {
    const params = new URLSearchParams(search ?? window.location.search);
    if (!params.get('stripe')) return null;
    return params.get('role') === 'builder' ? 'builder' : 'seller';
  } catch {
    return null;
  }
}

// #5228: Stripe checks what it was given after a submit or its own step, and that can take a few minutes. While it does,
// the account is `pending` and nothing is asked of the person.
export function isStripeChecking(account) {
  return !!account && !!account.configured && !!account.connected && account.status === 'pending';
}

export const STRIPE_CHECKING_TEXT = 'Stripe is checking your details. Nothing more is needed from you right now.';

// While Stripe is checking, the open panel asks again a few times, further apart each time (about two minutes in all),
// and hands the first answer that is no longer "checking" to onSettled. It stops when the panel is gone (isStale) and
// after the last delay; a failed read is just the next wait. Returns a function that stops it.
export const STRIPE_CHECK_DELAYS_MS = [4000, 8000, 15000, 30000, 60000];
export function watchStripeCheck({ read, isStale, onSettled, delays = STRIPE_CHECK_DELAYS_MS, setTimer = setTimeout }) {
  let stopped = false;
  let step = 0;
  const tick = async () => {
    if (stopped || isStale()) return;
    let account = null;
    try { account = await read(); } catch { /* asked again at the next delay */ }
    if (stopped || isStale()) return;
    if (account && !isStripeChecking(account)) { onSettled(account); return; }
    step += 1;
    if (step < delays.length) setTimer(tick, delays[step]);
  };
  if (delays.length > 0) setTimer(tick, delays[0]);
  return () => { stopped = true; };
}

// The list shown to the person: only what our own form can fix. Items only
// Stripe collects are covered by the step below instead of being listed raw.
export function ownRequirementsDue(account) {
  const stripeOnly = new Set(account.stripeStepRequirements || []);
  return (account.requirementsCurrentlyDue || []).filter((item) => !stripeOnly.has(item));
}

// #5228 (leaf 4): whether the business's legal name or EIN is among what Stripe still needs. The short "Correct business name or
// EIN" form is offered then (the same two names as the server's BUSINESS_DETAIL_REQUIREMENTS).
export function businessDetailsDue(account) {
  return !!account && (account.requirementsCurrentlyDue || []).some((item) => item === 'company.name' || item === 'company.tax_id');
}

// Whether Stripe's own step is what the person has to do now (not just coming up later): the same test the prompt uses.
// #5228 (leaf 4): also when Stripe reports a check it failed and something is due, whatever the status reads: a fresh EIN mismatch
// arrives as `requirements_due` with the failed check listed, and Stripe's page is one of the two ways to settle it.
export function stripeStepIsDue(account) {
  if (!account) return false;
  const problemWithSomethingDue = (account.requirementProblems || []).length > 0 && (account.requirementsCurrentlyDue || []).length > 0;
  return !!((account.stripeStepRequirements && account.stripeStepRequirements.length > 0) || account.status === 'action_needed' || problemWithSomethingDue);
}

// Replaces any earlier prompt in `host` with a fresh one when Stripe needs
// its own step; adds nothing otherwise.
export function syncStripeStepPrompt(host, role, account) {
  host.querySelector('.stripe-step-prompt')?.remove();
  // #5228: an account Stripe has flagged always gets the way to Stripe, even when our stored list is empty
  // (the link route re-reads Stripe first and says so if nothing is due).
  const dueNow = stripeStepIsDue(account);
  // Early heads-up (#2928): Stripe will ask for more later. Same step, softer
  // copy, never a requirement; nothing else on the panel changes for it.
  const dueLater = !dueNow && !!(account && account.stripeStepEventuallyDue && account.stripeStepEventuallyDue.length > 0);
  if (!dueNow && !dueLater) return;
  const prompt = document.createElement('div');
  prompt.className = 'stripe-step-prompt';
  const text = document.createElement('div');
  text.className = 'settings-empty-note';
  text.textContent = dueNow
    ? 'Stripe needs a bit more information to verify your account. You will finish this on Stripe, then come back here.'
    : 'Stripe will need a bit more information from you soon. You can finish it now on Stripe, then come back here.';
  prompt.appendChild(text);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'version-action-btn';
  button.textContent = 'Continue with Stripe';
  const status = document.createElement('div');
  status.className = 'settings-empty-note';
  status.setAttribute('role', 'status');
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = '';
    status.classList.remove('error');
    try {
      const { url } = await (role === 'builder' ? startBuilderStripeStep() : startSellerStripeStep());
      window.location.assign(url);
    } catch (err) {
      status.textContent = err.message || 'Couldn\'t open Stripe right now. Try again.';
      status.classList.add('error');
      button.disabled = false;
    }
  });
  prompt.appendChild(button);
  prompt.appendChild(status);
  host.appendChild(prompt);
}
