// #2629 (last leaf of #2563, itself part of #2504/#2500's src/main.js
// module split -- see #2503's design comment and #2563's own breakdown
// comment for the full dependency map): enterShopMode itself -- the
// per-visit world-build sequence (identity gate, catalog/world/landlet
// fetch, wall/dome/ground construction, avatar spawn) that wires together
// every other shop/*.js leaf under #2563 (avatar.js #2623, flightMovement.js
// #2624, sky.js #2625, presenceAndContent.js #2626, worldSprites.js #2627,
// productCheckout.js #2628) -- plus disposeObject3D/unloadShopLandletInstances
// (the renderer-resource teardown helpers enterShopMode and several of
// those other leaves all call into) and reportRendererMemoryDiagnostic (the
// GPU-resource-count e2e test hook enterShopMode/avatar.js's own
// refreshEquippedShopAvatar call after a swap).
//
// Depends on every other shop/*.js leaf under #2563 having landed first --
// enterShopMode's own body is largely just calling into each of them in the
// same order/shape main.js always has.
//
// shopActive, shopWorldRadiusM, shopDomeMesh, shopLastLocation, and
// shopEquippedAvatarSkeletonSignature stay owned by main.js, same as before
// this leaf -- each is read by one or more sibling shop/*.js modules (or,
// for shopActive/shopEquippedAvatarSkeletonSignature, by main.js's own
// not-yet-extracted code too) via a plain reverse-imported binding, and this
// module was the only writer for all five even while it still lived in
// main.js. Since an ES import binding is read-only from the importing side,
// main.js now exports a setShopActive/setShopWorldRadiusM/setShopDomeMesh/
// setShopLastLocation/setShopEquippedAvatarSkeletonSignature setter for
// each, same shape world/state.js's own setCurrentMode etc. already
// established. Likewise SHOP_WALL_HEIGHT_M/SHOP_HIDDEN_BUILDER_UI_IDS/
// SHOP_PLOT_COLORS/plotColorKeyForLandlet/shapeForLandlet/pointInPolygonXY/
// shopAvatarFacing and the DOM elements (shopStatusEl/shopMoveJoystickEl/
// shopLookJoystickEl/shopFlyBtn/shopVerticalControlsEl/shopSignHintEl/
// shopCalendarHintEl) stay in main.js too -- each either used by code that
// stays there (showShopAccessGate's own decline branches, the sign/calendar
// click handlers, claim/flow.js's reverse import of shapeForLandlet/
// plotColorKeyForLandlet) or just never reassigned from here, so a plain
// reverse-imported read-only binding is enough.
//
// SHOP_LANDLET_CULL_MARGIN_M, the (dead-write, never
// actually read) shopWallMesh/shopWorldObjects fields, and the
// computeGaplessWorldRadius helper (with its own
// landletWorldPolygon/SHOP_COVERAGE_ANGLE_SAMPLES/SHOP_COVERAGE_RADIUS_STEP_M
// private helpers) all move here wholesale instead -- nothing outside
// enterShopMode ever referenced any of them, even back when it still lived
// in main.js. (#3502: the ground disc/wall/dome, with SHOP_WALL_MARGIN_M, the
// horizon colours and applyGroundCurvature, moved on to shop/enclosure.js so
// Sell mounts the same enclosure.)
import { renderShippingFilterField } from './shippingFilterField.js';
import { sayAvatarDidNotLoad } from './avatarLoadNotice.js';
import { installServerTrouble } from './serverTrouble.js'; // #5656
import { disposeBatchTiers } from './batchTiers.js';
import * as THREE from 'three';
import { WALK_WORDS, LOOK_WORDS, FLY_WORDS, FRIEND_WORDS, HEIGHT_WORDS } from '../ui/gestureWords.js';
import { markStartup } from '../ui/startupMarks.js';
import { failLoadingStage, markLoadingStage, quietLoadingScreen } from '../ui/loadingStages.js';
import { disposeOwnedMeshResources } from '../sharedModelResources.js';
import { shopGroundUsesBiomeTexture } from './groundLook.js';
import { landlet, createGroundTexture, normalizeGroundShapeUVs, disposeObject, disposeMaterialTextures } from '../world/models.js';
import { scene, camera, renderer, registerModeFrameUpdate, registerFacingOverride } from '../world/scene.js';
import { activeCatalog, setActiveCatalog } from '../world/state.js';
import { authInitPromise, accountRecoveryFlowActive, currentAuthUser, setWorldWithheld } from '../account/auth.js';
import { ensureShopperIdentity } from '../account/identity.js';
import {
  controls, rotateControls, translateControls, clearSelection,
  productMeshes, removeLowStockHighlight, landletElevationGroup,
  setActiveLowStockTemplateIds, setLowStockFilterMaxQty, setLowStockFilterMaxDays,
  clearSoldOutMarkerMeshes, setShowSoldOutMarkers, setSoldOutMarkers,
  removeSelectionOutline,
} from '../build/scene.js';
import { CATALOG as FALLBACK_CATALOG } from '../catalog.js';
import { retryCatalogLater } from './catalogRetry.js';
import {
  fetchCatalog, fetchWorld, fetchAllLandlets, fetchBuildersByIds,
  fetchMyEquippedAvatar, fetchMyEquippedAnimation, fetchOwnLastPresence,
  fetchMyOwnedAvatars, equipAvatar, fetchMyOwnedAnimations, equipAnimation,
} from '../api.js';
import { createWorldEnclosure } from './enclosure.js';
import { readWithRetry } from '../retryRead.js';
import {
  SHOP_HIDDEN_BUILDER_UI_IDS, showShopAccessGate,
  shopStatusEl, setShopControlsVisible,
  shopSignHintEl, shopCalendarHintEl,
  SHOP_PLOT_COLORS, plotColorKeyForLandlet, shapeForLandlet, pointInPolygonXY,
  shopAvatarPosition, shopAvatarFacing,
  setShopActive, setShopWorldRadiusM, setShopDomeMesh,
  setShopEquippedAvatarSkeletonSignature, setShopLastLocation,
} from '../main.js';
import { dateText } from '../dateText.js';
import {
  shopAvatar, setShopAvatar, createShopAvatar, createCustomShopAvatar,
  shopAvatarHeightM, shopAvatarCollisionHalfM, shopCameraAnchorHeightM,
  resetShopAvatarIdleState, refreshEquippedShopAvatar, setShopAvatarSwapStarter,
} from './avatar.js';
import {
  beginShopSpawn, updateShopMovement,
  getShopCameraLockToFacing, setShopCameraLockToFacing,
} from './flightMovement.js';
import { mountShopAvatar } from './mountShopAvatar.js';
import { beginAvatarSwapFog, beginAvatarFogHold } from './avatarSwapFog.js';
import { createArrivalFog } from './arrivalEffect.js';
import { settingsSectionEl } from '../settings/modal.js';
import { updateShopSky, currentShopSkyTimeS } from './sky.js';
import {
  shopLandlets, pickShopSpawnLocation, setShopBuilderLabels, updateShopLandletInfo,
  resetShopCurrentLandletEntry, accountMenuLandletInfoEl, isAccountSessionEnding, finishBatchCrossfades,
} from './presenceAndContent.js';
import {
  shopSigns, shopCalendars, shopReviews,
  nearestActiveSign, setNearestActiveSign, nearestActiveCalendar, setNearestActiveCalendar,
  shopTappedProduct, setShopTappedProduct,
  setShopReviewHintsVisible, setShopReviewHintsProduct,
  shopHighlightedProduct, setShopHighlightedProduct,
  disposeSignSprites, disposeCalendarSprites, disposeReviewSprites,
} from './worldSprites.js';
import { confettiBursts, disposeConfettiBurst } from './productCheckout.js';
import { closeProductCard } from './productCard.js';
import { recordRenderStateSample } from '../feedback/renderStateBuffer.js';
import { worldWorkQueue } from '../world/frameBudgetQueue.js';
import { frameMonitorSample } from '../world/frameMonitor.js';
import { showInlineActionStatus } from '../ui/inlineActionStatus.js';
import { readWornHint as readWornHintFor, writeWornHint as writeWornHintFor, hintKindForEquipped } from './wornHint.js';

