// #5276: one length a person types. In metres it is the one number field it always was; in feet it is two, feet and inches
// (inches take a decimal), so nobody types 1.09 ft. Storage stays metres: the field hands back and takes metres.
import { getUnits, toDisplayLength, fromDisplayLength, splitFeetInches, joinFeetInches } from '../settings.js';

// input: the existing number field (metres, or the feet part in feet). unitEl: its unit label, if the page has one.
// label: what the field is called ("Width"), for the inches field's name. onInput runs when either part changes.
export function attachLengthField({ input, unitEl = null, label = 'Size', onInput = () => {} }) {
  const inches = document.createElement('input');
  inches.type = 'number';
  inches.step = '0.1';
  inches.min = '0';
  inches.className = 'length-inches-input'; // its own class, so a test or style that finds "the size input" by class still finds one per dimension
  inches.setAttribute('aria-label', `${label} inches`);
  const inchesUnit = document.createElement('span');
  inchesUnit.className = unitEl ? `${unitEl.className} length-inches-unit` : 'length-inches-unit';
  inchesUnit.textContent = 'in';
  const feetUnit = unitEl || document.createElement('span');
  if (!unitEl) {
    feetUnit.className = 'length-feet-unit';
    input.after(feetUnit);
  }

  const inFeet = () => getUnits() === 'ft';
  function refresh() {
    const feet = inFeet();
    // In metres the inches field is not on the page at all (a form with one field per dimension stays exactly as it was).
    if (feet) { if (!inches.isConnected) feetUnit.after(inches, inchesUnit); } else { inches.remove(); inchesUnit.remove(); }
    input.setAttribute('aria-label', feet ? `${label} feet` : label);
    input.step = feet ? '1' : '0.01';
    input.min = feet ? '0' : input.min;
    if (!unitEl) feetUnit.textContent = feet ? 'ft' : '';
    if (!feet) input.removeAttribute('aria-label');
  }
  input.addEventListener('input', () => onInput());
  inches.addEventListener('input', () => onInput());

  function getMeters() {
    if (!inFeet()) return fromDisplayLength(Number(input.value));
    return joinFeetInches(input.value, inches.value);
  }
  function setMeters(meters) {
    if (!inFeet()) {
      input.value = toDisplayLength(meters).toFixed(2);
      inches.value = '';
      return;
    }
    const split = splitFeetInches(meters);
    input.value = String(split.feet);
    inches.value = String(split.inches);
  }
  refresh();
  return { getMeters, setMeters, refresh, inchesInput: inches };
}
