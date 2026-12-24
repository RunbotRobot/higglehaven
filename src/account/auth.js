// #2554 (part of #2504/#2500's src/main.js module split, see #2503's design
// comment for the full dependency map): login/signup/verify/session flow,
// extracted wholesale from src/main.js. Two notes on cross-module coupling
// the design pass didn't fully anticipate:
// - ensureBuilderIdentity/ensureSellerIdentity/ensureShopperIdentity
//   (account/identity.js, #2555) call requireLogin/requireVerification
//   below, hence those two exports; resetLocalSessionState below needs to
//   reset their own builderIdentityFlowPromise/sellerIdentityFlowPromise
//   guards in turn, hence the resetIdentityFlowPromises() import from
//   account/identity.js.
// - hasVerifiedSession (Shop-mode presence-reporting guard, now in
//   src/shop/presenceAndContent.js, #2626) reads both currentAuthUser
//   (exported below) and its own accountSessionEnding flag, which the
//   delete-account flow below needs to set — hence the
//   setAccountSessionEnding() import from shop/presenceAndContent.js.
// Zero behavior change otherwise.
import { verificationMailNotice } from './verificationMailCopy.js'; // #5401
import { quietLoadingScreen, resumeLoadingScreen } from '../ui/loadingStages.js';
import {
  signUp, logIn, logOut, deleteAccount, exportMyData, changePassword, signOutOtherDevices,
  fetchCurrentUser, fetchShippingDestination, requestPasswordReset, resetPassword, verifyEmail, undoEmailChange,
  resendVerificationEmail, changeEmail, ageAttest, cardSetupIntent,
  confirmCard, reportCardRefusal, startDiditVerification, fetchDiditVerificationStatus,
  getTurnstileSitekey,
  setSessionEndedHandler,
  setAdultGateHandler,
} from '../api.js';
import { openModalA11y, closeModalA11y } from '../ui/modal.js';
import { showNotice } from '../ui/noticeModal.js';
import { confirmDestructive } from '../ui/confirmModal.js';
import { currentMode, setBuilderId, setSellerId } from '../world/state.js';
import { loadStripeJs, loadTurnstileJs, START_MODE_KEY } from '../main.js';
import { setAccountSessionEnding } from '../shop/presenceAndContent.js';
import { resetIdentityFlowPromises } from './identity.js';
import { describeCardRefusal, VERIFY_INTRO, VERIFY_INTRO_PROOF_ONLY, CARD_STEP_INTRO, ID_INSTEAD_LABEL } from './cardVerifyCopy.js';
import { adoptAccountLoadingTips } from '../ui/loadingTipPrefs.js';
import { adoptAccountFirstHints } from '../ui/firstVisitHints.js';
import { loadShippingDestination } from '../shop/shippingDestination.js';
import { dateText } from '../dateText.js';
import { mountLegalLinks } from '../ui/legalLinks.js';

export async function requireLogin(view = 'signup', hint) {
  if (currentAuthUser) return currentAuthUser;
  // #5655: when the start-up check could not be made, ask once more; if it still cannot be, say so instead of opening on Sign up
  // (which reads as the account being gone). Try again in that panel asks again.
  if (authCheckFailed) await refreshCurrentUser();
  if (currentAuthUser) return currentAuthUser;
  if (authCheckFailed) {
    openAuthModal(view);
    showAuthUnreachable();
    const retried = await waitForAuthResult();
    closeAuthModal();
    return retried;
  }
  openAuthModal(view);
  // openAuthModal itself clears any status text, so this has to come
  // after — a plain, neutral message (no error/success styling) saying
  // *why* a login wall just appeared, rather than leaving a first-time
  // visitor to guess.
  if (hint) setAuthStatus(hint);
  const user = await waitForAuthResult();
  closeAuthModal();
  return user;
}

// docs/SPEC.md §6 / #556: age attestation plus credit-card (or eventual
// government-ID, #589) verification, required to build or sell — owner
// decision (Control Room, 2026-09-09): "force everyone through the new
// gates, no grandfathering in," so this applies to every account,
// including ones that logged in before this existed, not just brand-new
// signups. Modeled closely on #auth-modal/#checkout-modal's own
// open/wait/close pattern just above/below, but with no "just dismiss it"
// escape — the only way out of #verify-modal that isn't clearing the gate
// is logging out entirely (see verifyLogoutBtn below), since this app has
// no unverified-but-logged-in state a Build/Sell session can sit in.
let pendingVerifyResolvers = [];
function notifyVerifyResult(user) {
  const resolvers = pendingVerifyResolvers;
  pendingVerifyResolvers = [];
  for (const resolve of resolvers) resolve(user);
}
function waitForVerifyResult() {
  return new Promise((resolve) => pendingVerifyResolvers.push(resolve));
}

const verifyModalEl = document.getElementById('verify-modal');
const verifyAgeStepEl = document.getElementById('verify-age-step');
mountLegalLinks(document.getElementById('auth-signup-legal-links')); // #4983: Terms and Privacy, once the pages may be shown
const verifyAgeAttestInput = document.getElementById('verify-age-attest');
const verifyCardStepEl = document.getElementById('verify-card-step');
const verifyCardFormEl = document.getElementById('verify-card-form');
const verifyCardElementEl = document.getElementById('verify-card-element');
const verifyStatusEl = document.getElementById('verify-status');
const verifyContinueBtn = document.getElementById('verify-continue-btn');
const verifyIdInsteadBtn = document.getElementById('verify-id-instead-btn');
const verifyLogoutBtn = document.getElementById('verify-logout-btn');
// #3565: the modal's copy lives in cardVerifyCopy.js.
const verifyIntroEl = document.getElementById('verify-modal-intro');
verifyIntroEl.textContent = VERIFY_INTRO;
document.getElementById('verify-card-intro').textContent = CARD_STEP_INTRO;
verifyIdInsteadBtn.textContent = ID_INSTEAD_LABEL;

function setVerifyStatus(text, type) {
  verifyStatusEl.textContent = text || '';
  verifyStatusEl.classList.toggle('error', type === 'error');
}

let verifyCardElement = null;
// Set once card-setup-intent resolves for the currently-open card step —
// `simulated: true` (Stripe not configured on this deployment, see
// handleCardSetupIntent's own comment in worker/index.js) means there's no
// card element to mount at all; the Continue button goes straight to
// confirmCard(null).
let verifyStripeSetup = null;
// The same Stripe.js instance that created verifyCardElement, reused for
// confirmCardSetup below -- Stripe.js requires the exact same instance for
// both (a second `Stripe(publishableKey)` call creates a distinct object
// even with an identical key), or confirmCardSetup rejects with "Please
// use the same instance of `Stripe`...". Found live (owner report,
// 2026-10-28): calling Stripe(...) fresh in both enterVerifyCardStep and
// the click handler below hit exactly this.
let verifyStripeInstance = null;
// #4478: set when the card step failed to load, so Continue reads Try again and loads it again.
let verifyRetryLoad = false;
const CARD_FORM_LOAD_FAILED = "The card form couldn't load. You were not charged. Try again, or verify with an ID instead.";

async function enterVerifyCardStep() {
  verifyAgeStepEl.hidden = true;
  verifyCardStepEl.hidden = false;
  verifyContinueBtn.disabled = true;
  setVerifyStatus('Loading verification form…');
  try {
    verifyStripeSetup = await cardSetupIntent();
    if (verifyStripeSetup.simulated) {
      // #2862: only the real-card-only parts hide here now -- verifyCardStepEl
      // itself (and verifyIdInsteadBtn inside it) stays visible so the ID
      // alternative is still offered even when there's no real card form to
      // show (this deployment not configuring Stripe at all, same as this
      // test environment always does -- see #2859's own comment on that).
      verifyCardFormEl.hidden = true;
      verifyContinueBtn.textContent = 'Verify (dev mode)';
    } else {
      verifyCardFormEl.hidden = false;
      const Stripe = await loadStripeJs();
      verifyStripeInstance = Stripe(verifyStripeSetup.publishableKey);
      const elements = verifyStripeInstance.elements();
      // disableLink: Link's saved-card badge offers a card this form does not confirm (#5247)
      verifyCardElement = elements.create('card', { disableLink: true });
      verifyCardElement.mount(verifyCardElementEl);
      verifyContinueBtn.textContent = 'Verify card';
    }
    setVerifyStatus('');
    verifyContinueBtn.disabled = false;
  } catch (err) {
    // #4478: this modal has no Escape and Continue was left disabled, so a card form that failed to load (or a
    // refused set-up) was a dead end. Say what happened in fixed words (never the loader's own text), and turn
    // Continue into Try again; the ID route below stays offered.
    setVerifyStatus((err && err.code && err.message) || CARD_FORM_LOAD_FAILED, 'error');
    verifyCardFormEl.hidden = true;
    verifyContinueBtn.textContent = 'Try again';
    verifyContinueBtn.disabled = false;
    verifyRetryLoad = true;
  }
}

