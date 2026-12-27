// #2628 (leaf of #2563, itself part of #2504/#2500's src/main.js module
// split -- see #2503's design comment and #2563's own breakdown comment
// for the full dependency map): Shop mode's Stripe checkout flow,
// post-purchase confetti, and the buy/review-button and refund-policy click
// handlers. (The tap-to-inspect product-preview modal that used to be first
// in this list is gone: #3651 replaced it with the product card in
// src/shop/productCard.js, which blooms beside the product. Buy still ends
// here, in handleShopProductBuyClick, unchanged.)
//
// Depends on shop/worldSprites.js (#2627, already landed) -- reads
// shopTappedProduct (the tap-to-inspect listener's own state, still owned
// by main.js's click listener and worldSprites.js's updateReviewFade) and
// shopReviews, calls rebuildReviewSprites back.
//
// Deliberately NOT included here, even though main.js's own tap-to-inspect
// click listener (which sets shopTappedProduct and opens the product card)
// lives right alongside this module's own code -- that listener itself
// stays in main.js.
// spawnConfettiBurst/updateConfettiBursts are called forward from
// worldSprites.js's checkScheduledCalendarEvents and
// shop/flightMovement.js's per-frame loop respectively -- both of those
// modules now import them from here instead of from main.js.
//
// loadStripeJs/stripeJsPromise stay in main.js (src/account/auth.js's own
// card-verification step also needs them, pending the eventual
// src/shop/mode.js extraction) -- imported back below for runCheckoutFlow.
// formatPriceCents also stays in main.js (shared well beyond Shop mode),
// imported back the same way.
import { isSceneryProduct } from './productCardLayout.js';
import * as THREE from 'three';
import { openModalA11y, closeModalA11y } from '../ui/modal.js';
import { openProductReviewModal } from '../ui/productReviewModal.js';
import { confirmDestructive, rearmConfirmModal } from '../ui/confirmModal.js';
import { showNotice } from '../ui/noticeModal.js';
import { PLAYER_ERROR_COPY, belowCardMinimumNotice } from '../errorCopy.js'; // #5135, #5813
import {
  createProductReview,
  purchaseInstance, getPurchaseQuote, getPurchasePayWays, clearPurchaseIdempotencyKey, finalizePurchase, cancelBasketCheckout,
} from '../api.js';
import { ensureBuilderIdentity } from '../account/identity.js';
import { requireLogin, requireVerification, currentAuthUser, setCurrentAuthUser } from '../account/auth.js';
import { buyTimeAccountRefusal } from './buyAccountRefusal.js';
import { loadStripeJs, formatPriceCents } from '../main.js';
import { checkoutSummaryLines } from './shippingDisplay.js';
import { withTaxZip, TAX_ZIP_CODES } from './taxZip.js'; // #5116: the one ZIP a sale with no address on file asks for
import { askForTaxZip } from './taxZipPrompt.js';
import { buyOnTab, tabBoughtLine } from './tabBuy.js'; // #5135
import { createCheckoutPayState, runPayAttempt, describePayFailure, canLeaveAfterCharge, CHARGED_CLOSED_MESSAGE, PAY_STAGES } from './checkoutPayAttempt.js';
import { promptShippingAddress } from './shippingAddressModal.js';
// #5140: paying by bank. The words are in shared/payment-copy.js and the decisions in checkoutBankAttempt.js (both unit-tested).
import {
  cardPayLine, bankPayLine, bankSavingLine, bankAgreeLabel, bankMandateText, bankOnItsWayMessage,
  BANK_NAME_LABEL, BANK_NAME_HELP, BANK_NAME_MISSING, BANK_CHOOSE_LABEL, BANK_OPENING_STATUS, BANK_STARTING_STATUS, PAYMENT_STARTING_STATUS,
  BANK_ON_ITS_WAY_TITLE, BANK_NEEDS_DEPOSITS_TITLE, BANK_NEEDS_DEPOSITS_MESSAGE, BANK_PAYMENTS_CANT_LOAD,
  refundNoteFor, REFUND_POLICY_NOT_LOADED,
} from '../../shared/payment-copy.js';
import { paymentChoiceInForce, learnPaymentChoice, bankPriceModelInForce } from './basketConfig.js'; // #5143
import { payWaysForSheet, afterBankCollected, afterBankConfirmed, bankStepToStartAt, bankCallFailedMessage, bankBillingDetails } from './checkoutBankAttempt.js';
import { askForTabCard } from './tabCardModal.js'; // #5135
import { testPurchaseSentence } from '../account/testPurchase.js'; // #5120
import { shopTappedProduct, shopReviews, rebuildReviewSprites, invalidateProductReviews } from './worldSprites.js';
// #3651: the card's own buttons (Buy, Rate this product), for focus return after a notice.
import { productCardBuyButton, productCardReviewButton, refreshOwnedAfterPurchase, refreshRatedOrders, markProductJustBought } from './productCard.js';

const refundPolicyModalEl = document.getElementById('refund-policy-modal');
const checkoutRefundNoteEl = document.getElementById('checkout-refund-note');
const checkoutModalEl = document.getElementById('checkout-modal');
const checkoutSummaryEl = document.getElementById('checkout-summary');
const checkoutCardElementEl = document.getElementById('checkout-card-element');
const checkoutStatusEl = document.getElementById('checkout-status');
const checkoutProgressEl = document.getElementById('checkout-progress');
const checkoutPayBtn = document.getElementById('checkout-pay-btn');
const checkoutCancelBtn = document.getElementById('checkout-cancel-btn');
// #5140: the two ways to pay, and the bank step.
const checkoutPayWaysEl = document.getElementById('checkout-pay-ways');
const checkoutPayByCardBtn = document.getElementById('checkout-pay-by-card');
const checkoutPayByBankBtn = document.getElementById('checkout-pay-by-bank');
const checkoutBankEl = document.getElementById('checkout-bank');
const checkoutBankNameEl = document.getElementById('checkout-bank-name');
const checkoutBankChosenEl = document.getElementById('checkout-bank-chosen');
const checkoutBankMandateEl = document.getElementById('checkout-bank-mandate');

