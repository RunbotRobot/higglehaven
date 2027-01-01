// #3702 (Sell in the bud, 4/6; part of #3655 and #3648): the card of a product tapped in the
// showroom. It blooms beside the product on the same shared mechanism as Shop's product card
// and Build's item card (src/ui/worldCard.js), follows it as the view moves, and carries the
// actions on the product directly under its name: Rename, Price and Stock (inline fields, so both are
// on the card and not behind a link), Delete (its own in-app confirmation modal), and More, which
// opens My products on that product's row. The actions themselves are the ones the rows of My
// products use (src/sell/mode.js), so there is one copy of the wording and of the save guard.
import * as THREE from 'three';
import { createWorldCard } from '../ui/worldCard.js';
import { createRotationRings } from '../build/rotationRings.js'; // #5277
import { restWhileHidden } from '../build/restingHelper.js'; // #6093
import { camera, renderer, scene } from '../world/scene.js';
import { setWorldPointerVeto } from '../shop/flightMovement.js';
import { sellerShowcaseMeshes, sellerShowcasePageIndex, loadSellerShowcasePage } from './showcase.js';
import {
  renameSellerProduct, saveSellerOrientation, saveSellerPrice, saveSellerStock, deleteSellerProduct, openSellerSheetOnProduct,
} from './mode.js';
import { formatDollarsForPriceInput, formatPriceCents, DIGITAL_GOOD_DISCLAIMER_TEXT, MAX_MONEY_CENTS } from '../main.js';
import { parseStockInput } from '../../worker/stockLimit.js';
import { bindDirtySave, priceEntryChange } from '../ui/dirtySave.js'; // #5803
import { mountTwoPriceFields } from '../catalog/twoPriceFields.js'; // #5812
import { digitalNoticeText } from '../shop/digitalNotice.js';
import { buyerPaysSentenceForTyped } from '../catalog/buyerPays.js';
import { shippingCostFieldsOn } from '../catalog/shippingCostSwitch.js';
import { heldForBank, stockWithHolds, refreshStockHolds, stockLineText, stockHintText } from './stockHolds.js'; // #5142
import { attachPayoutsToChargeNote, forgetPayoutsToChargeAnswer } from './payoutsToCharge.js';

const cardEl = document.getElementById('seller-product-card');
const nameEl = document.getElementById('seller-product-card-name');
const priceEl = document.getElementById('seller-product-card-price');
const actionsEl = document.getElementById('seller-product-card-actions');
const renameBtn = document.getElementById('seller-product-card-rename-btn');
const priceBtn = document.getElementById('seller-product-card-price-btn');
const stockEl = document.getElementById('seller-product-card-stock');
const stockBtn = document.getElementById('seller-product-card-stock-btn');
const stockEditEl = document.getElementById('seller-product-card-stock-edit');
const stockInput = document.getElementById('seller-product-card-stock-input');
const stockSaveBtn = document.getElementById('seller-product-card-stock-save-btn');
const stockHintEl = document.getElementById('seller-product-card-stock-hint');
const deleteBtn = document.getElementById('seller-product-card-delete-btn');
const moreBtn = document.getElementById('seller-product-card-more-btn');
const priceEditEl = document.getElementById('seller-product-card-price-edit');
const priceInput = document.getElementById('seller-product-card-price-input');
const priceSaveBtn = document.getElementById('seller-product-card-price-save-btn');
// #5160: charging needs payouts; the sentence and the way to Payouts show under the price editor for a price above 0.
const payoutsNote = attachPayoutsToChargeNote(priceInput, priceEditEl, () => card.markDirty());
// #5264: the same two lines Edit price in My products carries, under the card's own price field (parity across sibling surfaces): what the
// number is (the product's own price; shipping is added from the seller's shipping settings and shoppers see one total, a product that
// ships nothing keeps only the first sentence) and, for a product that ships with an amount set, what a shopper pays at the price as typed.
const priceHelpEl = document.createElement('p');
priceHelpEl.className = 'seller-price-help field-hint';
priceHelpEl.hidden = true;
const priceLiveEl = document.createElement('p');
priceLiveEl.className = 'seller-price-live field-hint';
priceLiveEl.hidden = true;
priceLiveEl.setAttribute('aria-live', 'polite');
// #5812: with the two-price model on, a second field "Price by bank" follows the price field (and it follows that one), with the line
// that says what the seller receives. Nothing is drawn while the model is off.
const priceReceivesEl = document.createElement('p');
priceReceivesEl.className = 'seller-price-receives field-hint';
priceReceivesEl.hidden = true;
priceReceivesEl.setAttribute('aria-live', 'polite');
priceEditEl.after(priceHelpEl, priceLiveEl, priceReceivesEl);
function productShipsNothing(t) {
  return t?.category === 'avatar' || t?.category === 'animation' || !!digitalNoticeText(t || {}, DIGITAL_GOOD_DISCLAIMER_TEXT);
}
function refreshPriceLines() {
  const t = template();
  const open = !priceEditEl.hidden;
  priceHelpEl.hidden = !open;
  priceHelpEl.textContent = productShipsNothing(t)
    ? "The product's own price."
    : "The product's own price. Shipping is added from your shipping settings, and shoppers see one total.";
  const sentence = open && !productShipsNothing(t) && shippingCostFieldsOn() ? buyerPaysSentenceForTyped(t?.metadata, priceInput.value) : '';
  priceLiveEl.textContent = sentence;
  priceLiveEl.hidden = sentence === '';
  card.markDirty();
}
priceInput.addEventListener('input', refreshPriceLines);
const statusEl = document.getElementById('seller-product-card-status');
const closeBtn = document.getElementById('seller-product-card-close-btn');
const card = createWorldCard(cardEl);

