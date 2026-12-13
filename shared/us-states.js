// #5117 (Washington sales tax 9/9, part of #1402): turns what a person typed into the "state or region" line of an address into a United
// States state's two-letter code, for the owner's sales-by-state report. An address form takes free text, so one state arrives as `WA`,
// `wa`, `Washington`, `Wash.` and `State of Washington`; each must count as one. A value that matches nothing is reported as it is
// (never guessed at), so a typo is visible to the owner instead of being quietly filed under a wrong state.
//
// Pure: nothing here reads a database or the network. The country is judged separately (`isUnitedStatesCountry`).
const STATES = {
  AL: ['alabama', 'ala'], AK: ['alaska'], AZ: ['arizona', 'ariz'], AR: ['arkansas', 'ark'], CA: ['california', 'calif', 'cal'],
  CO: ['colorado', 'colo'], CT: ['connecticut', 'conn'], DE: ['delaware', 'del'], DC: ['district of columbia', 'washington dc', 'washington d c', 'dc', 'd c'],
  FL: ['florida', 'fla'], GA: ['georgia'], HI: ['hawaii'], ID: ['idaho'], IL: ['illinois', 'ill'], IN: ['indiana', 'ind'], IA: ['iowa'],
  KS: ['kansas', 'kan', 'kans'], KY: ['kentucky'], LA: ['louisiana'], ME: ['maine'], MD: ['maryland'], MA: ['massachusetts', 'mass'],
  MI: ['michigan', 'mich'], MN: ['minnesota', 'minn'], MS: ['mississippi', 'miss'], MO: ['missouri'], MT: ['montana', 'mont'],
  NE: ['nebraska', 'neb', 'nebr'], NV: ['nevada', 'nev'], NH: ['new hampshire'], NJ: ['new jersey'], NM: ['new mexico'], NY: ['new york'],
  NC: ['north carolina'], ND: ['north dakota'], OH: ['ohio'], OK: ['oklahoma', 'okla'], OR: ['oregon', 'ore', 'oreg'],
  PA: ['pennsylvania', 'penn', 'penna'], RI: ['rhode island'], SC: ['south carolina'], SD: ['south dakota'], TN: ['tennessee', 'tenn'],
  TX: ['texas', 'tex'], UT: ['utah'], VT: ['vermont'], VA: ['virginia'], WA: ['washington', 'wash'], WV: ['west virginia'],
  WI: ['wisconsin', 'wis', 'wisc'], WY: ['wyoming', 'wyo'],
  PR: ['puerto rico'], GU: ['guam'], VI: ['us virgin islands', 'virgin islands', 'u s virgin islands'], AS: ['american samoa'],
  MP: ['northern mariana islands'],
};

// A lowercase key with punctuation gone and spaces squashed, and a leading "state of" dropped.
const squash = (text) => String(text ?? '').toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(the )?(state|commonwealth) of /, '');

const LOOKUP = new Map();
for (const [code, names] of Object.entries(STATES)) {
  LOOKUP.set(code.toLowerCase(), code);
  for (const name of names) LOOKUP.set(name, code);
}
// "Washington" alone is the state; "Washington DC" and "Washington D.C." are the District (set above), found by their own keys.

export const US_STATE_CODES = Object.freeze(Object.keys(STATES));

// 'Wash.' -> 'WA'; null when it is not a United States state, a district or a territory we know.
export function normalizeUsState(region) {
  return LOOKUP.get(squash(region)) ?? null;
}

// US, USA, "United States", "United States of America" (any case, with or without dots); an empty country is not a United States one here.
export function isUnitedStatesCountry(country) {
  const c = squash(country).replace(/\s/g, '');
  return c === 'us' || c === 'usa' || c === 'unitedstates' || c === 'unitedstatesofamerica';
}
