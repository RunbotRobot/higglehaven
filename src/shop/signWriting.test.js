import { describe, it, expect } from 'vitest';
import { SIGN_LETTERING_IDS, SIGN_COLOUR_IDS } from '../../shared/sign-style.js';
import { WORDMARK_FACES, WORDMARK_COLOUR_PAIRS } from '../ui/wordmark.js';
import { SIGN_PANEL_COLOUR, DEFAULT_SIGN_INK, signInk, signFace, signFont, contrastRatio } from './signWriting.js';

// #5026 leaf b: lettering and colour on a sign are the lándlet wordmark's faces and inks.
describe('what a sign\'s lettering and colour draw', () => {
  it('knows every id the shared set offers, so no offered choice draws as a stand-in', () => {
    for (const id of SIGN_LETTERING_IDS.filter((x) => x !== 'default')) expect(WORDMARK_FACES[id], id).toBeTruthy();
    for (const id of SIGN_COLOUR_IDS.filter((x) => x !== 'default')) expect(WORDMARK_COLOUR_PAIRS[id], id).toBeTruthy();
  });
  it('offers an ink only where it can be read on the sign\'s panel (WCAG AA, 4.5 to 1), the default included', () => {
    expect(contrastRatio(DEFAULT_SIGN_INK, SIGN_PANEL_COLOUR)).toBeGreaterThanOrEqual(4.5);
    for (const id of SIGN_COLOUR_IDS.filter((x) => x !== 'default')) expect(contrastRatio(signInk(id), SIGN_PANEL_COLOUR), id).toBeGreaterThanOrEqual(4.5);
  });
  it('draws today\'s plain face and ink for the default and for an id it does not know', () => {
    expect(signFont('default', 20)).toBe('20px sans-serif');
    expect(signFont('nope', 20)).toBe('20px sans-serif');
    expect(signFace('default')).toBeNull();
    expect(signInk('default')).toBe(DEFAULT_SIGN_INK);
    expect(signInk('nope')).toBe(DEFAULT_SIGN_INK);
  });
  it('draws a chosen lettering in its own face, falling back to the plain one while it loads', () => {
    expect(signFont('round', 24)).toBe('600 24px "WM Round", sans-serif');
    expect(signInk('berry')).toBe(WORDMARK_COLOUR_PAIRS.berry.ink);
  });
  it('measures contrast the way WCAG does', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
  });
});