// Skip building a ground mesh for a landlet with no chance of being seen
// (entirely beyond the wall, comfortably past any land's own footprint) —
// pure cost-cutting as the world grows, never aggressive enough to risk
// hiding a real sliver.
const SHOP_LANDLET_CULL_MARGIN_M = 40;

let shopWallMesh = null;
const shopWorldObjects = []; // ground meshes + the wild backdrop — disposed together on exit

// The mosaic tessellation guarantees no gaps *between* adjacent cells (see
// generate-mosaic's own doc comment in worker/index.js), but its outer
// edge is scalloped, not a perfect circle: some directions reach past the
// world radius, others fall short of it, since the world radius has been
// expanded several times since the mosaic was generated without new
// geometry necessarily following it out in every direction. A wall drawn
// as a plain circle at the world radius exposed bare "wild ground" in the
// short directions — real, but not part of any land, which is exactly the
// thing the wall exists to hide. This instead finds the largest circle
// that's fully covered by *some* landlet's polygon in every direction, by
// marching outward at each of many sampled angles and stopping at the
// first gap. The wall goes there, not at the administrative radius —
// landlets with geometry beyond it (the currently-generating ones) still
// get built normally and show whatever fraction of them the wall doesn't
// cut off, same as before.
const SHOP_COVERAGE_ANGLE_SAMPLES = 144;
const SHOP_COVERAGE_RADIUS_STEP_M = 2;
// A landlet without a real generated polygon still actually renders as a
// plain area-sized square (see shapeForLandlet's own fallback) — computing
// coverage against real polygons only, while excluding those squares
// entirely, used to make computeGaplessWorldRadius think there was a gap
// exactly where starter-landlet's own square visibly sits. Worse than
// merely inaccurate: starter-landlet ships with an empty polygon by
// default and only ever gets a real one via the one-time /land-candidates/
// generate-mosaic call, which the automatic world-growth job (see
// worker/index.js's autoGrowWorldIfNeeded) never runs — so in a real
// deployment relying solely on that automatic growth, the origin's
// "coverage" would come entirely from this fallback square, permanently.
// Mirrors shapeForLandlet's exact fallback math so this never disagrees
// with what's actually drawn.
function landletWorldPolygon(record) {
  if (record.polygon && record.polygon.length >= 3) {
    return record.polygon.map((p) => ({ x: record.center.x + p.x, y: record.center.y + p.y }));
  }
  const half = Math.sqrt(record.areaM2) / 2;
  return [
    { x: record.center.x - half, y: record.center.y - half },
    { x: record.center.x + half, y: record.center.y - half },
    { x: record.center.x + half, y: record.center.y + half },
    { x: record.center.x - half, y: record.center.y + half },
  ];
}

function computeGaplessWorldRadius(landlets, worldRadiusM) {
  const worldPolygons = landlets.map(landletWorldPolygon);
  if (worldPolygons.length === 0) return worldRadiusM; // nothing to measure coverage against yet
  let minCovered = worldRadiusM;
  for (let i = 0; i < SHOP_COVERAGE_ANGLE_SAMPLES; i++) {
    const angle = (i / SHOP_COVERAGE_ANGLE_SAMPLES) * Math.PI * 2;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    let covered = 0;
    for (let r = SHOP_COVERAGE_RADIUS_STEP_M; r <= worldRadiusM; r += SHOP_COVERAGE_RADIUS_STEP_M) {
      const insideAny = worldPolygons.some((polygon) => pointInPolygonXY(dx * r, dy * r, polygon));
      if (!insideAny) break;
      covered = r;
    }
    minCovered = Math.min(minCovered, covered);
  }
  return minCovered;
}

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
// at this exact point in the call stack. Reading renderer.info.memory
// immediately here caught that gap: the outgoing avatar's resources already
// gone, the incoming one's not yet counted, undercounting by exactly the
// incoming avatar's own geometry/texture count until some future render.
//
// #2690: an earlier fix here (while this function still lived in main.js,
// before #2629 moved it here) deferred the read via a double
// requestAnimationFrame, betting that the app's own animate() loop
// (world/scene.js) would render the new avatar somewhere in that two-frame
// gap. It usually does, but nothing actually guarantees the ordering: this
// function's own first rAF callback and animate()'s next-frame callback
// race each other to be *registered* first, and under enough CI load/jitter
// that race can go either way, occasionally leaving the incoming avatar's
// geometries/textures still one frame short of being drawn (and therefore
// counted) by the time the second callback reads renderer.info.memory —
// the "13 vs baseline 15" mismatch e2e/avatar-picker-settings.test.mjs
// caught. Rendering synchronously right here sidesteps the race instead of
// betting on it: the scene graph is already fully updated by this point in
// every call site (right after scene.add()), so this render call counts
// the incoming avatar's resources immediately and deterministically,
// without waiting on — or racing — the next animate() frame at all. Still
// returns a (resolved) promise so both call sites' existing `await` keeps
// working unchanged.
export function reportRendererMemoryDiagnostic() {
  renderer.render(scene, camera);
  window.__rendererMemory = { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures };
  return Promise.resolve();
}

// #4484 (does a long session keep every product model it ever loaded?): what the page holds right now, read by the
// live-site script's `mem` step and by e2e. Read only; the heap figure exists in Chromium only.
window.__shopMemoryNow = () => ({
  geometries: renderer.info.memory.geometries,
  textures: renderer.info.memory.textures,
  heapMb: typeof performance !== 'undefined' && performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
  ...(window.__modelCacheSizes?.() ?? {}),
});

export function disposeObject3D(object) {
  object.traverse((child) => {
    // #1370: same Sprite gap disposeObject's own fix just closed — e.g. the
    // shop avatar's afkSprite is a THREE.Sprite, not a Mesh, so it (and its
    // SpriteMaterial's CanvasTexture) was silently skipped by this traverse
    // every time a shop avatar was swapped/unequipped.
    if (child.isSprite) {
      if (child.material) {
        disposeMaterialTextures(child.material);
        child.material.dispose();
      }
      return;
    }
    if (!child.isMesh) return;
    // #1560: same shared-with-the-cached-model rule as disposeObject.
    // #1359: same texture-leak gap disposeObject's own fix just closed.
    disposeOwnedMeshResources(child, disposeMaterialTextures);
  });
}

// #3396: releasing what left the scene is the least urgent world work: it runs
// after anything still being built (whose priority is minus its apparent size).
const DISPOSE_QUEUE_PRIORITY = 1e9;

