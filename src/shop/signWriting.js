// #5026 leaf b: what a sign's lettering and colour choices draw, without a page, so it is unit-tested. The faces and inks are the
// lándlet wordmark's (src/ui/wordmark.js), the same candidates from the lettering page (#3780); the ids come from the one shared
// set (shared/sign-style.js). An id the renderer does not know draws the default, so a stale or unknown id never blanks a sign.
import { WORDMARK_FACES, WORDMARK_COLOUR_PAIRS } from '../ui/wordmark.js';

export const SIGN_PANEL_COLOUR = '#f7f3df'; // the brand's cream, so the lettering reads on any colour of item
export const DEFAULT_SIGN_INK = '#1d261b';

// The ink for a colour id: the wordmark pair's ink, else today's.
export function signInk(colourId) {
  return WORDMARK_COLOUR_PAIRS[colourId]?.ink ?? DEFAULT_SIGN_INK;
}

// The face for a lettering id, or null for the default (the plain face the sign has always used).
export function signFace(letteringId) {
  return WORDMARK_FACES[letteringId] ?? null;
}

// The canvas font string at `px`: the chosen face, falling back to the plain one while it loads (src/shop/signSurface.js
// redraws when the face arrives).
export function signFont(letteringId, px) {
  const face = signFace(letteringId);
  return face ? `${face.weight} ${px}px "${face.family}", sans-serif` : `${px}px sans-serif`;
}

// WCAG contrast ratio of two #rrggbb colours: an ink is offered only where it can be read on the panel.
function luminance(hex) {
  const channel = (i) => {
    const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
