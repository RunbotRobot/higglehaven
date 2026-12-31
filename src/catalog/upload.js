// #2557 (part of #2504/#2500's src/main.js module split, see #2503's design
// comment for the full dependency map): the Upload-model modal, shared
// between Build's catalog picker and Sell's product list, extracted
// wholesale from src/main.js. The design comment's own item #1 flags
// whether Build-mode and Sell-mode uploads should diverge going forward as
// a genuine owner-input question with no resolution yet — this leaf
// proceeds with the design's stated default (one shared module both modes
// import) and surfaces the open question again in this PR rather than
// deciding it unilaterally.
//
// Sell mode's product-management leaf (#2647, sub-issue of #2562) has now
// landed -- sellerModalEl/closeSellerModal/renderActiveSellerView/
// hasDuplicateProductName/AXIS_ARROW_COLORS import from src/sell/mode.js
// below, repointed the same way #2555 repointed claim/flow.js's stale
// ui/modal.js import. refreshSellerShowcase moved similarly, to
// ../sell/showcase.js, once #2562's other leaf (#2648) landed.
// persistCatalogThumbnail/formatPriceCents/parsePriceInputDollars/
// formatDollarsForPriceInput/MAX_MONEY_CENTS are genuinely shared beyond
// Sell mode and stay in main.js for good (see below for MAX_MONEY_CENTS's
// own reasoning).
// closeCatalogPicker/buildCatalogPickerButtons used to be on this same
// temporary list but now import from catalog/picker.js (#2558), which
// landed after this leaf.
//
// MAX_MONEY_CENTS in particular must stay declared in main.js rather than
// moving here — it's genuinely shared well beyond this leaf (Sell's own
// Edit price panel, Start Auction form, auction bidding), same reasoning
// #2614's own issue gives for the identical worker-side const.
import * as THREE from 'three';
import { nextOrientation, saveableOrientation } from '../sell/orientationStep.js';
import { standUpGuess } from './standUpGuess.js';
import { stageText, formatElapsed, nextProgress } from './generationWait.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mountProhibitedLine } from '../ui/legalLinks.js';
import { createWalkPreview, onPreviewTap } from './walkPreview.js'; // #6073
import { enablePreviewPanAndZoom } from './previewCamera.js';
import { openModalA11y, closeModalA11y } from '../ui/modal.js';
import { inlineConfirm } from '../ui/inlineConfirm.js';
import { MAX_MODEL_BYTES, modelTooLargeMessage, isUploadableModelName, dimensionsProblem } from '../../shared/model-limits.js';
import { optimizeModelFile, rescaleModelFile, convertFbxToGlb } from '../modelOptimizer.js';
import { createAndUploadModelTiers, rescaleAndUploadModelTiers } from './modelTierUpload.js';
import { describeAvatarClips, describeNoAnimationsForAvatar, defaultClipPicks, pickClipRole, clipRolesFromPicks } from '../avatarClipNames.js';
import { unitSuffix, toDisplayLength, fromDisplayLength, formatSize } from '../settings.js';
import { attachLengthField } from '../ui/lengthField.js';
import { ensureSellerIdentity } from '../account/identity.js';
import {
  AXIS_DIMENSION_KEY, AXIS_LIST,
  loadModelAnimations, computeSkeletonSignature, loadModelInstance,
  disposeObject,
} from '../world/models.js';
import { activeCatalog } from '../world/state.js';
import {
  uploadModelFile, createVideoGenerationJob, fetchVideoGenerationJobStatus, createAvatarGenerationJob, fetchAvatarGenerationJobStatus,
  createCatalogTemplate, fetchMyBuilder, shownErrorMessage, fetchSellerPayoutNow,
} from '../api.js';
import { payoutRuleLine } from '../sell/payoutNowLine.js'; // #5910
import { showNotice } from '../ui/noticeModal.js';
import { mountUploadPhotos } from './uploadPhotos.js';
import { buildProductTextFields } from './productTextFields.js'; // #5258
import {
  sellerModalEl, closeSellerModal, renderActiveSellerView,
  hasDuplicateProductName, AXIS_ARROW_COLORS,
} from '../sell/mode.js';
import {
  persistCatalogThumbnail,
  formatPriceCents, parsePriceInputDollars, formatDollarsForPriceInput,
  MAX_MONEY_CENTS,
} from '../main.js';
import { refreshSellerShowcase } from '../sell/showcase.js';
import { SHIPPING_ZONES, shippingPlaces } from '../../shared/shipping-zones.js';
import { buildUsRegionFields, applyUsRegionAmounts } from './shippingRegionFields.js';
import { shippingCostFieldsOn, loadShippingConfig, onShippingConfig, shippingCostCentsFromInput, shippingAdditionalCentsFromInput, shippingAdditionalProblem, shippingAdditionalToStore, shippingAmountField, SHIPPING_COST_CAPTION, SHIPPING_COST_HELPER, SHIPPING_ADDITIONAL_CAPTION } from './shippingCostSwitch.js';
import { attachSellerReceivesLine } from './sellerReceives.js'; // #5142
// #2558: closeCatalogPicker/buildCatalogPickerButtons now live in
// src/catalog/picker.js (extracted after this module) rather than main.js.
import { closeCatalogPicker, buildCatalogPickerButtons } from './picker.js';
import { hasFractionOfACent, FRACTION_OF_A_CENT_MESSAGE } from '../priceInput.js';
import { mountTwoPriceFields } from './twoPriceFields.js'; // #5812
import { bankPriceModelInForce } from '../shop/basketConfig.js'; // #5812
import { VIDEO_VIEWS, VIEW_THUMB_SIDE, defaultViewTimes, timeAtFraction, viewsProblem, viewsWarning } from './videoViews.js'; // #5269 leaf 5
import { picturesProblem, defaultAssignments, assignView, slotPictures, swapNote, emptySlotProblem, pictureViewsWarning } from './pictureViews.js'; // #5677, #5787
import { beginVideoAttempt, endVideoAttempt, noteVideoStep } from './videoAttemptSteps.js'; // #5398
import { stretchFactors } from './sizeStretch.js'; // #5278
import { attachPayoutsToChargeNote, forgetPayoutsToChargeAnswer } from '../sell/payoutsToCharge.js';
import { mountProductEnvironmentForModel } from '../world/productEnvironment.js';
import { scaledToPersonHeight } from './avatarDefaultSize.js'; // #5867

// Custom product upload: a builder's own model (photogrammetry scan,
// etc.) becomes a real catalog_templates row via two independent backend
// calls — POST /api/models to get bytes into storage and back a modelUrl,
// then the ordinary POST /api/catalog to register a product using it.
// This only works with the real backend reachable — creating a new
// persistent catalog entry has nowhere to live in offline/fallback mode,
// since catalog.js is a static file, not a runtime data store.
// Generic modal a11y stack (focus move-in/restore, Tab trap, Escape-to-close)
// lives in src/ui/modal.js — see that file's own #1316 comment.

const uploadModalEl = document.getElementById('upload-modal');
const uploadModalTitleEl = document.getElementById('upload-modal-title');
const uploadStepFileEl = document.getElementById('upload-step-file');
const uploadStepDimensionsEl = document.getElementById('upload-step-dimensions');
// #5414: the name, price, digital-good and shipping fields. They sit on the first step; when a model made from a video is showing and one of
// them is missing, they are shown again at the top of the size step (and put back when the wizard resets), so the refusal is where the field is.
const uploadProductDetailsEl = document.getElementById('upload-product-details');
const uploadProductDetailsHome = { parent: uploadProductDetailsEl.parentNode, next: uploadProductDetailsEl.nextSibling };
function putProductDetailsHome() {
  if (uploadProductDetailsEl.parentNode !== uploadProductDetailsHome.parent) {
    uploadProductDetailsHome.parent.insertBefore(uploadProductDetailsEl, uploadProductDetailsHome.next);
  }
}
function showProductDetailsOnSizeStep() {
  if (uploadProductDetailsEl.parentNode !== uploadStepDimensionsEl) uploadStepDimensionsEl.insertBefore(uploadProductDetailsEl, uploadStepDimensionsEl.firstChild);
}
const uploadDimensionsPreviewEl = document.getElementById('upload-dimensions-preview');
const uploadDimensionsUnlockEl = document.getElementById('upload-dimensions-unlock'); // #5278
const uploadPhotosFromVideoNoteEl = document.getElementById('upload-photos-from-video-note'); // #5415
const uploadPhotos = mountUploadPhotos(document.getElementById('upload-photos-list'), document.getElementById('upload-photos-add'), document.getElementById('upload-photos-input')); // #5286
const uploadAnimationsDetectedEl = document.getElementById('upload-animations-detected');
const uploadKindDetailsEl = document.getElementById('upload-kind-details'); // #5415
const uploadNoAnimationsNoteEl = document.getElementById('upload-no-animations-note');
// #2744: how many animation clips the model in the wizard carries (null until
// known), so the "no animations" note below can react to the avatar checkbox.
let uploadModelClipCount = null;
// #3300: how many of an .fbx's textures could not be read during conversion;
// shown on the dimensions step so a plain-looking model isn't a surprise.
const uploadConversionNoticeEl = document.getElementById('upload-conversion-notice');
let uploadConversionNoticeCount = 0;
function refreshConversionNotice() {
  const n = uploadConversionNoticeCount;
  uploadConversionNoticeEl.textContent = n > 0
    ? `${n === 1 ? '1 texture' : `${n} textures`} in this file couldn't be read, so the model will look plain where ${n === 1 ? 'it was' : 'they were'} used. The shape and animations are unaffected.`
    : '';
  uploadConversionNoticeEl.hidden = n === 0;
}
function refreshNoAnimationsNote() {
  const text = describeNoAnimationsForAvatar(uploadModelClipCount, uploadAvatarCategoryCheckbox.checked);
  uploadNoAnimationsNoteEl.textContent = text ?? '';
  uploadNoAnimationsNoteEl.hidden = text === null;
  document.getElementById('upload-avatar-front-hint').hidden = !uploadAvatarCategoryCheckbox.checked; // #5841: which side leads, for an avatar only
  refreshClipRolePicker();
}
// #3315: the clip-role picker ("Which motion is this clip?"). The names are the
// model's clips in file order; the picks start as the name matcher's decision.
const uploadClipRolesEl = document.getElementById('upload-clip-roles');
const uploadClipRolesListEl = document.getElementById('upload-clip-roles-list');
let uploadClipNames = [];
let uploadClipPicks = [];
const CLIP_PICK_LABELS = { idle: 'Idle', walk: 'Walk', fly: 'Fly', engaged: 'Looking at a product', none: 'Not used' }; // #4960: engaged is optional
function refreshClipRolePicker() {
  const show = uploadAvatarCategoryCheckbox.checked && uploadClipNames.length > 0;
  uploadClipRolesEl.hidden = !show;
  uploadClipRolesListEl.replaceChildren();
  if (!show) return;
  uploadClipNames.forEach((name, index) => {
    const row = document.createElement('label');
    row.className = 'upload-clip-role-row';
    const nameEl = document.createElement('span');
    nameEl.className = 'upload-clip-role-name';
    nameEl.textContent = String(name).trim() || '(unnamed)';
    const select = document.createElement('select');
    select.className = 'upload-clip-role-select';
    for (const choice of ['idle', 'walk', 'fly', 'engaged', 'none']) {
      const option = document.createElement('option');
      option.value = choice;
      option.textContent = CLIP_PICK_LABELS[choice];
      select.appendChild(option);
    }
    select.value = uploadClipPicks[index];
    select.addEventListener('change', () => {
      uploadClipPicks = pickClipRole(uploadClipPicks, index, select.value);
      uploadDimensionPreview?.walk?.setClipRoles(clipRolesFromPicks(uploadClipNames, uploadClipPicks)); // #6073
      refreshClipRolePicker(); // a role moved from another clip shows there too
    });
    row.append(nameEl, select);
    uploadClipRolesListEl.appendChild(row);
  });
}
mountProhibitedLine(document.getElementById('upload-prohibited-line')); // #6030: a line to the Terms' list of what may not be sold, once the Terms may be shown
const uploadNameInput = document.getElementById('upload-name');
// #5258: the seller's description and detail rows, under the name; kept in metadata, checked on the step that holds them.
const uploadProductText = buildProductTextFields();
document.getElementById('upload-product-text').appendChild(uploadProductText.el);
function uploadProductTextProblem() {
  const { problem } = uploadProductText.read();
  if (problem) uploadProductText.descriptionInput.focus();
  return problem;
}
const uploadPriceInput = document.getElementById('upload-price');
// #5160: charging needs payouts; the sentence and the way to Payouts sit beside the price field once it holds a price above 0.
const uploadPayoutsNote = attachPayoutsToChargeNote(uploadPriceInput, uploadPriceInput.closest('label') || uploadPriceInput);
const uploadDigitalGoodCheckbox = document.getElementById('upload-digital-good-checkbox');
const uploadDigitalGoodDisclaimerLabel = document.getElementById('upload-digital-good-disclaimer-label');
const uploadDigitalGoodDisclaimerSelect = document.getElementById('upload-digital-good-disclaimer-select');
const uploadAvatarCategoryCheckbox = document.getElementById('upload-avatar-category-checkbox');
const uploadAnimationCategoryCheckbox = document.getElementById('upload-animation-category-checkbox');

// #1163 (sub-issue of #1161): a listing is "avatar" or "animation" or
// neither, never both — checking one clears the other rather than
// letting handleUploadDimensionsStep's own category pick silently favor
// whichever it happens to check first.
uploadAvatarCategoryCheckbox.addEventListener('change', () => {
  if (uploadAvatarCategoryCheckbox.checked) uploadAnimationCategoryCheckbox.checked = false;
  refreshNoAnimationsNote();
});
uploadAnimationCategoryCheckbox.addEventListener('change', () => {
  if (uploadAnimationCategoryCheckbox.checked) uploadAvatarCategoryCheckbox.checked = false;
  refreshNoAnimationsNote(); // clearing the avatar box above fires no change event of its own
});

