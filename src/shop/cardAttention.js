// #4390 (docs/SPEC.md §2): "engaged" is a person having had a product's card open for a few seconds,
// told to people near them as one bit (presence `engaged`) and drawn as a pose on their avatar. This
// holds only the timing: since when a card has been open. WHICH product is never kept here, never
// sent, and never read by the presence loop; it is the one thing an onlooker must not learn.
// Kept apart from productCard.js so the presence loop can read it without importing the card.

// How long a card must stay open before it counts as attention rather than a glance.
export const ENGAGED_AFTER_MS = 3000;

let openedAtMs = null;

// The product card opened on a product (a different product restarts the count).
export function noteProductCardOpened(nowMs) {
  openedAtMs = Number.isFinite(nowMs) ? nowMs : null;
}

export function noteProductCardClosed() {
  openedAtMs = null;
}

// Whether the card has now been open long enough. `nowMs` is performance.now().
export function isEngagedOnProductCard(nowMs) {
  return openedAtMs !== null && Number.isFinite(nowMs) && nowMs - openedAtMs >= ENGAGED_AFTER_MS;
}