function openVerifyModal(user) {
  verifyRetryLoad = false;
  verifyStripeSetup = null;
  verifyStripeInstance = null;
  verifyAgeAttestInput.checked = false;
  verifyCardStepEl.hidden = true;
  if (verifyCardElement) { verifyCardElement.unmount(); verifyCardElement = null; }
  setVerifyStatus('');
  verifyModalEl.classList.add('visible');
  // #1731: no `closeFn` here, deliberately — see this modal's own "no
  // escape" design comment above. Passing one would wire the shared
  // Escape handler to close this modal like any other, which is exactly
  // the bug: the only way out is verifyLogoutBtn (logging out), not
  // Escape. Tab-focus-trapping is unaffected since it only depends on
  // activeModalEl, not activeModalCloseFn.
  openModalA11y(verifyModalEl, null);
  // The intro matches what is on the screen: both things when the tick is shown, only the proof when
  // the account already gave it at sign-up (#3734).
  verifyIntroEl.textContent = user.ageAttested ? VERIFY_INTRO_PROOF_ONLY : VERIFY_INTRO;
  if (!user.ageAttested) {
    verifyAgeStepEl.hidden = false;
    verifyContinueBtn.textContent = 'Continue';
    verifyContinueBtn.disabled = false;
  } else {
    enterVerifyCardStep();
  }
}

function closeVerifyModal() {
  verifyModalEl.classList.remove('visible');
  closeModalA11y(verifyModalEl);
  if (verifyCardElement) { verifyCardElement.unmount(); verifyCardElement = null; }
  // #2862: this modal can resolve via the card path while an ID-verification
  // poll (started from verifyIdInsteadBtn below) is still in flight -- stop
  // it so a later "approved" tick doesn't fire against a modal that already
  // closed.
  stopDiditPoll();
}

verifyContinueBtn.addEventListener('click', async () => {
  if (!verifyAgeStepEl.hidden) {
    if (!verifyAgeAttestInput.checked) {
      setVerifyStatus('Confirm you meet the age requirement.', 'error');
      return;
    }
    verifyContinueBtn.disabled = true;
    setVerifyStatus('');
    try {
      const user = await ageAttest();
      currentAuthUser = user;
      if (user.trustTier !== 'none') { notifyVerifyResult(user); return; }
      await enterVerifyCardStep();
    } catch (err) {
      setVerifyStatus(err.message || 'Couldn\'t confirm age.', 'error');
      verifyContinueBtn.disabled = false;
    }
    return;
  }

  if (verifyRetryLoad) {
    verifyRetryLoad = false;
    await enterVerifyCardStep();
    return;
  }

  verifyContinueBtn.disabled = true;
  setVerifyStatus('Verifying…');
  let setupIntentId = null;
  try {
    if (!verifyStripeSetup?.simulated) {
      const result = await verifyStripeInstance.confirmCardSetup(verifyStripeSetup.clientSecret, {
        payment_method: { card: verifyCardElement },
      });
      // #3565: never Stripe's own sentence alone.
      if (result.error) {
        // #3565: record Stripe's refusal for support; never waits, never throws.
        reportCardRefusal(result.error);
        throw new Error(describeCardRefusal(result.error));
      }
      setupIntentId = result.setupIntent.id;
    }
    const user = await confirmCard(setupIntentId);
    currentAuthUser = user;
    notifyVerifyResult(user);
  } catch (err) {
    setVerifyStatus(err.message || 'Card verification failed.', 'error');
    // #5646: a card that was saved and then not accepted here (a debit or prepaid card, or one already used for another account)
    // has used up its set-up. Stripe takes one card per set-up (a second confirm answers `setup_intent_unexpected_state`; asked of
    // its test mode by e2e/verify-card-refusal-real-stripe.test.mjs), so the next card a person typed was refused with "couldn't
    // be verified" however good it was, until they reloaded. A fresh set-up is fetched; what the person just read stays.
    if (setupIntentId) await renewVerifyCardSetup();
    verifyContinueBtn.disabled = false;
  }
});

// Fetches a fresh card set-up after one was used up, keeping the card field (cleared for the next card) and the message on screen.
// If that cannot be done, the step is loaded afresh on the next press (Try again), as when the form fails to load (#4478).
async function renewVerifyCardSetup() {
  try {
    const fresh = await cardSetupIntent();
    if (fresh.simulated) throw new Error('no card set-up');
    verifyStripeSetup = fresh;
    verifyCardElement?.clear?.();
  } catch {
    if (verifyCardElement) { verifyCardElement.unmount(); verifyCardElement = null; }
    verifyCardFormEl.hidden = true;
    verifyContinueBtn.textContent = 'Try again';
    verifyRetryLoad = true;
  }
}

verifyLogoutBtn.addEventListener('click', async () => {
  verifyLogoutBtn.disabled = true;
  await logOut().catch(() => {});
  currentAuthUser = null;
  verifyLogoutBtn.disabled = false;
  closeVerifyModal();
  notifyVerifyResult(null);
});

// #2862: the alternative this modal's own intro text promises but never
// offered -- same startDiditVerification()/poll flow authVerifyIdBtn below
// already uses, just resolving this modal's own waitForVerifyResult()
// instead of refreshing the Account panel.
verifyIdInsteadBtn.addEventListener('click', async () => {
  setVerifyStatus('');
  verifyIdInsteadBtn.disabled = true;
  try {
    const { url } = await startDiditVerification();
    window.open(url, '_blank', 'noopener');
    setVerifyStatus('Complete verification in the new tab, then come back here.');
    pollDiditVerificationStatus(setVerifyStatus, () => {
      if (currentAuthUser && currentAuthUser.trustTier !== 'none') notifyVerifyResult(currentAuthUser);
    });
  } catch (err) {
    // #2882: startDiditVerification can 400 ("already ID-verified") when the
    // server reconciles a stale-but-actually-approved session as a side
    // effect of this very call -- trust_tier is already raised server-side
    // by the time this throws, so re-check the real current user instead of
    // assuming the error means nothing changed (this modal has no other
    // escape but logout, see its own "no escape" comment above).
    try {
      const refreshed = await fetchCurrentUser();
      currentAuthUser = refreshed;
      if (refreshed.trustTier !== 'none') { notifyVerifyResult(refreshed); return; }
    } catch { /* fall through to showing the original error below */ }
    setVerifyStatus(err.message || 'Couldn\'t start government-ID verification.', 'error');
  } finally {
    verifyIdInsteadBtn.disabled = false;
  }
});

// Blocks until `user` (already logged in) has cleared the age-attestation
// + credit-card gate above, resolving with the updated, verified user — or
// null if they logged out instead of clearing it (see verifyLogoutBtn).
// Already-verified users resolve immediately without ever showing the
// modal.
// #5150: one step open at a time. The account window's own close can raise the same step (below) while a caller
// already has it open, and two callers must share one prompt, not stack two.
let verificationStepPromise = null;
let adultGateRefusedThisLoad = false;
export async function requireVerification(user) {
  if (user.ageAttested && user.trustTier !== 'none') return user;
  if (verificationStepPromise) return verificationStepPromise;
  verificationStepPromise = (async () => {
    // #5180: while the step is up it is the only message; the opening screen behind it says nothing (it would still read
    // "Checking if you're signed in" while the step is exactly that). The words come back once the step is done.
    quietLoadingScreen();
    openVerifyModal(user);
    const result = await waitForVerifyResult();
    closeVerifyModal();
    resumeLoadingScreen();
    // #5150: an unverified account that reloaded the page had its world reads refused (they start before the account is
    // known). Now that the step is cleared, load the world again rather than leave it half drawn.
    if (result && adultGateRefusedThisLoad) { try { window.location.reload(); } catch { /* not a browser */ } }
    return result;
  })();
  try { return await verificationStepPromise; } finally { verificationStepPromise = null; }
}

export let currentAuthUser = null;
// #5655: true when the last start-up sign-in check could not be made (a 5xx or no connection, not the 200 { user: null } that means signed out).
let authCheckFailed = false;