// #5264: say what the number is, as Edit price does. Shipping is added from the seller's shipping settings and shoppers see one total
// ("Shipping is inside the price"); a digital good, an avatar or an animation ships nothing, so the second sentence is left out for it.
const uploadPriceHintEl = document.getElementById('upload-price-hint');
function refreshUploadPriceHint() {
  const ships = !uploadDigitalGoodCheckbox.checked && !uploadAvatarCategoryCheckbox.checked && !uploadAnimationCategoryCheckbox.checked;
  uploadPriceHintEl.textContent = `The product's own price.${ships ? ' Shipping is added from your shipping settings, and shoppers see one total.' : ''} Enter 0 for a free product.`;
}
uploadAvatarCategoryCheckbox.addEventListener('change', refreshUploadPriceHint);
// #5142: what the seller receives at the price as typed, said only while the payment switch is on (the server's figure).
const refreshUploadPriceReceives = attachSellerReceivesLine(uploadPriceInput, document.getElementById('upload-price-receives'), { off: () => bankPriceModelInForce() === true }); // #5812: with the two-price model on, the line below the fields says it
// #5910: before a seller's first sale, the payout rule in dollars (a free payout a month at the floor, the provider's charge otherwise), from the server's
// own figure and only while the payout switch is on. No line, never an error, when the answer is not there.
const uploadPayoutRuleEl = document.getElementById('upload-price-payout-rule');
async function showUploadPayoutRule() {
  try {
    const rule = payoutRuleLine(await fetchSellerPayoutNow());
    uploadPayoutRuleEl.textContent = rule || '';
    uploadPayoutRuleEl.hidden = !rule;
  } catch { uploadPayoutRuleEl.hidden = true; }
}
uploadPriceInput.addEventListener('focus', () => { if (uploadPayoutRuleEl.textContent === '') showUploadPayoutRule(); }, { once: true });
// #5812: the price model's second price field ("Price by bank"), drawn only once the server says the model is on.
const uploadTwoPrices = mountTwoPriceFields({ cardInput: uploadPriceInput, receivesEl: document.getElementById('upload-price-receives') });
uploadAnimationCategoryCheckbox.addEventListener('change', refreshUploadPriceHint);

// #5865 (owner, making an avatar from a picture): an avatar or an animation is digital but is not one of the three things the digital-good
// list names, and choosing one of them would put a false line on its card. So once the seller is on the avatar path (a picture chosen under
// "Make an avatar from one picture", or the avatar or animation box ticked) the box and its list are not offered and nothing is kept from
// them; before that the box says what it is for. The server drops a stray line too (worker/lib/equippable.js).
const uploadDigitalGoodLabel = document.getElementById('upload-digital-good-label');
function refreshUploadDigitalGoodOffer() {
  const avatarPath = !!uploadAvatarPicture || uploadAvatarCategoryCheckbox.checked || uploadAnimationCategoryCheckbox.checked;
  uploadDigitalGoodLabel.hidden = avatarPath;
  if (!avatarPath) return;
  uploadDigitalGoodCheckbox.checked = false;
  uploadDigitalGoodDisclaimerSelect.value = '';
  uploadDigitalGoodDisclaimerLabel.hidden = true;
  uploadShippingDetailsEl.hidden = false;
  refreshUploadPriceHint();
}
uploadAvatarCategoryCheckbox.addEventListener('change', refreshUploadDigitalGoodOffer);
uploadAnimationCategoryCheckbox.addEventListener('change', refreshUploadDigitalGoodOffer);
uploadDigitalGoodCheckbox.addEventListener('change', () => {
  refreshUploadPriceHint();
  uploadDigitalGoodDisclaimerLabel.hidden = !uploadDigitalGoodCheckbox.checked;
  uploadShippingDetailsEl.hidden = uploadDigitalGoodCheckbox.checked; // #4601: a digital good has no shipping
});

// #4601 (part of #4394): where a physical product ships, one tick per zone, only the United States ticked to start (#4763: ticking
// every zone by default committed a seller who never opened the row to ship everywhere; all zones ticked is stored as nothing). Asked on the step that holds the price and the digital-good tick, and checked
// before the person can leave it.
const uploadShippingDetailsEl = document.getElementById('upload-shipping-details');
const uploadShippingSummaryEl = document.getElementById('upload-shipping-summary');
const uploadShippingZonesEl = document.getElementById('upload-shipping-zones');
const uploadShippingBoxes = new Map();
const uploadShippingLabels = new Map();
// #4812: a cost per zone, drawn only while the server can charge a stored cost (src/catalog/shippingCostSwitch.js).
const uploadShippingCostInputs = new Map();
let uploadUsRegions = null; // #4603 (slice 4)
const uploadShippingAdditionalInputs = new Map(); // #4603: an optional lower amount for each item after the first
for (const zone of SHIPPING_ZONES) {
  const label = document.createElement('label');
  label.className = 'upload-shipping-zone';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.value = zone.id;
  box.checked = zone.id === 'us';
  box.addEventListener('change', refreshUploadShippingSummary);
  label.append(box, document.createTextNode(zone.label));
  uploadShippingZonesEl.appendChild(label);
  uploadShippingBoxes.set(zone.id, box);
  uploadShippingLabels.set(zone.id, label);
}
// #4603 (slice 5): the cost fields are drawn when the server says a stored cost can be charged (once per page, possibly after this
// module ran), never before: a field nothing will charge is not offered.
function drawUploadShippingCostFields() {
  if (!shippingCostFieldsOn() || uploadShippingCostInputs.size > 0) return;
  for (const zone of SHIPPING_ZONES) {
    const label = uploadShippingLabels.get(zone.id);
    const cost = document.createElement('input');
    cost.type = 'text';
    cost.inputMode = 'decimal';
    cost.className = 'upload-shipping-cost';
    cost.placeholder = 'Shipping cost, $';
    cost.setAttribute('aria-label', `Shipping cost to ${zone.label}, in dollars (required; enter 0 for free shipping)`);
    label.append(shippingAmountField(cost, SHIPPING_COST_CAPTION, SHIPPING_COST_HELPER)); // #5282: starts empty, required, "Enter 0 for free shipping"
    uploadShippingCostInputs.set(zone.id, cost);
    const additional = document.createElement('input');
    additional.type = 'text';
    additional.inputMode = 'decimal';
    additional.className = 'upload-shipping-additional';
    additional.placeholder = 'Each additional product, $ (optional)';
    additional.setAttribute('aria-label', `Shipping to ${zone.label} for each additional product, in dollars (optional, lower than the first)`);
    label.append(shippingAmountField(additional, SHIPPING_ADDITIONAL_CAPTION));
    uploadShippingAdditionalInputs.set(zone.id, additional);
    // #4603 (slice 4): the opt-in regional amounts sit under the United States row, shown only while it is ticked.
    if (zone.id === 'us') {
      uploadUsRegions = buildUsRegionFields();
      label.after(uploadUsRegions.el);
      const box = uploadShippingBoxes.get('us');
      uploadUsRegions.setVisible(box.checked);
      box.addEventListener('change', () => uploadUsRegions.setVisible(box.checked));
    }
  }
}
onShippingConfig(drawUploadShippingCostFields);
loadShippingConfig().then(drawUploadShippingCostFields);
function chosenUploadShippingZones() {
  return SHIPPING_ZONES.filter((zone) => uploadShippingBoxes.get(zone.id).checked).map((zone) => zone.id);
}
function refreshUploadShippingSummary() {
  const chosen = chosenUploadShippingZones();
  uploadShippingSummaryEl.textContent = chosen.length === 0 ? 'Choose where it ships' : `Ships ${shippingPlaces({ shippingZones: chosen })}`;
}
function resetUploadShipping() {
  for (const [id, box] of uploadShippingBoxes) box.checked = id === 'us';
  for (const input of uploadShippingCostInputs.values()) input.value = '';
  for (const input of uploadShippingAdditionalInputs.values()) input.value = '';
  if (uploadUsRegions) { uploadUsRegions.reset(); uploadUsRegions.setVisible(true); }
  uploadShippingDetailsEl.open = false;
  uploadShippingDetailsEl.hidden = false;
  refreshUploadShippingSummary();
}
// The refusal, on the step that holds the choice (null when fine): a physical product ships somewhere.
function uploadShippingProblem() {
  if (uploadDigitalGoodCheckbox.checked) return null;
  for (const id of chosenUploadShippingZones()) {
    const input = uploadShippingCostInputs.get(id);
    // #5282: while the amount boxes are drawn, each ticked place's amount is stated: an explicit 0 is fine, a blank box is not.
    if (input && input.value.trim() === '') {
      uploadShippingDetailsEl.open = true;
      input.focus();
      return `Say what shipping costs to ${SHIPPING_ZONES.find((zone) => zone.id === id)?.label ?? id}. Enter 0 for free shipping.`;
    }
    if (input && Number.isNaN(shippingCostCentsFromInput(input.value))) {
      uploadShippingDetailsEl.open = true;
      input.focus();
      return 'Enter the shipping cost as dollars, like 12.50, or 0 for free shipping.';
    }
    const additionalInput = uploadShippingAdditionalInputs.get(id);
    if (input && additionalInput) {
      const problem = shippingAdditionalProblem(shippingCostCentsFromInput(input.value), shippingAdditionalCentsFromInput(additionalInput.value));
      if (problem) {
        uploadShippingDetailsEl.open = true;
        additionalInput.focus();
        return problem;
      }
    }
  }
  if (uploadUsRegions && chosenUploadShippingZones().includes('us')) {
    const regional = uploadUsRegions.read();
    if (regional.problem) {
      uploadShippingDetailsEl.open = true;
      regional.focus.focus();
      return regional.problem;
    }
  }
  if (chosenUploadShippingZones().length > 0) return null;
  uploadShippingDetailsEl.open = true;
  return 'Choose at least one place this ships to.';
}
// #4732: what a digital good delivers is a required choice that starts empty and is checked on this step: the
// answer becomes the line shoppers read about it, so a first option left in place would publish the wrong one.
function uploadDigitalGoodProblem() {
  if (!uploadDigitalGoodCheckbox.checked || uploadDigitalGoodDisclaimerSelect.value) return null;
  return 'Choose what is delivered.';
}
// N50: reformat to "$123.45" once the seller leaves the field — leave a
// blank or not-yet-valid value alone so the submit-time check below still
// catches it and reports the same error message.
uploadPriceInput.addEventListener('blur', () => {
  // #4685: a fraction of a cent is left as typed, or tapping Create would round it before the refusal below can see it.
  if (hasFractionOfACent(uploadPriceInput.value)) return;
  const dollars = parsePriceInputDollars(uploadPriceInput.value);
  if (Number.isFinite(dollars) && dollars >= 0) {
    uploadPriceInput.value = formatDollarsForPriceInput(dollars);
  }
});
const uploadFileInput = document.getElementById('upload-file-input');
const uploadFileFieldRowEl = document.getElementById('upload-file-field-row');
const uploadHintEl = document.getElementById('upload-hint');
const uploadHintBtn = document.getElementById('upload-hint-btn');
const uploadModeVideoBtn = document.getElementById('upload-mode-video-btn');
const uploadModeFileBtn = document.getElementById('upload-mode-file-btn');
const uploadVideoSectionEl = document.getElementById('upload-video-section');
const uploadVideoCreditsEl = document.getElementById('upload-video-credits');
const uploadVideoInput = document.getElementById('upload-video-input');
const uploadVideoRecordBtn = document.getElementById('upload-video-record-btn');
const uploadVideoChosenEl = document.getElementById('upload-video-chosen');
const uploadRetryVideoBtn = document.getElementById('upload-retry-video-btn');
const uploadPicturesBtn = document.getElementById('upload-pictures-btn'); // #5677
const uploadPicturesInput = document.getElementById('upload-pictures-input');
const uploadPicturesChosenEl = document.getElementById('upload-pictures-chosen');
const uploadStatusEl = document.getElementById('upload-status');
const uploadGenWaitEl = document.getElementById('upload-generation-wait'); // #5269
const uploadGenBarEl = document.getElementById('upload-generation-bar');
const uploadGenElapsedEl = document.getElementById('upload-generation-elapsed');
const uploadCancelBtn = document.getElementById('upload-cancel-btn');
const uploadSubmitBtn = document.getElementById('upload-submit-btn');
// #3703: the leaf's first step, asking which way to add a product.
const uploadStepChooseEl = document.getElementById('upload-step-choose');
const addProductUploadBtn = document.getElementById('add-product-upload-btn');
const addProductSellTooBtn = document.getElementById('add-product-sell-too-btn');
const uploadModalActionsEl = document.getElementById('upload-modal-actions');
const uploadDimensionInputEls = {
  x: document.querySelector('.upload-dimension-input[data-axis="x"]'),
  y: document.querySelector('.upload-dimension-input[data-axis="y"]'),
  z: document.querySelector('.upload-dimension-input[data-axis="z"]'),
};
const uploadDimensionUnitEls = [...document.querySelectorAll('.upload-dimension-unit')];
// #5276: feet units give each dimension two fields, feet and inches (inches take a decimal).
const uploadLengthFields = {};
for (const axis of ['x', 'y', 'z']) {
  uploadLengthFields[axis] = attachLengthField({
    input: uploadDimensionInputEls[axis],
    unitEl: uploadDimensionInputEls[axis].nextElementSibling,
    label: { x: 'Width', y: 'Depth', z: 'Height' }[axis],
    onInput: () => { noteVideoStep('size_typed'); onUploadDimensionEdited(axis); }, // #5398: the seller typed a size
  });
}

