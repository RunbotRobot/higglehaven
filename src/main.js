import * as THREE from 'three';
import { formatCents } from '../shared/money.js'; // #4681
import { loadShippingDestination } from './shop/shippingDestination.js';
import { shipDimLevels } from './shop/shipDim.js';
import { cameraCutawayHides } from './shop/cameraCutaway.js';
import { movementWorld } from './shop/movementWorld.js'; // #4391 (test hook)
import { batchTierCounts, batchHiddenCount } from './shop/batchTiers.js';
import { hideLoadingScreen } from './ui/loadingScreen.js';
import { markStartup } from './ui/startupMarks.js';
import { failLoadingStage, markLoadingStage } from './ui/loadingStages.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { getModalFocusable, openModalA11y, closeModalA11y } from './ui/modal.js';
import { CATALOG as FALLBACK_CATALOG, DEFAULT_INSTANCES } from './catalog.js';
import { loadInstances, saveInstances } from './layoutStorage.js';
import {
  signUp,
  logIn,
  logOut,
  deleteAccount,
  exportMyData,
  changePassword,
  fetchCurrentUser,
  requestPasswordReset,
  resetPassword,
  verifyEmail,
  resendVerificationEmail,
  changeEmail,
  ageAttest,
  cardSetupIntent,
  confirmCard,
  startDiditVerification,
  fetchDiditVerificationStatus,
  fetchCatalog,
  fetchInstances,
  createInstanceRemote,
  updateInstanceRemote,
  deleteInstanceRemote,
  createInstancesRemote,
  upsertInstancesRemote,
  deleteInstancesRemote,
  uploadModelFile,
  createVideoGenerationJob,
  fetchVideoGenerationJobStatus,
  createCatalogTemplate,
  updateCatalogTemplate,
  deleteCatalogTemplate,
  uploadCatalogTemplateThumbnail,
  generateConceptImage,
  searchCatalogBySimilarity,
  fetchLandlets,
  fetchLandlet,
  claimLandlet,
  fetchLandletLevels,
  addLandletLevel,
  deleteLandletLevel,
  fetchBuilders,
  fetchBuildersByIds,
  fetchMyBuilder,
  renameBuilder,
  deleteBuilder,
  fetchNotificationPreferences,
  updateNotificationPreferences,
  fetchMySeller,
  renameSeller,
  deleteSeller,
  fetchMyEquippedAvatar,
  fetchMyOwnedAvatars,
  equipAvatar,
  fetchMyEquippedAnimation,
  fetchMyOwnedAnimations,
  equipAnimation,
  submitTaxIdForm,
  fetchMyTaxEducation,
  fetchSellerStripeAccount,
  submitSellerStripeAccount,
  submitBuilderStripeAccount,
  fetchBuilderRedeemStatus,
  redeemHiggles,
  fetchAllLandlets,
  fetchLandletVersions,
  saveLandletVersion,
  clearVersionIdempotencyKey,
  fetchLandletVersion,
  activateLandletVersion,
  replaceLandletDraft,
  clearDraftIdempotencyKey,
  fetchBundles,
  fetchSharedBundles,
  createBundle,
  updateBundle,
  deleteBundle,
  fetchSignPosts,
  createSignPost,
  deleteSignPost,
  editSignPost,
  reportSignPost,
  reportCalendarEvent,
  fetchCalendarEvents,
  createCalendarEvent,
  deleteCalendarEvent,
  editCalendarEvent,
  triggerCalendarEvent,
  fetchProductReviews,
  fetchSellerFeedback,
  startAuction,
  fetchAuctions,
  fetchAllAuctions,
  fetchAuction,
  fetchAuctionBids,
  placeBid,
  resolveAuctionNow,
  fetchPurchases,
  fetchLowStock,
  fetchSoldOutMarkers,
  dismissSoldOutMarker,
  refundPurchase,
  fetchSellerPayouts,
  requestSellerPayout,
  markPurchaseShipped,
  confirmPurchaseDelivery,
  fetchSavedLayouts,
  fetchSavedLayout,
  deleteSavedLayout,
  groupInstancesRemote,
  ungroupInstancesRemote,
  fetchShippingDestination,
} from './api.js';
import { optimizeModelFile, rescaleModelFile, convertFbxToGlb } from './modelOptimizer.js';
import { getUnits, setUnits, unitSuffix, toDisplayLength, fromDisplayLength, formatLength, formatArea } from './settings.js';
import { takeoffAltitudeM, clampedLandingAltitudeM, flightSpeedMultiplier } from './flight.js';
import { attentionDistanceAndDot, hasSustainedAttention, nextAttentionElapsedS, pickNearestInRange, yawRotatedForward } from './attention.js';
import { classifyHandlingKind, nextHandlingBlend, nextPhase, shouldEndItemHandling } from './itemHandling.js';
import { computeSellerShowcasePages } from './sellerShowcase.js';
import { computeSavedLayoutGround, pointInDragRect } from './savedLayoutPreview.js';
import {
  curvedPosition,
  footprintScaleAtHeight,
} from '../worker/earthCurvature.js';

// #2551: activeCatalog/myBundles/communityBundles/builderId/currentLandletId/
// sellerId/currentMode and the LANDLET_* consts now live in
// src/world/state.js (see that module's own comments for why each one is
// shaped the way it is) — every other extracted module under #2504 needs to
// read at least one of them. Writes go through the paired setter functions
// (an ES import binding is read-only from this side).
import {
  activeCatalog, setActiveCatalog,
  myBundles, setMyBundles,
  communityBundles, setCommunityBundles,
  builderId, setBuilderId,
  currentLandletId, setCurrentLandletId,
  sellerId, setSellerId,
  currentMode, setCurrentMode,
  LANDLET_AREA_M2, LANDLET_SIDE_M, LANDLET_HEIGHT_M,
} from './world/state.js';
// #2552: scene/camera/renderer/canvas and the shared animate()/
// updateCompassNeedle/onResize loop now live in src/world/scene.js (see
// that module's own comments) — registerModeFrameUpdate/registerFacing
// Override are each mode's own hook into that now-shared loop (see
// enterShopMode/enterSellMode/enterLayoutPreviewMode/bootstrap's own
// calls to them, and buildModeFrameUpdate's own comment below).
import {
  scene, camera, renderer, canvas,
  registerModeFrameUpdate, registerFacingOverride,
} from './world/scene.js';

// #2553 (part of #2504/#2500's src/main.js module split, see #2503's
// design comment for the full dependency map): the catalog-template ->
// Object3D pipeline, the ground plane, and LOD/dispose helpers now live in
// src/world/models.js. That module exports `landlet` without adding it to
// any scene -- `scene` lived in this file when world/models.js was
// written, and now that #2552 moved it to world/scene.js too, the
// scene.add(landlet) call right after this import still preserves the
// exact original initialization order (world/scene.js's own module-eval
// runs first, since it's imported above this).
import {
  curveGroundGeometry, flatGroundHitPoint,
  landlet, findTemplate,
  loadModelAnimations, computeSkeletonSignature, loadModelInstance,
  extensibleAxes, effectiveLength, meshDimensions,
  AXIS_DIMENSION_KEY, AXIS_LIST, FLOORING_THICKNESS_M, isFlooringTemplate,
  createMeshForInstance,
  disposeObject,
  setModelPreupload,
  setSkyEnvironmentSource,
} from './world/models.js';
import { createTexturePreuploader } from './world/texturePreupload.js';
import { productEnvironmentTexture, releaseMetalEnvironment } from './world/productEnvironment.js'; // #5767
scene.add(landlet);
// #5018: a loaded model's textures reach the graphics card one frame at a time, before its first draw, not all inside it.
setModelPreupload(createTexturePreuploader({ renderer }));
setSkyEnvironmentSource(() => productEnvironmentTexture(renderer)); // #5767: a placed product's metal reflects the world's sky
// #2648 (sub-issue of #2562, part of #2504/#2500's src/main.js module
// split): Sell mode's in-world showcase display now lives in
// src/sell/showcase.js -- this file still owns the showcase click-handler
// and enterSellMode, so it imports back what those need. closeSellerModal
// (which reads/clears the showcase's own stale state via
// isSellerShowcaseMeshesStale()/clearSellerShowcaseMeshesStale(), and also
// calls refreshSellerShowcase) and myProducts/openSellerModal (which
// showcase.js itself needs) all moved to src/sell/mode.js with #2562's
// other leaf, #2647 -- so this file no longer needs those three itself.
import {
  loadSellerShowcasePage, setSellerShowcasePages,
  sellerShowcaseMeshes, sellerShowcasePageIndex,
  findRootSellerShowcaseMesh,
} from './sell/showcase.js';
import { enterSellWorldView } from './sell/worldView.js';
import { openSellerProductCard, closeSellerProductCard, updateSellerProductCard, consumeSellerRingClick } from './sell/productCard.js'; // #3702
// #2564: the mandatory first-claim flow (runClaimFlow, its own flyover-map
// scene, and the plot pick/confirm handlers) now lives in src/claim/flow.js
// — see that module's own comment for its dependency notes, including why
// it in turn imports a few things back from this module (a temporary
// circular import pending #2550's ui/modal.js extraction).
import { runClaimFlow } from './claim/flow.js';
// #2554: login/signup/verify/session flow now lives in src/account/auth.js
// (see that module's own comment for its dependency notes, including why
// it in turn imports loadStripeJs/START_MODE_KEY back from this module — a
// temporary circular import, same shape as claim/flow.js's own, until
// those pieces get a real home outside main.js via their own future
// extraction. setAccountSessionEnding moved to shop/presenceAndContent.js
// as part of #2626 -- account/auth.js now imports it from there instead).
import {
  currentAuthUser, setCurrentAuthUser, accountRecoveryFlowActive, authInitPromise,
} from './account/auth.js';
import { stripeReturnRole } from './stripeStep.js'; // #5228
// #2555: ensureBuilderIdentity/ensureSellerIdentity/ensureShopperIdentity
// now live in src/account/identity.js.
import { ensureBuilderIdentity, ensureSellerIdentity, ensureShopperIdentity } from './account/identity.js';
// #2556: the notifications/friends/DM/my-lands account-menu chrome now
// lives in src/account/menu.js — see that module's own comment for its
// dependency notes, including why it in turn imports formatHiggles/
// START_MODE_KEY/BUILD_TARGET_LANDLET_ID_KEY back from this module (a
// temporary circular import, same shape as auth.js's/identity.js's own,
// until those pieces get a real home outside main.js via their own
// future extractions).
import { refreshNotificationsBadge, refreshFriendsBadge, refreshDmBadge } from './account/menu.js';
// #2561: the faux-layout preview mode now lives in src/build/layoutPreview.js
// — see that module's own comment for its dependency notes.
import { enterLayoutPreviewMode } from './build/layoutPreview.js';
// #2623 (leaf of #2563/#2504/#2500): the Shop avatar's own mesh/skeleton
// creation, per-frame pose, and idle state machine now live in
// src/shop/avatar.js — see that module's own comment for its dependency
// notes, including why it in turn imports shopAvatarPosition/
// shopAvatarFacing/disposeObject3D/reportRendererMemoryDiagnostic back
// from this module (a temporary circular import, same shape as
// claim/flow.js's own).
import {
  createShopAvatar, createCustomShopAvatar, shopAvatar, setShopAvatar,
  shopAvatarCollisionHalfM, shopAvatarHeightM, shopCameraAnchorHeightM, refreshEquippedShopAvatar,
  updateShopAvatarPose, setShopAvatarAnimationState, updateShopAvatarIdle, advanceShopIdleForTest,
  shopIdleSwayYawOffset, addShopIdleSwayYawOffset, resetShopAvatarIdleState,
  shopIdleInteractionTarget, shopSitBlend, shopSitYawOffset, shopSitHeightOffset,
  shopSitSettleDelayS, shopSitSettleElapsedS,
  shopLeanBlend, shopLeanYawOffset, shopLeanPositionOffset,
  shopLeanSettleDelayS, shopLeanSettleElapsedS,
} from './shop/avatar.js';
// #2624 (leaf of #2563/#2504/#2500, depends on #2623 above): Shop mode's
// flight physics, free-look/third-person camera, collision movement,
// sustained-attention tracking, and item-handling pose now live in
// src/shop/flightMovement.js — see that module's own comment for its
// dependency notes, including why it in turn imports several not-yet-
// extracted functions/state (presence, world-content, signs/calendars/
// credit-orbs/confetti) back from this module, same shape as claim/flow.js's
// own, and why beginShopSpawn replaces this file's own direct assignment of
// several of this leaf's now-private state fields.
import {
  getShopCameraLockToFacing, setShopCameraLockToFacing, setShopFlyBtnFlying,
  applyShopCameraOrientation, positionShopCamera, setShopFov, updateShopMovement,
  beginShopSpawn, initShopFlightInputBindings, goToShopLocation,
} from './shop/flightMovement.js';
// #2625 (leaf of #2563/#2504/#2500, depends on #2624 above): Shop mode's
// sky dome/wall shader material and atmosphere-rise-with-altitude growth
// logic now live in src/shop/sky.js — see that module's own comment for
// its dependency notes, including why it in turn imports shopDomeMesh/
// SHOP_WALL_HEIGHT_M/SHOP_DOME_CLEARANCE_MARGIN_M back from this module,
// same shape as shop/flightMovement.js's own, and why initShopSkyMaterial
// replaces this file's own direct assignment of the (now-private)
// shopSkyMaterial/shopSkyClockStart fields.
import {
  shopDomeRiseM, resetShopDomeRiseM,
  paintVerticalGradient, SHOP_SKY_VERTEX_SHADER, SHOP_SKY_FRAGMENT_SHADER,
  initShopSkyMaterial, updateShopSky, setShopSkyElapsedSecondsForTest,
} from './shop/sky.js';
// #2626 (leaf of #2563/#2504/#2500, depends on #2623/#2624 above): Shop
// mode's proximity-driven landlet instance loading/LOD, multiplayer
// presence, and credit orbs now live in src/shop/presenceAndContent.js --
// see that module's own comment for its dependency notes, including why it
// in turn imports pointInPolygonXY/unloadShopLandletInstances back from
// this module (each still pending its own future extraction) --
// growShopDomeIfNeeded comes from shop/sky.js instead (#2625 landed in the
// same window as this leaf, so that one's forward import points there
// rather than back to this module), and registerShopSign/
// registerShopCalendar/registerShopReview come from shop/worldSprites.js
// instead (#2627, landed later still), and
// why this file gets setShopBuilderLabel(s)/resetShopCurrentLandletEntry
// setters rather than reassigning that module's state directly.
import {
  shopLandlets, updateShopProximity, updateShopLandletInfo, pickShopSpawnLocation,
  setShopBuilderLabel, setShopBuilderLabels, resetShopCurrentLandletEntry,
  accountMenuLandletInfoEl, SHOP_LOAD_RADIUS_M, refreshShopLandletRecordsNow, currentShopLandletId,
  shopOtherAvatars, assistantFromHit, assistantGroups, otherPersonGroups, personFromHit, personForBuilderId,
  settleAllBatchCrossfades, batchCrossfadeStats, batchOrderViolations, batchTierSizes,
  creditOrbMeshes, showCreditOrbAbout,
} from './shop/presenceAndContent.js';
// #3555: tapping another person in the Shop world offers friendship.
import { confirmAndOfferFriendship } from './friends.js';
// #3447: tapping an assistant in the Shop world opens its chat panel.
import { openAssistantChat, closeAssistantChat, setAssistantStandingHooks } from './shop/assistantChat.js';
import { showAssistantTapRing } from './shop/assistantTapRing.js';
// #2627 (leaf of #2563/#2504/#2500, depends on #2626 above): Shop mode's
// proximity-faded sign-post/calendar-event/product-review sprite
// rendering now lives in src/shop/worldSprites.js -- see that module's own
// comment for its dependency notes, including why it in turn imports
// shopEquippedAvatarSkeletonSignature/formatPriceCents/
// DIGITAL_GOOD_DISCLAIMER_TEXT back from this module and
// animationCompatibility/animationCompatibilityLabel from shop/mode.js
// (#2565) -- spawnConfettiBurst is still pending its own future extraction.
import {
  shopSigns, shopCalendars, shopReviews,
  nearestActiveSign, nearestActiveCalendar, calendarIsOwnedByViewer,
  shopTappedProduct, setShopTappedProduct,
  rebuildSignSprites, rebuildCalendarSprites,
  findTappedShopProductFromHit,
} from './shop/worldSprites.js';
import { otherNotesForCard } from './shop/signSurfaceLayout.js';
// #2628 (leaf of #2563/#2504/#2500, depends on #2627 above): Shop mode's
// product-preview modal, checkout/Stripe flow, confetti, and buy/review-
// button click handlers now live in src/shop/productCheckout.js -- see
// that module's own comment for its dependency notes, including why it in
// turn imports loadStripeJs back from this module.
import {
  handleShopProductReviewClick, handleShopReturnPolicyClick, closeRefundPolicyModal,
} from './shop/productCheckout.js';
// #3651 (leaf 3/9 of #3648, the bud): a tapped product's card, replacing the
// old product-preview modal. See that module's own header comment.
import {
  openProductCard, closeProductCard,
  productCardReviewButton, productCardReturnPolicyButton,
} from './shop/productCard.js';
// #2629 (last leaf of #2563/#2504/#2500, depends on every other shop/*.js
// leaf above): enterShopMode itself, plus disposeObject3D/
// unloadShopLandletInstances/reportRendererMemoryDiagnostic, now live in
// src/shop/mode.js -- see that module's own comment for its dependency
// notes, including the setShopActive/setShopWorldRadiusM/setShopDomeMesh/
// setShopEquippedAvatarSkeletonSignature/setShopLastLocation setters this
// file exports below for its own exclusive use.
import { enterShopMode } from './shop/mode.js';
// #2559: Build mode's core editor internals now live in src/build/scene.js
// -- see that module's own comment for its dependency notes, including why
// it in turn imports shapeForLandlet/BUILD_TARGET_LANDLET_ID_KEY/addItemBtn/
// closeCatalogPicker back from this module (a temporary circular import,
// same shape as account/menu.js's/build/layoutPreview.js's own).
import {
  productMeshes, selectedMeshes, multiSelectMode, pendingPlacement,
  enterPlacementMode, handlePlacementClick, handleMeasureClick,
  measureMode, measureMarkerWasDragged, setMeasureMarkerWasDragged, measureTapIsSteady,
  findRootProduct, toggleInSelection, selectOnly, smallItemNearTap,
  raycaster, ndcFromEvent, pointerDownPos, CLICK_DRAG_THRESHOLD_PX, consumeAxisTapClick,
  persistLayout, setProductInfo, relativeItemsForMeshes, updateSelectionUI,
  lowStockFilterMaxQty, lowStockFilterMaxDays,
  setLowStockFilterMaxQty, setLowStockFilterMaxDays, updateLowStockHighlights,
  showSoldOutMarkers, setShowSoldOutMarkers, soldOutMarkers, setSoldOutMarkers,
  applySoldOutMarkerVisibility, removeSoldOutMarkerMesh, clearSoldOutMarkerMeshes,
  activeLowStockTemplateIds, setActiveLowStockTemplateIds,
  applyLandletShape, resolveLandletId, startEarlyOwnedLandletLookup, renderLevelControls, addInstanceToScene,
  setCurrentLandletAreaM2, setCurrentLandletLevels, setCurrentLevelIndex,
  buildModeFrameUpdate,
  controls, rotateControls, translateControls,
  clearSelection, addSelectionOutline, disposeBuildArrival,
  cancelPlacementMode, updateTrimLengthInput,
  measurePointA, measurePointB, updateMeasureResultText,
  syncUpdate, footprintsOverlap, footprintCorners,
  removeLowStockHighlight, landletElevationGroup, markBuildSceneReady,
  removedGhostUnderRay,
} from './build/scene.js';
// #2987: builder-facing "Removed products" view of suspended-seller removals
// (wires its own button/modal; enterBuildMode below triggers its load).
import { refresh as refreshPendingRestorations, openRemovedItemsAt } from './build/pendingRestoration.js';

