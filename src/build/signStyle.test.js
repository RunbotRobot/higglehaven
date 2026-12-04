import { describe, it, expect } from 'vitest';
import { WORDMARK_STYLE_CANDIDATE_IDS, WORDMARK_COLOR_CANDIDATE_IDS } from '../../shared/wordmark-set.js';
import { SIGN_SURFACE_IDS, SIGN_LETTERING_IDS, SIGN_SIZE_IDS, SIGN_COLOUR_IDS, DEFAULT_SIGN_STYLE, normalizeSignStyle, validateSignStyle, isDefaultSignStyle } from '../../shared/sign-style.js';

// #5026 leaf b, slice 1: the one definition of a sign's writing choices.
describe('sign style choices', () => {
  it('has a default inside every set, and the default is the sign as it is drawn today', () => {
    expect(SIGN_SURFACE_IDS).toContain(DEFAULT_SIGN_STYLE.surface);
    expect(SIGN_LETTERING_IDS).toContain(DEFAULT_SIGN_STYLE.lettering);
    expect(SIGN_SIZE_IDS).toContain(DEFAULT_SIGN_STYLE.size);
    expect(SIGN_COLOUR_IDS).toContain(DEFAULT_SIGN_STYLE.colour);
    expect(DEFAULT_SIGN_STYLE).toEqual({ surface: 'auto', lettering: 'default', size: 'medium', colour: 'default' });
  });
  it('fills missing choices with the defaults and drops anything it does not know', () => {
    expect(normalizeSignStyle(undefined)).toEqual(DEFAULT_SIGN_STYLE);
    expect(normalizeSignStyle({ size: 'large' })).toEqual({ ...DEFAULT_SIGN_STYLE, size: 'large' });
    expect(normalizeSignStyle({ size: 'huge', extra: 1 })).toEqual(DEFAULT_SIGN_STYLE);
  });
  it('accepts no choices, or known ones', () => {
    expect(validateSignStyle(null)).toEqual({ ok: true, style: DEFAULT_SIGN_STYLE });
    expect(validateSignStyle({ surface: 'neg-x', size: 'small' })).toEqual({ ok: true, style: { ...DEFAULT_SIGN_STYLE, surface: 'neg-x', size: 'small' } });
  });
  it('refuses an unknown id, an unknown key and a wrong shape, in words, naming the choice', () => {
    expect(validateSignStyle({ size: 'huge' })).toEqual({ ok: false, error: 'That size is not one of the choices.' });
    expect(validateSignStyle({ surface: 'top' }).error).toContain('printing surface');
    expect(validateSignStyle({ font: 'Comic' }).ok).toBe(false);
    expect(validateSignStyle('large').ok).toBe(false);
    expect(validateSignStyle(['large']).ok).toBe(false);
  });
  it('says a sign is unchanged only when every choice is the default', () => {
    expect(isDefaultSignStyle(null)).toBe(true);
    expect(isDefaultSignStyle({ size: 'medium' })).toBe(true);
    expect(isDefaultSignStyle({ size: 'large' })).toBe(false);
  });
  // #5026 leaf b, lettering and colour: the lándlet wordmark's set, from one definition.
  it('offers lettering and colour from the wordmark set: the default first, then every candidate until the owner picks', () => {
    expect(SIGN_LETTERING_IDS).toEqual(['default', ...WORDMARK_STYLE_CANDIDATE_IDS]);
    expect(SIGN_COLOUR_IDS).toEqual(['default', ...WORDMARK_COLOR_CANDIDATE_IDS]);
  });
  it('accepts a candidate lettering and colour and refuses one that is not offered', () => {
    expect(validateSignStyle({ lettering: 'round', colour: 'berry' })).toEqual({ ok: true, style: { ...DEFAULT_SIGN_STYLE, lettering: 'round', colour: 'berry' } });
    expect(validateSignStyle({ lettering: 'comic' })).toEqual({ ok: false, error: 'That lettering is not one of the choices.' });
    expect(validateSignStyle({ colour: 'neon' })).toEqual({ ok: false, error: 'That colour is not one of the choices.' });
  });
});
