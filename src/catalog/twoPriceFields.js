// #5812 (leaf 6 of #5795, slice b2): the two price fields on a Sell surface. Given the surface's existing price input (the price in the world) and
// the line under it, this draws a second field, "Price by bank", beside it, keeps the two in step as the seller types (src/catalog/twoPrices.js),
// says what the seller receives, and reports which one was typed for the save. It does nothing at all until the server says the price model is on
// (GET /api/basket-config bankPriceModel, the owner's yes): then the page is exactly what it was.
import { bankPriceModelInForce, learnBankPriceModel } from '../shop/basketConfig.js';
import { followTyped, centsFromText, priceFieldsForSave, youReceiveLine } from './twoPrices.js';

const CARD_LABEL = 'Price in the world (by card)';
const BANK_LABEL = 'Price by bank';

// Returns { ready, saveFields, problem, reset }:
//   ready        a promise that settles once the answer is known and the field is drawn (or not)
//   saveFields() what to add to the product save: { priceTyped, ... }, or {} while the model is off (the old single price)
//   problem()    the sentence to show when the typed price cannot be one (the price in the world from 1 to 31 cents), else ''
//   reset()      call when the form is cleared
export function mountTwoPriceFields({ cardInput, receivesEl, onChange = null, learn = learnBankPriceModel, inForce = bankPriceModelInForce } = {}) {
  let typed = 'card'; // which field the seller typed last
  let bankInput = null;
  let current = { typedCents: null, bankCents: null, problem: undefined };

  const paint = () => {
    if (!receivesEl) return;
    const line = current.problem ? '' : youReceiveLine(current.bankCents);
    receivesEl.textContent = line;
    receivesEl.hidden = line === '';
  };
  const follow = (which) => {
    typed = which;
    const source = which === 'bank' ? bankInput : cardInput;
    const other = which === 'bank' ? cardInput : bankInput;
    const result = followTyped(which, source.value);
    current = { typedCents: result.typedCents, bankCents: result.bankCents, problem: result.problem };
    // The other field follows what was typed. It is left alone while the typed field is blank or is not an amount (the form's own check says why),
    // and cleared when the typed price cannot have a bank price.
    if (result.typedCents !== null) other.value = result.otherText;
    else other.value = '';
    paint();
    if (onChange) onChange(); // a surface with a Save that watches the price field (the field it follows is changed without an input event)
  };

  const draw = () => {
    if (bankInput || inForce() !== true) return;
    let cardLabel = cardInput.closest('label');
    // The label's own words: the first text of the label, before its input.
    if (cardLabel) {
      const textNode = [...cardLabel.childNodes].find((node) => node.nodeType === 3 && node.textContent.trim() !== '');
      if (textNode) textNode.textContent = '\n            ' + CARD_LABEL + '\n            ';
    }
    else if (cardInput.getAttribute('aria-label')) {
      // A field named only for a screen reader (the showroom card's row): it gets a visible label of its own, so the two fields read alike.
      cardInput.removeAttribute('aria-label');
      cardLabel = document.createElement('label');
      cardLabel.append(CARD_LABEL);
      cardInput.before(cardLabel);
      cardLabel.append(cardInput);
    } else {
      // A bare field (Edit price in My products): the two fields need their words once there are two.
      const caption = document.createElement('div');
      caption.className = 'field-hint';
      caption.textContent = CARD_LABEL;
      cardInput.before(caption);
    }
    const label = document.createElement('label');
    label.className = cardLabel?.className || '';
    label.append(BANK_LABEL);
    bankInput = document.createElement('input');
    bankInput.className = cardInput.className; // the same look as the field it sits beside, on every surface
    bankInput.type = 'text';
    bankInput.inputMode = 'decimal';
    bankInput.autocomplete = 'off';
    bankInput.id = (cardInput.id || 'price') + '-bank';
    bankInput.setAttribute('aria-describedby', receivesEl?.id || '');
    label.append(bankInput);
    bankInput.style.display = 'block'; // its label text above it, as the price field has
    (cardLabel || cardInput).after(label);
    cardInput.addEventListener('input', () => follow('card'));
    bankInput.addEventListener('input', () => follow('bank'));
    if (cardInput.value.trim() !== '') follow('card');
  };

  const ready = Promise.resolve(learn()).then(draw).catch(() => {});

  return {
    ready,
    saveFields() {
      if (!bankInput || current.typedCents === null) return {};
      return priceFieldsForSave(typed, current.typedCents);
    },
    problem() { return bankInput && current.problem ? current.problem : ''; },
    // The card field was filled in by the page (not typed): the bank field follows it, or empties.
    refresh() {
      if (!bankInput) return;
      typed = 'card';
      if (cardInput.value.trim() !== '') follow('card');
      else { bankInput.value = ''; current = { typedCents: null, bankCents: null, problem: undefined }; paint(); }
    },
    reset() {
      typed = 'card';
      current = { typedCents: null, bankCents: null, problem: undefined };
      if (bankInput) bankInput.value = '';
      paint();
    },
    // The bank price field's text as cents (for a surface that needs the number), or null.
    bankCents() { return bankInput ? centsFromText(bankInput.value) : null; },
  };
}