// #4577: a call answered "Not authenticated" while this page believed a person was signed in means the session
// ended. Fold to signed-out and open the sign-in form with a plain sentence; signing back in closes it and the
// page is where it was, so whatever failed can simply be tried again. Once per ending (the shop's polls all fail
// together), and never for a visitor who was not signed in. A different account signing in resets what the old one
// left behind, as logging out does (#432).
let sessionEndedPromptOpen = false;
setSessionEndedHandler(() => {
  if (!currentAuthUser || sessionEndedPromptOpen) return;
  sessionEndedPromptOpen = true;
  const previous = currentAuthUser;
  currentAuthUser = null;
  refreshAccountAuthUI();
  requireLogin('login', 'Your session ended. Sign in again to keep going.').then((user) => {
    sessionEndedPromptOpen = false;
    if (user && user.email !== previous.email) resetLocalSessionState();
  });
});

// #5150: a call refused by the server's adult gate means this account has not cleared the card-or-ID step (an old
// tab, a session opened before the rule). Show the same step the screens show, once; completing it needs no new sign-in.
setAdultGateHandler((body, url = '') => {
  // A refused read of the world itself (catalog, landlets, world) means the world did not load: once the step is cleared the
  // page loads it again. Other refused reads (the shipping address, a person's avatar) refetch on their own.
  if (/\/api\/(catalog|landlets|world)(\?|$)/.test(url)) adultGateRefusedThisLoad = true;
  if (!currentAuthUser) return;
  // A refusal can arrive after the step was cleared (a read sent while the form was open): the page already knows the
  // account is verified, so a late answer must not open the step again.
  if (currentAuthUser.ageAttested && currentAuthUser.trustTier !== 'none') return;
  requireVerification({ ...currentAuthUser, ageAttested: body.ageAttested === true, trustTier: body.trustTier ?? 'none' }).catch(() => {});
});

export function setCurrentAuthUser(user) {
  currentAuthUser = user;
}
let pendingResetToken = null;
// Resolved by exactly one of: a successful login/signup (notifyAuthResult
// is called with the new user from both submit handlers below), or
// dismissing the modal without either (authCloseBtn calls it with null).
// This is what lets ensureBuilderIdentity/ensureSellerIdentity block on
// "the user just logged in, or gave up" regardless of which of those two
// forms — or neither — they actually used.
let pendingAuthResolvers = [];
function notifyAuthResult(user) {
  const resolvers = pendingAuthResolvers;
  pendingAuthResolvers = [];
  for (const resolve of resolvers) resolve(user);
}
function waitForAuthResult() {
  return new Promise((resolve) => pendingAuthResolvers.push(resolve));
}
const accountAuthBtn = document.getElementById('account-auth-btn');
const authModalEl = document.getElementById('auth-modal');
const authModalTitle = document.getElementById('auth-modal-title');
const authCloseBtn = document.getElementById('auth-close-btn');
const authLoggedOutEl = document.getElementById('auth-logged-out');
const authLoggedInEl = document.getElementById('auth-logged-in');
const authTabBtns = [...document.querySelectorAll('.auth-tab-btn')];
const authTabsEl = document.getElementById('auth-tabs');
const authForms = {
  login: document.getElementById('auth-login-form'),
  signup: document.getElementById('auth-signup-form'),
  forgot: document.getElementById('auth-forgot-form'),
  reset: document.getElementById('auth-reset-form'),
};
const authStatusEl = document.getElementById('auth-status');
const authUnreachableEl = document.getElementById('auth-unreachable');
const authUnreachableRetryBtn = document.getElementById('auth-unreachable-retry-btn');
const authAccountEmailEl = document.getElementById('auth-account-email');
const authAccountSuspensionEl = document.getElementById('auth-account-suspension');
const authAccountVerifiedEl = document.getElementById('auth-account-verified');
const authAccountTrustTierEl = document.getElementById('auth-account-trust-tier');
const authVerifyIdBtn = document.getElementById('auth-verify-id-btn');
const authVerifyCardBtn = document.getElementById('auth-verify-card-btn'); // #5150
const authResendVerifyBtn = document.getElementById('auth-resend-verify-btn');
const authLogoutBtn = document.getElementById('auth-logout-btn');

function setAuthStatus(text, type) {
  authStatusEl.textContent = text || '';
  authStatusEl.classList.toggle('error', type === 'error');
  authStatusEl.classList.toggle('success', type === 'success');
}

const AUTH_VIEW_TITLES = {
  login: 'Log in',
  signup: 'Sign up',
  forgot: 'Reset password',
  reset: 'Reset password',
};

// 'reset' is deliberately not one of the tab-switchable views (no
// .auth-tab-btn targets it) — it's only ever entered programmatically, via
// a password-reset email link (see the DOMContentLoaded handler below),
// never something a user taps into on their own.
// #5655: the door when the sign-in check could not be made: one plain sentence and Try again, no forms, no Sign up.
function showAuthUnreachable() {
  for (const form of Object.values(authForms)) form.hidden = true;
  authTabsEl.hidden = true;
  authUnreachableEl.hidden = false;
  authModalTitle.textContent = "Can't reach higglehaven";
  setAuthStatus('');
}
authUnreachableRetryBtn.addEventListener('click', async () => {
  authUnreachableRetryBtn.disabled = true;
  setAuthStatus('');
  try {
    await refreshCurrentUser();
    if (currentAuthUser) { notifyAuthResult(currentAuthUser); return; }
    if (authCheckFailed) { setAuthStatus("Still can't reach higglehaven. Try again in a moment.", 'error'); return; }
    // The check was made and nobody is signed in: the ordinary door.
    showAuthView('login');
  } finally {
    authUnreachableRetryBtn.disabled = false;
  }
});

function showAuthView(view) {
  authUnreachableEl.hidden = true;
  for (const [name, form] of Object.entries(authForms)) form.hidden = name !== view;
  for (const btn of authTabBtns) {
    btn.classList.toggle('active', btn.dataset.authView === view);
    btn.setAttribute('aria-pressed', String(btn.dataset.authView === view));
  }
  // #3694 (part of #3547): the forgot and reset views are not a Log in or a
  // Sign up, so the tab strip (with neither pill selected) is not shown on
  // them; the forgot view has its own "Back to log in" link.
  authTabsEl.hidden = view === 'forgot' || view === 'reset';
  authModalTitle.textContent = AUTH_VIEW_TITLES[view];
  setAuthStatus('');
  // Back to masked every time this view is (re)entered — form.reset()
  // (called after a successful signup) only resets values, not the type
  // attribute a toggle tap changes, so without this the field could still
  // read as plain-text on a later visit despite being empty again.
  setPasswordToggleState(authSignupPasswordInput, authSignupPasswordToggleBtn, false);
  setPasswordToggleState(authLoginPasswordInput, authLoginPasswordToggleBtn, false);
  // #2941: fire-and-forget, never awaited here -- entering the signup view
  // must never be delayed by a slow/failed Turnstile load, matching the
  // backend's own fail-open rule. ensureTurnstileWidget swallows its own
  // errors for exactly this reason.
  if (view === 'signup') ensureTurnstileWidget();
}

// #2941: sitekey is fetched once and cached (null means either not
// configured on this deployment or the lookup itself failed -- treated
// identically, per getTurnstileSitekey's own comment) rather than
// re-fetched every time the signup view is opened.
let turnstileSitekeyPromise = null;
let turnstileWidgetId = null;
async function ensureTurnstileWidget() {
  if (turnstileWidgetId !== null) {
    // #2941: a token expires a few minutes after it's issued (Cloudflare's
    // own documented behavior) -- resetting on every re-entry to this view
    // means a signup attempt long after the modal was first opened isn't
    // silently submitted with a stale, already-expired token.
    window.turnstile?.reset(turnstileWidgetId);
    return;
  }
  if (!turnstileSitekeyPromise) turnstileSitekeyPromise = getTurnstileSitekey();
  const sitekey = await turnstileSitekeyPromise;
  if (!sitekey) return;
  try {
    const turnstile = await loadTurnstileJs();
    turnstileWidgetId = turnstile.render('#auth-signup-turnstile', { sitekey });
  } catch (error) {
    // #2941: a widget that never renders at all is exactly the "fails to
    // load" case the backend's own fail-open rule already covers --
    // getTurnstileToken() below just returns '' when there's no widget id,
    // same as an unresolved/expired one, so signup proceeds normally.
    console.error('Turnstile widget failed to load', error);
  }
}

// #2941: reads whatever the widget currently has, however incomplete --
// never awaited, never blocks the submit button on the challenge
// resolving. '' (not a resolved-but-empty token) when there's no widget
// at all (not configured, or failed to load) or it hasn't produced a
// token yet; the backend's own verifyTurnstileToken treats an empty
// token as "unverified," never as an error to surface to the user.
function getTurnstileToken() {
  return turnstileWidgetId !== null ? (window.turnstile?.getResponse(turnstileWidgetId) ?? '') : '';
}