// Upload is a two-step wizard sharing one modal shell: 'file' (name + pick
// a .glb) then 'dimensions' (confirm/adjust the measured real-world size
// before the product is actually created). uploadModelUrl/
// uploadOriginalDimensions hold what step 'file' produced, since step
// 'dimensions' needs them and the R2 upload shouldn't happen twice.
let uploadStep = 'file';
let uploadModelUrl = null;
// #540: the seller's own "faux lándlet" 3D array paginates by a cumulative
// model-file-size cap — this is what step 'dimensions' passes through to
// createCatalogTemplate as modelSizeBytes, alongside uploadModelUrl.
let uploadModelSizeBytes = null;
// #3414 (Model tiers 2/7, #3412): the stored mid and far versions of the model
// above, or null when none were made. Passed to createCatalogTemplate beside
// uploadModelUrl, and rescaled with it if the seller changes the size.
let uploadModelMidUrl = null;
let uploadModelFarUrl = null;
// #1162: computed in showUploadDimensionPreview alongside the animation
// detection below, passed through to createCatalogTemplate the same way
// uploadModelSizeBytes already is.
let uploadSkeletonSignature = null;
let uploadOriginalDimensions = null;
let uploadDimensionPreview = null;
// #5027: how the seller stood the product in this wizard (the same quarter turns My products has); null until they turn it. Stored as the product's own
// `metadata.orientation` when it is created, so a builder's first placement and the catalog stand it that way.
let uploadOrientation = null;
let uploadOrientationByHand = false; // #5027 leaf 6: once the seller has used Turn, the first guess never overrides them
let uploadOrientationGuessed = false;
const uploadTurnBtn = document.getElementById('upload-turn-btn');
// #1620 (sub-issue of #1616): within step 'file', the seller picks either
// a .glb/.fbx file (mode 'file', the original flow) or a short video to
// generate one from (mode 'video') -- mutually exclusive input methods
// sharing the same name/price/digital-good fields and the same eventual
// handoff into step 'dimensions'.
let uploadFileMode = 'video'; // #4078: making a model from a video is the first way offered
// #1622 (sub-issue of #1616): which path produced the model currently
// showing in step 'dimensions' -- 'video' only while finishVideoGeneration
// is mid-handoff into handleUploadFileStep, reset to 'file' the moment
// that step is left any other way (resetUploadModalToFileStep). Drives
// uploadRetryVideoBtn's visibility: a seller who generated from video, but
// isn't happy with the result once they can actually see it in the
// dimensions-step preview, gets a one-click way back into video mode
// without losing the name/price they already typed -- the issue's own
// "post-generation review step... decide to retry" ask. A manually picked
// file has no equivalent need (nothing asynchronous or variable-quality
// about it), so this button only ever shows for the video path.
let uploadModelSource = 'file';

// handleUploadFileStep runs a long async chain (optimize -> upload ->
// measure -> showUploadDimensionPreview) before committing to the shared
// state above and advancing uploadStep. uploadCancelBtn stays enabled
// throughout, and reopening the modal force-resets uploadSubmitBtn's
// disabled state — so without a guard, canceling mid-upload (or a fast
// cancel-then-reopen, or reopen-and-resubmit) could let a stale call's
// awaits resolve later and silently resurrect/overwrite a canceled or
// superseded upload's UI state. Same monotonic load-token pattern already
// used for this exact bug shape elsewhere in this file (loadLandletMap,
// commit 80625ff; showAxisPreview, issue #205): bumped both when a new
// handleUploadFileStep call starts and whenever resetUploadModalToFileStep
// runs (cancel or reopen), checked after every await, with a superseded
// call bailing out before touching shared state further.
let uploadFlowToken = 0;

function setUploadStatus(text, isError) {
  uploadStatusEl.textContent = text;
  uploadStatusEl.classList.toggle('error', Boolean(isError));
}

function formatBytes(bytes) {
  // #1571: same GB tier worker/index.js's own copy of this function already
  // got in #1539/#1540 -- without it, a raw pre-optimization upload over 1GB
  // rendered as e.g. "1536.0MB" in the model-upload status line instead of
  // "1.5GB".
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)}KB`;
  return `${bytes}B`;
}

function disposeUploadDimensionPreview() {
  uploadDimensionsPreviewEl.innerHTML = '';
  uploadAnimationsDetectedEl.hidden = true;
  uploadKindDetailsEl.open = false; // #5415
  uploadModelClipCount = null;
  uploadClipNames = [];
  uploadClipPicks = [];
  refreshNoAnimationsNote();
  uploadConversionNoticeCount = 0;
  refreshConversionNotice();
  if (!uploadDimensionPreview) return;
  uploadDimensionPreview.stopWalkTap?.();
  uploadDimensionPreview.walk?.dispose(); // #6073
  uploadDimensionPreview.resizeObserver?.disconnect();
  uploadDimensionPreview.stopPreviewPan?.();
  uploadDimensionPreview.controls.dispose();
  uploadDimensionPreview.renderer.dispose();
  disposeObject(uploadDimensionPreview.previewObject);
  for (const arrow of uploadDimensionPreview.arrows) {
    arrow.line.geometry.dispose();
    arrow.line.material.dispose();
    arrow.cone.geometry.dispose();
    arrow.cone.material.dispose();
  }
  for (const sprite of uploadDimensionPreview.labels) {
    sprite.material.map.dispose();
    sprite.material.dispose();
  }
  uploadDimensionPreview = null;
  uploadOrientation = null;
  uploadOrientationByHand = false;
  uploadOrientationGuessed = false;
}

// #2442: `builders.video_generation_credits` (migrations/0127) was never
// surfaced anywhere in the Upload Model modal -- a seller had no way to
// tell they were out of free generations before actually attempting one
// and hitting VIDEO_GENERATION_NO_CREDITS_MESSAGE's 402. Best-effort: a
// failed fetch (offline, logged out mid-flow) just leaves the line blank
// rather than blocking entry into video mode over it.
async function refreshUploadVideoCredits() {
  uploadVideoCreditsEl.textContent = '';
  try {
    const { videoGenerationCredits } = await fetchMyBuilder();
    // #3585: a refusal states the limit and what lifts it. Credits come only
    // from collecting credit orbs in the world (no timer), so that is the
    // thing to say; the count itself is the server's.
    uploadVideoCreditsEl.textContent =
      `${videoGenerationCredits} free model generation${videoGenerationCredits === 1 ? '' : 's'} remaining`
      + (videoGenerationCredits > 0 ? '' : '. Collect a credit orb in the world to earn one.');
  } catch (err) {
    console.warn('Failed to load the video-generation credit balance:', err);
  }
}

// #4078: the video control is a Record button in the app's own style, not the browser's "Choose file".
// It opens the phone's camera (the input's capture attribute), through the browser's own permission
// prompt; where the device has no camera it reads "Choose a video" and opens a file picker. It reads
// "Record again" once a video is chosen. A refused camera permission is the browser's to explain: the
// input never reports it, so nothing here can say more than the browser does.
let uploadDeviceHasCamera = true;
function refreshUploadVideoRecordLabel() {
  const chosen = uploadVideoInput.files.length > 0;
  uploadVideoRecordBtn.textContent = uploadDeviceHasCamera
    ? (chosen ? 'Record again' : 'Record')
    : (chosen ? 'Choose another video' : 'Choose a video');
  uploadVideoChosenEl.textContent = chosen ? `Video ready: ${uploadVideoInput.files[0].name}` : '';
}
navigator.mediaDevices?.enumerateDevices?.().then((devices) => {
  uploadDeviceHasCamera = devices.some((device) => device.kind === 'videoinput');
  refreshUploadVideoRecordLabel();
}).catch(() => { /* unknown: keep the camera wording */ });
uploadVideoRecordBtn.addEventListener('click', () => uploadVideoInput.click());
uploadVideoInput.addEventListener('change', () => {
  refreshUploadVideoRecordLabel();
  if (cancelVideoViews) cancelVideoViews(); // #5269: the four views were of the old video
  endVideoAttempt(); // #5398: another video is a new attempt (the old one, if it never sent, was left)
  if (uploadVideoInput.files[0]) {
    clearUploadAvatarPicture();
    clearUploadPictures(); // #5677: a video and pictures are one at a time
    beginVideoAttempt();
  }
});

// #5677: pictures instead of a video. Four or more photographs; they lead to the same check of the four views, and nothing is sent
// or used up until the seller confirms it. A video and pictures are one at a time: choosing one clears the other.
let uploadPictureFiles = [];
// #5677 (walked on a phone): once pictures are chosen the step must not keep telling the seller to walk a lap with a video. The title and
// the instruction follow what was chosen, and go back to the video wording when pictures are cleared or a video is chosen.
const uploadVideoTitleEl = document.getElementById('upload-video-title');
const uploadVideoIntroEl = document.getElementById('upload-video-intro');
const VIDEO_TITLE_TEXT = uploadVideoTitleEl.textContent;
const VIDEO_INTRO_TEXT = uploadVideoIntroEl.textContent;
const PICTURES_TITLE_TEXT = 'Make a model from pictures';
const PICTURES_INTRO_TEXT = 'Four or more pictures of the product against a plain background: its front, its left side, its back and its right side. You check which picture is which before anything is used up.';
function refreshUploadMethodWording() {
  const pictures = uploadPictureFiles.length > 0;
  uploadVideoTitleEl.textContent = pictures ? PICTURES_TITLE_TEXT : VIDEO_TITLE_TEXT;
  uploadVideoIntroEl.textContent = pictures ? PICTURES_INTRO_TEXT : VIDEO_INTRO_TEXT;
}
function clearUploadPictures() {
  uploadPictureFiles = [];
  refreshUploadMethodWording();
  uploadPicturesInput.value = '';
  uploadPicturesChosenEl.textContent = '';
  uploadPicturesChosenEl.classList.remove('error');
}
uploadPicturesBtn.addEventListener('click', () => uploadPicturesInput.click());
uploadPicturesInput.addEventListener('change', () => {
  if (cancelVideoViews) cancelVideoViews(); // the four views were of the old choice
  endVideoAttempt();
  const files = Array.from(uploadPicturesInput.files || []);
  if (files.length === 0) { clearUploadPictures(); return; }
  const problem = picturesProblem(files);
  if (problem) {
    uploadPictureFiles = [];
    uploadPicturesInput.value = '';
    uploadPicturesChosenEl.textContent = problem; // stays until the seller chooses again (an error is never faded)
    uploadPicturesChosenEl.classList.add('error');
    return;
  }
  uploadPictureFiles = files;
  clearUploadAvatarPicture();
  uploadVideoInput.value = ''; // a video and pictures are one at a time
  refreshUploadVideoRecordLabel();
  uploadPicturesChosenEl.classList.remove('error');
  uploadPicturesChosenEl.textContent = `${files.length} pictures ready`;
  refreshUploadMethodWording();
  beginVideoAttempt();
});

// #5758: an avatar from one picture. It is a third way to start the same job: one front picture goes to the model step, then the
// finished model is given a skeleton and checked to stand and walk. The cost is said before anything starts (the model's one
// generation and the avatar's two), and a picture, a video and a set of pictures are one at a time.
let uploadAvatarPicture = null;
const uploadAvatarPictureBtn = document.getElementById('upload-avatar-picture-btn');
const uploadAvatarPictureInput = document.getElementById('upload-avatar-picture-input');
const uploadAvatarPictureChosenEl = document.getElementById('upload-avatar-picture-chosen');
function clearUploadAvatarPicture() {
  uploadAvatarPicture = null;
  uploadAvatarPictureInput.value = '';
  uploadAvatarPictureChosenEl.textContent = '';
  refreshUploadDigitalGoodOffer(); // #5865
}
uploadAvatarPictureBtn.addEventListener('click', () => uploadAvatarPictureInput.click());
uploadAvatarPictureInput.addEventListener('change', () => {
  const file = uploadAvatarPictureInput.files?.[0];
  if (!file) { clearUploadAvatarPicture(); return; }
  if (cancelVideoViews) cancelVideoViews();
  endVideoAttempt();
  clearUploadPictures();
  uploadVideoInput.value = '';
  refreshUploadVideoRecordLabel();
  uploadAvatarPicture = file;
  refreshUploadDigitalGoodOffer(); // #5865
  uploadAvatarPictureChosenEl.textContent = 'Picture ready. Making an avatar uses 3 of your generations (the model and its skeleton). A failure on our side gives them back. Choose Generate model to start.';
});

// Switches step 'file' between its two mutually-exclusive input methods.
// #1602's info-tooltip popups (upload-hint, upload-video-hint) are
// siblings of their own field row, not nested inside it, so each one is
// force-collapsed here rather than relying on hiding the row above it to
// also hide the popup -- video mode's own hint lives inside
// uploadVideoSectionEl and so is already covered by that toggle alone.
// #4076: whether the Worker has the video-to-model provider connected; read from the builder profile when
// the modal opens. While it is off the entry point says so (one sentence) and nothing is offered to record.
let videoGenerationAvailable = true;
let videoAvailabilityKnown = false; // until the first look comes back, nothing about video is shown either way
const uploadVideoOffNoteEl = document.getElementById('upload-video-off-note');
async function refreshVideoGenerationAvailability() {
  try {
    const { videoGenerationAvailable: available } = await fetchMyBuilder();
    videoGenerationAvailable = available !== false;
  } catch (err) {
    videoGenerationAvailable = true; // a failed look never blocks the feature: the server still decides
  }
  videoAvailabilityKnown = true;
  if (!videoGenerationAvailable && uploadFileMode === 'video') setUploadFileMode('file');
  else setUploadFileMode(uploadFileMode);
}
function setUploadFileMode(mode) {
  if (mode === 'video' && !videoGenerationAvailable) mode = 'file';
  if (mode !== 'video') endVideoAttempt(); // #5398: choosing a file instead leaves the video attempt
  uploadFileMode = mode;
  uploadVideoOffNoteEl.hidden = videoGenerationAvailable || mode !== 'file';
  uploadFileFieldRowEl.hidden = mode !== 'file';
  uploadHintEl.hidden = true;
  uploadHintBtn.setAttribute('aria-expanded', 'false');
  uploadModeVideoBtn.hidden = mode !== 'file' || !videoGenerationAvailable;
  uploadVideoSectionEl.hidden = mode !== 'video' || !videoAvailabilityKnown;
  uploadSubmitBtn.textContent = mode === 'video' ? 'Generate model' : 'Add product';
  // #2442: refreshed every time video mode is (re-)entered, not just once
  // per modal open -- a generation attempt since the last time this
  // section was shown (success or the 402 no-credits rejection) changes
  // the real balance, and uploadRetryVideoBtn can land back here more than
  // once in the same modal session.
  if (mode === 'video') refreshUploadVideoCredits();
}
uploadModeVideoBtn.addEventListener('click', () => setUploadFileMode('video'));

// #4828 (found by the #4814 desktop walk): a model file dragged onto the page used to make the browser open the file
// and leave the app, taking the open wizard with it. A file dropped while the wizard's model step is open is taken the
// way the file chooser takes one (the same checks run when Continue is pressed); a file dropped anywhere else is
// ignored, never navigated to.
function dragCarriesFiles(event) {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}
document.addEventListener('dragover', (event) => {
  if (dragCarriesFiles(event)) event.preventDefault();
});
document.addEventListener('drop', (event) => {
  if (!dragCarriesFiles(event)) return;
  event.preventDefault();
  if (!uploadModalEl.classList.contains('visible') || uploadStep !== 'file' || uploadSubmitBtn.disabled) return;
  const dropped = event.dataTransfer.files[0];
  if (!dropped) return;
  if (!isUploadableModelName(dropped.name)) {
    setUploadStatus('Only .glb and .fbx files can be uploaded. Choose one of those.', true);
    return;
  }
  if (uploadFileMode !== 'file') setUploadFileMode('file');
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(dropped);
  uploadFileInput.files = dataTransfer.files;
  setUploadStatus('');
});
uploadModeFileBtn.addEventListener('click', () => setUploadFileMode('file'));

// #4828: a model file dragged out of a folder window onto the Add a product dialog is taken like one picked with the
// chooser (same extension rule, same checks later). Without this the browser's own behaviour for a dropped file is to
// navigate the tab to it, leaving the app. A file dropped anywhere else on the page is ignored for the same reason.
const dragHasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
window.addEventListener('dragover', (event) => { if (dragHasFiles(event)) event.preventDefault(); });
window.addEventListener('drop', (event) => { if (dragHasFiles(event)) event.preventDefault(); });
uploadModalEl.addEventListener('drop', (event) => {
  if (!dragHasFiles(event) || uploadStepFileEl.hidden) return;
  const file = event.dataTransfer.files[0];
  if (!file) return;
  if (!/\.(glb|fbx)$/i.test(file.name)) {
    setUploadStatus('Only .glb and .fbx files can be uploaded. Drop one of those.', true);
    return;
  }
  setUploadFileMode('file');
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(file);
  uploadFileInput.files = dataTransfer.files;
  setUploadStatus('');
});

// mode lets a caller land back on step 'file' already in video mode
// (uploadRetryVideoBtn below) rather than always defaulting to the plain
// video first (#4078) -- every other caller (closing/opening the modal) wants the
// default, which is making a model from a video.
function resetUploadModalToFileStep(mode = 'video') {
  uploadFlowToken++; // invalidate any in-flight handleUploadFileStep/startVideoGeneration call
  stopVideoGenPoll();
  if (cancelVideoViews) cancelVideoViews(); // #5269: a views check still open is dropped with the rest of the flow
  uploadStep = 'file';
  uploadModelUrl = null;
  uploadModelSizeBytes = null;
  uploadModelMidUrl = null;
  uploadModelFarUrl = null;
  uploadSkeletonSignature = null;
  uploadOriginalDimensions = null;
  uploadModelSource = 'file';
  uploadAvatarCategoryCheckbox.checked = false;
  uploadAnimationCategoryCheckbox.checked = false;
  refreshUploadPriceHint();
  uploadDimensionsUnlockEl.checked = false; // #5278
  uploadPhotos.clear(); // #5286
  uploadPhotosFromVideoNoteEl.hidden = true; // #5415
  syncUploadUnlockAvailability();
  disposeUploadDimensionPreview();
  uploadModalTitleEl.textContent = 'Create or upload a model'; // #4078
  uploadStepChooseEl.hidden = true;
  uploadModalActionsEl.hidden = false;
  putProductDetailsHome(); // #5414
  uploadStepFileEl.hidden = false;
  uploadStepDimensionsEl.hidden = true;
  setUploadFileMode(mode);
}
// #1622: "Not quite right? Generate from a different video" -- visible
// only once a video-generated model is actually showing in the dimensions
// preview (toggled in handleUploadFileStep below). Keeps whatever
// name/price/digital-good state the seller already entered, unlike
// closing and reopening the whole modal.
uploadRetryVideoBtn.addEventListener('click', () => resetUploadModalToFileStep('video'));

// #3703: the Sell sheet (My products) is not what this leaf is opened from any more; it is only
// put back on close when it was open underneath when the leaf opened.
let uploadOpenedOverSeller = false;

function openUploadModal() {
  closeCatalogPicker();
  uploadNameInput.value = '';
  uploadProductText.reset();
  uploadPriceInput.value = '';
  uploadTwoPrices.reset(); // #5812
  refreshUploadPriceReceives(); // an emptied field says nothing
  forgetPayoutsToChargeAnswer();
  void uploadPayoutsNote.refresh();
  uploadDigitalGoodCheckbox.checked = false;
  refreshUploadPriceHint();
  uploadDigitalGoodDisclaimerLabel.hidden = true;
  uploadDigitalGoodDisclaimerSelect.value = ''; // #4732: no pre-chosen answer; the choice is made on this step
  resetUploadShipping();
  uploadFileInput.value = '';
  uploadVideoInput.value = '';
  clearUploadPictures(); // #5677
  clearUploadAvatarPicture(); // #5758
  refreshUploadVideoRecordLabel();
  setUploadStatus('');
  uploadSubmitBtn.disabled = false;
  uploadOpenedOverSeller = sellerModalEl.classList.contains('visible');
  resetUploadModalToFileStep();
  refreshVideoGenerationAvailability();
  uploadModalEl.classList.add('visible');
  openModalA11y(uploadModalEl, closeUploadModal);
}

// The Add a product leaf: the question first, then the upload steps (or Sell this too).
function openAddProductLeaf() {
  openUploadModal();
  uploadModalTitleEl.textContent = 'Add a product';
  uploadStepFileEl.hidden = true;
  uploadStepDimensionsEl.hidden = true;
  uploadModalActionsEl.hidden = true;
  uploadStepChooseEl.hidden = false;
  addProductUploadBtn.focus();
}
document.addEventListener('higglehaven:add-product', openAddProductLeaf);
addProductUploadBtn.addEventListener('click', () => resetUploadModalToFileStep());
addProductSellTooBtn.addEventListener('click', () => {
  closeUploadModal();
  document.dispatchEvent(new Event('higglehaven:sell-this-too'));
});

function closeUploadModal() {
  endVideoAttempt(); // #5398: a window closed before the job was sent is a step of its own
  uploadModalEl.classList.remove('visible');
  resetUploadModalToFileStep();
  closeModalA11y(uploadModalEl);
  // #2515: this modal can open stacked on top of the still-visible Seller modal; closeModalA11y
  // above only clears activeModalEl, so that sheet needs its focus trap re-armed (the bug class
  // #1679 fixed for the Friends-map/DM pair). #3703: only when it was open underneath.
  if (uploadOpenedOverSeller) {
    sellerModalEl.classList.add('visible');
    openModalA11y(sellerModalEl, closeSellerModal);
  }
  uploadOpenedOverSeller = false;
}

uploadCancelBtn.addEventListener('click', closeUploadModal);

// Measures a freshly-uploaded model's own real-world size by loading it
// through the exact same path every placed instance uses (loadModelInstance
// — including the Y-up -> Z-up correction), rather than trusting whatever
// the source tool claims. The measured container is never added to the
// scene, just disposed once its bounding box is read.
async function measureModelDimensions(modelUrl) {
  const container = await loadModelInstance(modelUrl);
  const box = new THREE.Box3().setFromObject(container);
  const size = box.getSize(new THREE.Vector3());
  disposeObject(container);
  return { width: size.x, depth: size.y, height: size.z };
}

function setUploadDimensionInputs(dimensionsMeters) {
  for (const axis of AXIS_LIST) {
    const key = AXIS_DIMENSION_KEY[axis];
    uploadLengthFields[axis].setMeters(dimensionsMeters[key]);
  }
}

function currentUploadDimensionsMeters() {
  const dims = {};
  for (const axis of AXIS_LIST) {
    const key = AXIS_DIMENSION_KEY[axis];
    dims[key] = uploadLengthFields[axis].getMeters();
  }
  return dims;
}

function refreshUploadDimensionUnits() {
  const suffix = unitSuffix();
  for (const el of uploadDimensionUnitEls) el.textContent = suffix;
  for (const axis of AXIS_LIST) uploadLengthFields[axis].refresh();
}

// #5278: "Set each side separately". Not for an avatar or an animation (a rig is not stretched). Unticking it brings the other two
// sides back to the model's own shape from the width as it stands.
function syncUploadUnlockAvailability() {
  const rig = uploadAvatarCategoryCheckbox.checked || uploadAnimationCategoryCheckbox.checked;
  if (rig) uploadDimensionsUnlockEl.checked = false;
  uploadDimensionsUnlockEl.disabled = rig;
}
uploadAvatarCategoryCheckbox.addEventListener('change', syncUploadUnlockAvailability);
uploadAnimationCategoryCheckbox.addEventListener('change', syncUploadUnlockAvailability);
uploadDimensionsUnlockEl.addEventListener('change', () => {
  if (uploadDimensionsUnlockEl.checked) noteVideoStep('sides_set_apart'); // #5398
  if (!uploadDimensionsUnlockEl.checked && uploadOriginalDimensions) onUploadDimensionEdited('x');
  else updateUploadDimensionLabels();
});

// Editing any one dimension field rescales the OTHER TWO in lockstep to
// hold the model's original proportions — always computed fresh off the
// originally-measured dimensions (never off whatever's currently
// displayed), so repeated edits can't compound rounding error.
function onUploadDimensionEdited(axis) {
  if (!uploadOriginalDimensions) return;
  if (uploadDimensionsUnlockEl.checked) { updateUploadDimensionLabels(); return; } // #5278: each side is the seller's own
  const key = AXIS_DIMENSION_KEY[axis];
  const editedMeters = uploadLengthFields[axis].getMeters();
  if (!Number.isFinite(editedMeters) || editedMeters <= 0) return;
  const scaleFactor = editedMeters / uploadOriginalDimensions[key];
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) return;
  for (const otherAxis of AXIS_LIST) {
    if (otherAxis === axis) continue;
    const otherKey = AXIS_DIMENSION_KEY[otherAxis];
    uploadLengthFields[otherAxis].setMeters(uploadOriginalDimensions[otherKey] * scaleFactor);
  }
  updateUploadDimensionLabels();
}

// A wider rounded-rect badge sized for a numeric string like "1.24m",
// unlike makeAxisLabelSprite's single-letter circular badge. Exposes
// userData.setText so the same sprite can be redrawn in place as the
// seller edits a dimension field.
function makeDimensionLabelSprite(text, colorHex) {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  const draw = (label) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = `#${colorHex.toString(16).padStart(6, '0')}`;
    ctx.beginPath();
    ctx.roundRect(2, 12, canvas.width - 4, canvas.height - 24, 16);
    ctx.fill();
    ctx.fillStyle = '#16240a';
    ctx.font = 'bold 28px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, canvas.width / 2, canvas.height / 2);
    texture.needsUpdate = true;
  };
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false }));
  sprite.renderOrder = 1;
  draw(text);
  sprite.userData.setText = draw;
  return sprite;
}