const scratchBox = new THREE.Box3();
const scratchCenter = new THREE.Vector3();
const scratchSize = new THREE.Vector3();
let openMesh = null;

const template = () => openMesh?.userData?.template ?? null;

// #5803: a Save beside a single field is live only while the field holds something different from what is saved (the same helper
// Save price in My products uses). A refusal keeps the field as typed, so Save stays live and the reason is shown as before.
const priceLimits = { maxCents: MAX_MONEY_CENTS, maxText: `Price must be ${formatPriceCents(MAX_MONEY_CENTS)} or less.` };
const priceTwo = mountTwoPriceFields({ cardInput: priceInput, receivesEl: priceReceivesEl, onChange: () => { priceDirty.refresh(); card.markDirty(); } });
const priceDirty = bindDirtySave(priceSaveBtn, {
  isDirty: () => priceEntryChange(priceInput.value, template()?.priceCents ?? null, priceLimits).dirty,
  watch: [priceInput],
});
const stockDirty = bindDirtySave(stockSaveBtn, {
  isDirty: () => {
    const parsed = parseStockInput(stockInput.value, { blankMeansNoLimit: true });
    return !parsed.error && parsed.quantity !== (template()?.stockQuantity ?? null);
  },
  watch: [stockInput],
});
// The reason an entry cannot be saved shows on the card's status line as it is typed (not for a blank stock, which means no limit).
priceInput.addEventListener('input', () => setStatus(priceEntryChange(priceInput.value, template()?.priceCents ?? null, priceLimits).problem, true));
stockInput.addEventListener('input', () => setStatus(parseStockInput(stockInput.value, { blankMeansNoLimit: true }).error || '', true));

// #5277: the same three rotation rings Build shows (src/build/rotationRings.js), standing on the product whose card is open. A drag turns the
// product; letting go saves how it now stands (metadata.orientation, what a builder placing it gets) and draws the page again from that.
// Build's own rings are a separate instance (they push undo snapshots and persist a lándlet layout, none of which applies here), so this one
// has its own handler. It is attached only while a card is open, and a ring that is not attached has no pick area at all.
const rings = createRotationRings(camera, renderer.domElement);
scene.add(restWhileHidden(rings.getHelper())); // #6093: worked out only while shown
const ringRay = new THREE.Raycaster();
const ringPointer = new THREE.Vector2();
let ringPressAt = 0;
// True when the press is on one of the three rings: the press is the ring's (no walk, no look), and the click that follows it is not
// a tap on the ground (which would put the card away).
function pressIsOnARing(event) {
  if (openMesh === null || rings.object === undefined) return false;
  const rect = renderer.domElement.getBoundingClientRect();
  ringPointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  ringRay.setFromCamera(ringPointer, camera);
  const hit = ringRay.intersectObject(rings._gizmo.picker.rotate, true).length > 0;
  if (hit) ringPressAt = performance.now();
  return hit;
}
setWorldPointerVeto(pressIsOnARing);
// src/main.js asks, for the click that follows a press on a ring (or the end of a ring drag), whether it is one.
export function consumeSellerRingClick() {
  const was = performance.now() - ringPressAt < 800;
  ringPressAt = 0;
  return was;
}