// Found via backlog audit (#373): refreshAccountAuthUI's own async fetches
// had no re-entrancy guard, unlike the monotonic load-token pattern used
// everywhere else in this file for an async render that can be called
// again before its own fetch resolves (axisPreviewLoadToken,
// uploadFlowToken, friendsLoadToken above, ...). Reopening the account
// menu quickly, or a login -> logout -> login-as-different-account
// sequence within one round trip, could let an earlier, slower fetch
// resolve after a newer one and overwrite the panel with stale data from
// the wrong request.
let accountAuthLoadToken = 0;

function refreshAccountAuthUI() {
  const myLoadToken = ++accountAuthLoadToken;
  if (currentAuthUser) {
    accountAuthBtn.textContent = currentAuthUser.username;
    authLoggedOutEl.hidden = true;
    authLoggedInEl.hidden = false;
    authModalTitle.textContent = 'Account';
    authAccountEmailEl.textContent = currentAuthUser.email;
    // #2929: see this element's own HTML comment -- this is the one
    // reliable place a suspended account can actually read why/until-when/
    // how-to-dispute, since every other surface that would show it 403s.
    if (currentAuthUser.suspension) {
      const untilFormatted = dateText(currentAuthUser.suspension.gracePeriodEndsAt);
      authAccountSuspensionEl.textContent = `Your account has been suspended. Reason: ${currentAuthUser.suspension.reason}. This suspension is in effect ${untilFormatted ? `until ${untilFormatted} ` : ''}unless lifted sooner. To dispute this, contact our customer service team — they handle all suspension disputes and appeals.`;
      authAccountSuspensionEl.hidden = false;
    } else {
      authAccountSuspensionEl.hidden = true;
    }
    authAccountVerifiedEl.textContent = currentAuthUser.emailVerified ? '✓ Email verified' : 'Email not verified yet';
    authAccountVerifiedEl.classList.toggle('verified', currentAuthUser.emailVerified);
    authResendVerifyBtn.hidden = currentAuthUser.emailVerified;
    // docs/SPEC.md §6, #589 (sub-issue of #556): government-ID
    // verification via Didit is the higher trust tier, above the
    // credit-card tier — only offer the button while there's still
    // somewhere to go (not yet id_verified).
    const trustTierLabels = { none: 'Not verified yet', credit_card: 'Credit-card verified', id_verified: '✓ ID-verified' };
    authAccountTrustTierEl.textContent = trustTierLabels[currentAuthUser.trustTier] || '';
    authAccountTrustTierEl.classList.toggle('verified', currentAuthUser.trustTier === 'id_verified');
    authVerifyIdBtn.hidden = currentAuthUser.trustTier === 'id_verified';
    authVerifyCardBtn.hidden = currentAuthUser.trustTier !== 'none'; // #5150: the card step has a place to be done from
    // #1067: pollDiditVerificationStatus's own 5-minute-timeout copy
    // promises this "will pick up automatically next time you open your
    // account" — nothing here actually did that until now. Reconciles a
    // stalled-pending session (one the redirect/poll never resolved) the
    // same way pollDiditVerificationStatus itself does, fire-and-forget
    // with the same accountAuthLoadToken re-entrancy guard the rest of
    // this function uses. Cheap when there's nothing pending —
    // handleDiditVerificationStatus no-ops with no outbound Didit call in
    // that case.
    if (currentAuthUser.trustTier !== 'id_verified') {
      fetchDiditVerificationStatus().then(({ status }) => {
        if (myLoadToken !== accountAuthLoadToken) return; // superseded while loading
        if (status === 'approved') refreshCurrentUser();
      }).catch(() => {});
    }
  } else {
    accountAuthBtn.textContent = 'Log in / Sign up';
    authLoggedOutEl.hidden = false;
    authLoggedInEl.hidden = true;
  }
}

// #1730: armed each time the modal opens, disarmed by a login/signup
// success path right before its own closeAuthModal() call (see those
// handlers below) so this doesn't resolve pendingAuthResolvers with null
// just ahead of the real notifyAuthResult(currentAuthUser) call that
// follows. Everywhere else (Escape, the explicit × button, requireLogin's
// own post-wait close, logout) wants exactly this null-resolution, the same
// one authCloseBtn's handler used to perform by itself -- Escape never did,
// leaving waitForAuthResult() permanently unsettled and wedging every
// subsequent ensureBuilderIdentity/ensureSellerIdentity call for the rest
// of the session. Same fix shape #1679 already applied to the Friends-map/
// DM modal's own Escape gap.
let notifyNullOnAuthModalClose = true;

function openAuthModal(view = 'login') {
  if (!currentAuthUser) showAuthView(view);
  setAuthStatus('');
  notifyNullOnAuthModalClose = true;
  authModalEl.classList.add('visible');
  openModalA11y(authModalEl, closeAuthModal);
}

function closeAuthModal() {
  authModalEl.classList.remove('visible');
  closeModalA11y(authModalEl);
  if (notifyNullOnAuthModalClose) notifyAuthResult(null);
  // #5150 (owner report: a new account walked the world before the card-or-ID step): a page opened from an email link
  // (verify, reset, return from the ID provider) skips Shop's own entry gate so the link's message is not overwritten.
  // When that message is dismissed, the gate that was skipped is raised here for an account that has not cleared it.
  // Signing out stays the way out of the step, as everywhere else. Not while a password-reset link for another account is open
  // in the window: closing it unfinished would raise this account's step and signing out would lose the link.
  if (accountRecoveryFlowActive && !pendingResetToken && currentAuthUser && !(currentAuthUser.ageAttested && currentAuthUser.trustTier !== 'none')) {
    requireVerification(currentAuthUser).catch(() => {});
  }
}

// #2929: a suspended account's own /auth/me response carries a
// `suspension` field (deliberately -- see worker/lib/auth-routes.js's own
// handleMe comment), but refreshAccountAuthUI's banner only renders once
// the Account modal is actually opened. Without this, a suspended visitor
// who never happens to open it still has no way to learn why every other
// authenticated action they try is silently failing. Shown as a persistent
// in-app notice (#3359; it was a native alert(), which a browser that
// suppresses dialogs drops without a trace, leaving a suspended person with no
// explanation). Not an auto-opened Account modal: this file's
// openAuthModal/closeAuthModal pair drives a login-result-resolution flow
// (notifyAuthResult/pendingAuthResolvers) that a stray auto-open-then-close
// here could interfere with.
let suspensionAlertShown = false;

async function refreshCurrentUser() {
  // fetchCurrentUser now throws on a genuine backend/network failure
  // instead of returning null for it the same as "really logged out" (the
  // one case /auth/me itself already returns 200/{user: null} for — see
  // that function's own comment). Leaving currentAuthUser untouched on
  // failure means a transient error here can't make an already-logged-in
  // visitor's session appear to vanish; the next successful refresh (a
  // login/signup, or simply reopening this panel) corrects it either way.
  try {
    currentAuthUser = await fetchCurrentUser();
    authCheckFailed = false;
    adoptAccountLoadingTips(currentAuthUser);
    adoptAccountFirstHints(currentAuthUser);
    // #4602: a signed-in person's shipping destination, so the world can dim what does not ship to them.
    if (currentAuthUser) loadShippingDestination(fetchShippingDestination, { force: true });
    // #5150: a refresh that finds the account cleared (verified in another tab, or by a poll nobody was waiting on) ends any
    // card-or-ID step still open for it, so the step is never left up over an account that has already passed it.
    if (currentAuthUser?.ageAttested && currentAuthUser.trustTier !== 'none' && pendingVerifyResolvers.length > 0) notifyVerifyResult(currentAuthUser);
  } catch (err) {
    console.warn('Could not refresh current user:', err);
    authCheckFailed = true;
  }
  refreshAccountAuthUI();
  if (currentAuthUser?.suspension) {
    if (!suspensionAlertShown) {
      suspensionAlertShown = true;
      const untilFormatted = dateText(currentAuthUser.suspension.gracePeriodEndsAt);
      showNotice({
        title: 'Your account is suspended',
        message: `Reason: ${currentAuthUser.suspension.reason}. This suspension is in effect ${untilFormatted ? `until ${untilFormatted} ` : ''}unless lifted sooner. To dispute this, contact our customer service team — they handle all suspension disputes and appeals. (You can see this notice again anytime from Settings.)`,
      });
    }
  } else {
    suspensionAlertShown = false;
  }
  return currentAuthUser;
}

