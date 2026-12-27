// #4812 / #4603 (slice 5): whether a seller's shipping-cost fields are drawn. They are drawn only while the server can charge a
// stored cost (the `SHIPPING_COSTS_ENABLED` switch, which is the owner's own yes), read once per page from the public
// GET /api/shipping-config, so a seller is never offered a field that nothing will charge ("a control is not drawn for a person it
// can only refuse"). Until the answer is in, and when it cannot be read, nothing is drawn (fails closed: a missing field costs a
// seller nothing). This replaces the `?shipcost=included` address the owner tried the fields behind; one model, not a hybrid.
import { bankPriceModelInForce, learnBankPriceModel } from '../shop/basketConfig.js'; // #5812
let enabled = false;
let loading = null;
const listeners = new Set();

export function shippingCostFieldsOn() {
  return enabled;
}

// Called when the answer arrives and it is yes, so a surface built before it can draw its fields.
export function onShippingConfig(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function loadShippingConfig() {
  if (!loading) {
    loading = import('../api.js')
      .then(({ fetchShippingConfig }) => fetchShippingConfig())
      .then((config) => {
        enabled = config?.costsEnabled === true;
        if (enabled) for (const listener of listeners) listener();
        return enabled;
      })
      // #4970: a failed read is not remembered: the next ask tries again, so one dropped request does not leave the switch off for the rest of
      // the page (an answer, yes or no, is kept, so with the answer in hand nothing is asked twice).
      .catch(() => { loading = null; return false; });
  }
  return loading;
}

// Dollars typed by a seller ("12.50", "$12", "") to whole cents; '' is no cost (0). NaN when it is not an amount.
export function shippingCostCentsFromInput(text) {
  const clean = String(text ?? '').trim().replace(/^\$/, '');
  if (clean === '') return 0;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(clean)) return Number.NaN;
  return Math.round(Number(clean) * 100);
}

// #4603 (slice 3): the optional lower amount for each item after the first, in dollars. Empty means none (each further item costs
// the zone's own amount again, which is NOT the same as typing 0, free). null when empty, NaN when it is not an amount.
export function shippingAdditionalCentsFromInput(text) {
  if (String(text ?? '').trim() === '') return null;
  return shippingCostCentsFromInput(text);
}

// The one refusal for the pair, in the seller's words (null when fine): the each-additional amount can only lower the shipping.
export function shippingAdditionalProblem(costCents, additionalCents) {
  if (additionalCents === null || additionalCents === undefined) return null;
  if (Number.isNaN(additionalCents)) return 'Enter each additional product as dollars, like 4.00, or leave it empty.';
  if (!(costCents > 0)) return 'Set the shipping cost first, then a lower amount for each additional product.';
  if (additionalCents > costCents) return 'Each additional product cannot cost more than the first.';
  return null;
}

// What to store for a zone: the amount, or nothing (empty, or the same as the zone's own amount, which says nothing).
export function shippingAdditionalToStore(costCents, additionalCents) {
  if (additionalCents === null || additionalCents === undefined || Number.isNaN(additionalCents)) return null;
  if (!(costCents > 0) || additionalCents >= costCents) return null;
  return additionalCents;
}

// #4965: an amount box with its caption above it, so the label stays on screen once a value is typed and when the box is narrow (a
// placeholder is gone with the first digit). The caption is aria-hidden: the input's own aria-label already names zone and amount.
export function shippingAmountField(input, caption, helper = null) {
  const wrap = document.createElement('span');
  wrap.className = 'upload-shipping-amount';
  const text = document.createElement('span');
  text.className = 'upload-shipping-amount-caption';
  text.setAttribute('aria-hidden', 'true');
  text.textContent = caption;
  input.placeholder = '';
  wrap.append(text, input);
  if (helper) {
    const line = document.createElement('span');
    line.className = 'upload-shipping-amount-helper';
    line.textContent = helper;
    wrap.append(line);
    // #5812 (leaf 6 of #5795): with the two-price model on, a shipping amount is a bank-side amount like the price (the seller receives 97% of it).
    // Drawn only once the server has said the model is on; nothing is added while it is off.
    if (helper === SHIPPING_COST_HELPER) {
      // The line is added only once the server has said the model is on (not hidden by an attribute: the helper's class sets its own display).
      Promise.resolve(learnBankPriceModel()).then(() => {
        if (bankPriceModelInForce() !== true) return;
        const note = document.createElement('span');
        note.className = 'upload-shipping-amount-helper';
        note.textContent = SHIPPING_BANK_NOTE;
        wrap.append(note);
      }).catch(() => {});
    }
  }
  return wrap;
}

export const SHIPPING_COST_CAPTION = 'Shipping cost, $';
// #5282: the one line under it on the Add a product step: the box starts empty and is required, and 0 is how free shipping is said.
export const SHIPPING_COST_HELPER = 'Enter 0 for free shipping';
export const SHIPPING_BANK_NOTE = 'A bank-side amount, like the bank price: you receive 97% of it.';
export const SHIPPING_ADDITIONAL_CAPTION = 'Each additional product, $ (optional)';