export function unloadShopLandletInstances(entry) {
  entry.loaded = false;
  entry.loadToken++; // invalidate any in-flight loadShopLandletInstances call, reload or not
  // #3396: items still waiting to be built are cancelled; items already in the
  // scene leave it now, but their GPU resources are released a few at a time
  // inside the per-frame budget instead of hundreds in one frame. Disposal is
  // queued last, behind any load that is under way.
  if (entry.loadGroup) {
    worldWorkQueue.dropGroup(entry.loadGroup);
    entry.loadGroup = null;
  }
  // #3407: release every arrival fog and put the plain materials back before the
  // items leave, so nothing is left dissolved, fogged or leaked.
  if (entry.arrivalRun) {
    entry.arrivalRun.dispose();
    entry.arrivalRun = null;
  }
  // #4391: the arrivals and departures of a change of version are released the same way. Whatever was still
  // fading out leaves now, and what the diff showed (and the version it was) is forgotten with the load.
  for (const run of entry.versionRuns ?? []) run.dispose();
  entry.versionRuns = [];
  // Whatever was still fading out leaves now: those already fading are handed back by dispose(); those still waiting
  // for their turn in the budget are removed here.
  if (entry.departureGroup) {
    worldWorkQueue.dropGroup(entry.departureGroup);
    entry.departureGroup = null;
  }
  for (const run of entry.departureRuns ?? []) run.dispose();
  entry.departureRuns = [];
  for (const object of entry.leavingObjects ?? []) {
    object.removeFromParent(); // a batched placement's handle hangs under the group's holder, not the group (#6063)
    worldWorkQueue.enqueue(() => disposeObject3D(object), { priority: DISPOSE_QUEUE_PRIORITY });
  }
  entry.leavingObjects = new Set();
  entry.shownInstances = null;
  entry.shownVersionId = undefined;
  entry.batchBuildCounter = null; // #4483: the builds of the load that ended are dropped or abandon themselves; their count goes with them
  for (const object of entry.objects) {
    object.removeFromParent();
    worldWorkQueue.enqueue(() => disposeObject3D(object), { priority: DISPOSE_QUEUE_PRIORITY });
  }
  entry.objects = [];
  // #3402: batches of identical placements drawn by shared instanced meshes
  // (their handles are in entry.objects above and were removed with them). The
  // instance buffers and the model clone that owns the materials are released
  // like everything else, a few at a time inside the frame budget.
  for (const batch of entry.batches) {
    finishBatchCrossfades(batch); // #4062: nothing is left dissolving, cloned or hidden
    entry.group.remove(batch.root);
    worldWorkQueue.enqueue(() => {
      for (const mesh of batch.meshes) mesh.dispose();
      disposeObject3D(batch.container);
      // #3403: the mid and far sets and the model clones that own their materials.
      disposeBatchTiers(batch);
      for (const container of batch.tierContainers ?? []) disposeObject3D(container);
    }, { priority: DISPOSE_QUEUE_PRIORITY });
  }
  entry.batches = [];
  for (const sign of [...shopSigns]) {
    if (sign.group !== entry.group) continue;
    disposeSignSprites(sign);
    shopSigns.splice(shopSigns.indexOf(sign), 1);
    if (nearestActiveSign === sign) {
      setNearestActiveSign(null);
      shopSignHintEl.classList.remove('visible');
    }
  }
  for (const calendar of [...shopCalendars]) {
    if (calendar.group !== entry.group) continue;
    disposeCalendarSprites(calendar);
    shopCalendars.splice(shopCalendars.indexOf(calendar), 1);
    if (nearestActiveCalendar === calendar) {
      setNearestActiveCalendar(null);
      shopCalendarHintEl.classList.remove('visible');
    }
  }
  // #1995: credit orbs never load for a claimed landlet at all (see
  // updateShopProximity's own comment — only ever greenbelt, torn down by
  // unloadCreditOrbsForLandlet instead), so there's nothing of theirs to
  // clean up here.
  for (const review of [...shopReviews]) {
    if (review.group !== entry.group) continue;
    disposeReviewSprites(review);
    shopReviews.splice(shopReviews.indexOf(review), 1);
    // The tapped product's own mesh is about to be disposed below — clear
    // the reference and hide its info/buy/review hints rather than leaving
    // them pointing at (and this landlet's next load potentially reusing) a
    // stale entry.
    if (shopTappedProduct === review) {
      setShopTappedProduct(null);
      setShopReviewHintsVisible(false);
      setShopReviewHintsProduct(null);
      // #1811: the preview's own template/model would otherwise keep
      // pointing at a mesh that's about to be disposed (#3651: now the card,
      // which reads the mesh every frame to stay beside it).
      closeProductCard();
    }
    // #1810: same reasoning as the hints just above -- the highlight's own
    // BoxHelper/fill reference this review's mesh directly, which is about
    // to be disposed below, so it can't wait for the next updateReviewFade
    // tick to notice the tapped product is gone.
    if (shopHighlightedProduct === review) {
      removeSelectionOutline(review.mesh);
      setShopHighlightedProduct(null);
    }
  }
  // Any confetti burst still mid-flight on this landlet would otherwise
  // keep animating on (and eventually try to remove itself from) a group
  // whose other contents just got disposed above.
  for (const burst of [...confettiBursts]) {
    if (burst.group !== entry.group) continue;
    disposeConfettiBurst(burst);
    confettiBursts.splice(confettiBursts.indexOf(burst), 1);
  }
}

// #4391: takes placed items out of everything a shopper can interact with (their review sprites, and the product
// card, hints and highlight if they were on one) while they are still drawn, so a change of version can let them fade
// out instead of removing them in one frame. One pass over the reviews for the whole set. Their pictures are the
// caller's to remove and dispose afterwards. Signs and calendars are not handled here: the caller does not let them
// leave this way.
export function unregisterShopObjects(entry, objects) {
  const leaving = [];
  const kept = [];
  for (const review of shopReviews) {
    if (review.group === entry.group && objects.has(review.mesh)) leaving.push(review);
    else kept.push(review);
  }
  if (!leaving.length) return;
  shopReviews.splice(0, shopReviews.length, ...kept);
  for (const review of leaving) {
    disposeReviewSprites(review);
    if (shopTappedProduct === review) {
      setShopTappedProduct(null);
      setShopReviewHintsVisible(false);
      setShopReviewHintsProduct(null);
      closeProductCard();
    }
    if (shopHighlightedProduct === review) {
      removeSelectionOutline(review.mesh);
      setShopHighlightedProduct(null);
    }
  }
}

// Builds (or rebuilds, for #2996's refreshShopLandletRecords) a landlet's
// own ground plane — extracted out of enterShopMode's own construction loop
// unchanged so both call sites share the exact same shape/color logic. The
// caller owns adding/removing the result from its own group; this never
// touches the scene graph itself.
export function buildShopGroundMesh(record) {
  // #220/#2371: a greenbelt plot's texture varies by its real biome (#2370's
  // ingested data), falling back to the default/unclassified look when no real
  // classification exists at its location yet.
  // #3262 (owner decision 2026-11-08): a claimed plot gets the same ground, so
  // the shopper sees what the builder sees (see groundLook.js). Only
  // water keeps its flat SHOP_PLOT_COLORS fill (#5262: a generating plot gets the ground too).
  const plotColorKey = plotColorKeyForLandlet(record);
  const texturedGround = shopGroundUsesBiomeTexture(plotColorKey);
  const groundMaterial = texturedGround
    ? new THREE.MeshStandardMaterial({ map: createGroundTexture(record.biome) })
    : new THREE.MeshStandardMaterial({ color: SHOP_PLOT_COLORS[plotColorKey] ?? 0x4caf50 });
  const groundGeometry = new THREE.ShapeGeometry(shapeForLandlet(record));
  if (texturedGround) normalizeGroundShapeUVs(groundGeometry);
  const groundMesh = new THREE.Mesh(groundGeometry, groundMaterial);
  // #2851: Shop mode's own ground mesh never called curveGroundGeometry
  // (world-curvature *between* landlets is a separate, unaddressed
  // problem here -- see applyLandletShape's own comment on this) --
  // this plot-level real elevation offset is independent of that, just
  // a uniform z lift for this one landlet's own real terrain height.
  // #2871: the lift itself lives on the caller's own group.position.z (so
  // instances/orbs get it too) -- this is just the pre-existing small
  // anti-z-fighting epsilon, unrelated to elevation.
  groundMesh.position.z = 0.02;
  return groundMesh;
}

// #3745: how old the early catalog/world/landlets requests may be when the
// sign-in gate passes before they are used as they are.
const SHOP_PREFETCH_MAX_AGE_MS = 2000;

