// #5023: a card or leaf that scrolls shows it. When there is more above or below the visible part, the edge fades out through
// the brand's fog (src/app.css, [data-fade-top] / [data-fade-bottom]); the fade goes when the person reaches that end. No words and
// no arrow: a cut line is the plainest sign there is more ("Nothing explains itself unasked"). One rule for every scroller
// ("Parity across sibling surfaces"): call watchScrollFade(el) once on an element that scrolls, updateScrollFade(el) when its content or
// height changes. A card (flex column) or a leaf (block) both work.
const EDGE_PX = 2;

export function updateScrollFade(el) {
  // The two edge children take no room: they give back the flex gap they would add (a block layout has none) and span the
  // element's side padding, whatever that is for this card or leaf.
  const style = getComputedStyle(el);
  const gap = style.display.includes('flex') && style.flexDirection.startsWith('column') ? style.rowGap : '0px';
  if (el.style.getPropertyValue('--fade-gap') !== gap) el.style.setProperty('--fade-gap', gap === 'normal' ? '0px' : gap);
  el.style.setProperty('--fade-inset', style.paddingLeft);
  // Only an element that really scrolls (a card that is not shortened lets its pointer overflow, which is not more to read).
  const overflowY = style.overflowY;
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
  // Content that grows or shrinks inside a fixed-height scroller (a list loading into a leaf) changes what is cut off too.
  if (typeof MutationObserver === 'function') {
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; update(); });
    }).observe(el, { childList: true, subtree: true, characterData: true });
  }
  update();
  return update;
}
