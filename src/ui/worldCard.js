// #3689 (leaf 2/6 of #3654, under the bud, #3648): the one mechanism for a card that
// blooms BESIDE a thing in the world. #3651's product card (Shop) wrote it first;
// the card of a selected item in Build is the second user, so the projection, the
// placement writes and the bloom state live here once rather than twice (standing
// decision "One model, not a hybrid").
//
// A card element needs `data-state` ('closed' | 'blooming' | 'open'), `data-side`
// and `data-edge` (CSS reads them, see `.world-card` in src/app.css) and the custom
// properties --card-x / --card-y / --pointer-x / --pointer-y, all written here.
// The arithmetic of where a card sits is pure and unit-tested in
// src/shop/productCardLayout.js; this file is the camera projection and the writes.
// One project() per frame while a card is open, and a style write only when the
// placement actually changes ("Moving, looking and drawing never wait on loading").
import * as THREE from 'three';
import { camera } from '../world/scene.js';
import { watchScrollFade, updateScrollFade } from './scrollFade.js';
import { clampAnchorRadius, placeProductCard } from '../shop/productCardLayout.js';
import { keyboardInset } from '../shop/assistantChatLogic.js';

// The bloom's own length (--motion-bloom is 0.45s) plus a little: how long a card
// stays in its 'blooming' state if no animationend ever arrives (a browser that
// skips animations, a hidden tab).
const BLOOM_FALLBACK_MS = 800;

// #4242: a thing whose on-screen radius is at least this share of the screen's width fills the view.
let fillsViewShare = 0.4;
// e2e only: a catalog item small enough never reaches the real share at the camera's closest, so a test lowers it.
window.__testSetCardFillsViewShare = (share) => { fillsViewShare = share; };

// #5107 (owner's phone, Sell's product card): Android Chrome and iOS Safari shrink only the visual viewport
// for the phone keyboard, so a card placed against the page's height sat under it. The card is placed inside
// the visible part (height of the visual viewport), and while a keyboard is up body[data-keyboard-up] lets
// bottom controls (the showroom's page control) give way. Same measure as the assistant window (#3608).
function visibleViewport() {
  const vv = window.visualViewport;
  const inset = vv ? keyboardInset({ innerHeight: window.innerHeight, visualHeight: vv.height, visualOffsetTop: vv.offsetTop }) : 0;
  const up = inset > 0 && document.activeElement instanceof HTMLElement
    && document.activeElement.matches('input, textarea, select, [contenteditable]');
  if (document.body.hasAttribute('data-keyboard-up') !== up) document.body.toggleAttribute('data-keyboard-up', up);
  return { width: window.innerWidth, height: window.innerHeight - inset, inset };
}

const scratchRight = new THREE.Vector3();
const scratchForward = new THREE.Vector3();
const scratchProjected = new THREE.Vector3();

