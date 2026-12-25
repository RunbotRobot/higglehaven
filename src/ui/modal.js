// #1316: shared modal keyboard accessibility. role="dialog"/aria-modal are
// set on each modal element in index.html; this covers what markup alone
// can't — moving focus into a dialog when it opens, restoring it to
// whatever opened the dialog once it closes, trapping Tab/Shift+Tab inside
// the dialog while it's open, and closing the currently-open dialog on
// Escape. Only one modal is ever open at a time in this app, so a single
// tracked "active" modal (rather than a stack) matches how
// openModalA11y/closeModalA11y are called below.
import { shouldCloseForNewPanel, isBudPanel, BUD_PANEL_OPENED } from './budPanels.js';

let activeModalEl = null;
let activeModalCloseFn = null;
let modalReturnFocusEl = null;

export function getModalFocusable(modalEl) {
  return Array.from(modalEl.querySelectorAll(
    'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )).filter((el) => el.offsetParent !== null);
}

export function openModalA11y(modalEl, closeFn) {
  if (shouldCloseForNewPanel(activeModalEl, modalEl) && activeModalCloseFn) activeModalCloseFn();
  if (isBudPanel(modalEl)) document.dispatchEvent(new CustomEvent(BUD_PANEL_OPENED, { detail: { id: modalEl.id } }));
  activeModalEl = modalEl;
  activeModalCloseFn = closeFn || null;
  modalReturnFocusEl = document.activeElement;
  const target = getModalFocusable(modalEl)[0] || modalEl;
  target.focus({ preventScroll: true });
}

export function closeModalA11y(modalEl) {
  if (activeModalEl !== modalEl) return;
  activeModalEl = null;
  activeModalCloseFn = null;
  const returnTo = modalReturnFocusEl;
  modalReturnFocusEl = null;
  let restored = false;
  // main is red on this (#5083): Settings and Help are petals of the flower's ring now, and the ring folds away while (and just after) a
  // panel opens from it. Focus put back on a petal can land while the ring is still drawn and then be lost, to the body, when the fold
  // ends, depending only on how long the modal was open and how fast the machine is. The head stays, so the head is where focus goes.
  const onFoldingRing = returnTo?.closest?.('#bud-modes');
  if (returnTo && !onFoldingRing && document.body.contains(returnTo) && returnTo.offsetParent !== null) {
    returnTo.focus({ preventScroll: true });
    // #4012: the menu panel is still drawn, but inert, while it folds, and an inert element cannot take
    // focus: when the focus did not land, the fallback below is the landing spot.
    restored = document.activeElement === returnTo;
  }
  if (!restored && document.getElementById('account-menu-toggle')?.offsetParent !== null) {
    // The settings/notifications/friends/my-lands triggers all live inside
    // the collapsible account-menu panel (see openAccountMenu's own
    // comment in e2e/helpers.mjs), which auto-collapses — hiding the very
    // button that opened the modal — the moment that button is clicked.
    // Falling back to the toggle that controls the panel is a more useful
    // landing spot than leaving focus wherever the browser defaults it
    // (document.body) once the original trigger is no longer focusable.
    // Looked up by id rather than imported as `accountMenuToggle` (its
    // name in src/main.js) to keep this module's only dependency on the
    // rest of the app the DOM itself -- same element, same behavior.
    document.getElementById('account-menu-toggle').focus({ preventScroll: true });
  }
}

document.addEventListener('keydown', (event) => {
  if (!activeModalEl) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    activeModalCloseFn?.();
    return;
  }
  if (event.key === 'Tab') {
    const focusable = getModalFocusable(activeModalEl);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});