let activeAvatarSwap = null; // #3905: the fog hiding the swap of the equipped avatar in, stepped each frame
// added for #4109 -- an e2e needs to know when an avatar's fog (the arrival hold or a swap) is gone, because the
// fog's own soft texture is alive until then and would otherwise be counted as an avatar leak.
function setActiveAvatarSwap(swap) {
  activeAvatarSwap = swap;
  window.__shopAvatarSwapFogActive = Boolean(swap);
}

// #3905, #4109: puts a body in place inside a puff of fog at the avatar (the one at mount, and every re-equip
// from the avatar picker). Returns { done }, resolved once `commit` has run.
function startAvatarSwap(commit) {
  activeAvatarSwap?.cancel();
  const reducedMotion = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const swap = beginAvatarSwapFog({
    createFog: createArrivalFog, parent: scene, getPosition: () => shopAvatarPosition,
    commit, nowMs: performance.now(), reducedMotion,
  });
  setActiveAvatarSwap(swap.released ? null : swap);
  return swap;
}

// #5804: putting on an avatar the person owns, one way from anywhere it is offered (its row in Settings, the confirmation after a purchase).
export async function wearOwnedAvatar(templateId) {
  const newEquipped = await equipAvatar(templateId);
  // #1164: keep the Shop-mode buy hint's own compatibility note
  // (productInfoText) current — without this, re-equipping while
  // already in Shop mode left it comparing against whichever
  // avatar was equipped when enterShopMode last ran.
  setShopEquippedAvatarSkeletonSignature(newEquipped.skeletonSignature);
  // #4106: remember the new body now, so the next arrival waits in fog for it instead of drawing the standard one.
  writeWornHintFor(localStorage, currentAuthUser?.userId, hintKindForEquipped(newEquipped));
  await refreshEquippedShopAvatar(newEquipped.modelUrl, newEquipped.clipRoles);
  return newEquipped;
}