// A lightweight, dependency-free particle burst -- small flat tumbling
// squares with an outward+upward launch velocity and simple downward
// gravity, faded out and disposed once their short lifespan ends. Not
// literally "a confetti cannon" (the spec's own phrase is one illustrative
// example of "creative-tool support," not a specific effect to replicate
// pixel-for-pixel) -- this is the same idea in the simplest form this
// app's existing rendering toolkit (plain THREE.Mesh, no particle-system
// library) can produce cheaply.
const CONFETTI_COLORS = [0xff6b6b, 0xffd93d, 0x6bcb77, 0x4d96ff, 0xff922b, 0xda77f2];
const CONFETTI_PARTICLE_COUNT = 24;
const CONFETTI_GRAVITY_M_S2 = 4;
const CONFETTI_LIFESPAN_S = 2.5;
export const confettiBursts = [];

export function spawnConfettiBurst(localPosition, group) {
  const particles = [];
  for (let i = 0; i < CONFETTI_PARTICLE_COUNT; i++) {
    const color = CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)];
    const geometry = new THREE.PlaneGeometry(0.12, 0.12);
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthWrite: false });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.copy(localPosition);
    mesh.position.z += 0.3; // launches from just above the calendar's own footprint, not its exact center
    group.add(mesh);
    const angle = Math.random() * Math.PI * 2;
    const speed = 1.5 + Math.random() * 2;
    particles.push({
      mesh,
      velocity: new THREE.Vector3(Math.cos(angle) * speed, Math.sin(angle) * speed, 3 + Math.random() * 2),
      spin: new THREE.Vector3((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8),
    });
  }
  confettiBursts.push({ particles, group, elapsed: 0 });
}

export function disposeConfettiBurst(burst) {
  for (const particle of burst.particles) {
    burst.group.remove(particle.mesh);
    particle.mesh.geometry.dispose();
    particle.mesh.material.dispose();
  }
}

export function updateConfettiBursts(dt) {
  for (const burst of [...confettiBursts]) {
    burst.elapsed += dt;
    const fade = 1 - THREE.MathUtils.clamp(burst.elapsed / CONFETTI_LIFESPAN_S, 0, 1);
    for (const particle of burst.particles) {
      particle.velocity.z -= CONFETTI_GRAVITY_M_S2 * dt;
      particle.mesh.position.addScaledVector(particle.velocity, dt);
      particle.mesh.rotation.x += particle.spin.x * dt;
      particle.mesh.rotation.y += particle.spin.y * dt;
      particle.mesh.rotation.z += particle.spin.z * dt;
      particle.mesh.material.opacity = fade;
    }
    if (burst.elapsed >= CONFETTI_LIFESPAN_S) {
      disposeConfettiBurst(burst);
      confettiBursts.splice(confettiBursts.indexOf(burst), 1);
    }
  }
}

export async function handleShopProductReviewClick() {
  const review = shopTappedProduct;
  if (!review) return;
  // #1113: the server now derives authorship from a real logged-in builder
  // and verifies an actual purchase, not a caller-supplied name matched
  // against a free-text label (#893's spoofing gap) -- same "builder-
  // authored, needs a real identity" shape the calendar hint listener
  // already uses, replacing this handler's own former shopperLabel() name
  // prompt.
  const builder = await ensureBuilderIdentity();
  if (!builder) return;
  // #3775 (owner, 2026-11-18): a rating belongs to one order. The card offers this only when
  // the shopper has an order of the product that is not rated yet, so what it opens is always
  // a new rating for the oldest such order (the server picks it); changing or removing a
  // rating you gave is done on that order in My purchases (#1975's edit/delete moved there).
  // #3249: one in-app modal, not native prompt()/alert(); failures are thrown out of the
  // callback and shown inside the modal.
  productCardReviewButton().disabled = true;
  try {
    await openProductReviewModal({
      existing: null,
      returnFocusEl: productCardReviewButton(),
      onSubmit: async ({ rating, text }) => {
        // A star rating alone is already a complete, useful review.
        const posted = await createProductReview(review.templateId, { rating, text: text || undefined });
        invalidateProductReviews(review.templateId);
        refreshRatedOrders();
        // Same unloaded-landlet guard as the sign-post and calendar handlers (#426).
        if (!shopReviews.includes(review)) return;
        review.reviews.push(posted);
        rebuildReviewSprites(review);
      },
    });
  } finally {
    productCardReviewButton().disabled = false;
  }
}

let checkoutCardElement = null;
let rejectCheckoutFlow = null;

// #1730: this used to only hide the modal -- registered as the modal's own
// Escape handler via openModalA11y below, but runCheckoutFlow's own promise
// contract (see its comment just below) says this modal can only be left by
// resolving or rejecting that promise. Escape skipped that step entirely,
// leaving the promise permanently unsettled (and the caller's own `finally`
// never running) if the shopper dismissed with Escape instead of the
// Cancel button. Now shares the same reject call checkoutCancelBtn's own
// handler uses, so Escape and Cancel behave identically -- same fix shape
// #1679 already applied to the Friends-map/DM modal's own Escape gap.
// #3116: set once the card has been charged and cleared only when the
// purchase is recorded. While set, closing the modal (Escape included) is
// ignored -- otherwise a charged buyer could dismiss it and be told
// "Checkout cancelled." for a purchase that was in fact paid for.
let checkoutChargedAwaitingFinalize = false;
// #5140: set from the moment a way of paying is chosen until its payment exists (or could not be made). The sheet stays open
// and cannot be closed for that moment: a payment is being created for it, and closing would leave it to open again by itself.
let checkoutStartingPayment = false;

// #5247: the sheet's close control is the cross in its upper right. What tapping it does ("Cancel" before anything is paid,
// "Close" once a paid order only waits to be recorded) is its accessible name; written into the button as text, the word did
// not fit the round control and read "Cance".
function nameCloseControl(name) {
  checkoutCancelBtn.textContent = '×';
  checkoutCancelBtn.setAttribute('aria-label', name);
  checkoutCancelBtn.title = name;
}

