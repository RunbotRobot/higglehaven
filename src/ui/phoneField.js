// #5164 (owner, 2026-12-08): "When we have a phone number field ... let's make it show (xxx) xxx-xxxx format after the user leaves the
// field." One shared control for every phone field (the seller payout form, the builder payout form, a saved address). Typing is free: the
// format is applied on leaving the field. A ten-digit number, or a United States number given with +1 or a leading 1, is shown as (xxx) xxx-xxxx; anything else (another
// country code, an extension, letters) is left exactly as typed and never mangled. What is sent is the ten digits for those and the text as typed
// for anything else, so the server and the provider see what they saw before.

// Only digits, spaces, dashes, dots and brackets may be rearranged; any other character means "not a plain local number".
const PLAIN_PHONE = /^[\d\s().-]*$/;
// A United States number given with its country code ("+1 206 555 0100"), which is how a phone's autofill often offers it.
const PLUS_ONE = /^\+1[\s().-]*[\d\s().-]*$/;

// The ten digits of a United States number, however it was typed or filled in (with or without a leading "+1" or 1), or null
// for anything else (a foreign number, an extension, letters, too few or too many digits), which is left exactly as typed.
function usTenDigits(text) {
  const trimmed = String(text ?? '').trim();
  let digits;
  if (PLUS_ONE.test(trimmed)) digits = trimmed.slice(2).replace(/\D/g, '');
  else if (PLAIN_PHONE.test(trimmed)) {
    digits = trimmed.replace(/\D/g, '');
    if (digits.length === 11 && digits[0] === '1') digits = digits.slice(1);
  } else return null;
  return digits.length === 10 ? digits : null;
}

export function formatPhone(text) {
  const digits = usTenDigits(text);
  if (!digits) return String(text ?? '');
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

export function phoneToSend(text) {
  return usTenDigits(text) ?? String(text ?? '');
}

// Makes an <input> a phone field: the phone keyboard, the autocomplete hint, and the format on leaving it.
export function attachPhoneFormat(input) {
  input.type = 'tel';
  input.inputMode = 'tel';
  input.autocomplete = 'tel';
  // On leaving the field and also when its value is committed ("change"), so going on by the keyboard's Next or Go, or by a step's own
  // button, cannot skip the format. A phone's autofill fires "change" too, so a filled-in +1 number is shown the same way.
  const apply = () => { const shown = formatPhone(input.value); if (shown !== input.value) input.value = shown; };
  input.addEventListener('blur', apply);
  input.addEventListener('change', apply);
  if (input.value) input.value = formatPhone(input.value);
  return input;
}
