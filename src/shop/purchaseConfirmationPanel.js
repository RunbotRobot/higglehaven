// #5804: the panel that shows the one confirmation after a purchase (the words are src/shop/purchaseConfirmation.js). It is the shared
// world-card shell at rest at the bottom of the screen: not a modal, nothing dimmed, and it stays until its Close is pressed or Escape is
// pressed while it holds focus (a delivery link is shown only once, so a tap on the world does not take it away). A second purchase while
// one is still open replaces what it says.
import { BUD_PANEL_OPENED, BUD_LEAF_OPENED } from '../ui/budPanels.js';

const panelEl = document.getElementById('purchase-confirmation');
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

export function closePurchaseConfirmation() {
  if (panelEl.hidden) return;
  panelEl.hidden = true;
  wearRun = null;
}

export function isPurchaseConfirmationOpen() {
  return !panelEl.hidden;
}

// Something else has taken the person's attention (a product's card, a leaf from the flower): the confirmation steps away so two cards
// never stand on the world at once, unless it holds a delivery link, which is shown only once and so waits for its own Close.
export function yieldPurchaseConfirmation() {
  if (copyEl.hidden) closePurchaseConfirmation();
}

// `confirmation` is what purchaseConfirmation() answers. `wear(templateId)` puts the one bought avatar on; it is offered only when the
// confirmation names one (`confirmation.wear`) and a way to wear it was given. `wearPlace` is where the avatar is if that fails.
export function showPurchaseConfirmation(confirmation, { wear = null, wearPlace = '' } = {}) {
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
  panelEl.focus({ preventScroll: true });
}

wearBtn.addEventListener('click', () => { wearRun?.(); });
closeBtn.addEventListener('click', closePurchaseConfirmation);
panelEl.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { event.stopPropagation(); closePurchaseConfirmation(); }
});
document.addEventListener(BUD_PANEL_OPENED, yieldPurchaseConfirmation);
document.addEventListener(BUD_LEAF_OPENED, yieldPurchaseConfirmation);
