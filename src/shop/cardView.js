// #5495 (leaf 3): the product card's own turning view of its product, on the card. This joins the three pieces: the pure turning
// rules (cardTurntable.js), the draw into one render target on the shared renderer (cardPreview.js), and a canvas on the card that the
// frames are painted into. It never makes a frame loop of its own: the card already runs once per frame while it is open
// (updateProductCard), and that call is `tick`.
//
//   - the slot is on the card from the moment it opens, showing a soft fog until the model is ready, then the product resolves out of it
//     ("Things arrive in the world through fog"); a product with no model leaves the fog, never a stand-in;
//   - a horizontal swipe on the view turns it, and nothing else: the swipe never reaches the camera or the joysticks
//     ("a gesture means the same thing every time"), so the pointer and touch events stop at the canvas;
//   - the arrow keys turn it too, because a swipe alone would leave a keyboard out: they are heard on the card itself (focus is
//     put there by the N key and by Tab into the card), so the view is not one more tab stop in front of Buy;
//   - under the platform's reduced motion nothing turns by itself, and a swipe or a key still works;
//   - nothing is drawn while the card is closed or the page is hidden, and closing frees the model and the render target.
import { createTurntable } from './cardTurntable.js';
import { createCardPreview } from './cardPreview.js';

const KEY_TURN_PX = 30; // an arrow key turns it as much as a 30 px swipe

export const CARD_VIEW_CSS_SIZE_PX = 96;

export function createCardView({
  canvas, keyElement = null, renderer, createMesh, disposeObject, standingFor = () => ({}),
  devicePixelRatio = () => window.devicePixelRatio || 1,
  reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  pageVisible = () => document.visibilityState !== 'hidden',
}) {
  const context = canvas.getContext('2d');
  let preview = null;
  let turntable = null;
  let ready = false;
  let lastMs = null;
  let grabbedPointer = null;
  let lastX = 0;

  function setState(state) { canvas.dataset.state = state; } // 'fog' | 'ready' | 'closed'
  setState('closed');

  function onPointerDown(event) {
    if (!turntable) return;
    event.stopPropagation();
    grabbedPointer = event.pointerId;
    lastX = event.clientX;
    turntable.grab();
    canvas.setPointerCapture?.(event.pointerId);
  }
  function onPointerMove(event) {
    if (grabbedPointer === null || event.pointerId !== grabbedPointer || !turntable) return;
    event.stopPropagation();
    turntable.drag(event.clientX - lastX);
    lastX = event.clientX;
  }
  function onPointerEnd(event) {
    if (grabbedPointer === null || event.pointerId !== grabbedPointer) return;
    event.stopPropagation();
    grabbedPointer = null;
    turntable?.release();
  }
  function onKeyDown(event) {
    if (!turntable || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    turntable.grab();
    turntable.drag(event.key === 'ArrowRight' ? KEY_TURN_PX : -KEY_TURN_PX);
    turntable.release();
  }
  // The touch and mouse events the world's own gestures listen for stop here too (they are separate from pointer events).
  const stop = (event) => event.stopPropagation();
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerEnd);
  canvas.addEventListener('pointercancel', onPointerEnd);
  // The card owns the keys. A field the person is typing in keeps its own arrow keys.
  const keyTarget = keyElement ?? canvas;
  keyTarget.addEventListener('keydown', (event) => {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    onKeyDown(event);
  });
  for (const name of ['touchstart', 'touchmove', 'touchend', 'mousedown', 'click']) canvas.addEventListener(name, stop);

  return {
    // The card opened for `template`. The slot shows fog until the model is ready.
    open(template) {
      this.close();
      ready = false;
      lastMs = null;
      grabbedPointer = null;
      turntable = createTurntable({ reducedMotion: reducedMotion() });
      preview = createCardPreview({ renderer, createMesh, disposeObject, devicePixelRatio: devicePixelRatio(), cssSize: CARD_VIEW_CSS_SIZE_PX });
      canvas.width = preview.size;
      canvas.height = preview.size;
      context.clearRect(0, 0, canvas.width, canvas.height);
      setState('fog');
      const mine = preview;
      mine.show(template, standingFor(template)).then((shown) => {
        if (mine !== preview || !shown) return; // another card opened, or the product has no model: the fog stays
        ready = true;
      }).catch(() => { /* no model to show: the fog stays */ });
    },
    // Once per frame while the card is open.
    tick(nowMs) {
      if (!preview || !ready || !turntable || canvas.hidden || !pageVisible()) return; // hidden: the card's More is open, which takes the room
      const dt = lastMs === null ? 0 : nowMs - lastMs;
      lastMs = nowMs;
      const angle = turntable.step(dt);
      const mine = preview;
      mine.draw(angle, nowMs).then((frame) => {
        if (!frame || mine !== preview) return;
        context.putImageData(new ImageData(frame.data, frame.width, frame.height), 0, 0);
        if (canvas.dataset.state !== 'ready') setState('ready');
      }).catch(() => { /* a frame that could not be read is skipped */ });
    },
    // The card closed: the model and the render target go.
    close() {
      if (preview) preview.dispose();
      preview = null;
      turntable = null;
      ready = false;
      grabbedPointer = null;
      setState('closed');
    },
    get ready() { return ready; },
  };
}
