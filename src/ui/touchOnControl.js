// #5260 (owner's phone): while one thumb is held on the world (walking, or looking), a tap of a second finger
// on the X of a note, a card, a leaf or any button did nothing: the browser raises no `click` for a tap that
// is made during a multi-touch. A touch that starts on a control belongs to the control, whatever the other
// fingers are doing, so when a touch goes down on a control while another touch is down, the press is
// finished here, on `pointerup` for that same pointer inside the control, with a click on the control
// itself (so every control's own handler, keyboard and screen-reader activation included, is unchanged).
// A single finger is untouched: the browser's own click does it. If the browser does send its own click
// as well, the second one is swallowed so nothing happens twice.
const CONTROL = 'button, [role="button"], [role="tab"], [role="menuitem"], summary, a[href]';
const DEDUPE_MS = 700;

export function createTouchOnControl(doc = document) {
  const touches = new Set(); // pointer ids of touches (and pens) that are down
  const pressed = new Map(); // pointerId -> the control that touch went down on, while another touch was down
  let lastSynthetic = { el: null, at: 0 };

  const isTouch = (event) => event.pointerType === 'touch' || event.pointerType === 'pen';
  const usable = (el) => el && !el.disabled && el.getAttribute('aria-disabled') !== 'true';

  doc.addEventListener('pointerdown', (event) => {
    if (!isTouch(event)) return;
    const others = touches.size > 0;
    touches.add(event.pointerId);
    if (!others) return;
    const control = event.target instanceof Element ? event.target.closest(CONTROL) : null;
    if (usable(control)) pressed.set(event.pointerId, control);
  }, true);

  doc.addEventListener('pointerup', (event) => {
    if (!isTouch(event)) return;
    touches.delete(event.pointerId);
    const control = pressed.get(event.pointerId);
    pressed.delete(event.pointerId);
    if (!control || !control.isConnected || !usable(control)) return;
    const box = control.getBoundingClientRect();
    const slop = 10; // a finger drifts a little; further than this it was a drag, not a press
    if (event.clientX < box.left - slop || event.clientX > box.right + slop
      || event.clientY < box.top - slop || event.clientY > box.bottom + slop) return;
    lastSynthetic = { el: control, at: performance.now() };
    control.click();
  }, true);

  doc.addEventListener('pointercancel', (event) => {
    touches.delete(event.pointerId);
    pressed.delete(event.pointerId);
  }, true);

  // The browser's own click for the same press, if it comes: already answered.
  doc.addEventListener('click', (event) => {
    if (!event.isTrusted || !lastSynthetic.el) return;
    const target = event.target instanceof Element ? event.target.closest(CONTROL) : null;
    if (target === lastSynthetic.el && performance.now() - lastSynthetic.at < DEDUPE_MS) {
      event.stopImmediatePropagation();
      event.preventDefault();
      lastSynthetic = { el: null, at: 0 };
    }
  }, true);

  return { touchesDown: () => touches.size };
}