// Which part of the sheet is drawn under the price: the two ways to pay, the card field, the bank step, or nothing yet.
function showSheetPart(part) {
  checkoutPayWaysEl.hidden = part !== 'ways';
  checkoutCardElementEl.hidden = part !== 'card';
  checkoutBankEl.hidden = part !== 'bank';
  checkoutPayBtn.hidden = part !== 'card' && part !== 'bank';
  document.getElementById('checkout-modal-actions').hidden = checkoutPayBtn.hidden; // no empty row under the two ways to pay
}

function showCheckoutSummary(lines) {
  checkoutSummaryEl.replaceChildren(...lines.map((text) => { const line = document.createElement('div'); line.textContent = text; return line; }));
}

// Opens the sheet, or takes over one the choice of how to pay left open. `reject` is what closing it (Cancel, Escape) settles.
// #5143: the sheet's line on what a refund returns, in the wording the payment switch has in force; nothing while the page
// does not know which that is (and it is asked again, so the line arrives if the answer does).
function drawCheckoutRefundNote() {
  const draw = (paymentChoice) => {
    const note = refundNoteFor(paymentChoice);
    checkoutRefundNoteEl.textContent = note;
    checkoutRefundNoteEl.hidden = !note;
  };
  const known = paymentChoiceInForce();
  draw(known);
  if (known === null) void learnPaymentChoice().then(draw);
}

function openCheckoutSheet(reject) {
  drawCheckoutRefundNote();
  rejectCheckoutFlow = reject;
  checkoutCancelBtn.disabled = false;
  checkoutCancelBtn.onclick = closeCheckoutModal;
  if (checkoutModalEl.classList.contains('visible')) return;
  checkoutModalEl.classList.add('visible');
  openModalA11y(checkoutModalEl, closeCheckoutModal);
}

// #5135: the order of the open sheet when it carries the shopper's tab; closing the sheet unpaid asks the server to free the tab.
let checkoutTabOrderId = null;

function closeCheckoutModal() {
  if (checkoutChargedAwaitingFinalize || checkoutStartingPayment) return;
  if (checkoutTabOrderId) {
    const orderId = checkoutTabOrderId;
    checkoutTabOrderId = null;
    cancelBasketCheckout(orderId).catch(() => {}); // best effort: the sweep frees the tab if this call is lost
  }
  checkoutModalEl.classList.remove('visible');
  closeModalA11y(checkoutModalEl);
  if (checkoutCardElement) {
    checkoutCardElement.unmount();
    checkoutCardElement = null;
  }
  if (rejectCheckoutFlow) {
    const reject = rejectCheckoutFlow;
    rejectCheckoutFlow = null;
    reject(new Error('Checkout cancelled.'));
  }
}

