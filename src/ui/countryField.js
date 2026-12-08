// #5164 leaf 2 (owner, 2026-12-08): "the country field should be a picker, in case the user doesn't know the two-letter code. But I hate
// scrolling through hundreds of countries. Make sure the user can type to jump to the country they want." One shared control for every
// place a country is asked for. The field shows country names and offers them as the person types (a browser's own suggestion list, so it
// is a phone keyboard and a screen reader's combobox, not a second widget); a two-letter code typed by someone who knows it works too;
// what the form sends stays the two-letter code, read with getCountryCode(), never the text.
import { shippingCountryOptions } from '../shop/shippingCountries.js';

// Lower case, accents removed, so "cote d'ivoire" finds "Côte d'Ivoire" and a capital never matters.
function plain(text) {
  return String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
}

// The code a person's text means, or '' when it means none (or more than one). A name or a two-letter code matches exactly; failing
// that, text that begins exactly one country's name does ("united ki" is the United Kingdom, "united" is not one country).
export function resolveCountryCode(text, options = shippingCountryOptions()) {
  const typed = plain(text);
  if (!typed) return '';
  const byCode = options.find((option) => option.code.toLowerCase() === typed);
  if (byCode) return byCode.code;
  const byName = options.find((option) => plain(option.name) === typed);
  if (byName) return byName.code;
  const starts = options.filter((option) => plain(option.name).startsWith(typed));
  return starts.length === 1 ? starts[0].code : '';
}

let listCount = 0;

// Makes an <input> a country field showing `value` (a code) as its name. Returns the <datalist> of names, which sits beside the input (put
// it there yourself when the input has no parent yet).
export function attachCountryPicker(input, { value = '', options = shippingCountryOptions() } = {}) {
  const list = document.createElement('datalist');
  list.id = `country-options-${++listCount}`;
  for (const { name } of options) {
    const option = document.createElement('option');
    option.value = name;
    list.appendChild(option);
  }
  input.type = 'text';
  input.autocomplete = 'country-name';
  input.setAttribute('list', list.id);
  input.setAttribute('autocapitalize', 'words');
  input.spellcheck = false;
  if (input.parentNode) input.after(list); // else the caller puts the returned list beside the input
  input._countryOptions = options;
  const nameOf = (code) => options.find((option) => option.code === code)?.name;
  if (value && nameOf(value)) input.value = nameOf(value);
  // On leaving the field a text that means one country becomes that country's full name; anything else stays as typed, so the person
  // sees what is wrong and is not given a guess.
  input.addEventListener('blur', () => {
    const code = resolveCountryCode(input.value, options);
    if (code) input.value = nameOf(code);
  });
  return list;
}

export function getCountryCode(input) {
  return resolveCountryCode(input.value, input._countryOptions || shippingCountryOptions());
}