accountAuthBtn.addEventListener('click', () => {
  // refreshAccountAuthUI's own trust-tier reconciliation fetch only
  // otherwise runs right after a login/signup/logout state change —
  // reopening the panel later without this would keep showing whatever
  // was true at that moment.
  if (currentAuthUser) refreshAccountAuthUI();
  openAuthModal('login');
});
authCloseBtn.addEventListener('click', closeAuthModal);
for (const btn of authTabBtns) {
  btn.addEventListener('click', () => showAuthView(btn.dataset.authView));
}
document.getElementById('auth-forgot-btn').addEventListener('click', () => showAuthView('forgot'));
document.getElementById('auth-forgot-back-btn').addEventListener('click', () => showAuthView('login'));

// Lets a builder double-check what they actually typed into a password
// field, rather than trusting a masked field with no way to catch a typo
// before submitting — an eye/eye-off icon (not a text label, so it reads
// the same regardless of the field's own current language) toggles the
// field between masked and plain text. On login and signup; not on
// reset's new-password field, which is short-lived enough not to need it.
const EYE_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z"/>'
  + '<circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 7 11 7a13.16 13.16 0 0 1-1.67 2.68M6.61 6.61A13.16 13.16 0 0 0 1 11s4 7 11 7a9.16 9.16 0 0 0 5.39-1.61M14.12 14.12a3 3 0 1 1-4.24-4.24"/>'
  + '<line x1="1" y1="1" x2="23" y2="23"/></svg>';

function setPasswordToggleState(input, btn, showing) {
  input.type = showing ? 'text' : 'password';
  btn.innerHTML = showing ? EYE_OFF_ICON_SVG : EYE_ICON_SVG;
  const label = showing ? 'Hide password' : 'Show password';
  btn.setAttribute('aria-label', label);
  btn.title = label;
}

function bindPasswordToggle(input, btn) {
  setPasswordToggleState(input, btn, false);
  btn.addEventListener('click', () => setPasswordToggleState(input, btn, input.type === 'password'));
}

const authSignupPasswordInput = document.getElementById('auth-signup-password');
const authSignupPasswordToggleBtn = document.getElementById('auth-signup-password-toggle');
bindPasswordToggle(authSignupPasswordInput, authSignupPasswordToggleBtn);

const authLoginPasswordInput = document.getElementById('auth-login-password');
const authLoginPasswordToggleBtn = document.getElementById('auth-login-password-toggle');
bindPasswordToggle(authLoginPasswordInput, authLoginPasswordToggleBtn);

// A brief press flash (see .pressed in index.html) on every auth form's
// submit button — these all wait on a network round-trip before anything
// else visibly changes, so without this a tap can read as not having
// registered at all rather than "working on it." Fired immediately on
// submit, not after the request resolves, since it's the tap itself being
// acknowledged, not the outcome.
function flashSubmitPressed(form) {
  const btn = form.querySelector('button[type="submit"]');
  if (!btn) return;
  btn.classList.add('pressed');
  setTimeout(() => btn.classList.remove('pressed'), 220);
}

authForms.login.addEventListener('submit', async (event) => {
  event.preventDefault();
  flashSubmitPressed(authForms.login);
  const email = document.getElementById('auth-login-email').value;
  const password = document.getElementById('auth-login-password').value;
  setAuthStatus('');
  try {
    currentAuthUser = await logIn({ email, password });
    adoptAccountLoadingTips(currentAuthUser);
    adoptAccountFirstHints(currentAuthUser);
    // #4602: a signed-in person's shipping destination, so the world can dim what does not ship to them.
    if (currentAuthUser) loadShippingDestination(fetchShippingDestination, { force: true });
    refreshAccountAuthUI();
    // #1730: disarm before closing -- notifyAuthResult(currentAuthUser)
    // below must be what resolves pendingAuthResolvers, not closeAuthModal's
    // own null-resolution.
    notifyNullOnAuthModalClose = false;
    closeAuthModal();
    authForms.login.reset();
    notifyAuthResult(currentAuthUser);
    // #5150: a page opened from an email link and not signed in drew none of the world (the server refuses a request with no
    // session), so signing in starts Shop afresh, through the gate, instead of leaving an empty screen.
    if (worldWithheld) leaveAccountScopedModeIfNeeded();
  } catch (err) {
    setAuthStatus(err.message || 'Couldn\'t log in.', 'error');
  }
});

authForms.signup.addEventListener('submit', async (event) => {
  event.preventDefault();
  flashSubmitPressed(authForms.signup);
  const email = document.getElementById('auth-signup-email').value;
  const password = document.getElementById('auth-signup-password').value;
  const username = document.getElementById('auth-signup-username').value.trim();
  const ageAttested = document.getElementById('auth-signup-age-attest').checked;
  const turnstileToken = getTurnstileToken();
  setAuthStatus('');
  try {
    const result = await signUp({ email, password, username, ageAttested, turnstileToken });
    currentAuthUser = result.user;
    loadShippingDestination(fetchShippingDestination, { force: true }); // #4602
    refreshAccountAuthUI();
    authForms.signup.reset();
    // devVerifyUrl only ever appears when no real email provider is
    // configured (see sendEmail's own comment) — surfacing it here is what
    // keeps this whole flow testable/usable in that dev-mode case, exactly
    // the way the backend's own dev-mode fallback is meant to be used.
    if (result.devVerifyUrl) {
      setAuthStatus(`Account created! (dev mode, no email configured) Verify at: ${result.devVerifyUrl}`, 'success');
    } else if (!result.verificationEmailSent) {
      // #1451: devVerifyUrl is dev-mode-only (#811) -- a real production
      // Resend failure shows up here instead, as verificationEmailSent:
      // false, and was previously never checked, silently closing the
      // modal as if the email had gone out. #5401: the day's allowance being used up is told apart from a failed send.
      const note = verificationMailNotice(result, 'signup');
      setAuthStatus(note.text, note.kind);
    } else {
      // #1730: same disarm as the login handler above -- the real
      // notifyAuthResult(currentAuthUser) call just below must be what
      // resolves pendingAuthResolvers.
      notifyNullOnAuthModalClose = false;
      closeAuthModal();
    }
    // Notified regardless of whether the modal itself just closed —
    // requireLogin (ensureBuilderIdentity/ensureSellerIdentity's own gate)
    // closes it unconditionally once resolved, since the dev-mode status
    // message above would otherwise sit on top of the claim/build UI this
    // unblocks.
    notifyAuthResult(currentAuthUser);
  } catch (err) {
    setAuthStatus(err.message || 'Couldn\'t sign up.', 'error');
  }
});

authForms.forgot.addEventListener('submit', async (event) => {
  event.preventDefault();
  flashSubmitPressed(authForms.forgot);
  const email = document.getElementById('auth-forgot-email').value;
  setAuthStatus('');
  try {
    const result = await requestPasswordReset(email);
    authForms.forgot.reset();
    setAuthStatus(
      result.devResetUrl
        ? `If that email has an account, a reset link was sent. (dev mode: ${result.devResetUrl})`
        : 'If that email has an account, a reset link was sent.',
      'success',
    );
  } catch (err) {
    setAuthStatus(err.message || 'Couldn\'t request a password reset.', 'error');
  }
});

authForms.reset.addEventListener('submit', async (event) => {
  event.preventDefault();
  flashSubmitPressed(authForms.reset);
  const newPassword = document.getElementById('auth-reset-password').value;
  setAuthStatus('');
  try {
    await resetPassword(pendingResetToken, newPassword);
    pendingResetToken = null;
    authForms.reset.reset();
    // Order matters: showAuthView clears #auth-status itself (a plain view
    // switch shouldn't carry over a stale message from whatever view came
    // before it), so the real success message has to be set after it, not
    // before.
    showAuthView('login');
    setAuthStatus('Password reset! You can log in with your new password now.', 'success');
  } catch (err) {
    if (err.code === 'reset_link_invalid') {
      // #4474: a link that no longer works leads straight to asking for a new one, not to a form that cannot.
      pendingResetToken = null;
      showAuthView('forgot');
    }
    setAuthStatus(err.message || 'Couldn\'t reset the password.', 'error');
  }
});

authResendVerifyBtn.addEventListener('click', async () => {
  setAuthStatus('');
  try {
    const result = await resendVerificationEmail();
    if (result.devVerifyUrl) {
      setAuthStatus(`Verification email sent. (dev mode: ${result.devVerifyUrl})`, 'success');
    } else if (!result.verificationEmailSent) {
      // #1451: same real-Resend-failure gap as the signup handler above.
      const note = verificationMailNotice(result, 'resend');
      setAuthStatus(note.text, note.kind);
    } else {
      setAuthStatus('Verification email sent.', 'success');
    }
  } catch (err) {
    setAuthStatus(err.message || 'Couldn\'t resend the verification email.', 'error');
  }
});

