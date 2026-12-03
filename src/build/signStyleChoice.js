// #5026 leaf b: the pure part of the sign card's writing choices (printing surface, size), so they are unit-tested without a page.
// A tap steps to the next choice in the shared set (shared/sign-style.js); the sign redraws, so the builder sees the result on
// the thing rather than reading a direction that would depend on where the camera is.
import { SIGN_SURFACE_IDS, SIGN_SIZE_IDS, normalizeSignStyle, isDefaultSignStyle } from '../../shared/sign-style.js';

const SIZE_LABEL = { small: 'Small', medium: 'Medium', large: 'Large' };
export function signSizeLabel(style) {
  return SIZE_LABEL[normalizeSignStyle(style).size] ?? 'Medium';
}

// The next printing surface after `current` that `fits(id)` accepts (a face too small to write on is skipped, so a tap never
// makes the writing vanish). Stays on `current` when no other surface fits.
export function nextSignSurface(current, fits = () => true) {
  const at = Math.max(0, SIGN_SURFACE_IDS.indexOf(current));
  for (let step = 1; step <= SIGN_SURFACE_IDS.length; step += 1) {
    const id = SIGN_SURFACE_IDS[(at + step) % SIGN_SURFACE_IDS.length];
    if (id === 'auto' || fits(id)) return id;
  }
  return current;
}

export function nextSignSize(current) {
  const at = Math.max(0, SIGN_SIZE_IDS.indexOf(current));
  return SIGN_SIZE_IDS[(at + 1) % SIGN_SIZE_IDS.length];
}

// What to store on the instance after a change: null when every choice is back to the default (nothing is kept for a sign
// nobody has changed), otherwise all four choices.
export function storedSignStyle(style, patch) {
  const next = { ...normalizeSignStyle(style), ...patch };
  return isDefaultSignStyle(next) ? null : next;
}
