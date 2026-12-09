// #5164 C (owner, 2026-12-08): "let's show xxx-xx- in gray, with what the person types showing after in normal black as they type."
// The last four digits of an SSN are all higglehaven asks for. The grey lead is a fixed picture of what is not being asked for: it is
// not a placeholder standing in for a value (it stays while typing), it cannot be edited or selected into, and a screen reader never
// hears it (the input keeps its own label). Digits only, the numeric keyboard, four at most. Nothing typed is stored or logged.

export const SSN_LEAD = 'xxx-xx-';

export function digitsOnly4(text) {
  return String(text ?? '').replace(/\D/g, '').slice(0, 4);
}

// Wraps an existing <input> in a box that reads `xxx-xx-` in grey ahead of the typed digits. Returns the box.
export function attachSsnLast4(input) {
  const box = document.createElement('span');
  box.className = 'ssn-box';
  const lead = document.createElement('span');
  lead.className = 'ssn-lead';
  lead.setAttribute('aria-hidden', 'true');
  lead.textContent = SSN_LEAD;
  input.parentNode?.insertBefore(box, input);
  box.append(lead, input);
  input.type = 'text';
  input.inputMode = 'numeric';
  input.autocomplete = 'off';
  input.maxLength = 4;
  input.pattern = '[0-9]{4}';
  input.classList.add('ssn-input');
  input.addEventListener('input', () => {
    const clean = digitsOnly4(input.value);
    if (clean !== input.value) input.value = clean;
  });
  return box;
}