// docs/SPEC.md §6, #589 (sub-issue of #556): government-ID verification
// via Didit is a hosted flow in a separate tab, not an in-page form — this
// tab has no way to know when the builder finishes it there except by
// asking. Polls a bounded number of times rather than forever, so an
// abandoned verification (tab closed, never finished) doesn't leave a
// background timer running indefinitely; reopening the account panel and
// clicking the button again always starts a fresh poll regardless.
let diditPollTimer = null;

function stopDiditPoll() {
  if (diditPollTimer !== null) {
    clearTimeout(diditPollTimer);
    diditPollTimer = null;
  }
}

// #2862: setStatusFn/onApproved parameterize this for verifyIdInsteadBtn's
// own call site below, which polls into #verify-modal's own status line and
// resolves that modal's waitForVerifyResult() instead of just refreshing the
// Account panel -- onApproved defaults to a no-op since refreshCurrentUser()
// already calls refreshAccountAuthUI() internally, which is all the original
// authVerifyIdBtn call site below ever needed.
async function pollDiditVerificationStatus(setStatusFn = setAuthStatus, onApproved = () => {}) {
  stopDiditPoll();
  const intervalMs = 3000;
  const deadline = Date.now() + 5 * 60 * 1000;
  const tick = async () => {
    diditPollTimer = null;
    try {
      const { status, reason } = await fetchDiditVerificationStatus();
      if (status === 'approved') {
        await refreshCurrentUser();
        setStatusFn('Government-ID verification approved!', 'success');
        onApproved();
        return;
      }
      if (status === 'declined') {
        // #4477: closing the tab or running out of time is not being turned down.
        setStatusFn(reason === 'unfinished'
          ? "The ID check wasn't finished or timed out. Start it again when you're ready."
          : "The ID check wasn't approved. You can try again, use a card instead, or contact support.", 'error');
        return;
      }
    } catch (err) {
      // #2405: a 401 here means this browser's session ended (or never
      // existed, e.g. the Didit mobile-handoff return landing in a
      // different browser) -- not a transient blip, and retrying it for
      // the full 5 minutes never resolves since no session means the
      // builder's real status can't be fetched from here. Stop and ask
      // for a login instead of looking stuck.
      if (err.status === 401) {
        setStatusFn('Log in to check your verification status.');
        return;
      }
      // Any other failure shouldn't give up outright — keep polling
      // until the deadline, the same "best-effort background refresh"
      // spirit as refreshAccountAuthUI's own trust-tier fetch.
      console.warn('Could not check Didit verification status:', err);
    }
    if (Date.now() >= deadline) {
      setStatusFn('Still waiting on verification — this will pick up automatically next time you open your account.', '');
      return;
    }
    diditPollTimer = setTimeout(tick, intervalMs);
  };
  await tick();
}

// #5150 leaf 3: the same card-or-ID step Build, Sell and Buy open, reachable from the account itself. It is not closable
// (requireVerification's modal), so signing out stays the way out, as it is everywhere else.
authVerifyCardBtn.addEventListener('click', async () => {
  setAuthStatus('');
  authVerifyCardBtn.disabled = true;
  try {
    // The step draws under the account window, so the account window gives way to it (and is back to read afterwards).
    closeAuthModal();
    if (currentAuthUser) await requireVerification(currentAuthUser);
  } finally {
    if (currentAuthUser) openAuthModal();
    authVerifyCardBtn.disabled = false;
    refreshAccountAuthUI();
  }
});

authVerifyIdBtn.addEventListener('click', async () => {
  setAuthStatus('');
  try {
    const { url } = await startDiditVerification();
    window.open(url, '_blank', 'noopener');
    setAuthStatus('Complete verification in the new tab, then come back here.');
    pollDiditVerificationStatus();
  } catch (err) {
    setAuthStatus(err.message || 'Couldn\'t start government-ID verification.', 'error');
  }
});

// #432: shared by logout and delete-account below — both end this
// browser's session identically (no more currentAuthUser, no more cached
// builder/seller identity), and both need the exact same reset or the
// *next* login in this tab can inherit a previous account's cached
// sellerId (see #432's own history: ensureSellerIdentity's own
// `if (sellerId) return sellerId` short-circuit would otherwise hand the
// next logged-in account's Sell tab the previous account's private "My
// Products" listing).
function resetLocalSessionState() {
  currentAuthUser = null;
  setBuilderId(null);
  setSellerId(null);
  resetIdentityFlowPromises();
}

// #2754: every account-scoped mode below always reloads on logout/
// deletion now (Shop included), so a status message set just before that
// reload would otherwise never be seen — the reload replaces the page
// before anything could render it. Carried across via sessionStorage (the
// same "survive one reload, consumed once" shape START_MODE_KEY already
// uses) and shown once authInitPromise's own default branch below settles
// on the fresh page.
const PENDING_AUTH_STATUS_KEY = 'higglehaven.pendingAuthStatus';

// Build, Sell, and layout-preview all require a real, logged-in account
// (ensureBuilderIdentity/ensureSellerIdentity's own login walls) — staying
// on any of them once that account is gone would just immediately reprompt
// the login modal over whatever was on screen (or, for Sell/layout-preview,
// strand the now-stale showcase/modal with no identity behind it). A reload
// is the same clean-slate escape hatch #mode-nav's own mode switching
// already uses (see its own comment).
//
// #2754: Shop used to be excluded here on the theory that it "needs no
// account at all, so it's always a safe place to land" — true before N44,
// false since: enterShopMode() (src/shop/mode.js) now gates its own entry
// on ensureShopperIdentity() the same as Build/Sell, and is explicitly
// re-enterable without a reload (its own opening comment) specifically so
// Identity -> Shop doesn't need one. That re-entrancy is exactly what bit
// here — nothing ever re-runs it on logout/account-switch, so the previous
// account's avatar mesh, camera position, and loaded landlet content were
// left rendered under the next, possibly-unverified account. Reloading
// Shop too, same as the other three, forces a completely fresh
// enterShopMode() run (and the real login/verification gate with it) for
// whoever's on screen next, with no path left where a mode is "always
// safe to land on without reinitializing" — Shop included.
// Returns whether it reloaded (the caller's own post-logout/-deletion UI
// update is moot if so).
function leaveAccountScopedModeIfNeeded() {
  if (currentMode === 'build' || currentMode === 'sell' || currentMode === 'layoutPreview' || currentMode === 'shop') {
    sessionStorage.setItem(START_MODE_KEY, 'shop');
    location.reload();
    return true;
  }
  return false;
}

authLogoutBtn.addEventListener('click', async () => {
  stopDiditPoll();
  // The button gave zero feedback while the request was in flight —
  // nothing to distinguish a slow network from an unregistered click.
  // Mirrors claimConfirmBtn's own disable-plus-status-text pattern. Reset
  // unconditionally right after, rather than only on the non-reload path:
  // this is the same persistent DOM button across logins within one tab
  // (refreshAccountAuthUI only toggles #auth-logged-in's `hidden`, never
  // touches `disabled`), so leaving it disabled on the Build-mode reload
  // path would still matter if that reload ever stopped happening, and
  // costs nothing when it does.
  authLogoutBtn.disabled = true;
  setAuthStatus('Logging out…');
  // #3498: set before the await, like delete-account below. The session is
  // gone server-side before this await resolves, and a presence report or the
  // Shop avatar's follow-up fetch issued in that window would 401 and show up
  // as a console error (seen on a slow CI runner right after logout).
  setAccountSessionEnding(true);
  try {
    await logOut();
  } catch {
    // Best-effort — the cookie is cleared client-side visibility regardless
    // once currentAuthUser is nulled out below, even if the network call
    // itself failed.
  }
  authLogoutBtn.disabled = false;
  resetLocalSessionState();
  if (leaveAccountScopedModeIfNeeded()) return;
  setAccountSessionEnding(false);
  refreshAccountAuthUI();
  closeAuthModal();
});

