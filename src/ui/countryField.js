// #5164 leaf 2 (owner, 2026-12-08): "the country field should be a picker, in case the user doesn't know the two-letter code. But I hate
// scrolling through hundreds of countries. Make sure the user can type to jump to the country they want." One shared control for every
// place a country is asked for. The field shows country names and offers them as the person types (a browser's own suggestion list, so it
// is a phone keyboard and a screen reader's combobox, not a second widget); a two-letter code typed by someone who knows it works too;
// what the form sends stays the two-letter code, never the text. The text-to-code rule is resolveCountryCode below; the control that uses it is
// still to come (the owner's decision of 2026-12-09: a real picker with a search box, not a text box with a suggestion list, which Android
// Chrome shows nothing in once the box is filled). Until another country is supported, the payout forms show the United States as fixed text.
import { shippingCountryOptions } from '../shop/shippingCountries.js';

// Lower case, accents removed, so "cote d'ivoire" finds "Côte d'Ivoire" and a capital never matters.
function plain(text) {
  return String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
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

// #5164 (owner, 2026-12-09): the payout forms are for the United States only today, so the country is fixed text, not a control that looks
// tappable: the input stays (hidden) holding the code the form sends, and the name and one plain line show in its place. The server refuses
// any other country with the same sentence (worker/lib/seller-profile.js). When another country is supported the real picker replaces this.
export const PAYOUT_COUNTRY_NOTE = 'Payouts are available to sellers in the United States for now.';
export function fixCountryToUnitedStates(input) {
  input.type = 'hidden';
  input.value = 'US';
  // The field is no longer a control, so its wrapper stops being a <label> (nothing to focus, and a label that holds the name "United States"
  // would also answer a search for the label "State").
  const wrap = input.closest('label');
  if (wrap) {
    const plainWrap = document.createElement('div');
    plainWrap.className = wrap.className;
    plainWrap.append(...wrap.childNodes);
    wrap.replaceWith(plainWrap);
  }
  const name = document.createElement('span');
  name.className = 'payout-fixed-value';
  name.textContent = 'United States';
  const note = document.createElement('span');
  note.className = 'payout-why';
  note.textContent = PAYOUT_COUNTRY_NOTE;
  input.after(name, note);
  return input;
}