// Collects real payment for a connected seller's product, once
// purchaseInstance's response comes back as `requiresPayment` instead of
// an already-completed `purchase` (#453). The returned promise resolves
// with `{ purchase, deliveryConfirmUrl }` (see finalizePurchase in
// src/api.js -- the latter is only set for a physical real-money purchase,
// #454) once the purchase has genuinely been finalized (Stripe confirmed
// the charge AND the server has recorded it), or rejects if the buyer
// cancels -- it deliberately does NOT resolve just because the modal was
// shown, so a caller's own `finally` (e.g. re-enabling the button that
// opened this) covers the whole checkout, not just the initial setup.
// `totalCents` is what Pay charges, shipping included (#4603); `shippingCents` (0 unless the server added shipping, #4812) is the
// part of it that is shipping, so the sheet can mark the price as including it (src/shop/shippingDisplay.js).
// #5140: `paymentMethod: 'bank'` on the intent (the server says how the payment it made is to be paid) draws the bank step in place
// of the card field; `bankDiscountCents` is what paying by bank took off, said under the price. A bank payment resolves with
// `{ bankPayment: { state: 'on_its_way' | 'needs_deposits', amountCents } }`, never a purchase: the order is placed when the money arrives.
function runCheckoutFlow({ clientSecret, paymentIntentId, publishableKey, paymentMethod, bankDiscountCents = 0, basketOrderId = null }, { name, totalCents, shippingCents = 0, taxCents = 0, tabCents = 0, note }) {
  return new Promise((resolve, reject) => {
    const payingByBank = paymentMethod === 'bank';
    checkoutStartingPayment = false;
    checkoutTabOrderId = tabCents > 0 && basketOrderId ? basketOrderId : null; // #5135: closing this sheet unpaid frees the tab it carries
    const summary = checkoutSummaryLines({ name, totalCents, shippingCents, taxCents, tabCents }, formatPriceCents);
    if (payingByBank && bankDiscountCents > 0) summary.push(bankSavingLine(bankDiscountCents, { priceModel: bankPriceModelInForce() === true })); // #5813
    if (!payingByBank && note) summary.push(note); // #5141: why the bank is not offered (a returned payment), under the price
    showCheckoutSummary(summary);
    showSheetPart(payingByBank ? 'bank' : 'card');
    checkoutStatusEl.textContent = 'Loading payment form…';
    checkoutStatusEl.classList.remove('error');
    checkoutPayBtn.disabled = true;
    // #3116: a previous checkout may have left the retry label/lock behind.
    // #3946: Pay names the amount, since this sheet is now the one place the buyer says yes.
    checkoutPayBtn.dataset.defaultLabel = payingByBank ? BANK_CHOOSE_LABEL : `Pay ${formatPriceCents(totalCents)}`;
    checkoutPayBtn.textContent = checkoutPayBtn.dataset.defaultLabel;
    checkoutChargedAwaitingFinalize = false;
    nameCloseControl('Cancel');
    checkoutProgressEl.hidden = true;
    const payState = createCheckoutPayState();
    // #1730: closeCheckoutModal itself now rejects (see its own comment)
    // once rejectCheckoutFlow is armed here, so Escape (wired to it via
    // openModalA11y) and the explicit Cancel button settle this promise
    // identically.
    openCheckoutSheet(reject);

    loadStripeJs().then((Stripe) => {
      const stripe = Stripe(publishableKey);
      if (payingByBank) {
        // A payment the shopper began on an earlier visit is handed back as it stands, so where it stands is read first; one
        // that cannot be read starts at the beginning, like a new payment.
        return Promise.resolve().then(() => stripe.retrievePaymentIntent(clientSecret)).then((read) => read?.paymentIntent, () => null)
          .then((existing) => armBankSteps(stripe, { clientSecret, paymentIntentId, totalCents, startAt: bankStepToStartAt(existing) }, resolve));
      }
      const elements = stripe.elements();
      // disableLink: Link's saved-card badge offered a card the page does not use, leaving the field empty at Pay (#5247)
      checkoutCardElement = elements.create('card', { disableLink: true });
      checkoutCardElement.mount(checkoutCardElementEl);
      checkoutStatusEl.textContent = '';
      checkoutPayBtn.disabled = false;

      checkoutPayBtn.onclick = async () => {
        checkoutPayBtn.disabled = true;
        // #841: the card is genuinely charged once confirmCardPayment
        // resolves, so Cancel can't stay clickable during this await --
        // otherwise a cancel-click here settles this promise as rejected
        // while the charge (and the finalize call below) still goes
        // through for real, silently reporting a completed purchase as
        // cancelled.
        checkoutCancelBtn.disabled = true;
        checkoutStatusEl.classList.remove('error');
        // #3947: the words and the bar follow the real step (see PAY_STAGES), set by runPayAttempt.
        const showStage = (stage) => {
          checkoutStatusEl.textContent = PAY_STAGES[stage].label;
          checkoutProgressEl.style.setProperty('--checkout-progress', String(PAY_STAGES[stage].share));
          checkoutProgressEl.hidden = false;
        };
        try {
          // #3116: after the card is charged, a retry only re-runs finalize
          // (see checkoutPayAttempt.js) -- confirming the card again would
          // fail with Stripe's own wording and leave the buyer believing a
          // paid purchase had failed.
          const finalized = await runPayAttempt(payState, {
            onStage: showStage,
            confirm: () => stripe.confirmCardPayment(clientSecret, { payment_method: { card: checkoutCardElement } }),
            finalize: () => {
              checkoutChargedAwaitingFinalize = true;
              return finalizePurchase(paymentIntentId);
            },
          });
          // Disarm before closing -- closeCheckoutModal's own reject must
          // not fire after a genuinely completed purchase (a settled
          // promise's second settle attempt is a silent no-op, but relying
          // on that would be fragile and misleading to read).
          rejectCheckoutFlow = null;
          checkoutTabOrderId = null; // #5135: paid, so closing the sheet has nothing to free
          checkoutChargedAwaitingFinalize = false;
          closeCheckoutModal();
          resolve(finalized);
        } catch (err) {
          checkoutProgressEl.hidden = true;
          checkoutStatusEl.textContent = describePayFailure(payState, err);
          checkoutStatusEl.classList.add('error');
          checkoutPayBtn.disabled = false;
          if (payState.paymentConfirmed) {
            // Charged: only finishing the purchase is on offer. Cancel stays
            // disabled (as #841 did during confirmation) and the button
            // says what it now does.
            checkoutPayBtn.textContent = 'Finish purchase';
            if (canLeaveAfterCharge(payState)) {
              // #4457: after a few failed tries the buyer can leave; the order is recorded when the
              // provider confirms the charge, and the notice says so.
              nameCloseControl('Close');
              checkoutCancelBtn.disabled = false;
              checkoutCancelBtn.onclick = () => {
                checkoutChargedAwaitingFinalize = false;
                const leave = rejectCheckoutFlow;
                rejectCheckoutFlow = null; // so closing does not settle the flow as "cancelled" first
                closeCheckoutModal();
                if (leave) leave(Object.assign(new Error(CHARGED_CLOSED_MESSAGE), { chargedClosed: true }));
              };
            } else {
              checkoutCancelBtn.disabled = true;
            }
          } else {
            checkoutCancelBtn.disabled = false;
          }
        }
      };
      return undefined;
    }).catch((err) => {
      // #4458: the card form could not be built, before any payment was taken (Stripe.js did not load, or the key is missing).
      // A fixed sentence, never the library's own text.
      checkoutStatusEl.textContent = payingByBank ? BANK_PAYMENTS_CANT_LOAD : "Card payments can't load right now. You were not charged. Try again in a moment.";
      checkoutStatusEl.classList.add('error');
    });
  });
}