export async function enterShopMode() {
  installServerTrouble(); // #5656
  // Safe regardless of whether the identity gate just below passes — Build
  // UI has nothing to do with an identity check, and hiding it before that
  // gate (rather than after) means a declined/pending login never leaves
  // Build-mode chrome visible behind the auth modal.
  for (const id of SHOP_HIDDEN_BUILDER_UI_IDS) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
  controls.enabled = false;

  // #3745 (part of #3735, the slow open): the catalog, world and landlets are
  // public and need nothing from the sign-in checks, so they start now and are
  // awaited where they are used below, instead of after the checks finish one
  // by one. The gate still runs first and a declined login still stops before
  // anything is built; a failure still falls back exactly as it did (the
  // catch below on each), and the no-op catch here only keeps a request that
  // is never awaited (a declined login) from being reported as unhandled.
  // A person who sits at the sign-in prompt would otherwise get a world as old
  // as that wait, so when the gate takes longer than SHOP_PREFETCH_MAX_AGE_MS
  // the requests are made again after it (the early ones were a head start,
  // not an answer).
  const startPublicLoads = () => {
    const catalog = fetchCatalog();
    const worldAndLandlets = Promise.all([fetchWorld(), fetchAllLandlets()]);
    // #5150: the server answers a request with no session (or an account that has not cleared the card-or-ID step) with a refusal,
    // so a prefetch started before sign-in fails by design. It is made again after the gate (below), never used as an answer.
    const loads = { catalog, worldAndLandlets, startedAt: performance.now(), refused: false };
    catalog.catch(() => { loads.refused = true; });
    worldAndLandlets.catch(() => { loads.refused = true; });
    return loads;
  };
  let publicLoads = startPublicLoads();

  // N44 (owner, Control Room, 2026-09-12): Shop mode used to need no
  // identity at all — see ensureShopperIdentity's own comment for why that
  // changed. Gated before any of this function's own scene work below,
  // matching docs/SPEC.md §6's "gate first, then build the experience"
  // design (previously only actually applied to Build/Sell's own entry
  // points, not Shop's).
  await authInitPromise;
  markStartup('auth-checked');
  // A verify-email/password-reset/Didit-return link visit already opened
  // its own specific #auth-modal (or #verify-modal) view as part of
  // authInitPromise above — this gate skips itself entirely rather than
  // calling requireLogin, which would call openAuthModal and unconditionally
  // overwrite that view (openAuthModal always calls showAuthView(view) when
  // logged out), clobbering the very thing the visitor came here to do. The
  // world still loads normally underneath, exactly as it did before this
  // gate existed — only the login/verification prompt itself is skipped.
  if (!accountRecoveryFlowActive) {
    const shopper = await ensureShopperIdentity();
    markStartup('identity-checked');
    if (!shopper) {
      // Declined login or verification — this is now a genuine dead end
      // until the next fresh mode-nav reload retries the gate (see
      // showShopAccessGate's own comment on why Build/Sell/layoutPreview's
      // own decline branches land here too, rather than each re-triggering
      // this same gate a second time).
      showShopAccessGate();
      return;
    }
  } else if (!currentAuthUser) {
    // #5150: a visitor who came through an email link and is not signed in sees the link's own message and nothing of the world when
    // the server refuses a request with no session (it does on the live site; the suites pin that off, and then the world loads
    // underneath as it always did). With nothing to draw, signing in starts Shop afresh through the gate (setWorldWithheld).
    await Promise.allSettled([publicLoads.catalog, publicLoads.worldAndLandlets]);
    if (publicLoads.refused) {
      setWorldWithheld(true);
      showShopAccessGate();
      return;
    }
  }
  markLoadingStage('signedin'); // #3738
  if (publicLoads.refused || performance.now() - publicLoads.startedAt > SHOP_PREFETCH_MAX_AGE_MS) publicLoads = startPublicLoads();

  // #3745: what needs the signed-in user starts the moment sign-in is known and
  // runs while the world below is still loading. Same conditions as where each
  // was fetched before (the last position skips the account-recovery path; the
  // avatar and animation are read by mountShopAvatar, which only uses them when
  // logged in), and a failure surfaces to the same catch as before.
  const lastPresenceLoad = currentAuthUser && !accountRecoveryFlowActive ? fetchOwnLastPresence() : null;
  lastPresenceLoad?.catch(() => {});
  const equippedAvatarLoad = currentAuthUser ? fetchMyEquippedAvatar() : null;
  const equippedAnimationLoad = currentAuthUser ? fetchMyEquippedAnimation() : null;
  equippedAvatarLoad?.catch(() => {});
  equippedAnimationLoad?.catch(() => {});

  // shopFlyBtn/shopVerticalControlsEl are deliberately NOT marked visible
  // here — #119/#688: they used to be, but this app now blocks Shop's own
  // entry on ensureShopperIdentity (N44/#678) before ever reaching this
  // point, and the spawn-flying decision below (#1175: every spawn now
  // flies, not just a first-ever visit) still waits on fetchCatalog/
  // fetchWorld/fetchAllLandlets to actually resolve first. Marking the fly
  // button visible this early let it appear on screen — already showing
  // its default grounded look — for that whole fetch window, only flipping
  // to the tilted "flying" look once setShopFlyBtnFlying(true) finally
  // runs: a real, visible flash of the wrong state for every visitor (and
  // the exact race #688's own e2e failure caught, once the identity gate
  // made that window long enough to reliably lose). Made visible below
  // instead, together with the moment the correct state is actually
  // decided.
  shopStatusEl.classList.add('visible');
  shopStatusEl.textContent = 'Loading the world…';

  // The builder scene's placeholder square (see applyLandletShape) has
  // nothing to do with Shop mode's own per-landlet ground meshes.
  scene.remove(landlet);
  landlet.geometry.dispose();
  landlet.material.dispose();

  // Shop can be entered without a reload — Identity -> Shop, not just
  // fresh from the builder-choice screen — so whatever was actually built
  // this session is very likely still sitting in productMeshes. Those
  // meshes are positioned in the single active landlet's *local*
  // coordinates (the builder scene only ever shows one landlet, so its
  // local origin doubles as the scene origin) rather than that landlet's
  // real world position, which is what Shop mode's own per-landlet groups
  // use. Left in place, they'd clutter the scene somewhere near the world
  // origin — disconnected from, and easily mistaken for missing/wrong
  // versions of, that same landlet's content once Shop loads it fresh (in
  // the right place) as the camera gets close. This only tears down the
  // in-memory scene, not anything on the server — nothing here is deleted,
  // just no longer shown twice in two different places.
  clearSelection();
  translateControls.detach();
  rotateControls.detach();
  for (const mesh of productMeshes) {
    removeLowStockHighlight(mesh);
    landletElevationGroup.remove(mesh);
    disposeObject(mesh);
  }
  productMeshes.length = 0;
  // #1950: Build-mode-only state -- nothing to highlight once its scene is
  // torn down, and a stale filter would otherwise silently reapply itself
  // (matching nothing, harmlessly, but still wrong) if Build is re-entered
  // later without Settings ever being reopened to reset it.
  setActiveLowStockTemplateIds(null);
  setLowStockFilterMaxQty(null);
  setLowStockFilterMaxDays(null);
  // #2068: same reasoning as the low-stock reset just above -- the ghost
  // boxes belong to the Build scene being torn down right here, and the
  // toggle/list themselves reset too so re-entering Build later starts
  // clean rather than silently reapplying a stale toggle.
  clearSoldOutMarkerMeshes();
  setShowSoldOutMarkers(false);
  setSoldOutMarkers([]);

  try {
    setActiveCatalog(await publicLoads.catalog);
    markStartup('catalog-loaded');
  } catch {
    setActiveCatalog(FALLBACK_CATALOG);
    // #4295: the sample catalog has none of the real products, so every placement would stay "never arrives" for
    // the whole visit. Ask again in the background; when the real catalog arrives, the landlets that loaded without
    // it are put away and the next proximity pass loads them again with it (arriving through fog as usual).
    retryCatalogLater({
      fetchCatalog,
      onCatalog: (catalog) => {
        setActiveCatalog(catalog);
        for (const entry of shopLandlets.values()) if (entry.loaded) unloadShopLandletInstances(entry);
      },
    });
  }

  // #681: which custom avatar (if any) this account has equipped — never
  // blocks Shop mode entry on failure, same as activeCatalog's own
  // fallback just above; falls back to today's hardcoded default avatar.
  // Only attempted when actually logged in: the accountRecoveryFlowActive
  // branch above deliberately skips ensureShopperIdentity, so Shop mode
  // can still be reached fully anonymous (mid verify-email/password-reset
  // flow) — calling this endpoint anyway would 401, and unlike a caught
  // JS exception, Chromium logs a failed resource load as a console error
  // regardless of the try/catch (found via e2e/auth.test.mjs's own
  // logout -> reset-password reload tripping its errors.length === 0
  // check).
  // #3294: the equipped avatar and applied animation are fetched, and the
  // avatar built and mounted, together by mountShopAvatar below (the same
  // function the Sell world view uses); it only fetches when logged in.

  // #1176: the shopper's own last-reported position, if any — powers the
  // "Go to last location" button shown during the spawn orbit below. Never
  // blocks Shop mode entry on failure, same as equippedAvatarModelUrl just
  // above — but unlike that one, this also skips the call entirely during
  // accountRecoveryFlowActive, not just when logged out: GET /api/presence/me
  // is gated by requireSessionBuilder (full age/trust-tier verification,
  // same bar every other presence endpoint already uses), while the
  // equipped-avatar endpoint above only requires a login. A logged-in-but-
  // not-yet-verified account reaching Shop mode specifically through the
  // accountRecoveryFlowActive path (its own comment above: "mid verify-
  // email/password-reset flow") would otherwise call this anyway and get a
  // real 403 — caught here same as any other failure, but Chromium still
  // logs the failed resource load as a console error regardless of the
  // catch (the exact e2e/auth.test.mjs failure mode equippedAvatarModelUrl's
  // own comment already describes for a 401; this is that same shape for a
  // 403 instead, found via that file's own errors.length === 0 check during
  // its reset-password flow). null (no button shown) either way.
  setShopLastLocation(null);
  if (lastPresenceLoad) {
    try {
      setShopLastLocation(await lastPresenceLoad);
      markStartup('last-location-loaded');
    } catch (err) {
      console.warn('Could not fetch last known location:', err);
    }
  }

  let world;
  let allLandlets;
  try {
    [world, allLandlets] = await publicLoads.worldAndLandlets;
    markStartup('world-loaded');
  } catch (err) {
    // #5180: the adult gate refused the read; the step is the message (see quietLoadingScreen), not a failed load.
    if (err?.code === 'adult_gate') { quietLoadingScreen(); return; }
    shopStatusEl.textContent = err.message || 'Couldn\'t load the world.';
    // #3738: the opening screen says so too, and offers Try again.
    failLoadingStage(`${err.message || 'The world did not load.'} Check your connection, then tap Try again.`);
    return;
  }
  markLoadingStage('world'); // #3738
  // Builder display labels for updateShopLandletInfo — supplementary, so a
  // failure here just leaves shopBuilderLabels empty (falls back to "an
  // unknown builder" per-landlet) rather than blocking Shop mode itself.
  // #717 (sub-issue of #711): scoped to exactly the owners with a visible
  // landlet right now, via the already-fetched allLandlets above, instead
  // of fetchBuilders' entire roster — naturally bounded by how many
  // distinct owners are on-screen, not the total account count, so this
  // doesn't need its own pagination once GET /api/builders gets a LIMIT
  // (#715).
  resetShopCurrentLandletEntry();
  accountMenuLandletInfoEl.hidden = true;
  const visibleOwnerBuilderIds = [...new Set(
    allLandlets.map((landlet) => landlet.ownerBuilderId).filter((id) => id),
  )];
  // #4298: one failed read used to leave "an unknown builder" on every lándlet for the session, so it is asked
  // again after a short wait (twice at most) before the fallback is accepted.
  readWithRetry(() => fetchBuildersByIds(visibleOwnerBuilderIds))
    .then((builders) => {
      setShopBuilderLabels(new Map(builders.map((b) => [b.builderId, b.label])));
      // #1172: updateShopLandletInfo only re-renders on a landlet-transition
      // (found === shopCurrentLandletEntry short-circuits otherwise), so a
      // shopper who spawned already standing on a landlet before this fetch
      // resolved would see the "unknown builder" fallback stuck until they
      // walked off and back. Forcing shopCurrentLandletEntry back to null
      // makes the next call recompute from scratch and re-render — same
      // effect as the bootstrap reset above, just re-triggered once real
      // labels are in.
      resetShopCurrentLandletEntry();
      updateShopLandletInfo();
    })
    .catch(() => {});

  // The wall sits at the largest gap-free radius, not the administrative
  // world radius itself — see computeGaplessWorldRadius's doc comment.
  const shopWorldRadiusM = computeGaplessWorldRadius(allLandlets, world.radiusM);
  setShopWorldRadiusM(shopWorldRadiusM);

  // #3502: the ground disc, wall and dome (with the drifting sky) are the
  // world's one enclosure (shop/enclosure.js), also mounted around Sell's
  // showroom. The visible world stops at the wall -- no glimpse of "wild
  // ground" that isn't actually any land's own polygon.
  const enclosure = createWorldEnclosure({ radiusM: shopWorldRadiusM });
  for (const object of enclosure.objects) {
    scene.add(object);
    shopWorldObjects.push(object);
  }
  shopWallMesh = enclosure.wall;
  setShopDomeMesh(enclosure.dome);

  for (const record of allLandlets) {
    // Nothing this far past the wall could ever show even a sliver — skip
    // building geometry for it at all rather than paying for meshes no
    // camera position can ever see.
    const distanceFromOrigin = Math.hypot(record.center.x, record.center.y);
    if (distanceFromOrigin - SHOP_LANDLET_CULL_MARGIN_M > world.radiusM) continue;

    const group = new THREE.Group();
    // #2871: the real per-landlet elevationM lift lives on `group` itself,
    // not just groundMesh below — every placed product instance and credit
    // orb (loadShopLandletInstances/loadCreditOrbsForLandlet,
    // presenceAndContent.js) is added as a child of this same group with no
    // elevation term of its own, so putting the offset here is what makes
    // them move with the ground instead of staying at the old baseline.
    group.position.set(record.center.x, record.center.y, record.elevationM ?? 0);
    const groundMesh = buildShopGroundMesh(record);
    group.add(groundMesh);
    scene.add(group);
    shopLandlets.set(record.landletId, {
      record, group, groundMesh, loaded: false, loadToken: 0, objects: [], batches: [],
      // #1995: orbs' own load state, independent of loaded/loadToken/
      // objects above -- see updateShopProximity's own comment on why.
      orbsLoaded: false, orbLoadToken: 0,
    });
  }

  // #3294: one shared function builds and mounts the avatar (see
  // src/shop/mountShopAvatar.js for the behaviour it keeps, including the
  // #1358 dispose of a previous round trip's avatar and the fallbacks).
  setShopAvatarSwapStarter(startAvatarSwap); // #4109: a re-equip from the picker swaps the body in fog too
  await mountShopAvatar({ scene, isLoggedIn: () => Boolean(currentAuthUser) && !isAccountSessionEnding() }, {
    // #3745: already started above once sign-in was known.
    fetchMyEquippedAvatar: () => equippedAvatarLoad ?? fetchMyEquippedAvatar(),
    fetchMyEquippedAnimation: () => equippedAnimationLoad ?? fetchMyEquippedAnimation(),
    setEquippedAvatarSkeletonSignature: setShopEquippedAvatarSkeletonSignature,
    getShopAvatar: () => shopAvatar, setShopAvatar, disposeObject3D,
    createCustomShopAvatar, createShopAvatar,
    shopAvatarHeightM, shopAvatarCollisionHalfM, shopCameraAnchorHeightM,
    resetShopAvatarIdleState,
    // #3905: the equipped avatar replaces the default body inside a puff of fog, not as a pop.
    beginAvatarSwap: startAvatarSwap,
    cancelAvatarSwap: () => { activeAvatarSwap?.cancel(); setActiveAvatarSwap(null); },
    onModelFailed: sayAvatarDidNotLoad, // #4067
    // #4067: someone who may wear a model of their own is shown fog, not the default body, until it is known.
    beginAvatarFogHold: () => {
      activeAvatarSwap?.cancel();
      const reducedMotion = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const hold = beginAvatarFogHold({
        createFog: createArrivalFog, parent: scene, getPosition: () => shopAvatarPosition,
        nowMs: performance.now(), reducedMotion,
      });
      setActiveAvatarSwap(hold.released ? null : hold);
      return hold;
    },
    readWornHint: () => readWornHintFor(localStorage, currentAuthUser?.userId),
    writeWornHint: (kind) => writeWornHintFor(localStorage, currentAuthUser?.userId, kind),
  });
  markStartup('avatar-mounted');
  await reportRendererMemoryDiagnostic(); // see disposeObject3D's neighboring comment on this (#1358)
  // #1175 (docs/SPEC.md §1/§2): every spawn — not just a first-ever visit —
  // starts already flying, above a random world location, facing the
  // world center, and slowly orbiting it clockwise until the shopper gives
  // any navigation input — see beginShopSpawn (src/shop/flightMovement.js,
  // #2624) for the rest of this reset.
  // #1630: pickShopSpawnLocation (not a bare Math.random() pair) so the
  // spawn location avoids landing on a water landlet.
  const { radiusM: spawnOrbitRadiusM, yaw: spawnYaw } = pickShopSpawnLocation();
  beginShopSpawn(spawnOrbitRadiusM, spawnYaw);
  // Now that the correct grounded/flying look is actually applied, safe to
  // reveal (see this function's own comment on why these two specifically
  // wait until here, unlike the other Shop HUD elements above).
  // #3442/#3650: the Shop controls (the flying arrows, and the flag the voice
  // button and the assistant panel read) arrive together, here.
  setShopControlsVisible(true);
  // Not just clearing the text — an empty .visible pill still shows its
  // own padding/background as a small blank rectangle, which sat directly
  // on top of the wordmark (both anchored at the same top:10/left:12 spot)
  // once the world finished loading. Hiding it outright once there's
  // nothing left to say is the actual fix; the "Loading the world…"/error
  // paths above re-add .visible themselves whenever there's real text.
  shopStatusEl.textContent = '';
  shopStatusEl.classList.remove('visible');
  setShopActive(true);
  // #3738: the opening screen's last stage is the first frame the world draws.
  requestAnimationFrame(() => markLoadingStage('frame'));
  // #2552: Shop's own per-frame work (movement + sky) and its own avatar-
  // facing value for the compass (eases toward movement direction rather
  // than tracking the camera instantly, unlike every other mode's default
  // camera-derived bearing — see world/scene.js's own comment).
  registerModeFrameUpdate((now) => {
    updateShopMovement(now);
    updateShopSky(now);
    if (activeAvatarSwap?.step(now)) setActiveAvatarSwap(null); // #3905: the fog over the avatar swap
    // #2717: feed the render-state ring buffer (src/feedback/
    // renderStateBuffer.js) a fresh snapshot every frame -- it throttles
    // itself to ~1Hz internally (see that module's own comment), so it's
    // cheap to call unconditionally here rather than this callback needing
    // its own timer. "shop id" isn't included -- see that module's own
    // comment on why (GET /api/world is a singleton; there's no id to
    // capture yet).
    recordRenderStateSample(now, {
      mode: 'shop', // #3302: which mode the report came from (Build and Sell now feed this buffer too)
      cameraPosition: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      avatarPosition: { x: shopAvatarPosition.x, y: shopAvatarPosition.y, z: shopAvatarPosition.z },
      avatarFacingRad: shopAvatarFacing,
      uTime: currentShopSkyTimeS(),
      worldRadiusM: shopWorldRadiusM,
      // added for #3396 -- load freeze; need the longest gap between frames in the
      // last second and the long-task count to tell a main-thread stall from a slow network
      ...frameMonitorSample(now),
    });
  });
  registerFacingOverride(() => shopAvatarFacing);
}

