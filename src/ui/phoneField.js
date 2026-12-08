// #5164 (owner, 2026-12-08): "When we have a phone number field ... let's make it show (xxx) xxx-xxxx format after the user leaves the
// field." One shared control for every phone field (the seller payout form, the builder payout form, a saved address). Typing is free: the
// format is applied on leaving the field. A ten-digit number is shown as (xxx) xxx-xxxx; anything else (a country code, a "+", an
// extension, letters) is left exactly as typed and never mangled. What is sent is the digits for a ten-digit number and the text as typed
// for anything else, so the server and the provider see what they saw before.

// Only digits, spaces, dashes, dots and brackets may be rearranged; any other character means "not a plain local number".
const PLAIN_PHONE = /^[\d\s().-]*$/;

export function formatPhone(text) {
  const raw = String(text ?? '');
  const trimmed = raw.trim();
  if (!PLAIN_PHONE.test(trimmed)) return raw;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length !== 10) return raw;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

export function phoneToSend(text) {
  const raw = String(text ?? '');
  const trimmed = raw.trim();
  if (!PLAIN_PHONE.test(trimmed)) return raw;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length === 10 ? digits : raw;
}

// Makes an <input> a phone field: the phone keyboard, the autocomplete hint, and the format on leaving it.
export function attachPhoneFormat(input) {
  input.type = 'tel';
  input.inputMode = 'tel';
  input.autocomplete = 'tel';
  input.addEventListener('blur', () => { input.value = formatPhone(input.value); });
  if (input.value) input.value = formatPhone(input.value);
  return input;
}