// #1182 (sub-issue of #1126): in-session change-email form, collapsed
// behind its own trigger the same way delete-account is below — not
// because it's irreversible, but to keep the logged-in panel's default
// view uncluttered, matching the existing pattern for any action beyond
// the always-visible ones.
const authChangeEmailBtn = document.getElementById('auth-change-email-btn');
const authChangeEmailForm = document.getElementById('auth-change-email-form');
const authChangeEmailNewInput = document.getElementById('auth-change-email-new');
const authChangeEmailPasswordInput = document.getElementById('auth-change-email-password');
const authChangeEmailPasswordToggleBtn = document.getElementById('auth-change-email-password-toggle');
const authChangeEmailCancelBtn = document.getElementById('auth-change-email-cancel-btn');
bindPasswordToggle(authChangeEmailPasswordInput, authChangeEmailPasswordToggleBtn);

function closeChangeEmailForm() {
  authChangeEmailForm.hidden = true;
  authChangeEmailBtn.hidden = false;
  authChangeEmailForm.reset();
  setPasswordToggleState(authChangeEmailPasswordInput, authChangeEmailPasswordToggleBtn, false);
}

// The account modal's four collapsed forms (change email, change password, sign out other devices, delete account) open one at a
// time: opening one folds the others back behind their buttons, so the modal never grows taller than the screen (#4571).
function closeOtherAccountForms(keep) {
  if (keep !== 'email') closeChangeEmailForm();
  if (keep !== 'password') closeChangePasswordForm();
  if (keep !== 'signOutOthers') closeSignOutOthersForm();
  if (keep !== 'delete') closeDeleteAccountForm();
}

authChangeEmailBtn.addEventListener('click', () => {
  setAuthStatus('');
  closeOtherAccountForms('email');
  authChangeEmailBtn.hidden = true;
  authChangeEmailForm.hidden = false;
  authChangeEmailNewInput.focus();
});
authChangeEmailCancelBtn.addEventListener('click', () => {
  closeChangeEmailForm();
  setAuthStatus('');
});

authChangeEmailForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  flashSubmitPressed(authChangeEmailForm);
  const newEmail = authChangeEmailNewInput.value;
  const password = authChangeEmailPasswordInput.value;
  const submitBtn = authChangeEmailForm.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  setAuthStatus('Changing your email…');
  try {
    const result = await changeEmail(password, newEmail);
    currentAuthUser = result.user;
    refreshAccountAuthUI();
    closeChangeEmailForm();
    // devVerifyUrl mirrors the signup handler's own dev-mode fallback
    // above — only present when no real email provider is configured.
    if (result.devVerifyUrl) {
      setAuthStatus(`Email changed! (dev mode, no email configured) Verify at: ${result.devVerifyUrl}`, 'success');
    } else if (!result.verificationEmailSent) {
      // #1451: same real-Resend-failure gap as the signup handler above.
      const note = verificationMailNotice(result, 'email-change');
      setAuthStatus(note.text, note.kind);
    } else {
      setAuthStatus('Email changed! Check your inbox to verify it.', 'success');
    }
  } catch (err) {
    setAuthStatus(err.message || 'Couldn\'t change your email.', 'error');
  } finally {
    submitBtn.disabled = false;
  }
});

