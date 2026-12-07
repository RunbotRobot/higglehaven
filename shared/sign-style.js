// #5026 leaf b, slice 1 (owner, 2026-12-02: "chooses font type, size, color, printing surface"): the one definition of
// what a builder may choose for how a community sign's words are written on the item. Read by the Worker (which will
// refuse any other id when the choices are stored on the placed instance, slice 2) and by Build's card (which will offer
// only these, slice 3). Ids only: the faces, sizes in metres and colours belong to the renderer (src/shop/signSurface.js).
//
// A choice the owner has not made yet is built up to the choice (AGENTS.md): lettering and colour are the lándlet
// wordmark's set, from one definition (shared/wordmark-set.js), so a later pick by the owner narrows both. No uploaded
// fonts: an upload shown to every visitor needs the reporting and removal every other upload has.
import { writingStyleIds, writingColourIds } from './wordmark-set.js';

export const DEFAULT_SIGN_CHOICE = 'default';

// The printing surface: `auto` is the largest upright face (today's behaviour, src/shop/signSurfaceLayout.js
// chooseSignFace); the others name one of the four upright faces of the item's own box by the direction it looks.
export const SIGN_SURFACE_IDS = ['auto', 'pos-x', 'neg-x', 'pos-y', 'neg-y'];
// Lettering and colour are the lándlet wordmark's set (shared/wordmark-set.js writingStyleIds/writingColourIds): the default
// first, then the candidates until the owner's pick narrows both lists together.
export const SIGN_LETTERING_IDS = writingStyleIds();
export const SIGN_SIZE_IDS = ['small', 'medium', 'large'];
export const SIGN_COLOUR_IDS = writingColourIds();

export const DEFAULT_SIGN_STYLE = Object.freeze({ surface: 'auto', lettering: DEFAULT_SIGN_CHOICE, size: 'medium', colour: DEFAULT_SIGN_CHOICE });

const SETS = { surface: SIGN_SURFACE_IDS, lettering: SIGN_LETTERING_IDS, size: SIGN_SIZE_IDS, colour: SIGN_COLOUR_IDS };
const LABELS = { surface: 'printing surface', lettering: 'lettering', size: 'size', colour: 'colour' };

// The choices with every missing one filled by its default. Anything not a known choice is left out, never carried.
export function normalizeSignStyle(input) {
  const style = { ...DEFAULT_SIGN_STYLE };
  if (input && typeof input === 'object') {
    for (const key of Object.keys(SETS)) {
      if (SETS[key].includes(input[key])) style[key] = input[key];
    }
  }
  return style;
}

// `{ ok: true, style }` for no choices (null or undefined: the defaults) or a set of known ones; otherwise
// `{ ok: false, error }` in words a builder can read, naming the choice that was refused. An unknown key is refused too,
// so a typo is never stored as if it had been honoured.
export function validateSignStyle(input) {
  if (input === null || input === undefined) return { ok: true, style: { ...DEFAULT_SIGN_STYLE } };
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'The sign\'s writing choices are not in a form that can be read.' };
  for (const key of Object.keys(input)) {
    if (!(key in SETS)) return { ok: false, error: `"${key}" is not something a sign\'s writing can be set to.` };
    if (!SETS[key].includes(input[key])) return { ok: false, error: `That ${LABELS[key]} is not one of the choices.` };
  }
  return { ok: true, style: normalizeSignStyle(input) };
}

// True when every choice is the default, so storage can keep nothing for a sign that has never been changed.
export function isDefaultSignStyle(input) {
  const style = normalizeSignStyle(input);
  return Object.keys(SETS).every((key) => style[key] === DEFAULT_SIGN_STYLE[key]);
}
