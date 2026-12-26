// #5798: whether a product is an avatar (or an animation) is ONE fact, chosen once by the seller. Two things used to say it and could
// disagree: `category` ('avatar' / 'animation'), which is what a purchase reads to grant ownership, and the notice
// `metadata.digitalGoodDisclaimer = 'avatar-model'`, which is what makes the card say "delivered as an equippable product". A product made
// from pictures carried the notice with category 'placeholder', so the card promised an avatar, the shopper paid, and nothing was granted.
//
// The category is the fact; the notice follows from it. A seller who picks the avatar notice is saying the product is an avatar, so its
// category becomes 'avatar' (an invisible fix: nobody is asked a second question). An avatar or an animation carries only its own notice
// (the category's, drawn by src/shop/digitalNotice.js), so another notice key on one is dropped, and the avatar key on an animation.
export const AVATAR_NOTICE_KEY = 'avatar-model';

// `categoryWins`: the request itself named the category (an edit that sends `category`), so it is the seller's word and the notice gives way
// instead of changing it: a stray avatar notice is dropped rather than turning the product back into an avatar.
export function reconcileEquippable(category, metadata, { categoryWins = false } = {}) {
  const next = { ...(metadata || {}) };
  const key = next.digitalGoodDisclaimer;
  let nextCategory = category;
  if (category === 'avatar') {
    if (key !== undefined && key !== AVATAR_NOTICE_KEY) delete next.digitalGoodDisclaimer;
  } else if (category === 'animation') {
    if (key !== undefined) delete next.digitalGoodDisclaimer;
  } else if (key === AVATAR_NOTICE_KEY) {
    if (categoryWins) delete next.digitalGoodDisclaimer;
    else nextCategory = 'avatar';
  }
  return { category: nextCategory, metadata: next };
}

// For a purchase: a catalog row whose notice says "equippable avatar" but whose category grants nothing (a row from before the rule, or
// one a migration has not reached). A sale of it is refused before any charge, never taken and left ungranted.
export function equippableMismatch(row) {
  let metadata = {};
  try { metadata = JSON.parse(row?.metadata_json || '{}'); } catch { metadata = {}; }
  return metadata.digitalGoodDisclaimer === AVATAR_NOTICE_KEY && row?.category !== 'avatar';
}

export const EQUIPPABLE_MISMATCH_MESSAGE = 'This product is not available to buy right now. Nothing was charged.';
