// #4891: at 320 px wide with doubled text the corner (head, row of icons, lándlet plate, three petals) has no free
// space: the row starts at x 136 and covers the left half of the Shop petal's word, and the plate touches the Build
// petal. Two ways to clear it are for the owner to try, each behind a switch in the address (as the bloom and the
// height gestures were, #4440 and #4105); with no switch, or any other value, nothing here exists and the flower is
// exactly as before. Both apply only on a screen 360 px wide or less (src/app.css, "#4891").
//
//   ?narrow=grid    the row of four icons becomes two by two at the right edge, clear of the Shop petal's word, and
//                   the lándlet plate and compass start below it
//   ?narrow=leave   the same two by two row, and the plate and compass leave the corner while the flower is open
//                   (they are readouts, "Nothing stands on the world but the head")
//
// The pick removes the other ("One model, not a hybrid").
export const NARROW_VARIANTS = ['grid', 'leave'];

export function narrowVariantFromSearch(search) {
  const value = new URLSearchParams(search).get('narrow');
  return value && NARROW_VARIANTS.includes(value) ? value : null;
}

export function mountNarrowFlower(doc = document, search = typeof location === 'undefined' ? '' : location.search) {
  const variant = narrowVariantFromSearch(search);
  if (!variant) return null;
  doc.body.dataset.narrow = variant;
  return variant;
}

if (typeof document !== 'undefined') mountNarrowFlower();