// Shows the freshly-uploaded (not-yet-created) model with its X/Y/Z
// dimensions labeled, mirroring the Seller modal's extensibility axis
// preview (showAxisPreview) but for a model that has no catalog template
// yet, so it's loaded directly via loadModelInstance rather than
// createMeshForInstance. The arrows/geometry are sized once to the
// original measured bounding box and never rescaled afterward — since
// dimension edits are always proportion-preserving (a uniform scale),
// every possible edit renders identically, so only the label text needs
// to change as the seller types (see updateUploadDimensionLabels).
// #3251: `revealStep` shows the Confirm Dimensions step. It is called only
// once the model has loaded, immediately before the canvas is measured and
// the renderer created: that step is `hidden` (display: none) until now, so
// measuring earlier gave a 0x0 rect and a 0-sized WebGL buffer, which is the
// empty grey box the owner saw above the size fields.
async function showUploadDimensionPreview(modelUrl, revealStep) {
  const myFlowToken = uploadFlowToken;
  disposeUploadDimensionPreview();

  const canvas = document.createElement('canvas');
  canvas.className = 'seller-preview-canvas';
  uploadDimensionsPreviewEl.appendChild(canvas);

  const scene = new THREE.Scene();
  const ambientLight = new THREE.AmbientLight(0xffffff, 0.9);
  scene.add(ambientLight);
  const sun = new THREE.DirectionalLight(0xffffff, 0.8);
  sun.position.set(2, -3, 4);
  scene.add(sun);

  // #1465: lets an e2e test simulate a slow load deterministically, same
  // reasoning as window.__testAvatarLoadDelayMs (#982) — modelUrl is
  // already cached by the time this runs (handleUploadFileStep's own
  // "Measuring model…" step already fully loaded it via this same
  // loadModelInstance pipeline), so there's no real network request left
  // here to delay via page.route(), and #982's own comment on that hook
  // found route-interception delays unreliable for this anyway. Always
  // undefined outside of that one test.
  if (window.__testUploadPreviewLoadDelayMs) {
    await new Promise((resolve) => setTimeout(resolve, window.__testUploadPreviewLoadDelayMs));
  }
  const previewObject = await loadModelInstance(modelUrl);
  if (myFlowToken !== uploadFlowToken) {
    // A newer/canceled flow owns things now — this one's just-built object
    // was never added to any scene disposeUploadDimensionPreview knows
    // about, so without this it leaks the exact same way #1426/#1427 did
    // for their own superseded in-flight loads (see showAxisPreview).
    disposeObject(previewObject);
    // Exposed purely so an e2e test can confirm the dispose above actually
    // ran, same reasoning as window.__supersededAvatarDisposals (#1426) and
    // window.__sellerShowcaseDisposedMeshCount (#1427/#1432).
    window.__supersededUploadPreviewDisposals = (window.__supersededUploadPreviewDisposals ?? 0) + 1;
    return;
  }
  // #5027: the model, its axis arrows and their labels turn together, so the labels keep naming the model's own axes.
  const turnGroup = new THREE.Group();
  scene.add(turnGroup);
  turnGroup.add(previewObject);

  // #1162: awaited (unlike the animation detection just below, which is
  // fire-and-forget since it only drives a hint label) because
  // uploadSkeletonSignature needs to be settled before the user can reach
  // handleUploadDimensionsStep's createCatalogTemplate call — loadModelGltf
  // caches by URL, so this doesn't re-fetch anything loadModelInstance
  // above didn't already fetch.
  uploadSkeletonSignature = await computeSkeletonSignature(modelUrl);
  if (myFlowToken !== uploadFlowToken) return; // superseded while computing — a newer/canceled flow owns things now

  // #682: surfaces which (if any) of the idle/walk/fly avatar-rig clips
  // this upload carries, per docs/SPEC.md's own "Avatar rig/animation
  // clip convention" — checked for every upload, not just avatar-category
  // ones (category isn't chosen until after this step, per #680/#681's
  // own findings). Stays hidden for the overwhelmingly common case (an
  // ordinary product with no animations at all, e.g. a chair or a brick)
  // rather than telling every seller their table doesn't have a "fly"
  // clip; only speaks up when there's something to actually flag: real
  // clips present, so either confirming the ones that matched or naming
  // the gap for a model that clearly tried to animate but used different
  // clip names, rather than a seller silently discovering that gap only
  // once it's equipped in-world.
  loadModelAnimations(modelUrl).then((animations) => {
    if (myFlowToken !== uploadFlowToken) return;
    uploadModelClipCount = animations.length;
    uploadClipNames = animations.map((clip) => clip.name);
    uploadClipPicks = defaultClipPicks(uploadClipNames);
    refreshNoAnimationsNote();
    // #6073: a model that carries an idle or walk clip stands, and walks on a tap, through the world's own clip code.
    if (uploadDimensionPreview && animations.length > 0 && previewObject.userData?.model) {
      uploadDimensionPreview.walk = createWalkPreview({
        model: previewObject.userData.model,
        animations,
        clipRoles: clipRolesFromPicks(uploadClipNames, uploadClipPicks),
        render: uploadDimensionPreview.render,
      });
      window.__uploadWalkPreviewState = () => uploadDimensionPreview?.walk?.state() ?? 'none'; // read-only, for e2e and live looks (#6073)
      uploadDimensionPreview.stopWalkTap = onPreviewTap(canvas, () => uploadDimensionPreview?.walk?.toggle());
    }
    if (animations.length === 0) return;
    // #2744: the wording (and the names of the clips actually found) lives in
    // avatarClipNames.js so it is unit-tested without three.js.
    uploadAnimationsDetectedEl.textContent = describeAvatarClips(animations.map((clip) => clip.name));
    uploadAnimationsDetectedEl.hidden = false;
    uploadKindDetailsEl.open = true; // #5415: a model that carries motion is asked about it; a plain one is not
  }).catch(() => {});

  const box = new THREE.Box3().setFromObject(previewObject);
  const size = box.getSize(new THREE.Vector3());
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(sphere.radius, 0.05);

  revealStep();
  const rect = canvas.getBoundingClientRect();
  const camera = new THREE.PerspectiveCamera(45, rect.width / Math.max(rect.height, 1), 0.01, 100);
  camera.up.set(0, 0, 1);
  const dist = radius * 2.6;
  camera.position.set(dist * 0.75, -dist * 0.95, dist * 0.65);
  camera.lookAt(0, 0, 0);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  mountProductEnvironmentForModel(scene, renderer, previewObject, { ambient: ambientLight }); // #5767: metal reflects the sky; only a product with metal pays for it
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(rect.width, rect.height, false);

  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 0, 0);
  controls.enableDamping = false;
  controls.minDistance = dist * 0.35;
  controls.maxDistance = dist * 3;
  const render = () => renderer.render(scene, camera);
  controls.addEventListener('change', render);
  const stopPreviewPan = enablePreviewPanAndZoom(controls, camera, canvas, radius, render); // #5785: slide and zoom toward the fingers
  // #3251: keep the buffer and aspect in step with the canvas's real size, so
  // a layout change after the step opens (rotating the phone, the on-screen
  // keyboard resizing the modal) never leaves it stretched or blank.
  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      const { width, height } = canvas.getBoundingClientRect();
      if (width < 1 || height < 1) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      render();
    });
    resizeObserver.observe(canvas);
  }

  const axisDims = { x: size.x, y: size.y, z: size.z };
  const dirs = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
  const arrows = [];
  const labels = [];
  for (const axis of AXIS_LIST) {
    const length = axisDims[axis] / 2 + radius * 0.35;
    const color = AXIS_ARROW_COLORS[axis];
    const arrow = new THREE.ArrowHelper(dirs[axis], new THREE.Vector3(0, 0, 0), length, color, length * 0.3, length * 0.18);
    turnGroup.add(arrow);
    arrows.push(arrow);
    const label = makeDimensionLabelSprite('', color);
    label.position.copy(dirs[axis]).multiplyScalar(length * 1.25);
    const labelScale = radius * 0.5;
    label.scale.set(labelScale, labelScale * 0.4, labelScale);
    turnGroup.add(label);
    labels.push(label);
  }

  uploadDimensionPreview = { renderer, scene, camera, controls, previewObject, turnGroup, arrows, labels, render, resizeObserver, stopPreviewPan };
  applyFrontOrientation(); // #5867: an avatar made from a picture is shown the way it will walk
  updateUploadDimensionLabels();
}