// #2565 (leaf of #2504/#2500, Option A per owner decision 2026-10-28): the
// Settings modal's Shop tab -- extracted wholesale from src/main.js.
// settings/modal.js's renderSettingsSection just calls this rather than
// reaching into Shop's own state directly.
//
// animationCompatibility/animationCompatibilityLabel move here too (My
// Animations' own compatibility badges are the only call site left in
// main.js once this leaf moves out) -- exported for shop/worldSprites.js's
// own productInfoText to import from here instead of from main.js.

// #1164 (sub-issue of #1161): shared by this file's own two compatibility
// surfaces (this settings panel, and the Shop-mode buy hint in
// shop/worldSprites.js) so "what does compatible/incompatible/unknown
// actually mean" lives in exactly one place. Exact-match string equality
// (#1162's own contract — see computeSkeletonSignature's doc comment on why
// this is never fuzzy), gated on both signatures actually being present:
// `null` either means "the default procedural avatar" (no skeleton at all,
// see myAvatarJson's own comment) or "this animation file carries no
// skeleton," and neither can ever match anything, compatible or not.
export function animationCompatibility(animationSignature, avatarSignature) {
  if (!avatarSignature) return 'no-avatar';
  if (!animationSignature) return 'unknown';
  return animationSignature === avatarSignature ? 'compatible' : 'incompatible';
}

