// #5803 (owner: "Let's make the 'Save Price' button only enable if the price typed in is different than the current price. If there
// are any similar fields in the app, we might give them the same behavior."): a Save beside a single field is live only while the
// field holds something different from what is saved. One helper, so the next field gets it for free.
//
// The button is never hidden. It stays focusable and says what it is to a screen reader: while there is nothing to save it carries
// `aria-disabled="true"` and the class `is-unchanged`, and a press on it does nothing (this listener is registered before the
// button's own, so it stops the press first). A save the server refuses leaves the field as typed, so the button stays live and
// the reason is shown by the caller as before.
import { hasFractionOfACent, FRACTION_OF_A_CENT_MESSAGE } from '../priceInput.js';

// A typed price against the saved one, as money: "0.5", "0.50" and "$0.50" are the same price. Returns { dirty, problem }.
// A blank box means "no price" (a deliberate way to take a price off, which Save has always allowed), so it is a change only
// where there is a price to take off. An unreadable, fractional or too large entry is never a change, and `problem` is the line to
// show for it (the same words Save has always used). `currentCents` is null for a product with no price.
export function priceEntryChange(text, currentCents, { maxCents = 100_000_000, maxText = 'That price is higher than the limit.' } = {}) {
  const cleaned = String(text ?? '').trim().replace(/[$,]/g, '');
  if (cleaned === '') return { dirty: currentCents != null, problem: '' };
  const dollars = Number(cleaned);
  if (!Number.isFinite(dollars) || dollars < 0) return { dirty: false, problem: 'Price must be a non-negative number, or left blank.' };
  if (hasFractionOfACent(cleaned)) return { dirty: false, problem: FRACTION_OF_A_CENT_MESSAGE };
  const cents = Math.round(dollars * 100);
  if (cents > maxCents) return { dirty: false, problem: maxText };
  return { dirty: cents !== currentCents, problem: '' };
}

// Two JSON-able values that mean the same saved thing (a description with its detail rows, say).
export function sameValue(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

// A plain-text picture of every field in a panel (value of each input, ticked or not), so a panel of many fields can ask "is this what
// was saved?" by comparing two pictures. `fields` is the panel's inputs (a querySelectorAll result, or any array of them).
export function fieldsSnapshot(fields) {
  return JSON.stringify(Array.from(fields, (el) => (el.type === 'checkbox' || el.type === 'radio' ? !!el.checked : String(el.value ?? ''))));
}

// Binds a Save button to a field's changes. `isDirty` answers whether the field differs from what is saved; `watch` lists the
// elements whose typing or change should re-ask (a container works: input, change and click bubble). Returns { refresh }, which the
// caller also runs after a load, a save or a reopen.
export function bindDirtySave(button, { isDirty, watch = [] }) {
  button.addEventListener('click', (event) => {
    if (button.classList.contains('is-unchanged')) { event.stopImmediatePropagation(); event.preventDefault(); }
  });
  const refresh = () => {
    const dirty = Boolean(isDirty());
    button.classList.toggle('is-unchanged', !dirty);
    if (dirty) button.removeAttribute('aria-disabled');
    else button.setAttribute('aria-disabled', 'true');
    return dirty;
  };
  for (const el of watch) {
    el.addEventListener('input', refresh);
    el.addEventListener('change', refresh);
    el.addEventListener('click', refresh); // Add a detail and Remove change the rows without typing
  }
  refresh();
  return { refresh };
}