// #5027 leaf 6: ticking Avatar or Animation on a model that lies down stands it up on the preview (a guess, shown at once, that Turn
// can undo or refine); unticking takes back a guess the seller never touched. Nothing is said: the preview shows what happened.
function applyStandUpGuess() {
  if (!uploadDimensionPreview || uploadOrientationByHand) return;
  const guess = standUpGuess(uploadOriginalDimensions, { avatar: uploadAvatarCategoryCheckbox.checked, animation: uploadAnimationCategoryCheckbox.checked });
  if (guess) {
    uploadOrientation = guess;
    uploadOrientationGuessed = true;
  } else if (uploadOrientationGuessed) {
    uploadOrientation = null;
    uploadOrientationGuessed = false;
  }
  uploadDimensionPreview.turnGroup.rotation.set(uploadOrientation?.rotationX ?? 0, uploadOrientation?.rotationZ ?? 0, 0); // #5867: its turn about the vertical stays
  uploadDimensionPreview.render();
}
uploadAvatarCategoryCheckbox.addEventListener('change', applyStandUpGuess);
uploadAnimationCategoryCheckbox.addEventListener('change', applyStandUpGuess);

// #5867 item 2: an avatar made from a picture is stood the way it walks: the server read which way the rig faces (worker/lib/avatar-facing.js)
// and the preview shows it at once, so the seller never has to find Turn. It is a first guess like the stand-up one: a seller who has already
// turned the model by hand keeps their own, and Turn still takes over from it.
// Test hook (#5867): what the wizard would store as the product's orientation, and the turn the preview shows.
window.__testUploadOrientation = () => ({ orientation: uploadOrientation, previewTurnY: uploadDimensionPreview?.turnGroup.rotation.y ?? null });
let avatarFrontPending = null; // the rig's front turn, kept until the preview exists to show it (the preview is built after the file is read)
function applyFrontOrientation(orientation) {
  if (orientation !== undefined) avatarFrontPending = orientation || null;
  if (!avatarFrontPending || uploadOrientationByHand || !uploadDimensionPreview) return;
  const next = saveableOrientation(avatarFrontPending);
  if (next.rotationX === 0 && next.rotationY === 0 && next.rotationZ === 0) return;
  uploadOrientation = next;
  uploadOrientationGuessed = true;
  uploadDimensionPreview.turnGroup.rotation.set(next.rotationX, next.rotationZ, 0); // the preview is Y-up: the app's turn about the vertical (z) is a turn about y here
  uploadDimensionPreview.render();
}

// #5027: a quarter turn about the left-right axis each tap (four come back to upright), shown on the preview at once.
uploadTurnBtn.addEventListener('click', () => {
  if (!uploadDimensionPreview) return;
  noteVideoStep('turned_with_rings'); // #5398: the wizard's turn (the fixed step list has one name for turning a product by hand)
  uploadOrientationByHand = true; // the seller has taken over: a later guess leaves it alone
  uploadOrientationGuessed = false;
  uploadOrientation = nextOrientation({ orientation: uploadOrientation });
  uploadDimensionPreview.turnGroup.rotation.set(uploadOrientation.rotationX, uploadOrientation.rotationZ, 0); // #5867
  uploadDimensionPreview.render();
});

function updateUploadDimensionLabels() {
  if (!uploadDimensionPreview) return;
  const dims = currentUploadDimensionsMeters();
  const axisLabelDims = { x: dims.width, y: dims.depth, z: dims.height };
  AXIS_LIST.forEach((axis, i) => {
    uploadDimensionPreview.labels[i].userData.setText(formatSize(axisLabelDims[axis]));
  });
  uploadDimensionPreview.render();
}

// #3249: the duplicate-name warning is a soft confirm shown next to the submit
// button, not window.confirm() -- a browser that suppresses native dialogs
// answers one with "no" at once, which made Add product do nothing with no
// message. Submit is disabled while the question is up so a second tap can't
// stack a second one.
async function confirmDuplicateProductName(name) {
  if (!hasDuplicateProductName(name, null)) return true;
  const host = document.getElementById('upload-modal-actions') || uploadSubmitBtn.parentElement;
  uploadSubmitBtn.disabled = true;
  try {
    return await inlineConfirm(host, `You already have a product named "${name}". Continue anyway?`, { yesLabel: 'Continue anyway' });
  } finally {
    uploadSubmitBtn.disabled = false;
  }
}

// #1601: price is required at upload time -- a free digital good is entered
// as an explicit 0, not left blank. priceCents can still end up null later
// via the separate "Edit price" panel (docs/API.md's "Seller-side: setting a
// price"), which keeps its own null-means-unset convention; this is just the
// one-time creation step. #3252: checked on the step that has the price
// field (file/video), so the error appears where the seller can act on it;
// the dimensions step re-runs it as a backstop. Returns cents, or null after
// reporting the problem.
function validateUploadPrice() {
  const priceInput = uploadPriceInput.value.trim();
  if (!priceInput) {
    setUploadStatus('Enter a price — use 0 for a free product.', true);
    uploadPriceInput.focus();
    return null;
  }
  const dollars = parsePriceInputDollars(priceInput);
  if (!Number.isFinite(dollars) || dollars < 0) {
    setUploadStatus('Price must be a non-negative number.', true);
    uploadPriceInput.focus();
    return null;
  }
  if (hasFractionOfACent(priceInput)) {
    setUploadStatus(FRACTION_OF_A_CENT_MESSAGE, true);
    uploadPriceInput.focus();
    return null;
  }
  if (Math.round(dollars * 100) > MAX_MONEY_CENTS) {
    setUploadStatus(`Price must be ${formatPriceCents(MAX_MONEY_CENTS)} or less.`, true);
    uploadPriceInput.focus();
    return null;
  }
  const twoPriceProblem = uploadTwoPrices.problem(); // #5812: a price in the world from 1 to 31 cents has no bank price
  if (twoPriceProblem) {
    setUploadStatus(twoPriceProblem, true);
    uploadPriceInput.focus();
    return null;
  }
  return Math.round(dollars * 100);
}