export function animationCompatibilityLabel(compatibility) {
  switch (compatibility) {
    case 'compatible': return 'Compatible with your equipped avatar';
    case 'incompatible': return 'Incompatible with your equipped avatar';
    case 'no-avatar': return 'Equip a custom avatar to check compatibility';
    default: return 'Compatibility unknown';
  }
}

// Owner: "I want the instructional note at the bottom of the shop screen
// that explains the three controls... to go into a Help section in Menu
// to clean up the interface." Moved out of the always-visible #shop-hint
// overlay (removed from index.html/enterShopMode) into this Settings tab,
// which already existed as an empty placeholder — reachable any time via
// Menu → Settings → Shop, not just while actually standing in the world.
export function renderShopSettingsSection() {
  const field = document.createElement('div');
  field.className = 'settings-field';
  const label = document.createElement('span');
  label.textContent = 'Controls';
  label.className = 'settings-field-title'; // #5513: one weight for the leaf words in Settings' Shop tab
  field.appendChild(label);
  // #3652: one short line per gesture instead of one paragraph, touch first, then the keyboard.
  // The sentences still come from gestureWords.js, so they stay the same words the "?" leaf uses.
  const note = document.createElement('ul');
  note.className = 'settings-empty-note settings-gesture-list';
  const addLine = (text) => {
    const li = document.createElement('li');
    li.textContent = text;
    note.appendChild(li);
  };
  // #3650: moving is done by touching the world (no sticks, no fly button).
  addLine(`${WALK_WORDS} (drag further to run)`);
  addLine(LOOK_WORDS);
  addLine(`${FLY_WORDS}, and again to land`);
  addLine(HEIGHT_WORDS);
  addLine(`${FRIEND_WORDS} (on a computer, click them)`);
  field.appendChild(note);
  // #3652: the keyboard lines fold into a closed disclosure, so a phone's first screen stays short.
  const keys = document.createElement('details');
  keys.className = 'settings-gesture-keys';
  const keysSummary = document.createElement('summary');
  keysSummary.textContent = 'On a keyboard';
  keys.appendChild(keysSummary);
  const keysList = document.createElement('ul');
  keysList.className = 'settings-empty-note settings-gesture-list';
  for (const text of [
    'WASD or the arrow keys to walk, Q and E to turn, R and F to look up and down',
    'Hold the left mouse button on the world and drag to look around',
    'T or a double-press of space to fly, Page Up and Page Down to rise and sink, N to open the nearest product\'s card',
  ]) {
    const li = document.createElement('li');
    li.textContent = text;
    keysList.appendChild(li);
  }
  keys.appendChild(keysList);
  field.appendChild(keys);
  settingsSectionEl.appendChild(field);

  // #4602: the filter that dims what cannot ship to this person (shown only when signed in).
  if (currentAuthUser) renderShippingFilterField(settingsSectionEl);

  // #1588: opt-in free-look-recenters-on-facing. Off by default — the
  // existing free-look/facing independence (see updateShopMovement's own
  // comment on this) is the baseline behavior, not something this toggle
  // should change for anyone who hasn't asked for it.
  const cameraLockField = document.createElement('div');
  cameraLockField.className = 'settings-field';
  const cameraLockLabel = document.createElement('span');
  cameraLockLabel.textContent = 'Camera';
  cameraLockField.appendChild(cameraLockLabel);
  const cameraLockRow = document.createElement('div');
  cameraLockRow.className = 'settings-radio-row';
  const cameraLockLabelEl = document.createElement('label');
  const cameraLockCheckbox = document.createElement('input');
  cameraLockCheckbox.type = 'checkbox';
  cameraLockCheckbox.checked = getShopCameraLockToFacing();
  cameraLockCheckbox.addEventListener('change', () => {
    setShopCameraLockToFacing(cameraLockCheckbox.checked);
  });
  cameraLockLabelEl.appendChild(cameraLockCheckbox);
  cameraLockLabelEl.appendChild(document.createTextNode("Ease the camera back to face the way I'm walking"));
  cameraLockRow.appendChild(cameraLockLabelEl);
  cameraLockField.appendChild(cameraLockRow);
  settingsSectionEl.appendChild(cameraLockField);

  // #1340: My Animations' own compatibility badges are a function of
  // whichever avatar is currently equipped -- without wiring the two
  // together, re-equipping via My Avatars left My Animations rendering
  // badges against the previous avatar until Settings was closed and
  // reopened. refreshMyAnimationsList is reassigned below once
  // renderMyAnimationsField exists; the forward reference preserves the
  // existing DOM order (My Avatars field above My Animations field).
  let refreshMyAnimationsList = () => {};
  renderMyAvatarsField(() => refreshMyAnimationsList());
  refreshMyAnimationsList = renderMyAnimationsField();
}

// #713 (sub-issue of #710): #679 shipped the backend (GET /api/builders/
// me/avatars, GET/PUT /api/builders/me/avatar) and in-world rendering of
// whatever ends up equipped, but nothing in this file ever called any of
// it — a builder who bought an avatar-category listing (#712 finally made
// one purchasable through the app) had no way to ever equip it. Lives in
// the Shop tab, not General, since equipping only ever affects the
// Shop-mode player character. Reuses Saved Layouts/Version History's own
// .version-list/.version-row row shape above (a named, actionable list
// entry is the same kind of thing here).
function renderMyAvatarsField(onEquipped) {
  const field = document.createElement('div');
  field.className = 'settings-field';
  const label = document.createElement('span');
  label.textContent = 'My avatars';
  label.className = 'settings-field-title'; // #5513: one weight for the leaf words in Settings' Shop tab
  field.appendChild(label);
  const hint = document.createElement('div');
  hint.className = 'settings-empty-note';
  hint.textContent = 'Equip an avatar you own to replace the default Shop-mode character.';
  field.appendChild(hint);
  const list = document.createElement('div');
  list.className = 'version-list';
  field.appendChild(list);
  // #3568: a shopper who owns nothing has nothing to pick, so the section is
  // not drawn until there is something to act on (or an error to show).
  field.hidden = true;
  settingsSectionEl.appendChild(field);

  let myAvatarsLoadToken = 0;
  async function renderMyAvatarsList() {
    const myLoadToken = ++myAvatarsLoadToken;
    list.innerHTML = '<div class="settings-empty-note">Loading…</div>';
    let avatars;
    let nextCursor;
    let equipped;
    try {
      let firstPage;
      [firstPage, equipped] = await Promise.all([fetchMyOwnedAvatars(), fetchMyEquippedAvatar()]);
      avatars = firstPage.avatars;
      nextCursor = firstPage.nextCursor;
    } catch (err) {
      if (myLoadToken !== myAvatarsLoadToken) return; // superseded while loading — a newer call owns the panel now
      list.innerHTML = '';
      const errNote = document.createElement('div');
      errNote.className = 'settings-empty-note';
      errNote.textContent = err.message || 'Couldn\'t load your avatars.';
      list.appendChild(errNote);
      field.hidden = false;
      return;
    }
    if (myLoadToken !== myAvatarsLoadToken) return; // superseded while loading — a newer call owns the panel now

    // #1132: appended pages redraw the whole list from the accumulated rows.
    const drawRows = () => {
    list.innerHTML = '';
    // #3568: shown once an avatar is owned or one is equipped (so the person
    // can still go back to the default); a shopper with neither sees nothing.
    field.hidden = avatars.length === 0 && equipped.equippedTemplateId == null;

    // The default (no template equipped) is always offered as its own row,
    // even with zero owned avatars — it's a real, equippable choice (the
    // revert target from PUT .../avatar's own { templateId: null } shape),
    // not just a placeholder for an empty list.
    const rowSpecs = [{ templateId: null, name: 'Default avatar', purchasedAt: null }, ...avatars.map((avatar) => ({ templateId: avatar.templateId, name: avatar.name, purchasedAt: avatar.purchasedAt }))];
    for (const { templateId, name, purchasedAt } of rowSpecs) {
      const row = document.createElement('div');
      row.className = 'version-row';

      const info = document.createElement('div');
      info.className = 'version-row-info';
      const isEquipped = equipped.equippedTemplateId === templateId;
      const parts = [isEquipped ? `${name} — equipped` : name];
      if (purchasedAt) {
        if (dateText(purchasedAt)) parts.push(`purchased ${dateText(purchasedAt)}`);
      }
      info.textContent = parts.join(' — ');
      row.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'version-row-actions';
      const equipBtn = document.createElement('button');
      equipBtn.type = 'button';
      equipBtn.className = 'version-action-btn';
      equipBtn.textContent = 'Equip';
      equipBtn.disabled = isEquipped;
      equipBtn.addEventListener('click', async () => {
        equipBtn.disabled = true;
        try {
          await wearOwnedAvatar(templateId);
          renderMyAvatarsList();
          onEquipped?.();
        } catch (err) {
          // #3889: said in the row that was tapped, not in a modal over the world.
          showInlineActionStatus(row, `Couldn't equip this avatar. ${err.message || 'Try again.'}`);
          equipBtn.disabled = false;
        }
      });
      actions.appendChild(equipBtn);
      row.appendChild(actions);
      list.appendChild(row);
    }
    if (nextCursor) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'version-action-btn';
      moreBtn.textContent = 'Load more';
      moreBtn.addEventListener('click', async () => {
        moreBtn.disabled = true;
        try {
          const page = await fetchMyOwnedAvatars(nextCursor);
          if (myLoadToken !== myAvatarsLoadToken) return;
          avatars = avatars.concat(page.avatars);
          nextCursor = page.nextCursor;
          drawRows();
        } catch (err) {
          showInlineActionStatus(list, `Couldn't load more avatars. ${err.message || 'Try again.'}`);
          moreBtn.disabled = false;
        }
      });
      list.appendChild(moreBtn);
    }
    };
    drawRows();
  }
  renderMyAvatarsList();
}

