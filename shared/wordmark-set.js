// #3781 (part of #3771): the one definition of which wordmark lettering styles
// and colour pairs a landlet may choose, read by the Worker (which refuses any
// other id) and by the client picker (which offers only these). Ids only: the
// faces and colours themselves belong to the renderer (#3782). The owner's pick
// from the lettering page (#3780) is added here, in one place.
export const DEFAULT_WORDMARK_ID = 'default';
// Switched on 2026-12-08 (higglehaven1 on #3771, with the owner's wish that their list hold only what only they can do): all seven
// lettering styles and all six colour pairs are offered, the name in one colour with a small bar under it. A style nobody uses is
// dropped later by removing its id from the candidates below.
export const WORDMARK_STYLE_CANDIDATE_IDS = ['round', 'airy', 'serif', 'slab', 'script', 'stencil', 'hand'];
export const WORDMARK_COLOR_CANDIDATE_IDS = ['meadow', 'ink', 'berry', 'sky', 'clay', 'bark'];
export const WORDMARK_STYLE_IDS = [DEFAULT_WORDMARK_ID, ...WORDMARK_STYLE_CANDIDATE_IDS];
export const WORDMARK_COLOR_IDS = [DEFAULT_WORDMARK_ID, ...WORDMARK_COLOR_CANDIDATE_IDS];


// #5026 leaf b (higglehaven1, 2026-12-04: "use the same lettering and colour set a lándlet wordmark offers, from one
// definition that both read"): the candidates on the lettering page (#3780), whose faces and colours the renderer
// already defines (src/ui/wordmark.js). A builder's words on a sign are set in whatever the offered list above holds
// beyond the default, and until the owner has picked (the lists above hold only `default`) in every candidate, so the sign
// and the wordmark read one set and the owner's pick narrows both. Ids only, like the lists above.
const widenedBy = (offered, candidates) => {
  const picked = offered.filter((id) => id !== DEFAULT_WORDMARK_ID);
  return [DEFAULT_WORDMARK_ID, ...(picked.length > 0 ? picked : candidates)];
};
export const writingStyleIds = () => widenedBy(WORDMARK_STYLE_IDS, WORDMARK_STYLE_CANDIDATE_IDS);
export const writingColourIds = () => widenedBy(WORDMARK_COLOR_IDS, WORDMARK_COLOR_CANDIDATE_IDS);

export function isWordmarkStyleId(id) {
  return WORDMARK_STYLE_IDS.includes(id);
}
export function isWordmarkColorId(id) {
  return WORDMARK_COLOR_IDS.includes(id);
}