// Exported for src/catalog/picker.js (#2558) -- its own renderBundlePicker/
// currentBundleTabList/bundle-tab-click handler need this same state; a
// setter since an ES import binding is read-only from the importing side.
export let activeBundleTab = 'mine';
export function setActiveBundleTab(tab) {
  activeBundleTab = tab;
}

// Shop, Build, and Sell are the three peer top-level views (#mode-nav in
// index.html) — genuine currentMode values now (#540 gave Sell the real
// mode-architecture plumbing #539 was closed without ever landing), each a
// fundamentally different full-screen scene setup (per-world absolute
// coordinates + flight controls; one landlet's local coordinates + build
// gizmos; a paginated showcase of the seller's own products) that
// bootstrap() builds fresh each time, so switching between any of the
// three goes through a reload rather than a live in-place teardown/
// rebuild, deliberately: this codebase already rejected that path once
// (see enterShopMode's own comment on why it re-fetches/rebuilds rather
// than trying to reuse Build's leftover state). sessionStorage (not
// localStorage) carries the *next* mode across that reload — it's gone
// once bootstrap() reads it, and a plain fresh tab with nothing set always
// lands on Shop, the product's chosen default landing view.
// Exported: src/claim/flow.js (#2564) needs it for claimBackBtn's own
// reload-to-shop fallback — a temporary circular import (this module also
// imports runClaimFlow from there) until #2550 gives this constant a real
// home outside main.js the way #2551 already did for the state it also
// needed; harmless here since every use on both sides is inside a function
// body, never read at module-evaluation time.
export const START_MODE_KEY = 'higglehaven.startMode';
// #635's own preview is reached via a reload the same way Shop/Build/Sell
// switch (see START_MODE_KEY's own comment above) — this carries which
// saved layout to load across that reload, since START_MODE_KEY itself
// only ever holds a bare mode name.
export const PREVIEW_SAVED_LAYOUT_ID_KEY = 'higglehaven.previewSavedLayoutId';
// #1150: same reload-carries-one-value shape as PREVIEW_SAVED_LAYOUT_ID_KEY
// above — the "My Lands" list's own "open for editing" link reaches a
// specific one of a builder's (possibly several — see
// resolveLandletId's own comment) owned landlets this way, since bootstrap()
// is the only place Build mode ever loads a landlet from.
export const BUILD_TARGET_LANDLET_ID_KEY = 'higglehaven.buildTargetLandletId';

// Declared here (rather than alongside the rest of Shop mode, much further
// down) because several Shop-specific pointer/keyboard event handlers
// declared well before the rest of Shop mode's own state gate on it — a
// `let` declared after those would be in its temporal dead zone the first
// time one of them ran. (#2552: animate() itself moved to world/scene.js
// and no longer reads this directly — see registerModeFrameUpdate's own
// comment — but plenty else in this file still does.)
export let shopActive = false;
// #2629: enterShopMode (its only writer, even before it moved) now lives in
// src/shop/mode.js -- an ES import binding is read-only from the importing
// side, so it needs this setter rather than a direct assignment, same shape
// setShopAvatarFacing's own below.
export function setShopActive(value) {
  shopActive = value;
  if (!value) closeAssistantChat(); // #3447: the assistant panel belongs to the Shop world
}

// #2559 (part of #2504/#2500's src/main.js module split, see #2503's
// design comment): Build mode's core editor internals -- gizmos/collision/
// snap/alignment/trim, undo/redo, measure mode, selection + outlines,
// low-stock/sold-out highlighting, clipboard, levels, sync state -- now
// live in src/build/scene.js. See that module's own comment for the
// owner-input item it leaves open (teardownBuildScene()) and for which
// pieces of this file it imports back (a temporary circular import, same
// shape as account/auth.js's/account/menu.js's own).
// #2559: see src/build/scene.js's own comment.
// Fixed bright daylight, always — no day-night cycle (docs/SPEC.md §1's
// "shared, compressed 4-hour cycle" is deliberately not implemented here
// for now: a builder shouldn't have to make their space look good in three
// different kinds of lighting, and a dark "night" phase read as ominous
// rather than the lighthearted, bright feel this world is going for). These
// values are the cycle's own former "daylight" keyframe — kept exactly so
// nothing about the lit look actually changes, only the fact that it never
// stops being this.
const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
scene.add(ambientLight);

const sunLight = new THREE.DirectionalLight(0xffffff, 1.2);
sunLight.position.set(20, 10, 30);
scene.add(sunLight);

// #2559: see src/build/scene.js's own comment.

// A template's appearance never changes after creation (there's no edit
// flow for its color), so a thumbnail rendered once this session is good
// for the rest of it — keyed by templateId rather than re-rendered every
// time the picker reopens or a new upload rebuilds the whole grid. The one
// exception is Save Size (#544): it can rescale/re-upload the model and
// always changes template.dimensions, both of which change what
// renderCatalogThumbnailNow's bounding-sphere framing actually renders —
// its own success handler deletes this template's cache entry before
// rebuilding the picker, so this cache would otherwise keep serving a
// stale pre-resize thumbnail for the rest of the session.
// Exported for src/catalog/picker.js (#2558) -- its own
// buildCatalogTemplateTile/buildCatalogPickerButtons read this same cache
// (also still used directly here, by Sell mode's own product-tile
// rendering and Save Size's cache-invalidation on resize).
export const catalogThumbnailCache = new Map();
// #327: the cheap stand-in visual embedding computed alongside each
// thumbnail render (computeThumbnailEmbedding below) — kept as its own
// map, not folded into catalogThumbnailCache's value, so that cache's
// existing dataUrl-in/dataUrl-out shape (relied on by every caller that
// only ever wanted the image) doesn't need to change.
// Exported for src/sell/mode.js (#2647) -- its own persistCatalogThumbnail/
// renderCatalogThumbnail call sites stay here (shared well beyond Sell
// mode), but that leaf's catalog-thumbnail-cache invalidation reads this.
export const catalogThumbnailEmbeddingCache = new Map();
const CATALOG_THUMBNAIL_SIZE = 128;
let catalogThumbnailCanvas = null;
let catalogThumbnailRenderer = null;
// Real thumbnail rendering awaits an actual model load (loadModelInstance),
// so overlapping calls could otherwise interleave through the one shared
// canvas/renderer below (mobile GPUs don't want a WebGL context per tile —
// same reasoning as the Seller modal's single shared preview canvas) and
// read back whichever render happened to finish last. Chaining every call
// onto this one queue serializes the actual render+readback work while
// still letting each caller await its own result independently.
let catalogThumbnailQueue = Promise.resolve();

// A flat swatch of the template's own color, shown immediately while the
// real render (which needs an async model load for anything with a
// modelUrl) is still in flight — closer to the real product than a blank
// or generic placeholder icon would be.
// Exported for src/catalog/picker.js (#2558) -- its own
// buildCatalogTemplateTile needs this same fallback swatch (also still
// used directly here, by Sell mode's own product-tile rendering).
export function solidColorDataUrl(color) {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  canvas.getContext('2d').fillStyle = color || '#999999';
  canvas.getContext('2d').fillRect(0, 0, 1, 1);
  return canvas.toDataURL();
}

async function renderCatalogThumbnailNow(template) {
  if (!catalogThumbnailCanvas) {
    catalogThumbnailCanvas = document.createElement('canvas');
    catalogThumbnailRenderer = new THREE.WebGLRenderer({
      canvas: catalogThumbnailCanvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    catalogThumbnailRenderer.setSize(CATALOG_THUMBNAIL_SIZE, CATALOG_THUMBNAIL_SIZE, false);
  }
  // Same instance shape showAxisPreview uses — origin, no crop, no
  // rotation — so this shows the product's real full-size appearance
  // (actual model/texture when it has one) the same way Build mode would.
  // #5027 (slice 3): the picture stands as the seller stood the product (metadata.orientation), the same angles a fresh
  // placement takes (src/build/placementRotation.js), so the catalog tile shows what a builder will get.
  const standing = placementRotation(template);
  window.__lastCatalogThumbnailRotation = { templateId: template.templateId, ...standing }; // e2e-only, as the other __last* hooks
  const previewObject = await createMeshForInstance({
    templateId: template.templateId,
    x: 0, y: 0, z: 0,
    rotationX: standing.rotationX, rotationY: standing.rotationY, rotationZ: standing.rotationZ,
    crop: {},
  });
  if (!previewObject) return null;

  // #5767: this picture has its own renderer, which cannot read the world renderer's baked sky; the copy gives it up and the
  // tile is drawn as it always was.
  releaseMetalEnvironment(previewObject);
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 0.8);
  sun.position.set(2, -3, 4);
  scene.add(sun);
  scene.add(previewObject);

  const box = new THREE.Box3().setFromObject(previewObject);
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(sphere.radius, 0.05);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100);
  camera.up.set(0, 0, 1);
  const dist = radius * 2.6;
  camera.position.set(dist * 0.75, -dist * 0.95, dist * 0.65);
  camera.lookAt(0, 0, 0);

  catalogThumbnailRenderer.render(scene, camera);
  const dataUrl = catalogThumbnailCanvas.toDataURL('image/png');
  // #327: computed from these exact pixels before disposeObject/before
  // this shared canvas could possibly be reused by a queued render for a
  // different template — see computeThumbnailEmbedding's own comment.
  const embedding = computeThumbnailEmbedding(catalogThumbnailCanvas);
  disposeObject(previewObject);
  return { dataUrl, embedding };
}

// #327 ("build the 3D Model > Flat image creation pathway," the owner's
// own direction on issue #327 after ruling out a second seller photo
// upload and server-side GLB rendering, which Workers can't do): a cheap
// stand-in visual embedding — issue #327's own goal is a stored embedding
// per product image, and its own text allows stubbing "whatever's
// cheapest to get the pipeline working end-to-end first... swap in a
// better model later." Downsampling the already-rendered thumbnail into a
// small grid of normalized RGB averages needs no embedding-model/provider
// choice (a real design decision this issue's comments explicitly left
// open) and is derived from actual rendered pixels, not a metadata
// stand-in like color/category/dimensions alone (which docs/API.md's own
// discussion on #327 treated as a worse fallback, not the goal).
const THUMBNAIL_EMBEDDING_GRID = 8;
// Takes anything drawImage accepts (a canvas for a just-rendered catalog
// thumbnail, or an <img> for #328's downloaded concept image below) so
// prompt mode's search query is computed the exact same way a product's own
// stored embedding was, rather than a second, subtly different formula.
// Exported for src/catalog/picker.js (#2558) -- its own prompt-mode search
// needs this same embedding formula on the generated concept image, so the
// query is computed identically to a product's own stored embedding.
export function computeThumbnailEmbedding(source) {
  const grid = document.createElement('canvas');
  grid.width = THUMBNAIL_EMBEDDING_GRID;
  grid.height = THUMBNAIL_EMBEDDING_GRID;
  const ctx = grid.getContext('2d');
  ctx.drawImage(source, 0, 0, THUMBNAIL_EMBEDDING_GRID, THUMBNAIL_EMBEDDING_GRID);
  const { data } = ctx.getImageData(0, 0, THUMBNAIL_EMBEDDING_GRID, THUMBNAIL_EMBEDDING_GRID);
  const embedding = [];
  for (let i = 0; i < data.length; i += 4) {
    embedding.push(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255);
  }
  return embedding;
}

// Exported for src/catalog/picker.js (#2558) -- its own
// buildCatalogPickerButtons needs this same render-or-cached-fetch call.
export function renderCatalogThumbnail(template) {
  if (catalogThumbnailCache.has(template.templateId)) {
    return Promise.resolve(catalogThumbnailCache.get(template.templateId));
  }
  // #1446: renderCatalogThumbnailNow can genuinely reject (e.g. a
  // SecurityError from a tainted canvas on a model whose texture lacks
  // CORS headers) -- caught here, once, so neither of this function's two
  // internal .then()s nor either of its callers need their own catch.
  // Degrades the same way a null previewObject already does: no thumbnail,
  // same error-logging style persistCatalogThumbnail's own catch uses.
  const result = catalogThumbnailQueue.then(() => renderCatalogThumbnailNow(template)).catch((err) => {
    console.error('renderCatalogThumbnail: could not render a thumbnail for', template.templateId, err);
    return null;
  });
  catalogThumbnailQueue = result.then(() => {}); // keep the queue alive even if one template's render fails
  result.then((rendered) => {
    if (rendered) {
      catalogThumbnailCache.set(template.templateId, rendered.dataUrl);
      catalogThumbnailEmbeddingCache.set(template.templateId, rendered.embedding);
    }
  });
  return result.then((rendered) => rendered?.dataUrl ?? null);
}

// #327: persists the client-rendered thumbnail (plus its embedding) to
// the server so later page loads/sessions get a real stored image instead
// of needing to load and render this template's full GLTF model again,
// and so a future embedding-similarity search (#329, not built yet) has
// something to query against. Best-effort and never awaited by its
// callers — a failure here shouldn't block or surface an error for
// whatever product-creation/edit flow triggered it, since the picker
// already works fine off the client-rendered dataUrl either way.
//
// Self-found audit fix, no issue: two calls for the same template (e.g.
// a resize immediately followed by another, before the first call's own
// upload has finished — nothing else here serializes persistCatalogThumbnail
// itself, only the render step via catalogThumbnailQueue) used to just
// both `await uploadCatalogTemplateThumbnail(...)` and unconditionally
// assign the result, so whichever response happened to land last — not
// necessarily the one from the more recent render — won. A slow response
// from a now-stale render could overwrite a newer one that already landed,
// leaving template.imageUrl (and the server's own stored copy) pointing at
// an outdated thumbnail. Same supersede-guard idiom as uploadFlowToken
// above, just keyed per templateId since persistCatalogThumbnail calls for
// different templates run independently and shouldn't block each other.
const catalogThumbnailPersistTokens = new Map(); // templateId -> generation of the most recently started call
// Exported for src/catalog/upload.js (#2557) -- its own
// handleUploadDimensionsStep needs this same fire-and-forget call.
export async function persistCatalogThumbnail(template) {
  const generation = (catalogThumbnailPersistTokens.get(template.templateId) || 0) + 1;
  catalogThumbnailPersistTokens.set(template.templateId, generation);
  try {
    const dataUrl = await renderCatalogThumbnail(template);
    if (!dataUrl) return;
    const embedding = catalogThumbnailEmbeddingCache.get(template.templateId) || null;
    const imageUrl = await uploadCatalogTemplateThumbnail(template.templateId, { imageDataUrl: dataUrl, embedding });
    // A newer call already started (and may have already written its own,
    // more current result) — don't let this now-stale response regress it.
    if (catalogThumbnailPersistTokens.get(template.templateId) === generation) {
      template.imageUrl = imageUrl;
    }
  } catch (err) {
    console.error('persistCatalogThumbnail: could not persist a thumbnail for', template.templateId, err);
  }
}

