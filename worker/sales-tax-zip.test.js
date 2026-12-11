import { describe, expect, it } from 'vitest';
import { normalizeTaxZip, TAX_ZIP_INVALID_MESSAGE, TAX_ZIP_REQUEST_MESSAGE } from '../shared/sales-tax-zip.js';

// #5111: the ZIP the checkout asks for when nothing is on file.
describe('normalizeTaxZip', () => {
  it.each([
    ['98101', '98101'],
    [' 98101 ', '98101'],
    ['98101-1234', '98101-1234'],
    ['98101 1234', '98101-1234'],
    ['981011234', '98101-1234'],
  ])('reads %j as %j', (typed, canonical) => {
    expect(normalizeTaxZip(typed)).toBe(canonical);
  });

  it.each(['', '   ', '9810', '981011', '98101-12', 'abcde', '98101-abcd', 'V6B 1A1', '98101 and more', null, undefined])('refuses %j', (typed) => {
    expect(normalizeTaxZip(typed)).toBeNull();
  });

  it('the words are plain and say what to type', () => {
    expect(TAX_ZIP_REQUEST_MESSAGE).toMatch(/ZIP code/);
    expect(TAX_ZIP_INVALID_MESSAGE).toMatch(/five-digit ZIP/);
    expect(`${TAX_ZIP_REQUEST_MESSAGE} ${TAX_ZIP_INVALID_MESSAGE}`).not.toMatch(/#\d|SPEC|API|address_needed/);
  });
});