// #5140: the bank step of the sheet, two taps on the one button. "Choose your bank" opens the payment provider's own window, where
// the shopper signs in to their bank (or types the account); the bank details go from the browser to the provider and never
// through our server. Back on the sheet the bank is named, the authorization is shown, and "Agree and pay $X" starts the debit.
// What each answer from Stripe.js means is decided in checkoutBankAttempt.js.
function armBankSteps(stripe, { clientSecret, paymentIntentId, totalCents, startAt = { step: 'choose' } }, resolve) {
  const agreeLabel = bankAgreeLabel(totalCents);
  const nameLabelEl = document.getElementById('checkout-bank-name-label');
  const nameHelpEl = document.getElementById('checkout-bank-name-help');
  let step = 'choose';
  const say = (message, isError = false) => {
    checkoutStatusEl.textContent = message;
    checkoutStatusEl.classList.toggle('error', isError);
  };
  const drawChoose = (message = '') => {
    step = 'choose';
    nameLabelEl.hidden = false;
    nameHelpEl.hidden = false;
    checkoutBankNameEl.readOnly = false;
    checkoutBankChosenEl.hidden = true;
    checkoutBankMandateEl.hidden = true;
    checkoutPayBtn.textContent = BANK_CHOOSE_LABEL;
    checkoutPayBtn.disabled = false;
    say(message, Boolean(message));
  };
  // `nameKnown`: the shopper typed the name on this visit (it stays, locked). Coming back to a payment whose bank was chosen
  // on an earlier visit there is no name to show, so the field is not drawn at all.
  const drawAgree = (chosenLine, nameKnown) => {
    step = 'agree';
    nameLabelEl.hidden = !nameKnown;
    nameHelpEl.hidden = !nameKnown;
    checkoutBankNameEl.readOnly = true;
    checkoutBankChosenEl.textContent = chosenLine;
    checkoutBankChosenEl.hidden = false;
    checkoutBankMandateEl.textContent = bankMandateText(agreeLabel);
    checkoutBankMandateEl.hidden = false;
    checkoutPayBtn.textContent = agreeLabel;
    checkoutPayBtn.disabled = false;
    say('');
  };
  // Leaves the sheet with how the payment stands. The server is told now so My purchases lists the payment at once, but nothing
  // depends on that call: the provider tells the server about every bank payment (and a sweep reads the ones it was not told
  // about), so a failure there is not the buyer's to retry. With deposits still to confirm nothing has started, and there is
  // nothing to tell.
  const leaveWith = async (outcome) => {
    const recorded = outcome === 'needs_deposits' ? null : await finalizePurchase(paymentIntentId).catch(() => null);
    rejectCheckoutFlow = null;
    closeCheckoutModal();
    if (recorded && !recorded.processing && (recorded.purchase || recorded.purchases)) {
      resolve(recorded); // the money had already arrived and the order is placed: the same answer a card gives
      return;
    }
    // #5141: the server says when an avatar or animation in the payment is already the buyer's to use.
    resolve({ bankPayment: { state: outcome === 'needs_deposits' ? 'needs_deposits' : 'on_its_way', amountCents: totalCents, usableNow: !!recorded?.bankPayment?.usableNow } });
  };
  document.getElementById('checkout-bank-name-text').textContent = BANK_NAME_LABEL;
  nameHelpEl.textContent = BANK_NAME_HELP;
  checkoutBankNameEl.value = ''; // a required field starts empty, with its helper line beside it

  checkoutPayBtn.onclick = async () => {
    if (step === 'choose') {
      const name = checkoutBankNameEl.value.trim();
      if (!name) { // checked on the step that holds the field
        say(BANK_NAME_MISSING, true);
        checkoutBankNameEl.focus({ preventScroll: true });
        return;
      }
      checkoutPayBtn.disabled = true;
      say(BANK_OPENING_STATUS);
      let next;
      try {
        next = afterBankCollected(await stripe.collectBankAccountForPayment({
          clientSecret,
          params: { payment_method_type: 'us_bank_account', payment_method_data: { billing_details: bankBillingDetails(name, currentAuthUser?.email) } },
          expand: ['payment_method'],
        }));
      } catch {
        next = { step: 'choose', message: bankCallFailedMessage('choose') };
      }
      if (next.step !== 'agree') {
        drawChoose(next.message);
        return;
      }
      drawAgree(next.chosenLine, true);
      return;
    }
    // Agreeing starts the debit, so from here until Stripe answers the sheet cannot be closed (as #841 for a card).
    checkoutPayBtn.disabled = true;
    checkoutCancelBtn.disabled = true;
    checkoutChargedAwaitingFinalize = true;
    say(BANK_STARTING_STATUS);
    let result;
    try {
      result = afterBankConfirmed(await stripe.confirmUsBankAccountPayment(clientSecret));
    } catch {
      // No answer at all: whether the payment started is not known. The same button asks again, and Stripe's answer to a second
      // confirmation of a payment that did start says so (afterBankConfirmed reads it as on its way).
      checkoutChargedAwaitingFinalize = false;
      checkoutCancelBtn.disabled = false;
      checkoutPayBtn.disabled = false;
      say(bankCallFailedMessage('agree'), true);
      return;
    }
    checkoutChargedAwaitingFinalize = false;
    checkoutCancelBtn.disabled = false;
    if (result.outcome === 'refused') {
      drawChoose(result.message);
      return;
    }
    await leaveWith(result.outcome);
  };

  if (startAt.step === 'done') {
    leaveWith(startAt.outcome);
    return;
  }
  if (startAt.step === 'agree') {
    drawAgree(startAt.chosenLine, false);
    checkoutPayBtn.focus({ preventScroll: true });
    return;
  }
  drawChoose();
  checkoutBankNameEl.focus({ preventScroll: true });
}

// #5140: the first thing on the sheet when the server offers both ways to pay: the price, then two rows. Resolves 'card' or 'bank'
// and leaves the sheet open, saying the payment is being started, for runCheckoutFlow to take over; the caller makes the payment
// and must call abandonCheckoutSheet() if that fails. Rejects with the same 'Checkout cancelled.' as the rest of the sheet.
// `ways` is the server's answer to pay-ways; nothing is worked out here.
export function chooseHowToPay({ name, ways }) {
  return new Promise((resolve, reject) => {
    showCheckoutSummary(checkoutSummaryLines({ name, totalCents: ways.card.totalCents, shippingCents: ways.shippingCents || 0, taxCents: ways.card.taxCents || 0, tabCents: ways.card.tabCents || 0 }, formatPriceCents));
    showSheetPart('ways');
    checkoutStatusEl.textContent = '';
    checkoutStatusEl.classList.remove('error');
    checkoutProgressEl.hidden = true;
    checkoutChargedAwaitingFinalize = false;
    checkoutStartingPayment = false;
    nameCloseControl('Cancel');
    checkoutPayByCardBtn.textContent = cardPayLine();
    checkoutPayByBankBtn.textContent = bankPayLine(ways.bank.totalCents, ways.bank.savingCents, { priceModel: bankPriceModelInForce() === true }); // #5813
    const choose = (method) => {
      checkoutPayByCardBtn.disabled = true;
      checkoutPayByBankBtn.disabled = true;
      checkoutCancelBtn.disabled = true;
      checkoutStartingPayment = true;
      rejectCheckoutFlow = null;
      checkoutStatusEl.textContent = PAYMENT_STARTING_STATUS;
      checkoutModalEl.focus({ preventScroll: true }); // the row just tapped is disabled now, and focus must not fall out of the sheet
      resolve(method);
    };
    checkoutPayByCardBtn.disabled = false;
    checkoutPayByBankBtn.disabled = false;
    checkoutPayByCardBtn.onclick = () => choose('card');
    checkoutPayByBankBtn.onclick = () => choose('bank');
    openCheckoutSheet(reject);
  });
}

// Closes a sheet left open by chooseHowToPay when the payment it was waiting for could not be made. Harmless when none is open.
export function abandonCheckoutSheet() {
  checkoutStartingPayment = false;
  rejectCheckoutFlow = null;
  if (checkoutModalEl.classList.contains('visible')) closeCheckoutModal();
}