// #2557: the Upload-model modal (shared between Build's catalog picker and
// Sell's product list) now lives in src/catalog/upload.js — see that
// module's own comment for its dependency notes, including why it in turn
// imports several Build/Sell-internal pieces back from this module (a
// temporary circular import, same shape claim/flow.js's and account/auth.js's
// own already use). dimensionsChanged is imported back from it here because
// the Seller modal's own "Save size" resize handler below needs this exact
// same check, not just this modal's own handleUploadDimensionsStep.
import { dimensionsChanged } from './catalog/upload.js';
import { placementRotation } from './build/placementRotation.js';
import { promptBundleName } from './ui/bundleNameModal.js';
import { showNotice } from './ui/noticeModal.js';
import { watchLazyParts } from './ui/lazyPartFailed.js';
import { openTextNoteModal } from './ui/textNoteModal.js';
import './ui/copyableErrors.js'; // #3303: record modal error lines for bug reports
import { captureSwitchSnapshot } from './ui/switchSnapshot.js'; // #3873: the world kept on screen across a mode switch's reload
import { beginBudModeSwitch } from './ui/bud.js'; // #3649: the bud (the interface folds into one petal menu, #3648)
import './ui/helpLeaf.js'; // #3762: the "?" leaf (how to move, how higglehaven works, the manuals, Ask an assistant)
import './build/budPetals.js'; // #3690: Build's Undo/Redo pair petal and Levels leaf
import { watchScrollingPanels } from './ui/scrollFadePanels.js'; // #5023: scrolling modal panels fade their cut edge
import { startFirstVisitHints } from './ui/firstVisitHints.js'; // #3657: one quiet hint at a time the first time on a touch screen
import { createTouchOnControl } from './ui/touchOnControl.js'; // #5260: a touch that starts on a control belongs to the control, whatever another finger is doing
createTouchOnControl();
startFirstVisitHints();
watchScrollingPanels();
// #6055: a part fetched on first use (the Help manuals, the confirmation dialog, the order messages) that cannot be fetched is
// said in one notice with a reload offered; before, the tap did nothing.
watchLazyParts({ win: window, showNotice, reload: () => window.location.reload() });

// #2558: the catalog/bundle picker modal (Build's add-item flow, "prompt
// mode" concept-image search, and the bundle picker's own tabs/rename/
// share/delete) now lives in src/catalog/picker.js — see that module's own
// comment for its dependency notes, including why it in turn imports
// several Build-internal pieces back from this module (a temporary
// circular import, same shape the other extracted modules above already
// use). addItemBtn/buildCatalogPickerButtons/closeCatalogPicker/
// openCatalogPickerForPick/renderBundlePicker/bumpBundlePickerLoadToken are
// imported back from it here because main.js's own Backup chain panel and
// Save bundle/bundle-list-refresh call sites (not yet extracted) still
// need them.
import {
  addItemBtn, buildCatalogPickerButtons, closeCatalogPicker,
  openCatalogPickerForPick, renderBundlePicker,
  bundlePickerLoadToken, bumpBundlePickerLoadToken, loadBundlesIntoPicker,
} from './catalog/picker.js';

// #2330: mirrors worker/index.js's own MAX_MONEY_CENTS -- the ceiling
// nonnegativeInteger()/optionalInteger() enforce on every dollar-amount
// field server-side. Checked client-side at every price/bid input (same
// "surface a friendly message, not the raw server one" reasoning #1922
// already established for the Start Auction form's duration field).
// Genuinely shared well beyond the Upload-model modal (Sell's own Edit
// Price panel, Start Auction form, auction bidding below) -- stays
// declared here rather than moving into src/catalog/upload.js (#2557),
// same reasoning #2614's own issue gives for the identical worker-side
// const. Exported for that module to import back.
export const MAX_MONEY_CENTS = 100_000_000;

// Seller product management: lets a seller mark their own uploaded
// products extensible (see extensibleAxes) after the fact — the upload
// flow itself doesn't ask, since cutting something down to fit is a need
// that only shows up once a builder is actually trying to place it. Still
// no real accounts (see docs/API.md's "Sellers" section) — "mine" means
// sellerId matches this session's active seller identity (a genuinely
// separate roster from builders, not reused from one), falling back to
// any unclaimed (sellerId-less) custom upload so products created before
// sellers existed as their own concept — like a real scanned model
// uploaded before this feature — are still reachable here instead of
// stuck unmanageable.
// #2647 (leaf of #2562, see that issue and #2503's design comment): Sell
// mode's product management (seller-modal chrome, Manage/List views,
// resize preview, per-row save panels) now lives in src/sell/mode.js.
// resetSellerView is a setter for enterSellMode's own
// `sellerActiveView = 'manage'` below -- that binding is module-private
// there now.
import {
  sellerModalEl, closeSellerModal, renderActiveSellerView, hasDuplicateProductName,
  AXIS_ARROW_COLORS, openSellerModal, myProducts, updateSellerViewToggleUI,
  focusSellerManageRow, renderSellerFeedbackSummary, resetSellerView, recordSellFeedbackSample,
} from './sell/mode.js';

// #2565 (leaf of #2504/#2500's src/main.js module split): the Settings
// modal's chrome/dispatcher/General tab, plus each per-mode section, now
// live in src/settings/modal.js, src/shop/mode.js, src/build/scene.js, and
// src/sell/mode.js -- see settings/modal.js's own header comment for the
// full breakdown. trimUnitLabelEls stays declared here: it also needs this
// unconditional initial paint at load (independent of Settings ever being
// opened), and settings/modal.js's own refreshUnitDisplays imports it back
// from here for its own repaint.
export const trimUnitLabelEls = [...document.querySelectorAll('.trim-unit-label')];
// Only the static unit suffix needs painting at load — updateTrimLengthInput()
// depends on selectedMeshes, declared further below, and no-ops correctly
// (there's nothing selected yet) once that's ready.
for (const el of trimUnitLabelEls) el.textContent = unitSuffix();

// #1940: the Stripe-onboarding dobDay input's own max was a fixed 31
// regardless of dobMonth -- Feb 30, Apr 31, etc. passed client validation.
// new Date(Date.UTC(year, month, 0)) is day 0 of the following month, i.e.
// the last real day of `month` (1-indexed, matching dobMonth's own values).
// Exported for src/build/scene.js's/src/sell/mode.js's own Stripe-onboarding
// forms (#2565) -- genuinely shared beyond either, stays here rather than
// moving with either one.
export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// #1492: used to build the string manually via a template literal, which
// never inserts a thousands separator -- unlike formatDollarsForPriceInput
// below, the one money formatter in this file that already used
// toLocaleString. A real amount like TAX_REPORTING_THRESHOLD_CENTS
// ($20,000) rendered as "$20000.00".
export function formatHiggles(cents) {
  return formatCents(cents);
}

// A catalog template's own priceCents (docs/API.md's "Catalog templates")
// is a real-world USD price a shopper would pay for the product — a
// distinct concept from higgles (the platform's internal commission
// currency, formatHiggles above) even though the cents-to-dollars math is
// identical, so this stays its own named helper rather than reusing that
// one.
// Exported for src/catalog/upload.js (#2557) -- its own
// handleUploadDimensionsStep needs this same formatter for its price-ceiling
// error message.
export function formatPriceCents(cents) {
  return formatCents(cents);
}

