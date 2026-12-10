import { describe, expect, it } from 'vitest';
import { filterCountries } from './countryPicker.js';

// #5164 note A: the picker's search box narrows the list as the person types; best match first.
const OPTIONS = [
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'CI', name: "Côte d'Ivoire" },
  { code: 'DE', name: 'Germany' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'NE', name: 'Niger' },
  { code: 'NG', name: 'Nigeria' },
  { code: 'US', name: 'United States' },
  { code: 'ZA', name: 'South Africa' },
];

describe('filterCountries', () => {
  it('shows the whole list, in the order given, for an empty query', () => {
    expect(filterCountries(OPTIONS, '')).toEqual(OPTIONS);
    expect(filterCountries(OPTIONS, '   ')).toEqual(OPTIONS);
  });
  it('narrows by the start of a name, ignoring capitals and accents', () => {
    expect(filterCountries(OPTIONS, 'germ').map((o) => o.code)).toEqual(['DE']);
    expect(filterCountries(OPTIONS, 'cote d').map((o) => o.code)).toEqual(['CI']);
    expect(filterCountries(OPTIONS, 'UNITED').map((o) => o.code)).toEqual(['AE', 'GB', 'US']);
  });
  it('puts an exact two-letter code first, so a person who knows it can type it', () => {
    expect(filterCountries(OPTIONS, 'ng').map((o) => o.code)[0]).toBe('NG');
    expect(filterCountries(OPTIONS, 'us').map((o) => o.code)[0]).toBe('US');
  });
  it('finds a word in the middle of a name, after the names that begin with the query', () => {
    expect(filterCountries(OPTIONS, 'africa').map((o) => o.code)).toEqual(['ZA']);
    expect(filterCountries(OPTIONS, 'arab').map((o) => o.code)).toEqual(['AE']);
  });
  it('is empty when nothing matches', () => {
    expect(filterCountries(OPTIONS, 'zzz')).toEqual([]);
  });
});
