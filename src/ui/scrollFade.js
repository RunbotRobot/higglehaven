// #5023: a card or leaf that scrolls shows it. When there is more above or below the visible part, the edge fades out through
// the brand's fog (src/app.css, [data-fade-top] / [data-fade-bottom]); the fade goes when the person reaches that end. No words and
// no arrow: a cut line is the plainest sign there is more ("Nothing explains itself unasked"). One rule for every scroller
// ("Parity across sibling surfaces"): call watchScrollFade(el) once on an element that scrolls, updateScrollFade(el) when its content or
// height changes. The element must be a flex column (a card is).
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
  // Two zero-height children cast the fades (src/app.css, .scroll-fade-edge); hidden until their edge has more to read.
  for (const edge of ['top', 'bottom']) {
    const mark = document.createElement('div');
    mark.className = 'scroll-fade-edge';
    mark.dataset.edge = edge;
    mark.setAttribute('aria-hidden', 'true');
    if (edge === 'top') el.prepend(mark); else el.append(mark);
  }
  const update = () => updateScrollFade(el);
  el.addEventListener('scroll', update, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(el);
  update();
  return update;
}