// N50: the price fields (upload wizard + Seller "Edit price") let the
// seller type a price in whatever format they like — plain digits, a
// leading $, thousands commas — and reformat it to a consistent
// "$123,456.78" display once they leave the field, rather than forcing a
// bare-number native <input type=number> with an "e.g. 12.99" placeholder.
// Parsing strips the cosmetic $/, characters back out so the existing
// submit-time validation still sees a plain number.
// Exported for src/catalog/upload.js (#2557) -- its own upload-price field
// needs these same two parse/format helpers, per this comment's own note
// above ("the price fields (upload wizard + Seller Edit price)").
export function parsePriceInputDollars(raw) {
  const cleaned = String(raw).trim().replace(/[$,]/g, '');
  return cleaned === '' ? NaN : Number(cleaned);
}
export function formatDollarsForPriceInput(dollars) {
  return dollars.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

// Mirrors worker/index.js's own DIGITAL_GOOD_DISCLAIMER_TEXT (docs/SPEC.md
// §4's "clear higglehaven-controlled disclaimer") — kept as a second copy
// here rather than fetched from the server, since it's small, static, and
// needed synchronously while building each seller-row's DOM. Keep the full
// sentences, not an abbreviation: this same constant backs productInfoText's
// shopper-facing disclaimer (the actual compliance surface this section of
// spec is about), not just the seller-panel dropdown label below.
// Exported for src/sell/mode.js (#2647) -- its own digital-good save panel
// needs this same lookup; genuinely shared beyond Sell mode (Shop's own
// product display reads it too), so it stays here rather than moving.
export const DIGITAL_GOOD_DISCLAIMER_TEXT = {
  'gift-card': 'This is a digital gift card to a real business, delivered as a code — not a physical product.',
  'art-file': 'This is a digital art or print file, delivered as a download — not a physical product.',
  'software-tool': 'This is a higglehaven-ecosystem software tool, delivered as a download or activation — not a physical product.',
  'avatar-model': 'This is an avatar model, delivered as an equippable product — not a physical product.',
};

// Only one gizmo is ever attached at a time. Showing both simultaneously
// was tried first and rejected: the rotate ring and the translate handles
// can occupy the same screen pixels at some angles/zoom levels, and each
// TransformControls instance hit-tests independently, so a single drag
// could trigger both at once (move AND rotate from one gesture). A mode
// toggle — the same convention Blender/Unity use — avoids that outright.
// #2559: see src/build/scene.js's own comment.
const saveBundleBtn = document.getElementById('save-bundle-item');
// #2560: communitySignBtn/communityCalendarBtn/backupChainBtn and the
// modals they open now live in src/build/metadataModals.js.

// Save bundle persists the current selection's relative arrangement to the
// backend (see relativeItemsForMeshes) so it can be stamped down again
// later — in a different session, or on a different landlet entirely —
// rather than only living in this session's in-memory clipboard the way an
// ordinary Copy does.
saveBundleBtn.addEventListener('click', async () => {
  if (selectedMeshes.size === 0) return;
  const meshes = [...selectedMeshes];
  // #2761: one themed modal now covers both the name prompt and the
  // "who can place it" choice (public by default, the owner's 2026-11-09
  // ruling on #3323/#3326, so the public radio starts selected) — replacing what
  // used to be a native prompt() immediately followed by a native
  // confirm().
  const result = await promptBundleName({ title: 'Name this bundle', showShare: true });
  if (!result) return;
  const { name, shared } = result;
  saveBundleBtn.disabled = true;
  try {
    const bundle = await createBundle({ name, items: relativeItemsForMeshes(meshes), shared });
    // #1831: bumps bundlePickerLoadToken so this local, already-up-to-date
    // mutation can't later be clobbered by a slower, now-stale concurrent
    // fetch (e.g. Build mode's own deferred initial bundles load) landing
    // after and overwriting it — same guard rename/share/delete already use.
    bumpBundlePickerLoadToken();
    myBundles.unshift(bundle);
    // #1873: read the server's own `bundle.shared`, not the local `shared`
    // variable this click computed -- on a same-key resubmit after a lost
    // response with a different sharing answer, the server may have
    // returned a stale row whose actual `shared` column disagrees with
    // what this click just asked for.
    if (bundle.shared) communityBundles.unshift(bundle);
    renderBundlePicker();
    const count = meshes.length;
    let statusMessage = `Saved "${bundle.name}" (${count} product${count === 1 ? '' : 's'})`;
    // #2765: saving a bundle also groups the selected items in place, not
    // just the bundle *definition* createBundle persisted above — same
    // groupInstancesRemote mechanism #2764's own Group button
    // (src/build/scene.js) uses. Skipped when there's nothing to group (a
    // lone item), same as groupBtn's own min-size guard.
    //
    // #3327: the saved-from instance becomes *linked* to the bundle just
    // saved, so a later edit of the template can reach it. That is the same
    // request that groups: it is sent even when the selection is already one
    // group (the server re-mints the group id over the same members), since
    // an unlinked group still needs the link. A lone item has no group to
    // link and stays an ordinary item.
    if (meshes.length >= 2) {
      try {
        const { groupId, bundleId: linkedBundleId } = await groupInstancesRemote(
          meshes.map((mesh) => mesh.userData.instanceId),
          { bundleId: bundle.bundleId },
        );
        for (const mesh of meshes) {
          mesh.userData.groupId = groupId;
          mesh.userData.bundleId = linkedBundleId;
        }
      } catch (groupErr) {
        // The bundle itself already saved successfully above — that's the
        // primary, already-expected action, so a grouping failure doesn't
        // roll it back or block the success message, only appends to it.
        console.error('Bundle saved, but could not group its products:', groupErr);
        statusMessage += ' (couldn\'t bundle the products in place)';
      }
    }
    setProductInfo(statusMessage);
    setTimeout(updateSelectionUI, 1200);
  } catch (err) {
    console.error('Could not save bundle:', err);
    setProductInfo(err.message || 'Couldn\'t save bundle.');
  } finally {
    saveBundleBtn.disabled = false;
  }
});

// #2560: the sign-post/calendar-event/backup-chain metadata modals
// now live in src/build/metadataModals.js -- see that module's own
// comment for its dependency notes.

// #2559: see src/build/scene.js's own comment.
renderer.domElement.addEventListener('click', (event) => {
  if (consumeAxisTapClick()) return; // #4414: that was a tap on an arrow of the movement axes
  if (pointerDownPos) {
    const dx = event.clientX - pointerDownPos.x;
    const dy = event.clientY - pointerDownPos.y;
    if (Math.hypot(dx, dy) > CLICK_DRAG_THRESHOLD_PX) return;
  }
  // Any genuine tap into the world — whether it selects a product or hits
  // empty ground — means the builder has moved on from the add-item flow,
  // so the catalog picker (if left open) should collapse either way.
  closeCatalogPicker();
  raycaster.setFromCamera(ndcFromEvent(event), camera);

  // #540: Sell mode's showcase array is read-only browsing, not editing —
  // no measure/placement/gizmo modes ever run here (those are Build-only
  // flows never triggered while currentMode is 'sell'), so this branches
  // off before any of that rather than needing each of those checks below
  // to separately account for it. A hit blooms that product's card (#3702); a miss puts the card away.
  if (currentMode === 'sell') {
    if (consumeSellerRingClick()) return; // #5277: that was a press on a rotation ring, not on the ground
    const hits = raycaster.intersectObjects(sellerShowcaseMeshes, true);
    const hitRoot = hits.length > 0 ? findRootSellerShowcaseMesh(hits[0].object) : null;
    // #3702: a tap on a product blooms its card beside it (Rename, Price, Delete, More); a tap on
    // empty ground puts the card away. My products is the bud's petal, and the card's More.
    if (hitRoot) openSellerProductCard(hitRoot);
    else closeSellerProductCard();
    return;
  }

  if (measureMode) {
    // #5285: a press that had two fingers down at any moment was a pinch or a pan, not a tap: it neither places a point nor
    // starts the measurement over.
    if (!measureTapIsSteady()) return;
    // A drag that grabbed and moved an endpoint (see the pointerdown/
    // pointermove handlers above) can still land under CLICK_DRAG_THRESHOLD_PX
    // and fire this native 'click' too — without this guard it would be
    // read as "place a new point right here," undoing the drag that had
    // just finished.
    if (measureMarkerWasDragged) {
      setMeasureMarkerWasDragged(false);
      return;
    }
    handleMeasureClick();
    return;
  }

  if (pendingPlacement) {
    handlePlacementClick();
    return;
  }

  // recursive: true, since a model's own geometry sits on nested child
  // meshes (see loadModelInstance) rather than directly on the top-level
  // Object3D pushed into productMeshes.
  const hits = raycaster.intersectObjects(productMeshes, true);
  let hitRoot = hits.length > 0 ? findRootProduct(hits[0].object) : null;
  // #4201: a tap on a removed item's ghost opens the Removed products list at its row.
  const ghostId = removedGhostUnderRay();
  if (ghostId) {
    openRemovedItemsAt(ghostId);
    return;
  }
  // #4489: a tap that hits nothing still selects a small item right beside it (a finger is wider than a far-off brick).
  if (!hitRoot) hitRoot = smallItemNearTap(event.clientX, event.clientY);
  if (multiSelectMode) {
    if (hitRoot) toggleInSelection(hitRoot);
  } else {
    selectOnly(hitRoot);
  }
});

// #2559: see src/build/scene.js's own comment.

// requireLogin/requireVerification (login/signup, age+card verification
// gate) now live in src/account/auth.js — see that module's own #2554
// comment. ensureBuilderIdentity/ensureSellerIdentity/ensureShopperIdentity
// (and their flow-promise guards, and resetIdentityFlowPromises) now live
// in src/account/identity.js — see that module's own #2555 comment.

// #1602: generic "?" info-tooltip toggle -- reveals a popup of explanatory
// text next to the control it describes, instead of that text sitting
// inline and permanently taking up space (the owner's own complaint about
// #upload-hint/#upload-dimensions-hint). One delegated listener covers
// every .info-tooltip-btn/.info-tooltip-popup pair (present or future),
// unlike the one-off #level-menu-toggle/#account-menu-toggle wiring in
// src/account/menu.js, since this pattern is meant to be dropped in
// anywhere, not just at one fixed spot.
document.addEventListener('click', (event) => {
  const clickedBtn = event.target.closest('.info-tooltip-btn');
  document.querySelectorAll('.info-tooltip-btn[aria-expanded="true"]').forEach((openBtn) => {
    if (openBtn === clickedBtn) return;
    const openPopup = document.getElementById(openBtn.getAttribute('aria-controls'));
    if (openPopup?.contains(event.target)) return; // selecting text inside the popup itself shouldn't close it
    openBtn.setAttribute('aria-expanded', 'false');
    openPopup?.setAttribute('hidden', '');
  });
  if (!clickedBtn) return;
  const popup = document.getElementById(clickedBtn.getAttribute('aria-controls'));
  if (!popup) return;
  const expanding = popup.hasAttribute('hidden');
  clickedBtn.setAttribute('aria-expanded', String(expanding));
  popup.toggleAttribute('hidden', !expanding);
});

// Real login (docs/API.md's "Authentication") — now the sole way a
// builder/seller identity is established (see ensureBuilderIdentity/
// ensureSellerIdentity above, migrations/0054_link_builders_sellers_to_users.sql).
// currentAuthUser, the #auth-modal login/signup/verify flow, session
// reset, and authInitPromise now live in src/account/auth.js — see that
// module's own #2554 comment. This standalone IIFE stays here: unlike
// authInitPromise, it's explicitly independent of this browser's own
// login/session state (see its own comment).
// #454: a buyer confirming delivery has no account here at all (see
// "Simulated purchases") — this link works purely off the unguessable
// token in the URL, entirely independent of src/account/auth.js's
// authInitPromise (which is specifically about this browser's own
// login/session state, never relevant to whichever purchase this token
// identifies). Handled separately, at module load, rather than folded
// into that promise.
(async () => {
  const params = new URLSearchParams(location.search);
  const confirmToken = params.get('confirmDelivery');
  if (!confirmToken) return;
  history.replaceState(null, '', location.pathname);
  try {
    await confirmPurchaseDelivery(confirmToken);
    // #3359: an in-app notice, not alert() -- a browser that suppresses native
    // dialogs drops alert() without a trace, and this visitor has no account
    // to look the result up in afterwards.
    await showNotice({
      title: 'Delivery confirmed',
      message: 'Thank you! The seller can now be paid for this order.',
    });
  } catch (err) {
    await showNotice({
      title: "Couldn't confirm delivery",
      message: err.message || 'This delivery-confirmation link is invalid or has expired.',
    });
  }
})();

// #2556 (part of #2504/#2500's src/main.js module split, see #2503's
// design comment for the full dependency map): the notifications/
// friends/DM/my-lands account-menu chrome now lives in
// src/account/menu.js — see that module's own comment for its
// dependency notes. refreshNotificationsBadge/refreshFriendsBadge/
// refreshDmBadge (still called directly from this file after Shop/
// Sell/layout-preview mode entry and the seller Edit size save flow)
// are imported back above.

// Shop: a visitor mode reached straight from the builder-choice screen, no
// identity needed, since visiting doesn't build or claim anything. Unlike
// the claim flyover (a separate small canvas/renderer showing a top-down
// map you tap to select a plot), Shop is full-screen continuous flight
// through the real world using the *same* scene/camera/renderer the
// builder view uses — reused rather than duplicated, partly to avoid
// fighting mobile browsers' low limit on simultaneous WebGL contexts, and
// partly because "the same ground/instance data, seen from a moving
// camera" is genuinely the same rendering problem the builder scene
// already solves for one landlet, just for many at once.
//
// Every landlet has an absolute world position (center_x_m/center_y_m);
// every placed instance's x/y is local to its own landlet (see
// docs/API.md) — so an instance's true position here is
// landlet.center + instance.(x,y). Each landlet gets a THREE.Group
// positioned at that center, and its instances are added as children at
// their ordinary local coordinates, so nothing about createMeshForInstance
// itself needs to know Shop mode exists.
// Exported for src/shop/mode.js's own enterShopMode (#2629) -- a reverse
// import, same shape as the other Shop DOM consts below.
export const shopStatusEl = document.getElementById('shop-status');
export const shopLastLocationBtn = document.getElementById('shop-last-location-btn');
// #3650: the sticks and the fly button are gone (moving is done by touching the
// world, src/shop/worldGestures.js); what remains of "the Shop controls are up"
// is this flag on <body> (the voice button and the assistant panel read it, and
// so do the e2e tests). #3769: the flying arrows are gone too (height follows the view).
export function setShopControlsVisible(visible) {
  document.body.classList.toggle('shop-ready', visible);
  // #4602: where "ships to me" is judged from, read once so the world can dim what does not ship (no-op when signed out).
  if (visible && currentAuthUser) loadShippingDestination(fetchShippingDestination);
}
// #2624: wires up the world gestures (#3650)/the
// last-location click -- deferred into a function call (rather than left
// as shop/flightMovement.js's own top-level side effects) so it runs after
// the DOM consts just above are actually initialized; see that module's
// own comment on initShopFlightInputBindings for the TDZ this avoids.
initShopFlightInputBindings();
// Exported for src/shop/mode.js's own unloadShopLandletInstances (#2629) --
// a reverse import, same shape as the other Shop DOM consts above.
export const shopSignHintEl = document.getElementById('shop-sign-hint');
export const shopCalendarHintEl = document.getElementById('shop-calendar-hint');
const refundPolicyCloseBtn = document.getElementById('refund-policy-close-btn');

// A flat, neutral gray for "claimed" reads as concrete/asphalt — a jarring,
// cold clash against this world's warm cream-and-green palette (see
// :root's --pill-rgb/--panel-rgb/--brand-green in index.html) every other
// bit of chrome uses. A warm tan instead reads as cleared/settled ground
// (tilled earth, a building's footprint) while staying clearly distinct
// from greenbelt's green and generating's amber.
// Exported for src/shop/mode.js's own enterShopMode (#2629), same reverse
// import shape as plotColorKeyForLandlet's own below.
export const SHOP_PLOT_COLORS = { greenbelt: 0x6ca42e, claimed: 0xc2a878, generating: 0xd99a3f, water: 0x4a9bd1 };

// #220 (sub-issue of #206, docs/SPEC.md §1's "Water cannot be owned"): a
// landlet's landType (worker/earthCurvature.js's sibling module,
// worker/index.js's #218) is orthogonal to its lifecycle status — a water
// landlet still carries status: 'greenbelt' (see migrations/0064's own
// comment for why) so it never falls through either palette's lookup as
// "unknown," but it must never render or behave like ordinary available
// greenbelt. Every per-plot color/affordance lookup goes through this
// instead of reading `.status` directly, so a water landlet always resolves
// to each palette's own 'water' entry regardless of its underlying status.
export function plotColorKeyForLandlet(landlet) {
  return landlet.landType === 'water' ? 'water' : landlet.status;
}
// #1176: the "Go to last location" button's own fade in/out — same
// duration both ways, applied via CSS transition (#shop-last-location-btn
// in index.html), not JS-driven opacity.
const SHOP_LAST_LOCATION_BUTTON_FADE_S = 0.4;
// docs/SPEC.md's 500m flight ceiling assumes a much taller sky than this
// world's current wall/dome backdrop was ever built for (SHOP_WALL_HEIGHT_M
// + a dome that only grows reactively to clear tall builds — see
// growShopDomeIfNeeded — nowhere close to 500m by default). Capping flight
// to the same dynamic dome ceiling the camera itself already respects
// (clampShopCameraHeight) is a deliberate scope boundary for this pass,
// not an attempt at the literal number — genuinely extending the dome to a
// real 500m sky is its own separate visual-design task.
// Tighter than the old free-fly camera's own 0.47*PI (~85deg) — that
// figure let a bodiless camera look almost straight up/down freely, but
// this third-person rig swings the camera up and over the avatar's own
// head the more it looks down (see positionShopCamera), so an equally
// steep pitch here would swing the camera into a near-fully-overhead,
// disorienting god's-eye view. 0.35*PI (~63deg) still allows looking well
// down at your own feet or up at a tall build without reaching that
// extreme.
export const SHOP_MAX_PITCH = Math.PI * 0.35;
// The avatar's own body proportions (docs/SPEC.md §2's default avatar —
// see createShopAvatar), all in meters, hip-up from the ground the avatar
// group's own origin sits on:
export const SHOP_AVATAR_LEG_LENGTH_M = 0.86;
export const SHOP_AVATAR_LEG_RADIUS_M = 0.075;
export const SHOP_AVATAR_HIP_WIDTH_M = 0.12;
export const SHOP_AVATAR_TORSO_LENGTH_M = 0.5;
export const SHOP_AVATAR_TORSO_RADIUS_M = 0.17;
export const SHOP_AVATAR_ARM_LENGTH_M = 0.6;
export const SHOP_AVATAR_ARM_RADIUS_M = 0.055;
export const SHOP_AVATAR_SHOULDER_WIDTH_M = 0.23;
export const SHOP_AVATAR_HEAD_RADIUS_M = 0.14;
// docs/SPEC.md §2's collision numbers ("a 2-foot-diameter hard barrier"),
// reused here for shopper-vs-placed-item collision (the item-collision half
// of "Shopper collision still prevents walking through items" — Build
// mode's own item-vs-item collision, above, never covered this since Shop
// mode's multi-landlet shopLandlets map isn't part of productMeshes).
// Approximated as a small square rather than a true circle so the existing
// footprintCorners/footprintsOverlap SAT helpers (built for box-vs-box) can
// be reused as-is instead of writing separate circle-vs-polygon math.
export const SHOP_AVATAR_COLLISION_HALF_M = 0.3;
export const SHOP_AVATAR_HEIGHT_M = SHOP_AVATAR_LEG_LENGTH_M + SHOP_AVATAR_TORSO_LENGTH_M + SHOP_AVATAR_HEAD_RADIUS_M * 2;
// #1588: opt-in setting — when on, free-look (shopYaw) eases back toward
// the avatar's own facing (shopAvatarFacing) whenever the shopper isn't
// actively steering the right stick, instead of the two staying fully
// independent forever. Deliberately much slower than
// SHOP_AVATAR_TURN_EASE_PER_S's near-instant body turn: the owner's own
// requirement was that this read as a smooth re-center (Dysmantle cited
// as the UX precedent), never a snap.
// Where the third-person camera orbits around — roughly head height, not
// the very top of the head, so looking straight ahead frames the avatar
// low in frame rather than staring at the back of its skull.
export const SHOP_CAMERA_ANCHOR_HEIGHT_M =
  SHOP_AVATAR_LEG_LENGTH_M + SHOP_AVATAR_TORSO_LENGTH_M + SHOP_AVATAR_HEAD_RADIUS_M * 0.6;
// #1091: a custom equipped avatar (createCustomShopAvatar) can be any real
// size, not the default body's own fixed proportions — this ratio (anchor
// height as a fraction of total height, derived from the default body's own
// two constants above) lets positionShopCamera scale the anchor to a custom
// avatar's measured height instead of just reusing the default's absolute
// SHOP_CAMERA_ANCHOR_HEIGHT_M, while staying exactly equivalent to today's
// behavior for the default avatar itself.
export const SHOP_CAMERA_ANCHOR_HEIGHT_RATIO = SHOP_CAMERA_ANCHOR_HEIGHT_M / SHOP_AVATAR_HEIGHT_M;
// A full walk-cycle swing (hip/shoulder pivot, radians) at a full run;
// scales down toward 0 as the joystick's own deflection (and thus speed)
// drops toward a stand-still — see updateShopAvatarPose.
export const SHOP_AVATAR_SWING_AMPLITUDE_RAD = 0.55;
// Radians/second the walk-cycle phase advances at a full run; scales down
// with speed the same way the swing amplitude does, so a slow walk cycles
// its legs slower as well as with a smaller swing, not just a smaller one.
export const SHOP_AVATAR_CYCLE_SPEED_RAD_S = 7;
// How fast the avatar's swing amplitude eases toward its current target
// (moving vs. stopped) each frame — see updateShopAvatarPose.
export const SHOP_AVATAR_SWING_EASE_PER_S = 8;
export const SHOP_AVATAR_ANIM_CROSSFADE_S = 0.25;
// docs/SPEC.md §2's "context-aware idle state machine ... after inactivity,
// with randomization" — see updateShopAvatarIdle. This pass only covers
// "stand" (a subtle randomized weight-shift sway + occasional head turn);
// "sit"/"lean" need a real interaction-target system (e.g. a chair prop
// with an occupancy slot) that doesn't exist yet.
export const SHOP_IDLE_DELAY_S = 3; // no movement input for this long before idle sway starts easing in
export const SHOP_IDLE_BLEND_PER_S = 0.6; // how fast idle sway eases in/out (in on stillness, out the instant movement resumes)
// docs/SPEC.md §2's "stationary-too-long triggers an AFK indicator" — a
// floating label above the avatar's own head (see makeSignPostSprite),
// visible on the player's own third-person avatar in Shop mode so it's
// directly self-testable. Deliberately much longer than SHOP_IDLE_DELAY_S:
// idle sway should read as "still paying attention," AFK should only show
// once that stops being a believable read — a minute-plus of true stillness.
export const SHOP_AFK_DELAY_S = 90; // no movement input for this long before the away state starts (no label: #4441)
export const SHOP_AFK_BLEND_PER_S = 0.6; // matches SHOP_IDLE_BLEND_PER_S's own feel — in on stillness, out instantly on movement
export const SHOP_IDLE_SWAY_AMPLITUDE_RAD = 0.035; // whole-body weight-shift, small enough to read as idle fidget, not a stagger
export const SHOP_IDLE_SWAY_PERIOD_MIN_S = 3.5;
export const SHOP_IDLE_SWAY_PERIOD_MAX_S = 6;
export const SHOP_IDLE_ARM_SWAY_AMPLITUDE_RAD = 0.05;
export const SHOP_IDLE_HEAD_TURN_MAX_RAD = 0.4; // a natural glance range, not a full look-behind
export const SHOP_IDLE_HEAD_TURN_INTERVAL_MIN_S = 2.5;
export const SHOP_IDLE_HEAD_TURN_INTERVAL_MAX_S = 5;
// #2478 (sub-issue of #2475): the seated pose. No knee joint on this
// primitive rig (createShopAvatar's own comment -- each leg is one rigid
// hip-to-foot cylinder), so "sitting" is approximated as the whole leg
// swinging forward from the hip toward horizontal, same single-joint
// simplification the walk cycle already uses -- not a full right angle, so
// the silhouette doesn't read as the legs sticking straight out stiff.
export const SHOP_SIT_LEG_ROTATION_RAD = (Math.PI / 2) * 0.88;
// Forearms resting toward the lap rather than hanging straight down —
// gentler than the legs' own rotation since there's no elbow to bend
// either and a full 90 degrees would plant the hands on the floor instead.
export const SHOP_SIT_ARM_ROTATION_RAD = (Math.PI / 2) * 0.55;
export const SHOP_IDLE_HEAD_TURN_EASE_PER_S = 1.5;
// docs/SPEC.md §1's "vertical chunk-loading uses the same near/middle/far
// LOD banding as horizontal distance" (#171, sub-issue of #167's vertical-
// construction tracking) still has nothing built for it, but the two
// blockers this was waiting on have each landed since: #169 (the Build-
// mode UI to add/remove/view a level) shipped — levels do render real
// geometry today (src/build/scene.js's renderLevelControls/addLevel/
// navigateToLevel) — and the horizontal case now has a real near/middle
// LOD band too (#2378, now #3416: world/models.js's attachInstanceTiers/
// setInstanceLodState swap a placed instance to a reduced version of its own
// model mid-distance rather than the old binary load/unload). Only the horizontal
// far-band panoramic-backdrop piece is still missing (#2377's remaining
// sub-issues) — the near/middle scheme this comment wanted to reuse for a
// vertical distance metric already exists, so vertical LOD banding itself
// is simply unclaimed work at this point, not blocked on either
// prerequisite.
// #2627: the SIGN_FADE_NEAR_M/SIGN_FADE_FAR_M/SIGN_INTERACT_RADIUS_M/
// SIGN_MAX_VISIBLE_POSTS constants (community signs/calendar/reviews, docs/
// SPEC.md §6) now live in src/shop/worldSprites.js.
// The world wall: an opaque ring standing at exactly the current world
// radius, tall enough that nothing generating out beyond it (still
// unclaimable — see the availability circle in docs/SPEC.md) is visible
// past the edge, and a matching radial clamp on the camera so it's a real
// boundary, not just a backdrop — the builder can never fly past it to see
// around it. A land straddling the boundary still shows whatever fraction
// of it sits inside — anywhere from a sliver to nearly the whole shape —
// which is the correct, intentional look here, not a bug to hide.
export const SHOP_WALL_HEIGHT_M = 60;
export const SHOP_DOME_CLEARANCE_MARGIN_M = 5;
// #2629: SHOP_WALL_MARGIN_M/SHOP_GROUND_HORIZON_COLOR/SHOP_HAZY_HORIZON_COLOR/
// SHOP_SKY_DOME_COLOR/SHOP_LANDLET_CULL_MARGIN_M and the (dead-write, never
// actually read) shopWallMesh field all moved to src/shop/mode.js wholesale
// -- nothing outside enterShopMode ever referenced any of them, even back
// when it still lived here.

// #2629: enterShopMode (the only writer of either, even before it moved)
// now lives in src/shop/mode.js -- setShopWorldRadiusM/setShopDomeMesh
// setters below, same shape setShopAvatarFacing's own further down.
export let shopWorldRadiusM = null;
export function setShopWorldRadiusM(value) {
  shopWorldRadiusM = value;
}
export let shopDomeMesh = null;
export function setShopDomeMesh(value) {
  shopDomeMesh = value;
}

export let shopAvatarFacing = 0;
// #2624: shop/flightMovement.js reassigns this in several places (turning
// to face movement, the spawn-orbit/"Go to last location" sequences) --
// an ES import binding is read-only from the importing side, so it needs
// this setter rather than a direct assignment, same shape world/state.js's
// own setCurrentMode etc. already established for cross-cutting state.
export function setShopAvatarFacing(value) {
  shopAvatarFacing = value;
}
// #1164 (sub-issue of #1161): the shopper's own currently-equipped avatar's
// skeleton signature (#1162), fetched once in enterShopMode alongside
// equippedAvatarModelUrl just below — null for the default procedural
// avatar or a logged-out/anonymous visit. shop/worldSprites.js's own
// productInfoText reads this (exported for that import) to show a
// compatibility note on an "animation"-category product's buy hint.
export let shopEquippedAvatarSkeletonSignature = null;
// #2629: enterShopMode (one of its two writers, the other being
// refreshEquippedShopAvatar's own assignment further down, which stays a
// direct same-module assignment) now lives in src/shop/mode.js -- needs
// this setter for its own writes, same shape setShopAvatarFacing's own
// above.
export function setShopEquippedAvatarSkeletonSignature(value) {
  shopEquippedAvatarSkeletonSignature = value;
}
// #2629: shopWorldObjects (ground meshes + the wild backdrop, disposed
// together on exit) moved to src/shop/mode.js wholesale -- nothing outside
// enterShopMode ever referenced it, even back when it still lived here.
// #2627: shopSigns/nearestActiveSign/shopCalendars/nearestActiveCalendar/
// shopReviews/shopTappedProduct/shopReviewHintsVisible/
// shopReviewHintsProduct/shopHighlightedProduct now live in
// src/shop/worldSprites.js — see that module's own header comment for its
// dependency notes, including the setNearestActiveSign/
// setNearestActiveCalendar/setShopTappedProduct/setShopReviewHintsVisible/
// setShopReviewHintsProduct/setShopHighlightedProduct setters this file
// uses below instead of reassigning that module's state directly.






// #2623: createShopAvatar/createCustomShopAvatar/
// shopAvatar(/setShopAvatar)/shopAvatarCollisionHalfM/shopAvatarHeightM/
// shopCameraAnchorHeightM/refreshEquippedShopAvatar now live in
// src/shop/avatar.js — see that module's own header comment for its
// dependency notes.

export const shopAvatarPosition = new THREE.Vector3(); // feet position, ground truth for both the mesh and the camera
// #3636 part 2: the assistant window asks how far she is (only meaningful in the Shop world, so
// NaN elsewhere: no walk is offered) and has the avatar taken to her.
setAssistantStandingHooks({
  distanceTo: (x, y) => (shopActive ? Math.hypot(shopAvatarPosition.x - x, shopAvatarPosition.y - y) : NaN),
  goTo: (target) => goToShopLocation(target),
});
// #1829: read-only counterpart to the teleport hook above -- lets a test
// confirm shopAvatarPosition actually changed (or didn't) after driving a
// real move through moveShopAvatarWithCollision below, same "always inert
// unless a test calls it" convention as every other window.__test* hook
// here.
window.__testShopAvatarPosition = () => ({ x: shopAvatarPosition.x, y: shopAvatarPosition.y, z: shopAvatarPosition.z });
// #1479: forces an immediate, synchronous load/unload decision rather than
// waiting on the next real requestAnimationFrame tick to notice a teleport
// on its own. window.__testTeleportShopAvatar's own comment above explains
// why a real tick "should" see the new position promptly -- true most of
// the time, but under heavy load a backgrounded/throttled RAF loop can
// stall for a while, and there's no reason to leave that window open when
// a test can make the decision land exactly when it wants it to. Always
// inert unless a test calls it, same convention as window.__testAvatarLoadDelayMs.
window.__testForceShopProximityCheck = () => {
  positionShopCamera();
  updateShopProximity({ wholeLodPass: true }); // #6063: all of the version choice now, not a piece a frame: tests read the result straight after
};
// #2996: forces refreshShopLandletRecordsIfNeeded's own periodic landlet
// re-sync to run right now rather than waiting on its real
// SHOP_RECORD_REFRESH_INTERVAL_MS gate — same "always inert unless a test
// calls it" convention as every other window.__test* hook here. Returns the
// underlying promise so a test can await it instead of polling for
// completion.
window.__testForceShopLandletRecordRefresh = () => refreshShopLandletRecordsNow();
// #3647: the lándlet the shopper is standing on right now (null on none), so a test can see that a record refresh never leaves a gap.
window.__testShopCurrentLandletId = () => currentShopLandletId();
// #2716: see setShopSkyElapsedSecondsForTest's own comment. Always inert
// unless a test calls it, same convention as every other window.__test* hook.
window.__testSetShopSkyElapsedSeconds = (seconds) => {
  setShopSkyElapsedSecondsForTest(performance.now(), seconds);
};
// #3396: how many placed items are built and in the scene across every loaded
// landlet, so an e2e test can tell when a big landlet has finished loading.
// Always inert unless a test calls it, same convention as the hooks below.
// #3402: e2e-only. What drawing the Shop scene costs right now: renders one
// frame and reads the draw calls and triangles that frame needed, plus how many
// batches of identical placements (drawn by shared instanced meshes) are live
// and the renderer's live geometry and texture counts, so a test can tell a
// landlet drawn as a few instanced meshes from one cloned mesh per item, and
// can tell an unload released what the batches held.
window.__testShopDrawStats = (options) => {
  // #4062: a version change dissolves over about 0.4 s with both versions drawn; the figures here are
  // the settled frame (the sets the books say), so a test does not read the two versions at once.
  // `{ settle: false }` reads the frame as it is, fades running.
  if (options?.settle !== false) settleAllBatchCrossfades();
  renderer.render(scene, camera);
  let batches = 0;
  let instancedMeshes = 0;
  let batchedPlacements = 0;
  // #3403: how many batched placements are drawn from each version of their model right now; the
  // three numbers plus batchEnclosed (left out of all of them, #4365) sum to batchedPlacements.
  const batchTiers = { full: 0, mid: 0, far: 0 };
  let batchEnclosed = 0; // #4365: placements left out of every set because their neighbours enclose them
  for (const entry of shopLandlets.values()) {
    batches += entry.batches.length;
    for (const batch of entry.batches) {
      instancedMeshes += batch.meshes.length;
      batchedPlacements += batch.handles.length;
      const counts = batchTierCounts(batch);
      for (const name of Object.keys(batchTiers)) batchTiers[name] += counts[name];
      batchEnclosed += batchHiddenCount(batch);
    }
  }
  const { render, memory } = renderer.info;
  return {
    drawCalls: render.calls, triangles: render.triangles,
    batches, instancedMeshes, batchedPlacements, batchTiers, batchEnclosed,
    geometries: memory.geometries, textures: memory.textures,
  };
};
// #4062: e2e-only. Whether a batch version change has dissolved (a fade is running) and how many have.
window.__testShopBatchCrossfades = () => batchCrossfadeStats();
// #4113 (e2e): placements showing a worse version than one farther from the avatar (an order the wall should improve in).
window.__testShopBatchOrderViolations = () => batchOrderViolations();
// #5845 (e2e and the live look): how large on screen the placements drawn in each version are (see batchTierSizes).
window.__testShopBatchTierSizes = () => batchTierSizes();
// #4113: e2e-only. The books' count of batched placements on each version right now, summed over every loaded
// landlet, without rendering a frame (window.__testShopDrawStats renders one), so a test can read it every frame
// while the avatar walks.
window.__testShopBatchTierCounts = () => {
  const counts = { full: 0, mid: 0, far: 0 };
  for (const entry of shopLandlets.values()) {
    for (const batch of entry.batches) {
      const batchCounts = batchTierCounts(batch);
      for (const name of Object.keys(counts)) counts[name] += batchCounts[name];
    }
  }
  return counts;
};
// #3404: e2e-only. Where a loaded placement is on screen (client pixels) and
// whether it is in front of the camera, so a test can tap exactly on it; and
// which placement the last tap resolved to.
window.__testShopScreenPointOfInstance = (instanceId) => {
  for (const entry of shopLandlets.values()) {
    const object = entry.objects.find((o) => o.userData.instanceId === instanceId);
    if (!object) continue;
    const p = object.getWorldPosition(new THREE.Vector3()).project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((p.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - p.y) / 2) * rect.height,
      ndcX: p.x, ndcY: p.y, inFront: p.z > -1 && p.z < 1,
    };
  }
  return null;
};
// The camera's position and the direction it looks in, so a test can stand where
// the camera looks at something (the tap needs it on screen).
window.__testShopCameraView = () => {
  const direction = camera.getWorldDirection(new THREE.Vector3());
  return { x: camera.position.x, y: camera.position.y, z: camera.position.z, dx: direction.x, dy: direction.y, dz: direction.z };
};
window.__testShopTappedInstanceId = () => shopTappedProduct?.mesh.userData.instanceId ?? null;
// #3403: e2e-only. Which version of its model a batched placement is drawn from right now
// ('full', 'mid' or 'far'); null for a placement that is not in a batch.
window.__testShopInstanceTier = (instanceId) => {
  for (const entry of shopLandlets.values()) {
    const object = entry.objects.find((o) => o.userData.instanceId === instanceId);
    if (object) return object.userData.batchTier ?? null;
  }
  return null;
};
// #4391: e2e-only. Where one placed item stands during a change of the live version: its object's uuid (kept while it
// is untouched), whether it is still among the lándlet's interactive objects, whether it is still drawn in the
// lándlet's group (an item that is leaving is drawn but no longer interactive), and how many are fading out.
window.__testShopVersionState = (instanceId) => {
  let copies = 0; // how many objects of the lándlet's group carry this id (a double draw would show here)
  let found = null;
  for (const entry of shopLandlets.values()) {
    const inObjects = entry.objects.filter((o) => o.userData.instanceId === instanceId);
    // #6063: a batched placement's handle hangs under the group's holder; it counts as in the group all the same.
    const inGroup = [...entry.group.children, ...(entry.group.userData.handleHolder?.children ?? [])].filter((child) => child.userData?.instanceId === instanceId);
    copies += inGroup.length;
    if (!found && (inObjects.length || inGroup.length)) {
      const drawn = inGroup[0] ?? inObjects[0];
      let dissolving = false;
      drawn.traverse((child) => {
        const materials = [child.material].flat().filter(Boolean);
        if (materials.some((material) => String(material.customProgramCacheKey?.() ?? '').includes('arrival-dissolve'))) dissolving = true;
      });
      found = {
        uuid: drawn.uuid, inObjects: inObjects.length > 0, inGroup: inGroup.length > 0,
        departing: (entry.departureRuns ?? []).reduce((sum, run) => sum + run.count(), 0), dissolving,
        // where it stands in the lándlet's own frame, and whether it is an obstacle to a walking shopper yet
        x: drawn.position.x, y: drawn.position.y, solid: !drawn.userData.pendingSolid,
        // is it an obstacle to a walking shopper right now (the real collision walk, not a flag)
        obstacle: (() => { let visited = false; movementWorld().forEachObstacle((mesh) => { if (mesh.userData.instanceId === instanceId) visited = true; return false; }); return visited; })(),
      };
    }
  }
  return found ? { ...found, copies } : { uuid: null, inObjects: false, inGroup: false, departing: 0, dissolving: false, copies, x: null, y: null, solid: false, obstacle: false };
};
window.__testShipDimLevels = () => shipDimLevels();
window.__testShopLoadedInstanceCount = () => {
  let count = 0;
  for (const entry of shopLandlets.values()) count += entry.objects.length;
  return count;
};
// #2378 / #3416: read-only test hook reporting which version of an instance is
// actually rendered, rather than just the tier the decision (#3373,
// shop/lodTier.js) intended -- reads the visibility setInstanceLodState wrote
// onto the item's own children, so a bug in that switch itself still shows up
// here even if the decision flipped correctly. Returns 'full' (the model as
// uploaded), 'mid' or 'far' (the reduced versions of that same model), 'none'
// (not a loaded model at all -- a box/flooring fallback or a batched
// placement's handle, nothing to switch), or null if the instance isn't
// currently loaded. An item whose reduced versions are not ready yet is on its
// full model, and reads 'full'. Same minimal-exposure-for-verification
// precedent as window.__shopInstanceDisposedCount (#1427) and
// window.__testShopAvatarPosition above. Always inert unless a test calls it.
window.__testShopInstanceLodBand = (instanceId) => {
  for (const entry of shopLandlets.values()) {
    const object = entry.objects.find((o) => o.userData.instanceId === instanceId);
    if (!object) continue;
    if (!object.userData.model) return 'none';
    return object.userData.lodShown ?? 'full';
  }
  return null;
};
// #4063: the version the Shop tick has applied to an instance ('full', 'mid' or 'far'), for placements
// drawn by an instanced batch too (the band hook above reads 'none' for those: they have no model of their
// own). Null if the instance isn't currently loaded. Inert unless a test calls it.
window.__testShopInstanceLodApplied = (instanceId) => {
  for (const entry of shopLandlets.values()) {
    const object = entry.objects.find((o) => o.userData.instanceId === instanceId);
    if (object) return object.userData.lodApplied ?? 'full';
  }
  return null;
};
// #3416: read-only test hook describing what an instance puts on screen right
// now: the tier shown, whether its reduced versions are ready, the triangle
// count of the meshes actually visible, and whether any visible mesh is a
// stand-in box (the old simplified proxy; there must be none for a placed
// model). Null if the instance isn't loaded.
window.__testShopInstanceLodStats = (instanceId) => {
  for (const entry of shopLandlets.values()) {
    const object = entry.objects.find((o) => o.userData.instanceId === instanceId);
    if (!object) continue;
    let visibleTriangles = 0;
    let boxStandIns = 0;
    const walk = (node) => {
      if (!node.visible) return;
      if (node.isMesh && node.geometry) {
        const index = node.geometry.index;
        visibleTriangles += (index ? index.count : (node.geometry.attributes.position?.count ?? 0)) / 3;
        if (node.geometry.type === 'BoxGeometry' && node !== object) boxStandIns += 1;
      }
      for (const child of node.children) walk(child);
    };
    // #3494: while a swap cross-fades the version being left is still drawn; the
    // stats describe the version now shown.
    const lodTiers = object.userData.lodTiers;
    const shownTier = object.userData.lodShown ?? 'full';
    for (const child of object.children) {
      const childTier = !lodTiers ? shownTier : child === lodTiers.mid ? 'mid' : child === lodTiers.far ? 'far' : 'full';
      if (childTier === shownTier) walk(child);
    }
    return {
      tier: object.userData.model ? (object.userData.lodShown ?? 'full') : 'none',
      tiersState: object.userData.lodTiersState ?? null,
      hasMid: Boolean(object.userData.lodTiers?.mid),
      hasFar: Boolean(object.userData.lodTiers?.far),
      apparentPx: object.userData.lodPx ?? null,
      visibleTriangles,
      boxStandIns,
    };
  }
  return null;
};
// #2399 / #3416: read-only test hook exercising the *real* raycast pipeline (the
// same THREE.Raycaster/shopReviews.map(r => r.mesh) pair the tap-to-inspect
// click handler below uses) against a ray aimed straight down through the
// exact center of the shown version's own world-space bounding box -- computed
// via THREE.Box3 rather than assumed local coordinates. Reports which version
// of the item actually absorbed the hit ('full', 'mid' or 'far'), or 'none'
// for no hit at all, independent of findTappedShopProduct's own walk-up-to-the-
// shared-parent resolution (which would mask this -- every version shares the
// same top-level `object`, so tapping any of them still resolves to the same
// product; this hook is what actually shows setInstanceLodState's own
// hit-testable toggle working, or not). Null for an item with no versions.
// Always inert unless a test calls it, same convention as the other
// window.__test* hooks here.
window.__testShopInstanceLodHitSource = (instanceId) => {
  for (const entry of shopLandlets.values()) {
    const object = entry.objects.find((o) => o.userData.instanceId === instanceId);
    if (!object) continue;
    // An item that has stayed within the protected distance never needed its reduced
    // versions built (they load on the first step away), so it has none: its only
    // version is the full one.
    const tiers = object.userData.lodTiers ?? {};
    const shown = object.userData.lodShown ?? 'full';
    const shownRoot = shown === 'mid' ? tiers.mid : shown === 'far' ? tiers.far : object.children.find((c) => c !== tiers.mid && c !== tiers.far);
    if (!shownRoot) return null;
    const box = new THREE.Box3().setFromObject(shownRoot);
    const center = box.getCenter(new THREE.Vector3());
    const origin = new THREE.Vector3(center.x, center.y, box.max.z + 10);
    const downRaycaster = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, -1));
    const hits = downRaycaster.intersectObjects(shopReviews.map((r) => r.mesh), true);
    if (hits.length === 0) return 'none';
    let current = hits[0].object;
    while (current && current.parent !== object) current = current.parent;
    if (current === tiers.mid) return 'mid';
    if (current === tiers.far) return 'far';
    return 'full';
  }
  return null;
};
// #1495: reports whether any material on the current shop avatar is still
// flagged transparent -- used to confirm setShopAvatarOpacity's "Go to Last
// Location" fade sequence actually restores this when it completes, rather
// than leaving it stuck true. Always inert (read-only), same convention as
// the other window.__test* hooks above.
window.__testShopAvatarHasTransparentMaterial = () => {
  let found = false;
  shopAvatar.group.traverse((object) => {
    if (!object.material) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    if (materials.some((material) => material.transparent)) found = true;
  });
  return found;
};
// #1583: the normal upload flow always runs a selected file through
// optimizeModelFile first (handleUploadFileStep), and GLTFExporter
// unconditionally wraps whatever Group it's given in one new top-level
// node on export -- so by the time rescaleModelFile itself ever sees a
// file via that flow, any originally-multi-root model has already been
// collapsed to a single root one level up, and a test driving the real
// upload wizard UI can't reach the multi-root branch rescaleModelFile's
// own scene.children loop exists to handle. Exposing the function directly
// lets a test feed it a genuinely multi-root buffer and inspect the result,
// without needing to defeat (or rely on the absence of) that optimization
// step. Always inert unless a test calls it, same convention as the other
// window.__test* hooks above.
window.__rescaleModelFileForTests = rescaleModelFile;
// #1682: same reasoning as __rescaleModelFileForTests above -- driving the
// real upload wizard UI with a constructed fixture can't isolate
// optimizeModelFile's own decimation math from everything else the wizard
// does around it (FBX conversion, dimension measurement, the actual
// network upload). Exposing it directly lets a test feed it a raw file
// and inspect trianglesAfter/the re-exported geometry on their own. Always
// inert unless a test calls it.
window.__optimizeModelFileForTests = optimizeModelFile;
// #2623: shopAvatarSwing/WalkPhase and the idle/AFK/sway/head-turn/sit/
// lean state block that used to live here now live in src/shop/avatar.js
// (SHOP_SIT_SETTLE_DELAY_MIN_S/MAX_S included) — the exported bindings
// this file still needs (shopIdleSwayYawOffset/shopIdleInteractionTarget/
// shopSitBlend/shopSitYawOffset/shopSitHeightOffset/shopLeanBlend/
// shopLeanYawOffset/shopLeanPositionOffset) are imported from there.

