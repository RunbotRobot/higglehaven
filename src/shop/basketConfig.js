// The customer-facing word is "cart" (#5022); basket stays the internal name (routes, tables, switch, files).
// #4664: whether a basket can be paid for yet. Add to basket and the Basket petal are drawn only when it can (a control is
// not drawn for a person it can only refuse), and they appear together on the day the server's switch flips. Read once
// per page, from the public GET /api/basket-config; until the answer is in, and when it cannot be read, nothing is drawn
// (it fails closed here, unlike an anti-abuse check, because a missing basket costs a shopper nothing and a basket that
// cannot be paid for costs them a dead end).
import { fetchBasketConfig } from '../api.js';

let enabled = false;
let loading = null;
const listeners = new Set();
// #5143: the payment switch, from the same answer. true or false once the server has said; null until then and when the
// answer could not be read. Unlike the cart, an unknown here is not treated as off: what a refund returns is worded
// differently in the two states, so a page that does not know says neither (see refundNoteFor in shared/payment-copy.js).
let paymentChoice = null;
let relearning = null;
// #5812: the price model switch, from the same answer: true or false once the server has said, null until then. Sell draws its two price fields only on true.
let bankPriceModel = null;
export function bankPriceModelInForce() { return bankPriceModel; }
// #6031: whether Build's Prompt entry can be answered (the image provider is set up on the server), from the same answer: true or
// false once the server has said, null until then and when it could not be read (the entry is then left as it is: a config read
// that failed must not take a working feature away).
let promptBuild = null;
export function promptBuildInForce() { return promptBuild; }
export async function learnPromptBuild({ fetchConfig = fetchBasketConfig } = {}) {
  if (promptBuild !== null) return promptBuild;
  try {
    await loadBasketConfig();
    if (promptBuild === null) notePaymentChoice(await fetchConfig());
  } catch { /* unknown stays unknown */ }
  return promptBuild;
}
export async function learnBankPriceModel({ fetchConfig = fetchBasketConfig } = {}) {
  if (bankPriceModel !== null) return bankPriceModel;
  try {
    await loadBasketConfig(); // the answer the page already asked for, if it is on its way
    if (bankPriceModel === null) notePaymentChoice(await fetchConfig());
  } catch { /* unknown stays unknown: the old single price field is drawn */ }
  return bankPriceModel;
}

export function paymentChoiceInForce() {
  return paymentChoice;
}

// Resolves to true, false, or null. The answer read when the page loaded is used when there is one; when that read failed,
// the server is asked again (once at a time), so a surface that needs to know can wait for it.
export async function learnPaymentChoice({ fetchConfig = fetchBasketConfig } = {}) {
  if (paymentChoice !== null) return paymentChoice;
  if (loading) await loading;
  if (paymentChoice !== null) return paymentChoice;
  if (!relearning) {
    relearning = Promise.resolve().then(fetchConfig)
      .then((config) => { notePaymentChoice(config); })
      .catch(() => {})
      .finally(() => { relearning = null; });
  }
  await relearning;
  return paymentChoice;
}

function notePaymentChoice(config) {
  if (typeof config?.paymentChoice === 'boolean') paymentChoice = config.paymentChoice;
  if (typeof config?.bankPriceModel === 'boolean') bankPriceModel = config.bankPriceModel; // #5812
  if (typeof config?.promptBuild === 'boolean') promptBuild = config.promptBuild; // #6031
}

export function basketCheckoutEnabled() {
  return enabled;
}

export function onBasketConfig(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function loadBasketConfig() {
  if (!loading) {
    loading = fetchBasketConfig()
      .then((config) => {
        notePaymentChoice(config);
        enabled = config?.checkoutEnabled === true;
        if (enabled) for (const listener of listeners) listener();
        return enabled;
      })
      .catch(() => false);
  }
  return loading;
}

// #5784: with the Buy button gone the cart is the one way to buy, so a read that failed (or said off) is not the page's last word:
// it is asked again when a product card opens and still has no cart, which is what makes the card's line ("open it again in a
// moment") true. One request at a time, and none while the cart is on. Whoever listens (the card, the Cart petal) hears when it turns on.
let retrying = null;
export function retryBasketConfig() {
  if (enabled) return Promise.resolve(true);
  if (!retrying) {
    retrying = Promise.resolve(loading)
      .then(() => {
        if (enabled) return true;
        loading = null;
        return loadBasketConfig();
      })
      .finally(() => { retrying = null; });
  }
  return retrying;
}

// For tests only.
export function forgetBasketConfig() { enabled = false; loading = null; paymentChoice = null; relearning = null; bankPriceModel = null; promptBuild = null; retrying = null; }