async function handleUploadFileStep(options) {
  // #5414: a model made from a video arrives here without the product's own details having been asked for (making the model needs only the
  // video); they are asked for when the product is made (handleUploadDimensionsStep). A file the seller picks is asked for them here, as before.
  const fromVideo = options?.fromVideo === true;
  if (!fromVideo) uploadModelSource = 'file';
  if (!options?.personHeight) avatarFrontPending = null; // #5867: the front read from an avatar made from a picture belongs to that avatar only
  const name = uploadNameInput.value.trim();
  if (!fromVideo) {
    if (!name) {
      setUploadStatus('Name is required.', true);
      return;
    }
    if (validateUploadPrice() === null) return;
    const textProblem = uploadProductTextProblem();
    if (textProblem) { setUploadStatus(textProblem, true); return; }
    const shippingProblem = uploadShippingProblem() ?? uploadDigitalGoodProblem();
    if (shippingProblem) {
      setUploadStatus(shippingProblem, true);
      return;
    }
  }
  const file = uploadFileInput.files[0];
  if (!file) {
    setUploadStatus('Choose a .glb or .fbx file first.', true);
    return;
  }
  // #4345: refused here, before anything is converted or uploaded. The size is checked later, once the browser has
  // reduced the model (a large file can come out well under the limit).
  if (!isUploadableModelName(file.name)) {
    setUploadStatus('Only .glb and .fbx files can be uploaded. Choose one of those.', true);
    return;
  }
  if (!fromVideo && !(await confirmDuplicateProductName(name))) return;

  const myFlowToken = ++uploadFlowToken;
  uploadSubmitBtn.disabled = true;
  try {
    let uploadable = file;
    // #1166: an .fbx pick is converted to .glb right here, before anything
    // else in this function ever sees it -- optimizeModelFile below (and
    // the server) only ever deal with .glb, matching #1166's own direction
    // that storage format stays exactly as it is today. Unlike
    // optimization just below, a conversion failure has no original .glb
    // to fall back to, so it aborts this upload attempt outright with a
    // clear error pointing back at the manual Blender path, rather than
    // silently uploading something broken (or the raw .fbx).
    let skippedTextureCount = 0;
    if (/\.fbx$/i.test(file.name)) {
      setUploadStatus('Converting from FBX…');
      try {
        // #2977: this progress callback (and the optimize one below) can
        // keep firing after Cancel bumps uploadFlowToken, since Cancel only
        // invalidates the flow -- it doesn't abort convertFbxToGlb's own
        // still-running work. Guarded the same way every other shared-UI
        // write in this function already is.
        const glbBlob = await convertFbxToGlb(file, (status) => {
          if (myFlowToken === uploadFlowToken) setUploadStatus(status);
        }, {
          onTexturesSkipped: (count) => {
            skippedTextureCount = count;
          },
        });
        if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while converting
        uploadable = new File([glbBlob], file.name.replace(/\.fbx$/i, '.glb'), { type: 'model/gltf-binary' });
      } catch (err) {
        if (myFlowToken !== uploadFlowToken) return; // canceled/superseded — don't report a stale conversion failure
        console.warn('Client-side FBX conversion failed:', err);
        // #3300: the technical reason stays in the console; the seller gets
        // what to do next.
        setUploadStatus(
          'Couldn\'t convert this .fbx file. ' +
            'Try exporting it to .glb in Blender first and uploading that instead.',
          true,
        );
        return;
      }
    }
    try {
      const optimized = await optimizeModelFile(uploadable, (status) => {
        if (myFlowToken === uploadFlowToken) setUploadStatus(status);
      });
      if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while optimizing
      uploadable = new File([optimized.blob], uploadable.name, { type: 'model/gltf-binary' });
      const trianglePct = optimized.trianglesBefore > 0 ? Math.round((optimized.trianglesAfter / optimized.trianglesBefore) * 100) : 100;
      setUploadStatus(
        `Reduced ${optimized.trianglesBefore.toLocaleString()} -> ${optimized.trianglesAfter.toLocaleString()} triangles ` +
          `(${trianglePct}%), ${formatBytes(optimized.bytesBefore)} -> ${formatBytes(optimized.bytesAfter)}. Uploading…`,
      );
    } catch (err) {
      if (myFlowToken !== uploadFlowToken) return; // canceled/superseded — don't report a stale optimize failure
      // Optimization is a nice-to-have, not a requirement — if it fails
      // for any reason (an unusual mesh the simplifier chokes on, etc.)
      // fall back to uploading the original file rather than blocking
      // the whole thing on it.
      console.warn('Client-side model optimization failed, uploading original file:', err);
      setUploadStatus('Couldn\'t auto-reduce the model — uploading as-is…');
    }
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded — abandon before uploading anything
    if (uploadable.size > MAX_MODEL_BYTES) {
      setUploadStatus(modelTooLargeMessage(formatBytes(uploadable.size), formatBytes(MAX_MODEL_BYTES)), true);
      return;
    }
    const { modelUrl, sizeBytes } = await uploadModelFile(uploadable);
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while uploading

    // #3414: the mid and far versions, stored beside the full model. Best
    // effort and folded into the same wait: it never fails the upload, and a
    // product with none simply draws its full model at every distance.
    const tiers = await createAndUploadModelTiers(uploadable, sizeBytes, {
      onProgress: (status) => {
        if (myFlowToken === uploadFlowToken) setUploadStatus(status);
      },
      shouldContinue: () => myFlowToken === uploadFlowToken,
    });
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while preparing the tiers

    setUploadStatus('Measuring model…');
    const dimensions = await measureModelDimensions(modelUrl);
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while measuring
    uploadModelUrl = modelUrl;
    uploadModelSizeBytes = sizeBytes;
    uploadModelMidUrl = tiers.modelMidUrl;
    uploadModelFarUrl = tiers.modelFarUrl;
    uploadOriginalDimensions = dimensions;
    // #5867: an avatar made from a picture is offered at a person's height; uploadOriginalDimensions stays what was measured, so the ordinary
    // size-change path rescales the file to the number the seller confirms.
    setUploadDimensionInputs(options?.personHeight === true ? scaledToPersonHeight(dimensions) : dimensions);
    refreshUploadDimensionUnits();

    setUploadStatus('Loading preview…');
    // #3251: the step is revealed from inside, right before the canvas is
    // measured, rather than after (see showUploadDimensionPreview).
    await showUploadDimensionPreview(modelUrl, () => {
      uploadStep = 'dimensions';
      noteVideoStep('sizes_reached'); // #5398
      uploadModalTitleEl.textContent = 'Confirm dimensions';
      uploadStepFileEl.hidden = true;
      uploadStepDimensionsEl.hidden = false;
      uploadSubmitBtn.textContent = 'Create product';
      uploadRetryVideoBtn.hidden = uploadModelSource !== 'video';
      // Set here, not earlier: showUploadDimensionPreview resets the notice first.
      uploadConversionNoticeCount = skippedTextureCount;
      refreshConversionNotice();
    });
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while loading the preview
    setUploadStatus('');
  } catch (err) {
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded — don't report this call's own error over a newer flow's state
    console.error('Custom product upload failed:', err);
    // #2440: previously a generic "Something went wrong."
    setUploadStatus(shownErrorMessage(err, "Couldn't load a preview of that model. Try again in a moment."), true);
  } finally {
    if (myFlowToken === uploadFlowToken) uploadSubmitBtn.disabled = false;
  }
}

// #1620 (sub-issue of #1616): the video-to-3D counterpart to
// handleUploadFileStep above. Extracts a few frames from the seller's
// video, kicks off an async generation job (worker/index.js's
// handleVideoGenerationJobCreate, #1619), polls it to completion, then
// hands the resulting model off into handleUploadFileStep's own existing
// optimize -> upload -> measure -> preview chain unmodified -- confirmed
// in #1621 that a generated mesh needs no special-casing there.
const VIDEO_GEN_POLL_INTERVAL_MS = 3000;
// Matches the client-cadence budget worker/index.js's own
// VIDEO_GENERATION_STATUS_RATE_LIMIT_MAX (120) was sized around -- the
// same "every 3s for up to 5 minutes" shape pollDiditVerificationStatus
// elsewhere in main.js already uses for its own identically-reasoned
// polling budget.
const VIDEO_GEN_POLL_DEADLINE_MS = 5 * 60 * 1000;

let videoGenPollTimer = null;

// #5269 leaf 1: the elapsed time counts from the job's own created_at (so it is right after a reload), a second at a time, in an
// element outside the live region; the stage text goes to the live region only when the stage changes.
let genWaitTimer = null;
let genWaitStartMs = null;
let genWaitProgress = null;
let genWaitStage = null;

// #5415: the progress is what the seller is looking at while a model is made, so it is brought into view (the form stayed scrolled
// where Make my model was, and the stage words and the time were below the phone's screen for about 90 seconds).
function bringGenerationIntoView(el) {
  try {
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    el.scrollIntoView?.({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
  } catch { /* scrolling is a convenience */ }
}

function showGenerationElapsed() {
  uploadGenElapsedEl.textContent = formatElapsed(Date.now() - genWaitStartMs);
}

function stopGenerationWait() {
  if (genWaitTimer !== null) clearInterval(genWaitTimer);
  genWaitTimer = null;
  genWaitStartMs = null;
  genWaitProgress = null;
  genWaitStage = null;
  uploadGenWaitEl.hidden = true;
  uploadGenBarEl.hidden = true;
}

// Called with each status the server returns while the job is in flight.
function updateGenerationWait({ createdAt, stage, progress }) {
  if (genWaitStartMs === null) {
    const parsed = Date.parse(createdAt);
    genWaitStartMs = Number.isFinite(parsed) ? parsed : Date.now();
    uploadGenWaitEl.hidden = false;
    showGenerationElapsed();
    bringGenerationIntoView(uploadGenWaitEl);
    genWaitTimer = setInterval(showGenerationElapsed, 1000);
  }
  if (stage && stage !== genWaitStage) {
    genWaitStage = stage;
    setUploadStatus(stageText(stage));
  }
  genWaitProgress = nextProgress(genWaitProgress, progress);
  uploadGenBarEl.hidden = genWaitProgress === null;
  if (genWaitProgress !== null) uploadGenBarEl.value = genWaitProgress;
}

function stopVideoGenPoll() {
  stopGenerationWait();
  if (videoGenPollTimer !== null) {
    clearTimeout(videoGenPollTimer);
    videoGenPollTimer = null;
  }
}

// #5269 leaf 5 (the owner's models came out wrong: four stills at fixed moments were sent as front, left, back and right without
// anyone looking at them, so a seller who did two laps, paused, or started on a corner handed the provider four mislabelled views).
// Before a credit is spent the seller now sees the four views, labelled, each with a slider to pick a better moment in their video; the
// default moments are the same four as before, so one steady lap needs no adjusting. A video too short, or views that are the same
// picture, are refused here with what to do (src/catalog/videoViews.js). No provider evaluated by #1617 accepts raw video directly, and
// Cloudflare Workers cannot decode one, so the stills are drawn here in the browser before anything is sent.
let cancelVideoViews = null;

function seekVideo(video, seconds) {
  return new Promise((resolve, reject) => {
    video.onseeked = () => resolve();
    video.onerror = () => reject(new Error('Couldn\'t read this video file.'));
    video.currentTime = seconds;
  });
}

// Resolves with the four frames (JPEG blobs, in the order of VIDEO_VIEWS), or null when the seller goes back or the flow is dropped.
async function confirmVideoViews(videoFile, myFlowToken) {
  if (cancelVideoViews) cancelVideoViews();
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  const url = URL.createObjectURL(videoFile);
  let panel = null;
  const cleanup = () => {
    cancelVideoViews = null;
    panel?.remove();
    video.removeAttribute('src');
    URL.revokeObjectURL(url);
  };
  try {
    video.src = url;
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () => reject(new Error('Couldn\'t read this video file.'));
    });
    if (!Number.isFinite(video.duration) || video.duration <= 0) {
      throw new Error("Couldn't determine this video's length.");
    }
    if (myFlowToken !== uploadFlowToken) { cleanup(); return null; }
    const duration = video.duration;
    const defaults = defaultViewTimes(duration);
    const width = video.videoWidth || 320;
    const height = video.videoHeight || 240;
    const THUMB_W = 120;
    const thumbH = Math.max(1, Math.round((THUMB_W * height) / width));
    const grey = document.createElement('canvas'); // a small colour copy of each view, to tell whether two views look alike (#5413: colour, 32 x 32)
    grey.width = VIEW_THUMB_SIDE;
    grey.height = VIEW_THUMB_SIDE;
    const greyCtx = grey.getContext('2d', { willReadFrequently: true });

    panel = document.createElement('div');
    panel.id = 'upload-video-views';
    const heading = document.createElement('div');
    heading.className = 'upload-video-views-title';
    heading.textContent = 'Check the four views';
    const intro = document.createElement('p');
    intro.className = 'upload-video-views-intro';
    intro.textContent = 'Each picture is one side of the product. Drag a slider to pick a better moment in your video. Nothing is used up until you choose Make my model.';
    const grid = document.createElement('div');
    grid.className = 'upload-video-views-grid';
    const note = document.createElement('p');
    note.id = 'upload-video-views-note';
    note.setAttribute('role', 'status');
    const useBtn = document.createElement('button');
    useBtn.type = 'button';
    useBtn.id = 'upload-video-views-use';
    useBtn.textContent = 'Make my model from these views';
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.id = 'upload-video-views-back';
    backBtn.className = 'auth-link-btn';
    backBtn.textContent = 'Choose another video';

    const slots = VIDEO_VIEWS.map((view, i) => {
      const figure = document.createElement('figure');
      figure.className = 'upload-video-view';
      figure.dataset.view = view.field;
      const canvas = document.createElement('canvas');
      canvas.width = THUMB_W;
      canvas.height = thumbH;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `${view.label} view of your product`);
      const caption = document.createElement('figcaption');
      const name = document.createElement('strong');
      name.textContent = view.label;
      const hint = document.createElement('span');
      hint.className = 'upload-video-view-hint';
      hint.textContent = view.hint;
      caption.append(name, hint);
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '0';
      slider.max = '1000';
      slider.step = '1';
      slider.value = String(Math.round((defaults[i] / duration) * 1000));
      slider.setAttribute('aria-label', `${view.label} view: the moment in your video`);
      figure.append(canvas, caption, slider);
      grid.appendChild(figure);
      return { figure, canvas, slider, thumb: null, seconds: defaults[i] };
    });
    panel.append(heading, intro, grid, note, useBtn, backBtn);
    uploadVideoChosenEl.insertAdjacentElement('afterend', panel);
    noteVideoStep('views_shown'); // #5398

    const drawSlot = async (slot) => {
      slot.seconds = timeAtFraction(Number(slot.slider.value) / 1000, duration);
      await seekVideo(video, slot.seconds);
      slot.canvas.getContext('2d').drawImage(video, 0, 0, THUMB_W, thumbH);
      try {
        greyCtx.drawImage(video, 0, 0, VIEW_THUMB_SIDE, VIEW_THUMB_SIDE);
        const data = greyCtx.getImageData(0, 0, VIEW_THUMB_SIDE, VIEW_THUMB_SIDE).data;
        const values = [];
        for (let k = 0; k < VIEW_THUMB_SIDE * VIEW_THUMB_SIDE; k++) values.push(data[k * 4], data[k * 4 + 1], data[k * 4 + 2]); // red, green, blue
        slot.thumb = values;
      } catch {
        slot.thumb = null; // a browser that will not read pixels back: no sameness check, the seller still sees the views
      }
    };
    let chain = Promise.resolve();
    const refresh = (slot) => {
      chain = chain.then(async () => {
        if (!panel) return;
        if (slot) await drawSlot(slot);
        const thumbs = slots.map((s) => s.thumb).filter(Boolean);
        // #5413: only a video too short for four views stops the seller; views that look alike are a warning they can carry on past
        // (a plain, evenly coloured product really can look the same from two sides), with the views that look alike marked.
        const problem = viewsProblem({ durationSeconds: duration });
        const warning = !problem && thumbs.length === slots.length ? viewsWarning({ thumbs }) : null;
        note.textContent = problem || warning?.text || '';
        note.classList.toggle('error', Boolean(problem));
        slots.forEach((s, k) => s.figure.classList.toggle('upload-video-view-alike', Boolean(warning?.views.includes(k))));
        useBtn.disabled = Boolean(problem);
      }).catch((err) => { console.warn('Could not draw a view:', err); });
      return chain;
    };
    setUploadStatus('');
    for (const slot of slots) {
      slot.slider.addEventListener('input', () => { noteVideoStep('view_changed'); refresh(slot); }); // #5398
    }
    for (const slot of slots) await refresh(slot);

    return await new Promise((resolve) => {
      cancelVideoViews = () => { cleanup(); resolve(null); };
      backBtn.addEventListener('click', () => { cleanup(); resolve(null); });
      useBtn.addEventListener('click', async () => {
        useBtn.disabled = true;
        try {
          await chain;
          const full = document.createElement('canvas');
          full.width = width;
          full.height = height;
          const ctx = full.getContext('2d');
          const frames = [];
          for (const slot of slots) {
            await seekVideo(video, slot.seconds);
            ctx.drawImage(video, 0, 0, width, height);
            frames.push(await new Promise((done) => full.toBlob(done, 'image/jpeg', 0.92)));
          }
          cleanup();
          resolve(frames);
        } catch (err) {
          console.warn('Could not read the chosen views:', err);
          note.textContent = 'Couldn\'t read those views from your video. Choose another video and try again.';
          note.classList.add('error');
        }
      });
    });
  } catch (err) {
    cleanup();
    throw err;
  }
}