export let shopLastLocation = null;
// #2629: enterShopMode (its only writer, even before it moved) now lives in
// src/shop/mode.js -- needs this setter, same shape setShopAvatarFacing's
// own above.
export function setShopLastLocation(value) {
  shopLastLocation = value;
}

// #2623: updateShopAvatarPose/setShopAvatarAnimationState/updateShopAvatarIdle
// now live in src/shop/avatar.js.


// Read-only: the target actually cached for the avatar's *current* idle
// episode (null if not idle, or idle with nothing in range) -- see
// shopIdleInteractionTarget's own declaration above.
window.__testShopIdleInteractionTarget = () => shopIdleInteractionTarget;
// #3016: advance the idle timer by simulated seconds instead of waiting on rendered frames.
window.__testAdvanceShopIdle = (seconds) => advanceShopIdleForTest(seconds);
// #2478: same "expose computed state purely for verification" convention
// as window.__shopAvatarOrientation/__testShopIdleInteractionTarget above
// -- lets an e2e test confirm the seated pose actually engages (the blend
// itself, the visual-only yaw/height offsets, and the leg/arm pivots
// actually bending into the seated silhouette) without needing pixel
// inspection.
window.__testShopSitPose = () => ({
  blend: shopSitBlend,
  yawOffset: shopSitYawOffset,
  heightOffset: shopSitHeightOffset,
  legRotationRad: shopAvatar.legPivotL.rotation.x,
  armRotationRad: shopAvatar.armPivotL.rotation.x,
  // #2480: this episode's own randomized settle delay/elapsed (see their
  // declarations above) -- lets a test confirm the delay itself varies
  // across repeated episodes, and that shopSitBlend really does stay 0
  // until shopSitSettleElapsedS catches up to it.
  settleDelayS: shopSitSettleDelayS,
  settleElapsedS: shopSitSettleElapsedS,
});
// #2479: same convention as window.__testShopSitPose just above, for the
// lean pose's own visual-only state.
window.__testShopLeanPose = () => ({
  blend: shopLeanBlend,
  yawOffset: shopLeanYawOffset,
  positionOffset: { ...shopLeanPositionOffset },
  // #2480: same settle-delay fields window.__testShopSitPose exposes above.
  settleDelayS: shopLeanSettleDelayS,
  settleElapsedS: shopLeanSettleElapsedS,
});