export function createWorldCard(cardEl) {
  let measuredSize = { width: 240, height: 120 };
  let sizeDirty = true;
  let lastPlacement = null;
  let bloomTimer = null;
  // Where the last frame put the thing on screen. Read only by e2e hooks;
  // recomputed every frame the card is open.
  let lastAnchor = null;
  let held = false;
  const restTabIndex = cardEl.getAttribute('tabindex');

  function setBloomState(state) {
    clearTimeout(bloomTimer);
    cardEl.dataset.state = state;
    if (state === 'blooming') {
      bloomTimer = setTimeout(() => {
        if (cardEl.dataset.state === 'blooming') cardEl.dataset.state = 'open';
      }, BLOOM_FALLBACK_MS);
    }
  }

  // #5023: a shortened card scrolls inside; its cut edge fades while there is more (and the region is reachable by keyboard).
  watchScrollFade(cardEl);

  // #5693: the card's size is measured again whenever it changes, whoever changed it. The callers mark it by hand where they know
  // the content changed, and missed one that came later (the turning picture arriving): the card grew to 286 px while it was still
  // placed as the shorter one, and its bottom row ran off the screen.
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { sizeDirty = true; }).observe(cardEl);

  cardEl.addEventListener('animationend', (event) => {
    if (event.target === cardEl && cardEl.dataset.state === 'blooming') setBloomState('open');
  });

  function measure() {
    const width = cardEl.offsetWidth;
    // #4118: the card's whole content height, not what is shown, or a card shortened to fit would measure as short
    // and the next frame would put it back beside the thing at full height.
    const height = Math.max(cardEl.offsetHeight, cardEl.scrollHeight);
    if (width > 0 && height > 0) measuredSize = { width, height };
    sizeDirty = false;
  }

  return {
    // The card's content changed size (its text, a petal shown or hidden).
    markDirty() {
      sizeDirty = true;
    },
    // Forget the last placement so the next place() writes again (a card that
    // is about to be shown for a different thing).
    resetPlacement() {
      lastPlacement = null;
    },
    anchor() {
      return lastAnchor;
    },
    // #4242: a handle on the thing is being dragged: freeze the card's place and let touches through it.
    hold(on) {
      if (held === on) return;
      held = on;
      cardEl.dataset.held = on ? 'true' : 'false';
    },
    // Restart the bloom, also for a different thing while a card is open.
    bloom() {
      setBloomState('closed');
      // eslint-disable-next-line no-unused-expressions
      cardEl.offsetWidth;
      setBloomState('blooming');
    },
    close() {
      held = false;
      cardEl.dataset.held = 'false';
      lastPlacement = null;
      lastAnchor = null;
      clearTimeout(bloomTimer);
      cardEl.dataset.state = 'closed';
      cardEl.hidden = true;
    },
    // worldPosition: a THREE.Vector3 (the thing's centre); halfSize: half its
    // largest dimension in metres.
    // minRadiusPx (optional): a clear space to keep round the thing, for a card whose thing wears
    // handles that reach past its own size (Build's rings, #4118): the card sits beyond it.
    // aboveExtraPx (optional, #4410): more clear space when the card sits ABOVE the thing (Build's up arrow reaches
    // farther up than the down arrow does down, in perspective).
    place(worldPosition, halfSize, minRadiusPx = 0, aboveExtraPx = 0) {
      // #4242: while a ring or arrow is held the card stays exactly where it is (and out of the way, see
      // [data-held] in app.css); it does not move under the finger.
      if (held) return;
      const visible = visibleViewport();
      const viewport = { width: visible.width, height: visible.height };
      camera.getWorldDirection(scratchForward);
      const behind = scratchProjected.copy(worldPosition).sub(camera.position).dot(scratchForward) <= camera.near;
      let anchor;
      if (behind) {
        anchor = { x: NaN, y: NaN, radius: 0, behind: true };
      } else {
        scratchProjected.copy(worldPosition).project(camera);
        const x = (scratchProjected.x * 0.5 + 0.5) * viewport.width;
        const y = (-scratchProjected.y * 0.5 + 0.5) * viewport.height;
        // The thing's on-screen radius: how far a point half its size away,
        // sideways to the camera, lands from its centre.
        scratchRight.setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(halfSize).add(worldPosition).project(camera);
        const rightX = (scratchRight.x * 0.5 + 0.5) * viewport.width;
        const rawRadius = Math.max(Math.abs(rightX - x), minRadiusPx);
        // #4242: a thing that covers most of the screen's width has no clear place beside it; the card docks.
        anchor = { x, y, radius: clampAnchorRadius(rawRadius), aboveExtra: aboveExtraPx, behind: false, fills: rawRadius >= viewport.width * fillsViewShare };
      }
      lastAnchor = anchor;

      if (sizeDirty) measure();
      // #4118: the side it had is passed back in, so a thing on the middle of the screen does not flip the card.
      const place = placeProductCard({ anchor, card: measuredSize, viewport, previousSide: lastPlacement?.side ?? null });
      const left = Math.round(place.left * 2) / 2;
      const top = Math.round(place.top * 2) / 2;
      const pointerY = Math.round(place.pointerY);
      const pointerX = Math.round(place.pointerX);
      const last = lastPlacement;
      const maxHeight = place.maxHeight ?? null;
      if (last && last.left === left && last.top === top && last.side === place.side
        && last.edge === place.edge && last.pointerY === pointerY && last.pointerX === pointerX
        && last.maxHeight === maxHeight) return;
      lastPlacement = {
        left, top, side: place.side, edge: place.edge, pointerY, pointerX, maxHeight,
      };
      if (maxHeight === null) cardEl.style.removeProperty('--card-max-height');
      else cardEl.style.setProperty('--card-max-height', `${maxHeight}px`);
      cardEl.dataset.capped = maxHeight === null ? 'false' : 'true';
      // A card that scrolls is reachable by keyboard (its region role and name are in index.html); one that does not goes back to
      // what its markup said.
      if (maxHeight === null) {
        if (restTabIndex === null) cardEl.removeAttribute('tabindex'); else cardEl.setAttribute('tabindex', restTabIndex);
      } else {
        cardEl.tabIndex = 0;
      }
      updateScrollFade(cardEl);
      cardEl.style.setProperty('--card-x', `${left}px`);
      cardEl.style.setProperty('--card-y', `${top}px`);
      cardEl.style.setProperty('--pointer-y', `${pointerY}px`);
      cardEl.style.setProperty('--pointer-x', `${pointerX}px`);
      cardEl.dataset.side = place.side;
      cardEl.dataset.edge = place.edge ? 'true' : 'false';
    },
  };
}