// What the buyer reads once a bank payment has left the sheet: started, or waiting on two small deposits. Never "yours now".
export function bankPaymentNotice(bankPayment) {
  return bankPayment.state === 'needs_deposits'
    ? { title: BANK_NEEDS_DEPOSITS_TITLE, message: BANK_NEEDS_DEPOSITS_MESSAGE }
    : { title: BANK_ON_ITS_WAY_TITLE, message: bankOnItsWayMessage(bankPayment.amountCents, { usableNow: !!bankPayment.usableNow }) };
}

// Asks the server what paying each way costs, for the sheet's two rows. `ask(taxZip)` makes the request. Answers the ways and the
// ZIP it took to get them (a sale with no address on file asks for one ZIP first, once, and the payment then uses it too);
// `{ ways: null }` when no choice is to be drawn (the switch is off, bank is not offered, or the question failed: the card
// sheet then opens as it always has); or null when the shopper cancelled the ZIP question, which stops the purchase.
// `bankOffNote` is the line the card sheet carries when the bank is off for this account after a returned payment (#5141).
export async function askPayWays(ask, askForZip) {
  let usedTaxZip;
  const ways = await withTaxZip(async (taxZip) => {
    usedTaxZip = taxZip;
    try {
      return await ask(taxZip);
    } catch (err) {
      if (TAX_ZIP_CODES.includes(err?.code)) throw err;
      return { none: true };
    }
  }, askForZip);
  if (ways === null) return null;
  // #5141: an account whose bank returned an earlier payment is not offered the bank; the card sheet says why, in one line.
  return { ...payWaysForSheet(ways), taxZip: usedTaxZip };
}

// #4666 slice 2: the same sheet, card form, stages and retry rules Buy uses, for a basket's one payment ("One model, not
// a hybrid"). Resolves with finalizePurchase's answer (purchases and one delivery link per physical line); rejects when
// the person cancels, with the same 'Checkout cancelled.' message Buy's flow uses.
export function runBasketCheckoutFlow(intent, { totalCents, shippingCents = 0, taxCents = 0, tabCents = 0, note }) {
  return runCheckoutFlow(intent, { name: 'Your cart', totalCents, shippingCents, taxCents, tabCents, note }); // #5116: the cart's tax is its own line too
}

// #3116: e2e-only hook (same window.__test* convention as the other hooks in
// this file) -- runs the real checkout modal directly, so a test can drive
// the charged-but-not-finalized path with a stubbed Stripe and finalize
// response instead of needing real Stripe keys and a Shop-mode tap. Inert
// unless a test calls it.
window.__testRunCheckoutFlow = (intent, summary) => runCheckoutFlow(intent, summary);
// #5140: the same, for the choice of how to pay and the notice a bank payment closes on.
window.__testChooseHowToPay = (args) => chooseHowToPay(args);
window.__testAbandonCheckoutSheet = () => abandonCheckoutSheet();
window.__testBankPaymentNotice = (bankPayment) => bankPaymentNotice(bankPayment);
// #5143: the Refund policy window, as the product card's Return policy opens it.
window.__testOpenRefundPolicy = () => handleShopReturnPolicyClick();

// #659: read-only, no submit/confirm action -- just the close button, same
// as every other dismissible modal in this file (see #checkout-modal's own
// comment on why there's no backdrop-click-to-close convention here).
export function closeRefundPolicyModal() {
  refundPolicyModalEl.classList.remove('visible', 'over-confirm');
  closeModalA11y(refundPolicyModalEl);
  rearmConfirmModal(); // #5118: opened from the Buy dialog, the dialog gets its focus trap and Escape back
  // (#2515 used to re-arm the product-preview modal's focus trap here; the
  // product card that replaced it (#3651) is not a modal, so there is no trap
  // to re-arm and focus returns to the petal that opened this.)
}
// #5143: what a refund returns is worded for the state the payment switch is in (true or false), which the page read with the
// cart's configuration when it loaded. The paragraph in force is shown and the other hidden. `null` is a page that could not
// learn the state: neither figure is shown, and one line says the policy cannot be shown right now.
function drawRefundPolicy(paymentChoice) {
  for (const paragraph of refundPolicyModalEl.querySelectorAll('[data-payment-choice]')) {
    paragraph.hidden = paymentChoice === null || (paragraph.dataset.paymentChoice === 'on') !== paymentChoice;
  }
  const notLoaded = document.getElementById('refund-policy-not-loaded');
  notLoaded.textContent = paymentChoice === null ? REFUND_POLICY_NOT_LOADED : '';
  notLoaded.hidden = paymentChoice !== null;
  document.getElementById('refund-policy-modal-content').classList.toggle('not-loaded', paymentChoice === null);
}
export function handleShopReturnPolicyClick() {
  const open = (paymentChoice) => {
    drawRefundPolicy(paymentChoice);
    refundPolicyModalEl.classList.add('visible');
    openModalA11y(refundPolicyModalEl, closeRefundPolicyModal);
  };
  // Known since the page loaded, so the window opens at once. Only a page whose first read failed waits for a second one.
  const known = paymentChoiceInForce();
  if (known !== null) open(known);
  else void learnPaymentChoice().then(open);
}

// #3945: confetti at the product it was bought from, and the card says so. Never blocks, never
// throws into the purchase: the order is already recorded by the time this runs.
// `line` is what the card says in place of "Yours now." when the purchase has more to say (a tab purchase that carried sales tax, #5135).
function showPurchaseCelebration(review, line = undefined) {
  try {
    const mesh = review?.mesh;
    if (mesh?.parent) spawnConfettiBurst(mesh.position, mesh.parent);
  } catch { /* the celebration is decoration */ }
  markProductJustBought(review, line);
}

// #5784: a cart payment (or a cart of free products) is celebrated where the products stand, like Buy's own: confetti at each bought product
// that is loaded in the world, and "Yours now." on a card that is open. At most a dozen bursts, so a big cart is not a hitch; a bought
// product that is not loaded just has nothing to burst at. Never throws: the orders are already recorded.
const CART_CELEBRATION_MAX = 12;
export function celebrateBoughtProducts(purchases) {
  try {
    const ids = new Set((Array.isArray(purchases) ? purchases : []).map((p) => p?.instanceId).filter(Boolean));
    let shown = 0;
    for (const review of shopReviews) {
      if (shown >= CART_CELEBRATION_MAX) break;
      if (!ids.has(review?.mesh?.userData?.instanceId)) continue;
      showPurchaseCelebration(review);
      shown += 1;
    }
  } catch { /* the celebration is decoration */ }
}