// #2627/#2628: registerShopSign/disposeSignSprites/rebuildSignSprites/
// makeSignPostSprite/registerShopCalendar/disposeCalendarSprites/
// rebuildCalendarSprites/updateSignFade/updateCalendarFade/
// registerShopReview/disposeReviewSprites/rebuildReviewSprites/
// updateReviewFade/productInfoText/findTappedShopProduct live in
// src/shop/worldSprites.js; the product-preview modal, checkout/Stripe
// flow, confetti, and the buy/review-button click handlers now live in
// src/shop/productCheckout.js — see those modules' own header comments for
// their dependency notes. rebuildSignSprites/rebuildCalendarSprites/
// disposeSignSprites/disposeCalendarSprites/disposeReviewSprites/
// findTappedShopProduct are imported back below for the tap-to-inspect
// click listener, the sign/calendar hint click listeners, and
// unloadShopLandletInstances, which all stay here (unloadShopLandletInstances'
// own forward-import shape already established by #2626).
// What a tap in Shop can hit: the review meshes, plus every batch's instanced meshes.
function shopTapTargets() {
  // #3402: items drawn by a shared instanced mesh have a geometry-free handle
  // as their review mesh; the batch's instanced meshes are what a tap can hit.
  const tapTargets = shopReviews.map((r) => r.mesh);
  for (const entry of shopLandlets.values()) {
    // #3403: a batch's placements may be drawn from its mid or far set, whose meshes a tap can hit too.
    for (const batch of entry.batches) {
      for (const tier of Object.values(batch.tiers ?? { full: { meshes: batch.meshes } })) tapTargets.push(...tier.meshes);
      // #4062: a placement changing version is drawn by transient meshes while it dissolves.
      if (batch.fadeMeshes) tapTargets.push(...batch.fadeMeshes);
    }
  }
  return tapTargets;
}

// #6051: what a tap's ray meets among the placed products, nearest first, leaving out what the camera's cut-away is not
// drawing there (a wall between the camera and the avatar): the tap goes through it, to what the person sees.
function shopProductHits() {
  camera.updateMatrixWorld();
  const viewInverse = camera.matrixWorldInverse.elements;
  return raycaster.intersectObjects(shopTapTargets(), true).filter((hit) => !cameraCutawayHides(hit.point, viewInverse));
}

// #4693: e2e-only, what the real click listener's ray hits at a client point (first three hits: the placement it
// resolves to, how far, and where), so a tap that opened a product from far away can be read instead of guessed.
window.__testShopRayAt = (clientX, clientY) => {
  const rect = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1), camera);
  return shopProductHits().slice(0, 3).map((hit) => ({
    instanceId: findTappedShopProductFromHit(hit)?.mesh.userData.instanceId ?? null,
    distance: Math.round(hit.distance * 100) / 100,
    point: [hit.point.x, hit.point.y, hit.point.z].map((v) => Math.round(v * 100) / 100),
    object: hit.object.name || hit.object.type,
    instance: hit.instanceId ?? null,
  }));
};

// Tap-to-inspect: Shop mode has no other use for a plain single-finger tap
// on open canvas (a finger that moves walks and a second one looks, see
// src/shop/worldGestures.js; a tap that does not move is a click), so this is
// free to use for "what is this." Tapping a product shows its info;
// tapping anything else (ground, sky, empty space) dismisses whatever was
// showing, the same "tap away to close" a shopper would expect.
renderer.domElement.addEventListener('click', (event) => {
  if (!shopActive) return;
  if (pointerDownPos) {
    const dx = event.clientX - pointerDownPos.x;
    const dy = event.clientY - pointerDownPos.y;
    if (Math.hypot(dx, dy) > CLICK_DRAG_THRESHOLD_PX) return;
  }
  raycaster.setFromCamera(ndcFromEvent(event), camera);
  const hits = shopProductHits();
  // #3447: an assistant standing in front of a product is what was tapped, so
  // it is checked first and wins only when it is the nearer hit.
  const assistantHit = raycaster.intersectObjects(assistantGroups(), true)[0];
  const tappedAssistant = assistantHit && (hits.length === 0 || assistantHit.distance < hits[0].distance)
    ? assistantFromHit(assistantHit)
    : null;
  if (tappedAssistant) {
    setShopTappedProduct(null);
    closeProductCard();
    // #3773: the tap is answered on the assistant herself, a ring around her feet until the window is up.
    const tappedGroup = assistantGroups().find((group) => {
      for (let o = assistantHit.object; o; o = o.parent) if (o === group) return true;
      return false;
    });
    const releaseRing = tappedGroup
      ? showAssistantTapRing(THREE, tappedGroup, { reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true })
      : () => {};
    Promise.resolve(openAssistantChat(tappedAssistant)).finally(releaseRing);
    return;
  }
  // #3555: a person standing in front of a product is what was tapped, so they
  // are checked the same way: the nearer hit wins. A tap on them offers
  // friendship (the typed exact name stays in the Friends leaf for someone not
  // nearby), with no popup over a popup and no name to remember.
  const personHit = raycaster.intersectObjects(otherPersonGroups(), true)[0];
  const tappedPerson = personHit && (hits.length === 0 || personHit.distance < hits[0].distance)
    ? personFromHit(personHit)
    : null;
  if (tappedPerson) {
    setShopTappedProduct(null);
    closeProductCard();
    confirmAndOfferFriendship(tappedPerson.builderId, tappedPerson.label);
    return;
  }
  // #4072: a glowing orb in front of a product is what was tapped, the nearer hit wins. A tap on one
  // says what it is and never collects it (collecting stays a touch of the avatar).
  const orbHit = raycaster.intersectObjects(creditOrbMeshes(), true)[0];
  if (orbHit && (hits.length === 0 || orbHit.distance < hits[0].distance)) {
    setShopTappedProduct(null);
    closeProductCard();
    showCreditOrbAbout();
    return;
  }
  const review = hits.length > 0 ? findTappedShopProductFromHit(hits[0]) : null;
  setShopTappedProduct(review);
  if (review) openProductCard(review);
  else closeProductCard();
});

// #2861: e2e-only hook that reaches the real product card (#3651; the
// product-preview modal before it) (and, from there, a real "Buy" click
// drives runCheckoutFlow's real Stripe Elements checkout) for a known instanceId, without raycasting a tap onto
// the right on-screen pixel the way the real click listener just above
// does -- real camera-driven tap-to-inspect accuracy is deliberately never
// automated in this suite (see e2e/product-pricing.test.mjs's own comment
// on why); this only reaches past that specific gap, not around the real
// Stripe checkout flow itself, which still runs for real once this opens
// the modal. shopReviews only carries a product once its landlet has
// loaded (updateShopProximity, src/shop/presenceAndContent.js) -- teleport
// near it first via window.__testTeleportShopAvatar, same as every other
// window.__test* hook here. Always inert (returns false) unless a test
// calls it with a real, currently-in-range instanceId.
// #3447: e2e-only, same reason as the product hook below -- a real tap on an
// assistant needs aiming at a pixel, which this suite never automates. Opens the
// real chat panel for an assistant currently drawn in the world, by its account.
window.__testTapAssistantByUserId = (userId) => {
  const found = [...shopOtherAvatars].find(([, e]) => e.userId === userId && e.assistantName);
  if (!found) return false;
  openAssistantChat({ userId: found[1].userId, builderId: found[0], name: found[1].assistantName });
  return true;
};

// #3555: e2e-only, same reason as the assistant hook above (a real tap needs aiming at
// a pixel, which this suite never automates). Opens the real friendship offer for
// a person currently drawn in the world, by their builder id.
window.__testTapPersonByBuilderId = (builderId) => {
  const person = personForBuilderId(builderId);
  if (!person) return false;
  confirmAndOfferFriendship(person.builderId, person.label);
  return true;
};

// #3636 part 2: e2e-only, opens the panel for a named assistant without her being drawn in the
// world (the standing line is about where she stands, not whether she is in view).
window.__testOpenAssistant = (target) => openAssistantChat(target);

// #4575: where each loaded product stands on screen in Shop, read by scripts/live-site.mjs's `product[:n]` step so a walk
// can tap a product with a real touch (the Shop twin of Build's __testProductScreenPositions). Null for one behind the camera.
window.__testShopProductScreenPositions = () => shopReviews.map((r) => {
  const v = r.mesh.getWorldPosition(new THREE.Vector3()).project(camera);
  if (v.z < -1 || v.z > 1) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  return { instanceId: r.mesh.userData.instanceId, x: rect.left + (v.x * 0.5 + 0.5) * rect.width, y: rect.top + (-v.y * 0.5 + 0.5) * rect.height };
});

window.__testTapShopProductByInstanceId = (instanceId) => {
  const review = shopReviews.find((r) => r.mesh.userData.instanceId === instanceId);
  if (!review) return false;
  setShopTappedProduct(review);
  openProductCard(review);
  return true;
};

// #1830 (owner correction, 2026-10-13): sign posts used to be genuinely
// anonymous (a free-text name prompt, no account behind it) — stale since
// Shop mode's own entry gate (ensureShopperIdentity) started requiring a
// real logged-in, verified account; currentAuthUser.username is always
// available by the time this can be clicked at all. The one exception is
// the accountRecoveryFlowActive branch of enterShopMode, which deliberately
// skips that gate — createSignPost/editSignPost/deleteSignPost below just
// 401 in that edge case, same as any other authenticated action attempted
// mid-recovery.
// #2962: sign.posts is fetched once and deliberately not re-fetched (see
// registerShopSign), so a moderator deleting this shopper's note leaves a
// stale myPost behind. The server already 404s the edit/delete (#2354); this
// is the recovery half -- drop the now-gone post locally on that failure
// only, so the next click offers "leave a note" instead of the same dead
// end. Failure-triggered, so the accepted staleness tradeoff is untouched.
function dropStaleSignPost(sign, postId, err) {
  if (err?.status !== 404 || !shopSigns.includes(sign)) return false;
  sign.posts = sign.posts.filter((post) => post.postId !== postId);
  rebuildSignSprites(sign);
  return true;
}

shopSignHintEl.addEventListener('click', async () => {
  const sign = nearestActiveSign;
  if (!sign) return;
  // A shopper who already has a post on this particular sign edits or
  // removes that one instead of being offered an unrelated second slot —
  // this mirrors the one-note-per-sign feel the old shopperLabel() prompt
  // already had in practice (nothing stopped multiple posts before, but
  // nothing invited them either), while actually using the real ownership
  // #1830 adds (sign.posts' own userId, populated from signPostFromRow).
  const myPost = currentAuthUser && sign.posts.find((post) => post.userId === currentAuthUser.userId);
  // #3359: one in-app modal for write / edit / delete, not a chain of native
  // prompt()/alert() calls (a suppressed native dialog answered each with
  // "cancel", so tapping a sign did nothing). It shows a live 280-character
  // count and refuses an over-length note without losing the typed text
  // (#1920, #2015); a server error is shown inside it and the text is kept.
  // A note a moderator already removed (#2962) is dropped locally and the
  // person is told, then the next tap offers a fresh note.
  const noteGoneNotice = (message) => {
    showNotice({ title: 'Note already removed', message });
  };
  shopSignHintEl.disabled = true;
  try {
    await openTextNoteModal({
      title: myPost ? 'Your note on this sign' : 'Leave a note on this sign',
      label: 'Note',
      existing: myPost ? { text: myPost.text } : null,
      submitLabel: myPost ? 'Save changes' : 'Post note',
      emptyMessage: 'Write a note first.',
      deleteTitle: 'Delete your note?',
      deleteMessage: 'Your note will be removed from this sign.',
      returnFocusEl: shopSignHintEl,
      others: otherNotesForCard(sign.posts, currentAuthUser?.userId), // #5026 leaf d: every note, newest first
      onReport: (other, reason) => reportSignPost(sign.instanceId, other.postId, reason),
      onSubmit: async ({ text }) => {
        if (!myPost) {
          const post = await createSignPost(sign.instanceId, { text });
          // The landlet this sign belongs to can unload while the request
          // was in flight (registerShopSign's own fetch has the same guard,
          // for the same reason) — without this, a post that resolves after
          // the sign is gone still gets added to its still-live THREE.Group,
          // an orphaned sprite nothing will ever dispose (#426).
          if (!shopSigns.includes(sign)) return;
          sign.posts.push(post);
          rebuildSignSprites(sign);
          return;
        }
        try {
          const updated = await editSignPost(sign.instanceId, myPost.postId, { text });
          if (!shopSigns.includes(sign)) return;
          const index = sign.posts.findIndex((post) => post.postId === myPost.postId);
          if (index !== -1) sign.posts[index] = updated;
          rebuildSignSprites(sign);
        } catch (err) {
          if (!dropStaleSignPost(sign, myPost.postId, err)) throw err;
          noteGoneNotice('This note was already removed, so your edit was not saved. Tap the sign again to leave a new one.');
        }
      },
      onDelete: async () => {
        try {
          await deleteSignPost(sign.instanceId, myPost.postId);
          if (!shopSigns.includes(sign)) return;
          sign.posts = sign.posts.filter((post) => post.postId !== myPost.postId);
          rebuildSignSprites(sign);
        } catch (err) {
          if (!dropStaleSignPost(sign, myPost.postId, err)) throw err;
          noteGoneNotice('This note was already removed.');
        }
      },
    });
  } finally {
    shopSignHintEl.disabled = false;
  }
});

