import { describe, expect, it } from 'vitest';
import { nextSignSurface, nextSignSize, storedSignStyle, signSizeLabel } from './signStyleChoice.js';

describe('sign card writing choices (#5026 leaf b)', () => {
  it('steps through the surfaces and back to auto', () => {
    const seen = [];
    let id = 'auto';
    for (let i = 0; i < 5; i += 1) { id = nextSignSurface(id); seen.push(id); }
    expect(seen).toEqual(['pos-x', 'neg-x', 'pos-y', 'neg-y', 'auto']);
  });
  it('skips a face too small to write on, never an empty sign', () => {
    expect(nextSignSurface('auto', (id) => id.endsWith('y'))).toBe('pos-y');
    expect(nextSignSurface('neg-y', (id) => id.endsWith('y'))).toBe('auto');
    expect(nextSignSurface('pos-y', () => false)).toBe('auto');
  });
  it('steps small, medium, large and round', () => {
    expect([nextSignSize('small'), nextSignSize('medium'), nextSignSize('large')]).toEqual(['medium', 'large', 'small']);
  });
  it('keeps nothing for a sign back at its defaults', () => {
    expect(storedSignStyle(null, { size: 'large' })).toEqual({ surface: 'auto', lettering: 'default', size: 'large', colour: 'default' });
    expect(storedSignStyle({ surface: 'auto', lettering: 'default', size: 'large', colour: 'default' }, { size: 'medium' })).toBeNull();
  });
  it('names the size for the button', () => {
    expect(signSizeLabel(null)).toBe('Medium');
    expect(signSizeLabel({ size: 'large' })).toBe('Large');
  });
});