// #5677: the same check of the four views, from pictures the seller chose. Each slot is filled from any chosen picture (a menu, where a
// video has a slider); a slot with no picture stops the seller on this step and names the side; views that look alike only warn.
// Resolves with the four JPEG blobs (in the order of VIDEO_VIEWS), or null when the seller goes back or the flow is dropped.
async function confirmPictureViews(pictureFiles, myFlowToken) {
  if (cancelVideoViews) cancelVideoViews();
  let panel = null;
  const bitmaps = [];
  const cleanup = () => {
    cancelVideoViews = null;
    panel?.remove();
    for (const bitmap of bitmaps) bitmap?.close?.();
  };
  try {
    for (const file of pictureFiles) {
      try {
        bitmaps.push(await createImageBitmap(file));
      } catch {
        throw new Error(`Couldn't read ${file.name || 'one of the pictures'}. Choose JPEG, PNG or WebP pictures.`);
      }
    }
    if (myFlowToken !== uploadFlowToken) { cleanup(); return null; }
    const THUMB_W = 120;
    const grey = document.createElement('canvas');
    grey.width = VIEW_THUMB_SIDE;
    grey.height = VIEW_THUMB_SIDE;
    const greyCtx = grey.getContext('2d', { willReadFrequently: true });

    panel = document.createElement('div');
    panel.id = 'upload-video-views';
    const heading = document.createElement('div');
    heading.className = 'upload-video-views-title';
    heading.textContent = 'Check the four views';
    const intro = document.createElement('p');
    intro.className = 'upload-video-views-intro';
    intro.textContent = 'Say which side of the product each picture shows. Nothing is used up until you choose Make my model.';
    const grid = document.createElement('div');
    grid.className = 'upload-video-views-grid';
    const note = document.createElement('p');
    note.id = 'upload-video-views-note';
    note.setAttribute('role', 'status');
    const useBtn = document.createElement('button');
    useBtn.type = 'button';
    useBtn.id = 'upload-video-views-use';
    useBtn.textContent = 'Make my model from these views';
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.id = 'upload-video-views-back';
    backBtn.className = 'auth-link-btn';
    backBtn.textContent = 'Choose other pictures';

    // #5787: the pictures stay in the order they were added; each says which view it is. Menu order is front, back, left, right (the
    // order a person names the sides); the stored order of VIDEO_VIEWS is unchanged.
    let assignments = defaultAssignments(bitmaps.length);
    const MENU_ORDER = [0, 2, 1, 3];
    const slots = pictureFiles.map((file, p) => {
      const figure = document.createElement('figure');
      figure.className = 'upload-video-view';
      const canvas = document.createElement('canvas');
      canvas.width = THUMB_W;
      canvas.height = Math.max(1, Math.round((THUMB_W * bitmaps[p].height) / bitmaps[p].width));
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `Picture ${p + 1}`);
      canvas.getContext('2d').drawImage(bitmaps[p], 0, 0, THUMB_W, canvas.height);
      const caption = document.createElement('figcaption');
      const name = document.createElement('strong');
      name.textContent = `Picture ${p + 1}`;
      caption.append(name);
      const select = document.createElement('select');
      select.setAttribute('aria-label', `Picture ${p + 1}: which side of the product it shows`);
      for (const v of MENU_ORDER) {
        const option = document.createElement('option');
        option.value = String(v);
        option.textContent = `This is the ${VIDEO_VIEWS[v].label.toLowerCase()}`;
        select.appendChild(option);
      }
      const unused = document.createElement('option');
      unused.value = '';
      unused.textContent = 'Not used';
      select.appendChild(unused);
      figure.append(canvas, caption, select);
      grid.appendChild(figure);
      let thumb = null;
      try {
        greyCtx.drawImage(bitmaps[p], 0, 0, VIEW_THUMB_SIDE, VIEW_THUMB_SIDE);
        const data = greyCtx.getImageData(0, 0, VIEW_THUMB_SIDE, VIEW_THUMB_SIDE).data;
        thumb = [];
        for (let k = 0; k < VIEW_THUMB_SIDE * VIEW_THUMB_SIDE; k++) thumb.push(data[k * 4], data[k * 4 + 1], data[k * 4 + 2]);
      } catch {
        thumb = null; // a browser that will not read pixels back: no sameness check, the seller still sees the views
      }
      return { figure, select, thumb };
    });
    panel.append(heading, intro, grid, note, useBtn, backBtn);
    uploadPicturesChosenEl.insertAdjacentElement('afterend', panel);
    noteVideoStep('views_shown');

    let swapText = '';
    const refresh = () => {
      slots.forEach((slot, p) => { slot.select.value = assignments[p] === null ? '' : String(assignments[p]); });
      const bySlot = slotPictures(assignments);
      const problem = emptySlotProblem(bySlot);
      const thumbs = bySlot.map((p) => (p === null ? null : slots[p].thumb));
      const warning = !problem && thumbs.every(Boolean) ? pictureViewsWarning({ thumbs }) : null;
      note.textContent = problem || swapText || warning?.text || '';
      note.classList.toggle('error', Boolean(problem));
      slots.forEach((s, p) => s.figure.classList.toggle('upload-video-view-alike', Boolean(warning && assignments[p] !== null && warning.views.includes(assignments[p]))));
      useBtn.disabled = Boolean(problem);
    };
    slots.forEach((slot, p) => slot.select.addEventListener('change', () => {
      noteVideoStep('view_changed');
      const result = assignView(assignments, p, slot.select.value === '' ? null : Number(slot.select.value));
      assignments = result.assignments;
      swapText = swapNote(assignments, p, result.swappedWith);
      refresh();
    }));
    refresh();
    setUploadStatus('');

    return await new Promise((resolve) => {
      cancelVideoViews = () => { cleanup(); resolve(null); };
      backBtn.addEventListener('click', () => { cleanup(); resolve(null); });
      useBtn.addEventListener('click', async () => {
        useBtn.disabled = true;
        try {
          const frames = [];
          for (const index of slotPictures(assignments)) {
            const bitmap = bitmaps[index];
            const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height)); // keep each still well under the server's size limit
            const full = document.createElement('canvas');
            full.width = Math.max(1, Math.round(bitmap.width * scale));
            full.height = Math.max(1, Math.round(bitmap.height * scale));
            full.getContext('2d').drawImage(bitmap, 0, 0, full.width, full.height);
            frames.push(await new Promise((done) => full.toBlob(done, 'image/jpeg', 0.92)));
          }
          cleanup();
          resolve(frames);
        } catch (err) {
          console.warn('Could not read the chosen views:', err);
          note.textContent = 'Couldn\'t read those pictures. Choose other pictures and try again.';
          note.classList.add('error');
          useBtn.disabled = false;
        }
      });
    });
  } catch (err) {
    cleanup();
    throw err;
  }
}

// Once a job's modelUrl is ready it's an ordinary same-origin
// /uploads/... URL (#1619's storeTripoModelOutput re-stores the
// provider's output in the same R2 bucket/shape a direct upload uses,
// confirmed in #1621 needs no special routing) -- fetching it into a
// File and injecting it into the real file <input> (via DataTransfer,
// since .files can't be assigned a plain array) lets
// handleUploadFileStep run completely unmodified, the same as any
// manually picked file.
async function finishVideoGeneration(modelUrl, { avatar = false } = {}) {
  stopGenerationWait();
  setUploadStatus(`${stageText('saving')} Optimizing…`);
  const response = await fetch(modelUrl);
  if (!response.ok) throw new Error('Couldn\'t download the generated model.');
  const bytes = await response.blob();
  const file = new File([bytes], 'generated-model.glb', { type: 'model/gltf-binary' });
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(file);
  uploadFileInput.files = dataTransfer.files;
  // Read by handleUploadFileStep once it reaches step 'dimensions', to
  // decide whether uploadRetryVideoBtn should show (#1622).
  uploadModelSource = 'video';
  await handleUploadFileStep({ fromVideo: true, personHeight: avatar }); // #5867
}

// #5758: after the model, the avatar's own job: skeleton, then standing and walking clips, then storing. The real stage and the
// seller's elapsed time show as for the model; a failure is said in our words (the server's text), and the same picture chosen again starts
// the avatar steps over from the model already made (#5855).
function pollAvatarGenerationJob(jobId, myFlowToken) {
  stopVideoGenPoll();
  const deadline = Date.now() + VIDEO_GEN_POLL_DEADLINE_MS;
  const tick = async () => {
    videoGenPollTimer = null;
    if (myFlowToken !== uploadFlowToken) return;
    try {
      const { status, modelUrl, error, createdAt, stage, orientation } = await fetchAvatarGenerationJobStatus(jobId);
      if (myFlowToken !== uploadFlowToken) return;
      if (status === 'complete') {
        avatarRetry = null;
        uploadAvatarCategoryCheckbox.checked = true; // it is an avatar: the kind is already chosen on the next step
        uploadAnimationCategoryCheckbox.checked = false;
        uploadKindDetailsEl.open = true;
        applyFrontOrientation(orientation); // kept for the preview, which is built while the file is read
        await finishVideoGeneration(modelUrl, { avatar: true });
        if (myFlowToken === uploadFlowToken) applyFrontOrientation(); // #5867: the picture is the front, and the rig says which way the model faces
        return;
      }
      if (status === 'failed') {
        stopGenerationWait();
        refreshUploadVideoCredits();
        setUploadStatus(error || "That picture couldn't be made into an avatar. Try a different picture.", true); // the same picture again starts from the model already made (#5855)
        uploadSubmitBtn.disabled = false;
        return;
      }
      updateGenerationWait({ createdAt, stage });
    } catch (err) {
      console.warn('Could not check avatar generation status:', err);
    }
    if (myFlowToken !== uploadFlowToken) return;
    if (Date.now() >= deadline) {
      stopGenerationWait();
      setUploadStatus('Still making your avatar. This is taking longer than expected. If it does not finish your generations are returned. Try again, or upload a model yourself.', true);
      uploadSubmitBtn.disabled = false;
      return;
    }
    videoGenPollTimer = setTimeout(tick, VIDEO_GEN_POLL_INTERVAL_MS);
  };
  tick();
}

// #5855: the model is the dearest step, so a failed avatar try is repeated from the model already made, not from a new one. What is kept is
// the picture it was made from and its model job; choosing the same picture again goes straight to the avatar steps (the server takes the
// credits back and refuses a try the provider turned down for its content).
let avatarRetry = null; // { picture, modelJobId } after an avatar job failed, else null

async function startAvatarStage(modelJobId, myFlowToken) {
  setUploadStatus('Starting your avatar…');
  avatarRetry = { picture: uploadAvatarPicture, modelJobId };
  const job = await createAvatarGenerationJob(modelJobId);
  if (myFlowToken !== uploadFlowToken) return;
  refreshUploadVideoCredits();
  pollAvatarGenerationJob(job.jobId, myFlowToken);
}

function pollVideoGenerationJob(jobId, myFlowToken, { avatar = false } = {}) {
  stopVideoGenPoll();
  const deadline = Date.now() + VIDEO_GEN_POLL_DEADLINE_MS;
  const tick = async () => {
    videoGenPollTimer = null;
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while waiting
    try {
      const { status, modelUrl, error, createdAt, stage, progress } = await fetchVideoGenerationJobStatus(jobId);
      if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while checking
      if (status === 'complete') {
        if (avatar) {
          try { await startAvatarStage(jobId, myFlowToken); } catch (err) {
            if (myFlowToken !== uploadFlowToken) return;
            stopGenerationWait();
            setUploadStatus(shownErrorMessage(err, "Couldn't start making that into an avatar. Try again in a moment."), true);
            uploadSubmitBtn.disabled = false;
          }
          return;
        }
        await finishVideoGeneration(modelUrl);
        return;
      }
      if (status === 'failed') {
        stopGenerationWait();
        refreshUploadVideoCredits(); // #5415: a failure is returned the credit; the line says so
        setUploadStatus(error || 'Video-to-3D generation failed — try a different video, or fall back to a manual upload.', true);
        uploadSubmitBtn.disabled = false;
        return;
      }
      updateGenerationWait({ createdAt, stage, progress });
    } catch (err) {
      // A transient failure here shouldn't give up outright -- keep
      // polling until the deadline, the same "best-effort background
      // poll" spirit pollDiditVerificationStatus elsewhere in main.js
      // already uses.
      console.warn('Could not check video generation status:', err);
    }
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while deciding whether to reschedule
    if (Date.now() >= deadline) {
      stopGenerationWait();
      setUploadStatus('Still generating — this is taking longer than expected. Your free generation is safe: if it does not finish it is returned, and choosing Generate model again picks this one up where it left off. Or upload a model yourself.', true);
      uploadSubmitBtn.disabled = false;
      return;
    }
    videoGenPollTimer = setTimeout(tick, VIDEO_GEN_POLL_INTERVAL_MS);
  };
  tick();
}

// #5758: the one picture, scaled as the views are (well under the server's size limit), as a JPEG.
async function avatarPictureBlob(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.92));
}