shopCalendarHintEl.addEventListener('click', async () => {
  const calendar = nearestActiveCalendar;
  if (!calendar) return;
  // #4907: only the lándlet's own builder can post here (the server refuses anyone else), so anyone else gets the list of
  // events to read and Report, with no form to fill in and be refused.
  if (!calendarIsOwnedByViewer(calendar)) {
    shopCalendarHintEl.disabled = true;
    try {
      await openTextNoteModal({
        title: 'Events on this calendar',
        readOnly: true,
        readOnlyEmptyText: 'No events on this calendar yet.',
        returnFocusEl: shopCalendarHintEl,
        othersLabel: 'Events on this calendar',
        reportNoun: 'event',
        others: calendar.events
          .filter((event) => event.userId && event.userId !== currentAuthUser?.userId)
          .map((event) => ({ postId: event.eventId, label: event.authorLabel, text: event.text })),
        onReport: (other, reason) => reportCalendarEvent(calendar.instanceId, other.postId, reason),
      });
    } finally {
      shopCalendarHintEl.disabled = false;
    }
    return;
  }
  // Unlike signs (a real logged-in shopper, since #1830), docs/SPEC.md §6
  // calls calendar events "builder-authored" — the server derives
  // authorLabel from a real logged-in builder and rejects anyone but the
  // hosting landlet's own owner, so this needs a builder identity
  // specifically, not just any logged-in shopper.
  const builder = await ensureBuilderIdentity();
  if (!builder) return;
  // #3359: an in-app modal, not three native prompt()s. Most events are just
  // a plain announcement; a real scheduled moment (the spec's own "creative-
  // tool support like a scheduled confetti-cannon trigger") is an optional
  // date/time field, left empty it posts exactly like it always has.
  shopCalendarHintEl.disabled = true;
  try {
    await openTextNoteModal({
      title: 'Add an event to this calendar',
      label: 'Event details',
      schedule: true,
      submitLabel: 'Post event',
      emptyMessage: 'Describe the event first.',
      returnFocusEl: shopCalendarHintEl,
      // #4768: other people's events on this calendar, each with a Report (silent to the organiser).
      othersLabel: 'Other events on this calendar',
      reportNoun: 'event',
      others: calendar.events
        .filter((event) => event.userId && event.userId !== currentAuthUser?.userId)
        .map((event) => ({ postId: event.eventId, label: event.authorLabel, text: event.text })),
      onReport: (other, reason) => reportCalendarEvent(calendar.instanceId, other.postId, reason),
      onSubmit: async ({ text, scheduledAt }) => {
        const event = await createCalendarEvent(calendar.instanceId, { text, scheduledAt });
        // The window while the modal is open (and the ensureBuilderIdentity()
        // auth-modal wait above) is genuinely unbounded — the landlet this
        // calendar belongs to can unload well before this request resolves.
        // registerShopCalendar's own fetch already guards against exactly
        // this; without the same check here, a post that resolves after the
        // calendar is gone still gets added to its still-live THREE.Group, an
        // orphaned sprite nothing will ever dispose (#426).
        if (!shopCalendars.includes(calendar)) return;
        calendar.events.push(event);
        rebuildCalendarSprites(calendar);
      },
    });
  } finally {
    shopCalendarHintEl.disabled = false;
  }
});

productCardReviewButton().addEventListener('click', handleShopProductReviewClick);

// #453: Stripe.js is loaded lazily, only the first time a real-money
// checkout is actually needed — the overwhelming majority of purchases in
// this dev-mode-heavy app never reach this path, so there's no reason to pull in a
// third-party script on every page load.
let stripeJsPromise = null;
// #2554: src/account/auth.js's own card-verification step also needs
// this (exactly the same lazy-load-once shape the Shop-mode checkout
// flow below already relies on) -- exported rather than left internal
// since loadStripeJs/stripeJsPromise themselves still live here, pending
// the eventual src/shop/mode.js extraction.
export function loadStripeJs() {
  if (stripeJsPromise) return stripeJsPromise;
  stripeJsPromise = new Promise((resolve, reject) => {
    if (window.Stripe) { resolve(window.Stripe); return; }
    const script = document.createElement('script');
    script.src = 'https://js.stripe.com/v3/';
    script.onload = () => resolve(window.Stripe);
    script.onerror = () => { stripeJsPromise = null; reject(new Error('Couldn\'t load Stripe.')); };
    document.head.appendChild(script);
  });
  return stripeJsPromise;
}

// #2941: same lazy-load-once shape as loadStripeJs above -- only pulled in
// once the signup form is actually opened, never on every page load.
let turnstileJsPromise = null;
export function loadTurnstileJs() {
  if (turnstileJsPromise) return turnstileJsPromise;
  turnstileJsPromise = new Promise((resolve, reject) => {
    if (window.turnstile) { resolve(window.turnstile); return; }
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
    script.onload = () => resolve(window.turnstile);
    script.onerror = () => { turnstileJsPromise = null; reject(new Error('Couldn\'t load Turnstile.')); };
    document.head.appendChild(script);
  });
  return turnstileJsPromise;
}

productCardReturnPolicyButton().addEventListener('click', handleShopReturnPolicyClick);
refundPolicyCloseBtn.addEventListener('click', closeRefundPolicyModal);

// #1358: the renderer's own live (i.e. still-referenced, not-yet-disposed)
// GPU resource counts — exposed on `window` the same way __shopAvatarModelUrl
// (#982) etc. are, purely so an e2e test can confirm a shop-avatar swap
// actually released the outgoing avatar's geometry/material instead of only
// detaching it from the scene graph. THREE's own WebGLRenderer tracks a
// geometry/texture in these counts from the first frame it's actually drawn
// until its own `dispose()` fires (it listens for that event internally), so
// this reflects real live GPU resources, not just "everything ever created."
//
// #1591: every caller invokes this synchronously right after scene.add()-ing
// the incoming avatar, while the outgoing one's geometries/textures have
// already been synchronously decremented by disposeObject3D's own dispose()
// calls just above. The incoming avatar's own geometries/textures, though,
// only get counted once the renderer actually draws them for the first
// time (see this function's own comment above) — which hasn't happened yet
// at this exact point in the call stack, only on the *next* animate() frame.
// Reading renderer.info.memory immediately here caught that gap: the
// outgoing avatar's resources already gone, the incoming one's not yet
// counted, undercounting by exactly the incoming avatar's own geometry/
// texture count until that next frame renders. Deferring the actual read to
// the frame after this one (double rAF: the first just waits for the next
// paint to be scheduled, the second runs after it's actually happened) closes
// that gap without changing what's being measured. Returns a promise so
// both call sites can await it — otherwise the async swap function they're
// each the last line of would resolve (and its own caller would move on to
// reading window.__rendererMemory) before the deferred write above ever
// lands, trading the original undercount race for an equally real stale-read
// one.
//
// #2629: moved to src/shop/mode.js, alongside disposeObject3D/
// unloadShopLandletInstances/enterShopMode -- see that module's own header
// comment. #2690's own fix (replacing the double rAF below with a
// synchronous render call, since nothing actually guaranteed the rAF
// ordering this comment describes) landed on that copy instead, since this
// one moved out from under it mid-flight -- see that module's own version
// of this comment for the real story.
// #1591: same counts as window.__rendererMemory above, but read on demand
// rather than only at whichever moment refreshEquippedShopAvatar/
// enterShopMode last happened to call reportRendererMemoryDiagnostic —
// window.__rendererMemory alone is a frozen snapshot from that one past
// moment, not a live value, which makes it the wrong thing to compare
// against once anything else in the scene (e.g. a landlet's own placed
// instances, still loading asynchronously by proximity) can keep changing
// in between.
window.__currentRendererMemory = () => ({ geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures });

// #2629: disposeObject3D/unloadShopLandletInstances moved to
// src/shop/mode.js alongside reportRendererMemoryDiagnostic/enterShopMode —
// see that module's own header comment for the full dependency notes,
// including why this file still owns shopSignHintEl/shopCalendarHintEl
// (exported for unloadShopLandletInstances' own use there) rather than
// moving them too.

// The normal builder UI (toolbar, product hint, camera debug, undo/redo)
// belongs to the single-landlet editing experience — none of it applies
// while visiting, and left showing it would just overlap Shop's own
// overlay. There's nothing to restore on the way out: leaving Shop mode
// (via #mode-nav's Build/Sell buttons) reloads the page rather than
// trying to undo this.
// Exported for src/shop/mode.js's own enterShopMode (#2629) -- a reverse
// import, same shape as showShopAccessGate's own below.
export const SHOP_HIDDEN_BUILDER_UI_IDS = [
  'undo-redo-panel', 'product-info', 'gizmo-mode-controls', 'item-card', 'add-item-panel',
  'level-controls',
];

// #3550: Notices and Friends are rows in the account menu behind the gear, so
// they cost the world no screen space, and Shop is where people are: friend
// requests, direct messages and the answer to a question left for an assistant
// all land there. They used to be in the list above (back when they were
// builder chrome) and were unreachable in Shop. They stay hidden only in the
// signed-out access-gate state, where there is nothing for them to open.
const SIGNED_OUT_HIDDEN_ACCOUNT_ROW_IDS = ['notifications-btn', 'friends-btn'];

// N44: the shared "nothing to show, sign in to continue" end state for a
// declined/failed login or verification — used by enterShopMode's own
// decline branch below, and by Build/Sell/layoutPreview's own decline
// branches (bootstrap, enterSellMode, enterLayoutPreviewMode), which used
// to fall back to a full `enterShopMode()` call. That would now immediately
// re-trigger Shop's own identical gate (ensureShopperIdentity) a second
// time in a row, reopening #auth-modal right on top of the one the visitor
// just closed — confusing at best, and it broke e2e/identity-and-ui-
// chrome.test.mjs's own "cancel out entirely" assertions outright (the
// modal it expected gone had already reopened by the time it checked).
// Landing on this same inert end state instead means declining anywhere
// always reads the same way, with no redundant second prompt.
const SHOP_ACCESS_GATE_TEXT = 'Sign in and complete age verification to continue.';
export function showShopAccessGate() {
  for (const id of [...SHOP_HIDDEN_BUILDER_UI_IDS, ...SIGNED_OUT_HIDDEN_ACCOUNT_ROW_IDS]) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
  controls.enabled = false;
  shopStatusEl.classList.add('visible');
  shopStatusEl.textContent = SHOP_ACCESS_GATE_TEXT;
  showShopAccessDoor();
}