// #4456: the price moved after the shopper saw it. The card's own copy of the price follows the server's, and the
// shopper is told, in terms of money, that nothing was charged and what to do next.
async function showPriceChanged(review, unitPriceCents) {
  const known = Number.isInteger(unitPriceCents);
  if (known) review.mesh.userData.template.priceCents = unitPriceCents;
  await showNotice({
    title: 'The price changed',
    message: known
      ? `The price is now ${formatPriceCents(unitPriceCents)}. You were not charged. Review it and buy again if you still want it.`
      : 'The price changed. You were not charged. Review the new price and buy again.',
    returnFocusEl: productCardBuyButton(),
  });
}

export async function handleShopProductBuyClick() {
  const review = shopTappedProduct;
  if (!review) return;
  const { name, priceCents, isTestModel } = review.mesh.userData.template;
  if (priceCents == null) return;
  // #1946 (owner correction): defense in depth alongside the canBuy gate
  // in updateReviewFade that already hides this button entirely for a test
  // model -- same belt-and-suspenders relationship priceCents == null
  // already has with its own .visible toggle.
  if (isTestModel) return;
  if (isSceneryProduct(review.mesh.userData.template)) return; // #5160 (d): the card offers no Buy for scenery; this is the backstop
  productCardBuyButton().disabled = true;
  const instanceId = review.mesh.userData.instanceId;
  let paymentStarted = false;
  try {
    // #3946: ask first what this purchase will do, without doing it. A purchase that takes a card
    // opens the one payment sheet (price, refund line, card field, Pay), so Pay is the one yes;
    // anything else keeps the one-tap confirm below. A refusal surfaces here, before any sheet.
    const quote = await getPurchaseQuote(instanceId);
    // #4456: the sheet and the Pay button show the price the shopper saw, and the server charges the live one. If
    // the seller changed it since this card was loaded, say so before anything is shown to pay.
    if (Number.isInteger(quote.unitPriceCents) && quote.unitPriceCents !== priceCents) {
      await showPriceChanged(review, quote.unitPriceCents);
      return;
    }
    // #5135: a purchase under the card minimum that the seller takes on a tab. The shopper has agreed to the tab and saved a card
    // (the modal asks once); the product is theirs at once and nothing is charged now. Any other case keeps the notice below.
    let cardTakesIt = false; // the server said this small product, with its sales tax, is a card payment after all
    let tabTaxZip; // the ZIP typed for the tab Buy, if any, so the card payment does not ask for it again
    if (quote.tabOffer?.action === 'add' || quote.tabOffer?.action === 'charge') {
      if (!quote.tabOffer.hasCard) {
        productCardBuyButton().disabled = false;
        const card = await askForTabCard({ capCents: quote.tabOffer.capCents ?? null });
        if (card.outcome === 'cancelled') return;
        productCardBuyButton().disabled = true;
      }
      // With sales tax the server may ask for the one ZIP a sale with no address on file is taxed at (the question every purchase uses), and a
      // product whose tax takes it to the card minimum by itself is not a tab purchase: it goes on to the card payment below, ZIP in hand.
      const tabbed = await buyOnTab({
        buy: (taxZip) => purchaseInstance(instanceId, { expectedUnitPriceCents: priceCents, payOnTab: true, taxZip }),
        askZip: askForTaxZip,
        // The saved card refused the charge that collects the tab: the tab's own window says so and takes another card, and the same Buy
        // is made once more. A saved card cannot be looked at or changed anywhere else, so this is the way out of a card that keeps refusing.
        askAnotherCard: async () => {
          productCardBuyButton().disabled = false;
          const card = await askForTabCard({ refused: true, capCents: quote.tabOffer.capCents ?? null });
          if (card.outcome !== 'cancelled') productCardBuyButton().disabled = true;
          return card;
        },
      });
      if (tabbed.outcome === 'cancelled') return;
      if (tabbed.outcome === 'bought') {
        clearPurchaseIdempotencyKey(instanceId);
        showPurchaseCelebration(review, tabBoughtLine(tabbed.tab, formatPriceCents));
        refreshOwnedAfterPurchase();
        return;
      }
      cardTakesIt = true;
      tabTaxZip = tabbed.taxZip;
    }
    // #5135: too small for a card, said here, before any sheet or confirm, with the sentence the server's own refusal would give.
    if (quote.belowCardMinimum && !cardTakesIt) {
      await showNotice({ title: 'Too small for a card', message: belowCardMinimumNotice({ priceModel: bankPriceModelInForce() === true }), returnFocusEl: productCardBuyButton() }); // #5813: under the model it names the cart
      return;
    }
    // #4599: a shipped product asks where it goes before anything starts, for every way of paying; the server checks the
    // address again, and the order keeps its own copy. A digital good never asks.
    let shippingAddress;
    if (quote.requiresShippingAddress) {
      productCardBuyButton().disabled = false;
      shippingAddress = await promptShippingAddress({ countries: quote.shippingCountries, places: quote.shippingPlaces });
      if (!shippingAddress) return;
      productCardBuyButton().disabled = true;
    }
    if (!quote.paysWithCard) {
      // #659: a one-line mention right at the moment of buying, alongside the
      // full Return policy button this same tapped product already surfaces
      // (#product-card-return-policy-btn) -- a plain sentence, the fact
      // worth knowing before saying yes.
      // #3278: its own in-app modal, not window.confirm(): a browser that
      // suppresses native dialogs answers false at once, so Buy did nothing and
      // said nothing (the same failure Sell > Manage Delete had, #3249).
      // The card's Buy button is live again while the confirm is open, so focus can return to it.
      productCardBuyButton().disabled = false;
      const confirmed = await confirmDestructive({
        title: 'Buy this product?',
        // #5120: this is the no-card path, which only an admin can reach (a seller without finished payouts): say plainly that it is a
        // test, so a confirmation and the confetti after it are not read as a real card payment.
        message: `Buy "${name}" for ${formatPriceCents(priceCents)}?${priceCents > 0 ? ` ${testPurchaseSentence(quote.payoutsState)}` : ''}`,
        // #5118: the refund sentence is its own smaller line, and "Return policy" opens the policy over this dialog.
        note: { before: 'Refunds return 99% — see ', linkText: 'Return policy', after: '.', onLink: () => { refundPolicyModalEl.classList.add('over-confirm'); handleShopReturnPolicyClick(); } },
        confirmLabel: 'Buy',
        variant: 'primary',
        returnFocusEl: productCardBuyButton(),
      });
      if (!confirmed) return;
      productCardBuyButton().disabled = true;
    }
    // #5116: a sale with no address on file to tax it at (a digital good, nothing saved) is refused before any card with a request for one
    // ZIP; it is asked for here, once, and the same Buy goes ahead with it. Cancelling stops the purchase; nothing was charged.
    // #5140: a purchase that takes a payment first asks what each way of paying costs; when the server offers both, the sheet
    // opens on the choice, and the payment is made for the way chosen (a card and a bank payment charge different amounts).
    let paymentMethod;
    let waysTaxZip = tabTaxZip;
    let bankOffNote;
    if (quote.paysWithCard && quote.choosesHowToPay) {
      const asked = await askPayWays((taxZip) => getPurchasePayWays(instanceId, { shippingAddress, taxZip: taxZip ?? tabTaxZip }), askForTaxZip);
      if (!asked) return;
      waysTaxZip = asked.taxZip ?? tabTaxZip;
      bankOffNote = asked.bankOffNote;
      if (asked.ways) paymentMethod = await chooseHowToPay({ name, ways: asked.ways });
    }
    const result = await withTaxZip(async (taxZip) => {
      productCardBuyButton().disabled = true;
      try {
        return await purchaseInstance(instanceId, { expectedUnitPriceCents: priceCents, shippingAddress, taxZip: taxZip ?? waysTaxZip, paymentMethod });
      } catch (err) {
        abandonCheckoutSheet(); // the sheet the choice left open, if any: the payment it was waiting for was not made
        productCardBuyButton().disabled = false;
        throw err;
      }
    }, askForTaxZip);
    if (!result || !result.requiresPayment) abandonCheckoutSheet();
    if (!result) return;
    if (result.requiresPayment) {
      paymentStarted = true; // from here a card can be charged, so "you were not charged" is no longer ours to say (#4461)
      // #4812: what Pay charges is the server's own figure (goods plus any shipping), never the card's price alone.
      const finalized = await runCheckoutFlow(result, { name, totalCents: Number.isInteger(result.chargeCents) ? result.chargeCents : priceCents, shippingCents: result.shippingCents || 0, taxCents: result.taxCents || 0, note: bankOffNote }); // #5116: the tax the server added, shown as its own line
      // #473: only clear the persisted idempotency key (see purchaseInstance
      // in src/api.js) once the purchase has genuinely finalized -- a
      // network failure anywhere before this point should leave it in
      // place so a retried "Buy" click reuses the same key instead of
      // risking a second real PaymentIntent for the same attempt.
      clearPurchaseIdempotencyKey(instanceId);
      // #5140: a bank payment has started (or waits on its deposits). The order is placed when the money arrives, so there is no
      // confetti and nothing is owned yet: one notice says what happens next, and My purchases lists it meanwhile.
      if (finalized.bankPayment) {
        await showNotice({ ...bankPaymentNotice(finalized.bankPayment), returnFocusEl: productCardBuyButton() });
        return;
      }
      // #454: the ONLY time this link is ever shown -- the server never
      // stores the raw token, only its hash, so there is no "my orders"
      // page to come back and find it later. Present for a physical
      // (non-digital-good) purchase only; a digital good pays the seller
      // out instantly with nothing to confirm.
      // #3249: a notice the buyer can select and copy from, not alert() --
      // a suppressed alert would also have lost the link for good.
      // #3945: the confirmation is in the world (confetti at the product, "Yours now." on its
      // card). A sheet stays only where something would be lost without it: the delivery link is
      // shown once and the buyer must be able to select it (#3249).
      showPurchaseCelebration(review);
      if (finalized.deliveryConfirmUrl) {
        await showNotice({
          title: 'Purchase complete',
          message: 'Once you receive it, confirm delivery with this link so the seller gets paid. It is shown only once, so copy it now.',
          copyText: finalized.deliveryConfirmUrl,
          returnFocusEl: productCardBuyButton(),
        });
      }
    } else {
      clearPurchaseIdempotencyKey(instanceId);
      // #3255: real payments are live, so this branch (free / zero-price items
      // and any path that returns the purchase directly) reads the same as the
      // paid branch above rather than the dev-era "simulated" wording.
      showPurchaseCelebration(review);
    }
    // #3681: what was just bought may now be owned (an avatar, an animation).
    refreshOwnedAfterPurchase();
    // #3256 (owner report): no immediate "Leave feedback for the seller?"
    // prompt here. Right after buying is too early to judge accuracy,
    // timeliness or communication (the buyer had not even equipped the
    // item); My purchases offers "Rate this seller" per purchase for when
    // they actually know how it went (#3198).
  } catch (err) {
    if (err.code === 'price_changed') {
      // The race the quote could not catch: the seller changed it between the quote and Buy. Nothing was charged.
      await showPriceChanged(review, err.body?.unitPriceCents);
    } else if (err.message !== 'Checkout cancelled.') {
      // #4461: a refusal at Buy time that is about the person's own account says so, says nothing was charged
      // (a 401 or a verification refusal comes from the quote or the purchase request, before any card is
      // touched), and then offers the step that fixes it, instead of the server's bare "Not authenticated".
      const accountRefusal = paymentStarted ? null : buyTimeAccountRefusal(err, { requireLogin, requireVerification, currentAuthUser: () => currentAuthUser, setCurrentAuthUser });
      await showNotice({
        title: err.chargedClosed ? 'Your payment went through' : "Purchase didn't go through",
        message: accountRefusal?.message || err.message || 'Couldn\'t complete this purchase.',
        returnFocusEl: productCardBuyButton(),
      });
      if (accountRefusal) await accountRefusal.fix().catch(() => {});
    }
  } finally {
    productCardBuyButton().disabled = false;
  }
}