async function saveRingTurn() {
  const mesh = openMesh;
  const t = template();
  if (!mesh || !t) return;
  ringPressAt = performance.now();
  setStatus('');
  setBusy(true);
  const out = await saveSellerOrientation(t, { rotationX: mesh.rotation.x, rotationY: mesh.rotation.y, rotationZ: mesh.rotation.z });
  setBusy(false);
  if (out.error || out.busy) {
    setStatus(out.busy ? 'Another change to this product is still saving. Try again in a moment.' : out.error, true);
    // The product goes back to how it stood: what is shown is what is saved.
    await loadSellerShowcasePage(sellerShowcasePageIndex);
    return;
  }
  await loadSellerShowcasePage(sellerShowcasePageIndex);
}
rings.addEventListener('dragging-changed', (event) => {
  if (event.value) {
    ringPressAt = performance.now();
    return;
  }
  saveRingTurn();
});

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
  card.markDirty();
}

function fillCard() {
  const t = template();
  nameEl.textContent = t?.name ?? '';
  priceEl.textContent = t?.priceCents == null ? 'Not priced' : formatPriceCents(t.priceCents);
  // null stock is no limit; 0 is sold out (a sold-out product stays listed for the seller). #5142: units held for a bank
  // payment on its way are out of the count but not sold, and the line and the stock field's hint say so.
  const held = t ? heldForBank(t.templateId) : 0;
  const stock = t ? stockWithHolds(t.templateId, t.stockQuantity) : undefined; // #5542: the stock the hold count was taken with, not the page's older one
  stockEl.textContent = stockLineText(stock, held);
  stockHintEl.textContent = stockHintText(stock, held);
  card.markDirty();
}

function setPriceEditorOpen(open) {
  priceEditEl.hidden = !open;
  priceBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    const t = template();
    priceInput.value = t?.priceCents == null ? '' : formatDollarsForPriceInput(t.priceCents / 100);
    priceDirty.refresh();
    priceTwo.refresh();
    priceInput.focus({ preventScroll: true });
    forgetPayoutsToChargeAnswer();
    void payoutsNote.refresh();
  } else {
    payoutsNote.note.hidden = true;
  }
  refreshPriceLines();
}

function setStockEditorOpen(open) {
  stockEditEl.hidden = !open;
  stockHintEl.hidden = !open;
  stockBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    const t = template();
    stockInput.value = t?.stockQuantity == null ? '' : String(t.stockQuantity);
    stockDirty.refresh();
    stockInput.focus({ preventScroll: true });
  }
  card.markDirty();
}

export function isSellerProductCardOpen() {
  return openMesh !== null;
}

export function closeSellerProductCard() {
  if (openMesh === null && cardEl.hidden) return;
  openMesh = null;
  rings.detach();
  setPriceEditorOpen(false);
  setStockEditorOpen(false);
  setStatus('');
  card.close();
}

// A tap on a product in the showroom. A second tap on the same product keeps the card as it is.
export function openSellerProductCard(mesh) {
  if (!mesh?.userData?.template) return;
  const reopened = mesh === openMesh;
  openMesh = mesh;
  if (reopened) return;
  rings.attach(mesh);
  fillCard();
  // #5142: a product with a stock number asks what is held for bank payments, and the card is filled again if it is still
  // on this product when the answer comes.
  if (mesh.userData.template.stockQuantity != null) {
    void refreshStockHolds().then((changed) => { if (changed && openMesh === mesh) fillCard(); });
  }
  setPriceEditorOpen(false);
  setStockEditorOpen(false);
  setStatus('');
  card.resetPlacement();
  // Place it before it is shown, so it never flashes at the corner.
  cardEl.hidden = false;
  updateSellerProductCard();
  card.bloom();
}