// #1164: the "My animations" sibling of renderMyAvatarsField just above —
// same row shape, equip/unequip against owned_animations (#1163) instead
// of owned_avatars, plus a compatibility badge per row (see
// animationCompatibility) since, unlike an avatar, whether an animation
// actually plays correctly depends on which avatar is currently equipped.
// Equipping an incompatible animation is still allowed here, deliberately
// — the issue's own scope note is that incompatibility should be
// *visible*, not blocked outright; #1165's own "sane fallback behavior if
// the shopper later switches to a different, incompatible avatar while an
// animation is applied" only makes sense if that combination can exist in
// the first place.
function renderMyAnimationsField() {
  const field = document.createElement('div');
  field.className = 'settings-field';
  const label = document.createElement('span');
  label.textContent = 'My animations';
  label.className = 'settings-field-title'; // #5513: one weight for the leaf words in Settings' Shop tab
  field.appendChild(label);
  const hint = document.createElement('div');
  hint.className = 'settings-empty-note';
  hint.textContent = 'Apply an animation you own to your currently equipped avatar.';
  field.appendChild(hint);
  const list = document.createElement('div');
  list.className = 'version-list';
  field.appendChild(list);
  // #3568: not drawn until the shopper owns an animation (or an error shows).
  field.hidden = true;
  settingsSectionEl.appendChild(field);

  let myAnimationsLoadToken = 0;
  async function renderMyAnimationsList() {
    const myLoadToken = ++myAnimationsLoadToken;
    list.innerHTML = '<div class="settings-empty-note">Loading…</div>';
    let animations;
    let nextCursor;
    let equipped;
    let equippedAvatar;
    try {
      let firstPage;
      [firstPage, equipped, equippedAvatar] = await Promise.all([
        fetchMyOwnedAnimations(), fetchMyEquippedAnimation(), fetchMyEquippedAvatar(),
      ]);
      animations = firstPage.animations;
      nextCursor = firstPage.nextCursor;
    } catch (err) {
      if (myLoadToken !== myAnimationsLoadToken) return; // superseded while loading — a newer call owns the panel now
      list.innerHTML = '';
      const errNote = document.createElement('div');
      errNote.className = 'settings-empty-note';
      errNote.textContent = err.message || 'Couldn\'t load your animations.';
      list.appendChild(errNote);
      field.hidden = false;
      return;
    }
    if (myLoadToken !== myAnimationsLoadToken) return; // superseded while loading — a newer call owns the panel now

    // #1303: appended pages redraw the whole list from the accumulated rows.
    const drawRows = () => {
    list.innerHTML = '';

    // #3568: nothing owned means nothing to apply, so the whole section stays
    // out of sight instead of explaining that it is empty.
    field.hidden = animations.length === 0;
    if (animations.length === 0) return;

    // Unlike My Avatars, "None applied" is only a meaningful choice once
    // you own at least one animation — an empty list above already covers
    // "nothing to apply" on its own, so this row only appears alongside
    // real owned animations.
    const rowSpecs = [{ templateId: null, name: 'None applied', skeletonSignature: null, purchasedAt: null }, ...animations];
    for (const { templateId, name, skeletonSignature, purchasedAt } of rowSpecs) {
      const row = document.createElement('div');
      row.className = 'version-row';

      const info = document.createElement('div');
      info.className = 'version-row-info';
      const isEquipped = equipped.equippedTemplateId === templateId;
      const parts = [isEquipped ? `${name} — applied` : name];
      if (templateId !== null) {
        parts.push(animationCompatibilityLabel(animationCompatibility(skeletonSignature, equippedAvatar.skeletonSignature)));
      }
      if (purchasedAt) {
        if (dateText(purchasedAt)) parts.push(`purchased ${dateText(purchasedAt)}`);
      }
      info.textContent = parts.join(' — ');
      row.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'version-row-actions';
      const equipBtn = document.createElement('button');
      equipBtn.type = 'button';
      equipBtn.className = 'version-action-btn';
      equipBtn.textContent = templateId === null ? 'Clear' : 'Apply';
      equipBtn.disabled = isEquipped;
      equipBtn.addEventListener('click', async () => {
        equipBtn.disabled = true;
        try {
          await equipAnimation(templateId);
          // #1165: live-swap the Shop-mode avatar's actual playing clips
          // the same way re-equipping an avatar already does — the avatar
          // itself (shopAvatar.modelUrl) doesn't change here, only which
          // animation createCustomShopAvatar binds against it.
          await refreshEquippedShopAvatar(shopAvatar?.modelUrl, shopAvatar?.clipRoles);
          renderMyAnimationsList();
        } catch (err) {
          showInlineActionStatus(row, `Couldn't apply this animation. ${err.message || 'Try again.'}`);
          equipBtn.disabled = false;
        }
      });
      actions.appendChild(equipBtn);
      row.appendChild(actions);
      list.appendChild(row);
    }
    if (nextCursor) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'version-action-btn';
      moreBtn.textContent = 'Load more';
      moreBtn.addEventListener('click', async () => {
        moreBtn.disabled = true;
        try {
          const page = await fetchMyOwnedAnimations(nextCursor);
          if (myLoadToken !== myAnimationsLoadToken) return;
          animations = animations.concat(page.animations);
          nextCursor = page.nextCursor;
          drawRows();
        } catch (err) {
          showInlineActionStatus(list, `Couldn't load more animations. ${err.message || 'Try again.'}`);
          moreBtn.disabled = false;
        }
      });
      list.appendChild(moreBtn);
    }
    };
    drawRows();
  }
  renderMyAnimationsList();
  return renderMyAnimationsList;
}
