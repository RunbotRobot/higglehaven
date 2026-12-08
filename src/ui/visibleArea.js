// #5183 (owner, 2026-12-08, Sell > Payouts on Android Chrome): with the phone keyboard up over a field, the panel was still as tall as the
// whole screen, so its lower half sat under the keyboard and the first swipe scrolled the panel to a bottom edge nobody could see; only a
// second swipe (the whole page) reached Next. Android Chrome and iOS Safari shrink only the *visual* viewport for the keyboard, and dvh does
// not follow it. This puts the visible height in one custom property, `--visible-height`, on the page while a keyboard is up (and removes it
// when not, so the CSS falls back to dvh), for every panel that can hold a field to cap itself by: the panel then fits above the keyboard and
// is the only thing that scrolls. The assistant window (src/shop/assistantChat.js) and the world card (src/ui/worldCard.js) read the same
// visualViewport measure for their own placement.
import { keyboardInset } from '../shop/assistantChatLogic.js';

// What to publish for a visual viewport: the visible height in px while a keyboard covers the page, or null when nothing does (no keyboard, or
// the page is pinch-zoomed, where the visual viewport is smaller for another reason).
export function visibleHeightWhileKeyboardUp({ innerHeight, visualHeight, visualOffsetTop, scale = 1 }) {
  if (!(scale <= 1.01)) return null;
  const inset = keyboardInset({ innerHeight, visualHeight, visualOffsetTop });
  return inset > 0 ? Math.round(visualHeight) : null;
}

function sync() {
  const vv = window.visualViewport;
  const height = vv ? visibleHeightWhileKeyboardUp({ innerHeight: window.innerHeight, visualHeight: vv.height, visualOffsetTop: vv.offsetTop, scale: vv.scale }) : null;
  const root = document.documentElement;
  if (height === null) root.style.removeProperty('--visible-height');
  else root.style.setProperty('--visible-height', `${height}px`);
}

if (typeof window !== 'undefined' && window.visualViewport) {
  window.visualViewport.addEventListener('resize', sync);
  window.visualViewport.addEventListener('scroll', sync);
}