// Per frame (src/main.js wires it into Sell's frame update). The card goes when its product does:
// another showroom page, a delete, a rebuilt showcase.
export function updateSellerProductCard() {
  if (openMesh === null) return;
  if (!sellerShowcaseMeshes.includes(openMesh) || !openMesh.parent) {
    closeSellerProductCard();
    return;
  }
  scratchBox.setFromObject(openMesh);
  if (scratchBox.isEmpty()) return;
  scratchBox.getCenter(scratchCenter);
  scratchBox.getSize(scratchSize);
  card.place(scratchCenter, 0.5 * Math.max(scratchSize.x, scratchSize.y, scratchSize.z, 0.05));
}

function setBusy(busy) {
  for (const btn of [renameBtn, priceBtn, stockBtn, deleteBtn, moreBtn, priceSaveBtn, stockSaveBtn]) btn.disabled = busy;
}

renameBtn.addEventListener('click', async () => {
  const t = template();
  if (!t) return;
  setStatus('');
  setBusy(true);
  const out = await renameSellerProduct(t, actionsEl);
  setBusy(false);
  if (out.changed) fillCard();
  if (out.error) setStatus(out.error, true);
});

priceBtn.addEventListener('click', () => {
  if (priceEditEl.hidden) setStockEditorOpen(false);
  setPriceEditorOpen(priceEditEl.hidden);
});
stockBtn.addEventListener('click', () => {
  if (stockEditEl.hidden) setPriceEditorOpen(false);
  setStockEditorOpen(stockEditEl.hidden);
});

async function savePrice() {
  const t = template();
  if (!t) return;
  setStatus('');
  const twoProblem = priceTwo.problem(); // #5812: a price in the world from 1 to 31 cents has no bank price
  if (twoProblem) { setStatus(twoProblem, true); return; }
  setBusy(true);
  const out = await saveSellerPrice(t, priceInput.value, priceTwo.saveFields());
  setBusy(false);
  if (out.busy) setStatus('Another change to this product is still saving. Try again in a moment.', true);
  else if (out.error) setStatus(out.error, true);
  else if (out.noChange) setStatus('No change.');
  else if (out.saved) {
    fillCard();
    setPriceEditorOpen(false);
    setStatus('Saved.');
  }
}
priceSaveBtn.addEventListener('click', savePrice);

async function saveStock() {
  const t = template();
  if (!t) return;
  setStatus('');
  setBusy(true);
  const out = await saveSellerStock(t, stockInput.value);
  setBusy(false);
  if (out.busy) setStatus('Another change to this product is still saving. Try again in a moment.', true);
  else if (out.error) setStatus(out.error, true);
  else if (out.noChange) setStatus('No change.');
  else if (out.saved) {
    fillCard();
    setStockEditorOpen(false);
    setStatus('Saved.');
  }
}
stockSaveBtn.addEventListener('click', saveStock);
stockInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { event.preventDefault(); saveStock(); }
});
priceInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { event.preventDefault(); savePrice(); }
});

deleteBtn.addEventListener('click', async () => {
  const t = template();
  if (!t) return;
  setStatus('');
  const deleted = await deleteSellerProduct(t, deleteBtn);
  if (deleted) closeSellerProductCard();
});

moreBtn.addEventListener('click', () => {
  const t = template();
  if (!t) return;
  closeSellerProductCard();
  openSellerSheetOnProduct(t.templateId);
});

closeBtn.addEventListener('click', () => closeSellerProductCard());
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && openMesh !== null && !document.querySelector('[role="dialog"].visible')) {
    closeSellerProductCard();
  }
});
document.addEventListener('higglehaven:mode', closeSellerProductCard);

// e2e-only (same convention as window.__testItemCardAnchor): where the card's product is on screen.
window.__testSellerCardAnchor = () => card.anchor();

// e2e-only: the rings are on the open product, and a stand-in for a finished ring drag (the mesh is turned, then the drag ends the way
// TransformControls ends one), so a test can read what was saved without aiming a finger at a ring.
window.__testSellerRingsAttached = () => rings.object !== undefined && rings.object === openMesh;
window.__testSellerRingTurn = (x, y, z) => {
  if (!openMesh) return false;
  openMesh.rotation.set(x, y, z);
  rings.dispatchEvent({ type: 'dragging-changed', value: true });
  rings.dispatchEvent({ type: 'dragging-changed', value: false });
  return true;
};