// #5646: the note above told a person to sign in and gave them no way to: after closing the sign-in window, or "Log out instead" on
// the age step, the world was empty and nothing on it opened sign-in again. "Sign in" sits under the note and starts the page afresh,
// which brings back whichever step is next for them (the sign-in window, or the age step) in the mode the address names. It goes when
// the note does.
let shopAccessDoor = null;
function showShopAccessDoor() {
  if (shopAccessDoor) return;
  const door = document.createElement('button');
  door.type = 'button';
  door.id = 'shop-access-door';
  door.className = 'shop-ui visible';
  door.textContent = 'Sign in';
  const place = () => {
    const rect = shopStatusEl.getBoundingClientRect();
    door.style.top = `${Math.round(rect.bottom + 8)}px`;
    door.style.left = `${Math.round(rect.left)}px`;
  };
  const gone = () => {
    if (shopStatusEl.textContent === SHOP_ACCESS_GATE_TEXT && shopStatusEl.classList.contains('visible')) return;
    watcher.disconnect();
    window.removeEventListener('resize', place);
    door.remove();
    shopAccessDoor = null;
  };
  const watcher = new MutationObserver(gone);
  watcher.observe(shopStatusEl, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', place);
  door.addEventListener('click', () => {
    door.disabled = true; // answered at once: the page is starting again
    window.location.reload();
  });
  document.body.appendChild(door);
  shopAccessDoor = door;
  place();
}

// #2629: moved to src/shop/mode.js (last leaf of #2563) -- see that
// module's own header comment for the full dependency notes on which
// pieces of main.js-owned state it reverse-imports (with new setters added
// for the ones only this function ever wrote) versus which pieces moved
// with it wholesale.

// #540/#2648: Sell mode's own "faux lándlet" showcase — extracted into
// ./sell/showcase.js (loadSellerShowcasePage/setSellerShowcasePages/
// sellerShowcaseMeshes/sellerShowcasePageIndex/findRootSellerShowcaseMesh,
// imported above; refreshSellerShowcase/isSellerShowcaseMeshesStale/
// clearSellerShowcaseMeshesStale moved to src/sell/mode.js's own import
// list with #2647, this file no longer needing them directly).

// Sell's own equivalent of SHOP_HIDDEN_BUILDER_UI_IDS — none of Build's
// editing tools (gizmo, level controls, add-item, undo/redo) apply to this
// read-only showcase array, and Sell has no per-instance selection to
// support anyway (clicking a product jumps straight to Manage, see the
// showcase click handling in the main renderer click listener). Unlike
// Shop's own list, notifications/friends stay reachable — Sell (unlike
// Shop) always runs under a real logged-in account, which those features
// are genuinely useful for. The compass (#1169) is deliberately not hidden
// here any more: Sell's world view walks the page with Shop's movement and the
// seller's avatar (#3295), so it has the same facing for the compass to show.
export const SELL_HIDDEN_BUILDER_UI_IDS = [
  'undo-redo-panel', 'product-info', 'gizmo-mode-controls', 'item-card', 'add-item-panel', 'level-controls',
];

// #2561: the faux-layout preview mode (layoutPreviewMeshes/Instances,
// selectedSavedInstanceIds, marquee selection, paste, enterLayoutPreviewMode)
// now lives in src/build/layoutPreview.js — see that module's own comment
// for its dependency notes, including why it in turn imports several
// Build-internal pieces back from this module (a temporary circular
// import, same shape as account/menu.js's own, until build/scene.js's own
// future extraction gives them a real home outside main.js).

// #539/#540: makes Sell a genuine currentMode (the mode-architecture
// plumbing #539 itself was closed without ever landing — see #540's own
// GitHub thread) rather than a modal shown over whatever Build/Shop scene
// happened to already be running. Parallels enterShopMode's own shape:
// hide the builder chrome that doesn't apply, clear out whatever the
// placeholder/real landlet scene had, load this seller's own content.
async function enterSellMode() {
  // #2552: an explicit registration rather than leaving whatever an earlier
  // load registered (see world/scene.js's own comment). Until the Sell world
  // view mounts below (#3295), and if it never does (a declined login), the
  // only per-frame work is the tiny callback that feeds the Submit feedback
  // ring buffer (#3302); the world view then takes over the slot and runs that
  // same callback after the movement core each frame.
  registerModeFrameUpdate(recordSellFeedbackSample);
  for (const id of SELL_HIDDEN_BUILDER_UI_IDS) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
  clearSelection();
  disposeBuildArrival(); // #4003: fogs and dissolving materials of Build's first load go with it
  translateControls.detach();
  rotateControls.detach();
  for (const mesh of productMeshes) {
    removeLowStockHighlight(mesh);
    landletElevationGroup.remove(mesh);
    disposeObject(mesh);
  }
  productMeshes.length = 0;
  // #1950: same "Build-mode-only state" reasoning as enterShopMode's own
  // identical teardown above.
  setActiveLowStockTemplateIds(null);
  setLowStockFilterMaxQty(null);
  setLowStockFilterMaxDays(null);
  // #2068: same reasoning, same place, as enterShopMode's own identical
  // sold-out-marker teardown above.
  clearSoldOutMarkerMeshes();
  setShowSoldOutMarkers(false);
  setSoldOutMarkers([]);

  const id = await ensureSellerIdentity();
  if (!id) {
    // Declined to log in — Sell needs a real seller identity the same way
    // Build needs a builder one (see bootstrap()'s own Build-mode
    // fallback just below). Nothing left to show here. N44: lands on
    // showShopAccessGate's shared end state, not a full enterShopMode()
    // call — see that function's own comment for why.
    setCurrentMode('shop');
    updateModeNavUI();
    showShopAccessGate();
    return;
  }

  // Notifications/friends stay reachable from Sell mode (unlike Shop's own
  // hidden-UI list) — both are builder-scoped concepts (a builder gets
  // notified when a product they placed gets resized; see
  // notifyBuildersOfDimensionChange), so showing a real badge count for
  // them needs a real builderId, not just the sellerId Sell mode otherwise
  // only needs. ensureBuilderIdentity reuses the login ensureSellerIdentity
  // just confirmed (never re-prompts) and lazily provisions a builder
  // profile the same way visiting Build mode for the first time would —
  // the natural cost of this app's "every account can hold both roles"
  // model, not a new one Sell mode introduces on its own.
  // #3873: the catalog needs no builder id (Build overlaps the same two, #1831), so
  // both requests go out together instead of one after the other. A mode switch is a
  // full reload, so each round trip saved here is time the opening screen is up.
  const catalogPromise = fetchCatalog();
  catalogPromise.catch(() => {}); // handled below; keeps a failure while the identity is awaited from going unhandled
  setBuilderId(await ensureBuilderIdentity());
  refreshNotificationsBadge();
  refreshFriendsBadge();
  refreshDmBadge();

  try {
    setActiveCatalog(await catalogPromise);
  } catch {
    setActiveCatalog(FALLBACK_CATALOG);
  }
  markLoadingStage('world'); // #3738: Sell's own data is in, the way Shop's world data is
  setSellerShowcasePages(computeSellerShowcasePages(myProducts()));
  // #3295 (leaf 4/6 of #3291): the seller walks the page with Shop's own
  // movement and their equipped avatar. Entered before the first page loads
  // so that load puts the avatar at the page's start.
  await enterSellWorldView({
    onFrame: (now) => {
      recordSellFeedbackSample(now);
      updateSellerProductCard();
    },
  });
  requestAnimationFrame(() => markLoadingStage('frame')); // #3738: the first showroom frame, as Shop reports its own

  // #3700 (Sell in the bud, 2/6; part of #3655 and #3648): Sell opens on the showroom it just
  // landed on, unobstructed. My products used to open over it here (the owner's audit finding
  // #3587); it is now one tap away, the My products petal of the bud (src/sell/mode.js's
  // registerBudPetals('sell', ...)), which calls openSellerModal(). Deliberately not calling
  // openSellerModal() itself here: its own `await bootstrapPromise` exists for the *old*
  // no-reload mode-nav path -- this function only ever runs from inside this very page's own
  // bootstrap() now, so awaiting that same promise here would deadlock (it can't resolve until
  // this call returns). The modal's own contents are still prepared below, so the petal opens
  // it instantly instead of showing an empty list for a moment.
  // #2647: sellerActiveView is a module-private binding in src/sell/mode.js
  // now -- resetSellerView() is that module's own setter for this same
  // assignment.
  resetSellerView();
  updateSellerViewToggleUI();
  renderActiveSellerView();
  // #1214: openSellerModal() has never actually been called from anywhere since #540 moved Sell
  // to this reload-based entry path -- this function inlines the rest of its body, but had
  // dropped this one call along the way, leaving #seller-feedback-summary permanently
  // hidden/stale in the live app regardless of real feedback on file. Found while adding e2e
  // coverage for the seller-feedback flow.
  renderSellerFeedbackSummary(id);
  // #1801 (owner feedback): the showcase array behind the list is not awaited -- it was sitting
  // there blocking this whole function (and bootstrapPromise's own hideLoadingScreen with it)
  // behind a real per-model fetch-and-load for every product. Deferred/unawaited here exactly
  // like the same call in closeSellerModal and the Prev/Next pager buttons above.
  loadSellerShowcasePage(0);
}

// The persistent Shop/Build/Sell switcher (#mode-nav). All three are real
// currentMode transitions now (#540) — each goes through the same reload +
// bootstrap() dance, so there's exactly one way any mode ever gets entered,
// not a special no-reload case for Sell alongside the other two.
const modeNavButtons = [...document.querySelectorAll('.mode-nav-btn')];
// #1503: same gap as updateSellerViewToggleUI's own fix -- the .active
// class alone communicated "current mode" visually but not to a screen
// reader.
export function updateModeNavUI() {
  for (const btn of modeNavButtons) {
    const isActive = btn.dataset.mode === currentMode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  }
}
for (const btn of modeNavButtons) {
  btn.addEventListener('click', () => {
    const target = btn.dataset.mode;
    if (target === currentMode) return;
    // #1152: show the press instantly rather than waiting for the reload's
    // own bootstrap() to get far enough to call updateModeNavUI() — that
    // can be a real, perceptible delay (Build mode's own chain in
    // particular, see enterBuildMode's callers). location.reload() still
    // fires synchronously, same tick as before this fix — every e2e call
    // site that clicks a mode-nav button relies on that to line up its own
    // waitForLoadState/waitForSelector right after (deferring the reload a
    // frame or two, e.g. via requestAnimationFrame, raced those callers:
    // the click's own promise resolves before the deferred reload actually
    // starts, so a wait begun only after the click can see an idle page and
    // return immediately, long before the real navigation). A real reload
    // (unlike an instant same-document change) always takes measurably
    // longer than a frame — network + document parsing — so the browser
    // still gets a chance to paint this highlight on the outgoing page
    // first.
    for (const b of modeNavButtons) {
      const isTarget = b.dataset.mode === target;
      b.classList.toggle('active', isTarget);
      b.setAttribute('aria-pressed', String(isTarget));
    }
    sessionStorage.setItem(START_MODE_KEY, target);
    // #3752: the bud's ring stays out, the chosen petal lit, until the new mode is on screen.
    beginBudModeSwitch(target);
    // #3873: the world the person is looking at, drawn small now (the canvas can only be read straight after a
    // render, and the reload below must stay in this same tick), shown behind fog while the new mode loads.
    captureSwitchSnapshot(renderer.domElement, () => renderer.render(scene, camera));
    location.reload();
  });
}

export function pointInPolygonXY(x, y, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    const crosses = (a.y > y) !== (b.y > y)
      && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

// #2629: computeGaplessWorldRadius (with its own landletWorldPolygon/
// SHOP_COVERAGE_ANGLE_SAMPLES/SHOP_COVERAGE_RADIUS_STEP_M private helpers)
// moved to src/shop/mode.js wholesale -- its only call site, enterShopMode,
// moved there too, and nothing else ever referenced any of them. It still
// reverse-imports pointInPolygonXY from here, just below, same as
// shop/presenceAndContent.js's own forward import of it already did.

// Builds a flat THREE.Shape for a landlet: its real polygon (plot-local
// meter offsets from its own center, per docs/API.md) when the backend has
// generated one, or a plain square sized to its area as a fallback for
// legacy/placeholder landlets (e.g. starter-landlet) that predate real
// procedural generation and were never given one.
export function shapeForLandlet(landlet) {
  const shape = new THREE.Shape();
  if (landlet.polygon && landlet.polygon.length >= 3) {
    shape.moveTo(landlet.polygon[0].x, landlet.polygon[0].y);
    for (const point of landlet.polygon.slice(1)) shape.lineTo(point.x, point.y);
    shape.closePath();
    return shape;
  }
  const half = Math.sqrt(landlet.areaM2) / 2;
  shape.moveTo(-half, -half);
  shape.lineTo(half, -half);
  shape.lineTo(half, half);
  shape.lineTo(-half, half);
  shape.closePath();
  return shape;
}

// #2629: applyGroundCurvature moved to src/shop/mode.js wholesale -- its
// only call site, enterShopMode, moved there too, and nothing else ever
// referenced it. It still reverse-imports relativeCurvatureDropM directly
// from worker/earthCurvature.js, same as this file does.

// #1170 (owner request, 2026-10-01): a grayed-out, non-interactive outline
// of every other landlet within SHOP_LOAD_RADIUS_M of this one — the same
// "how far" radius Shop mode already uses to decide what's visible/loaded
// (SHOP_LOAD_RADIUS_M's own comment) — so a builder gets spatial context
// for what's next to their plot without it reading as part of their own
// buildable area. Scoped to plot-boundary outlines only, matching
// applyLandletShape's own treatment of the main plot (a flat ShapeGeometry
// built from the record's own plot-local polygon, curveGroundGeometry
// applied directly to it rather than accounting for true world position —
// negligible at landlet scale, same simplification the main plot already
// relies on) — not a full dimmed render of whatever a neighbor has
// actually built. #1170's own comment leaves that fuller render as a
// reasonable follow-up, not attempted here. Never used as a raycast
// target (ground-click placement only ever raycasts against `landlet`
// itself, never the whole scene), so no interactivity guard is needed.
const BUILD_NEIGHBOR_OUTLINE_COLOR = 0x888888;
function addBuildModeNeighborOutlines(currentLandletRecord, allLandlets) {
  const neighborMaterial = new THREE.MeshStandardMaterial({
    color: BUILD_NEIGHBOR_OUTLINE_COLOR,
    transparent: true,
    opacity: 0.35,
    side: THREE.DoubleSide,
  });
  for (const record of allLandlets) {
    if (record.landletId === currentLandletRecord.landletId) continue;
    const dx = record.center.x - currentLandletRecord.center.x;
    const dy = record.center.y - currentLandletRecord.center.y;
    if (Math.hypot(dx, dy) > SHOP_LOAD_RADIUS_M) continue;
    const geometry = new THREE.ShapeGeometry(shapeForLandlet(record));
    // #2851: same real-elevation composition applyLandletShape's own
    // main-plot geometry gets, so a neighbor outline doesn't read as
    // sitting at the wrong height relative to the plot being built on.
    curveGroundGeometry(geometry, record.elevationM ?? 0);
    const mesh = new THREE.Mesh(geometry, neighborMaterial);
    const group = new THREE.Group();
    // Just under the main plot's own ground (z 0.02, applyLandletShape/the
    // initial landletGeometry) so the two never z-fight at the shared edge.
    group.position.set(dx, dy, -0.01);
    group.add(mesh);
    scene.add(group);
  }
}

// #1590/#3562: hideLoadingScreen lives in ui/loadingScreen.js now, so the claim
// sheet can lift the splash too (bootstrap() does not settle behind it).

// Loads the real catalog + instance list from the backend API, falling
// back to catalog.js's placeholder data (and the localStorage cache) if
// either fetch fails. Catalog and instances are fetched together with a
// single Promise.all specifically so a failure in either one falls both
// back together — the API's seeded catalog (placeholder-table/chair/tree)
// and the local fallback catalog (crate/planter/lamp/table) use different
// templateIds, so pairing one source's catalog with the other's instances
// would leave every instance unable to find its template.
//
// Runs after animate() has already started so the (empty, for now) scene
// renders immediately rather than waiting on the network.
// #5228: Stripe sends a person back to a plain load of the world, which said nothing about the payout account they had
// just been working on. The return opens where that account is shown (a seller's Payouts leaf; a builder's redeem form
// in Settings, Build tab), and that panel re-reads Stripe at once and drops the marker from the address.
function openAfterStripeReturn() {
  const role = stripeReturnRole();
  if (!role) return;
  if (role === 'builder') {
    import('./settings/modal.js').then((m) => m.openSettingsOnBuildTab()).catch((err) => console.warn('Could not open Settings:', err));
  } else {
    import('./sell/payoutsLeaf.js').then((m) => m.openPayoutsLeaf()).catch((err) => console.warn('Could not open Payouts:', err));
  }
}

async function bootstrap() {
  markStartup('bootstrap-start');
  // Set by #mode-nav just before its reload; consumed
  // once here. Nothing set — a plain fresh tab — lands on Shop, the
  // product's chosen default landing view (see START_MODE_KEY above).
  const requestedStartMode = sessionStorage.getItem(START_MODE_KEY);
  sessionStorage.removeItem(START_MODE_KEY);
  const startMode = requestedStartMode === 'build' || requestedStartMode === 'sell' || requestedStartMode === 'layoutPreview'
    ? requestedStartMode : 'shop';

  if (startMode === 'shop') {
    setCurrentMode('shop');
    updateModeNavUI();
    await enterShopMode();
    // #3774: Shop never resolved a builder identity, so its menu counts (and the note beside the head
    // that announces a friend request or a notice) were never read. Both endpoints answer for the
    // signed-in account, and Shop is only entered past the verification gate, so read them once it is up.
    if (document.body.classList.contains('shop-ready')) {
      refreshNotificationsBadge();
      refreshFriendsBadge();
      openAfterStripeReturn();
    }
    return;
  }

  // Build/Sell/layoutPreview need currentAuthUser settled before proceeding
  // (see authInitPromise's own comment on the race this avoids) — Shop's
  // own branch above awaits it too now, inside enterShopMode itself (N44),
  // so this isn't the scene-renders-instantly shortcut it used to be for
  // the majority-of-traffic Shop-mode case; it's just not duplicated here
  // since enterShopMode already covers it before this function ever
  // reaches this line for the other three modes.
  await authInitPromise;
  markLoadingStage('signedin'); // #3738

  if (startMode === 'sell') {
    setCurrentMode('sell');
    updateModeNavUI();
    await enterSellMode();
    return;
  }

  // #635: the faux-layout preview — never reachable from #mode-nav itself
  // (only from a saved layout's own "Preview" button in Settings > Build),
  // so updateModeNavUI() below is a harmless no-op (no nav button's
  // data-mode ever equals 'layoutPreview').
  if (startMode === 'layoutPreview') {
    setCurrentMode('layoutPreview');
    updateModeNavUI();
    await enterLayoutPreviewMode();
    return;
  }

  setCurrentMode('build');
  updateModeNavUI();
  // #1831: fetchCatalog needs no builderId (unlike resolveLandletId just
  // below, which filters by it) -- firing it alongside ensureBuilderIdentity
  // rather than after overlaps that round trip with this one instead of
  // paying for both in serial.
  const catalogPromise = fetchCatalog();
  startEarlyOwnedLandletLookup(); // #3873: "my lándlet" is asked while the builder id is still on its way
  setBuilderId(await ensureBuilderIdentity());
  if (!builderId) {
    // Declined to log in (closed #auth-modal without signing in/up) —
    // Build/Sell both require a real account now (docs/API.md's
    // "Authentication"), so there's nothing left to build on. N44: lands
    // on showShopAccessGate's shared end state, not a full enterShopMode()
    // call — see that function's own comment for why.
    catalogPromise.catch(() => {}); // abandoning it here -- avoid an unhandled-rejection warning if it fails
    setCurrentMode('shop');
    updateModeNavUI();
    showShopAccessGate();
    return;
  }
  // #2552: Build's own tween/edge-pan/controls/debug/selection-highlight
  // per-frame work — see buildModeFrameUpdate's own comment.
  registerModeFrameUpdate(buildModeFrameUpdate);
  refreshNotificationsBadge();
  refreshFriendsBadge();
  refreshDmBadge();
  // #2987: only here -- Build mode past its sign-in + verification gate --
  // never at page load: an unverified account's request would 403, which
  // the browser logs as a console error (e2e/auth.test.mjs caught exactly
  // that on its first version of this).
  refreshPendingRestorations();
  let instances;
  try {
    setCurrentLandletId(await resolveLandletId());
    const [catalog, remoteInstances, landletRecord, levels] = await Promise.all([
      catalogPromise, fetchInstances(currentLandletId), fetchLandlet(currentLandletId),
      fetchLandletLevels(currentLandletId),
    ]);
    setActiveCatalog(catalog);
    instances = remoteInstances;
    setMyBundles([]);
    setCommunityBundles([]);
    applyLandletShape(landletRecord);
    setCurrentLandletAreaM2(landletRecord.areaM2);
    setCurrentLandletLevels(levels);
    setCurrentLevelIndex(0);
    // #1831: neighbor outlines are a decorative, non-interactive visual-only
    // addition (see addBuildModeNeighborOutlines's own comment: "[n]ever
    // used as a raycast target... no interactivity guard is needed") -- not
    // something the builder needs before the scene itself becomes usable,
    // so this fetch moves off Build's blocking critical path.
    fetchAllLandlets()
      .then((allLandlets) => addBuildModeNeighborOutlines(landletRecord, allLandlets))
      .catch((err) => console.warn('Could not load neighboring landlet outlines:', err));
    // #1831: the bundle browser isn't needed until the builder actually
    // opens the catalog picker -- deferring this pair off the critical
    // path too, re-rendering the (already-safe-to-redraw) picker once it
    // resolves instead of blocking the whole scene on it. Shares
    // bundlePickerLoadToken with Save bundle and the rename/share/delete
    // handlers below (#1349/#1787's own guard) -- this fetch was already
    // in flight by the time Build mode's scene renders, so a builder who
    // saves a new bundle before it resolves must not have it clobbered by
    // this slower, now-stale snapshot landing after.
    loadBundlesIntoPicker(); // #4314: also keeps a failed request visible in the picker and asks again when it opens
  } catch (err) {
    console.warn('Backend unreachable, falling back to local/placeholder data:', err);
    setActiveCatalog(FALLBACK_CATALOG);
    setMyBundles([]);
    setCommunityBundles([]);
    setCurrentLandletId('starter-landlet');
    setCurrentLandletAreaM2(LANDLET_AREA_M2);
    setCurrentLandletLevels([]);
    setCurrentLevelIndex(0);
    // A previously-saved instance list (builder additions/removals/moves)
    // entirely replaces the starter set — not merged with it — since the
    // starter set is just a first-visit default, not content to preserve
    // alongside whatever the builder has actually done.
    instances = loadInstances() ?? DEFAULT_INSTANCES;
  }
  markLoadingStage('world'); // #3738: Build's data is in (or fell back), the way Shop's world data is
  renderLevelControls();

  buildCatalogPickerButtons();
  renderBundlePicker();
  // In parallel: each instance's model load is an independent fetch (and
  // most placed instances share just a handful of cached model URLs), so
  // there's no reason to load them one at a time.
  await Promise.all(instances.map((instance) => addInstanceToScene(instance)));
  // #3101: only now may a tab refocus reconcile against the server.
  markBuildSceneReady();
  requestAnimationFrame(() => markLoadingStage('frame')); // #3738: the first Build frame, as Shop reports its own
}
// Captured so openSellerModal() (see its own comment) can await whichever
// bootstrap this page load is running before trusting activeCatalog. #540
// gave 'sell' a real bootstrap() branch of its own (enterSellMode) — that
// branch must never itself await this promise (it can't resolve until
// bootstrap() — which is what's currently running enterSellMode — returns);
// enterSellMode's own comment covers why it opens the modal directly
// instead of going through openSellerModal() for that reason.
// Exported for src/sell/mode.js (#2647) -- its own openSellerModal awaits
// this same promise (see the comment above).
// #3738: every module has run by here, so the opening screen's "scripts" stage is
// reached; a bootstrap that fails says so on the screen (with Try again) rather
// than lifting it onto a half-built page.
markLoadingStage('scripts');
export const bootstrapPromise = bootstrap();
bootstrapPromise.then(hideLoadingScreen, (err) => {
  // #4817: a suspended account is refused Sell and Build (their identity calls answer 403 { suspended: true }), which is not a
  // connection problem. Say what happened; the button's reload lands on Shop (a plain load always does), so it says that.
  if (err?.body?.suspended) {
    failLoadingStage('Your account is suspended, so this part of higglehaven cannot open right now.');
    const retry = document.getElementById('loading-retry');
    if (retry) retry.textContent = 'Back to Shop';
    return;
  }
  failLoadingStage('higglehaven did not finish opening. Check your connection, then tap Try again.');
});