// #1987 (sub-issue of #1983): triggers a browser download of the
// GET /auth/export-data JSON bundle via a Blob/URL.createObjectURL link
// -- no server-side file storage needed, same as extractVideoFrames'
// own createObjectURL usage above, just for a download instead of
// playback.
const authExportDataBtn = document.getElementById('auth-export-data-btn');
authExportDataBtn.addEventListener('click', async () => {
  authExportDataBtn.disabled = true;
  setAuthStatus('Preparing your data…');
  try {
    const data = await exportMyData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `higglehaven-data-export-${data.exportedAt.slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setAuthStatus('Your data export has started downloading.', 'success');
  } catch (err) {
    setAuthStatus(err.message || 'Couldn\'t export your data.', 'error');
  } finally {
    authExportDataBtn.disabled = false;
  }
});

const authDeleteAccountBtn = document.getElementById('auth-delete-account-btn');
const authDeleteAccountForm = document.getElementById('auth-delete-account-form');
const authDeleteAccountPasswordInput = document.getElementById('auth-delete-account-password');
const authDeleteAccountPasswordToggleBtn = document.getElementById('auth-delete-account-password-toggle');
const authDeleteAccountCancelBtn = document.getElementById('auth-delete-account-cancel-btn');
bindPasswordToggle(authDeleteAccountPasswordInput, authDeleteAccountPasswordToggleBtn);

function closeDeleteAccountForm() {
  authDeleteAccountForm.hidden = true;
  authDeleteAccountBtn.hidden = false;
  authDeleteAccountForm.reset();
  setPasswordToggleState(authDeleteAccountPasswordInput, authDeleteAccountPasswordToggleBtn, false);
}

// Collapsed behind its own trigger rather than a single click straight
// into the confirmation — this is the one action in this whole panel that
// really can't be undone.
authDeleteAccountBtn.addEventListener('click', () => {
  setAuthStatus('');
  closeOtherAccountForms('delete');
  authDeleteAccountBtn.hidden = true;
  authDeleteAccountForm.hidden = false;
  authDeleteAccountPasswordInput.focus();
});
authDeleteAccountCancelBtn.addEventListener('click', () => {
  closeDeleteAccountForm();
  setAuthStatus('');
});

authDeleteAccountForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  flashSubmitPressed(authDeleteAccountForm);
  const password = authDeleteAccountPasswordInput.value;
  const submitBtn = authDeleteAccountForm.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  setAuthStatus('Deleting your account…');
  // #1771: set before the await, not after -- see hasVerifiedSession's own
  // comment (src/main.js) for why.
  setAccountSessionEnding(true);
  try {
    await deleteAccount(password);
  } catch (err) {
    setAccountSessionEnding(false);
    submitBtn.disabled = false;
    setAuthStatus(err.message || 'Couldn\'t delete your account.', 'error');
    return;
  }
  submitBtn.disabled = false;
  stopDiditPoll();
  closeDeleteAccountForm();
  resetLocalSessionState();
  // #2754: every currentMode this handler can run from now reloads (Shop
  // included) — set this *before* the reload, not after, so it survives
  // it; see PENDING_AUTH_STATUS_KEY's own comment.
  const deletedMessage = 'Your account has been deleted. You have been signed out.';
  sessionStorage.setItem(PENDING_AUTH_STATUS_KEY, JSON.stringify({ message: deletedMessage, type: 'success' }));
  if (leaveAccountScopedModeIfNeeded()) return;
  // No mode above actually needed the reload (shouldn't happen given the
  // four currentMode values above are the only ones this app ever sets,
  // but kept as a fallback rather than assuming it) — nothing will ever
  // consume the stored message now, so show it directly instead, same as
  // before #2754. Deliberately left open (unlike logout's own
  // closeAuthModal()) so this confirmation is actually seen —
  // refreshAccountAuthUI already flips the panel back to the logged-out
  // login/signup view underneath it.
  sessionStorage.removeItem(PENDING_AUTH_STATUS_KEY);
  refreshAccountAuthUI();
  setAuthStatus(deletedMessage, 'success');
});

const authChangePasswordBtn = document.getElementById('auth-change-password-btn');
const authChangePasswordForm = document.getElementById('auth-change-password-form');
const authChangePasswordCurrentInput = document.getElementById('auth-change-password-current');
const authChangePasswordCurrentToggleBtn = document.getElementById('auth-change-password-current-toggle');
const authChangePasswordNewInput = document.getElementById('auth-change-password-new');
const authChangePasswordNewToggleBtn = document.getElementById('auth-change-password-new-toggle');
const authChangePasswordCancelBtn = document.getElementById('auth-change-password-cancel-btn');
bindPasswordToggle(authChangePasswordCurrentInput, authChangePasswordCurrentToggleBtn);
bindPasswordToggle(authChangePasswordNewInput, authChangePasswordNewToggleBtn);

function closeChangePasswordForm() {
  authChangePasswordForm.hidden = true;
  authChangePasswordBtn.hidden = false;
  authChangePasswordForm.reset();
  setPasswordToggleState(authChangePasswordCurrentInput, authChangePasswordCurrentToggleBtn, false);
  setPasswordToggleState(authChangePasswordNewInput, authChangePasswordNewToggleBtn, false);
}

// Same collapsed-behind-its-own-trigger shape as Delete account above.
authChangePasswordBtn.addEventListener('click', () => {
  setAuthStatus('');
  closeOtherAccountForms('password');
  authChangePasswordBtn.hidden = true;
  authChangePasswordForm.hidden = false;
  authChangePasswordCurrentInput.focus();
});
authChangePasswordCancelBtn.addEventListener('click', () => {
  closeChangePasswordForm();
  setAuthStatus('');
});

authChangePasswordForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  flashSubmitPressed(authChangePasswordForm);
  const currentPassword = authChangePasswordCurrentInput.value;
  const newPassword = authChangePasswordNewInput.value;
  const submitBtn = authChangePasswordForm.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  setAuthStatus('Changing your password…');
  try {
    await changePassword(currentPassword, newPassword);
  } catch (err) {
    submitBtn.disabled = false;
    setAuthStatus(err.message || 'Couldn\'t change your password.', 'error');
    return;
  }
  submitBtn.disabled = false;
  closeChangePasswordForm();
  setAuthStatus('Your password has been changed. You have been signed out of your other devices.', 'success');
});

// #4830: end every other session of this account and keep this one, behind the same collapsed trigger and password bar as
// Change password above.
const authSignOutOthersBtn = document.getElementById('auth-sign-out-others-btn');
const authSignOutOthersForm = document.getElementById('auth-sign-out-others-form');
const authSignOutOthersPasswordInput = document.getElementById('auth-sign-out-others-password');
const authSignOutOthersToggleBtn = document.getElementById('auth-sign-out-others-toggle');
const authSignOutOthersCancelBtn = document.getElementById('auth-sign-out-others-cancel-btn');
bindPasswordToggle(authSignOutOthersPasswordInput, authSignOutOthersToggleBtn);

function closeSignOutOthersForm() {
  authSignOutOthersForm.hidden = true;
  authSignOutOthersBtn.hidden = false;
  authSignOutOthersForm.reset();
  setPasswordToggleState(authSignOutOthersPasswordInput, authSignOutOthersToggleBtn, false);
}

authSignOutOthersBtn.addEventListener('click', () => {
  setAuthStatus('');
  closeOtherAccountForms('signOutOthers');
  authSignOutOthersBtn.hidden = true;
  authSignOutOthersForm.hidden = false;
  authSignOutOthersPasswordInput.focus();
});
authSignOutOthersCancelBtn.addEventListener('click', () => {
  closeSignOutOthersForm();
  setAuthStatus('');
});

authSignOutOthersForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  flashSubmitPressed(authSignOutOthersForm);
  const submitBtn = authSignOutOthersForm.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  setAuthStatus('Signing out your other devices…');
  let ended;
  try {
    ended = await signOutOtherDevices(authSignOutOthersPasswordInput.value);
  } catch (err) {
    submitBtn.disabled = false;
    setAuthStatus(err.message || 'Couldn\'t sign out your other devices.', 'error');
    return;
  }
  submitBtn.disabled = false;
  closeSignOutOthersForm();
  setAuthStatus(
    ended > 0
      ? 'You have been signed out of your other devices. This one is still signed in.'
      : 'No other device was signed in. This one is still signed in.',
    'success',
  );
});

// A verify-email or reset-password link (see issueEmailVerification/
// handleRequestPasswordReset in worker/index.js) lands back on this same
// page with a query param carrying the token — handled once, up front,
// then stripped from the URL so a page refresh doesn't replay it. Also
// where currentAuthUser first gets resolved on every page load — stored
// as authInitPromise (rather than left as a bare fire-and-forget IIFE) so
// bootstrap() (src/main.js) can await it before checking currentAuthUser
// itself. Without that, a fresh page load with an already-valid session
// cookie would race: bootstrap()'s own ensureBuilderIdentity check runs
// synchronously, reaching `if (currentAuthUser) ...` before this
// function's GET /api/auth/me round trip could possibly have resolved,
// wrongly popping the login modal open over a session that was actually
// fine (caught via a real reload-while-logged-in-and-in-Build-mode e2e
// scenario, not something a fresh-every-time page load would ever surface
// on its own).
// #454: a buyer confirming delivery (src/main.js's own module-load IIFE
// for ?confirmDelivery=) has no account here at all and is entirely
// independent of this promise, which is specifically about this browser's
// own login/session state.

// #4866: the "this was not me" link from the notice sent to the address an account had until now. Asks first, in the app's own
// confirm dialog (which shows the server's reason if it refuses: a used or expired link, the address now on another account),
// then posts, then says what happened in the sign-in card.
async function runUndoEmailChange(token) {
  // The dialog stands on its own: the sign-in card opens afterwards (opened first, it covers the dialog's buttons).
  let done = false;
  await confirmDestructive({
    title: 'Put your old address back?',
    message: 'This puts the address this account had back on it and signs out every device. The password stops working until you choose a new one with a link we send to that address.',
    confirmLabel: 'Put it back',
    cancelLabel: 'Not now',
    onConfirm: async () => { await undoEmailChange(token); done = true; },
  });
  await refreshCurrentUser();
  openAuthModal('login');
  if (done) setAuthStatus('Your old address is back on the account. We sent a link to it to choose a new password, and every device was signed out.', 'success');
}

// N44: set before any of this promise's own async work below, so
// enterShopMode (src/main.js, which awaits authInitPromise before running
// its own shopper-login gate) can tell whether this load is one of these
// special account-recovery flows the moment the promise settles, without
// re-parsing a URL this same IIFE already strips the token from. Shop
// mode's gate skips itself entirely in that case — see enterShopMode's own
// comment for why forcing it on top here would actively get in the way,
// not just look redundant.
export let accountRecoveryFlowActive = false;
// #5150: set by Shop's entry when the server refused the world to a visitor with no session (an email-link page): signing in then starts Shop afresh.
let worldWithheld = false;
export function setWorldWithheld(value) { worldWithheld = value === true; }

export const authInitPromise = (async () => {
  const params = new URLSearchParams(location.search);
  const verifyToken = params.get('verifyEmail');
  const resetToken = params.get('resetPassword');
  const undoToken = params.get('undoEmailChange'); // #4866
  // #589: the return leg of the Didit-hosted verification flow — Didit
  // redirects back here once a builder finishes (or abandons) it there.
  const diditReturn = params.get('diditReturn');
  // #2754: a message set by leaveAccountScopedModeIfNeeded's own reload
  // (right now, only the delete-account handler ever sets one) — treated
  // as one more reason this load needs the accountRecoveryFlowActive
  // treatment below, same as verifyToken/resetToken/diditReturn: without
  // it, Shop mode's own ensureShopperIdentity gate (which runs right after
  // this promise settles, since the reload that carried this message here
  // always lands back on Shop) would open its own modal on top of this
  // one and clear the very message this is about to show.
  const pendingStatusRaw = sessionStorage.getItem(PENDING_AUTH_STATUS_KEY);
  if (!verifyToken && !resetToken && !undoToken && !diditReturn && !pendingStatusRaw) {
    await refreshCurrentUser();
    return;
  }
  accountRecoveryFlowActive = true;

  history.replaceState(null, '', location.pathname);
  await refreshCurrentUser();

  if (pendingStatusRaw) {
    sessionStorage.removeItem(PENDING_AUTH_STATUS_KEY);
    const { message, type } = JSON.parse(pendingStatusRaw);
    openAuthModal('login');
    setAuthStatus(message, type);
  } else if (verifyToken) {
    try {
      await verifyEmail(verifyToken);
      await refreshCurrentUser();
      openAuthModal('login');
      setAuthStatus('Email verified!', 'success');
    } catch (err) {
      openAuthModal('login');
      setAuthStatus(err.message || 'That verification link is invalid or has expired.', 'error');
    }
  } else if (undoToken) {
    // #4866: not awaited, so the world is not held up behind a person's answer.
    runUndoEmailChange(undoToken);
  } else if (diditReturn) {
    // refreshCurrentUser() above already re-rendered the account panel if
    // this browser has an active session; openAuthModal only needs to
    // actually show it (a fresh page load starts with the modal closed).
    openAuthModal();
    // #2405: Didit's hosted flow supports a "continue on your phone" QR
    // handoff, so this return leg can land in a browser/device with no
    // session for the account that started verification. Polling a
    // session-gated endpoint from there just 401s on every tick for 5
    // minutes behind a login form — tell the user to log in instead of
    // pretending a check is actually happening.
    if (!currentAuthUser) {
      setAuthStatus('Log in to check your verification status.');
    } else {
      setAuthStatus('Checking verification status…');
      await pollDiditVerificationStatus();
    }
  } else if (resetToken) {
    pendingResetToken = resetToken;
    // Forced to the logged-out form view even if this browser happens to
    // have an active session — resetting a password is about whichever
    // account the token itself identifies, not necessarily the one
    // currently logged in here, so it should never be hidden behind
    // refreshAccountAuthUI's "you're logged in" panel.
    authLoggedOutEl.hidden = false;
    authLoggedInEl.hidden = true;
    authModalEl.classList.add('visible');
    openModalA11y(authModalEl, closeAuthModal);
    showAuthView('reset');
  }
})();
