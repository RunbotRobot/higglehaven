// #5804: the panel that shows the one confirmation after a purchase (the words are src/shop/purchaseConfirmation.js). It is the shared
// world-card shell at rest at the bottom of the screen, with nothing dimmed behind it, and it stays until its Close is pressed (or Escape
// while it holds focus). A second purchase while one is still open replaces what it says.
//
// Two states, by whether it carries a delivery link:
// - No link: it is not a modal. The world can be moved and tapped behind it, and it steps away for a product's card or a leaf.
// - A link (shown only once: the server keeps only its hash): it is held like the notice window it replaced. A clear sheet takes every
//   other tap and Tab stays inside it until its Close, so nothing can take the link away first. (Found by the second read of #5975: a
//   mode petal reloads the page, and went straight through a panel that was not held.) A tap on the clear sheet selects the link.
import { BUD_PANEL_OPENED, BUD_LEAF_OPENED } from '../ui/budPanels.js';
import { openModalA11y, closeModalA11y } from '../ui/modal.js';

const panelEl = document.getElementById('purchase-confirmation');
const holdEl = document.getElementById('purchase-confirmation-hold');
const titleEl = document.getElementById('purchase-confirmation-title');
const linesEl = document.getElementById('purchase-confirmation-lines');
const copyEl = document.getElementById('purchase-confirmation-copy');
const statusEl = document.getElementById('purchase-confirmation-status');
const wearBtn = document.getElementById('purchase-confirmation-wear-btn');
const closeBtn = document.getElementById('purchase-confirmation-close-btn');

export const WEARING_NOW_TEXT = 'You are wearing it.';
export function wearFailedText(place) {
  return `Couldn't put it on just now. It is in ${place}.`;
}

let wearRun = null;

function holdsLink() {
  return !holdEl.hidden;
}

function setHeld(held) {
  holdEl.hidden = !held;
  panelEl.dataset.holdsLink = String(held);
  panelEl.setAttribute('aria-modal', String(held));
}

export function closePurchaseConfirmation() {
  if (panelEl.hidden) return;
  const wasHeld = holdsLink();
  panelEl.hidden = true;
  wearRun = null;
  setHeld(false);
  if (wasHeld) closeModalA11y(panelEl);
}

export function isPurchaseConfirmationOpen() {
  return !panelEl.hidden;
}

// Something else has taken the person's attention (a product's card, a leaf from the flower): the confirmation steps away so two cards
// never stand on the world at once. One that holds a delivery link is never asked: nothing else can be opened until its own Close.
export function yieldPurchaseConfirmation() {
  if (!holdsLink()) closePurchaseConfirmation();
}

// `confirmation` is what purchaseConfirmation() answers. `wear(templateId)` puts the one bought avatar on; it is offered only when the
// confirmation names one (`confirmation.wear`) and a way to wear it was given. `wearPlace` is where the avatar is if that fails.
export function showPurchaseConfirmation(confirmation, { wear = null, wearPlace = '' } = {}) {
  if (!panelEl.hidden) closePurchaseConfirmation(); // a second purchase: start from a closed panel, so a hold is never left behind
  titleEl.textContent = confirmation.title;
  linesEl.replaceChildren(...confirmation.lines.map((line) => {
    const p = document.createElement('p');
    p.textContent = line;
    return p;
  }));
  copyEl.hidden = !confirmation.copyText;
  copyEl.value = confirmation.copyText || '';
  copyEl.rows = Math.min(4, Math.max(2, (confirmation.copyText || '').split('\n').length));
  statusEl.textContent = '';
  const offerWear = !!(confirmation.wear && wear);
  wearBtn.hidden = !offerWear;
  wearBtn.disabled = false;
  wearRun = offerWear ? async () => {
    wearBtn.disabled = true;
    try {
      await wear(confirmation.wear.templateId);
      wearBtn.hidden = true;
      statusEl.textContent = WEARING_NOW_TEXT;
      closeBtn.focus({ preventScroll: true });
    } catch {
      wearBtn.disabled = false;
      statusEl.textContent = wearFailedText(wearPlace);
    }
  } : null;
  panelEl.hidden = false;
  if (confirmation.copyText) {
    setHeld(true);
    openModalA11y(panelEl, closePurchaseConfirmation); // focus goes to the link's box, and Tab stays inside until Close
  } else {
    setHeld(false);
    panelEl.focus({ preventScroll: true });
  }
}

wearBtn.addEventListener('click', () => { wearRun?.(); });
closeBtn.addEventListener('click', closePurchaseConfirmation);
panelEl.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); closePurchaseConfirmation(); }
});
// A tap anywhere else while a link is held points at the one thing to do first: the link, selected and ready to copy.
holdEl.addEventListener('click', () => { copyEl.focus({ preventScroll: true }); copyEl.select(); });
document.addEventListener(BUD_PANEL_OPENED, yieldPurchaseConfirmation);
document.addEventListener(BUD_LEAF_OPENED, yieldPurchaseConfirmation);
