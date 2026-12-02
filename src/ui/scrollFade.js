// #5023: a card or leaf that scrolls shows it. When there is more above or below the visible part, the edge fades out through
// the brand's fog (src/app.css, [data-fade-top] / [data-fade-bottom]); the fade goes when the person reaches that end. No words and
// no arrow: a cut line is the plainest sign there is more ("Nothing explains itself unasked"). One rule for every scroller
// ("Parity across sibling surfaces"): call watchScrollFade(el) once on an element that scrolls, updateScrollFade(el) when its content or
// height changes.
const EDGE_PX = 2;

export function updateScrollFade(el) {
  // Only an element that really scrolls (a card that is not shortened lets its pointer overflow, which is not more to read).
  const overflowY = getComputedStyle(el).overflowY;
  const scrolls = (overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight + EDGE_PX;
  const top = scrolls && el.scrollTop > EDGE_PX;
  const bottom = scrolls && el.scrollTop + el.clientHeight < el.scrollHeight - EDGE_PX;
  el.toggleAttribute('data-fade-top', top);
  el.toggleAttribute('data-fade-bottom', bottom);
}

export function watchScrollFade(el) {
  const update = () => updateScrollFade(el);
  el.addEventListener('scroll', update, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(el);
  update();
  return update;
}
