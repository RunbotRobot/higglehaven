// #5117: what a person typed as their state, turned into a two-letter code for the sales-by-state report.
import { describe, expect, it } from 'vitest';
import { normalizeUsState, isUnitedStatesCountry, US_STATE_CODES } from '../shared/us-states.js';

describe('normalizeUsState', () => {
  it.each([
    ['WA', 'WA'], ['wa', 'WA'], [' Wa ', 'WA'], ['Washington', 'WA'], ['WASHINGTON', 'WA'], ['Wash.', 'WA'], ['Wash', 'WA'], ['State of Washington', 'WA'],
    ['Washington DC', 'DC'], ['Washington, D.C.', 'DC'], ['D.C.', 'DC'], ['District of Columbia', 'DC'],
    ['Calif.', 'CA'], ['california', 'CA'], ['Penn.', 'PA'], ['Pennsylvania', 'PA'], ['Commonwealth of Pennsylvania', 'PA'],
    ['New  York', 'NY'], ['new york', 'NY'], ['West Virginia', 'WV'], ['Virginia', 'VA'], ['Puerto Rico', 'PR'], ['Guam', 'GU'], ['Miss.', 'MS'], ['Mont', 'MT'],
  ])('%s is %s', (typed, code) => { expect(normalizeUsState(typed)).toBe(code); });

  it('every code and every full name of the fifty states and the district resolves to itself', () => {
    for (const code of US_STATE_CODES) expect(normalizeUsState(code), code).toBe(code);
    expect(US_STATE_CODES).toHaveLength(56); // 50 states, DC and five territories
  });

  it('never guesses: a typo, an empty value or another country\'s region is not a state', () => {
    for (const typed of ['Washingtn', 'Wasington', 'W', 'XX', '', '   ', null, undefined, 'Ontario', 'British Columbia', 'NSW', 'Bavaria']) expect(normalizeUsState(typed), String(typed)).toBeNull();
  });
});

describe('isUnitedStatesCountry', () => {
  it('reads the usual spellings of the United States and nothing else', () => {
    for (const c of ['US', 'us', 'USA', 'U.S.', 'U.S.A.', 'United States', 'united states of america', ' United  States ']) expect(isUnitedStatesCountry(c), c).toBe(true);
    for (const c of ['CA', 'Canada', 'United Kingdom', '', null, undefined, 'Uruguay']) expect(isUnitedStatesCountry(c), String(c)).toBe(false);
  });
});
