import { describe, expect, it } from 'vitest';
import { resolveCountryCode } from './countryField.js';

// #5164 leaf 2: a country is typed by name or by two-letter code, and what is sent is the code.
const OPTIONS = [
  { code: 'CI', name: "Côte d'Ivoire" },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'US', name: 'United States' },
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'DE', name: 'Germany' },
  { code: 'NE', name: 'Niger' },
  { code: 'NG', name: 'Nigeria' },
];

describe('country field text to code (#5164)', () => {
  it('reads a full name, in any case and without accents', () => {
    expect(resolveCountryCode('United States', OPTIONS)).toBe('US');
    expect(resolveCountryCode('GERMANY', OPTIONS)).toBe('DE');
    expect(resolveCountryCode("cote d'ivoire", OPTIONS)).toBe('CI');
    expect(resolveCountryCode('  united   kingdom ', OPTIONS)).toBe('GB');
  });

  it('still takes a two-letter code from someone who knows it', () => {
    expect(resolveCountryCode('us', OPTIONS)).toBe('US');
    expect(resolveCountryCode('GB', OPTIONS)).toBe('GB');
  });

  it('takes text that begins exactly one name, and refuses text that begins several', () => {
    expect(resolveCountryCode('germ', OPTIONS)).toBe('DE');
    expect(resolveCountryCode('united k', OPTIONS)).toBe('GB');
    expect(resolveCountryCode('united', OPTIONS)).toBe('');
    expect(resolveCountryCode('nige', OPTIONS)).toBe('');
  });

  it('answers nothing for blank or unknown text, never a guess', () => {
    expect(resolveCountryCode('', OPTIONS)).toBe('');
    expect(resolveCountryCode('   ', OPTIONS)).toBe('');
    expect(resolveCountryCode('Atlantis', OPTIONS)).toBe('');
    expect(resolveCountryCode('ZZ', OPTIONS)).toBe('');
  });

  it('a name that is also another name\'s start is its own country (Niger, not Nigeria)', () => {
    expect(resolveCountryCode('Niger', OPTIONS)).toBe('NE');
  });
});