async function startVideoGeneration(videoFile, myFlowToken) {
  const fromPictures = Array.isArray(videoFile); // #5677: an array is the pictures chosen instead of a video
  const fromAvatarPicture = !fromPictures && videoFile.avatarPicture !== undefined; // #5758: one picture of a person
  if (fromAvatarPicture && avatarRetry && avatarRetry.picture === videoFile.avatarPicture) {
    // #5855: the same picture after a failed avatar try: the finished model is used again, so no new model is made or paid for.
    const retry = avatarRetry;
    try {
      await startAvatarStage(retry.modelJobId, myFlowToken);
    } catch (err) {
      if (myFlowToken !== uploadFlowToken) return;
      avatarRetry = null;
      stopGenerationWait();
      setUploadStatus(shownErrorMessage(err, "Couldn't start making that into an avatar. Try again in a moment."), true);
      uploadSubmitBtn.disabled = false;
    }
    return;
  }
  avatarRetry = null;
  setUploadStatus(fromPictures || fromAvatarPicture ? 'Reading pictures…' : 'Reading video…');
  const frames = fromAvatarPicture ? [await avatarPictureBlob(videoFile.avatarPicture)] : fromPictures ? await confirmPictureViews(videoFile, myFlowToken) : await confirmVideoViews(videoFile, myFlowToken); // #5269 leaf 5: the seller sees and can correct the four views first
  if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while the views were showing
  if (!frames) {
    // The seller went back (or chose another video): nothing was sent and nothing was used.
    uploadSubmitBtn.disabled = false;
    setUploadStatus('');
    return;
  }

  uploadPhotos.add(frames); // #5286: the four views start as the product's photos; the seller can remove any on the next step
  // #5855: the line said "the four views from your video" even for the one picture of an avatar; it says what was added.
  uploadPhotosFromVideoNoteEl.textContent = frames.length === 1
    ? 'Your picture was added as the photo shoppers will see. Remove it if you don\'t want it.'
    : fromPictures
      ? 'Your pictures were added as the photos shoppers will see. Remove any you don\'t want.'
      : 'The four views from your video were added as the photos shoppers will see. Remove any you don\'t want.';
  uploadPhotosFromVideoNoteEl.hidden = false; // #5415 item 3: one plain line says so on the next step
  setUploadStatus('Starting generation…');
  const fieldNames = ['front', 'left', 'back', 'right']; // a single picture is the front alone
  const form = new FormData();
  frames.forEach((blob, i) => form.append(fieldNames[i], blob, `frame-${i}.jpg`));
  const { jobId } = await createVideoGenerationJob(form);
  noteVideoStep('sent', jobId); // #5398: ties this attempt's steps to the job in the admin attempts list
  if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while starting the job

  setUploadStatus('Generating your 3D model… this can take a couple of minutes.');
  bringGenerationIntoView(uploadStatusEl);
  refreshUploadVideoCredits(); // #5415: the credit is spent now; the line says so
  pollVideoGenerationJob(jobId, myFlowToken, { avatar: fromAvatarPicture });
}

async function handleUploadVideoStep() {
  // #5414: making a model needs only the video. The name, price, shipping and the rest are asked for when the product is made
  // (handleUploadDimensionsStep), on the step that holds them, so a seller can see whether the model works before filling them in.
  const videoFile = uploadVideoInput.files[0] || (uploadPictureFiles.length > 0 ? uploadPictureFiles : null) || (uploadAvatarPicture ? { avatarPicture: uploadAvatarPicture } : null); // #5677: or the pictures chosen instead
  if (!videoFile) {
    setUploadStatus(uploadDeviceHasCamera ? 'Record a video first, or use pictures instead.' : 'Choose a video first, or use pictures instead.', true);
    return;
  }

  const myFlowToken = ++uploadFlowToken;
  uploadSubmitBtn.disabled = true;
  try {
    await startVideoGeneration(videoFile, myFlowToken);
  } catch (err) {
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded — don't report this call's own error over a newer flow's state
    // #1954: err.message is player copy for a coded server error; keep the server's own text in the log for diagnosis.
    console.error('Video-to-3D generation failed:', err, err.serverMessage || '');
    // #4076: the provider went away after the video was chosen. Nothing was charged and the chosen video is still
    // in the field, so say both instead of "try again later".
    if (err.code === 'service_unavailable') {
      setUploadStatus("Turning a video into a model isn't available right now. Your free generation was not used, and your video is still here to try again.", true);
      uploadSubmitBtn.disabled = false;
      return;
    }
    // #2440: previously a generic "Something went wrong starting video generation."
    setUploadStatus(shownErrorMessage(err, "Couldn't start turning that video into a 3D model. Try again in a moment."), true);
    uploadSubmitBtn.disabled = false;
  }
}

// A seller-edited dimension only counts as a real change worth re-encoding
// the model over — not just float noise from round-tripping through
// display units and a fixed 2-decimal display precision.
// Exported: main.js's own Sell-mode "Save size" handler (Seller modal's
// extensibility axis panel) uses this exact same check on an
// already-created product's resize, not just this modal's own
// handleUploadDimensionsStep.
export function dimensionsChanged(a, b) {
  return AXIS_LIST.some((axis) => {
    const key = AXIS_DIMENSION_KEY[axis];
    return Math.abs(a[key] - b[key]) > Math.max(0.001, a[key] * 0.005);
  });
}

// #5414: for a model made from a video the product's own details were not asked for before the model was made, so they are checked here, when
// the product is made, with the fields shown on this step and the first missing one focused. (A model file asks at the file step.)
async function videoProductDetailsProblem() {
  const name = uploadNameInput.value.trim();
  const show = (message, focusEl) => {
    showProductDetailsOnSizeStep();
    setUploadStatus(message, true);
    focusEl?.focus();
    return true;
  };
  if (!name) return show('Name is required.', uploadNameInput);
  if (validateUploadPrice() === null) { showProductDetailsOnSizeStep(); return true; }
  const textProblem = uploadProductTextProblem();
  if (textProblem) return show(textProblem, null);
  const shippingProblem = uploadShippingProblem() ?? uploadDigitalGoodProblem();
  if (shippingProblem) { showProductDetailsOnSizeStep(); setUploadStatus(shippingProblem, true); return true; }
  if (!(await confirmDuplicateProductName(name))) return true;
  return false;
}

async function handleUploadDimensionsStep() {
  const name = uploadNameInput.value.trim();
  if (uploadModelSource === 'video' && await videoProductDetailsProblem()) return;
  const dimensions = currentUploadDimensionsMeters();
  if (!Object.values(dimensions).every((value) => Number.isFinite(value) && value > 0)) {
    setUploadStatus('Enter a positive size for each dimension.', true);
    return;
  }
  // #4702: inside the bounds, with the limit named, before the model is rescaled or uploaded again.
  const sizeProblem = dimensionsProblem(dimensions);
  if (sizeProblem) {
    setUploadStatus(sizeProblem, true);
    return;
  }
  const priceCents = validateUploadPrice();
  if (priceCents === null) return;

  // #423: same uploadFlowToken idiom as handleUploadFileStep above — this
  // step's own await chain (rescale/upload/create) is just as cancelable
  // via uploadCancelBtn (which stays enabled throughout, per its own
  // comment) as the file step's, but without this it kept running to
  // completion in the background after Cancel, silently creating the
  // product anyway.
  const myFlowToken = uploadFlowToken;
  uploadSubmitBtn.disabled = true;
  try {
    let finalModelUrl = uploadModelUrl;
    let finalModelMidUrl = uploadModelMidUrl;
    let finalModelFarUrl = uploadModelFarUrl;
    // createMeshForInstance and (especially) loadCroppedModelInstance's
    // crop math both assume a template's declared dimensions exactly equal
    // the loaded model's own rendered size — see rescaleModelFile's own
    // doc comment. If the seller changed the size away from what was
    // actually measured, the uploaded file itself has to be rescaled to
    // match, not just the number stored alongside it.
    if (dimensionsChanged(dimensions, uploadOriginalDimensions)) {
      setUploadStatus('Applying your size change…');
      // #5278: one number while the sides kept the model's shape (the uniform resize, as always), else a stretch per side.
      const scaleFactor = stretchFactors(uploadOriginalDimensions, dimensions) ?? dimensions.width / uploadOriginalDimensions.width;
      const originalBlob = await fetch(uploadModelUrl).then((res) => res.blob());
      if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while re-fetching the original
      const rescaledBlob = await rescaleModelFile(originalBlob, scaleFactor);
      if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while rescaling
      setUploadStatus('Uploading resized model…');
      const rescaled = await uploadModelFile(new File([rescaledBlob], 'model.glb', { type: 'model/gltf-binary' }));
      finalModelUrl = rescaled.modelUrl;
      uploadModelSizeBytes = rescaled.sizeBytes;
      if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while uploading the resized model
      // #3414: the reduced versions follow the full model's new size, or they
      // would draw at the old one from a distance.
      const resizedTiers = await rescaleAndUploadModelTiers(
        { modelMidUrl: finalModelMidUrl, modelFarUrl: finalModelFarUrl },
        scaleFactor,
        rescaled.sizeBytes,
      );
      finalModelMidUrl = resizedTiers.modelMidUrl;
      finalModelFarUrl = resizedTiers.modelFarUrl;
      if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while resizing the tiers
    }

    setUploadStatus('Creating product…');
    // Upload Model only lives inside the (already-open) Seller modal now,
    // which already guaranteed a seller identity to open at all — this is
    // just a defensive fallback, not the primary path to one.
    const uploaderSellerId = await ensureSellerIdentity();
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded while resolving the seller identity
    const metadata = { ...uploadProductText.read().metadata }; // #5258
    if (uploadOrientation && (uploadOrientation.rotationX !== 0 || uploadOrientation.rotationY !== 0 || uploadOrientation.rotationZ !== 0)) metadata.orientation = uploadOrientation; // #5027: how the seller stood it (#5867: an avatar's front too)
    if (uploadDigitalGoodCheckbox.checked) {
      metadata.digitalGoodDisclaimer = uploadDigitalGoodDisclaimerSelect.value;
    } else if (!uploadAvatarCategoryCheckbox.checked && !uploadAnimationCategoryCheckbox.checked) {
      // #4601: all zones ticked is stored as nothing; an avatar or an animation is digital and has no shipping.
      const zones = chosenUploadShippingZones();
      if (zones.length < SHIPPING_ZONES.length) metadata.shippingZones = zones;
      // #4812: only a zone ticked is stored. #5282: while the amount boxes are drawn every ticked zone states its amount, so an entry of 0 means free, not unset.
      const costs = {};
      const additionalCosts = {};
      for (const id of zones) {
        const cents = uploadShippingCostInputs.has(id) ? shippingCostCentsFromInput(uploadShippingCostInputs.get(id).value) : 0;
        if (uploadShippingCostInputs.has(id)) costs[id] = cents; // #5282: a stated amount is stored, an explicit 0 included
        const more = uploadShippingAdditionalInputs.has(id) ? shippingAdditionalToStore(cents, shippingAdditionalCentsFromInput(uploadShippingAdditionalInputs.get(id).value)) : null;
        if (more !== null) additionalCosts[id] = more;
      }
      if (Object.keys(costs).length > 0) metadata.shippingZoneCosts = costs;
      if (Object.keys(additionalCosts).length > 0) metadata.shippingZoneAdditionalCosts = additionalCosts;
      // #4603 (slice 4): the opt-in regional amounts, only for a product that ships to the United States.
      if (uploadUsRegions && zones.includes('us')) {
        const regional = uploadUsRegions.read();
        if (!regional.problem) applyUsRegionAmounts(metadata, regional);
      }
    }
    const template = await createCatalogTemplate({
      name,
      dimensions,
      color: '#999999', // only ever used if the model itself fails to load later
      modelUrl: finalModelUrl,
      // #3414: omitted rather than sent as null when there are none.
      ...(finalModelMidUrl ? { modelMidUrl: finalModelMidUrl } : {}),
      ...(finalModelFarUrl ? { modelFarUrl: finalModelFarUrl } : {}),
      modelSizeBytes: uploadModelSizeBytes,
      skeletonSignature: uploadSkeletonSignature,
      sellerId: uploaderSellerId,
      // #680/#681's own "upload flow itself" was deliberately deferred as
      // separate scope — until now, category could only ever be set to
      // 'avatar' via a raw API call, so nothing sold through the app UI
      // could ever actually be bought and equipped. Omit rather than send
      // 'placeholder' explicitly, so the server's own default (worker/
      // index.js's createCatalogTemplate) stays the one source of truth
      // for what an unchecked listing's category actually is.
      // #1163: same reasoning, for the sibling "standalone animation"
      // category — the two checkboxes are mutually exclusive (see their
      // own change listeners above), so at most one of these ever applies.
      category: uploadAvatarCategoryCheckbox.checked
        ? 'avatar'
        : uploadAnimationCategoryCheckbox.checked ? 'animation' : undefined,
      priceCents,
      ...uploadTwoPrices.saveFields(), // #5812: which of the two prices was typed, while the model is on
      metadata,
      // #3315: only for an avatar listing, and only when the seller changed a
      // pick -- left alone, name matching keeps deciding.
      ...(uploadAvatarCategoryCheckbox.checked && clipRolesFromPicks(uploadClipNames, uploadClipPicks)
        ? { clipRoles: clipRolesFromPicks(uploadClipNames, uploadClipPicks) }
        : {}),
    });
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded — the template still exists server-side, but nothing here should act on it

    // #327: fire-and-forget, deliberately not awaited — this only feeds
    // future page loads and #329's not-yet-built embedding search, so it
    // shouldn't hold up the seller actually seeing their new product.
    persistCatalogThumbnail(template);
    const sendPhotos = uploadPhotos.detach(); // #5286: sent once the wizard is closed, so the product never waits on them
    activeCatalog.push(template);
    buildCatalogPickerButtons();
    refreshSellerShowcase();
    closeUploadModal();
    // Back to the Seller modal it was opened from, with the new product
    // showing up right away — not straight into a Build-mode tap-to-place
    // flow, since Upload Model can now be reached from Shop (no landlet to
    // place onto at all) as easily as from Build.
    renderActiveSellerView();
    // #5286: a photo that cannot be saved is said once and does not undo the product.
    sendPhotos(template.templateId).then((failed) => {
      if (failed) showNotice({ title: 'Some photos were not saved', message: `Your product was added, but ${failed === 1 ? '1 photo' : failed + ' photos'} could not be saved. You can add photos in My products.` });
    });
  } catch (err) {
    if (myFlowToken !== uploadFlowToken) return; // canceled/superseded — don't report this call's own error over a newer flow's state
    console.error('Custom product creation failed:', err);
    // #2440: previously a generic "Something went wrong."
    setUploadStatus(shownErrorMessage(err, "Couldn't create that product. Try again in a moment."), true);
  } finally {
    if (myFlowToken === uploadFlowToken) uploadSubmitBtn.disabled = false;
  }
}

uploadSubmitBtn.addEventListener('click', () => {
  if (uploadStep === 'file') {
    if (uploadFileMode === 'video') handleUploadVideoStep();
    else handleUploadFileStep();
  } else {
    handleUploadDimensionsStep();
  }
});
