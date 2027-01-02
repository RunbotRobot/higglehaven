// #2559 (part of #2504/#2500's src/main.js module split, see #2503's design
// comment for the full dependency map): Build mode's core editor
// internals, extracted from src/main.js — gizmos/collision/snap/alignment/
// trim, undo/redo, measure mode, selection + selection outlines, low-stock/
// sold-out highlighting, clipboard (copy/paste), levels (vertical
// construction), and sync/connectivity state.
//
// Owner-input item (design comment's item #5, still open): enterShopMode/
// enterSellMode in main.js currently reach directly into this module's own
// exports (clearSelection, productMeshes, etc.) to tear Build's state down
// on mode switch, rather than through one clean exported
// teardownBuildScene(). That requires confirming with the owner first
// whether "always full-reload on mode switch" is still the settled design
// (weakening this defensive teardown risks reintroducing a real cross-mode
// state-leak bug per #1950/#2068) — this leaf deliberately preserves
// today's direct-reach teardown shape unchanged, just via imports instead
// of same-file access, and does not introduce teardownBuildScene().
//
// src/claim/flow.js's own click-pointer dispatcher and the single shared
// `click` listener in main.js (which also branches into Sell mode's own
// showcase-picking) stay in main.js rather than moving here, since they
// genuinely span both Build and Sell concerns (design comment's finding
// #6, confirmed during this extraction: it is a real shared dispatcher,
// not a click handler doing double duty by accident) — this module exports
// raycaster/ndcFromEvent/pointerDownPos/CLICK_DRAG_THRESHOLD_PX/
// measureMode/measureMarkerWasDragged/handleMeasureClick/pendingPlacement/
// handlePlacementClick/findRootProduct/multiSelectMode/toggleInSelection/
// selectOnly back to main.js for that one listener to keep calling into,
// unchanged in behavior.
//
// shapeForLandlet still physically lives in main.js and gets imported back
// here — same temporary circular-import pattern account/auth.js, identity.js,
// menu.js and build/layoutPreview.js already use for their own
// not-yet-extracted dependencies (pending claim/flow.js's own future
// extraction of it). addItemBtn/closeCatalogPicker, by contrast, landed in
// src/catalog/picker.js (#2558, merged after this leaf's own implementation
// was done) — imported from there directly rather than through main.js's
// own now-stale re-export. Safe since every cross-reference is inside a
// function body, never evaluated at module-top-level — confirmed by a
// clean `vite build`.
//
// src/build/layoutPreview.js (#2561) previously imported several of these
// exports (controls/rotateControls/translateControls/clearSelection/
// addSelectionOutline/removeSelectionOutline/buildModeFrameUpdate/
// setLastKnownDistance) from main.js as its own stopgap, pending this
// leaf — that import is repointed to this module as part of this PR.
//
// #2565 (owner Option A, 2026-10-28, resolving the design comment's item
// #2): Settings' Build tab -- renderBuildSettingsSection (Version History/
// Publish/Saved Layouts), plus renderLandCapField/renderRedeemHigglesField/
// renderAuctionSection/renderLowStockSection/renderSoldOutMarkersSection and
// the Build-specific renderBuilderIdentityField (wrapping settings/modal.js's
// shared renderIdentityField) -- now live here too, extracted wholesale
// from src/main.js. settings/modal.js's renderSettingsSection just calls
// renderBuildSettingsSection() rather than reaching into this module's own
// state directly.
import { startWorking, PAYOUT_WORKING_LINE } from '../ui/workingState.js';
import { bankNumbersMessage, BANK_ONLY_WHY, BANK_ONLY_WORKING_LINE, ownRequirementsSentence } from '../payoutFormText.js'; // #5228
import { attachPhoneFormat, phoneToSend } from '../ui/phoneField.js';
import { fixCountryToUnitedStates } from '../ui/countryField.js';
import { attachSsnLast4 } from '../ui/ssnField.js';
import { attachDobAutoAdvance } from '../ui/dobField.js';
import { worldCanvasName } from '../world/canvasName.js';
import * as THREE from 'three';
import { signSizeLabel, signLetteringLabel, signColourLabel } from './signStyleChoice.js';
import { selectionStops, stepIndex, announceStop, isStepKeyEvent, isDeselectKeyEvent } from './keyboardSelect.js';
import { isBudOpen } from '../ui/bud.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { createRotationRings } from './rotationRings.js';
import { restWhileHidden } from './restingHelper.js';
import { createCoalescingSaveQueue } from '../coalescingSaveQueue.js';
import { instanceDiffersFromSnapshot } from './snapshotDiff.js'; // #5594
import { foldHistorySteps, projectedHistory } from './historySteps.js'; // #5594
import { landletLevelZRange } from '../../shared/level-range.js';
import { landCapRoomM2, landCapShownRoomM2 } from '../../shared/level-cap.js';
import { setBuildOutline, getBuildOutline, limitItemMove, limitItemPlacement, limitGroupOffset, itemLegalAt, pullGroupTowardCentre } from './outlineLimit.js';
import {
  createInstanceRemote, updateInstanceRemote, deleteInstanceRemote,
  createInstancesRemote, upsertInstancesRemote, deleteInstancesRemote,
  fetchLandlets, fetchLandlet, fetchLandletLevels, addLandletLevel, deleteLandletLevel,
  groupInstancesRemote, ungroupInstancesRemote,
  fetchMyBuilder, renameBuilder, deleteBuilder,
  fetchBuilderRedeemStatus, submitBuilderStripeAccount, redeemHiggles, refreshBuilderStripeAccount, changeBuilderBankAccount,
  fetchAllLandlets, startAuction, fetchAuctions, fetchAllAuctions, fetchAuction,
  fetchAuctionBids, fetchBuildersByIds, placeBid, resolveAuctionNow,
  fetchLowStock, fetchSoldOutMarkers, dismissSoldOutMarker,
  fetchLandletVersions, saveLandletVersion, clearVersionIdempotencyKey,
  fetchLandletVersion, activateLandletVersion, replaceLandletDraft, clearDraftIdempotencyKey,
  fetchArchivedVersions, restoreArchivedVersion,
  fetchSavedLayouts, deleteSavedLayout, fetchInstances, fetchBundles, fetchSharedBundles, updateBundle, savedBundleNames,
} from '../api.js';
import { bundleEditDecision } from './bundleEdit.js';
import { refresh as refreshPendingRestorations, setPendingSlotsListener } from './pendingRestoration.js';
import { planSelectionBoxes, writeBoxEdges, BOX_EDGE_VERTICES, BOX_EDGE_FLOATS, batchCapacity } from './selectionBoxes.js';
import { placementRotation } from './placementRotation.js';
import {
  hideItemCard, markItemCardDirty, setItemCardCloseHandler, showItemCard, updateItemCard,
} from './itemCard.js';
import { setShopBuilderLabel } from '../shop/presenceAndContent.js';
import { syncBuildSignSurface } from './signSurface.js';
import { isNavigationKeyEvent, keyboardAxes, keyboardRise } from '../shop/keyboardInput.js';
import { stepBuildCamera } from './keyboardCamera.js';
import { buildEditKeyAction } from './keyboardEdit.js';
import { buildItemKeyAction, itemKeyAnnouncement, isItemKey, ITEM_KEY_MIN_GAP_MS } from './keyboardItem.js';
import { toDisplayLength, fromDisplayLength, formatLength, formatSize, formatArea, getUnits } from '../settings.js';
import { saveInstances } from '../layoutStorage.js';
import { rotateMembersRigidly, bundlePivot, reseatInBounds } from './bundleRotation.js';
import { anglesFromQuaternion, formatRotationReadout, quaternionFromAngles, referenceOrientation, snapAxisComponent, snapDeltaToAbsolute } from './rotationReadout.js';
import { nudgeVector, nudgeStepMeters, heightAboveFloor, NUDGE_DIRECTIONS } from './nudge.js';
import { createBuildBatching } from './batching.js';
import { createSyncAfterPass } from './syncAfterPass.js';
import { createBuildLod } from './lod.js';
import { createBuildArrival } from './arrival.js';
import { footprintScaleAtHeight } from '../../worker/earthCurvature.js';
import {
  curveGroundGeometry, flatGroundHitPoint, createGroundTexture, normalizeGroundShapeUVs,
  landlet, findTemplate, loadModelAnimations, computeSkeletonSignature, loadModelInstance,
  extensibleAxes, effectiveLength, meshDimensions,
  AXIS_DIMENSION_KEY, AXIS_LIST, FLOORING_THICKNESS_M, isFlooringTemplate,
  createMeshForInstance, disposeMaterialTextures, disposeObject,
} from '../world/models.js';
import {
  builderId, setBuilderId, currentLandletId, setCurrentLandletId, currentMode,
  LANDLET_AREA_M2, LANDLET_SIDE_M, LANDLET_HEIGHT_M,
} from '../world/state.js';
import { scene, camera, renderer, canvas, registerModeFrameUpdate } from '../world/scene.js';
import { recordRenderStateSample } from '../feedback/renderStateBuffer.js';
import { createUndoHistoryLog } from './undoHistoryLog.js'; // #5594
import { frameMonitorSample } from '../world/frameMonitor.js';
import { restBatchedChildren } from '../world/restingParts.js';
import { runClaimFlow } from '../claim/flow.js';
import { currentAuthUser } from '../account/auth.js';
import { ensureBuilderIdentity } from '../account/identity.js';
import {
  shapeForLandlet, BUILD_TARGET_LANDLET_ID_KEY, formatHiggles, MAX_MONEY_CENTS, daysInMonth,
  START_MODE_KEY, PREVIEW_SAVED_LAYOUT_ID_KEY,
} from '../main.js';
import { addItemBtn, closeCatalogPicker } from '../catalog/picker.js';
import { showInlineActionStatus } from '../ui/inlineActionStatus.js';
import { worldWorkQueue } from '../world/frameBudgetQueue.js';
import { confirmDestructive } from '../ui/confirmModal.js';
import { redeemChargeView } from './redeemChargeLine.js'; // #5910
import { showNotice } from '../ui/noticeModal.js';
import { recordVisibleMessage } from '../ui/visibleMessages.js';
import { sayAtHead, clearSaying } from '../ui/headSaying.js'; // #3889: said beside the flower's head
import {
  consumeStripeReturnMarker, ownRequirementsDue, syncStripeStepPrompt, isStripeChecking, watchStripeCheck, STRIPE_CHECKING_TEXT,
} from '../stripeStep.js';
import { renderHigglesEarningsField } from './higglesEarnings.js'; // #4709
import { renderHigglesHistoryField } from './higglesHistory.js'; // #5912
import { alignedXY } from './alignmentPolicy.js'; // #5556
import { startAxisPress, noteAxisPress, isArrowTap, isStartOfPinch } from './axisTap.js'; // #5741, #5756
import { noteLiftSample, restPointAtLift } from './liftOff.js'; // #5741
import {
  settingsSectionEl, settingsRenderToken, renderSettingsSection, renderIdentityField, closeSettingsModal,
} from '../settings/modal.js';
import { dateTimeText } from '../dateText.js';

// Vertical construction (issue #167/#168/#169): the current lándlet's own
// ground-level area (needed to preview a level's cap cost client-side
// before committing, matching worker/index.js's levelCapConsumedM2 exactly)
// and its already-built levels beyond ground (worker/index.js's
// landlet_levels, fetched alongside landletRecord in bootstrap() — see
// fetchLandletLevels). currentLevelIndex is which one Build mode is
// currently viewing/editing — 0 is the ground level every lándlet already
// has (never a real landlet_levels row); see renderLevelControls. Levels
// stack directly with no gaps (matching the backend's own assumption),
// each occupying [levelIndex * LANDLET_HEIGHT_M, (levelIndex + 1) *
// LANDLET_HEIGHT_M) — level 0 is exactly today's existing [0, 10) range.
export let currentLandletAreaM2 = LANDLET_AREA_M2;
export let currentLandletLevels = [];
export let currentLevelIndex = 0;

// #2871: every placed product (plus the group-move pivot, trim preview,
// alignment guides, and sold-out ghost markers -- anything positioned
// relative to a real product's own x/y/z) lives inside this group rather
// than directly in `scene`, so a landlet's real elevationM (set on this
// group's own position.z by applyLandletShape, below) lifts all of them
// together with the ground. `landlet` itself stays out of this group --
// its own elevation lift is baked straight into its geometry instead (see
// applyLandletShape's own curveGroundGeometry call) -- so nothing here
// double-counts that offset. Selection outlines/low-stock highlights and
// the measure tool are deliberately NOT in this group: the former track
// their target's *world* bounding box every frame regardless of parent,
// and the latter is positioned from raycast hit points, which are already
// world-space and therefore already elevation-correct once the meshes
// they're cast against are.
export const landletElevationGroup = restBatchedChildren(new THREE.Group()); // #6102: placements a batch draws stay out of the every-frame matrix pass
scene.add(landletElevationGroup);
export function setCurrentLandletAreaM2(value) {
  currentLandletAreaM2 = value;
}
export function setCurrentLandletLevels(value) {
  currentLandletLevels = value;
}
export function setCurrentLevelIndex(value) {
  currentLevelIndex = value;
}

function levelFloorZ(levelIndex) {
  return levelIndex * LANDLET_HEIGHT_M;
}

// Mirrors worker/index.js's own levelCapConsumedM2 exactly (same formula,
// same sampling point) so the cost this previews before a builder commits
// to a new level is never off from what the server will actually charge.
function levelCapConsumedM2(landletAreaM2, levelIndex) {
  const scale = footprintScaleAtHeight(levelIndex * LANDLET_HEIGHT_M);
  return landletAreaM2 * scale * scale;
}

function levelExtent() {
  const indices = currentLandletLevels.map((level) => level.levelIndex);
  return { top: Math.max(0, ...indices), bottom: Math.min(0, ...indices) };
}

// #3372: how high and low an item's centre may sit on this lándlet -- the
// same range the server enforces (shared/level-range.js), so a move is
// stopped here instead of being accepted and then refused on save.
function itemCentreZRange() {
  return landletLevelZRange(currentLandletLevels.map((level) => level.levelIndex));
}

// Which end of the lándlet's levels a gesture last ran into (null when it
// was free). The gesture handlers read and clear it so the limit is said
// once per hit, not once per frame.
let levelLimitHit = null;
let levelLimitAnnounced = false; // #3689: whether announceLevelLimit said something this time
// #4198: set when a move was stopped at the lándlet's outline. #4409 (owner): it says nothing, because the edge is on
// screen and the item resting against it is the answer; a note is for a limit a person cannot see (the levels, the
// size of a bundle, an item cap, a server refusal).
let outlineLimitHit = false;
function announceLevelLimit() {
  outlineLimitHit = false;
  const hit = levelLimitHit;
  levelLimitHit = null;
  if (!hit) return;
  levelLimitAnnounced = true;
  showSelectionActionStatus(hit === 'top'
    ? "That's as high as this lándlet goes. Use Build level above to build higher."
    : "That's as deep as this lándlet goes. Use Dig level below to go deeper.");
}

function levelLabel(levelIndex) {
  if (levelIndex === 0) return 'Ground';
  return levelIndex > 0 ? `Level +${levelIndex}` : `Level ${levelIndex}`;
}


// Dev-only orbit camera so the scene is inspectable on a phone (pinch/drag)
// before any real avatar movement exists. Not part of the in-world control scheme.
export const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0, 0);
controls.enableDamping = true;
// Bounds how far a single scroll/pinch tick can move the camera (see the
// dolly-to-truck conversion below) — not an overall travel limit, since
// "zoom" here is really "fly forward/backward" and can cover any distance
// over repeated gestures.
controls.maxDistance = LANDLET_SIDE_M * 5;
controls.maxPolarAngle = Math.PI * 0.49; // stop just shy of edge-on/underground — same convention as the claim flyover
// How far the free-fly target (see the dolly-to-truck conversion below) is
// allowed to wander from the landlet, across any number of dolly gestures.
// Comfortably inside the camera's own far plane (set above, at
// construction) so the ground/sky stay visible and the landlet stays
// reachable no matter how much scrolling happened — well past enough for
// a builder to back away from even a badly oversized placed item, without
// ever risking the astronomical, effectively-unrecoverable coordinates
// unbounded free-flying could otherwise reach.
const MAX_FLY_TARGET_DISTANCE_M = 500;

// Every product's *collision* footprint is a simple box (see dimensions on
// its catalog template), independent of whatever its actual visual model
// looks like — same separation most engines keep between a render mesh and
// a simpler collision shape. Nothing stops one box from sliding straight
// through another vertically (a lamp dragged over a table just clips into
// it) unless we check for that ourselves. The fix:
// treat every other product as a potential support surface. A dragged
// object's footprint (its X/Y rectangle, rotated by rotationZ) is tested
// for overlap against every other product's footprint; wherever they
// overlap, the dragged object can't rest any lower than that product's top
// surface. clampToLandlet folds this in as the *minimum* z it clamps to —
// it only ever pushes an object up onto something, never pulls it down, so
// lifting an object off a shelf and setting it back on the ground still
// works normally.
//
// Rectangle-vs-rectangle overlap (rather than a simpler bounding-circle
// check) matters here because a bounding circle would over-approximate a
// long, thin object like a table and trigger "resting" for things nowhere
// near its actual top — e.g. a lamp near the table's leg, at floor level,
// popping up onto the tabletop just for being within the table's diagonal
// radius. The standard fix for two arbitrarily-rotated rectangles is the
// separating axis theorem (SAT): project both onto each rectangle's own
// two edge directions (4 axes total, since opposite edges are parallel)
// and check for a gap on any of them — if every axis shows overlap, the
// rectangles truly intersect.
//
// Only rotation.z (yaw) factors in here, even though the rotate gizmo now
// allows tilting on any axis (see rotateControls below) — a fully tilted
// footprint would need real 3D OBB math, not a flat rotated rectangle.
// Deliberately left as this simpler approximation for now: the main
// reason to tilt a product is correcting an off-level scan back toward
// upright, not building on a deliberately tilted footprint.
export function footprintCorners(mesh, x, y) {
  const { width, depth } = meshDimensions(mesh);
  const halfWidth = width / 2;
  const halfDepth = depth / 2;
  const cos = Math.cos(mesh.rotation.z);
  const sin = Math.sin(mesh.rotation.z);
  return [
    [halfWidth, halfDepth],
    [halfWidth, -halfDepth],
    [-halfWidth, -halfDepth],
    [-halfWidth, halfDepth],
  ].map(([localX, localY]) => [
    x + localX * cos - localY * sin,
    y + localX * sin + localY * cos,
  ]);
}

export function footprintsOverlap(cornersA, cornersB) {
  const axes = [
    [cornersA[0][0] - cornersA[1][0], cornersA[0][1] - cornersA[1][1]],
    [cornersA[1][0] - cornersA[2][0], cornersA[1][1] - cornersA[2][1]],
    [cornersB[0][0] - cornersB[1][0], cornersB[0][1] - cornersB[1][1]],
    [cornersB[1][0] - cornersB[2][0], cornersB[1][1] - cornersB[2][1]],
  ];
  for (const [ax, ay] of axes) {
    const project = (corners) => {
      let min = Infinity;
      let max = -Infinity;
      for (const [cx, cy] of corners) {
        const dot = cx * ax + cy * ay;
        min = Math.min(min, dot);
        max = Math.max(max, dot);
      }
      return [min, max];
    };
    const [minA, maxA] = project(cornersA);
    const [minB, maxB] = project(cornersB);
    if (maxA < minB || maxB < minA) return false; // gap found along this axis
  }
  return true;
}

function boxesOverlap3D(mesh, x, y, z, other) {
  if (!footprintsOverlap(footprintCorners(mesh, x, y), footprintCorners(other, other.position.x, other.position.y))) {
    return false;
  }
  const height = meshDimensions(mesh).height;
  const otherHeight = meshDimensions(other).height;
  const zMinA = z - height / 2;
  const zMaxA = z + height / 2;
  const zMinB = other.position.z - otherHeight / 2;
  const zMaxB = other.position.z + otherHeight / 2;
  return !(zMaxA < zMinB || zMaxB < zMinA);
}

// excludeSet lets a group move (see groupMovePivot below) sweep each of its
// own members against everything *else* without immediately blocking on
// its own touching neighbors — a brick course sweeping against its own
// adjacent bricks would stop instantly otherwise.
function collidesWithAny(mesh, x, y, z, excludeSet) {
  for (const other of productMeshes) {
    if (other === mesh || excludeSet?.has(other)) continue;
    if (boxesOverlap3D(mesh, x, y, z, other)) return true;
  }
  return false;
}

// Toggled by the "Snap" button (see gizmo-mode-controls wiring below). On
// by default; switching it off lets the selected product overlap others
// freely, for the rare case a builder actually wants that (a sign embedded
// in a wall, a rug under a table leg, ...) instead of colliding with them.
let snapToSurfaces = true;

// Resolves motion along a single axis, using `safeVal` (assumed to already
// be collision-free) as the search origin and `buildPos(v)` to fill in the
// other two, fixed coordinates. If moving all the way to `candidateVal`
// doesn't collide, the full move is allowed; otherwise binary-searches the
// segment between the two for the exact point contact begins.
//
// A first attempt at collision resolution compared *penetration depth*
// across all axes at once (a standard SAT/MTV technique) and always pushed
// out along whichever was shallowest. That mishandled the very case this
// was built for: a small item's footprint fully contained within a larger
// surface's (a lamp centered on a table) has a *shallow* horizontal
// containment depth (the lamp's own small width) versus a much *deeper*
// vertical one (the table's height) — so depth-comparison alone shoved it
// sideways off the table instead of resting it on top. Resolving strictly
// along whichever axis is actually being dragged sidesteps that ambiguity
// entirely: moving the Z arrow only ever resolves in Z (rests on top),
// moving an X/Y arrow only ever resolves in X/Y (stops flush against a
// side) — same principle Minecraft-style engines use for axis-separated
// collision.
function sweepAxis(mesh, buildPos, safeVal, candidateVal, excludeSet) {
  if (candidateVal === safeVal) return safeVal;
  const [cx, cy, cz] = buildPos(candidateVal);
  if (!collidesWithAny(mesh, cx, cy, cz, excludeSet)) return candidateVal;
  let lo = safeVal;
  let hi = candidateVal;
  for (let i = 0; i < 25; i++) {
    const mid = (lo + hi) / 2;
    const [mx, my, mz] = buildPos(mid);
    if (collidesWithAny(mesh, mx, my, mz, excludeSet)) hi = mid;
    else lo = mid;
  }
  return lo;
}

// Resolves a requested move from `safe` (mesh's last known collision-free
// position) toward `requested`, one axis at a time (X, then Y, then Z) so
// combined diagonal motion (e.g. a plane handle) still stops correctly
// against whatever it meets along the way.
function resolveByAxis(mesh, safe, requested, excludeSet) {
  const x = sweepAxis(mesh, (v) => [v, safe.y, safe.z], safe.x, requested.x, excludeSet);
  const y = sweepAxis(mesh, (v) => [x, v, safe.z], safe.y, requested.y, excludeSet);
  const z = sweepAxis(mesh, (v) => [x, y, v], safe.z, requested.z, excludeSet);
  return { x, y, z };
}

// Group-move counterpart to resolveByAxis: instead of resolving one mesh's
// position against a fixed safe/requested pair, this resolves how far the
// *whole group* is allowed to move together along one axis, so relative
// spacing survives a collision the same way it already does for the
// landlet-bounds clamp above. Each mesh sweeps from its own drag-start
// position (fixed for the whole drag — see groupMoveStartPositions) by the
// same candidate offset, excluding the rest of the group so touching
// members don't block each other; the most restrictive mesh's achieved
// offset wins for the whole group. Sweeping from the fixed drag-start point
// (rather than wherever the mesh currently sits) is what keeps this safe
// from the same runaway-delta tunneling risk a "sweep from last frame"
// approach would reintroduce — see the objectChange handler's own comment.
function resolveGroupAxisDelta(meshes, startPositions, axis, candidateOffset, excludeSet) {
  if (candidateOffset === 0) return 0;
  let achieved = candidateOffset;
  for (const mesh of meshes) {
    const from = startPositions.get(mesh)[axis];
    const buildPos = (v) => {
      const p = mesh.position;
      if (axis === 'x') return [v, p.y, p.z];
      if (axis === 'y') return [p.x, v, p.z];
      return [p.x, p.y, v];
    };
    const resolved = sweepAxis(mesh, buildPos, from, from + candidateOffset, excludeSet);
    const meshAchieved = resolved - from;
    achieved = candidateOffset > 0 ? Math.min(achieved, meshAchieved) : Math.max(achieved, meshAchieved);
  }
  return achieved;
}

// Ground footprint (X/Y) clamped to the landlet's bounds; vertical (Z)
// clamped between the ground and the buildable volume's ceiling — see
// LANDLET_HEIGHT_M. Collision with other products (resolveByAxis, above)
// is applied separately, after this.
//
// docs/SPEC.md §3's radial-cone correction (issue #136): a fixed *angular*
// footprint's cross-section grows moving away from Earth's center, not the
// flat-cylinder assumption a constant halfSpanX/halfSpanY would make. Z is
// clamped first, then that height feeds footprintScaleAtHeight
// (worker/earthCurvature.js) to widen the X/Y bounds by exactly the same
// factor a real fixed-angular-footprint lándlet would have at that height —
// genuinely tiny at this scale (LANDLET_HEIGHT_M=10 against Earth's ~6.371
// million meter radius is a ~0.00016% change), but the correct shape rather
// than a flat placeholder. footprintScaleAtHeight's own formula already
// covers both directions (> 1 above ground, < 1 below), so below-ground
// levels (vertical digging, currentLevelIndex < 0 — see #169's own comment
// just below) narrow correctly here too, not just the above-ground case.
//
// Widening around THIS lándlet's own local center, rather than around the
// single shared point (Earth's center, projected as the world origin) a
// true fixed-angular cone widens from, isn't exactly gap/overlap-free
// against a neighboring lándlet doing the same (issue #170) —
// worker/earthCurvature.js's neighborAdjacencyErrorM quantifies exactly
// how far off, and its own tests show it's the same order of magnitude as
// #135's already-accepted vertical sag at today's scale. Build mode never
// renders two lándlets' buildable volumes together to make this visible
// anyway; the real fix is the same reprojection-from-Earth's-center #166
// already defers, not something to half-solve here.
//
// issue #169: the floor/ceiling used to be hardcoded to ground level's own
// [0, LANDLET_HEIGHT_M) — now taken from whichever level Build mode is
// currently viewing/editing (currentLevelIndex/levelFloorZ), so an item
// placed while looking at Level +1 or Level -1 clamps into *that* level's
// own 10m slab instead of always snapping back into ground's. z itself
// stays an absolute height above ground throughout (matching how a level
// is identified purely by z falling in its own range — see
// currentLandletLevels' own comment), so footprintScaleAtHeight below still
// gets the real, correct height for the cone's cross-section at that
// point, continuously, exactly as it always has for ground level.
function clampToLandlet(mesh, x, y, z) {
  const { width, depth, height } = meshDimensions(mesh);
  const floorZ = levelFloorZ(currentLevelIndex);
  const ceilingZ = floorZ + LANDLET_HEIGHT_M;
  const { minZ, maxZ } = itemCentreZRange();
  const lowestZ = Math.max(floorZ + height / 2, minZ);
  const highestZ = Math.min(ceilingZ - height / 2, maxZ);
  const clampedZ = THREE.MathUtils.clamp(z, lowestZ, highestZ);
  if (z > highestZ && highestZ === maxZ) levelLimitHit = 'top';
  else if (z < lowestZ && lowestZ === minZ) levelLimitHit = 'bottom';
  // #4198: a lándlet's real outline, not a square, is where an item may stand (shared/landlet-outline.js, the
  // same rule the Worker applies). Without a usable outline (a placeholder lándlet) the square below stays.
  const outline = getBuildOutline();
  if (outline) {
    const item = { width, depth, rotationZ: mesh.rotation.z };
    const previous = mesh.userData.safePosition;
    let moved = previous
      ? limitItemMove(outline, item, previous, { x, y }, clampedZ, footprintScaleAtHeight)
      : limitItemPlacement(outline, item, { x, y }, clampedZ, footprintScaleAtHeight);
    if (!itemLegalAt(outline, item, moved.x, moved.y, clampedZ, footprintScaleAtHeight)) {
      // Where it was no longer fits (a trim made it bigger, or it was stored off the lándlet): the nearest legal
      // place on the line from the centre.
      moved = limitItemPlacement(outline, item, { x: moved.x, y: moved.y }, clampedZ, footprintScaleAtHeight);
    }
    if (moved.limited) outlineLimitHit = true;
    return { x: moved.x, y: moved.y, z: clampedZ };
  }
  const footprintScale = footprintScaleAtHeight(clampedZ);
  const halfSpanX = (LANDLET_SIDE_M / 2) * footprintScale - width / 2;
  const halfSpanY = (LANDLET_SIDE_M / 2) * footprintScale - depth / 2;
  return {
    x: THREE.MathUtils.clamp(x, -halfSpanX, halfSpanX),
    y: THREE.MathUtils.clamp(y, -halfSpanY, halfSpanY),
    z: clampedZ,
  };
}

// Standard Blender/Unity-style transform gizmos (spec §3) for manipulating
// the selected product — one for rotating, one for moving. Handles are
// offset from the object itself specifically so a touch-drag doesn't put
// your finger over the thing you're trying to look at, unlike dragging the
// object's own body directly.
// Set true only for the duration of resyncTransformControlsDrag's own
// synthetic pointerUp/pointerDown pair (see its doc comment below) — every
// dragging-changed listener checks it first so that resync cycle never
// triggers a *real* drag-start/end reaction (undo snapshot, persisted
// layout, network sync) of its own.
let suppressDragCycleSideEffects = false;

// Where the camera stood when the current drag began — edge-pan is capped
// against displacement from *this*, not distance to the dragged object,
// since a normal drag already starts with the camera tens of meters from
// the object (see EDGE_PAN_MAX_PAN_FROM_DRAG_START_M).
let edgePanDragStartCameraPos = null;
// #4403: the whole layout as it stood when the current drag began (the snapshot pushed for Undo), kept so that if the
// server refuses part of a bundle's save, every member can be put back to this, not left half moved.
let dragBeforeSnapshot = null;

function wireDraggingBehavior(transformControls) {
  transformControls.addEventListener('dragging-changed', (event) => {
    if (suppressDragCycleSideEffects) return;
    controls.enabled = !event.value;
    if (event.value) {
      edgePanDragStartCameraPos = camera.position.clone();
      // #402: pushUndoSnapshot captures productMeshes as it stands right
      // now — skip it while another action (Undo/Redo, a trim commit,
      // Paste, tap-to-place) is still mid-flight rebuilding that same
      // array, so a bad-timing drag doesn't push a torn, partially-
      // rebuilt snapshot onto the undo stack. The drag itself still
      // proceeds either way — it only repositions the one mesh already
      // being dragged, not the productMeshes array's own membership, so
      // it isn't itself part of the race #402 is about.
      if (!sceneMutationBusy) {
        pushUndoSnapshot();
        dragBeforeSnapshot = undoStack.at(-1) ?? null;
      } else {
        dragBeforeSnapshot = null;
        noteUndoStepSkipped('a move or turn began while another edit held the scene (Undo, Paste, a trim, a placement)');
      }
      return;
    }
    edgePanDragStartCameraPos = null;
    persistLayout();
    // The group-move pivot (see groupMovePivot below) isn't a real product
    // itself — it's an invisible anchor the gizmo needed something to
    // attach to. Sync every mesh that actually moved instead of it, as one
    // batched request (see syncBatchUpdate) rather than one fire-and-forget
    // request per mesh — a wall-sized selection dragged at once is exactly
    // the load pattern that used to risk a few silently never saving.
    if (transformControls.object === groupMovePivot || transformControls.object === groupRotatePivot) {
      const meshes = groupMoveMeshes ?? [];
      groupMoveMeshes = null;
      groupMoveSet = null;
      groupMoveStartPositions = null;
      groupRotatePivot.quaternion.identity();
      const before = dragBeforeSnapshot;
      dragBeforeSnapshot = null;
      syncBatchUpdate(meshes, { before, editSeq: layoutEditSeq });
    } else if (transformControls.object) {
      syncUpdate(transformControls.object);
    }
  });
}

// Rotate: all three axes. Originally Z (yaw) only, on the assumption
// these are ground-resting items where X/Y tilt would just be a way to
// break them — but a real uploaded scan isn't guaranteed to have been
// captured level/upright (a real RealityScan brick scan came out tilted),
// so a builder needs to be able to correct that on any axis, not just
// spin the product in place.
// #5277: built by src/build/rotationRings.js, the one definition of the three rings (a seller's product in Sell wears the same).
export const rotateControls = createRotationRings(camera, renderer.domElement);
scene.add(restWhileHidden(rotateControls.getHelper())); // #6093: worked out only while shown
wireDraggingBehavior(rotateControls);

// Move: all three axes — X/Y ground-plane arrows and plane handles, plus a
// Z arrow for vertical placement within the buildable volume
// (LANDLET_HEIGHT_M, clamped in clampToLandlet).
//
// space = 'local' (instead of the default 'world') is what makes moving a
// bookcase along a wall feel natural even when the wall isn't aligned to
// higglehaven's world grid: the handles follow the *object's own* rotation
// (set with the Rotate gizmo) rather than always pointing along world X/Y.
// Rotate the object to match the wall once, and its move handles are then
// "along the wall" / "into the wall" — no need to think in world axes at
// all.
export const translateControls = new TransformControls(camera, renderer.domElement);
translateControls.setMode('translate');
translateControls.space = 'local';
// #4410 (the owner: "Selecting an item shows rotation circles and movement axes, each in all three directions"):
// the three axes (each with an arrow at both ends) stand on the selection beside the three rings, with no mode to
// choose first. The plane squares are left out: moving on the ground is the drag from the item, and a square is one
// more thing a finger aimed at a ring can land on. Drawn larger than the rings so the arrows stand clear of them.
translateControls.showXY = false;
translateControls.showYZ = false;
translateControls.showXZ = false;
translateControls.size = 1.2;
translateControls.showXYZ = false; // the centre handle (a free move on the screen plane) would take a press meant for the item's body
// The pick area of each axis (a cone from the item's middle out to the arrow) would take a press meant for the item's
// own body, a drag from the middle that moves it. Only the arrow at each end is a handle: its pick area is a short
// cylinder round the arrow, and nothing near the middle can be picked. (Shafts and cones are still drawn.)
{
  const pickers = translateControls._gizmo.picker.translate;
  for (const handle of [...pickers.children]) if (['X', 'Y', 'Z'].includes(handle.name)) pickers.remove(handle);
  const invisible = new THREE.MeshBasicMaterial({ visible: false });
  for (const [name, axis] of [['X', new THREE.Vector3(1, 0, 0)], ['Y', new THREE.Vector3(0, 1, 0)], ['Z', new THREE.Vector3(0, 0, 1)]]) {
    for (const sign of [1, -1]) {
      const geometry = new THREE.CylinderGeometry(0.17, 0.17, 0.34, 6); // along Y
      geometry.rotateX(Math.PI / 2); // along Z
      if (name === 'X') geometry.rotateY(Math.PI / 2);
      if (name === 'Y') geometry.rotateX(-Math.PI / 2);
      geometry.translate(axis.x * sign * 0.55, axis.y * sign * 0.55, axis.z * sign * 0.55);
      const pick = new THREE.Mesh(geometry, invisible);
      pick.name = name;
      pickers.add(pick);
    }
  }
}
scene.add(restWhileHidden(translateControls.getHelper())); // #6093: worked out only while shown
wireDraggingBehavior(translateControls);

// An invisible anchor the Move gizmo attaches to instead of a real product
// when several items are selected at once — TransformControls only ever
// knows how to attach to one Object3D. Dragging it doesn't move anything
// itself; each frame's delta gets applied identically to every selected
// mesh instead (see objectChange below), which is what keeps the group's
// relative arrangement intact while moving it as a unit.
const groupMovePivot = new THREE.Object3D();
// #2871: its own position is set directly from getSelectionPivot(), a
// centroid of selected meshes' own (landletElevationGroup-local)
// positions -- living in that same group keeps the gizmo's visual
// position matching the real meshes it's attached to, rather than
// rendering elevationM off from them.
landletElevationGroup.add(groupMovePivot);
// #3325: the Rotate gizmo's anchor for a bundle, same idea as groupMovePivot
// above. It starts each drag at identity orientation, so its quaternion at any
// moment IS the world-space rotation delta to apply rigidly to every member.
const groupRotatePivot = new THREE.Object3D();
landletElevationGroup.add(groupRotatePivot);
let groupRotateStarts = null; // [{ position, quaternion }] per mesh, aligned with groupMoveMeshes, captured at drag start
let groupRotateLastValidDelta = new THREE.Quaternion();
let groupRotateReference = new THREE.Quaternion(); // #3376
let groupMoveMeshes = null; // meshes being moved together, captured at drag start
let groupMoveSet = null; // same meshes as a Set, for O(1) "is this mine?" checks during collision sweeps
let groupMoveStartPositions = null; // mesh -> its position when the drag began (fixed for the whole drag)
const groupMovePivotStartPosition = new THREE.Vector3(); // pivot's position when the drag began (fixed for the whole drag)

// Alignment assist (docs/SPEC.md §3: "transient guide near an alignment
// opportunity, continued movement releases it, pausing commits it") — only
// for a single selected item's own Move drag, not a group move (which
// already has its own collision/bounds logic above; stacking alignment
// snapping on top of that is a lot more moving parts for a feature this
// deliberately simple isn't worth the risk to). Deliberately X/Y only —
// height is what snapToSurfaces (resting on another item) is for.
//
// "Conservative starting threshold, tune via playtesting" is the spec's
// own words for this exact number — SNAP_M is how close an edge/center has
// to get before it grabs at all; RELEASE_M (wider, for hysteresis) is how
// far the raw drag has to move on before a held snap actually lets go, so
// a snap reads as a magnet with some grip rather than flickering on/off
// right at one threshold.
const ALIGNMENT_SNAP_M = 0.05;
const ALIGNMENT_RELEASE_M = 0.15;
const ALIGNMENT_GUIDE_COLOR = 0xff33cc;

const alignmentGuideMaterial = new THREE.LineDashedMaterial({ color: ALIGNMENT_GUIDE_COLOR, dashSize: 0.2, gapSize: 0.1, depthTest: false });
function makeAlignmentGuide() {
  const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  const line = new THREE.Line(geometry, alignmentGuideMaterial);
  line.visible = false;
  line.renderOrder = 999;
  // #2871: drawn from a dragged mesh's own (now landletElevationGroup-
  // local) position.z -- lives in that same group so the guide stays
  // visually level with the item it's guiding, not stranded at the old
  // pre-elevation baseline.
  landletElevationGroup.add(line);
  return line;
}
const alignmentGuideX = makeAlignmentGuide(); // shown when the dragged item's X is currently snapped — drawn running along Y, at the shared X coordinate
const alignmentGuideY = makeAlignmentGuide(); // same, for a Y snap — drawn running along X

// null per axis when nothing's currently snapped; otherwise
// { guideCoordinate, snappedValue, capturedRawValue } — guideCoordinate is
// the target edge/center coordinate the snap matched against (drawn as the
// guide line), snappedValue is what the dragged mesh's own center gets set
// to so its matching edge/center actually lands there, and capturedRawValue
// is the raw drag position at the moment this snap was captured — what the
// hysteresis check below measures the current raw drag against. That has
// to be capturedRawValue rather than guideCoordinate: an edge-matched snap
// (see findAlignmentSnap's own min/center/max candidates) has a
// guideCoordinate offset from the dragged mesh's own center by its
// half-extent, a different coordinate space than the raw center-drag
// position resolveAlignmentAxis is called with — comparing rawValue
// against guideCoordinate directly made the release band effectively
// never apply to edge snaps (the common case), since that offset is
// almost always bigger than ALIGNMENT_RELEASE_M.
const alignmentSnapState = { x: null, y: null };

// Own local half-extent along `axis` — ignoring rotation, same simplifying
// axis-aligned-bounding-box assumption the group-move bounds clamp above
// already makes for every placed item, extensibility axes included.
function alignmentHalfExtent(mesh, axis) {
  const dims = meshDimensions(mesh);
  return (axis === 'x' ? dims.width : dims.depth) / 2;
}

// Every other placed item's own min/center/max along `axis`, each a
// candidate the dragged item might snap to.
function alignmentTargets(movingMesh, axis) {
  const targets = [];
  for (const mesh of productMeshes) {
    if (mesh === movingMesh) continue;
    const half = alignmentHalfExtent(mesh, axis);
    const center = mesh.position[axis];
    targets.push(center - half, center, center + half);
  }
  return targets;
}

// Finds the single closest edge/center match (if any, within
// ALIGNMENT_SNAP_M) between the dragged item's own three candidate
// positions (its min/center/max, computed at the *requested* rawValue) and
// every other item's own three. Only ever the single best match — two
// simultaneous candidates this close together would just be visual noise,
// and the dragged item can only actually align to one line at a time.
function findAlignmentSnap(movingMesh, axis, rawValue) {
  const half = alignmentHalfExtent(movingMesh, axis);
  const movingCandidates = [rawValue - half, rawValue, rawValue + half];
  const targets = alignmentTargets(movingMesh, axis);
  let best = null;
  for (const movingCandidate of movingCandidates) {
    for (const target of targets) {
      const distance = Math.abs(movingCandidate - target);
      if (distance < ALIGNMENT_SNAP_M && (!best || distance < best.distance)) {
        best = { distance, guideCoordinate: target, snappedValue: rawValue + (target - movingCandidate) };
      }
    }
  }
  return best;
}

function resolveAlignmentAxis(axis, movingMesh, rawValue) {
  const held = alignmentSnapState[axis];
  if (held && Math.abs(rawValue - held.capturedRawValue) < ALIGNMENT_RELEASE_M) {
    return held.snappedValue; // still within the release band — keep holding, ignore rawValue entirely
  }
  const found = findAlignmentSnap(movingMesh, axis, rawValue);
  if (found) found.capturedRawValue = rawValue;
  alignmentSnapState[axis] = found;
  return found ? found.snappedValue : rawValue;
}

// A guide line spans the whole landlet along the axis it's perpendicular
// to (X snap -> a line running the landlet's Y extent, and vice versa) at
// the world height of whichever item is currently selected, so it reads
// clearly above the ground rather than embedded in it.
function updateAlignmentGuides(movingMesh) {
  const half = LANDLET_SIDE_M / 2;
  const z = movingMesh ? movingMesh.position.z : 0;
  if (alignmentSnapState.x) {
    const x = alignmentSnapState.x.guideCoordinate;
    alignmentGuideX.geometry.setFromPoints([new THREE.Vector3(x, -half, z), new THREE.Vector3(x, half, z)]);
    alignmentGuideX.computeLineDistances();
    alignmentGuideX.visible = true;
  } else {
    alignmentGuideX.visible = false;
  }
  if (alignmentSnapState.y) {
    const y = alignmentSnapState.y.guideCoordinate;
    alignmentGuideY.geometry.setFromPoints([new THREE.Vector3(-half, y, z), new THREE.Vector3(half, y, z)]);
    alignmentGuideY.computeLineDistances();
    alignmentGuideY.visible = true;
  } else {
    alignmentGuideY.visible = false;
  }
}

// resolveByAxis needs a known-good starting point to sweep from — captured
// fresh at the start of every drag, since the object's position right
// before a drag begins is by definition already collision-free.
translateControls.addEventListener('dragging-changed', (event) => {
  if (!event.value) {
    // Drag ended (or this is the initial false event some TransformControls
    // versions fire before anything ever started) — nothing should stay
    // held or visible once nobody's actively dragging.
    alignmentSnapState.x = null;
    alignmentSnapState.y = null;
    updateAlignmentGuides(null);
  }
  if (!event.value || !translateControls.object) return;
  if (translateControls.object === groupMovePivot) {
    groupMoveMeshes = [...selectedMeshes];
    groupMoveSet = new Set(groupMoveMeshes);
    groupMoveStartPositions = new Map(groupMoveMeshes.map((mesh) => [mesh, mesh.position.clone()]));
    groupMovePivotStartPosition.copy(groupMovePivot.position);
    return;
  }
  translateControls.object.userData.safePosition = translateControls.object.position.clone();
});
translateControls.addEventListener('objectChange', () => {
  const object = translateControls.object;
  if (!object) return;
  if (object === groupMovePivot) {
    // TransformControls always computes the pivot's position as (position at
    // drag start) + (cumulative pointer offset since drag start) — it has no
    // memory of anything we do to object.position ourselves mid-drag. So the
    // offset has to be measured against that same fixed start, not against
    // wherever we last left the pivot: measuring against our own previous
    // (possibly reduced, e.g. blocked-at-a-wall) position let the gap
    // between "what the pointer is asking for" and "what actually happened"
    // grow larger every subsequent frame the drag continued — eventually
    // large enough that a single frame's requested move jumped clean through
    // an obstacle (or, before collision was added here, corrupted the
    // landlet-bounds clamp the same way — see the group-squish bug this
    // replaced). Measuring from the fixed start keeps the offset tracking
    // the pointer smoothly, frame to frame, exactly like a single item's own
    // move already does.
    const totalOffset = object.position.clone().sub(groupMovePivotStartPosition);
    const meshes = groupMoveMeshes ?? [];
    let minOffsetX = -Infinity, maxOffsetX = Infinity;
    let minOffsetY = -Infinity, maxOffsetY = Infinity;
    let minOffsetZ = -Infinity, maxOffsetZ = Infinity;
    for (const mesh of meshes) {
      const start = groupMoveStartPositions.get(mesh);
      const { width, depth, height } = meshDimensions(mesh);
      if (!getBuildOutline()) {
        const halfSpanX = LANDLET_SIDE_M / 2 - width / 2;
        const halfSpanY = LANDLET_SIDE_M / 2 - depth / 2;
        minOffsetX = Math.max(minOffsetX, -halfSpanX - start.x);
        maxOffsetX = Math.min(maxOffsetX, halfSpanX - start.x);
        minOffsetY = Math.max(minOffsetY, -halfSpanY - start.y);
        maxOffsetY = Math.min(maxOffsetY, halfSpanY - start.y);
      }
      // issue #169: bounded by whichever level is currently being viewed/
      // edited, same as clampToLandlet's own single-item case.
      minOffsetZ = Math.max(minOffsetZ, levelFloorZ(currentLevelIndex) + height / 2 - start.z);
      maxOffsetZ = Math.min(maxOffsetZ, levelFloorZ(currentLevelIndex) + LANDLET_HEIGHT_M - height / 2 - start.z);
      // #3372: and by the lándlet's levels, as the server reads them.
      const { minZ, maxZ } = itemCentreZRange();
      minOffsetZ = Math.max(minOffsetZ, minZ - start.z);
      maxOffsetZ = Math.min(maxOffsetZ, maxZ - start.z);
    }
    if (meshes.length > 0) {
      const { minZ, maxZ } = itemCentreZRange();
      const levelsMaxOffsetZ = Math.min(...meshes.map((m) => maxZ - groupMoveStartPositions.get(m).z));
      const levelsMinOffsetZ = Math.max(...meshes.map((m) => minZ - groupMoveStartPositions.get(m).z));
      if (totalOffset.z > maxOffsetZ && maxOffsetZ === levelsMaxOffsetZ) levelLimitHit = 'top';
      else if (totalOffset.z < minOffsetZ && minOffsetZ === levelsMinOffsetZ) levelLimitHit = 'bottom';
    }
    const offset = new THREE.Vector3(
      THREE.MathUtils.clamp(totalOffset.x, minOffsetX, maxOffsetX),
      THREE.MathUtils.clamp(totalOffset.y, minOffsetY, maxOffsetY),
      THREE.MathUtils.clamp(totalOffset.z, minOffsetZ, maxOffsetZ),
    );
    // #4198: the bundle moves as one rigid body inside the lándlet's outline: every member must stay on it, so the
    // whole bundle stops, or slides along the edge, when its first member would cross.
    const groupOutline = getBuildOutline();
    if (groupOutline && meshes.length > 0) {
      const members = meshes.map((mesh) => {
        const start = groupMoveStartPositions.get(mesh);
        const { width, depth } = meshDimensions(mesh);
        return { item: { width, depth, rotationZ: mesh.rotation.z }, start: { x: start.x, y: start.y }, z: start.z + offset.z };
      });
      const limited = limitGroupOffset(groupOutline, members, { x: totalOffset.x, y: totalOffset.y }, footprintScaleAtHeight);
      offset.x = limited.x;
      offset.y = limited.y;
      if (limited.limited) outlineLimitHit = true;
    }
    if (snapToSurfaces) {
      // Same idea as resolveByAxis for a single item, but resolved for the
      // whole group at once per axis (resolveGroupAxisDelta) so the group's
      // own touching members (excluded via groupMoveSet) never block each
      // other, while anything outside the group still stops the move —
      // sequential X, then Y, then Z, each updating positions before the
      // next axis sweeps, same order resolveByAxis already uses.
      offset.x = resolveGroupAxisDelta(meshes, groupMoveStartPositions, 'x', offset.x, groupMoveSet);
      for (const mesh of meshes) mesh.position.x = groupMoveStartPositions.get(mesh).x + offset.x;
      offset.y = resolveGroupAxisDelta(meshes, groupMoveStartPositions, 'y', offset.y, groupMoveSet);
      for (const mesh of meshes) mesh.position.y = groupMoveStartPositions.get(mesh).y + offset.y;
      offset.z = resolveGroupAxisDelta(meshes, groupMoveStartPositions, 'z', offset.z, groupMoveSet);
      for (const mesh of meshes) mesh.position.z = groupMoveStartPositions.get(mesh).z + offset.z;
    } else {
      for (const mesh of meshes) {
        const start = groupMoveStartPositions.get(mesh);
        mesh.position.set(start.x + offset.x, start.y + offset.y, start.z + offset.z);
      }
    }
    // #1770: the single-item branch below clamps a flooring instance's Z to
    // stay flush with the ground (see isFlooringTemplate) -- apply the same
    // override here per-mesh, after the shared group offset above, so a
    // flooring tile in a multi-select group can't be lifted into the air
    // along with the rest of the group.
    for (const mesh of meshes) {
      if (isFlooringTemplate(mesh.userData.template)) mesh.position.z = FLOORING_THICKNESS_M / 2;
    }
    // Snap the pivot itself to the actually-applied (possibly reduced)
    // offset rather than the raw gizmo position, so the displayed gizmo
    // can't visually drift ahead of where the group really stopped.
    object.position.set(
      groupMovePivotStartPosition.x + offset.x,
      groupMovePivotStartPosition.y + offset.y,
      groupMovePivotStartPosition.z + offset.z,
    );
    announceLevelLimit();
    return;
  }
  const requested = clampToLandlet(object, object.position.x, object.position.y, object.position.z);
  let resolved = requested;
  if (snapToSurfaces) {
    const safe = object.userData.safePosition ?? object.position;
    resolved = resolveByAxis(object, safe, requested);
  }
  // Alignment assist runs last, on the already landlet-clamped and
  // collision-resolved position — it only ever nudges within whatever room
  // those two already left, never fights them for it.
  // #5556: Snap is one switch. With it off nothing moves the product but the finger and the lándlet's limits, so the assist does not run,
  // and a snap held from before (or its guide lines) is dropped at once.
  const aligned = alignedXY(snapToSurfaces, resolved, (axis, value) => resolveAlignmentAxis(axis, object, value));
  if (!aligned.aligned) { alignmentSnapState.x = null; alignmentSnapState.y = null; }
  resolved = {
    x: aligned.x,
    y: aligned.y,
    // Flooring is always flush with the ground (see isFlooringTemplate) —
    // free to move in X/Y like anything else, but the Z (blue) gizmo arrow
    // shouldn't be able to lift a "patch of ground" up into the air.
    z: isFlooringTemplate(object.userData.template) ? FLOORING_THICKNESS_M / 2 : resolved.z,
  };
  updateAlignmentGuides(object);
  object.userData.safePosition = new THREE.Vector3(resolved.x, resolved.y, resolved.z);
  object.position.set(resolved.x, resolved.y, resolved.z);
  announceLevelLimit();
});

// #1770: same reasoning as window.__testTeleportShopAvatar and the other
// window.__test* hooks elsewhere in this file -- lets a test move a multi-
// select group's Z precisely, without needing to mouse-drag the 3D gizmo's
// own blue arrow handle (whose screen-space position depends on camera
// framing). Only does anything once translateControls is already attached
// to groupMovePivot (i.e. 2+ items are selected in Move mode, the normal
// precondition for a real group drag) -- inert otherwise.
window.__testDragGroupMoveZ = (offsetZ) => {
  if (selectedMeshes.size < 2 || sceneMutationBusy) return false;
  // #3689: the move gizmo is no longer attached while a group is just selected (a drag from the item
  // moves it), so the hook attaches the pivot the way that drag does, and lets go after.
  const wasAttached = translateControls.object === groupMovePivot;
  if (!wasAttached) attachGroupMovePivot();
  translateControls.dispatchEvent({ type: 'dragging-changed', value: true });
  groupMovePivot.position.z += offsetZ;
  translateControls.dispatchEvent({ type: 'objectChange' });
  translateControls.dispatchEvent({ type: 'dragging-changed', value: false });
  if (!wasAttached) translateControls.detach();
  return true;
};

// #3325: rotate a bundle as a rigid body about its pivot.
rotateControls.addEventListener('dragging-changed', (event) => {
  if (!event.value || rotateControls.object !== groupRotatePivot) return;
  groupMoveMeshes = [...selectedMeshes];
  groupRotateStarts = groupMoveMeshes.map((mesh) => ({ position: mesh.position.clone(), quaternion: mesh.quaternion.clone() }));
  groupRotatePivot.quaternion.identity();
  groupRotateLastValidDelta = new THREE.Quaternion();
  // #3376: the bundle's absolute orientation when the drag began, so Snap can
  // land its angle (not just this drag's turn) on an exact value.
  groupRotateReference = referenceOrientation(groupRotateStarts.map((start) => start.quaternion));
  bundleRotateLimitShown = false;
});
// A member's centre must stay inside the landlet and the level being edited.
// #3371: a frame that would push members out is not dropped (that made a tilt
// about a horizontal axis land only on the few angles where everything fit).
// The whole bundle is re-seated instead -- lifted onto the floor, slid in from
// an edge -- so the turn follows the finger. Only a bundle too big to fit at
// that angle stops at the last angle that did, with one status line saying so.
function bundleBounds() {
  const half = LANDLET_SIDE_M / 2;
  const floor = levelFloorZ(currentLevelIndex);
  const { minZ, maxZ } = itemCentreZRange(); // #3372: the server's range too
  return {
    minX: -half, maxX: half, minY: -half, maxY: half,
    minZ: Math.max(floor, minZ), maxZ: Math.min(floor + LANDLET_HEIGHT_M, maxZ),
  };
}
let bundleRotateLimitShown = false;
let bundleRotateOutlineHit = false; // #4198: the last refused turn was the outline's, not the bundle's size
function applyBundleRotation(delta) {
  const raw = rotateMembersRigidly(groupRotateStarts, groupRotatePivot.position, delta);
  bundleRotateOutlineHit = false;
  const { transforms, fits } = reseatInBounds(raw, bundleBounds());
  if (!fits) return false;
  // #4198: every member must also stand on the lándlet's real outline at its new place and angle, the same
  // rule the single-item move uses. A turn that would swing a member over the edge stops at the last angle
  // that was legal, with one line saying why.
  // #4403: with or without a polygon, the Worker also holds every member inside the square by its turned footprint,
  // so that is part of "legal" here (itemLegalAt), and a lándlet with no polygon is checked too.
  const outline = getBuildOutline();
  {
    const meshes = groupMoveMeshes ?? [];
    const probe = new THREE.Euler();
    for (let i = 0; i < meshes.length; i += 1) {
      const { width, depth } = meshDimensions(meshes[i]);
      probe.setFromQuaternion(transforms[i].quaternion, meshes[i].rotation.order);
      const at = transforms[i].position;
      if (!itemLegalAt(outline, { width, depth, rotationZ: probe.z }, at.x, at.y, at.z, footprintScaleAtHeight)) {
        bundleRotateOutlineHit = true;
        return false;
      }
    }
  }
  (groupMoveMeshes ?? []).forEach((mesh, i) => {
    mesh.position.copy(transforms[i].position);
    mesh.quaternion.copy(transforms[i].quaternion);
  });
  return true;
}
rotateControls.addEventListener('objectChange', () => {
  if (rotateControls.object !== groupRotatePivot || !groupRotateStarts) return;
  // #3376: Snap on lands the bundle's absolute angle on a step; Snap off
  // settles it onto a right angle within a degree. Only the ring being turned.
  const delta = snapDeltaToAbsolute(groupRotateReference, groupRotatePivot.quaternion, rotateControls.axis, { snap: snapToSurfaces });
  groupRotatePivot.quaternion.copy(delta);
  if (applyBundleRotation(delta)) {
    groupRotateLastValidDelta.copy(delta);
    bundleRotateLimitShown = false;
  } else {
    groupRotatePivot.quaternion.copy(groupRotateLastValidDelta);
    if (!bundleRotateLimitShown) {
      bundleRotateLimitShown = true;
      // #4409: a turn stopped by the lándlet's outline says nothing (the edge is on screen); the size limit is not visible.
      if (!bundleRotateOutlineHit) showSelectionActionStatus('This bundle is too big to turn any further here.');
    }
  }
});

// #3376: a single item turned with the gizmo gets the same Snap / settle on the
// ring being turned, measured from upright (its stored rotation), not from where
// the drag began.
rotateControls.addEventListener('objectChange', () => {
  const item = rotateControls.object;
  if (item && item !== groupRotatePivot) {
    item.quaternion.copy(snapAxisComponent(item.quaternion, rotateControls.axis, { snap: snapToSurfaces }));
  }
  refreshRotationReadout();
});

// #3376: the angle the selected item (or bundle) is at, while it is selected in
// Rotate mode: "Turn 90.0° (blue ring) · Tilt 0.0° (red ring) · ...". Absolute,
// measured from upright. A bundle has no stored orientation of its own; it
// reads as the orientation most of its members share (see referenceOrientation).
// The text is selectable (#3303) and stays up between drags.
const rotationReadoutEl = document.getElementById('rotation-readout');
// #3640, #3573, #3575: the name of a selected item is the title of its card (beside the item), and the
// tool row and this readout are lines of that card, so the stack of boxes at the top of the screen is gone.
// What is left here is where the bottom of #product-info (Measure's and Copy's lines) is, kept in
// --product-info-bottom for whatever must sit under it.
const productInfoEl = document.getElementById('product-info');
const STACK_GAP_PX = 4;
function visibleBox(el) {
  const box = el.getBoundingClientRect();
  return box.height > 0 && getComputedStyle(el).display !== 'none' ? box : null;
}
function placeBuildTopStack() {
  const nameBox = visibleBox(productInfoEl);
  const rootStyle = document.documentElement.style;
  const nameBottom = nameBox ? `${Math.round(nameBox.bottom + STACK_GAP_PX)}px` : '';
  if (rootStyle.getPropertyValue('--product-info-bottom') !== nameBottom) {
    if (nameBottom) rootStyle.setProperty('--product-info-bottom', nameBottom);
    else rootStyle.removeProperty('--product-info-bottom');
  }
  // #3575: the tool row and the rotation readout are lines of the item's card now (index.html),
  // so nothing is stacked under the toolbar at the top any more; only the name's bottom is kept.
}
if (typeof ResizeObserver !== 'undefined') {
  const stackObserver = new ResizeObserver(placeBuildTopStack);
  stackObserver.observe(productInfoEl);
}
function refreshRotationReadout() {
  const object = rotateControls.object;
  let orientation = null;
  if (object === groupRotatePivot) orientation = referenceOrientation([...selectedMeshes].map((mesh) => mesh.quaternion));
  else if (object) orientation = object.quaternion;
  if (!orientation || !object) {
    if (!rotationReadoutEl.hidden) rotationReadoutEl.hidden = true;
    return;
  }
  const text = formatRotationReadout(anglesFromQuaternion(orientation));
  if (rotationReadoutEl.textContent !== text) rotationReadoutEl.textContent = text;
  if (rotationReadoutEl.hidden) rotationReadoutEl.hidden = false;
  placeBuildTopStack();
}
rotateControls.addEventListener('dragging-changed', refreshRotationReadout);

// #3325: test hook, same reasoning as __testDragGroupMoveZ above -- turns the
// attached bundle by `radians` about 'x'|'y'|'z' through the real drag path
// without mouse-dragging the 3D gizmo.
// #3376: `dragAxis: true` also tells the gizmo which ring is being turned, the
// way a real drag does, so Snap / settle apply; without it the raw angle is used.
window.__testRotateRingsShown = () => ({ x: rotateControls.showX, y: rotateControls.showY, z: rotateControls.showZ }); // e2e (#4118): which rings the selected item wears
// e2e (#4118): where on the screen (client pixels) each of the three rings can be grabbed, so a test can put a real
// finger on the red, green or blue ring of the selected item. A point on the middle of the ring's pick area, kept
// only if it is on screen; null for a ring that is not offered.
window.__testRotateRingPoints = () => {
  const out = {};
  const rect = renderer.domElement.getBoundingClientRect();
  const v = new THREE.Vector3();
  const pickers = rotateControls._gizmo.picker.rotate.children.filter((p) => ['X', 'Y', 'Z'].includes(p.name) && p.visible);
  for (const picker of pickers) {
    const position = picker.geometry.attributes.position;
    const points = [];
    // a spread of points along the ring's pick area that are on screen; the test presses on them until the gizmo
    // itself says this ring is the one under the finger (the rings cross, and a point where two meet picks one)
    for (let i = 0; i < position.count; i += Math.max(1, Math.floor(position.count / 40))) {
      v.fromBufferAttribute(position, i).applyMatrix4(picker.matrixWorld).project(camera);
      if (Math.abs(v.x) > 0.9 || Math.abs(v.y) > 0.9 || v.z > 1) continue;
      points.push({ x: Math.round(rect.left + ((v.x + 1) / 2) * rect.width), y: Math.round(rect.top + ((1 - v.y) / 2) * rect.height) });
    }
    out[picker.name.toLowerCase()] = points;
  }
  return out;
};
// e2e (#4413): where the rings are centred and where the selection's own centre is, so a test can see them stay together
// when the selection moves.
window.__testRotateRingCentre = () => {
  const centre = bundlePivot([...selectedMeshes].map((mesh) => mesh.position));
  const object = rotateControls.object;
  return object ? { ring: { x: object.position.x, y: object.position.y, z: object.position.z }, selection: { x: centre.x, y: centre.y, z: centre.z } } : null;
};
window.__testRotateActiveAxis = () => rotateControls.axis; // e2e (#4118): the ring a press has picked (null when none)
window.__testRotateBundle = (axis, radians, { dragAxis = false } = {}) => {
  if (rotateControls.object !== groupRotatePivot) return false;
  rotateControls.dispatchEvent({ type: 'dragging-changed', value: true });
  const vector = new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
  groupRotatePivot.quaternion.setFromAxisAngle(vector, radians);
  if (dragAxis) rotateControls.axis = axis.toUpperCase();
  rotateControls.dispatchEvent({ type: 'objectChange' });
  rotateControls.axis = null;
  rotateControls.dispatchEvent({ type: 'dragging-changed', value: false });
  return true;
};

// #3376: the same for the single selected item: turns it by `radians` about
// 'x'|'y'|'z' (world) from its current orientation, as a gizmo drag would.
window.__testRotateSelected = (axis, radians, { dragAxis = false } = {}) => {
  const item = rotateControls.object;
  if (!item || item === groupRotatePivot) return false;
  rotateControls.dispatchEvent({ type: 'dragging-changed', value: true });
  const vector = new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
  item.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(vector, radians));
  if (dragAxis) rotateControls.axis = axis.toUpperCase();
  rotateControls.dispatchEvent({ type: 'objectChange' });
  rotateControls.axis = null;
  rotateControls.dispatchEvent({ type: 'dragging-changed', value: false });
  return true;
};

// #3371: after __testRotateBundle, what turn was actually applied (radians) and
// where the lowest selected member's centre sits, so a test can tell a tilt that
// followed the request from one that was dropped back to 0.
window.__testBundleRotateResult = () => ({
  appliedRadians: groupRotateLastValidDelta.angleTo(new THREE.Quaternion()),
  lowestZ: Math.min(...[...selectedMeshes].map((m) => m.position.z)),
  highestZ: Math.max(...[...selectedMeshes].map((m) => m.position.z)),
  floorZ: levelFloorZ(currentLevelIndex),
  levelRange: itemCentreZRange(),
});

// Trim: shortens an extensible product (see extensibleAxes) along its
// seller-declared axis — cutting a door or a length of lumber down to fit,
// rather than the builder being stuck with whatever size the seller
// uploaded. TransformControls' own scale-mode gizmo drives the live drag —
// object.scale is left to update normally frame to frame, purely as an
// interactive preview, since fighting that mid-drag (writing to the same
// state TransformControls is tracking) is exactly what caused the camera
// edge-pan drift bug elsewhere in this file. Only on release is the
// resulting scale read back out, turned into a clamped crop length, and
// rebuilt as a clean box (applyCropToMesh) with scale reset to identity —
// so nothing about the mesh actually ends up stretched; scale is never
// part of what's persisted or rendered at rest, only how the drag feels
// while it's happening.
const trimControls = new TransformControls(camera, renderer.domElement);
trimControls.setMode('scale');
scene.add(restWhileHidden(trimControls.getHelper())); // #6093: worked out only while shown
// A template can be extensible on more than one axis at once (see
// extensibleAxes/attachTrimControls) — each active axis gets its own
// single-axis handle shown simultaneously, but never a combined
// two-axis or three-axis handle: cropping is only ever meaningful one
// axis at a time (currentDragCropLength assumes exactly one), and a
// diagonal drag across two axes at once has no sensible crop-length
// interpretation. Plane handles (XY/YZ/XZ) are unconditionally off
// regardless of which single axes are enabled. The one case that
// slips past show-flag filtering — TransformControls' uniform "scale
// everything" corner cube, which appears whenever all three of
// showX/showY/showZ happen to be true (a template extensible on all
// three axes, e.g. a wall resizable to any thickness/length/height) —
// has no dedicated show flag to disable, so its handle geometry is
// swapped for an empty one instead: harmless dead space rather than a
// way to accidentally scale all three axes together through Trim,
// which is what the separate Resize tool is for.
trimControls.showXY = false;
trimControls.showYZ = false;
trimControls.showXZ = false;
for (const group of [trimControls._gizmo.picker.scale, trimControls._gizmo.gizmo.scale]) {
  for (const child of group.children) {
    if (child.name === 'XYZ') child.geometry = new THREE.BufferGeometry();
  }
}

// Which local axis the drag in progress is cropping — determined fresh
// each time a drag starts (see the dragging-changed listener below) from
// whichever single-axis handle TransformControls itself reports was
// grabbed, since attachTrimControls can now show more than one handle at
// once. Stays set to whatever it was last after a drag ends; only ever
// read again once another drag (which always resets it first) is active.
let trimAxis = null;
let trimStartLength = 0;
let trimStartScale = 1;

// A trim commit (drag-release below, or a typed length in the axis-length
// fields further down) calls replaceMeshWithCrop, which awaits a full
// model rebuild before swapping the result into productMeshes/scene/
// selectedMeshes. Two commits close enough together — e.g. tabbing from
// one axis field to another, or a fast second drag, before the first
// rebuild resolves — would otherwise both read the *same* pre-edit mesh
// and crop, race to swap it in, and leave one commit's result an orphaned
// mesh: visible in the scene but never written into productMeshes, so
// unreachable by undo/redo, persistLayout, or syncUpdate, while silently
// losing that commit's crop change. Funneling every trim commit through
// this single promise chain serializes them — each waits for the
// previous one's full swap to finish before it starts — and
// queueTrimEdit's callers re-resolve the *current* mesh by instanceId
// from productMeshes right before building on it, rather than closing
// over a mesh reference that may already be stale by the time its turn
// comes up.
let trimEditQueue = Promise.resolve();
function queueTrimEdit(task) {
  const run = trimEditQueue.then(task, task);
  trimEditQueue = run.catch((err) => console.error('Trim edit failed:', err));
  return run;
}

// #3545 (the rule of #3372: a gesture that is stopped at a limit says so, once, for a limit that is not on screen): a cut
// that was held at its floor or at the product's full length says which, in the person's own units. The floor is a
// number the seller chose, so nothing on screen shows it; a field that quietly rewrote 0.30 to 0.50 was left unexplained.
function noteTrimLimit(requestedLength, minLength, maxLength) {
  const tolerance = 1e-6;
  if (requestedLength < minLength - tolerance) showSelectionActionStatus(`That's as short as this can be cut: ${formatSize(minLength)}.`);
  else if (requestedLength > maxLength + tolerance) showSelectionActionStatus(`That's its full length: ${formatSize(maxLength)}.`);
}

// Converts the gizmo's live (still-unclamped, still just a raw multiplier
// of trimStartLength) scale factor into the actual crop length it
// represents right now. Dividing out trimStartScale cancels any
// pre-existing per-instance scale the drag's own multiplier would
// otherwise inherit — see trimStartScale's own comment.
function currentDragCropLength(object) {
  const template = object.userData.template;
  const extensible = extensibleAxes(template)[trimAxis];
  const maxLength = template.dimensions[AXIS_DIMENSION_KEY[trimAxis]];
  const requestedLength = trimStartLength * (object.scale[trimAxis] / trimStartScale);
  return THREE.MathUtils.clamp(requestedLength, extensible.minM, maxLength);
}

// A separate object, swapped in only while the drag is live, that shows
// the *actual* cropped result at the pointer's current position — see
// updateTrimPreview. The real object being dragged is hidden underneath
// it for the same span; TransformControls keeps tracking that real
// object's own .scale the whole time (completely untouched by any of
// this), so nothing here risks the kind of internal-state desync the
// camera edge-pan fix elsewhere in this file had to work around.
let trimPreviewMesh = null;
let trimPreviewTimer = null;
// The crop length trimPreviewMesh actually represents — lets
// updateTrimPreview skip a pointless rebuild when a drag is pinned at
// the min/max and further pointer movement can't change the clamped
// result, and lets a stale, slower-to-resolve request recognize it's been
// superseded (see trimPreviewRequestId).
let trimPreviewLength = null;
let trimPreviewRequestId = 0;

// Rebuilding a real model's cropped geometry isn't free (it's a full
// reload + clip), so this runs on a short throttle off objectChange
// rather than on every single pointermove — frequent enough to read as
// "live", not frequent enough to visibly lag a dense scanned mesh.
const RESIZE_PREVIEW_THROTTLE_MS = 120;

async function updateTrimPreview(object) {
  const clampedLength = currentDragCropLength(object);
  if (trimPreviewMesh && trimPreviewLength === clampedLength) return;
  const requestId = ++trimPreviewRequestId;
  const instanceLike = {
    instanceId: object.userData.instanceId,
    templateId: object.userData.template.templateId,
    x: object.position.x,
    y: object.position.y,
    z: object.position.z,
    rotationX: object.rotation.x,
    rotationY: object.rotation.y,
    rotationZ: object.rotation.z,
    crop: { ...object.userData.crop, [trimAxis]: clampedLength },
  };
  const preview = await createMeshForInstance(instanceLike);
  // The drag may have already ended, moved to a different object, or been
  // superseded by a newer request (dragging-changed's own immediate call
  // and objectChange's throttled one can both be in flight at once right
  // after a drag starts) while that reload was in flight — stale results
  // get discarded rather than popped in after the fact.
  if (!preview || !trimControls.dragging || trimControls.object !== object || requestId !== trimPreviewRequestId) {
    if (preview) disposeObject(preview);
    return;
  }
  if (trimPreviewMesh) {
    landletElevationGroup.remove(trimPreviewMesh);
    disposeObject(trimPreviewMesh);
  }
  trimPreviewMesh = preview;
  trimPreviewLength = clampedLength;
  // #2871: instanceLike.z above was copied straight from object.position.z
  // (already landletElevationGroup-local post-reparenting), so the
  // preview needs to live in that same group to render at the matching
  // height rather than the old un-lifted baseline.
  landletElevationGroup.add(trimPreviewMesh);
  object.visible = false;
  // The selection outline tracks whatever mesh it was built for via its
  // own world matrix every frame regardless of that mesh's own .visible —
  // left alone, it would keep drawing around the hidden real object's own
  // live (still-stretching) scale, out of step with the correctly-cropped
  // preview sitting right where the object used to be.
  const outline = selectionOutlines.get(object);
  if (outline) outline.hidden = true;
  trimInputEl(trimAxis).value = toDisplayLength(clampedLength).toFixed(2);
}

function clearTrimPreview(object) {
  if (trimPreviewTimer) {
    clearTimeout(trimPreviewTimer);
    trimPreviewTimer = null;
  }
  if (trimPreviewMesh) {
    landletElevationGroup.remove(trimPreviewMesh);
    disposeObject(trimPreviewMesh);
    trimPreviewMesh = null;
  }
  trimPreviewLength = null;
  if (object) {
    object.visible = true;
    const outline = selectionOutlines.get(object);
    if (outline) outline.hidden = false;
  }
}

trimControls.addEventListener('objectChange', () => {
  const object = trimControls.object;
  if (!object || !trimAxis || !trimControls.dragging || trimPreviewTimer) return;
  trimPreviewTimer = setTimeout(() => {
    trimPreviewTimer = null;
    updateTrimPreview(object);
  }, RESIZE_PREVIEW_THROTTLE_MS);
});

trimControls.addEventListener('dragging-changed', (event) => {
  controls.enabled = !event.value;
  const object = trimControls.object;
  if (!object) return;
  if (event.value) {
    // Which single-axis handle was actually grabbed, freshly determined
    // per drag rather than fixed at attach time — attachTrimControls may
    // now be showing more than one axis's handle at once. Anything other
    // than a clean single-letter 'X'/'Y'/'Z' (the plane and uniform-corner
    // handles are already meant to be unreachable — see trimControls'
    // own setup above — but this is a cheap second guard) leaves trimAxis
    // null, so the matching branch below no-ops the drag entirely rather
    // than trying to crop along an axis this template never declared.
    const axis = trimControls.axis && trimControls.axis.length === 1 ? trimControls.axis.toLowerCase() : null;
    trimAxis = axis && extensibleAxes(object.userData.template)?.[axis] ? axis : null;
    if (!trimAxis) return;
    // #402's own fix for this exact race (a drag-start pushUndoSnapshot()
    // capturing productMeshes while another mutation — Undo/Redo, Paste,
    // tap-to-place — is still mid-flight rebuilding it) only reached
    // wireDraggingBehavior's Move/Rotate listener; this separate Trim
    // listener's own drag-start call was missed.
    if (!sceneMutationBusy) pushUndoSnapshot();
    else noteUndoStepSkipped('a trim began while another edit held the scene');
    trimStartLength = effectiveLength(object.userData.template, object.userData, trimAxis, AXIS_DIMENSION_KEY[trimAxis]);
    // TransformControls' scale gizmo starts multiplying from the object's
    // own *current* scale, not from 1 — for the ordinary case (no legacy
    // per-instance Resize scale applied) that's already 1 and this is a
    // no-op, but a pre-existing scaled instance (from before Resize was
    // removed from Build mode) would otherwise have that leftover scale
    // silently folded into the drag's own multiplier, cropping to a
    // fraction of the intended length. Dividing it back out in
    // currentDragCropLength keeps the drag reading as "how much of the
    // template's full length is this" regardless of a legacy scale.
    trimStartScale = object.userData.scale ?? 1;
    // Hide the real object immediately, before even the first preview has
    // loaded, rather than waiting for updateTrimPreview to do it once
    // its (throttled, async) result comes back. TransformControls starts
    // live-stretching object.scale the instant the drag begins — without
    // this, that raw, unclamped stretch was the only thing on screen for
    // a beat every drag, most visible right at the extremes: yank the
    // handle hard past the max and the object visibly overshot before the
    // correctly-clamped preview finally popped in and snapped it back.
    // The one-time preview build kicked off here (not through the
    // throttle) means nothing but the correct cropped result — or, at
    // worst, briefly nothing at all — is ever visible instead.
    object.visible = false;
    const outline = selectionOutlines.get(object);
    if (outline) outline.hidden = true;
    updateTrimPreview(object);
    return;
  }
  if (!trimAxis) return; // an invalid grab (see above) never hid the object or started a preview to undo
  const clampedLength = currentDragCropLength(object);
  {
    const releasedTemplate = object.userData.template;
    noteTrimLimit(
      trimStartLength * (object.scale[trimAxis] / trimStartScale),
      extensibleAxes(releasedTemplate)[trimAxis].minM,
      releasedTemplate.dimensions[AXIS_DIMENSION_KEY[trimAxis]],
    );
  }
  const axis = trimAxis;
  const instanceId = object.userData.instanceId;
  clearTrimPreview(object);
  object.scale.set(1, 1, 1);
  queueTrimEdit(async () => {
    const current = productMeshes.find((m) => m.userData.instanceId === instanceId);
    if (!current) return; // deleted, or otherwise gone, since this drag ended
    // #402: replaceMeshWithCrop's own await is exactly the gap Undo/Redo
    // (or another mutating action) could interleave a productMeshes
    // change across — hold the shared gate for it, same reasoning as the
    // other call sites below.
    if (!beginSceneMutation()) return;
    try {
      const updated = await replaceMeshWithCrop(current, { ...current.userData.crop, [axis]: clampedLength });
      if (!updated) return; // deleted while this crop's model was loading
      const clamped = clampToLandlet(updated, updated.position.x, updated.position.y, updated.position.z);
      updated.position.set(clamped.x, clamped.y, clamped.z);
      updated.userData.safePosition = updated.position.clone();
      // The await above is a real gap a builder can select a different item
      // across — only re-attach the trim gizmo here if `updated` is still
      // that selection (replaceMeshWithCrop itself already made that same
      // call for selectedMeshes/its outline; this mirrors it for the
      // gizmo). Otherwise whatever's actually selected now already has its
      // own correct gizmo attached, and forcing this one back on would
      // silently swap it out from under the builder mid-edit.
      if (selectedMeshes.has(updated)) trimControls.attach(updated);
      persistLayout();
      syncUpdate(updated);
      updateTrimLengthInput();
    } finally {
      endSceneMutation();
    }
  });
});


// Swaps the ground mesh's geometry for the landlet's real polygon (plot-
// local offsets from its own center, per docs/API.md) once bootstrap() has
// fetched it — a plain square fallback (shapeForLandlet's own fallback) for
// legacy/placeholder landlets that predate real procedural generation.
// landlet/createGroundTexture/normalizeGroundShapeUVs/curveGroundGeometry
// now live in src/world/models.js (#2553); shapeForLandlet is still here,
// pending claim/flow.js's own extraction of it.
export function applyLandletShape(landletRecord) {
  // #4198: the polygon that draws the ground is also where an item may stand.
  setBuildOutline(landletRecord.polygon);
  const oldGeometry = landlet.geometry;
  landlet.geometry = new THREE.ShapeGeometry(shapeForLandlet(landletRecord));
  normalizeGroundShapeUVs(landlet.geometry);
  // #2851: real terrain elevation, already baselined server-side
  // (worker/lib/world-generation.js), composed with this geometry's own
  // Earth-curvature sag rather than replacing it.
  curveGroundGeometry(landlet.geometry, landletRecord.elevationM ?? 0);
  // #2871: the same lift, applied to every placed product (and anything
  // positioned relative to one) via landletElevationGroup's own position
  // instead of baking it into each one's own geometry/position -- see
  // that group's own declaration comment for why this doesn't double up
  // with the line just above.
  landletElevationGroup.position.z = landletRecord.elevationM ?? 0;
  oldGeometry.dispose();
  // #2371: landletMaterial starts out on the default/unclassified texture
  // (created before any real landlet is known) -- swap to this landlet's
  // own real biome once it's actually loaded. Textures themselves are
  // cached by createGroundTexture, so there's nothing to dispose here.
  landlet.material.map = createGroundTexture(landletRecord.biome);
  landlet.material.needsUpdate = true;
}

// loadModelGltf/loadModelScene/loadModelAnimations/computeSkeletonSignature/
// loadModelInstance/extensibleAxes/effectiveLength/meshDimensions/
// attachInstanceTiers/setInstanceLodState/
// AXIS_DIMENSION_KEY/AXIS_LIST/FLOORING_THICKNESS_M/isFlooringTemplate all
// now live in src/world/models.js (#2553).

// Swaps `mesh` for a freshly built Object3D reflecting `crop` — used by
// the Trim UI itself, and by restoreSnapshot when an undo/redo jump
// lands an *existing* mesh (reused rather than recreated, see its doc
// comment) on a snapshot with a different crop than the mesh currently
// has. Always goes through createMeshForInstance rather than mutating the
// existing mesh in place: a model-backed extensible item needs a real
// reload + re-clip (see loadCroppedModelInstance), which the box-fallback
// case could get away without, but sharing one path keeps crop-application
// logic in exactly one place. A no-op (returns `mesh` unchanged) for a
// non-extensible template, or when `crop` already matches what's
// currently applied — both common: most instances aren't extensible, and
// restoreSnapshot calls this for every instance an undo/redo jump
// touches, most of which didn't actually change crop.
async function replaceMeshWithCrop(mesh, crop) {
  const template = mesh.userData.template;
  if (!extensibleAxes(template)) return mesh;
  const nextCrop = { ...(crop || {}) };
  if (JSON.stringify(nextCrop) === JSON.stringify(mesh.userData.crop || {})) return mesh;

  const instanceLike = {
    instanceId: mesh.userData.instanceId,
    templateId: template.templateId,
    x: mesh.position.x,
    y: mesh.position.y,
    z: mesh.position.z,
    rotationX: mesh.rotation.x,
    rotationY: mesh.rotation.y,
    rotationZ: mesh.rotation.z,
    label: mesh.userData.label ?? null,
    crop: nextCrop,
    scale: mesh.userData.scale ?? 1,
    isCommunitySign: mesh.userData.isCommunitySign ?? false,
    isCommunityCalendar: mesh.userData.isCommunityCalendar ?? false,
    signStyle: mesh.userData.signStyle ?? null, // #5026 leaf b
  };
  const newMesh = await createMeshForInstance(instanceLike);
  if (!newMesh) return mesh;

  // The await above is a real gap the original instance can be deleted
  // across (e.g. a Delete press while this crop's model is still
  // loading) — `mesh` itself already got spliced out of productMeshes,
  // removed from the scene, and disposed by deleteInstance in that case.
  // Discard the now-orphaned newMesh instead of unconditionally adding it
  // to the scene: without this check it would still land in `scene`
  // despite never being registered in productMeshes, becoming a
  // permanently unselectable "ghost" (every raycast targets
  // productMeshes, never the raw scene graph) until reload. Returning
  // null lets every caller bail out the same way they already do for a
  // deletion caught *before* this function was even called.
  const index = productMeshes.indexOf(mesh);
  if (index === -1) {
    disposeObject(newMesh);
    return null;
  }
  productMeshes[index] = newMesh;
  landletElevationGroup.remove(mesh);
  disposeObject(mesh);
  landletElevationGroup.add(newMesh);
  newMesh.userData.safePosition = newMesh.position.clone();

  if (selectedMeshes.has(mesh)) {
    removeSelectionOutline(mesh);
    selectedMeshes.delete(mesh);
    selectedMeshes.add(newMesh);
    addSelectionOutline(newMesh);
  }
  // #2342: addLowStockHighlight is keyed on the mesh object itself, and
  // addInstanceToScene's own "single choke point" comment only covers the
  // other three ways a mesh enters productMeshes -- this swap is a fourth,
  // so without this transfer the old mesh's helper/fill (if any) would
  // orphan permanently in `scene` (updateLowStockHighlights only ever
  // iterates the current productMeshes, never finds it again) and the
  // trimmed replacement would silently lose its highlight.
  if (lowStockHighlights.has(mesh)) {
    removeLowStockHighlight(mesh);
    addLowStockHighlight(newMesh);
  }
  return newMesh;
}

// averageTextureColor/loadCroppedModelInstance/createMeshForInstance now
// live in src/world/models.js (#2553).

// Populated by bootstrap() once instance data (API or fallback) is
// available. Declared here, empty, so everything below that references it
// — the click/raycast handler in particular — can be wired up immediately;
// none of that code runs until the user actually interacts, by which point
// bootstrap() has long since filled it in.
export const productMeshes = [];

// #4003: true until bootstrap has added the lándlet's first batch of items (markBuildSceneReady).
let buildFirstLoad = true;

export async function addInstanceToScene(instance) {
  const object = await createMeshForInstance(instance);
  if (!object) return null;
  // #5160: a product that is not on sale yet (its seller has no payouts) stands on the builder's lándlet as a ghost, the
  // same grey see-through look as the other things that are not live; shoppers do not see it.
  if (object.userData.template?.notOnSale) ghostify(object);
  // #2871: lives in landletElevationGroup, not `scene` directly, so this
  // single choke point's own "covers every way a new mesh can appear"
  // guarantee also means every placed product picks up the current
  // landlet's real elevationM lift for free, bootstrap's initial batch
  // included.
  landletElevationGroup.add(object);
  productMeshes.push(object);
  if (buildFirstLoad) buildLod.holdNew(object); // #4003: undrawn until the next pass has judged it
  adoptVersion(instance); // #1062: a mesh built from a server instance starts at that version
  // #1950: covers every way a new mesh can appear -- bootstrap()'s initial
  // batch, placing a fresh item from the catalog, and undo/redo recreating
  // one -- through this one choke point, so a low-stock filter that was
  // already active before this instance existed still highlights it the
  // moment it appears, with no separate case needed per call site.
  if (activeLowStockTemplateIds?.has(object.userData.template?.templateId)) {
    addLowStockHighlight(object);
  }
  // #5026 leaf c: a sign is drawn with its notes written on it, here as in Shop (read once as it comes into the scene).
  if (object.userData.isCommunitySign) syncBuildSignSurface(object);
  return object;
}

export function persistLayout() {
  const instances = productMeshes.map((mesh) => ({
    id: mesh.userData.instanceId,
    templateId: mesh.userData.template.templateId,
    x: mesh.position.x,
    y: mesh.position.y,
    z: mesh.position.z,
    rotationX: mesh.rotation.x,
    rotationY: mesh.rotation.y,
    rotationZ: mesh.rotation.z,
    label: mesh.userData.label ?? null,
    crop: mesh.userData.crop,
    scale: mesh.userData.scale ?? 1,
    isCommunitySign: mesh.userData.isCommunitySign ?? false,
    isCommunityCalendar: mesh.userData.isCommunityCalendar ?? false,
    signStyle: mesh.userData.signStyle ?? null, // #5026 leaf b
  }));
  saveInstances(instances);
}

// Best-effort sync to the backend: every call here is fire-and-forget and
// swallows its own errors. persistLayout()'s localStorage write is the
// source of truth the app can always rely on; these just try to keep the
// server copy current so a reload (or another device, eventually) sees the
// same layout. A failure here never blocks or rolls back the local change.
function instanceFromMesh(mesh) {
  return {
    instanceId: mesh.userData.instanceId,
    landletId: currentLandletId,
    templateId: mesh.userData.template.templateId,
    x: mesh.position.x,
    y: mesh.position.y,
    z: mesh.position.z,
    rotationX: mesh.rotation.x,
    rotationY: mesh.rotation.y,
    rotationZ: mesh.rotation.z,
    label: mesh.userData.label ?? null,
    crop: mesh.userData.crop,
    scale: mesh.userData.scale ?? 1,
    isCommunitySign: mesh.userData.isCommunitySign ?? false,
    isCommunityCalendar: mesh.userData.isCommunityCalendar ?? false,
    signStyle: mesh.userData.signStyle ?? null, // #5026 leaf b
    // #2959: restoreSnapshot's recreate branch (undoing a Delete) rebuilds a
    // mesh from a captured snapshot with no other way to know its prior
    // groupId -- carrying it through here is what lets that recreated
    // mesh's own instanceFromMesh call (inside syncBatchCreate) ask the
    // server to restore it, instead of coming back permanently ungrouped.
    groupId: mesh.userData.groupId ?? null,
    // #3327: same Delete+Undo reasoning as groupId; the server honors it only
    // when the live group is still linked to this bundle.
    bundleId: mesh.userData.bundleId ?? null,
  };
}

// #1062 (client half) / #3101: the last server version (updatedAt) this tab
// has seen for each instance, keyed by id so it survives a mesh being rebuilt
// (crop change, undo). Sent with every save as expectedUpdatedAt; the server
// then refuses to overwrite an instance another tab or request has changed
// since, instead of silently clobbering it. A version is only ever recorded
// from a server response or a state this tab has actually applied -- adopting
// one for a state that was NOT applied would let the next save overwrite the
// newer edit it was meant to protect. An unknown id sends no precondition
// (plain last-write-wins, as before).
const instanceVersions = new Map();
function adoptVersion(instance) {
  if (instance?.instanceId && instance.updatedAt) instanceVersions.set(instance.instanceId, instance.updatedAt);
}
function instanceForSave(mesh) {
  const instance = instanceFromMesh(mesh);
  const version = instanceVersions.get(instance.instanceId);
  return version ? { ...instance, expectedUpdatedAt: version } : instance;
}

// #545: the batch siblings below already surface a sync failure loudly via
// a notice — the single-item ones (this trio) deliberately don't, since
// alerting on every routine move/rotate/place would be far too noisy (see
// their own comment). Owner-clarified UX for the gap that leaves: a single
// small icon reflecting whether the backend was reachable as of the most
// recent sync attempt (any of the six functions below), not a per-action
// alert — shown only while unreachable, explained on tap, and hidden the
// moment any subsequent sync (from any of them) succeeds again. persistLayout
// (this device's own localStorage save) already runs before any of these are
// even called, so nothing here is ever a data-loss risk — purely a "the
// server copy might be stale" signal.
let serverReachable = true;

function setServerReachable(reachable) {
  if (reachable === serverReachable) return;
  serverReachable = reachable;
  // #3889: said as a word beside the flower's head that opens to the sentence (it used to be a
  // standing red button on the world). It stays while the server is unreachable.
  if (reachable) clearSaying('connection');
  else {
    sayAtHead('connection', {
      word: 'Offline',
      title: 'No connection',
      message: "Can't reach the higglehaven server right now. Your changes are still being saved to this device and will sync automatically once the connection comes back.",
      label: "Can't reach the server. Open for details.",
    });
  }
}

// Backlog audit: the six sync* functions below all fire fire-and-forget
// (never awaited by their own callers — see spawnInstanceAt's own `if
// (sync) syncCreate(mesh)`), so several can be in flight at once, and
// nothing guarantees they RESOLVE in the order they were ISSUED —
// especially not during the exact connectivity blip this indicator exists
// to show. A request sent right as the connection drops can sit retrying
// long after a later request, sent once the connection came back, has
// already succeeded — if that straggler's failure were applied on
// arrival, it would flip the indicator back to "unreachable" even though
// a more recent attempt already proved the server responds fine again.
// Same supersede-guard idiom as sellerShowcaseLoadToken/
// catalogThumbnailPersistTokens elsewhere in this file: each attempt gets
// a monotonic id at issue time, and a result is only applied if no
// later-issued attempt's result has already landed — an out-of-order
// straggler is silently dropped instead of overwriting fresher info.
let syncAttemptSeq = 0;
let lastAppliedSyncAttempt = 0;
// #3101: reconcileOnRefocus (below) must never run over work this tab hasn't
// finished saving, so every sync* function counts itself in flight from the
// moment it issues its attempt id until it settles, and remembers whether
// any save has failed. A 404 doesn't count as a failure: it means the item
// is already gone server-side (the very thing a reconcile fixes), not that
// the builder has an edit the server never took.
let syncsInFlight = 0;
let syncFailedSinceLoad = false;
function nextSyncAttempt() {
  syncsInFlight += 1;
  return ++syncAttemptSeq;
}
// #3264: Group needs every selected item's id to exist on the server, and a
// just-placed item's save is still in flight for a moment. Resolves true as
// soon as no sync is in flight, false if that takes longer than timeoutMs.
const syncSettleWaiters = new Set();
function waitForSyncsToSettle(timeoutMs) {
  if (syncsInFlight === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const waiter = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      syncSettleWaiters.delete(waiter);
      resolve(false);
    }, timeoutMs);
    syncSettleWaiters.add(waiter);
  });
}
function syncSettled() {
  syncsInFlight -= 1;
  if (syncsInFlight === 0) {
    for (const waiter of [...syncSettleWaiters]) {
      syncSettleWaiters.delete(waiter);
      waiter();
    }
  }
}
function noteSyncFailure(err) {
  if (err?.status !== 404) syncFailedSinceLoad = true;
}
function reportSyncResult(attemptId, reachable) {
  if (attemptId < lastAppliedSyncAttempt) return;
  lastAppliedSyncAttempt = attemptId;
  setServerReachable(reachable);
}

// #3359 (part of #3249's native-dialog sweep): save-failure and
// suspended-seller notices are an in-app modal that stays until closed, not
// window.alert(). A browser that suppresses native dialogs drops alert()
// without a trace, and these are the messages that tell a builder their work
// may not have been saved or was taken off their land.
function tellBuilder(title, message) {
  return showNotice({ title, message });
}

// A fetch() call rejects with a TypeError specifically when it never
// reached a server at all (offline, DNS failure, connection refused, CORS) —
// per the Fetch spec, that's the one case this indicator should react to.
// requestJson (src/api.js) throws a plain Error for an HTTP-level failure
// (400/500/...) once a response has actually come back, which means the
// server IS reachable and just rejected the request for its own reason —
// not what this icon is about.
export function isNetworkError(err) {
  return err instanceof TypeError;
}

// #1576: the single-item syncs above deliberately stay quiet about network
// blips (the connectivity icon covers those), but a request the server
// actually answered and refused -- a concurrent edit from another tab, an
// out-of-range position, a suspended seller's product -- used to vanish into
// console.warn: the item stayed where it was dropped, saved only on this
// device, and silently reverted on a later reload (No silent loss; the
// builder has full information). Now the builder is told, in plain words,
// and the scene is put back to what the server has -- the same reshaping the
// refocus reconcile uses. A 404 stays silent (the item is already gone
// server-side, which is what a reconcile would conclude anyway).
function isServerRejection(err) {
  // A definitive "no" (400-499) -- not a 404 (already gone), 408 or 429 (the
  // request is fine, the server was just busy), nor a 5xx (a transient fault):
  // reverting the builder's edit on those would throw away a change that may
  // simply need another try.
  const status = err?.status;
  return typeof status === 'number' && status >= 400 && status < 500
    && status !== 404 && status !== 408 && status !== 429 && !isNetworkError(err);
}

async function revertSceneToServer() {
  // Only when this is the one save in flight and nothing else is being edited:
  // a snapshot of the server taken now would otherwise overwrite work that
  // has not finished saving.
  if (syncsInFlight !== 1 || sceneMutationBusy
    || translateControls.dragging || rotateControls.dragging || trimControls.dragging) return false;
  const landletId = currentLandletId;
  const editSeqAtStart = layoutEditSeq;
  let serverInstances;
  try {
    serverInstances = await fetchInstances(landletId);
  } catch (error) {
    console.warn('Could not reconcile with the server after a rejected save:', error);
    return false;
  }
  if (landletId !== currentLandletId || editSeqAtStart !== layoutEditSeq || syncsInFlight !== 1) return false;
  try {
    await applyServerInstances(serverInstances);
  } catch (error) {
    console.warn('Reconciling with the server after a rejected save failed:', error);
    return false;
  }
  return true;
}

async function handleRejectedSingleSync(err, action) {
  // A 5xx/429/408 is still worth telling the builder about, but the edit
  // stays on screen for another try.
  const answered = typeof err?.status === 'number' && err.status !== 404 && !isNetworkError(err);
  if (!answered) {
    noteSyncFailure(err);
    return;
  }
  const reverted = isServerRejection(err) && await revertSceneToServer();
  if (!reverted) noteSyncFailure(err);
  if (isSuspendedSellerSyncError(err)) {
    tellBuilder("Taken off your lándlet", "That product was taken off your lándlet because its seller is suspended. It's saved under Removed products and will return if the suspension is lifted.");
    return;
  }
  const what = action === 'delete' ? "Couldn't delete that product" : action === 'create' ? "Couldn't save that new product" : "Couldn't save that change";
  const outcome = reverted
    ? 'It has been put back the way it is saved.'
    : 'It may not survive a reload.';
  tellBuilder("Couldn't save your change", `${what} to the server. ${outcome} ${err.message || ''}`.trim());
}

async function syncCreate(mesh) {
  const attemptId = nextSyncAttempt();
  try {
    adoptVersion(await createInstanceRemote(instanceFromMesh(mesh)));
    reportSyncResult(attemptId, true);
  } catch (err) {
    console.warn('Failed to sync new instance to backend:', err);
    if (isNetworkError(err)) reportSyncResult(attemptId, false);
    await handleRejectedSingleSync(err, 'create');
  } finally {
    syncSettled();
  }
}

// #1062: two quick drags of one instance used to fire two PATCHes that could
// land out of order, so the earlier position silently overwrote the later one
// server-side. Saves for one instance now run one at a time through
// src/coalescingSaveQueue.js, which reads the mesh's state only when a save
// actually starts.
//
// #1062 (client half): update writes, single or batch, also run one at a time
// tab-wide (inOrder). Each save carries the version returned by the previous
// one, so a batch (group move, Undo/Redo) and a single drag of the same item
// racing each other would otherwise send a version the other is about to
// replace, and read as a conflict with this tab's own edit.
let updateWriteChain = Promise.resolve();
function inOrder(task) {
  const run = updateWriteChain.then(task);
  updateWriteChain = run.catch(() => {});
  return run;
}
const updateQueue = createCoalescingSaveQueue((mesh) => inOrder(() => sendInstanceUpdate(mesh)));

export function syncUpdate(mesh) {
  // Counted from queueing, not only from sending (see #3101 above).
  return updateQueue.request(mesh.userData.instanceId, mesh, () => { syncsInFlight += 1; });
}

// Never rejects: every failure is reported through the connectivity
// indicator / noteSyncFailure, same as before.
async function sendInstanceUpdate(mesh) {
  const attemptId = ++syncAttemptSeq;
  try {
    const { instanceId, ...patch } = instanceForSave(mesh);
    adoptVersion(await updateInstanceRemote(instanceId, patch));
    reportSyncResult(attemptId, true);
  } catch (err) {
    console.warn('Failed to sync instance update to backend:', err);
    if (isNetworkError(err)) reportSyncResult(attemptId, false);
    await handleRejectedSingleSync(err, 'update');
  } finally {
    syncSettled();
  }
}

async function syncDelete(instanceId) {
  const attemptId = nextSyncAttempt();
  try {
    await deleteInstanceRemote(instanceId);
    reportSyncResult(attemptId, true);
  } catch (err) {
    console.warn('Failed to sync instance delete to backend:', err);
    if (isNetworkError(err)) reportSyncResult(attemptId, false);
    await handleRejectedSingleSync(err, 'delete');
  } finally {
    syncSettled();
  }
}

// Bulk counterparts to the three above, for any action that touches many
// instances at once (paste, a multi-item group move, multi-delete,
// undo/redo restoring a snapshot). Two differences from the single-item
// versions: instances go through the server's own /instances/batch
// endpoint (chunked to its 100-per-request cap) instead of one request
// per item, and a failure here surfaces loudly via a notice instead of a
// console.warn only nobody sees. Both matter for the same reason: hundreds
// of simultaneous unbatched fire-and-forget requests is exactly the load
// pattern that let some quietly never reach the server while everything
// still looked right locally — discovered only much later, when a reload
// came back with items missing and no record of what or why.
// #3095 (found walking #3083): a seller suspended while this tab was open
// removes their products server-side, but nothing tells the tab -- the
// meshes stay on screen and the next batch save is rejected with the
// suspended-seller placement error, which used to surface as a misleading
// "couldn't save moved item(s) ... may not survive a reload". Recognise that
// rejection (and only that one) so the caller can reconcile instead.
function isSuspendedSellerSyncError(err) {
  // #1954: match on the stable code; the original server text (kept on
  // serverMessage, since message is now player copy) is the fallback for a
  // Worker that predates the code.
  return err?.status === 400 && (err.code === 'seller_suspended' || /seller is suspended/.test(err.serverMessage || err.message || ''));
}

// Drops, from the given meshes, every one the server no longer has (the
// suspended seller's products), refreshes the Removed products button, and
// returns { removed, remaining }. Triggered on failure rather than polled, to
// stay cheap on the free tier. If the server can't be reached to compare,
// nothing is removed locally (never drop a builder's unsaved work on a guess).
async function reconcileAfterSellerSuspension(meshes) {
  let serverIds;
  try {
    serverIds = new Set((await fetchInstances(currentLandletId)).map((instance) => instance.instanceId));
  } catch (err) {
    console.warn('Could not reconcile with the server after a suspended-seller rejection:', err);
    return { removed: 0, remaining: meshes };
  }
  const gone = meshes.filter((mesh) => !serverIds.has(mesh.userData.instanceId));
  const remaining = meshes.filter((mesh) => serverIds.has(mesh.userData.instanceId));
  if (gone.length > 0) {
    clearSelection();
    updateSelectionUI();
    for (const mesh of gone) deleteInstance(mesh, { sync: false });
  }
  refreshPendingRestorations();
  return { removed: gone.length, remaining };
}

// One wording for every place a Build tab tells the builder that a suspended
// seller's items left their land (failed save, batch update, tab focus, and
// the general refocus reconcile).
function suspendedSellerRemovalNotice(count) {
  return `${count} product(s) were taken off your lándlet because their seller is suspended. They're saved under Removed products and will return if the suspension is lifted.`;
}

// #3095 (second half): the tab-focus counterpart to the failed-save
// reconcile above. A Build tab that is merely left open (no save attempted)
// would otherwise keep showing a suspended seller's removed products
// indefinitely. When the tab becomes visible again, ask the server which
// placements it removed for this builder (pending-restoration records carry
// each one's original instance id) and drop exactly those meshes. Matching on
// the removed id -- not "anything the server doesn't list" -- is what keeps
// an item the builder just placed, and that hasn't reached the server yet,
// safe. Throttled (focus can fire in bursts) and failure-silent: it is a
// nicety, never a reason to interrupt the builder or touch their work.
const TAB_FOCUS_RECONCILE_MIN_INTERVAL_MS = 30000;
let lastTabFocusReconcileAt = 0;
async function reconcileOpenTabOnFocus() {
  if (currentMode !== 'build' || !currentLandletId || document.visibilityState !== 'visible') return;
  const now = Date.now();
  if (now - lastTabFocusReconcileAt < TAB_FOCUS_RECONCILE_MIN_INTERVAL_MS) return;
  lastTabFocusReconcileAt = now;
  const slots = await refreshPendingRestorations();
  if (!slots || slots.length === 0) return;
  const removedIds = new Set(slots.map((slot) => slot.removedInstanceId).filter(Boolean));
  const gone = productMeshes.filter((mesh) => removedIds.has(mesh.userData.instanceId));
  if (gone.length === 0) return;
  clearSelection();
  updateSelectionUI();
  for (const mesh of gone) deleteInstance(mesh, { sync: false });
  tellBuilder("Taken off your lándlet", suspendedSellerRemovalNotice(gone.length));
}
document.addEventListener('visibilitychange', reconcileOpenTabOnFocus);

async function syncBatchCreate(meshes) {
  if (meshes.length === 0) return;
  const attemptId = nextSyncAttempt();
  try {
    (await createInstancesRemote(meshes.map(instanceFromMesh))).forEach(adoptVersion);
    reportSyncResult(attemptId, true);
  } catch (err) {
    console.warn('Failed to sync new instances to backend:', err);
    if (isNetworkError(err)) reportSyncResult(attemptId, false);
    if (isSuspendedSellerSyncError(err)) {
      const { removed, remaining } = await reconcileAfterSellerSuspension(meshes);
      if (removed > 0) {
        tellBuilder("Taken off your lándlet", suspendedSellerRemovalNotice(removed));
        if (remaining.length > 0) await syncBatchCreate(remaining);
        return;
      }
    }
    noteSyncFailure(err);
    // #903: a chunked create can fail partway through with earlier chunks
    // already saved — err.succeededCount (set by createInstancesRemote)
    // says how many, so this doesn't claim the whole placement failed when
    // most of it actually made it to the server.
    const failedCount = meshes.length - (err.succeededCount ?? 0);
    tellBuilder("Couldn't save your products", `Couldn't save ${failedCount} placed product(s) to the server — they may not survive a reload. ${err.message || ''}`.trim());
  } finally {
    syncSettled();
  }
}

// #1062 (client half) / #3101: the server skipped these instances because
// another tab or request changed them after this tab last saw them -- their
// current stored state comes back with the report. Shows that state on the
// matching meshes (the same reshaping Undo/Redo and the refocus reconcile use)
// and only then records the new versions, so this tab's next save carries the
// version it is actually showing. gateHeld: the caller already owns the scene
// mutation gate (Undo/Redo). If the gate is busy with something else nothing
// is applied and no version is adopted, so the next save is simply refused again
// rather than overwriting the newer edit. Returns whether it was applied.
async function applyStaleInstances(staleInstances, { gateHeld = false } = {}) {
  const gate = gateHeld ? false : beginSceneMutation();
  if (!gateHeld && !gate) return false;
  try {
    const staleById = new Map(staleInstances.map((instance) => [instance.instanceId, instance]));
    await applySnapshotLocally(captureSnapshot().map((inst) => staleById.get(inst.instanceId) ?? inst));
    for (const mesh of productMeshes) {
      const instance = staleById.get(mesh.userData.instanceId);
      if (!instance) continue;
      mesh.userData.groupId = instance.groupId ?? null;
      mesh.userData.bundleId = instance.bundleId ?? null;
      adoptVersion(instance);
    }
    updateSelectionUI();
    persistLayout();
  } finally {
    if (gate) endSceneMutation();
  }
  // Undo/Redo history describes a layout the other edit has since changed:
  // replaying it would quietly overwrite that edit.
  clearUndoHistory('applyStaleInstances: the server skipped a save because the product had changed elsewhere');
  return true;
}

// #4403: puts the members of a refused bundle save back to the poses they had when the gesture began (`before` is the
// layout snapshot taken then) and saves that, whichever chunks the server had already stored. Runs inside the update
// chain, so it saves directly. False (nothing changed here) when another edit has started since, or the save of the
// old poses fails: the caller then falls back to reading the server.
async function restoreMembersToBefore(meshes, before, editSeq) {
  if (editSeq !== null && editSeq !== layoutEditSeq) return false;
  if (sceneMutationBusy || translateControls.dragging || rotateControls.dragging || trimControls.dragging) return false;
  const beforeById = new Map(before.map((instance) => [instance.instanceId, instance]));
  const members = meshes.filter((mesh) => productMeshes.includes(mesh) && beforeById.has(mesh.userData.instanceId));
  if (members.length === 0) return false;
  const moved = members.map((mesh) => ({ mesh, pose: { position: mesh.position.clone(), rotation: mesh.rotation.clone() } }));
  for (const mesh of members) {
    const old = beforeById.get(mesh.userData.instanceId);
    mesh.position.set(old.x, old.y, old.z);
    mesh.rotation.set(old.rotationX, old.rotationY, old.rotationZ);
    mesh.userData.safePosition = mesh.position.clone();
  }
  try {
    await upsertInstancesRemote(members.map(instanceForSave), { updateOnly: true, onChunkStored: (stored) => stored.forEach(adoptVersion) });
  } catch (error) {
    console.warn('Could not save the members back where they were:', error);
    // Leave the scene as the gesture left it: the caller's fallback reads the server.
    for (const { mesh, pose } of moved) {
      mesh.position.copy(pose.position);
      mesh.rotation.copy(pose.rotation);
      mesh.userData.safePosition = mesh.position.clone();
    }
    return false;
  }
  // The Undo step for the refused gesture describes a move that did not happen.
  if (undoStack.at(-1) === before) undoStack.pop();
  updateUndoRedoButtons();
  persistLayout();
  updateSelectionUI();
  return true;
}

function syncBatchUpdate(meshes, options) {
  if (meshes.length === 0) return Promise.resolve();
  syncsInFlight += 1; // counted from queueing, like syncUpdate (see inOrder)
  return inOrder(() => runBatchUpdate(meshes, options));
}

async function runBatchUpdate(meshes, { gateHeld = false, before = null, editSeq = null } = {}) {
  const attemptId = ++syncAttemptSeq;
  try {
    // #3101: updateOnly -- a mesh the server no longer has was deleted from
    // another tab/window; saving this tab's copy must not bring it back.
    const result = await upsertInstancesRemote(meshes.map(instanceForSave), {
      updateOnly: true,
      onChunkStored: (stored) => stored.forEach(adoptVersion),
    });
    reportSyncResult(attemptId, true);
    if (result.staleInstances?.length) {
      const applied = await applyStaleInstances(result.staleInstances, { gateHeld });
      const count = result.staleInstances.length;
      tellBuilder("Changed in another tab", applied
        ? `${count} product(s) you changed here had already been changed in another tab or window, so your change was not saved. They now show the latest version.`
        : `${count} product(s) you changed here had already been changed in another tab or window, so your change was not saved. Switch away from this tab and back to see the latest version.`);
    }
    const missing = new Set(result.missingInstanceIds ?? []);
    if (missing.size > 0) {
      const suspended = new Set(result.suspendedSellerInstanceIds ?? []);
      const gone = meshes.filter((mesh) => missing.has(mesh.userData.instanceId) && productMeshes.includes(mesh));
      clearSelection();
      updateSelectionUI();
      for (const mesh of gone) deleteInstance(mesh, { sync: false });
      // Undo/Redo history that mentions what was just removed would recreate
      // it; the layout it describes no longer exists.
      clearUndoHistory('a save found products the server no longer has (missingInstanceIds)');
      const sentences = [];
      if (suspended.size > 0) {
        refreshPendingRestorations();
        sentences.push(suspendedSellerRemovalNotice(suspended.size));
      }
      const elsewhere = missing.size - suspended.size;
      if (elsewhere > 0) sentences.push(`${elsewhere} product(s) you changed here had already been removed from your lándlet in another tab or window, so they were not put back.`);
      tellBuilder("Changed elsewhere", sentences.join(' '));
    }
  } catch (err) {
    console.warn('Failed to sync instance updates to backend:', err);
    if (isNetworkError(err)) reportSyncResult(attemptId, false);
    if (isSuspendedSellerSyncError(err)) {
      const { removed, remaining } = await reconcileAfterSellerSuspension(meshes);
      if (removed > 0) {
        tellBuilder("Taken off your lándlet", suspendedSellerRemovalNotice(removed));
        // The rejected batch also held items that are fine; save those now.
        if (remaining.length > 0) {
          // Already inside the update chain, so run directly (queueing behind
          // ourselves would never finish); it settles its own in-flight count.
          syncsInFlight += 1;
          await runBatchUpdate(remaining);
        }
        return;
      }
    }
    noteSyncFailure(err);
    // #3372: the client stops moves at the lándlet's top and bottom level, so
    // this means stale level data or another tab. Put the items back where
    // they are saved and say so, rather than leaving them somewhere that
    // "may not survive a reload".
    if (err.code === 'out_of_level_range' || err.code === 'outside_landlet_outline') {
      // #4403: a bundle is saved in chunks, so by now earlier chunks may already hold the new poses. All or
      // nothing: put every member back to where the gesture began and save that, so the server is never left with
      // part of the bundle moved. Only when that cannot be done (another edit has started) does it fall back to
      // reading whatever the server holds.
      const allBack = before ? await restoreMembersToBefore(meshes, before, editSeq) : false;
      const putBack = allBack || await revertSceneToServer();
      tellBuilder("Couldn't move those products", putBack
        ? `${err.message} They have been put back where they were.`
        : `${err.message} They may not stay where they are after a reload.`);
      return;
    }
    // #1380: same reasoning as syncBatchCreate's own #903 fix above —
    // err.succeededCount (set by upsertInstancesRemote) says how many of a
    // large group-move/undo-redo batch already landed before the chunk
    // that failed, so this doesn't overstate how much was actually lost.
    const failedCount = meshes.length - (err.succeededCount ?? 0);
    tellBuilder("Couldn't save your products", `Couldn't save ${failedCount} moved product(s) to the server — they may not survive a reload. ${err.message || ''}`.trim());
  } finally {
    syncSettled();
  }
}

async function syncBatchDelete(instanceIds) {
  if (instanceIds.length === 0) return;
  const attemptId = nextSyncAttempt();
  try {
    await deleteInstancesRemote(instanceIds);
    reportSyncResult(attemptId, true);
  } catch (err) {
    console.warn('Failed to sync instance deletes to backend:', err);
    if (isNetworkError(err)) reportSyncResult(attemptId, false);
    noteSyncFailure(err);
    // #1380: same reasoning as syncBatchCreate's own #903 fix above —
    // err.succeededCount (set by deleteInstancesRemote) says how many of a
    // large multi-delete/undo-redo batch already landed before the chunk
    // that failed, so this doesn't overstate how much was actually lost.
    const failedCount = instanceIds.length - (err.succeededCount ?? 0);
    tellBuilder("Couldn't save the deletion", `Couldn't save the deletion of ${failedCount} product(s) to the server — they may reappear on reload. ${err.message || ''}`.trim());
  } finally {
    syncSettled();
  }
}

// Places a fresh instance at an exact spot — the world position the
// builder just tapped (see handlePlacementClick) — rather than a random
// offset near the center that then has to be dragged into place.
let instanceCounter = 0;
// sync: false lets a caller placing many instances at once (see
// placeClipboardItems) skip the per-item network request here and batch
// them all into one call itself instead — see syncBatchCreate's doc
// comment for why that distinction matters. clamp: false likewise lets a
// caller placing a whole *group* at once (also placeClipboardItems) skip
// this per-item clamp and apply one shared offset across the group after
// every mesh exists instead — see that call site's own comment for why an
// independent per-item clamp here would squish the group's shape.
async function spawnInstanceAt(template, x, y, z, overrides = {}, { sync = true, clamp = true } = {}) {
  instanceCounter += 1;
  const instance = {
    instanceId: `${template.templateId}-${Date.now()}-${instanceCounter}`,
    templateId: template.templateId,
    x,
    y,
    z,
    ...placementRotation(template, overrides), // #5027: a fresh catalog placement stands as its seller set; a copy keeps its own
    crop: overrides.crop,
    scale: overrides.scale ?? 1,
  };
  const mesh = await addInstanceToScene(instance);
  if (!mesh) return null;
  if (clamp) {
    const clamped = clampToLandlet(mesh, mesh.position.x, mesh.position.y, mesh.position.z);
    mesh.position.set(clamped.x, clamped.y, clamped.z);
  }
  mesh.userData.safePosition = mesh.position.clone();
  persistLayout();
  if (sync) syncCreate(mesh);
  return mesh;
}

// disposeMaterialTextures/disposeObject now live in src/world/models.js
// (#2553).

// sync: false is the multi-item counterpart to spawnInstanceAt's own —
// used wherever several instances are deleted in one action (multi-delete,
// undo/redo) so the caller can batch the network side into one request.
// #3427: "Moving, looking and drawing never wait on loading." Rebuilding or
// removing hundreds of items (undoing the delete of an 829-brick wall) used to
// run as one task that held the screen. Building goes through worldWorkQueue
// (see applySnapshotLocally); releasing what left the scene is the least urgent
// world work, so it runs after anything still being built, a few ms per frame.
const BUILD_QUEUE_PRIORITY = 0;
// Test hook: how the queue paced the work (ticks, units run, longest tick).
window.__worldWorkQueueStats = () => worldWorkQueue.stats();
const DISPOSE_QUEUE_PRIORITY = 1e9;

// persist: false for a caller deleting many meshes in a loop, which then calls
// persistLayout() once itself -- writing the whole layout once per deleted item
// is quadratic in the number of items.
function deleteInstance(mesh, { sync = true, persist = true } = {}) {
  const index = productMeshes.indexOf(mesh);
  if (index === -1) return;
  const instanceId = mesh.userData.instanceId;
  productMeshes.splice(index, 1);
  buildBatching.releaseNow(mesh); // #3929: its instance stops drawing it at once, not at the next tick
  instanceVersions.delete(instanceId); // #1062: a removed instance has no version to protect
  // #1950: unlike selectionOutlines (cleared by the caller via
  // clearSelection() before every delete path), the low-stock highlight
  // isn't selection-coupled, so this one true removal choke point is where
  // it needs to go -- otherwise a highlighted item's BoxHelper/fill mesh
  // would keep floating in the scene, pointing at nothing, after the item
  // itself is gone.
  removeLowStockHighlight(mesh);
  landletElevationGroup.remove(mesh);
  worldWorkQueue.enqueue(() => disposeObject(mesh), { priority: DISPOSE_QUEUE_PRIORITY });
  if (persist) persistLayout();
  if (sync) syncDelete(instanceId);
}

// No longer defaults to an idle "Tap a product to inspect it" hint — that
// was permanent on-screen real estate spent stating the obvious. The pill
// itself is still exactly as useful for everything it was already showing
// (a selected item's name, Measure's readouts, Copy/Save bundle
// confirmations, ...) — it just now hides completely (native `hidden`,
// which `#product-info`'s own CSS never overrides) rather than falling
// back to a permanent placeholder when there's nothing to say.
export function setProductInfo(text) {
  productInfoEl.textContent = text;
  productInfoEl.hidden = !text;
}
productInfoEl.hidden = true;

// #3264: where Group/Ungroup report a refusal. Its own line inside the
// toolbar, not #product-info: updateSelectionUI() (run in each handler's
// finally) rewrites #product-info with the selection summary in the same
// tick, which used to erase the error before anyone could read it. Cleared
// by the next Group/Ungroup tap, when the selection empties, or when the
// person dismisses it.
// #3303/#3348 (owner decision: any text a user can read, they can copy, by
// selecting it with the platform's own selection; no Copy button): a refusal
// stays until dismissed (it used to vanish after 8 seconds, too soon to long-
// press it on a phone) and the text is selectable.
const selectionActionStatusEl = document.getElementById('selection-action-status');
const selectionActionStatusTextEl = document.getElementById('selection-action-status-text');
const selectionActionStatusDismissBtn = document.getElementById('selection-action-status-dismiss');
const GROUP_SAVE_WAIT_MS = 10000;
const RESTORE_SAVE_WAIT_MS = 60000; // #5707: how long an Undo/Redo that re-creates products waits for earlier saves before sending its own
// #3302 -- added so a feedback report sent from Build carries the last
// refusal/result text the person saw (the owner's Group refusal was gone
// before it could be reported); the ring-buffer sampler reads it.
let lastSelectionActionStatusText = '';
function showSelectionActionStatus(text) {
  if (text) lastSelectionActionStatusText = text;
  selectionActionStatusTextEl.textContent = text;
  selectionActionStatusEl.hidden = !text;
  if (text) recordVisibleMessage(text); // #3303: so a bug report carries it
}
selectionActionStatusDismissBtn.addEventListener('click', () => showSelectionActionStatus(''));


const modeControlsEl = document.getElementById('gizmo-mode-controls');
const modeTrimBtn = document.getElementById('mode-trim');
const trimLengthControlEl = document.getElementById('trim-length-control');
const trimAxisFieldEls = [...document.querySelectorAll('.trim-axis-field')];
// The active axis field's own input, or null when none is active — used
// wherever code needs to read/write "the field for whichever axis is
// currently being cropped" without re-querying the DOM each time.
function trimInputEl(axis) {
  return trimAxisFieldEls.find((field) => field.dataset.trimAxis === axis)?.querySelector('.trim-length-input') ?? null;
}
const snapToggleBtn = document.getElementById('toggle-snap');
const copyBtn = document.getElementById('copy-item');
// Community sign/Calendar/Backup chain buttons belong to #2560's own
// src/build/metadataModals.js -- updateSelectionUI below needs to reflect
// their enabled/active state
// off the current selection the same way it does for this module's own
// gizmo buttons, so these are the same element re-queried locally rather
// than threaded through as an export, same precedent as #2550's
// accountMenuToggle fallback and this module's own addItemBtn import.
const communitySignBtn = document.getElementById('toggle-community-sign');
const itemCardNotesBtn = document.getElementById('item-card-notes-btn');
const itemCardSignFaceBtn = document.getElementById('item-card-sign-face-btn');
const itemCardSignSizeBtn = document.getElementById('item-card-sign-size-btn');
const itemCardSignLetteringBtn = document.getElementById('item-card-sign-lettering-btn');
const itemCardSignColourBtn = document.getElementById('item-card-sign-colour-btn');
const communityCalendarBtn = document.getElementById('toggle-community-calendar');
const backupChainBtn = document.getElementById('toggle-backup-chain');
// #2764
const groupBtn = document.getElementById('group-item');
const ungroupBtn = document.getElementById('ungroup-item');
// #3328: Edit opens the selected bundle so its members can be picked one at
// a time; the same button reads Done while open.
const editBundleBtn = document.getElementById('edit-bundle-item');
const editBundleReasonEl = document.getElementById('edit-bundle-reason');

const deleteBtn = document.getElementById('delete-item');
const multiSelectBtn = document.getElementById('toggle-multiselect');
const measureBtn = document.getElementById('toggle-measure');
const pasteBtn = document.getElementById('paste-btn');
const undoBtn = document.getElementById('undo-btn');
const redoBtn = document.getElementById('redo-btn');

// Vertical construction (issue #169) — Build-mode controls for digging
// down/building up a level and navigating between whichever ones already
// exist on this lándlet. See LANDLET_HEIGHT_M's own block comment above for
// currentLevelIndex/currentLandletLevels/levelFloorZ/levelCapConsumedM2.
const levelLabelEl = document.getElementById('level-label');
const levelDownBtn = document.getElementById('level-down-btn');
const levelUpBtn = document.getElementById('level-up-btn');
const levelNavEl = document.getElementById('level-nav');
const levelBuildBtn = document.getElementById('level-build-btn');
const levelDigBtn = document.getElementById('level-dig-btn');
const levelRemoveBtn = document.getElementById('level-remove-btn');
const levelStatusEl = document.getElementById('level-status');

// #3690: these controls used to sit behind a small "Ground" pill that expanded a
// dropdown (#1153). The pill is gone; the Levels petal's leaf (src/build/budPetals.js)
// lends the same elements, so every handler below is unchanged.

function setLevelStatus(message, { isError = false } = {}) {
  levelStatusEl.textContent = message ?? '';
  levelStatusEl.classList.toggle('error', isError);
}

// How far the camera/orbit target have already been shifted for whichever
// level was last rendered — renderLevelControls applies only the
// *additional* delta each time, on top of the camera position/orbit
// target's own value (itself free to have moved via ordinary
// pinch/drag/scroll since), rather than resetting either outright and
// discarding wherever the builder was actually looking.
let lastAppliedLevelFloorZ = 0;

// Shared across addLevel (Build level above / Dig level below) and the
// Remove handler below — all three mutate currentLevelIndex/
// currentLandletLevels from an async server round-trip, and each handler
// used to disable only its own button while in flight, leaving the other
// two clickable. Two concurrent requests (e.g. Build then Dig before the
// first resolves) could each independently set currentLevelIndex from
// their own response, with whichever resolves second winning regardless
// of click order — UI-state confusion, not data corruption (the server's
// own depth/footprint/extent-consistency checks still protect that). Same
// single-flag-across-multiple-triggers idiom as undoRedoBusy below.
let levelActionBusy = false;

// #4331: how many m² are left under the builder's lándlet cap for a new level to take, or null when it is not
// known (the read failed): then the buttons stay as they were and the server stays the only judge. The server's
// check is still the authority (a level is refused there too); this only keeps a person from being offered a
// button that can only refuse, and says why in the same numbers the My lándlets leaf uses.
let levelCapRoomValueM2 = null;
let levelCapShownRoomM2 = 0; // what the sentence says is left (without the server's rounding slack)
let levelCapFetchedAt = 0;
let levelCapNoteShown = false;
async function refreshLevelCapRoom() {
  levelCapFetchedAt = performance.now();
  try {
    const me = await fetchMyBuilder();
    levelCapRoomValueM2 = me && me.landCapM2 != null ? landCapRoomM2(me.ownedAreaM2 ?? 0, me.landCapM2) : null;
    if (levelCapRoomValueM2 !== null) levelCapShownRoomM2 = landCapShownRoomM2(me.ownedAreaM2 ?? 0, me.landCapM2);
  } catch {
    levelCapRoomValueM2 = null;
  }
  renderLevelCapAvailability();
}
function levelFitsRoom(costM2) {
  return levelCapRoomValueM2 === null || costM2 <= levelCapRoomValueM2;
}
function levelCapSentence(costM2) {
  return `A new level takes ${formatArea(costM2, 0)} and you have ${formatArea(levelCapShownRoomM2, 0)} left. The cap grows as your products earn higgles.`;
}
function levelCapCosts() {
  const { top, bottom } = levelExtent();
  return { up: levelCapConsumedM2(currentLandletAreaM2, top + 1), down: levelCapConsumedM2(currentLandletAreaM2, bottom - 1) };
}
// Draws Build above / Dig below as unavailable, with the reason beside them, while the new level would not fit.
function renderLevelCapAvailability() {
  const { up, down } = levelCapCosts();
  const upFits = levelFitsRoom(up);
  const downFits = levelFitsRoom(down);
  if (!levelActionBusy) {
    levelBuildBtn.disabled = !upFits;
    levelDigBtn.disabled = !downFits;
  }
  if (!upFits || !downFits) {
    // Only ever replaces nothing or its own earlier note, never a result the person has not read yet.
    if (!levelStatusEl.textContent || levelCapNoteShown) {
      setLevelStatus(levelCapSentence(Math.min(up, down)));
      levelCapNoteShown = true;
    }
  } else if (levelCapNoteShown) {
    setLevelStatus('');
    levelCapNoteShown = false;
  }
}

// Re-renders the nav/build/dig/remove controls from currentLevelIndex +
// currentLandletLevels, and moves the ground mesh to visually sit at
// whichever level's own floor is now being viewed — a plain vertical
// translation of the already-curved geometry (see curveGroundGeometry's own
// comment on why a rigid shift like this doesn't need to redo that curving
// work: at most a few dozen meters even after digging/building several
// levels, against Earth's ~6.371 million meter radius, the same
// "genuinely tiny at this scale" trade-off #135/#136 already accepted).
// levelBuildBtn/levelDigBtn always preview the cost of extending the
// lándlet's *true* top/bottom by one — not whichever level currentLevelIndex
// happens to be viewing — since that's what POSTing 'up'/'down' actually
// does server-side regardless of where the builder is currently looking.
export function renderLevelControls() {
  const { top, bottom } = levelExtent();
  currentLevelIndex = THREE.MathUtils.clamp(currentLevelIndex, bottom, top);
  levelLabelEl.textContent = levelLabel(currentLevelIndex);
  levelDownBtn.disabled = currentLevelIndex <= bottom;
  levelUpBtn.disabled = currentLevelIndex >= top;
  // #4275: with only the Ground level both arrows can only refuse, so they are not drawn at all.
  levelNavEl.hidden = top === bottom;
  const upCostM2 = levelCapConsumedM2(currentLandletAreaM2, top + 1);
  const downCostM2 = levelCapConsumedM2(currentLandletAreaM2, bottom - 1);
  levelBuildBtn.textContent = `Build level above (${formatArea(upCostM2)})`;
  levelDigBtn.textContent = `Dig level below (${formatArea(downCostM2)})`;
  // #4331: ask how much room the cap leaves (at most every ten seconds), and draw the buttons by it.
  renderLevelCapAvailability();
  if (performance.now() - levelCapFetchedAt > 10000) refreshLevelCapRoom();
  // Only the outermost existing level (in whichever direction it's on) can
  // actually be removed (worker/index.js's own 409 otherwise) — ground
  // (index 0) is never a real row and can never be removed at all.
  levelRemoveBtn.hidden = currentLevelIndex === 0;
  const floorZ = levelFloorZ(currentLevelIndex);
  landlet.position.z = floorZ;
  const cameraDeltaZ = floorZ - lastAppliedLevelFloorZ;
  if (cameraDeltaZ !== 0) {
    camera.position.z += cameraDeltaZ;
    controls.target.z += cameraDeltaZ;
    controls.update();
  }
  lastAppliedLevelFloorZ = floorZ;
}

function navigateToLevel(levelIndex) {
  const { top, bottom } = levelExtent();
  currentLevelIndex = THREE.MathUtils.clamp(levelIndex, bottom, top);
  setLevelStatus('');
  renderLevelControls();
}
levelDownBtn.addEventListener('click', () => navigateToLevel(currentLevelIndex - 1));
levelUpBtn.addEventListener('click', () => navigateToLevel(currentLevelIndex + 1));

function setLevelButtonsDisabled(disabled) {
  const { up, down } = levelCapCosts(); // #4331: a button that cannot fit under the cap stays unavailable after an action
  levelBuildBtn.disabled = disabled || !levelFitsRoom(up);
  levelDigBtn.disabled = disabled || !levelFitsRoom(down);
  levelRemoveBtn.disabled = disabled;
  // #1077: Up/Down were never part of this gate, so navigating to a
  // different level while a Build/Dig/Remove was still in flight let that
  // action's own completion handler (currentLevelIndex = ...;
  // renderLevelControls()) unconditionally snap the camera back to the
  // level it just created/removed, discarding the manual navigation with
  // no warning.
  levelUpBtn.disabled = disabled;
  levelDownBtn.disabled = disabled;
}

async function addLevel(direction, failureMessage) {
  if (levelActionBusy) return;
  levelActionBusy = true;
  setLevelButtonsDisabled(true);
  try {
    // #4331: ask the cap again at the tap (it may have moved since the leaf opened) and say so without sending a
    // request that can only be refused.
    await refreshLevelCapRoom();
    const cost = levelCapCosts()[direction === 'up' ? 'up' : 'down'];
    if (!levelFitsRoom(cost)) {
      setLevelStatus(levelCapSentence(cost), { isError: true });
      levelCapNoteShown = false;
      return;
    }
    const level = await addLandletLevel(currentLandletId, direction);
    levelCapFetchedAt = 0; // the new level takes room: read the cap again
    currentLandletLevels.push(level);
    currentLevelIndex = level.levelIndex;
    setLevelStatus('');
    renderLevelControls();
  } catch (err) {
    // A 409 here (the two hard limits — depth/10m² footprint — worker/
    // index.js's handleLandletLevels enforces) is expected, normal input
    // rejection, not a bug: surfaced inline exactly as the server phrased
    // it, same as every other builder-facing action's error handling here.
    setLevelStatus(err.message || failureMessage, { isError: true });
  } finally {
    levelActionBusy = false;
    setLevelButtonsDisabled(false);
  }
}
document.addEventListener('hh-levels-leaf-opened', () => { refreshLevelCapRoom(); });
levelBuildBtn.addEventListener('click', () => addLevel('up', 'Couldn\'t build a new level.'));
levelDigBtn.addEventListener('click', () => addLevel('down', 'Couldn\'t dig a new level.'));

levelRemoveBtn.addEventListener('click', async () => {
  if (levelActionBusy) return;
  // #1077: this handler prunes swept instances out of productMeshes
  // (below, #901) after a real await, the same "mutates the shared array
  // across an await" shape #402/PR #413's shared gate exists to serialize
  // against Undo/Redo/Place/Paste/Trim-commit — missed here since the
  // pruning loop was added after that gate already existed on the other
  // paths. Without it, an Undo clicked while the delete request is still
  // in flight races restoreSnapshot() against this loop, both splicing
  // productMeshes, reproducing #402's orphaned-mesh failure.
  if (!beginSceneMutation()) return;
  levelActionBusy = true;
  setLevelButtonsDisabled(true);
  try {
    const { sweptInstanceIds, savedSignPostCount, savedCalendarEventCount } = await deleteLandletLevel(currentLandletId, currentLevelIndex);
    levelCapFetchedAt = 0; // #4331: a removed level gives its room back: read the cap again
    // #901: the server already deleted these instances (archiving them into
    // a saved layout first) — without pruning them here too, their meshes
    // stay selectable/draggable in the scene and can later get swept into
    // an undo snapshot or group move, failing an otherwise-unrelated sync.
    // #1078: a swept mesh may still be the one attached to the Move/Rotate/
    // Trim gizmo — drop it from selectedMeshes (mirroring restoreSnapshot's
    // own handling) and refresh the selection UI so the gizmo detaches
    // before the mesh leaves the scene graph, instead of being left
    // attached to an object TransformControls no longer considers valid.
    let selectionChanged = false;
    for (const instanceId of sweptInstanceIds || []) {
      const mesh = productMeshes.find((m) => m.userData.instanceId === instanceId);
      if (!mesh) continue;
      if (selectedMeshes.has(mesh)) {
        removeSelectionOutline(mesh);
        selectedMeshes.delete(mesh);
        selectionChanged = true;
      }
      deleteInstance(mesh, { sync: false, persist: false });
    }
    persistLayout();
    if (selectionChanged) updateSelectionUI();
    currentLandletLevels = currentLandletLevels.filter((level) => level.levelIndex !== currentLevelIndex);
    currentLevelIndex += currentLevelIndex > 0 ? -1 : 1;
    // #3099: the server archives whatever was on the level into a saved
    // layout before deleting it, but nothing on screen said so -- the items
    // just vanished. Say what happened and where they went.
    // #1756: signs and calendars keep their posts/events in the saved layout
    // too, and pasting it back restores them -- say so, since that is the
    // part a builder would otherwise assume was lost.
    const sweptCount = (sweptInstanceIds || []).length;
    const keptContentNote = savedSignPostCount + savedCalendarEventCount > 0
      ? ` Their ${[
        savedSignPostCount > 0 ? `${savedSignPostCount} sign post${savedSignPostCount === 1 ? '' : 's'}` : '',
        savedCalendarEventCount > 0 ? `${savedCalendarEventCount} calendar event${savedCalendarEventCount === 1 ? '' : 's'}` : '',
      ].filter(Boolean).join(' and ')} come back with them.`
      : '';
    setLevelStatus(sweptCount > 0
      ? `${sweptCount} product${sweptCount === 1 ? '' : 's'} on that level ${sweptCount === 1 ? 'was' : 'were'} taken off your lándlet. ${sweptCount === 1 ? 'It is' : 'They are'} saved in Saved layouts (Settings) if you want ${sweptCount === 1 ? 'it' : 'them'} back.${keptContentNote}`
      : '');
    renderLevelControls();
  } catch (err) {
    setLevelStatus(err.message || 'Couldn\'t remove this level.', { isError: true });
  } finally {
    levelActionBusy = false;
    setLevelButtonsDisabled(false);
    endSceneMutation();
  }
});

// Snapshot-based rather than per-action command objects: a "snapshot" is
// just the same plain instance-shape persistLayout()/instanceFromMesh()
// already produce, so undo/redo is "swap the whole layout for an earlier
// one" instead of needing a separate inverse operation authored for each
// of place/delete/move/rotate/paste. Simpler to get right, and this app's
// instance counts are small enough that diffing/rebuilding the scene on
// every undo is cheap.
const undoStack = [];
const redoStack = [];
const UNDO_HISTORY_LIMIT = 50;
// #5594: Undo and Redo taps waiting their turn, and whether one of ours holds the scene (see runHistoryQueue).
const historyQueue = [];
let historyRunning = false;
// #5594: where the history was cleared, or a step was not pushed, so a report names the step that went missing (see undoHistoryLog.js).
const undoHistoryLog = createUndoHistoryLog();
function clearUndoHistory(reason) {
  undoHistoryLog.note('cleared', reason, { undo: undoStack.length, redo: redoStack.length }, performance.now());
  console.debug('Build undo history cleared:', reason, 'steps:', undoStack.length, 'redo:', redoStack.length);
  undoStack.length = 0;
  redoStack.length = 0;
}
function noteUndoStepSkipped(reason) {
  undoHistoryLog.note('skipped', reason, { undo: undoStack.length, redo: redoStack.length }, performance.now());
  console.debug('Build undo step not recorded:', reason);
}

function captureSnapshot() {
  return productMeshes.map((mesh) => instanceFromMesh(mesh));
}

// Set for the duration of any action with a real await gap that mutates
// productMeshes in place — restoreSnapshot's own mesh rebuilding plus batch
// create/update/delete calls, a trim commit's model reload, Paste, and
// tap-to-place. Originally scoped to just Undo/Redo (hence the name), but
// #402 found that restoreSnapshot racing any of Delete/Trim/Place/Paste —
// not just another Undo/Redo click — could orphan a mesh from
// productMeshes the same way #398's narrower Trim-vs-Delete fix did: any
// of those can start their own async mutation while restoreSnapshot (or
// another one of them) is still mid-flight, interleaving writes to the
// same shared productMeshes/selectedMeshes/undoStack/redoStack and firing
// overlapping batch requests, potentially for the same instance IDs.
// beginSceneMutation()/endSceneMutation() below are the shared gate every
// such entry point now goes through instead of touching this flag
// directly — see their own comment.
let sceneMutationBusy = false;
// #3101: bumped by pushUndoSnapshot, i.e. by every local edit to the layout.
// reconcileOnRefocus compares it before and after its fetch to tell whether
// the builder did anything while the request was out.
let layoutEditSeq = 0;

// Claims the mutation gate for an action with an async body that mutates
// productMeshes (a real await, not just a synchronous splice) — returns
// false without side effects if another such action is already in
// flight, so the caller can bail out exactly like Undo/Redo already did.
// Callers must release the gate via endSceneMutation() in a `finally`.
function beginSceneMutation() {
  if (sceneMutationBusy) return false;
  sceneMutationBusy = true;
  updateUndoRedoButtons();
  return true;
}

function endSceneMutation() {
  sceneMutationBusy = false;
  updateUndoRedoButtons();
}

function updateUndoRedoButtons() {
  // #5594: while an Undo or Redo of ours holds the scene both stay lit (a tap then joins the queue, see queueHistoryStep); any
  // other edit holding it greys them, as before. What is left counts the taps already waiting.
  const blocked = sceneMutationBusy && !historyRunning;
  const left = projectedHistory(historyQueue, undoStack.length, redoStack.length);
  undoBtn.disabled = blocked || left.undo === 0;
  redoBtn.disabled = blocked || left.redo === 0;
  // #4411: both stay drawn (greyed when there is nothing to do), as a standing row in Build.
}

// Called right *before* any action that mutates the placed layout (place,
// delete, and the start of a move/rotate drag) — capturing the state as it
// was going into that action, so undoing it restores exactly that.
function pushUndoSnapshot() {
  layoutEditSeq += 1; // #3101: see reconcileOnRefocus -- any local edit invalidates an in-progress reconcile
  undoStack.push(captureSnapshot());
  if (undoStack.length > UNDO_HISTORY_LIMIT) undoStack.shift();
  redoStack.length = 0; // a new action invalidates whatever redo history existed
  updateUndoRedoButtons();
}

// Reconciles the live scene to match a target snapshot: removes whatever's
// no longer in it, repositions/re-syncs whatever's still there, and
// re-creates whatever's missing (e.g. undoing a delete). A mesh surviving
// the jump is the *same* mesh object (only its position/rotation change),
// so it stays selected across the jump — only meshes actually removed here
// (e.g. undoing a Place, or redoing a Delete) drop out of the selection.
// Undoing a move/rotate is the common case and never touches this loop at
// all: nothing was added or removed, so nothing here needs to change.
async function restoreSnapshot(snapshot) {
  const { deletedIds, changedMeshes, createdMeshes } = await applySnapshotLocally(snapshot);
  updateSelectionUI();
  persistLayout();
  // #5707: the scene has changed at once; only the requests queue. An Undo straight after a large Delete re-creates products with the same ids
  // while the removals are still going out a hundred to a request, and a creation that overtook its own removal would be refused as already
  // existing, then the removal would land: products gone from the server but standing in the scene, lost on the next reload. So the creations
  // wait for the saves already in flight (the same wait Bundle uses). If they take too long the creations go anyway, as they always did.
  if (createdMeshes.length > 0) await waitForSyncsToSettle(RESTORE_SAVE_WAIT_MS);
  // A jump that touches many instances at once (e.g. undoing a big paste)
  // is exactly the case syncBatchCreate/Update/Delete exist for — see their
  // doc comment. The three don't overlap (disjoint instance IDs), so
  // there's no ordering to get wrong running them together.
  await Promise.all([
    syncBatchDelete(deletedIds),
    // #5594: only what the jump changed. Every product on the lándlet used to be sent, a hundred to a request, with Undo and
    // Redo greyed until the last request returned: seconds on a large lándlet, where a second tap on Undo did nothing.
    syncBatchUpdate(changedMeshes, { gateHeld: true }),
    syncBatchCreate(createdMeshes),
  ]);
}

// The local half of restoreSnapshot: reshapes the live scene to match
// `snapshot` and reports which meshes were removed/updated/created, without
// touching the server. #3101's reconcileOnRefocus reuses it with the server's
// own instance list as the target, where syncing the result straight back
// would be pointless.
async function applySnapshotLocally(snapshot) {
  const targetIds = new Set(snapshot.map((inst) => inst.instanceId));
  const deletedIds = [];
  for (const mesh of [...productMeshes]) {
    if (!targetIds.has(mesh.userData.instanceId)) {
      if (selectedMeshes.has(mesh)) {
        removeSelectionOutline(mesh);
        selectedMeshes.delete(mesh);
      }
      deletedIds.push(mesh.userData.instanceId);
      deleteInstance(mesh, { sync: false, persist: false });
    }
  }
  if (deletedIds.length > 0) persistLayout();
  const currentById = new Map(productMeshes.map((mesh) => [mesh.userData.instanceId, mesh]));
  const updatedMeshes = [];
  const changedMeshes = []; // #5594: the updated ones whose state the snapshot really changes (see snapshotDiff.js)
  const createdMeshes = [];
  const pendingCreates = [];
  for (const inst of snapshot) {
    let mesh = currentById.get(inst.instanceId);
    if (mesh) {
      const differs = instanceDiffersFromSnapshot(instanceFromMesh(mesh), inst);
      mesh.position.set(inst.x, inst.y, inst.z);
      mesh.rotation.set(inst.rotationX, inst.rotationY, inst.rotationZ);
      mesh = await replaceMeshWithCrop(mesh, inst.crop);
      // A null here means `mesh` was deleted by some other in-flight
      // action (e.g. a concurrent Delete) while this crop's model was
      // still loading — nothing left to restore state onto for this
      // instance, so skip it rather than crash on the null below.
      if (!mesh) continue;
      // replaceMeshWithCrop only reconciles crop — a Resize scale change
      // (with no crop change alongside it, the common case for an undo/redo
      // jump across just a resize) would otherwise never get restored on a
      // *reused* mesh, since the rebuild path above only triggers on an
      // actual crop difference and carries the mesh's own (stale) scale
      // forward when it does. Position (already restored above) was
      // captured at whatever scale was in effect at snapshot time, so it
      // doesn't need re-deriving here — only the scale itself does.
      mesh.scale.setScalar(inst.scale ?? 1);
      mesh.userData.scale = inst.scale ?? 1;
      // Same reasoning as scale above: replaceMeshWithCrop only reconciles
      // crop, so it carries the mesh's own (pre-restore) flag values
      // forward rather than the snapshot's — a reused mesh needs these
      // explicitly re-applied too, or an undo/redo jump across a
      // Community sign/Calendar flag change leaves the flag untouched.
      mesh.userData.isCommunitySign = inst.isCommunitySign ?? false;
      mesh.userData.isCommunityCalendar = inst.isCommunityCalendar ?? false;
      mesh.userData.signStyle = inst.signStyle ?? null; // #5026 leaf b
      syncBuildSignSurface(mesh); // #5026 leaf c: an undo across a sign flag adds or removes the writing
      mesh.userData.safePosition = mesh.position.clone();
      updatedMeshes.push(mesh);
      if (differs) changedMeshes.push(mesh);
    } else {
      // #3427: built through the queue, a few ms per frame, so undoing the
      // delete of hundreds of items no longer holds the screen in one task.
      // All units are queued before any is awaited, so they run back to back
      // in snapshot order (productMeshes keeps that order) and the budget, not
      // a frame per await, is the only pacing.
      pendingCreates.push(worldWorkQueue.run(() => addInstanceToScene(inst), { priority: BUILD_QUEUE_PRIORITY }));
    }
  }
  for (const newMesh of await Promise.all(pendingCreates)) {
    if (newMesh) createdMeshes.push(newMesh);
  }
  return { deletedIds, updatedMeshes, changedMeshes, createdMeshes };
}

// #5594: Undo and Redo taps are taken in turn and never dropped. A tap that arrives while an earlier one is still being saved
// (the scene gate is held for the length of that save) joins historyQueue; when the save returns, every tap that arrived
// meanwhile is folded into one jump (historySteps.js) and the scene is restored and saved once. The save still finishes before
// the next jump starts, so removals, creations and updates reach the server in the order they happened.
async function runHistoryQueue() {
  historyRunning = true;
  if (!beginSceneMutation()) {
    // Another edit holds the scene (a paste, a trim, a placement): the tap does nothing, as it always did.
    historyRunning = false;
    historyQueue.length = 0;
    updateUndoRedoButtons();
    return;
  }
  let lastKind = null;
  try {
    while (historyQueue.length > 0) {
      const { target, lastKind: kind } = foldHistorySteps(historyQueue, undoStack, redoStack, captureSnapshot());
      if (!target) break;
      updateUndoRedoButtons();
      await restoreSnapshot(target);
      lastKind = kind;
    }
  } finally {
    historyRunning = false;
    historyQueue.length = 0;
    endSceneMutation();
  }
  if (lastKind) announceBuild(lastKind === 'undo' ? 'Undone.' : 'Redone.'); // #4574: the live region was left on the last nudge sentence
}

function queueHistoryStep(kind) {
  const left = projectedHistory(historyQueue, undoStack.length, redoStack.length);
  if ((kind === 'undo' ? left.undo : left.redo) === 0) return;
  if (sceneMutationBusy && !historyRunning) return;
  historyQueue.push(kind);
  updateUndoRedoButtons();
  if (!historyRunning) runHistoryQueue();
}
const undo = () => queueHistoryStep('undo');
const redo = () => queueHistoryStep('redo');

undoBtn.addEventListener('click', undo);
redoBtn.addEventListener('click', redo);

// #3101 (found walking #3083): two Build tabs open on one landlet drift
// apart. A tab never learns another tab deleted an item, and its next
// Undo/Redo re-saves every mesh in the snapshot through PUT
// /api/instances/batch, which creates any stored id that is missing --
// quietly recreating the item the other tab deleted. (A single-item move
// uses PATCH, a 404 on a deleted item, so it can't; Undo/Redo and group
// moves are the real paths.) Fix: when the tab becomes visible again and
// nothing local is unsaved or in flight, refetch the landlet's instances
// and bring the scene in line with them. Triggered by the tab coming back,
// not polled, to stay cheap on the free tier. Standing decisions: *No
// silent loss* (an edit or deletion the builder made elsewhere is no longer
// undone behind their back) and *Prefer an invisible fix over a new
// user-facing step* (the scene just ends up correct, nothing new to click).
const RECONCILE_MIN_INTERVAL_MS = 1000; // visibilitychange and focus fire together on a real tab switch
let buildSceneReady = false;
let reconcileRunning = false;
let lastReconcileAt = 0;

// main.js calls this once Build mode's initial instances have all loaded; a
// focus event during bootstrap would otherwise reconcile an empty scene and
// race the initial load into duplicates.
// #4003: Build's arrival fog and dissolves go with the scene (mode switch away from Build).
export function disposeBuildArrival() {
  buildArrival.dispose();
}

export function markBuildSceneReady() {
  buildSceneReady = true;
  // #4003: the first batch is in. Items added while it loaded waited undrawn for a pass (holdNew); this
  // pass, before the next frame, judges all of them against the entering budget.
  buildLod.reset(); // #4208: a first load: no set job has looked at anything yet, so nothing is judged alone
  buildLod.update(performance.now(), true);
  buildFirstLoad = false;
  restoreGhostsSwitch(); // #4201
}

// Never reconcile over work this tab hasn't finished saving: an action in
// flight, a drag in progress, a save still out, or any save that failed (the
// builder was already told it "may not survive a reload"; silently reverting
// it to the server's copy would be worse). A failed save stays blocking until
// the tab is reloaded.
function canReconcileNow() {
  return buildSceneReady
    && currentMode === 'build' && !!currentLandletId
    && !sceneMutationBusy
    && syncsInFlight === 0
    && !syncFailedSinceLoad
    && !translateControls.dragging && !rotateControls.dragging && !trimControls.dragging;
}

const RECONCILE_EPSILON = 1e-3;
function meshDiffersFromInstance(mesh, inst) {
  const near = (a, b) => Math.abs(a - b) <= RECONCILE_EPSILON;
  return !near(mesh.position.x, inst.x) || !near(mesh.position.y, inst.y) || !near(mesh.position.z, inst.z)
    || !near(mesh.rotation.x, inst.rotationX ?? 0) || !near(mesh.rotation.y, inst.rotationY ?? 0) || !near(mesh.rotation.z, inst.rotationZ ?? 0)
    || !near(mesh.userData.scale ?? 1, inst.scale ?? 1)
    || (mesh.userData.groupId ?? null) !== (inst.groupId ?? null)
    || (mesh.userData.bundleId ?? null) !== (inst.bundleId ?? null);
}

// Makes the live scene match the server's instance list (the same reshaping
// undo/redo uses), and reports whether anything had to change. Shared by the
// refocus reconcile below and by the rejected-save recovery (#1576).
async function applyServerInstances(serverInstances) {
  const serverById = new Map(serverInstances.map((inst) => [inst.instanceId, inst]));
  const localIds = new Set(productMeshes.map((mesh) => mesh.userData.instanceId));
  const membershipChanged = serverInstances.some((inst) => !localIds.has(inst.instanceId))
    || productMeshes.some((mesh) => !serverById.has(mesh.userData.instanceId));
  const anyChanged = membershipChanged
    || productMeshes.some((mesh) => meshDiffersFromInstance(mesh, serverById.get(mesh.userData.instanceId)));
  const nothing = { deletedIds: [], slots: null };
  // #1062: the scene already matches the server, so its versions can be
  // recorded without applying anything -- the next save then carries the
  // version the server has now, not one an identical write has since replaced.
  if (!anyChanged) {
    serverInstances.forEach(adoptVersion);
    return nothing;
  }

  if (!beginSceneMutation()) return nothing;
  let deletedIds = [];
  try {
    ({ deletedIds } = await applySnapshotLocally(serverInstances));
    // applySnapshotLocally reshapes position/rotation/scale/crop/flags but
    // not group membership, which only the server's group/ungroup endpoints change.
    for (const mesh of productMeshes) {
      const inst = serverById.get(mesh.userData.instanceId);
      if (inst) {
        mesh.userData.groupId = inst.groupId ?? null;
        mesh.userData.bundleId = inst.bundleId ?? null; // #3327
      }
    }
    serverInstances.forEach(adoptVersion); // #1062: only now that the server's state is what the scene shows
    updateSelectionUI();
    persistLayout();
    // Undo/Redo history describes a layout that no longer exists once items
    // were added or removed elsewhere: replaying it would delete what the
    // other tab added and recreate what it deleted.
    if (membershipChanged) clearUndoHistory('applyServerInstances: products were added or removed elsewhere');
  } finally {
    endSceneMutation();
  }
  // Awaited and returned (not fire-and-forget) so a caller can tell which of
  // the removed items are pending restorations (#3192); a failed fetch is null.
  const slots = deletedIds.length > 0 ? await refreshPendingRestorations() : null;
  return { deletedIds, slots };
}

async function reconcileOnRefocus() {
  if (document.visibilityState !== 'visible') return;
  if (reconcileRunning || Date.now() - lastReconcileAt < RECONCILE_MIN_INTERVAL_MS) return;
  if (!canReconcileNow()) return;
  reconcileRunning = true;
  lastReconcileAt = Date.now();
  const landletId = currentLandletId;
  const editSeqAtStart = layoutEditSeq;
  const syncSeqAtStart = syncAttemptSeq;
  try {
    let serverInstances;
    try {
      serverInstances = await fetchInstances(landletId);
    } catch (err) {
      // Can't compare, so change nothing (never drop a builder's work on a guess).
      console.warn('Could not reconcile with the server on refocus:', err);
      return;
    }
    // Anything the builder started while that request was out means what we
    // fetched may already be stale relative to their edit: skip this round.
    if (landletId !== currentLandletId || editSeqAtStart !== layoutEditSeq || syncSeqAtStart !== syncAttemptSeq || !canReconcileNow()) return;

    // #3192: this handler and reconcileOpenTabOnFocus (#3095) both run on a
    // tab refocus, and whichever drops a suspended seller's product first
    // leaves the other nothing to announce. Without this, when this one won
    // the builder saw the product vanish with no explanation. Anything it
    // removed that the server holds as a pending restoration is one of
    // those; other removals (deleted in another tab) stay silent as before.
    const { deletedIds, slots } = await applyServerInstances(serverInstances);
    if (deletedIds.length > 0) {
      const restorable = new Set((slots || []).map((slot) => slot.removedInstanceId).filter(Boolean));
      const suspendedCount = deletedIds.filter((id) => restorable.has(id)).length;
      if (suspendedCount > 0) tellBuilder("Taken off your lándlet", suspendedSellerRemovalNotice(suspendedCount));
    }
  } catch (err) {
    console.warn('Reconciling with the server on refocus failed:', err);
  } finally {
    reconcileRunning = false;
  }
}
document.addEventListener('visibilitychange', reconcileOnRefocus);
window.addEventListener('focus', reconcileOnRefocus);

// Every axis a template declares extensible (see extensibleAxes) gets its
// own Trim handle shown at once — a template like a wall resizable in
// thickness, length, and height all at once declares all three, while
// most (a door, a lumber board) only ever declare one. trimControls'
// own setup above permanently disables the plane/uniform-corner handles
// that would otherwise let two or three axes get dragged together, so
// showing every declared axis's individual handle simultaneously is safe
// — each still crops exactly one axis at a time (see the
// dragging-changed listener, which determines trimAxis fresh per drag).
function attachTrimControls(mesh) {
  const axes = extensibleAxes(mesh.userData.template) || {};
  trimControls.showX = !!axes.x;
  trimControls.showY = !!axes.y;
  trimControls.showZ = !!axes.z;
  trimControls.attach(mesh);
  updateTrimLengthInput();
}

// Reflects the selected item's current cropped length into each active
// axis's numeric field, and shows/hides those fields to match which axes
// this template actually declares extensible — called on selection change
// and right after a drag-driven trim commits, so nothing ever shows a
// stale value or a field for an axis this item can't be trimmed on.
export function updateTrimLengthInput() {
  if (selectedMeshes.size !== 1) return;
  const [mesh] = selectedMeshes;
  const axes = extensibleAxes(mesh.userData.template) || {};
  for (const field of trimAxisFieldEls) {
    const axis = field.dataset.trimAxis;
    const active = !!axes[axis];
    field.classList.toggle('active', active);
    if (!active) continue;
    // effectiveLength lives in the template's own (unscaled) space — a
    // legacy instance carrying a per-instance Resize scale from before
    // that feature was removed still needs its crop length shown as the
    // real, currently-rendered size, not the pre-scale one.
    const length = effectiveLength(mesh.userData.template, mesh.userData, axis, AXIS_DIMENSION_KEY[axis]) * (mesh.userData.scale ?? 1);
    field.querySelector('.trim-length-input').value = toDisplayLength(length).toFixed(2);
  }
}

// #3689 (slice b): the Move and Rotate buttons are gone. A selected item (or bundle) always shows the
// yaw ring (rotateControls, turned to its upright axis only), and a drag that starts on the item moves it
// along the ground (see "Drag from the item" below). 'trim' is the one other state, toggled by the Trim
// button and keeping its own axis handles while it is on. The other two rotation axes are typed in the
// card's Angles block; vertical placement and sliding along a turned wall are the card's Nudge pad.
let currentGizmoMode = 'select';
// #3376: attaching, detaching and undo change what is selected without a drag; a
// light poll keeps the rotation readout true to the selection (it does nothing
// unless the ring is attached). Started here, after currentGizmoMode exists.
setInterval(refreshRotationReadout, 250);
function setGizmoMode(mode) {
  currentGizmoMode = mode;
  // #1503: aria-pressed mirrors .active so the current tool is announced to
  // a screen reader, not just styled -- same idiom as updateSellerViewToggleUI
  // and updateModeNavUI's own toggle groups.
  modeTrimBtn.classList.toggle('active', mode === 'trim');
  modeTrimBtn.setAttribute('aria-pressed', String(mode === 'trim'));
  translateControls.detach();
  rotateControls.detach();
  trimControls.detach();
  trimLengthControlEl.classList.remove('visible');
  if (selectedMeshes.size === 1) {
    const [mesh] = selectedMeshes;
    if (mode === 'trim') {
      // Not every selection can be trimmed — fall back to the plain ring rather than
      // leaving every gizmo detached and nothing visibly attached at all.
      if (!extensibleAxes(mesh.userData.template)) return setGizmoMode('select');
      attachTrimControls(mesh);
      trimLengthControlEl.classList.add('visible');
      return;
    }
    rotateControls.attach(mesh);
    syncMoveAxes();
    return;
  }
  if (selectedMeshes.size > 1 && isSingleBundleSelection()) {
    groupRotatePivot.position.copy(bundlePivot([...selectedMeshes].map((mesh) => mesh.position)));
    groupRotatePivot.quaternion.identity();
    rotateControls.attach(groupRotatePivot);
    syncMoveAxes();
  }
}

// #4410: the movement axes stand on the selection whenever the rings do (one item, or one bundle), and are gone
// otherwise (several loose items, Trim, nothing selected). One place decides, so the select, undo, trim and
// body-drag paths cannot disagree about it. A bundle's axes hang on groupMovePivot, put back on the bundle's
// centre every frame (see the frame loop), as the rings' pivot is (#4413).
function syncMoveAxes() {
  const single = selectedMeshes.size === 1 && currentGizmoMode !== 'trim' && !multiSelectMode;
  const bundle = selectedMeshes.size > 1 && isSingleBundleSelection() && !multiSelectMode;
  if (!single && !bundle) {
    translateControls.detach();
    return;
  }
  if (single) {
    const [mesh] = selectedMeshes;
    translateControls.space = 'local';
    if (translateControls.object !== mesh) translateControls.attach(mesh);
  } else {
    translateControls.space = 'world';
    if (translateControls.object !== groupMovePivot) {
      groupMovePivot.position.copy(bundlePivot([...selectedMeshes].map((mesh) => mesh.position)));
      translateControls.attach(groupMovePivot);
    }
  }
  translateControls.getHelper().visible = true;
}

// #3689: precise placement and exact angles for ONE item, in the item card's More (the plan's "nudging
// stays inside the card's More"). Both run the same way a gizmo drag does (dragging-changed, objectChange,
// dragging-changed), so the landlet limits, collision, the undo snapshot, saving and syncing are exactly
// the ones a drag gets; nothing here has a second set of rules.
const nudgeBlockEl = document.getElementById('item-card-nudge');
const nudgeHeightEl = document.getElementById('nudge-height-readout');
const anglesBlockEl = document.getElementById('item-card-angles');
const angleInputEls = [...document.querySelectorAll('#item-card-angles input[data-angle]')];

function runSyntheticDrag(controls, mesh, change) {
  const wasAttached = controls.object === mesh;
  if (!wasAttached) controls.attach(mesh);
  controls.dispatchEvent({ type: 'dragging-changed', value: true });
  change();
  controls.dispatchEvent({ type: 'objectChange' });
  controls.dispatchEvent({ type: 'dragging-changed', value: false });
  if (!wasAttached) controls.detach();
}

// Shows the height and the angles of the single selected item in the card; blocks are left out otherwise.
function refreshCardNumbers(singleMesh = selectedMeshes.size === 1 ? [...selectedMeshes][0] : null) {
  const blocksWereHidden = nudgeBlockEl.hidden;
  nudgeBlockEl.hidden = !singleMesh; // #4414: the block now only reads the height; the nudge is a tap on an axis arrow
  anglesBlockEl.hidden = !singleMesh;
  if (blocksWereHidden !== nudgeBlockEl.hidden) markItemCardDirty(); // #5183: the card grew or shrank; place it by its real size
  if (!singleMesh) {
    nudgeHeightEl.textContent = '';
    return;
  }
  const { height } = meshDimensions(singleMesh);
  const above = heightAboveFloor(singleMesh.position.z, height, levelFloorZ(currentLevelIndex));
  const text = formatLength(above);
  if (nudgeHeightEl.textContent !== text) nudgeHeightEl.textContent = text;
  const angles = anglesFromQuaternion(singleMesh.quaternion);
  for (const input of angleInputEls) {
    if (document.activeElement === input) continue; // never overwrite what is being typed
    const value = String(angles[input.dataset.angle]);
    if (input.value !== value) input.value = value;
  }
}
setInterval(() => { if (selectedMeshes.size === 1) refreshCardNumbers(); }, 250);

// One small step for whatever the movement axes are on (one item, or a bundle as one rigid piece), through the same
// drag path as any move: the landlet limits, collision, the undo step, saving and syncing. `wanted` is the step in
// world metres; `start` is where the selection stood when a tap on an arrow began (the little the finger dragged is
// undone first, so a tap is exactly one step from where it was).
function nudgeSelectionBy(wanted, start = null) {
  const object = translateControls.object;
  if (!object || selectedMeshes.size === 0 || measureMode || sceneMutationBusy) return false;
  const from = (start ?? object.position).clone();
  const step = wanted.length();
  levelLimitAnnounced = false;
  const delta = from.clone().add(wanted).sub(object.position);
  runSyntheticDrag(translateControls, object, () => object.position.add(delta));
  if (object.position.distanceTo(from) < step * 0.5 && !levelLimitAnnounced) {
    // A press that does nothing must not do it silently, and says why: the floor, or something solid in the way
    // (the lándlet's edge needs no sentence, #4409). (The level limits say their own piece, in announceLevelLimit.)
    levelLimitHit = null;
    const meshes = [...selectedMeshes];
    const atEdge = meshes.some((mesh) => {
      const target = mesh.position.clone().add(wanted);
      const clamped = clampToLandlet(mesh, target.x, target.y, target.z);
      return Math.hypot(clamped.x - target.x, clamped.y - target.y) > 1e-6;
    });
    const onFloor = wanted.z < 0 && meshes.every((mesh) => heightAboveFloor(mesh.position.z, meshDimensions(mesh).height, levelFloorZ(currentLevelIndex)) === 0);
    if (atEdge) { /* the edge: nothing to say */ }
    else if (onFloor) showSelectionActionStatus("It's already on the floor.");
    else showSelectionActionStatus('Something is in the way.');
  }
  refreshCardNumbers();
  return true;
}

// The keyboard's nudge (Shift with the arrow keys): one item, in its own turned directions.
export function nudgeSelectedItem(direction) {
  if (selectedMeshes.size !== 1 || !NUDGE_DIRECTIONS.includes(direction)) return false;
  const [mesh] = selectedMeshes;
  return nudgeSelectionBy(nudgeVector(mesh.quaternion, direction).multiplyScalar(nudgeStepMeters(getUnits())));
}

// #4414 (the owner: "Let's move the nudge to the arrow on the movement axes. When you tap the arrow, it does the nudge
// in that direction"): a tap on the arrow at either end of a movement axis moves the selection one step that way
// (the step from nudgeStepMeters, the limits of any move); a drag from the same arrow is the axis move. They are told
// apart, since #5741, by a press that was short and never moved far (src/build/axisTap.js); a held or adjusted press is a drag. The direction is the
// arrow's own, read from the arrow nearest the press, so it is right from any camera angle and for a bundle.
let axisPress = null; // #5741: the press so far (src/build/axisTap.js)
let axisTapAt = 0;
// The 'click' that follows a tap on an arrow would read as a tap on empty ground and deselect the item (src/main.js
// asks); true once for the click that follows the lift of an arrow tap.
export function consumeAxisTapClick() {
  const was = performance.now() - axisTapAt < 500;
  axisTapAt = 0;
  return was;
}
function arrowDirection(axisName, clientX, clientY) {
  const object = translateControls.object;
  if (!object) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  const centreWorld = object.getWorldPosition(new THREE.Vector3());
  let best = null;
  for (const pick of translateControls._gizmo.picker.translate.children) {
    if (pick.name !== axisName) continue;
    if (!pick.geometry.boundingBox) pick.geometry.computeBoundingBox();
    const world = pick.localToWorld(pick.geometry.boundingBox.getCenter(new THREE.Vector3()));
    const screen = world.clone().project(camera);
    const dist = Math.hypot(rect.left + (screen.x * 0.5 + 0.5) * rect.width - clientX, rect.top + (-screen.y * 0.5 + 0.5) * rect.height - clientY);
    if (!best || dist < best.dist) best = { dist, world };
  }
  return best ? best.world.sub(centreWorld).normalize() : null;
}
renderer.domElement.addEventListener('pointerdown', (event) => {
  axisPress = { ...startAxisPress(event.clientX, event.clientY, performance.now()), armed: false, axis: null, object: null, start: null };
}, { capture: true });
renderer.domElement.addEventListener('pointermove', (event) => { if (axisPress) noteAxisPress(axisPress, event.clientX, event.clientY); }, { capture: true });
translateControls.addEventListener('dragging-changed', (event) => {
  if (!event.value || !axisPress) return;
  const object = translateControls.object;
  axisPress.armed = !!object && ['X', 'Y', 'Z'].includes(translateControls.axis);
  axisPress.axis = translateControls.axis;
  axisPress.object = object;
  axisPress.start = object ? object.position.clone() : null;
});
// #5741 (second part, src/build/liftOff.js): as a touch lifts, its last move event can sit a few pixels from where the finger
// had rested. When the finger had been still and only the final moments drift, what the drag is moving is put back as it stood
// when the finger rested, before the lift reaches the controls that place things (the axes, the rings, the trim handles, a drag
// from the product). It is put back from the state recorded for that sample, not by moving the pointer back: a drag plane
// follows the product, so the same pixel is not the same place a moment later. Touch and pen only; a mouse is left alone.
let liftTrail = [];
function draggedThing() {
  if (translateControls.dragging && translateControls.object) return { object: translateControls.object, controls: translateControls };
  if (rotateControls.dragging && rotateControls.object) return { object: rotateControls.object, controls: rotateControls };
  if (trimControls.dragging && trimControls.object) return { object: trimControls.object, controls: trimControls };
  if (bodyDrag?.started && bodyDrag.target) return { object: bodyDrag.target, controls: translateControls };
  return null;
}
// What the dragged thing looks like now, kept on the sample that put it there.
function stateOfDragged() {
  const thing = draggedThing();
  if (!thing) return null;
  const { object } = thing;
  return { ...thing, position: object.position.clone(), quaternion: object.quaternion.clone(), scale: object.scale.clone() };
}
renderer.domElement.addEventListener('pointerdown', (event) => {
  liftTrail = [];
  if (event.isTrusted) noteLiftSample(liftTrail, event.clientX, event.clientY, performance.now());
}, { capture: true });
renderer.domElement.addEventListener('pointermove', (event) => {
  if (!event.isTrusted || !event.buttons) return;
  // The state now is the result of the previous sample (this move has not reached the controls yet).
  const last = liftTrail[liftTrail.length - 1];
  if (last && !last.snap) last.snap = stateOfDragged();
  noteLiftSample(liftTrail, event.clientX, event.clientY, performance.now());
}, { capture: true });
renderer.domElement.addEventListener('pointerup', (event) => {
  if (!event.isTrusted || event.pointerType === 'mouse') return;
  const now = performance.now();
  const last = liftTrail[liftTrail.length - 1];
  if (last && !last.snap) last.snap = stateOfDragged();
  noteLiftSample(liftTrail, event.clientX, event.clientY, now);
  const rest = restPointAtLift(liftTrail, now);
  liftTrail = [];
  const snap = rest?.sample.snap;
  const thing = draggedThing();
  if (!snap || !thing || snap.object !== thing.object) return;
  thing.object.position.copy(snap.position);
  thing.object.quaternion.copy(snap.quaternion);
  thing.object.scale.copy(snap.scale);
  thing.controls.dispatchEvent({ type: 'objectChange' });
}, { capture: true });
renderer.domElement.addEventListener('pointerup', (event) => {
  const press = axisPress;
  axisPress = null;
  if (!press?.armed || !translateControls.dragging || translateControls.object !== press.object) return;
  const tap = isArrowTap(press, event.clientX, event.clientY, performance.now());
  // While a bundle's members are being edited a tap on one of them selects it, even where an arrow's tip lies over it:
  // the members are the target there, so the click goes through as it always has.
  if (editingGroupId) return;
  // #5741: the click that follows the lift belongs to the arrow whether the press was a tap or a held or adjusted drag; a
  // still, held press is not a tap any more, and its click would otherwise read as a tap on empty ground and deselect.
  axisTapAt = performance.now();
  if (!tap) return;
  const direction = arrowDirection(press.axis, press.x, press.y);
  // A tap: the press already pushed the undo step of a drag; the nudge makes its own, so that one is dropped...
  if (dragBeforeSnapshot && undoStack.at(-1) === dragBeforeSnapshot) { undoStack.pop(); updateUndoRedoButtons(); }
  // ...and the little the finger dragged before it lifted is given back, so the drag that ends now changes nothing.
  press.object.position.copy(press.start);
  translateControls.dispatchEvent({ type: 'objectChange' });
  // ...and, once that drag has ended, take the one step.
  if (direction) setTimeout(() => nudgeSelectionBy(direction.multiplyScalar(nudgeStepMeters(getUnits())), press.start), 0);
}, { capture: true });

function applyTypedAngles() {
  if (selectedMeshes.size !== 1 || sceneMutationBusy) return;
  const [mesh] = selectedMeshes;
  const typed = {};
  for (const input of angleInputEls) typed[input.dataset.angle] = input.value.trim() === '' ? NaN : Number(input.value);
  if (!Object.values(typed).every(Number.isFinite)) {
    refreshCardNumbers();
    return;
  }
  const next = quaternionFromAngles(typed);
  if (next.angleTo(mesh.quaternion) < 1e-6) return;
  runSyntheticDrag(rotateControls, mesh, () => mesh.quaternion.copy(next));
  refreshCardNumbers();
}
for (const input of angleInputEls) {
  input.addEventListener('change', applyTypedAngles);
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); });
}

// Attaches the move controls to the invisible pivot of a group of items, which is what a group's move
// (and a drag from one of its items) runs through.
function attachGroupMovePivot() {
  groupMovePivot.position.copy(getSelectionBoundsCentre());
  translateControls.space = 'world';
  translateControls.attach(groupMovePivot);
}

// Drag from the item (#3689, slice b; the plan's "one finger drag that starts on the selected item moves
// it along the ground"). A press on a selected item, then a drag past the tap threshold, moves it (or the
// whole selection) along the ground under the finger. It is not a second set of rules: every frame sets the
// position the finger asks for and runs the same objectChange the gizmo's arrows used to, so the lándlet's
// edge, collision, snapping, the level limits and their messages, the undo snapshot and saving are
// exactly what a gizmo drag got. A second finger is looking, never moving: it ends the drag and the camera
// gets its two-finger pan. The camera's one-finger rotate is off from the press until the release, so a
// drag that starts on the item cannot also orbit.
const bodyDragPlane = new THREE.Plane();
const bodyDragHit = new THREE.Vector3();
const UP_Z = new THREE.Vector3(0, 0, 1);
let bodyDrag = null; // { pointerId, startX, startY, startHit, started, target, startPos }

function selectedItemHitAt(event) {
  if (selectedMeshes.size === 0) return null;
  raycaster.setFromCamera(ndcFromEvent(event), camera);
  return raycaster.intersectObjects([...selectedMeshes], true)[0] ?? null;
}

// #4410 (the owner: moving "is difficult to use"): a drag has to start ON the selected item, and a small or far-off item
// is a few pixels wide on a phone, which a finger cannot hit. A press within 22 px of the middle of a SMALL selected
// item (one whose whole size on screen is under 22 px) counts as on it, the same 44 px a finger needs for a handle;
// a press that lands on another item, or anywhere near a larger one, is unchanged. A tap that does not move is still a
// tap (the drag starts only past the tap threshold), so this never selects or deselects anything by itself.
// #4489: the same for ONE selected bundle, whose members can be a few pixels each with gaps between them (a small fence,
// a few bricks far off): its translucent box is drawn, so a press inside it is on the bundle, up to a size where the
// bundle still leaves room round it to orbit the view by (a wall that fills the screen has no such room, and its press
// stays the members' own).
const SMALL_ITEM_GRAB_PX = 22;
const SMALL_BUNDLE_GRAB_RADIUS_PX = 110;
const bundleBox = new THREE.Box3();
const bundleMemberBox = new THREE.Box3();
const bundleCentre = new THREE.Vector3();
// The on-screen circle round a single bundle's box: where its middle is and how far its corners reach.
function bundleScreenCore() {
  if (selectedMeshes.size < 2 || !isSingleBundleSelection()) return null;
  bundleBox.makeEmpty();
  for (const mesh of selectedMeshes) bundleBox.union(bundleMemberBox.setFromObject(mesh));
  if (bundleBox.isEmpty()) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  bundleBox.getCenter(bundleCentre);
  const middle = bundleCentre.clone();
  const centre = middle.clone().project(camera);
  if (centre.z > 1 || centre.z < -1) return null;
  const x = rect.left + (centre.x * 0.5 + 0.5) * rect.width;
  const y = rect.top + (-centre.y * 0.5 + 0.5) * rect.height;
  let radius = 0;
  for (let i = 0; i < 8; i++) {
    coreCorner.set(i & 1 ? bundleBox.max.x : bundleBox.min.x, i & 2 ? bundleBox.max.y : bundleBox.min.y, i & 4 ? bundleBox.max.z : bundleBox.min.z).project(camera);
    radius = Math.max(radius, Math.hypot(rect.left + (coreCorner.x * 0.5 + 0.5) * rect.width - x, rect.top + (-coreCorner.y * 0.5 + 0.5) * rect.height - y));
  }
  return { x, y, radius, middle };
}
window.__testBundleScreenCore = () => { const core = bundleScreenCore(); return core ? { x: core.x, y: core.y, radius: core.radius } : null; }; // e2e (#4489)
function nearSmallItemHit(event) {
  let point;
  if (selectedMeshes.size === 1) {
    const [mesh] = selectedMeshes;
    const core = itemScreenCore(mesh);
    if (!core || core.radius >= SMALL_ITEM_GRAB_PX || Math.hypot(event.clientX - core.x, event.clientY - core.y) > SMALL_ITEM_GRAB_PX) return null;
    point = mesh.getWorldPosition(new THREE.Vector3());
  } else {
    const core = bundleScreenCore();
    if (!core || core.radius > SMALL_BUNDLE_GRAB_RADIUS_PX || Math.hypot(event.clientX - core.x, event.clientY - core.y) > Math.max(core.radius, SMALL_ITEM_GRAB_PX)) return null;
    point = core.middle;
  }
  raycaster.setFromCamera(ndcFromEvent(event), camera);
  const other = raycaster.intersectObjects(productMeshes, true)[0];
  if (other) {
    let owner = other.object;
    while (owner && !productMeshes.includes(owner)) owner = owner.parent;
    if (owner && !selectedMeshes.has(owner)) return null; // a press on another item is that item's
  }
  return { point, grabArea: true };
}

function beginBodyDrag() {
  if (selectedMeshes.size === 0 || sceneMutationBusy) return false;
  let target;
  if (selectedMeshes.size === 1) {
    [target] = selectedMeshes;
    translateControls.attach(target);
  } else {
    target = groupMovePivot;
    attachGroupMovePivot();
  }
  translateControls.getHelper().visible = false; // the axes are put away for the drag from the item (syncMoveAxes brings them back)
  translateControls.dispatchEvent({ type: 'dragging-changed', value: true });
  bodyDrag.target = target;
  bodyDrag.startPos = target.position.clone();
  bodyDrag.started = true;
  return true;
}

function endBodyDrag() {
  const drag = bodyDrag;
  bodyDrag = null;
  if (!drag) return;
  controls.enableRotate = !multiSelectMode;
  if (!drag.started) return;
  translateControls.dispatchEvent({ type: 'dragging-changed', value: false });
  syncMoveAxes(); // #4410: the axes stay on the selection; an arbitrary several have none and are detached here
}

// #4118: the red and green rings pass over the item (a ring seen edge-on is a line through its middle), so a
// press that lands on the selected item would grab one and the drag from the item would never start. A press
// on the item's own body is the item's: for that one press the red and green rings cannot be picked
// (TransformControls reads the pickers' visibility on the press; the next frame sets them again). The blue
// ring, the easy one, and a press on any ring where it stands clear of the item are unchanged.
// #4410 (the owner: "trying to rotate using the rotation handles often accidentally selects the item to move
// freely instead"): that held for the whole silhouette, so a finger aimed at a tilt ring where it passes over the
// item grabbed the body. A handle wins over the body: only the item's middle (a core of a quarter of its size
// on screen, where both tilt rings cross edge-on and a drag from the middle is the item's) gives the press to
// the body. Anywhere else on the item the rings stay pickable, and a press that is not on a ring is still the
// body's, as before.
const ITEM_CORE_FRACTION = 0.25;
const ITEM_CORE_MIN_PX = 16;
const coreBox = new THREE.Box3();
const coreCorner = new THREE.Vector3();
function itemScreenCore(mesh) {
  const centre = projectMeshToScreen(mesh);
  if (!centre) return null;
  coreBox.setFromObject(mesh);
  const rect = renderer.domElement.getBoundingClientRect();
  let radius = 0;
  for (let i = 0; i < 8; i++) {
    coreCorner.set(i & 1 ? coreBox.max.x : coreBox.min.x, i & 2 ? coreBox.max.y : coreBox.min.y, i & 4 ? coreBox.max.z : coreBox.min.z).project(camera);
    const x = rect.left + (coreCorner.x * 0.5 + 0.5) * rect.width;
    const y = rect.top + (-coreCorner.y * 0.5 + 0.5) * rect.height;
    radius = Math.max(radius, Math.hypot(x - centre.x, y - centre.y));
  }
  return { x: centre.x, y: centre.y, radius, core: Math.max(ITEM_CORE_MIN_PX, radius * ITEM_CORE_FRACTION) };
}
function pressIsInItemCore(event) {
  if (selectedMeshes.size !== 1) return true; // several items: as before, a press on them is theirs
  const [mesh] = selectedMeshes;
  const core = itemScreenCore(mesh);
  return !core || Math.hypot(event.clientX - core.x, event.clientY - core.y) <= core.core;
}
window.__testSelectedSignPanels = () => (selectedMeshes.size === 1 ? [...selectedMeshes][0].children.filter((c) => c.userData?.isSignSurface).length : -1); // e2e (#5026 leaf c): how many sign panels the selected item wears
window.__testItemScreenCore = () => (selectedMeshes.size === 1 ? itemScreenCore([...selectedMeshes][0]) : null); // e2e (#4410)
window.__testSelectedItemHitAt = (x, y) => !!selectedItemHitAt({ clientX: x, clientY: y }); // e2e (#4410): is this point on the selected item's body
window.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || event.button > 0 || !rotateControls.object) return;
  if (!selectedItemHitAt(event)) return;
  if (!pressIsInItemCore(event)) return; // away from the middle a ring under the finger is the ring's
  for (const picker of rotateControls._gizmo.picker.rotate.children) {
    if (picker.name === 'X' || picker.name === 'Y') picker.visible = false;
  }
}, { capture: true });
// #4410: a ring and an arrow can lie under the same finger, and each TransformControls reads the press on its
// own, so both would start a drag. The nearer handle takes the press and the other gizmo is switched off for that one press
// only (restored in the bubble phase, after both controls have read it).
function nearestHandleHit(controlsOf, event) {
  raycaster.setFromCamera(ndcFromEvent(event), camera);
  for (const hit of raycaster.intersectObject(controlsOf._gizmo.picker[controlsOf.mode], true)) {
    if (hit.object.visible) return hit;
  }
  return null;
}
let handlePressLoser = null;
window.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || event.button > 0 || !rotateControls.object || !translateControls.object) return;
  if (!translateControls.getHelper().visible) return;
  const ring = nearestHandleHit(rotateControls, event);
  const arrow = nearestHandleHit(translateControls, event);
  if (!ring || !arrow) return;
  // The handle nearer the camera at that point is the one a person sees on top (a tie goes to the ring).
  handlePressLoser = ring.distance <= arrow.distance ? translateControls : rotateControls;
  handlePressLoser.enabled = false;
}, { capture: true });
function restoreHandlePressLoser() {
  if (handlePressLoser) handlePressLoser.enabled = true;
  handlePressLoser = null;
}
window.addEventListener('pointerdown', restoreHandlePressLoser);
// ...and if something between the canvas and the window stopped that event, the gizmo is still given back at the
// release (or the cancel) of the same press, never left switched off.
window.addEventListener('pointerup', restoreHandlePressLoser, { capture: true });
window.addEventListener('pointercancel', restoreHandlePressLoser, { capture: true });
window.__testAxisHandlePoints = () => { // e2e (#4410): the screen point of each arrow of the movement axes (two per axis)
  if (!translateControls.object) return [];
  const rect = renderer.domElement.getBoundingClientRect();
  const out = [];
  for (const child of translateControls._gizmo.picker.translate.children) {
    if (!['X', 'Y', 'Z'].includes(child.name)) continue;
    child.geometry.computeBoundingBox(); // the gizmo bakes each arrow's place into its geometry
    const at = child.geometry.boundingBox.getCenter(new THREE.Vector3());
    if (at.length() < 0.1) continue; // the shaft, centred on the item
    const sign = Math.sign(at[child.name.toLowerCase()]); // #4414: which end of the axis (+1 or -1 along the gizmo's own axis)
    child.localToWorld(at);
    const direction = at.clone().sub(translateControls.object.getWorldPosition(new THREE.Vector3())).normalize(); // the way a tap on it moves the selection, in the world
    at.project(camera);
    out.push({ axis: child.name, sign, direction: { x: direction.x, y: direction.y, z: direction.z }, x: rect.left + (at.x * 0.5 + 0.5) * rect.width, y: rect.top + (-at.y * 0.5 + 0.5) * rect.height });
  }
  return out;
};
window.__testHandleAt = (x, y) => ({ // e2e (#4410): which handle is under this point
  ring: nearestHandleHit(rotateControls, { clientX: x, clientY: y })?.object.name ?? null,
  arrow: translateControls.object ? nearestHandleHit(translateControls, { clientX: x, clientY: y })?.object.name ?? null : null,
});
renderer.domElement.addEventListener('pointerdown', (event) => {
  if (bodyDrag) { endBodyDrag(); return; } // a second finger: it is looking, not moving
  if (!event.isPrimary || event.button > 0) return;
  if (multiSelectMode || measureMode || pendingPlacement || sceneMutationBusy || currentGizmoMode === 'trim') return;
  // TransformControls' own pointerdown (registered earlier) has already set .dragging when the ring or a
  // trim handle was grabbed, so a press on those never starts this.
  if (translateControls.dragging || rotateControls.dragging || trimControls.dragging) return;
  const hit = selectedItemHitAt(event) ?? nearSmallItemHit(event);
  if (!hit) return;
  bodyDragPlane.setFromNormalAndCoplanarPoint(UP_Z, hit.point);
  let startHit = hit.point.clone();
  if (hit.grabArea) {
    // #4410, #4489: a press beside the item, not on it: the drag follows the finger from where it pressed (on the
    // plane the item's middle stands in), so the item does not jump by the distance between the two on the first move.
    raycaster.setFromCamera(ndcFromEvent(event), camera);
    if (!raycaster.ray.intersectPlane(bodyDragPlane, bodyDragHit)) return;
    startHit = bodyDragHit.clone();
  }
  bodyDrag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, startHit, started: false, target: null, startPos: null };
  controls.enableRotate = false;
});
window.addEventListener('pointermove', (event) => {
  if (!bodyDrag || event.pointerId !== bodyDrag.pointerId) return;
  if (!bodyDrag.started) {
    if (Math.hypot(event.clientX - bodyDrag.startX, event.clientY - bodyDrag.startY) <= CLICK_DRAG_THRESHOLD_PX) return;
    if (!beginBodyDrag()) { endBodyDrag(); return; }
  }
  raycaster.setFromCamera(ndcFromEvent(event), camera);
  if (!raycaster.ray.intersectPlane(bodyDragPlane, bodyDragHit)) return;
  const { target, startPos, startHit } = bodyDrag;
  target.position.set(startPos.x + (bodyDragHit.x - startHit.x), startPos.y + (bodyDragHit.y - startHit.y), startPos.z);
  translateControls.dispatchEvent({ type: 'objectChange' });
});
const finishBodyDrag = (event) => { if (bodyDrag && event.pointerId === bodyDrag.pointerId) endBodyDrag(); };
window.addEventListener('pointerup', finishBodyDrag);
window.addEventListener('pointercancel', finishBodyDrag);
// Test hooks (the window.__test* convention): whether a drag from the item is in progress.
window.__testBodyDragActive = () => !!bodyDrag?.started;
// ...and where every placed item is.
window.__testProductPositions = () => productMeshes.map((mesh) => ({ instanceId: mesh.userData.instanceId, x: mesh.position.x, y: mesh.position.y, z: mesh.position.z }));

// Measure: a lightweight ruler for questions none of the placement tools
// answer on their own — "are these two courses of Wall - White stacked
// exactly 10 feet high?" is easy to eyeball wrong and tedious to work out
// from individual item heights by hand. Tap two points (either a placed
// item's own surface or bare ground — see resolveMeasurePoint, which
// reuses handlePlacementClick's own product-vs-ground raycast) and read
// the straight-line distance, plus its X/Y/Z breakdown so a nearly-but-
// not-quite-vertical pair of taps still reads its intended height
// correctly. A third tap starts a fresh measurement rather than adding a
// third point — this is a quick one-shot ruler, not a running total.
export let measureMode = false;
export let measurePointA = null;
export let measurePointB = null;

const MEASURE_COLOR = 0xffee33;
const measureMarkerGeometry = new THREE.SphereGeometry(0.06, 12, 12);
const measureMarkerMaterial = new THREE.MeshBasicMaterial({ color: MEASURE_COLOR, depthTest: false });
const measureMarkerA = new THREE.Mesh(measureMarkerGeometry, measureMarkerMaterial);
const measureMarkerB = new THREE.Mesh(measureMarkerGeometry, measureMarkerMaterial);
measureMarkerA.visible = false;
measureMarkerB.visible = false;
measureMarkerA.renderOrder = 999;
measureMarkerB.renderOrder = 999;
scene.add(measureMarkerA, measureMarkerB);

// Invisible, larger companion spheres co-located with each visible marker —
// a raycast against the marker's own true 0.06m-radius geometry is a
// precise-tap-only target, unforgiving for grabbing it back on a touchscreen
// once it's already placed. These exist purely as a bigger hit-test
// surface (see hitTestMeasureMarkerAt below); kept in perfect sync with
// their visible counterpart's position/visibility rather than parented to
// it, since a Group would be one more thing to keep synced with undo/scene
// teardown for no real benefit here.
const measureMarkerHitGeometry = new THREE.SphereGeometry(0.18, 8, 8);
const measureMarkerHitMaterial = new THREE.MeshBasicMaterial({ visible: false });
const measureMarkerAHit = new THREE.Mesh(measureMarkerHitGeometry, measureMarkerHitMaterial);
const measureMarkerBHit = new THREE.Mesh(measureMarkerHitGeometry, measureMarkerHitMaterial);
measureMarkerAHit.visible = false;
measureMarkerBHit.visible = false;
scene.add(measureMarkerAHit, measureMarkerBHit);

const measureLineGeometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
const measureLineMaterial = new THREE.LineDashedMaterial({ color: MEASURE_COLOR, dashSize: 0.15, gapSize: 0.08, depthTest: false });
const measureLine = new THREE.Line(measureLineGeometry, measureLineMaterial);
measureLine.visible = false;
measureLine.renderOrder = 999;
scene.add(measureLine);

function clearMeasurement() {
  measurePointA = null;
  measurePointB = null;
  measureMarkerA.visible = false;
  measureMarkerB.visible = false;
  measureMarkerAHit.visible = false;
  measureMarkerBHit.visible = false;
  measureLine.visible = false;
}

// The current reading, recomputed identically whether the second point was
// just placed or an already-placed endpoint was just dragged somewhere new.
export function updateMeasureResultText() {
  const dx = Math.abs(measurePointB.x - measurePointA.x);
  const dy = Math.abs(measurePointB.y - measurePointA.y);
  const dz = Math.abs(measurePointB.z - measurePointA.z);
  const distance = measurePointA.distanceTo(measurePointB);
  setProductInfo(
    `${formatSize(distance)} — Δx ${formatSize(dx)}, Δy ${formatSize(dy)}, Δz ${formatSize(dz)} (drag either point, or tap elsewhere to start over)`);
}

function updateMeasureInfo() {
  if (measurePointA && measurePointB) {
    updateMeasureResultText();
  } else {
    setProductInfo(measurePointA
      ? 'Measure: tap a second point.'
      : 'Measure: tap a point to start.');
  }
}

// The same "a placed item's own surface wins over bare ground beneath it"
// raycast handlePlacementClick uses for tap-to-place, so a measurement can
// land precisely on, say, the top face of a stacked course rather than
// only ever reaching the ground plane underneath everything.
function resolveMeasurePoint() {
  const productHits = raycaster.intersectObjects(productMeshes, true);
  const groundHits = raycaster.intersectObject(landlet);
  if (productHits.length > 0 && (groundHits.length === 0 || productHits[0].distance < groundHits[0].distance)) {
    return productHits[0].point;
  }
  if (groundHits.length > 0) return flatGroundHitPoint(groundHits[0]);
  return null;
}

// Which endpoint (if either) sits under the raycaster right now — checked
// against the larger invisible hit spheres, not the visible markers
// themselves (see their own comment). Only ever tested against whichever
// endpoints are actually placed.
function hitTestMeasureMarkerAt(event) {
  raycaster.setFromCamera(ndcFromEvent(event), camera);
  const targets = [];
  if (measureMarkerAHit.visible) targets.push(measureMarkerAHit);
  if (measureMarkerBHit.visible) targets.push(measureMarkerBHit);
  const hit = raycaster.intersectObjects(targets)[0];
  if (!hit) return null;
  return hit.object === measureMarkerAHit ? 'A' : 'B';
}

export function handleMeasureClick() {
  const point = resolveMeasurePoint();
  if (!point) return;
  if (measurePointA && measurePointB) {
    // A tap anywhere else once a measurement is already complete starts a
    // fresh one — this point becomes the new point A. Dragging an existing
    // endpoint (see the pointerdown/pointermove handlers below) is the
    // separate, more common way to adjust a measurement without losing it.
    clearMeasurement();
  }
  if (!measurePointA) {
    measurePointA = point.clone();
    measureMarkerA.position.copy(measurePointA);
    measureMarkerAHit.position.copy(measurePointA);
    measureMarkerA.visible = true;
    measureMarkerAHit.visible = true;
    measureMarkerB.visible = false;
    measureMarkerBHit.visible = false;
    measureLine.visible = false;
    updateMeasureInfo();
    return;
  }
  measurePointB = point.clone();
  measureMarkerB.position.copy(measurePointB);
  measureMarkerBHit.position.copy(measurePointB);
  measureMarkerB.visible = true;
  measureMarkerBHit.visible = true;
  measureLineGeometry.setFromPoints([measurePointA, measurePointB]);
  measureLine.computeLineDistances();
  measureLine.visible = true;
  updateMeasureResultText();
}

// Dragging an already-placed endpoint to adjust a measurement without
// starting over — the same free-form "point anywhere on ground or a
// product" resolution as placing it originally (resolveMeasurePoint), just
// driven by pointermove instead of a single click. Not wired through
// OrbitControls/TransformControls at all (a measurement isn't a scene
// object with its own undo/persistence story, just a local visual aid),
// so this is a small dedicated pointerdown/move/up sequence — the same
// shape as the free-look pointer tracking above, but scoped to Measure
// mode and to a hit on one of the two endpoint hitboxes specifically.
// #5285 (owner: turning the view while measuring must not move or clear the points). Which pointers are down, and whether
// two or more were ever down during this press: a pinch, a two-finger pan or a second finger landing is a camera gesture, so
// it never moves a grabbed point and the click that can follow it never places or restarts one (measureTapIsSteady).
const activePointerIds = new Set();
let pressWasMultiTouch = false;
window.addEventListener('pointerdown', (event) => {
  if (event.pointerType === 'mouse') activePointerIds.clear(); // a mouse has one pointer; a lost pointerup must not linger
  if (activePointerIds.size === 0) pressWasMultiTouch = false;
  activePointerIds.add(event.pointerId);
  if (activePointerIds.size > 1) pressWasMultiTouch = true;
}, { capture: true });
const forgetPointer = (event) => { activePointerIds.delete(event.pointerId); };
window.addEventListener('pointerup', forgetPointer, { capture: true });
window.addEventListener('pointercancel', forgetPointer, { capture: true });
// #5756: two fingers are the camera's gesture, wherever they land. A second finger that comes down while a handle's drag has only
// just begun cancels that drag (the product goes back exactly, no undo step is left) so the pinch zooms; a second finger that
// lands on a handle while the first is on the ground never grabs it. A drag clearly under way is not interrupted.
let firstFingerPress = null; // the first finger of this press: where and when it went down, and the farthest it has been since
renderer.domElement.addEventListener('pointerdown', (event) => {
  if (event.isPrimary) firstFingerPress = startAxisPress(event.clientX, event.clientY, performance.now());
}, { capture: true });
renderer.domElement.addEventListener('pointermove', (event) => {
  if (firstFingerPress && event.isPrimary) noteAxisPress(firstFingerPress, event.clientX, event.clientY);
}, { capture: true });
const handleControlsForPinch = () => [translateControls, rotateControls, trimControls];
let handlesOffForPinch = false;
function cancelHandleDragForPinch(control) {
  const before = dragBeforeSnapshot;
  if (!before || undoStack.at(-1) !== before) return false; // nothing safe to go back to: leave the drag as it is
  suppressDragCycleSideEffects = true; // the drag ends without saving what it had moved: the layout is put back below
  try { control.pointerUp({ button: 0 }); } finally { suppressDragCycleSideEffects = false; }
  dragBeforeSnapshot = null;
  edgePanDragStartCameraPos = null;
  undoStack.pop();
  updateUndoRedoButtons();
  restoreSnapshot(before); // the same put-back an Undo makes, so every product it touched is where it stood
  axisPress = null;
  return true;
}
window.addEventListener('pointerdown', (event) => {
  if (event.pointerType === 'mouse' || event.isPrimary || activePointerIds.size < 2) return;
  // A second finger. Handles are off for the rest of the press, and a drag only just begun is given back.
  const dragging = handleControlsForPinch().find((control) => control.dragging);
  if (dragging) {
    if (!isStartOfPinch(firstFingerPress, performance.now()) || !cancelHandleDragForPinch(dragging)) return;
    controls.enabled = true; // the camera's controls were put away for the drag; the pinch needs them from this finger on
  }
  for (const control of handleControlsForPinch()) control.enabled = false;
  handlesOffForPinch = true;
}, { capture: true });
const giveHandlesBackAfterPinch = () => {
  if (!handlesOffForPinch || activePointerIds.size > 0) return;
  handlesOffForPinch = false;
  for (const control of handleControlsForPinch()) control.enabled = true;
};
window.addEventListener('pointerup', () => setTimeout(giveHandlesBackAfterPinch, 0));
window.addEventListener('pointercancel', () => setTimeout(giveHandlesBackAfterPinch, 0));
window.__testHandlesOffForPinch = () => handlesOffForPinch; // e2e (#5756)
window.__testHandleState = () => ({ helper: translateControls.getHelper().visible, mode: translateControls.mode, obj: Boolean(translateControls.object), ptr: translateControls.pointerHoverSeen ?? null, axis: translateControls.axis, dragging: translateControls.dragging, enabled: translateControls.enabled }); // e2e (#5897): the gizmo's hover and grab, to tell a press that grabbed nothing from a drag that moved nothing

// True for a press that was one finger (or the mouse) all the way: only that can be read as a tap on the world.
export function measureTapIsSteady() {
  return !pressWasMultiTouch;
}
let draggingMeasureMarker = null; // 'A' | 'B' | null
let draggingMeasurePointerId = null; // the one pointer that grabbed it; no other pointer's moves drag it (#5285)
export let measureMarkerWasDragged = false;
export function setMeasureMarkerWasDragged(value) {
  measureMarkerWasDragged = value;
}

// Registered on window with capture, not as a plain listener on
// renderer.domElement — OrbitControls attaches its own pointerdown handler
// directly to that same element (in its constructor, long before this
// code runs), and two listeners on one element always fire in
// *registration* order regardless of capture/bubble (that distinction only
// applies between an element and its ancestors). Only a capture-phase
// listener on an ancestor is guaranteed to see the event, and be able to
// act on it (disabling rotate) before OrbitControls' own listener does —
// the same ordering problem, and the same fix, as the free-look wheel
// listener above.
window.addEventListener('pointerdown', (event) => {
  if (!measureMode) return;
  // Reset before the hit test, not after — a plain tap elsewhere (placing
  // a fresh point, not grabbing an endpoint) still needs a clean flag for
  // its own upcoming 'click', and it wouldn't get one if this stayed
  // gated behind "only when a marker is actually hit": a big enough drag
  // on an endpoint never fires a native 'click' at all (see the 'click'
  // handler's own guard for why this flag exists in the first place), so
  // the only guaranteed next opportunity to clear it is the very next
  // pointerdown, whatever gesture that turns out to be.
  measureMarkerWasDragged = false;
  // #5285: a second finger is a camera gesture (pinch, pan). It lets go of a point the first finger had grabbed, and it never
  // grabs one itself, so the points stay where they were set while the view turns.
  if (activePointerIds.size > 1) {
    if (draggingMeasureMarker) {
      draggingMeasureMarker = null;
      draggingMeasurePointerId = null;
      controls.enableRotate = true;
    }
    return;
  }
  const hit = hitTestMeasureMarkerAt(event);
  if (!hit) return;
  draggingMeasureMarker = hit;
  draggingMeasurePointerId = event.pointerId;
  // Grabbing an endpoint is not a one-finger-rotate gesture, but it must
  // not block a *two*-finger pan/pinch either (#1593) — so this disables
  // only OrbitControls' own rotate, the same way multiSelectMode's own
  // swipe-to-select already does (see multiSelectBtn's handler), rather
  // than the old `controls.enabled = false` + stopPropagation, which shut
  // out every camera gesture for the whole drag. Deliberately NOT calling
  // stopPropagation here (or in the pointermove handler below): OrbitControls
  // needs to keep seeing this pointer's own down/move events to correctly
  // recognize a second finger landing as the start of a two-finger pan,
  // rather than miscounting it as a lone first touch.
  controls.enableRotate = false;
}, { capture: true });
renderer.domElement.addEventListener('pointermove', (event) => {
  if (!draggingMeasureMarker) return;
  if (draggingMeasurePointerId !== null && event.pointerId !== draggingMeasurePointerId) return; // #5285
  raycaster.setFromCamera(ndcFromEvent(event), camera);
  const point = resolveMeasurePoint();
  if (!point) return;
  measureMarkerWasDragged = true;
  if (draggingMeasureMarker === 'A') {
    measurePointA = point.clone();
    measureMarkerA.position.copy(measurePointA);
    measureMarkerAHit.position.copy(measurePointA);
  } else {
    measurePointB = point.clone();
    measureMarkerB.position.copy(measurePointB);
    measureMarkerBHit.position.copy(measurePointB);
  }
  if (measurePointA && measurePointB) {
    measureLineGeometry.setFromPoints([measurePointA, measurePointB]);
    measureLine.computeLineDistances();
    updateMeasureResultText();
  }
});
function endMeasureMarkerDrag() {
  if (!draggingMeasureMarker) return;
  draggingMeasureMarker = null;
  draggingMeasurePointerId = null;
  controls.enableRotate = true;
}
window.addEventListener('pointerup', endMeasureMarkerDrag);
window.addEventListener('pointercancel', endMeasureMarkerDrag);

// #1894: lets an e2e test force the exact "mid-drag, interrupted before
// pointerup" state exitMeasureMode's own defensive cleanup guards against,
// without needing to raycast a real hit on a marker's 3D hitbox (the
// position hitTestMeasureMarkerAt needs is impractical to target reliably
// from a test) -- same reasoning as window.__testDragGroupMoveZ and this
// file's other window.__test* hooks elsewhere.
window.__testStartMeasureMarkerDrag = () => {
  draggingMeasureMarker = 'A';
  controls.enableRotate = false;
};
window.__testControlsEnableRotate = () => controls.enableRotate;
// #5285: e2e reads where the two measurement points are in the world, and where a point's marker is on screen, so a
// test can grab it with real pointer events and turn the view without guessing.
window.__testMeasurePoints = () => ({ a: measurePointA ? measurePointA.toArray() : null, b: measurePointB ? measurePointB.toArray() : null });
window.__testMeasureMarkerScreenPoint = (which) => {
  const marker = which === 'B' ? measureMarkerB : measureMarkerA;
  if (!marker.visible) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  const projected = marker.position.clone().project(camera);
  return { x: rect.left + (projected.x * 0.5 + 0.5) * rect.width, y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height };
};

// Multi-Select and Move/Rotate are sibling tools that can't both be active
// (see updateSelectionUI's multiSelectMode branch) — pressing either gizmo
// button while multi-select is on exits multi-select first, without
// touching the selection it just built, so "whatever's already selected"
// is exactly what ends up under the gizmo.
function exitMultiSelectMode() {
  if (!multiSelectMode) return;
  multiSelectMode = false;
  multiSelectBtn.classList.remove('active');
  multiSelectBtn.setAttribute('aria-pressed', 'false');
  controls.enableRotate = true;
  multiselectBrushControlEl.classList.remove('visible');
  multiselectBrushIndicatorEl.classList.remove('visible');
}
// Measure is its own sibling tool too — taps while it's on place ruler
// points rather than selecting or swiping, so switching to any selection-
// based tool exits it first (and clears whatever half-finished measurement
// was on screen), the same hand-off exitMultiSelectMode gives Move/Rotate.
function exitMeasureMode() {
  if (!measureMode) return;
  measureMode = false;
  measureBtn.classList.remove('active');
  measureBtn.setAttribute('aria-pressed', 'false');
  clearMeasurement();
  // Defensive, not expected in normal single-pointer use (releasing a drag
  // always fires pointerup first, which already restores this via
  // endMeasureMarkerDrag) — but leaving controls.enableRotate disabled if
  // this were ever reached mid-drag would strand one-finger camera rotate
  // with nothing left to re-enable it (#1894: this used to reset
  // controls.enabled, a stale leftover from the pre-#1593 approach the drag
  // handler itself no longer uses -- dragging only ever touches enableRotate,
  // per endMeasureMarkerDrag's own restore just above).
  if (draggingMeasureMarker) {
    draggingMeasureMarker = null;
    draggingMeasurePointerId = null;
    controls.enableRotate = true;
  }
  updateSelectionUI();
}
modeTrimBtn.addEventListener('click', () => {
  exitMultiSelectMode();
  exitMeasureMode();
  // #3689: Trim is the one tool left on the card's row, so it toggles: on, and back to the plain ring.
  setGizmoMode(currentGizmoMode === 'trim' ? 'select' : 'trim');
});
// Exact-value alternative to the drag handles above — typing a length
// commits the same way releasing a handle does: an undo snapshot, a
// clamped, non-stretched geometry rebuild, and a sync to the backend. One
// listener per axis field, each bound to its own axis (not the shared
// `trimAxis` variable, which only ever reflects whichever axis a drag is
// currently live on) — so editing, say, the Height field always crops z
// regardless of which handle (if any) was last dragged.
for (const field of trimAxisFieldEls) {
  const axis = field.dataset.trimAxis;
  const input = field.querySelector('.trim-length-input');
  input.addEventListener('change', () => {
    if (selectedMeshes.size !== 1) return;
    const [mesh] = selectedMeshes;
    const template = mesh.userData.template;
    const extensible = extensibleAxes(template)?.[axis];
    if (!extensible) return;
    const maxLength = template.dimensions[AXIS_DIMENSION_KEY[axis]];
    const requestedDisplayLength = Number(input.value);
    if (!Number.isFinite(requestedDisplayLength)) {
      updateTrimLengthInput(); // revert to the last valid value
      return;
    }
    // The typed value is a real, final measured length — "choose the
    // final measured size after the trim" — but crop is stored in the
    // template's own unscaled space (see effectiveLength). Clamping and
    // storing in that same real space first, then converting once at the
    // very end, keeps a legacy per-instance Resize scale (see
    // trimStartScale's own comment) from silently turning "3 feet" into a
    // fraction of that.
    const scale = mesh.userData.scale ?? 1;
    const requestedLength = fromDisplayLength(requestedDisplayLength);
    const clampedRealLength = THREE.MathUtils.clamp(requestedLength, extensible.minM * scale, maxLength * scale);
    const clampedLength = clampedRealLength / scale;
    noteTrimLimit(requestedLength, extensible.minM * scale, maxLength * scale);
    const instanceId = mesh.userData.instanceId;
    // #402's shared-gate fix for this exact race (a drag-start pushUndoSnapshot()
    // capturing productMeshes while another mutation is still mid-flight
    // rebuilding it) reached wireDraggingBehavior and trimControls' own
    // drag-start listener (#1295), but missed this typed-length alternative.
    if (!sceneMutationBusy) pushUndoSnapshot();
    else noteUndoStepSkipped('a typed length was applied while another edit held the scene');
    queueTrimEdit(async () => {
      const current = productMeshes.find((m) => m.userData.instanceId === instanceId);
      if (!current) return; // deleted, or otherwise gone, since this edit was queued
      // #402: same shared-gate reasoning as the drag-release handler above.
      if (!beginSceneMutation()) return;
      try {
        const updated = await replaceMeshWithCrop(current, { ...current.userData.crop, [axis]: clampedLength });
        if (!updated) return; // deleted while this crop's model was loading
        const clamped = clampToLandlet(updated, updated.position.x, updated.position.y, updated.position.z);
        updated.position.set(clamped.x, clamped.y, clamped.z);
        updated.userData.safePosition = updated.position.clone();
        // Same stale-selection guard as the drag-release handler above — see
        // its own comment. The typed-value path awaits the same
        // replaceMeshWithCrop model rebuild, so the same race applies here.
        if (selectedMeshes.has(updated)) trimControls.attach(updated);
        persistLayout();
        syncUpdate(updated);
        updateTrimLengthInput();
      } finally {
        endSceneMutation();
      }
    });
  });
}

// Colliding with other products (see resolveByAxis above) is a helpful
// default, not a hard rule — a builder might genuinely want a sign embedded
// in a wall, or a rug overlapping a table leg. Snap starts on; toggling it
// off skips collision resolution entirely, letting the selected item
// overlap anything freely until it's switched back on. #5556: the alignment
// assist (pink guides) is part of Snap too; it used to run with Snap off and
// held a brick off a dense wall of neighbours (see alignmentPolicy.js).
snapToggleBtn.classList.add('active');
snapToggleBtn.setAttribute('aria-pressed', 'true');
snapToggleBtn.addEventListener('click', () => {
  snapToSurfaces = !snapToSurfaces;
  if (!snapToSurfaces) { alignmentSnapState.x = null; alignmentSnapState.y = null; updateAlignmentGuides(null); } // #5556: the assist is part of Snap
  snapToggleBtn.classList.toggle('active', snapToSurfaces);
  snapToggleBtn.setAttribute('aria-pressed', String(snapToSurfaces));
});

export const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();

// Selection is always a set, even for the common "just tapped one thing"
// case — multi-select mode (below) just changes how a tap modifies it
// (replace vs. add/remove) rather than needing two entirely separate
// selection systems. The move/rotate gizmos can only ever attach to one
// object, so they're only shown when the set holds exactly one.
// #3929: tells the draw-call batching (src/build/batching.js) the moment an item is selected, so a drag
// starts on the item's own object and the batch stops drawing it in the same step.
class SelectionSet extends Set {
  add(mesh) {
    super.add(mesh);
    this.onAdd?.(mesh);
    return this;
  }
}
export const selectedMeshes = new SelectionSet();
export let multiSelectMode = false;

// #1945: an adjustable-size brush, shown only while multi-select is on,
// lets a swipe sweep up every placed item within a screen-space radius of
// the cursor rather than requiring the drag to pass exactly over each one
// — the "mass-selecting bricks in a wall is difficult" ask. Screen-space
// pixels (not a 3D-world radius) so the brush's own on-screen size (the
// indicator below) always matches what it actually sweeps regardless of
// zoom/distance, and the slider's range is a fixed, predictable pixel
// scale rather than one that behaves differently depending on camera
// distance from the current selection.
const multiselectBrushControlEl = document.getElementById('multiselect-brush-control');
const multiselectBrushSizeInput = document.getElementById('multiselect-brush-size-input');
const multiselectBrushSizeLabelEl = document.getElementById('multiselect-brush-size-label');
const multiselectBrushIndicatorEl = document.getElementById('multiselect-brush-indicator');
let multiselectBrushRadiusPx = Number(multiselectBrushSizeInput.value);

function updateBrushIndicatorSize() {
  const diameter = multiselectBrushRadiusPx * 2;
  multiselectBrushIndicatorEl.style.width = `${diameter}px`;
  multiselectBrushIndicatorEl.style.height = `${diameter}px`;
}
updateBrushIndicatorSize();

multiselectBrushSizeInput.addEventListener('input', () => {
  multiselectBrushRadiusPx = Number(multiselectBrushSizeInput.value);
  multiselectBrushSizeLabelEl.textContent = `${multiselectBrushRadiusPx}px`;
  updateBrushIndicatorSize();
});

// Follows the cursor/finger across the canvas, visible the whole time
// multi-select is on (not just mid-drag) — like an image editor's own
// eraser/brush cursor, so the builder can see and judge the brush's reach
// before committing to a drag, not just discover it after the fact.
renderer.domElement.addEventListener('pointermove', (event) => {
  if (!multiSelectMode) return;
  multiselectBrushIndicatorEl.classList.add('visible');
  multiselectBrushIndicatorEl.style.left = `${event.clientX}px`;
  multiselectBrushIndicatorEl.style.top = `${event.clientY}px`;
});
renderer.domElement.addEventListener('pointerleave', () => {
  multiselectBrushIndicatorEl.classList.remove('visible');
});

// Highlighting via emissive tint (an earlier approach) silently did nothing
// on builder-uploaded models: RealityScan/Sketchfab-style exports commonly
// bake lighting into the texture and mark the material unlit (glTF's
// KHR_materials_unlit), which GLTFLoader turns into a MeshBasicMaterial —
// a material with no `emissive` property at all. A bounding-box outline
// (THREE.BoxHelper) is a separate line object, not a material tweak, so it
// highlights any mesh regardless of material type. Green to match the
// higglehaven brand (--brand-green in index.html) rather than an arbitrary
// accent color.
const SELECTION_OUTLINE_COLOR = 0x6ca42e;
// #3324: the SET of selected meshes that should draw a highlight (mesh ->
// { hidden }); the boxes actually drawn live in selectionBoxes below, one per
// bundle (every member sharing a groupId) or loose item, not one per mesh.
const selectionOutlines = new Map();
// key (a groupId, or the mesh for a loose item) -> { helper: THREE.Box3Helper, fill: THREE.Mesh }
const selectionBoxes = new Map();

// A row of touching, identically-shaped items (a brick course, say) makes a
// wireframe-only outline ambiguous — the shared edge between a selected
// brick and its unselected neighbor looks the same either way. Adding a
// translucent fill over the selected item's own bounding volume (not just
// its edges) makes it unambiguous which volume is selected. The fill reuses
// a unit BoxGeometry and is rescaled/repositioned every frame (see animate)
// rather than rebuilding geometry, since BoxGeometry itself can't resize.
// Slightly padded larger than the helper's own box to avoid z-fighting
// against the item's own surface, which a same-size box would sit flush
// against.
const SELECTION_FILL_PADDING = 1.04;
const SELECTION_FILL_OPACITY = 0.45;
const selectionFillGeometry = new THREE.BoxGeometry(1, 1, 1);
const scratchBox = new THREE.Box3();
const scratchBoxSize = new THREE.Vector3();
const scratchBoxCenter = new THREE.Vector3();

export function addSelectionOutline(mesh) {
  if (selectionOutlines.has(mesh)) return;
  selectionOutlines.set(mesh, { hidden: false });
}

export function removeSelectionOutline(mesh) {
  selectionOutlines.delete(mesh);
}

// #3996: the loose items' boxes, drawn as one line mesh (every box's twelve edges) and one
// instanced mesh (every box's translucent fill). Built on first use, grown by doubling.
let looseSelectionBatch = null;
const looseFillMatrix = new THREE.Matrix4();

function buildLooseSelectionBatch(capacity) {
  const positions = new THREE.BufferAttribute(new Float32Array(capacity * BOX_EDGE_FLOATS), 3);
  positions.setUsage(THREE.DynamicDrawUsage);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', positions);
  const outline = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: SELECTION_OUTLINE_COLOR, toneMapped: false }));
  outline.frustumCulled = false;
  const fillMaterial = new THREE.MeshBasicMaterial({
    color: SELECTION_OUTLINE_COLOR, transparent: true, opacity: SELECTION_FILL_OPACITY, depthWrite: false,
  });
  const fill = new THREE.InstancedMesh(selectionFillGeometry, fillMaterial, capacity);
  fill.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  fill.frustumCulled = false;
  fill.count = 0;
  scene.add(outline);
  scene.add(fill);
  return { capacity, outline, fill };
}

function disposeLooseSelectionBatch(batch) {
  scene.remove(batch.outline);
  scene.remove(batch.fill);
  batch.outline.geometry.dispose();
  batch.outline.material.dispose();
  batch.fill.material.dispose();
  batch.fill.dispose();
}

function syncLooseSelectionBatch(boxes) {
  const count = boxes.length;
  if (count === 0) {
    if (looseSelectionBatch) {
      looseSelectionBatch.outline.visible = false;
      looseSelectionBatch.fill.visible = false;
    }
    return;
  }
  const capacity = batchCapacity(count, looseSelectionBatch?.capacity ?? 0);
  if (!looseSelectionBatch || capacity !== looseSelectionBatch.capacity) {
    if (looseSelectionBatch) disposeLooseSelectionBatch(looseSelectionBatch);
    looseSelectionBatch = buildLooseSelectionBatch(capacity);
  }
  const { outline, fill } = looseSelectionBatch;
  const positions = outline.geometry.getAttribute('position');
  const array = positions.array;
  for (let i = 0; i < count; i += 1) {
    const { min, max } = boxes[i];
    writeBoxEdges(array, i * BOX_EDGE_FLOATS, min.x, min.y, min.z, max.x, max.y, max.z);
    const sx = (max.x - min.x) * SELECTION_FILL_PADDING;
    const sy = (max.y - min.y) * SELECTION_FILL_PADDING;
    const sz = (max.z - min.z) * SELECTION_FILL_PADDING;
    looseFillMatrix.set(sx, 0, 0, (min.x + max.x) / 2, 0, sy, 0, (min.y + max.y) / 2, 0, 0, sz, (min.z + max.z) / 2, 0, 0, 0, 1);
    fill.setMatrixAt(i, looseFillMatrix);
  }
  positions.needsUpdate = true;
  outline.geometry.setDrawRange(0, count * BOX_EDGE_VERTICES);
  fill.count = count;
  fill.instanceMatrix.needsUpdate = true;
  outline.visible = true;
  fill.visible = true;
}

function createSelectionBox() {
  // Box3Helper reads its own mutable `box`, so one helper follows a whole
  // bundle's union bounds with no per-member geometry (BoxHelper, one per
  // mesh, is what an 863-brick wall used to cost).
  const helper = new THREE.Box3Helper(new THREE.Box3(), SELECTION_OUTLINE_COLOR);
  helper.frustumCulled = false;
  scene.add(helper);
  const fillMaterial = new THREE.MeshBasicMaterial({
    color: SELECTION_OUTLINE_COLOR,
    transparent: true,
    opacity: SELECTION_FILL_OPACITY,
    depthWrite: false,
  });
  const fill = new THREE.Mesh(selectionFillGeometry, fillMaterial);
  fill.frustumCulled = false;
  scene.add(fill);
  return { helper, fill, box: helper.box };
}

function disposeSelectionBox(entry) {
  scene.remove(entry.helper);
  entry.helper.geometry.dispose();
  entry.helper.material.dispose();
  scene.remove(entry.fill);
  entry.fill.material.dispose();
}

// #3324: reconciles the drawn boxes with the current selection and tracks
// the members' live bounds (a gizmo drag moves them every frame). One box
// per bundle plus one per loose item; a mesh being previewed elsewhere
// (the trim preview hides the real one) is left out of the union.
// #3689: the union of every drawn selection box, kept for the item card to anchor to.
const selectionBounds = new THREE.Box3();
function updateSelectionBoxes() {
  if (selectionOutlines.size === 0 && selectionBoxes.size === 0) return;
  const visibleMeshes = [];
  for (const [mesh, outline] of selectionOutlines) {
    if (!outline.hidden) visibleMeshes.push(mesh);
  }
  const plan = planSelectionBoxes(visibleMeshes);
  const live = new Set();
  const looseBoxes = [];
  for (const { key, members } of plan) {
    live.add(key);
    // #3996: a bundle keeps its own drawn box; every loose item's box goes into the two shared
    // batches below, so a big selection costs two draws, not two per item.
    const isBundle = typeof key === 'string';
    let entry = selectionBoxes.get(key);
    if (!entry) {
      entry = isBundle ? createSelectionBox() : { box: new THREE.Box3() };
      selectionBoxes.set(key, entry);
    }
    const unionBox = entry.box;
    unionBox.makeEmpty();
    for (const member of members) {
      scratchBox.setFromObject(member);
      unionBox.union(scratchBox);
    }
    if (isBundle) {
      unionBox.getSize(scratchBoxSize);
      unionBox.getCenter(scratchBoxCenter);
      entry.fill.scale.copy(scratchBoxSize).multiplyScalar(SELECTION_FILL_PADDING);
      entry.fill.position.copy(scratchBoxCenter);
    } else {
      looseBoxes.push(unionBox);
    }
  }
  syncLooseSelectionBatch(looseBoxes);
  for (const [key, entry] of selectionBoxes) {
    if (live.has(key)) continue;
    if (entry.helper) disposeSelectionBox(entry);
    selectionBoxes.delete(key);
  }
  selectionBounds.makeEmpty();
  for (const { box } of selectionBoxes.values()) selectionBounds.union(box);
}

// #3324: test-only hook (the window.__test* convention used throughout this
// file) -- how many selection boxes are drawn right now, with the bounds of
// each, so an e2e can assert "one box around a bundle", not just that the
// members are selected.
window.__testSelectionBoxes = () => {
  updateSelectionBoxes();
  return [...selectionBoxes.values()].map(({ box }) => ({
    min: [box.min.x, box.min.y, box.min.z],
    max: [box.max.x, box.max.y, box.max.z],
  }));
};
// #3996: how many objects the selection puts in the scene (each is a draw call), so an e2e can
// assert that a big selection of loose items costs two, not two per item.
window.__testSelectionDrawObjects = () => {
  updateSelectionBoxes();
  let objects = 0;
  for (const entry of selectionBoxes.values()) if (entry.helper) objects += 2;
  if (looseSelectionBatch?.outline.visible) objects += 2;
  return objects;
};

// #1950 (sub-issue of #1947): a second, independent highlight for placed
// items matching the active low-stock filter in Settings > Build --
// deliberately not reusing selectionOutlines above, since an item can be
// simultaneously selected AND low-stock-matching and the two states need
// to stack rather than collide. Same BoxHelper-plus-fill mechanism, for the
// same "works on any material, including unlit/baked builder-uploaded
// models" reasoning the comment above already explains -- just its own
// color (and its own Map) so the two never read as the same thing. Reuses
// selectionFillGeometry (a plain unit cube, rescaled per mesh below) rather
// than allocating a second identical buffer.
const LOW_STOCK_HIGHLIGHT_COLOR = 0xe08a1e;
const lowStockHighlights = new Map(); // mesh -> { helper: THREE.BoxHelper, fill: THREE.Mesh }

function addLowStockHighlight(mesh) {
  if (lowStockHighlights.has(mesh)) return;
  const helper = new THREE.BoxHelper(mesh, LOW_STOCK_HIGHLIGHT_COLOR);
  scene.add(helper);
  const fillMaterial = new THREE.MeshBasicMaterial({
    color: LOW_STOCK_HIGHLIGHT_COLOR,
    transparent: true,
    opacity: SELECTION_FILL_OPACITY,
    depthWrite: false,
  });
  const fill = new THREE.Mesh(selectionFillGeometry, fillMaterial);
  scene.add(fill);
  lowStockHighlights.set(mesh, { helper, fill });
}

export function removeLowStockHighlight(mesh) {
  const entry = lowStockHighlights.get(mesh);
  if (!entry) return;
  scene.remove(entry.helper);
  entry.helper.geometry.dispose();
  entry.helper.material.dispose();
  scene.remove(entry.fill);
  entry.fill.material.dispose();
  lowStockHighlights.delete(mesh);
}

// null = no active filter (nothing highlighted). Persisted at module scope
// (not just inside renderLowStockSection) so a freshly placed/undo-
// restored item picks up an already-active filter immediately via
// addInstanceToScene's own check below, and so the highlight survives
// closing the Settings modal entirely -- the whole point of #1950 is
// finding a matching item in the live 3D view without the list still open.
export let activeLowStockTemplateIds = null;
export function setActiveLowStockTemplateIds(value) {
  activeLowStockTemplateIds = value;
}
// Mirrors the currently-active filter thresholds so reopening Settings (or
// switching tabs and back) restores the same inputs instead of silently
// resetting to "Any" and clearing the highlight -- read back by
// renderLowStockSection's own input values above.
export let lowStockFilterMaxQty = null;
export let lowStockFilterMaxDays = null;
export function setLowStockFilterMaxQty(value) {
  lowStockFilterMaxQty = value;
}
export function setLowStockFilterMaxDays(value) {
  lowStockFilterMaxDays = value;
}

export function updateLowStockHighlights(templateIds) {
  activeLowStockTemplateIds = templateIds && templateIds.size > 0 ? templateIds : null;
  for (const mesh of productMeshes) {
    const matches = !!activeLowStockTemplateIds && activeLowStockTemplateIds.has(mesh.userData.template?.templateId);
    if (matches) addLowStockHighlight(mesh);
    else removeLowStockHighlight(mesh);
  }
}

// #1950: test-only hook (the window.__test* convention already used
// throughout this file for otherwise-unreachable 3D scene state, e.g.
// __testProductScreenPositions) -- exposes which currently-placed
// instances have the low-stock highlight applied right now.
window.__testLowStockHighlightedInstanceIds = () => [...lowStockHighlights.keys()].map((mesh) => mesh.userData.instanceId);

// #2342: the hook above reads instanceId off the Map's own mesh keys, so it
// can't by itself distinguish a correctly-tracked live mesh from a stale,
// already-disposed one left behind by a swap (e.g. replaceMeshWithCrop)
// that skipped transferring the highlight -- both report the same
// instanceId. This checks the *live* mesh for a given instanceId (the one
// actually in productMeshes right now) is the one lowStockHighlights
// tracks, and the total entry count, so a test can catch either failure
// mode: wrong mesh tracked, or an orphaned entry nothing ever cleans up.
window.__testLowStockHighlightTracksLiveMesh = (instanceId) => {
  const live = productMeshes.find((mesh) => mesh.userData.instanceId === instanceId);
  return !!live && lowStockHighlights.has(live);
};
window.__testLowStockHighlightCount = () => lowStockHighlights.size;

// #2068: grayed-out placeholder markers for sold-out products that used to be
// placed on this landlet. Unlike lowStockHighlights above (which decorates
// an EXISTING, still-live mesh), there's no live instance left to attach
// to here -- each marker gets its own standalone ghost box at its own
// recorded position instead, keyed by markerId rather than by mesh.
const SOLD_OUT_MARKER_COLOR = 0x888888;
const soldOutMarkerMeshes = new Map(); // markerId -> THREE.Mesh
// Build-mode-only state, same "nothing to show once the scene is torn
// down" reasoning activeLowStockTemplateIds' own comment gives -- reset
// alongside it at both of Build mode's own exits (enterShopMode/
// enterSellMode below) so re-entering Build later starts clean rather than
// silently reapplying a stale toggle with no meshes behind it yet.
export let showSoldOutMarkers = false;
export let soldOutMarkers = []; // the list renderSoldOutMarkersSection last fetched
export function setShowSoldOutMarkers(value) {
  showSoldOutMarkers = value;
}
export function setSoldOutMarkers(value) {
  soldOutMarkers = value;
}

function addSoldOutMarkerMesh(marker) {
  if (soldOutMarkerMeshes.has(marker.markerId)) return;
  // #4201: the marker is the sold-out item itself as a ghost (its model, translucent), with an outline of the
  // template's size while the model loads. marker.x/y/z is the item's own last-recorded, pre-elevation position
  // (same convention every live instance's x/y/z uses) -- #2871: it lives in landletElevationGroup so it
  // rises/sinks with the real ground the same way a still-live instance at that spot would.
  const template = findTemplate(marker.templateId);
  const dims = template?.dimensions;
  const mesh = ghostOutline(dims?.width || 1, dims?.depth || 1, dims?.height || 1);
  mesh.position.set(marker.x, marker.y, marker.z || (dims?.height || 1) / 2);
  tagGhost(mesh, 'markerId', marker.markerId);
  mesh.userData.ghostKind = 'outline';
  mesh.userData.ghostHeight = dims?.height || 1;
  landletElevationGroup.add(mesh);
  soldOutMarkerMeshes.set(marker.markerId, mesh);
  if (!template) addGhostName(mesh, marker.templateName, mesh.userData.ghostHeight);
  upgradeGhost(soldOutMarkerMeshes, marker.markerId, 'markerId', template, {
    x: marker.x, y: marker.y, z: marker.z || (dims?.height || 1) / 2, rotation: null, scale: 1, crop: null, label: null,
  }, ghostGeneration, marker.templateName);
}

export function removeSoldOutMarkerMesh(markerId) {
  const mesh = soldOutMarkerMeshes.get(markerId);
  if (!mesh) return;
  disposeGhost(mesh);
  soldOutMarkerMeshes.delete(markerId);
}

export function clearSoldOutMarkerMeshes() {
  clearRemovedGhostMeshes();
  for (const markerId of [...soldOutMarkerMeshes.keys()]) removeSoldOutMarkerMesh(markerId);
}

// #4201: items taken off the lándlet (a suspended or removed seller's
// products) are drawn as the same grayed ghosts, where they stood, under the
// same switch. A ghost is only ever a mesh in landletElevationGroup: never in
// productMeshes, so it cannot be selected, moved, bundled or saved.
// A ghost is the item itself (#4201, "Everything built is always shown as itself"): the product's own model, a
// little translucent and desaturated so it cannot be taken for a live item. The outline stands in while the model
// loads and for good when it cannot (the product's file or template is gone).
const GHOST_OPACITY = 0.4;
const GHOST_DESATURATE = 0.4;
let ghostGeneration = 0; // bumped on every rebuild, so a model that arrives late for an old build is dropped

function ghostOutline(width, depth, height) {
  const group = new THREE.Group();
  const box = new THREE.BoxGeometry(width, depth, height);
  const lines = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({
    color: SOLD_OUT_MARKER_COLOR, transparent: true, opacity: 0.7, depthWrite: false,
  }));
  // An invisible solid so a tap lands on the ghost (a line is a hair to hit).
  const hit = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ visible: false }));
  for (const part of [lines, hit]) { part.userData.ghostOwnsGeometry = true; part.userData.ghostMaterial = true; }
  group.add(lines, hit);
  return group;
}

// The outline's name (#4201 item 4): when the model cannot be drawn the builder still sees what used to stand
// here. A small camera-facing label at the top of the outline, drawn on a canvas.
function addGhostName(outline, name, height) {
  if (!name || outline.userData.ghostNamed || typeof document === 'undefined') return;
  const canvas2d = document.createElement('canvas');
  canvas2d.width = 512;
  canvas2d.height = 96;
  const ctx = canvas2d.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = 'rgba(250, 240, 199, 0.88)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(4, 4, 504, 88, 24); else ctx.rect(4, 4, 504, 88);
  ctx.fill();
  ctx.fillStyle = '#2b2b2b';
  ctx.font = '600 40px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const text = name.length > 26 ? `${name.slice(0, 25)}…` : name;
  ctx.fillText(text, 256, 50, 488);
  const texture = new THREE.CanvasTexture(canvas2d);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
  sprite.scale.set(1.6, 0.3, 1);
  sprite.position.set(0, 0, height / 2 + 0.3);
  sprite.userData.ghostMaterial = true;
  sprite.userData.ghostOwnsTexture = true;
  // A tap on the name is a tap on the ghost.
  for (const key of ['removedSnapshotId', 'markerId']) if (outline.userData[key] !== undefined) sprite.userData[key] = outline.userData[key];
  outline.add(sprite);
  outline.userData.ghostNamed = true;
}

// Makes a built model read as "not live": every material is its own copy (the model cache shares them),
// pulled toward grey and see-through, never writing depth so it cannot hide what is behind it.
function ghostify(object) {
  const grey = new THREE.Color(0x888888);
  object.traverse((child) => {
    if (!child.material) return;
    const swap = (material) => {
      const copy = material.clone();
      if (copy.color) copy.color.lerp(grey, GHOST_DESATURATE);
      copy.transparent = true;
      copy.opacity = GHOST_OPACITY;
      copy.depthWrite = false;
      return copy;
    };
    child.material = Array.isArray(child.material) ? child.material.map(swap) : swap(child.material);
    child.userData.ghostMaterial = true;
  });
  return object;
}

function tagGhost(object, key, value) {
  object.userData[key] = value;
  object.traverse((child) => { child.userData[key] = value; });
}

// Frees only what a ghost made itself: its outline's geometry and every material copy. A model's geometry and
// textures belong to the cache that loaded it and are shared with live items.
function disposeGhost(object) {
  landletElevationGroup.remove(object);
  object.traverse((child) => {
    if (child.userData.ghostOwnsGeometry) child.geometry?.dispose?.();
    if (child.userData.ghostOwnsTexture) child.material?.map?.dispose?.();
    if (child.userData.ghostMaterial) for (const material of [].concat(child.material || [])) material.dispose?.();
  });
}

// Builds the item's own model for `placement` ({ x, y, z, rotation, scale, crop, label }) from `template`, or
// null when there is none or it will not load.
async function buildGhostModel(template, placement) {
  if (!template) return null;
  try {
    const object = await createMeshForInstance({
      templateId: template.templateId,
      x: placement.x, y: placement.y, z: placement.z,
      rotationX: placement.rotation?.x ?? 0, rotationY: placement.rotation?.y ?? 0, rotationZ: placement.rotation?.z ?? 0,
      scale: placement.scale, crop: placement.crop, label: placement.label,
    }, template);
    return object ? ghostify(object) : null;
  } catch {
    return null;
  }
}

// Swaps a ghost's outline for the item's model once it has loaded, unless the ghosts were rebuilt meanwhile.
function upgradeGhost(map, key, tagKey, template, placement, generation, name = null) {
  buildGhostModel(template, placement).then((model) => {
    const outline = map.get(key);
    if (generation !== ghostGeneration || !outline) {
      if (model) disposeGhost(model);
      return;
    }
    if (!model) {
      // No model to show for it: the outline carries its name, so the builder still sees what it was.
      addGhostName(outline, name, outline.userData.ghostHeight ?? 1);
      return;
    }
    model.position.copy(outline.position);
    model.rotation.copy(outline.rotation);
    tagGhost(model, tagKey, key);
    model.userData.ghostKind = 'model';
    landletElevationGroup.add(model);
    disposeGhost(outline);
    map.set(key, model);
  });
}

const removedGhostMeshes = new Map(); // snapshotId -> THREE.Object3D
let removedGhostSlots = [];

function clearRemovedGhostMeshes() {
  ghostGeneration += 1;
  for (const mesh of removedGhostMeshes.values()) disposeGhost(mesh);
  removedGhostMeshes.clear();
}

function addRemovedGhostMesh(slot) {
  if (removedGhostMeshes.has(slot.snapshotId) || slot.landletId !== currentLandletId) return;
  const dims = slot.template?.dimensions ?? findTemplate(slot.templateId)?.dimensions;
  const scale = typeof slot.scale === 'number' && slot.scale > 0 ? slot.scale : 1;
  const mesh = ghostOutline((dims?.width || 1) * scale, (dims?.depth || 1) * scale, (dims?.height || 1) * scale);
  mesh.position.set(slot.position.x ?? 0, slot.position.y ?? 0, slot.position.z ?? 0.5);
  if (slot.rotation) mesh.rotation.set(slot.rotation.x, slot.rotation.y, slot.rotation.z);
  tagGhost(mesh, 'removedSnapshotId', slot.snapshotId);
  mesh.userData.ghostKind = 'outline';
  mesh.userData.ghostHeight = (dims?.height || 1) * scale;
  landletElevationGroup.add(mesh);
  removedGhostMeshes.set(slot.snapshotId, mesh);
  const template = slot.template ?? findTemplate(slot.templateId);
  if (!template) addGhostName(mesh, slot.templateName, mesh.userData.ghostHeight); // nothing to wait for: its name now
  upgradeGhost(removedGhostMeshes, slot.snapshotId, 'removedSnapshotId', template, {
    x: slot.position.x, y: slot.position.y, z: slot.position.z, rotation: slot.rotation, scale: slot.scale, crop: slot.crop, label: slot.label,
  }, ghostGeneration, slot.templateName);
}

function applyRemovedGhostVisibility() {
  clearRemovedGhostMeshes();
  if (!showSoldOutMarkers) return;
  for (const slot of removedGhostSlots) addRemovedGhostMesh(slot);
}
setPendingSlotsListener((slots) => {
  removedGhostSlots = slots;
  applyRemovedGhostVisibility();
});
// The ghost under the pointer (the raycaster is already aimed), unless a placed item is nearer.
export function removedGhostUnderRay() {
  if (removedGhostMeshes.size === 0) return null;
  const ghostHit = raycaster.intersectObjects([...removedGhostMeshes.values()], true)[0];
  if (!ghostHit) return null;
  const productHit = raycaster.intersectObjects(productMeshes, true)[0];
  if (productHit && productHit.distance < ghostHit.distance) return null;
  return ghostHit.object.userData.removedSnapshotId ?? null;
}
// Where a ghost sits on screen, for the e2e that taps it.
window.__testRemovedGhostScreenPos = (snapshotId) => {
  const mesh = removedGhostMeshes.get(snapshotId);
  if (!mesh) return null;
  const point = mesh.getWorldPosition(new THREE.Vector3()).project(camera);
  const rect = canvas.getBoundingClientRect();
  return { x: rect.left + ((point.x + 1) / 2) * rect.width, y: rect.top + ((1 - point.y) / 2) * rect.height };
};
window.__testRemovedGhostIds = () => [...removedGhostMeshes.keys()];
// 'model' once a ghost is the product's own model, 'outline' while it loads or when it cannot (e2e).
// e2e: feeds the ghosts a slot as if the server had listed it (for a slot whose template is gone).
window.__testSetRemovedGhostSlots = (slots) => { removedGhostSlots = slots; applyRemovedGhostVisibility(); };
window.__testGhostNames = () => [...removedGhostMeshes.values()].map((m) => Boolean(m.userData.ghostNamed));
window.__testGhostKinds = () => ({
  removed: [...removedGhostMeshes.values()].map((m) => m.userData.ghostKind),
  soldOut: [...soldOutMarkerMeshes.values()].map((m) => m.userData.ghostKind),
});

// Reconciles the 3D scene with showSoldOutMarkers/soldOutMarkers -- called
// whenever either changes (the toggle flips, or a fresh list just loaded).
export function applySoldOutMarkerVisibility() {
  clearSoldOutMarkerMeshes();
  applyRemovedGhostVisibility();
  if (!showSoldOutMarkers) return;
  for (const marker of soldOutMarkers) addSoldOutMarkerMesh(marker);
}

// #2068: same window.__test* convention as __testLowStockHighlightedInstanceIds
// above -- exposes which sold-out markers are currently rendered as ghost
// boxes, for e2e coverage that can't otherwise inspect the 3D scene.
window.__testSoldOutMarkerMeshIds = () => [...soldOutMarkerMeshes.keys()];

// Reconciles every visible bit of "what's selected" UI (highlight already
// applied by the caller — this only handles text/panels/gizmo) with the
// current selectedMeshes set. Called after any change to that set.
const OUTSIDE_NOTICE = 'Part of this is off your lándlet. Move it back to keep editing it.';
let outsideNoticeShown = false;
function meshIsOffOutline(mesh) {
  const outline = getBuildOutline();
  if (!outline) return false;
  const { width, depth } = meshDimensions(mesh);
  return !itemLegalAt(outline, { width, depth, rotationZ: mesh.rotation.z }, mesh.position.x, mesh.position.y, mesh.position.z, footprintScaleAtHeight);
}
let sharedBundleNamesRequestedAt = 0;
export function updateSelectionUI() {
  // #3328: edit mode ends as soon as nothing from the bundle is selected.
  if (editingGroupId && ![...selectedMeshes].some((mesh) => mesh.userData.groupId === editingGroupId)) {
    endBundleEditSession();
  }
  if (measureMode) {
    // Measure is its own exclusive mode (see exitMeasureMode) — the gizmo
    // stays fully detached and hidden the whole time it's on, the same
    // hand-off multiSelectMode gets below, but productInfoEl is left alone
    // here since Measure manages its own status text (see updateMeasureInfo
    // and handleMeasureClick) rather than a plain selection summary. The
    // selection itself (and its highlight) is untouched, exactly like
    // multiSelectMode below, so whatever was selected before Measure was
    // turned on is still selected once it's turned back off.
    modeControlsEl.classList.remove('visible');
    hideItemCard();
    trimLengthControlEl.classList.remove('visible');
    translateControls.detach();
    rotateControls.detach();
    trimControls.detach();
    return;
  }
  const count = selectedMeshes.size;
  // #4198: something saved off the lándlet's outline (before the outline was enforced) keeps loading and can be
  // selected; say so, and that moving it back is what lets it be edited. Cleared once nothing selected is off.
  const offOutline = [...selectedMeshes].some(meshIsOffOutline);
  if (offOutline) {
    outsideNoticeShown = true;
    showSelectionActionStatus(OUTSIDE_NOTICE);
  } else if (outsideNoticeShown) {
    outsideNoticeShown = false;
    if (selectionActionStatusTextEl.textContent === OUTSIDE_NOTICE) showSelectionActionStatus('');
  }
  if (count === 0) {
    showSelectionActionStatus('');
    setProductInfo('');
    hideItemCard();
    modeControlsEl.classList.remove('visible');
    trimLengthControlEl.classList.remove('visible');
    translateControls.detach();
    rotateControls.detach();
    trimControls.detach();
    return;
  }
  // #1946 (owner correction): a builder selecting a test/demo model needs
  // the same "not a real product" disclosure a shopper gets from
  // productInfoText's own isTestModel note — this pill only ever shows a
  // bare name today (no price/metadata disclosures at all), so there's no
  // existing multi-note pattern to extend, just this one flag.
  let singleSelectionInfo = '';
  if (count === 1) {
    const template = [...selectedMeshes][0].userData.template;
    singleSelectionInfo = template.isTestModel ? `${template.name} (Testing Model — not a real product)` : template.name;
  }
  // #3689/#3573: the name is the item card's title now, beside the item; the pill
  // at the top of the screen is left for Measure and Copy's confirmations.
  setProductInfo('');
  // #4335: exactly one bundle is one item to the builder ("a placed bundle is one item"), so its card says so rather
  // than counting its members. While a bundle is being edited its members are the selection and are counted.
  const wholeBundle = count > 1 && !editingGroupId && isSingleBundleSelection();
  // #4859: a placed copy of a bundle the builder saved is titled with its saved name, so several saved bundles
  // (a reading corner, a fence) can be told apart; an unsaved bundle, or one saved by another builder, stays "Bundle".
  const savedBundleName = wholeBundle ? savedBundleNames.get(selectedBundleInfo()?.bundleId) : null;
  // #4859: a copy of another builder's shared bundle is not in the list of this builder's own; read the shared names (at most once a minute, best effort, the card says "Bundle" until they arrive) and repaint the card.
  const unnamedBundleId = wholeBundle && !savedBundleName ? selectedBundleInfo()?.bundleId : null;
  if (unnamedBundleId && Date.now() - sharedBundleNamesRequestedAt > 60000) {
    sharedBundleNamesRequestedAt = Date.now();
    fetchSharedBundles().then(() => { if (savedBundleNames.has(unnamedBundleId)) updateSelectionUI(); }).catch(() => { sharedBundleNamesRequestedAt = 0; });
  }
  // #5286: one placed product (not a bundle, not scenery) shows its seller's own photos behind More, as Shop's card does.
  const photoTemplate = count === 1 ? [...selectedMeshes][0].userData.template : null;
  showItemCard(count === 1 ? singleSelectionInfo : (wholeBundle ? (savedBundleName || 'Bundle') : `${count} products selected`), { passThrough: multiSelectMode, photoTemplate: photoTemplate?.templateId && photoTemplate.sellerId ? photoTemplate : null, viewTemplate: photoTemplate?.templateId ? photoTemplate : null });
  modeControlsEl.classList.add('visible');
  const singleMesh = count === 1 ? [...selectedMeshes][0] : null;
  refreshCardNumbers(singleMesh);
  modeTrimBtn.disabled = !singleMesh || !extensibleAxes(singleMesh.userData.template);
  // #3574 -- a mode this item cannot use is left out, not greyed (the "gone when not needed" rule).
  modeTrimBtn.hidden = modeTrimBtn.disabled;
  // Community sign (docs/API.md's "Community signs") only makes sense for
  // one specific placed object at a time, same reasoning as Trim above.
  // #4336 (#3574: a control a person can only be refused is left out): it is hidden, not greyed, for a
  // multi-item selection; the comment that said "disabled so the row does not reflow" predates #3574.
  communitySignBtn.disabled = !singleMesh;
  communitySignBtn.hidden = communitySignBtn.disabled;
  const isCommunitySign = !!singleMesh?.userData.isCommunitySign;
  communitySignBtn.classList.toggle('active', isCommunitySign);
  communitySignBtn.setAttribute('aria-pressed', String(isCommunitySign));
  // Once flagged, this same button opens the Manage Posts panel instead of
  // un-flagging directly (see its own click handler) — the label makes
  // that click destination explicit rather than reading like a second
  // identical toggle. #3576: the on-label is deliberately no wider than
  // the off-label (index.html's data-width-sizer reserves the off-label's
  // width), so flipping the toggle never re-wraps the selection toolbar.
  communitySignBtn.textContent = singleMesh?.userData.isCommunitySign ? 'Sign ✓ Manage' : 'Community sign';
  // #5025: a sign's notes are one tap from its card, not three; drawn only for an item that is a sign.
  itemCardNotesBtn.hidden = !isCommunitySign;
  // #5026 leaf b: the writing choices, drawn only for a sign; Size says which size it is on now.
  itemCardSignFaceBtn.hidden = !isCommunitySign;
  itemCardSignSizeBtn.hidden = !isCommunitySign;
  itemCardSignLetteringBtn.hidden = !isCommunitySign;
  itemCardSignColourBtn.hidden = !isCommunitySign;
  if (isCommunitySign) {
    itemCardSignSizeBtn.textContent = `Size: ${signSizeLabel(singleMesh.userData.signStyle)}`;
    itemCardSignLetteringBtn.textContent = `Lettering: ${signLetteringLabel(singleMesh.userData.signStyle)}`;
    itemCardSignColourBtn.textContent = `Colour: ${signColourLabel(singleMesh.userData.signStyle)}`;
  }
  // #5025: the count on that button is read by src/build/metadataModals.js (it imports this module, so the two talk by event, not import).
  if (isCommunitySign) document.dispatchEvent(new CustomEvent('hh-sign-card-opened', { detail: { mesh: singleMesh } }));
  // Community calendar (docs/API.md's "Community calendar") — same
  // reasoning and same toggle-then-manage button design as Community sign
  // just above, independent of it.
  communityCalendarBtn.disabled = !singleMesh;
  communityCalendarBtn.hidden = communityCalendarBtn.disabled; // #4336
  const isCommunityCalendar = !!singleMesh?.userData.isCommunityCalendar;
  communityCalendarBtn.classList.toggle('active', isCommunityCalendar);
  communityCalendarBtn.setAttribute('aria-pressed', String(isCommunityCalendar));
  communityCalendarBtn.textContent = singleMesh?.userData.isCommunityCalendar ? 'Calendar ✓ Manage' : 'Community calendar';
  // Backup chain (#2050/#2051): every placed instance can have one, not
  // just flagged ones, so this is a plain "open the manage panel" button —
  // same single-selection-only gating as Trim/Community sign/Calendar
  // above, but no toggle/active state of its own to reflect.
  backupChainBtn.disabled = !singleMesh;
  backupChainBtn.hidden = backupChainBtn.disabled; // #4336
  // #2764: Group needs 2+ items to form anything; Ungroup needs the
  // selection to include at least one already-grouped item (every member
  // of that group is in the selection too, per selectOnly/toggleInSelection's
  // own expansion above, so this always targets a whole group).
  // #4335: a selection that is already exactly one bundle has nothing to bundle either (Bundle would change nothing).
  groupBtn.disabled = count < 2 || (!editingGroupId && isSingleBundleSelection());
  // #3574 -- nothing to bundle with one item: leave the control out.
  groupBtn.hidden = groupBtn.disabled;
  ungroupBtn.disabled = ![...selectedMeshes].some((mesh) => mesh.userData.groupId);
  // #3574 -- nothing to unbundle in the selection: leave the control out.
  ungroupBtn.hidden = ungroupBtn.disabled;
  syncBundleEditUI();
  if (multiSelectMode) {
    // Multi-Select and the ring and the drag from an item are sibling tools, not simultaneous
    // ones — the gizmo stays hidden the whole time multi-select is on, so it can't clutter (or steal a
    // drag from) the exact view a builder needs clear while tapping/swiping across items. Tapping
    // Trim (or turning multi-select off) brings the selection's own tools back.
    modeTrimBtn.classList.remove('active');
    modeTrimBtn.setAttribute('aria-pressed', 'false');
    trimLengthControlEl.classList.remove('visible');
    translateControls.detach();
    rotateControls.detach();
    trimControls.detach();
    return;
  }
  // One item keeps whichever of the ring and Trim it was on; anything else is the plain ring (a bundle) or
  // nothing (an arbitrary several), and a drag from the item moves either.
  setGizmoMode(count === 1 ? currentGizmoMode : 'select');
}

// #3325: true when the selection is exactly one bundle (2+ items that all
// share one groupId) -- the only multi-item selection Rotate applies to.
function isSingleBundleSelection() {
  if (selectedMeshes.size < 2) return false;
  const [first] = selectedMeshes;
  const id = first.userData.groupId;
  if (!id) return false;
  for (const mesh of selectedMeshes) if (mesh.userData.groupId !== id) return false;
  return true;
}

setItemCardCloseHandler(() => {
  clearSelection();
  updateSelectionUI();
});

export function clearSelection() {
  for (const mesh of selectedMeshes) removeSelectionOutline(mesh);
  selectedMeshes.clear();
}

// #2764: every other currently-loaded mesh sharing `mesh`'s own groupId
// (itself, included) — a plain [mesh] for an ungrouped item (groupId
// null), which lets selectOnly/toggleInSelection below call this
// unconditionally rather than branching on whether mesh is grouped at all.
// Looked up fresh on every call (not cached) since productMeshes/each
// mesh's own userData.groupId can change between selections (a Group/
// Ungroup action, or a different landlet's instances loading in).
function groupMembers(mesh) {
  if (!mesh.userData.groupId) return [mesh];
  // #3328: inside edit mode the open bundle's members are picked one by one.
  if (mesh.userData.groupId === editingGroupId) return [mesh];
  return productMeshes.filter((other) => other.userData.groupId === mesh.userData.groupId);
}

// Single-select: replaces the whole selection with just this one item (or
// clears it, for `mesh === null`) — the ordinary tap-a-product behavior,
// used whether or not multi-select mode happens to be on (e.g. right after
// a fresh placement). #2764: when the tapped item is part of a persisted
// group, the whole group is selected together, not just the tapped item —
// selecting any one member selects/moves the whole group.
export function selectOnly(mesh) {
  const targetMeshes = mesh ? groupMembers(mesh) : [];
  if (selectedMeshes.size === targetMeshes.length && targetMeshes.every((m) => selectedMeshes.has(m))) return;
  clearSelection();
  for (const target of targetMeshes) {
    selectedMeshes.add(target);
    addSelectionOutline(target);
  }
  updateSelectionUI();
}

// Multi-select: adds or removes just this one item (and, #2764, every other
// member of its group, if it has one), leaving the rest of the selection
// alone. Expanding here too (not just in selectOnly above) keeps the
// invariant that the active selection is always a union of whole groups —
// without it, a builder could use multi-select to pick out a strict subset
// of an existing group, which Group (see its own worker-side comment)
// isn't designed to split cleanly.
export function toggleInSelection(mesh) {
  // #3328: multi-selecting something outside the open bundle leaves edit mode.
  if (editingGroupId && mesh.userData.groupId !== editingGroupId) {
    endBundleEditSession();
    clearSelection();
  }
  const members = groupMembers(mesh);
  const nowSelected = !selectedMeshes.has(mesh);
  for (const member of members) {
    if (nowSelected) {
      if (!selectedMeshes.has(member)) {
        selectedMeshes.add(member);
        addSelectionOutline(member);
      }
    } else if (selectedMeshes.has(member)) {
      selectedMeshes.delete(member);
      removeSelectionOutline(member);
    }
  }
  updateSelectionUI();
}

// Centroid of the current selection, used to pivot the camera around a
// multi-item selection the same way it already does for a single item.
function getSelectionPivot() {
  if (selectedMeshes.size === 0) return null;
  const centroid = new THREE.Vector3();
  for (const mesh of selectedMeshes) centroid.add(mesh.position);
  return centroid.divideScalar(selectedMeshes.size);
}

// #3324: where the move gizmo sits for a multi-item selection -- the centre
// of the selection's own bounding box, which for a single bundle is the
// centre of the one box drawn around it. (getSelectionPivot's centroid of
// member positions is kept for the camera tween and paste anchor, which want
// that point, and is skewed by wherever the densest cluster of members is.)
const scratchPivotBox = new THREE.Box3();
const scratchMemberBox = new THREE.Box3();
function getSelectionBoundsCentre() {
  scratchPivotBox.makeEmpty();
  for (const mesh of selectedMeshes) {
    scratchMemberBox.setFromObject(mesh);
    scratchPivotBox.union(scratchMemberBox);
  }
  return scratchPivotBox.isEmpty() ? getSelectionPivot() : scratchPivotBox.getCenter(new THREE.Vector3());
}

multiSelectBtn.addEventListener('click', () => {
  exitMeasureMode();
  multiSelectMode = !multiSelectMode;
  multiSelectBtn.classList.toggle('active', multiSelectMode);
  multiSelectBtn.setAttribute('aria-pressed', String(multiSelectMode));
  multiselectBrushControlEl.classList.toggle('visible', multiSelectMode);
  if (!multiSelectMode) multiselectBrushIndicatorEl.classList.remove('visible');
  // One-finger drag is repurposed as a selection swipe while multi-select
  // is on (see the swipe-select handlers below) instead of orbiting the
  // camera — two-finger pan/pinch-zoom are untouched.
  controls.enableRotate = !multiSelectMode;
  // Whatever's already selected carries into (and out of) multi-select
  // rather than being cleared — toggling multi-select on with an item
  // already selected (from a single tap) lets the builder immediately
  // start adding more to it instead of losing that first item and having
  // to reselect it. Symmetric with the ring's and the drag's own hand-off, which act
  // on whatever was already selected when leaving multi-select (see
  // updateSelectionUI's multiSelectMode branch, which is what actually
  // hides the gizmo while this is true).
  updateSelectionUI();
});

measureBtn.addEventListener('click', () => {
  exitMultiSelectMode();
  measureMode = !measureMode;
  measureBtn.classList.toggle('active', measureMode);
  measureBtn.setAttribute('aria-pressed', String(measureMode));
  if (measureMode) {
    // Same swallowed-tap problem as enterPlacementMode's own exitMeasureMode
    // call above, reached from the other direction (#422): a placement
    // already pending (Add Item/Paste) when Measure turns on would
    // otherwise sit there un-cancelable, since the canvas click handler
    // always checks Measure first and swallows every tap into it.
    if (pendingPlacement) cancelPlacementMode();
    updateSelectionUI(); // hides the gizmo panel; see its own measureMode branch
    updateMeasureInfo();
  } else {
    clearMeasurement();
    updateSelectionUI();
  }
});

deleteBtn.addEventListener('click', () => {
  // #402: bail out (rather than mutate productMeshes) while another
  // mutating action (Undo/Redo, a trim commit, Paste, tap-to-place) is
  // still mid-flight — this handler is otherwise fully synchronous, so it
  // never needs to *hold* the gate itself, only check it.
  if (selectedMeshes.size === 0 || sceneMutationBusy) return;
  pushUndoSnapshot();
  const meshes = [...selectedMeshes];
  const instanceIds = meshes.map((mesh) => mesh.userData.instanceId);
  clearSelection();
  updateSelectionUI();
  for (const mesh of meshes) deleteInstance(mesh, { sync: false, persist: false });
  persistLayout();
  syncBatchDelete(instanceIds);
});

// #2764: Group/Ungroup aren't wired into Undo/Redo (unlike Delete above) —
// captureSnapshot/restoreSnapshot round-trip position/rotation/crop/scale,
// not arbitrary userData, and teaching them to also carry groupId is more
// than this leaf's own scope ("core schema + actions") asks for. Left as a
// follow-up for whoever revisits this, same as #2763's other explicitly
// open owner-judgment items.
// Feedback is the same brief press-flash copyBtn's own handler uses (see
// its comment), not a delayed setProductInfo message like Save bundle's —
// unlike Copy, forming/dissolving a group is a real persisted state change
// that Ungroup/Group's own enabled state needs to reflect the instant it
// lands, so updateSelectionUI() runs synchronously right after, not behind
// a setTimeout that would leave the toolbar briefly out of sync with what
// just happened.
groupBtn.addEventListener('click', async () => {
  if (selectedMeshes.size < 2 || sceneMutationBusy) return;
  showSelectionActionStatus('');
  groupBtn.disabled = true;
  try {
    // #3264: item ids are minted here and reach the server asynchronously, so
    // grouping right after placing would name ids it has not stored yet (a
    // 404). Let the pending saves land first; say so if they take too long.
    if (!(await waitForSyncsToSettle(GROUP_SAVE_WAIT_MS))) {
      showSelectionActionStatus('Still saving your products. Try Bundle again in a moment.');
      return;
    }
    // The selection may have changed while waiting.
    if (selectedMeshes.size < 2 || sceneMutationBusy) return;
    const meshes = [...selectedMeshes];
    const instanceIds = meshes.map((mesh) => mesh.userData.instanceId);
    syncsInFlight += 1; // #3101: a refocus reconcile must not land mid-request
    try {
      const { groupId, bundleId } = await groupInstancesRemote(instanceIds);
      for (const mesh of meshes) {
        mesh.userData.groupId = groupId;
        mesh.userData.bundleId = bundleId; // #3327: a fresh Group is an unlinked bundle instance
      }
      groupBtn.classList.add('pressed');
      setTimeout(() => groupBtn.classList.remove('pressed'), 150);
      // #4694: the three items just became ONE bundle, and one item is chosen like any other, so the
      // sweep-select mode ends here. Left on, the new bundle showed no rings or arrows and the multi-select
      // card (a Brush slider, no Copy or Delete) until the builder found Tools > Multi-Select and turned
      // it off, with nothing saying that was why ("In Build, the handles are on the thing and all of them
      // at once", 2026-11-26).
      exitMultiSelectMode();
    } catch (err) {
      console.error('Could not group selection:', err);
      showSelectionActionStatus(`Couldn't bundle these products. ${err.message || 'Try again.'}`);
    } finally {
      syncSettled();
    }
  } finally {
    updateSelectionUI();
  }
});

// ---- #3328: edit mode for a bundle -------------------------------------
// A selected bundle is one unit (leaf 1). Edit opens it: members select
// individually and the single-item tools apply. Done, Escape, or selecting
// something else returns to the unit. Opening a *linked* bundle (one saved
// as a template) is creator-only and confirmed first; see bundleEdit.js.
// #3329 (leaf 6/7): leaving edit mode on a linked bundle saves what changed
// to the template, and the server re-lays every other copy (and tells their
// builders). See syncBundleTemplate.
let editingGroupId = null;
let editBaseline = null; // { groupId, bundleId, items } as the bundle looked when Edit opened
let bundleSyncChain = Promise.resolve();
const ownBundleIds = new Set(); // bundles this builder saved
const checkedBundleIds = new Set(); // bundleIds already resolved against that list
let ownBundlesLoading = null;
const acknowledgedBundleIds = new Set(); // confirmed this session

function loadOwnBundles() {
  if (!ownBundlesLoading) {
    ownBundlesLoading = fetchBundles()
      .then((bundles) => { for (const b of bundles) ownBundleIds.add(b.bundleId); })
      .finally(() => { ownBundlesLoading = null; });
  }
  return ownBundlesLoading;
}

// true / false once known, null while the list hasn't answered for this id.
function creatorOfBundle(bundleId) {
  if (ownBundleIds.has(bundleId)) return true;
  if (checkedBundleIds.has(bundleId)) return false;
  return null;
}

function selectedBundleInfo() {
  if (!isSingleBundleSelection() && !editingGroupId) return null;
  const mesh = [...selectedMeshes].find((m) => m.userData.groupId);
  if (!mesh) return null;
  return { groupId: mesh.userData.groupId, bundleId: mesh.userData.bundleId || null };
}

function syncBundleEditUI() {
  const info = editingGroupId
    ? { groupId: editingGroupId, bundleId: null }
    : (isSingleBundleSelection() ? selectedBundleInfo() : null);
  if (!info) {
    editBundleBtn.disabled = true;
    editBundleBtn.hidden = true; // #3574 -- no bundle selected, nothing to edit
    editBundleBtn.textContent = 'Edit';
    editBundleReasonEl.hidden = true;
    editBundleReasonEl.textContent = '';
    return;
  }
  editBundleBtn.hidden = false;
  if (editingGroupId) {
    editBundleBtn.disabled = false;
    editBundleBtn.textContent = 'Done';
    editBundleReasonEl.hidden = true;
    editBundleReasonEl.textContent = '';
    return;
  }
  editBundleBtn.textContent = 'Edit';
  const linked = !!info.bundleId;
  let isCreator = linked ? creatorOfBundle(info.bundleId) : undefined;
  if (linked && isCreator === null && !ownBundlesLoading) {
    const id = info.bundleId;
    loadOwnBundles().then(() => { checkedBundleIds.add(id); updateSelectionUI(); }).catch(() => {});
    isCreator = null;
  }
  const decision = bundleEditDecision({ linked, isCreator, acknowledged: acknowledgedBundleIds.has(info.bundleId) });
  editBundleBtn.disabled = !decision.canEdit;
  editBundleReasonEl.textContent = decision.reason;
  editBundleReasonEl.hidden = !decision.reason;
}

function enterBundleEdit(groupId) {
  editingGroupId = groupId;
  const members = productMeshes.filter((m) => m.userData.groupId === groupId);
  const bundleId = members.find((m) => m.userData.bundleId)?.userData.bundleId ?? null;
  editBaseline = bundleId && members.length > 0
    ? { groupId, bundleId, items: relativeItemsForMeshes(members) }
    : null;
  // Stay on the same selection (the whole bundle) until a member is tapped;
  // the next tap picks one member instead of the unit.
  updateSelectionUI();
}

// Every way out of edit mode comes through here so none can skip the save.
function endBundleEditSession() {
  const baseline = editBaseline;
  editBaseline = null;
  editingGroupId = null;
  if (!baseline) return;
  // One at a time, so a quick second Edit cannot race the first save.
  bundleSyncChain = bundleSyncChain.then(() => syncBundleTemplate(baseline)).catch(() => {});
}

// #3329: sends the edited members to the saved bundle (as the template's own
// members, with this copy's starting shape so the server can undo any turn),
// then refreshes this tab if the server re-laid another copy on the open lándlet.
async function syncBundleTemplate(baseline) {
  const members = productMeshes.filter((m) => m.userData.groupId === baseline.groupId);
  if (members.length === 0) return;
  const items = relativeItemsForMeshes(members);
  if (JSON.stringify(items) === JSON.stringify(baseline.items)) return;
  try {
    const { relayout } = await updateBundle(baseline.bundleId, {
      items,
      placement: { groupId: baseline.groupId, baselineItems: baseline.items },
    });
    if (relayout?.ownLandletIds?.includes(currentLandletId)) {
      await applyServerInstances(await fetchInstances(currentLandletId));
    }
    showSelectionActionStatus('Saved. This bundle now looks the same everywhere it is placed.');
  } catch (err) {
    console.error('Could not save the bundle edit:', err);
    showSelectionActionStatus(`Couldn't save your changes to this bundle everywhere. ${err.message || 'Try again.'}`);
  }
}

function exitBundleEdit() {
  if (!editingGroupId) return;
  const groupId = editingGroupId;
  endBundleEditSession();
  const member = productMeshes.find((m) => m.userData.groupId === groupId);
  clearSelection();
  if (member) selectOnly(member); else updateSelectionUI();
}

editBundleBtn.addEventListener('click', async () => {
  if (editingGroupId) { exitBundleEdit(); return; }
  const info = selectedBundleInfo();
  if (!info || !isSingleBundleSelection()) return;
  let isCreator;
  if (info.bundleId) {
    isCreator = creatorOfBundle(info.bundleId);
    if (isCreator === null) {
      try { await loadOwnBundles(); } catch (err) { showSelectionActionStatus("Couldn't check who saved this bundle. Try again."); return; }
      checkedBundleIds.add(info.bundleId);
      isCreator = creatorOfBundle(info.bundleId);
    }
  }
  const decision = bundleEditDecision({ linked: !!info.bundleId, isCreator, acknowledged: acknowledgedBundleIds.has(info.bundleId) });
  if (!decision.canEdit) { updateSelectionUI(); return; }
  if (decision.needsConfirm) {
    const ok = await confirmDestructive({
      title: 'Edit this bundle?',
      message: "This bundle is saved, so changing it will change every other copy of it too — on your lándlet and on other builders' lándlets.",
      confirmLabel: 'Confirm',
      variant: 'primary',
      returnFocusEl: editBundleBtn,
    });
    if (!ok) return;
    acknowledgedBundleIds.add(info.bundleId);
  }
  // The selection may have changed while the modal was open.
  if (![...selectedMeshes].some((m) => m.userData.groupId === info.groupId)) return;
  enterBundleEdit(info.groupId);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && editingGroupId && !event.defaultPrevented) {
    exitBundleEdit();
    event.preventDefault(); // this Escape is spent: it must not also let go of the selection (#4160)
  }
});

// #4160 (part of #4158): N steps to the next placed item and selects it, Shift+N the one before, Escape lets go. The
// view turns to it (the same pivot a rotate uses) and a polite live region says what it is, so someone who cannot tap
// an item in the world can still reach every one of them. Every later keyboard step (delete, nudge, rotate) works on
// this selection through the same state a tap uses.
const buildSelectStatusEl = document.getElementById('build-select-status');
document.addEventListener('keydown', (event) => {
  if (currentMode !== 'build') return;
  if (isDeselectKeyEvent(event)) {
    if (selectedMeshes.size === 0 || sceneMutationBusy || isBudOpen()) return; // an open menu takes this Escape first
    clearSelection();
    updateSelectionUI();
    if (buildSelectStatusEl) buildSelectStatusEl.textContent = 'Nothing selected';
    return;
  }
  if (!isStepKeyEvent(event) || sceneMutationBusy) return;
  const stops = selectionStops(productMeshes);
  const selectedKeys = new Set([...selectedMeshes].map((m) => m.userData.groupId ?? m.userData.instanceId ?? m.uuid));
  const index = stepIndex(stops, selectedKeys, event.shiftKey);
  if (index === -1) {
    if (buildSelectStatusEl) buildSelectStatusEl.textContent = 'Nothing is placed on this lándlet yet';
    return;
  }
  event.preventDefault();
  const { mesh } = stops[index];
  selectOnly(mesh);
  const pivot = getSelectionPivot();
  if (pivot) beginTargetTween(pivot);
  const members = mesh.userData.groupId ? productMeshes.filter((m) => m.userData.groupId === mesh.userData.groupId).length : 1;
  const name = members > 1 ? `${members} products` : (mesh.userData.template?.name ?? 'Product');
  if (buildSelectStatusEl) buildSelectStatusEl.textContent = announceStop(name, index, stops.length, { bundle: members > 1 });
});

// #5267: the bundles an Unbundle is still being sent for. A big bundle takes seconds on the server, and the owner kept
// tapping around meanwhile, so a second Unbundle for the same bundle asked for one that had just gone ("Group not found").
const ungroupingGroupIds = new Set();
ungroupBtn.addEventListener('click', async () => {
  const groupedMesh = [...selectedMeshes].find((mesh) => mesh.userData.groupId && !ungroupingGroupIds.has(mesh.userData.groupId));
  if (!groupedMesh || sceneMutationBusy) return;
  const groupId = groupedMesh.userData.groupId;
  showSelectionActionStatus('');
  // The action is felt at once: the products read as unbundled now, and the server confirms afterwards. A refusal puts
  // the bundle back (below) with one plain sentence; "already gone" is the same result the builder asked for.
  ungroupingGroupIds.add(groupId);
  const before = new Map();
  for (const mesh of productMeshes) {
    if (mesh.userData.groupId === groupId) {
      before.set(mesh, { groupId, bundleId: mesh.userData.bundleId ?? null });
      mesh.userData.groupId = null;
      mesh.userData.bundleId = null; // #3327: dissolving the group dissolves its link
    }
  }
  updateSelectionUI();
  syncsInFlight += 1; // #3101: a refocus reconcile must not land mid-request
  try {
    const { ungroupedInstanceIds } = await ungroupInstancesRemote(groupId);
    // A member the server did not dissolve (another session's change) is still bundled as far as the server goes.
    const ungroupedSet = new Set(ungroupedInstanceIds);
    for (const [mesh, prior] of before) {
      if (!ungroupedSet.has(mesh.userData.instanceId)) {
        mesh.userData.groupId = prior.groupId;
        mesh.userData.bundleId = prior.bundleId;
      }
    }
    ungroupBtn.classList.add('pressed');
    setTimeout(() => ungroupBtn.classList.remove('pressed'), 150);
  } catch (err) {
    if (err?.status === 404) {
      // The bundle was already dissolved (an earlier tap, or another session): the products are unbundled, as asked.
    } else {
      console.error('Could not ungroup selection:', err);
      for (const [mesh, prior] of before) {
        mesh.userData.groupId = prior.groupId;
        mesh.userData.bundleId = prior.bundleId;
      }
      // A limit states itself (its message carries the numbers); anything else is the client's own sentence, never the server's wording.
      showSelectionActionStatus(err?.status === 429 && err.message
        ? err.message
        : "Couldn't unbundle these products, so they are bundled again. Try again.");
    }
  } finally {
    ungroupingGroupIds.delete(groupId);
    syncSettled();
    updateSelectionUI();
  }
});

// Each selected item's position/rotation *relative* to the group — offset
// from the group's centroid in X/Y, and height above the group's lowest
// bottom surface in Z (its "base") — rather than absolute coordinates, so
// the result can be re-anchored wherever a builder taps next (see
// handlePlacementClick/placeClipboardItems). Shared by Copy (kept in the
// in-memory clipboard for this session only) and Save bundle (persisted to
// the backend so it survives a reload and works on any landlet) — both
// just want "this exact arrangement, portable."
export function relativeItemsForMeshes(meshes) {
  const centroidX = meshes.reduce((sum, mesh) => sum + mesh.position.x, 0) / meshes.length;
  const centroidY = meshes.reduce((sum, mesh) => sum + mesh.position.y, 0) / meshes.length;
  const baseZ = Math.min(...meshes.map((mesh) => mesh.position.z - meshDimensions(mesh).height / 2));
  return meshes.map((mesh) => ({
    templateId: mesh.userData.template.templateId,
    dx: mesh.position.x - centroidX,
    dy: mesh.position.y - centroidY,
    dz: mesh.position.z - baseZ,
    rotationX: mesh.rotation.x,
    rotationY: mesh.rotation.y,
    rotationZ: mesh.rotation.z,
    crop: mesh.userData.crop,
    scale: mesh.userData.scale ?? 1,
  }));
}

// Copy captures the current selection into the in-memory clipboard —
// see relativeItemsForMeshes for the actual offset math this and Save
// Bundle share. This is what lets a whole course of a brick wall get
// copy-pasted as one unit instead of one brick at a time.
function copySelection() {
  if (selectedMeshes.size === 0) return;
  const meshes = [...selectedMeshes];
  clipboard = relativeItemsForMeshes(meshes);
  pasteBtn.disabled = false;
  pasteBtn.hidden = false; // #3574 -- Paste appears once something is copied
  // There's nothing left to multi-select once the copy is captured, and
  // multi-select repurposes a one-finger drag into a selection swipe —
  // leaving it on would strand the builder without the ability to rotate
  // the camera while navigating to a spot to paste.
  exitMultiSelectMode();
  const count = meshes.length;
  setProductInfo(`Copied ${count} product${count === 1 ? '' : 's'}`);
  // The status text above is easy to miss since it's well away from the
  // button itself — a brief press flash (see .pressed in index.html) gives
  // feedback right where the tap happened, the same way a physical button's
  // own travel would, rather than swapping the label to "Copied!" (which
  // reads more like the button now does something different).
  copyBtn.classList.add('pressed');
  setTimeout(() => copyBtn.classList.remove('pressed'), 150);
  setTimeout(updateSelectionUI, 1200);
}
copyBtn.addEventListener('click', copySelection);

// Placement-pending state: set by tapping a catalog item, the upload
// flow's freshly-created product, or Paste — none of those place anything
// immediately anymore. The next world tap (see the click handler below)
// consumes this and does the actual placing.
export let pendingPlacement = null;

export function enterPlacementMode(pending, statusText) {
  clearSelection();
  // Multi-select repurposes a one-finger drag into a selection swipe (see
  // the swipe-select handlers below) instead of orbiting the camera —
  // useful while building a selection, but there's nothing left to select
  // during placement (the pending items are already captured), so leaving
  // it on would just strand the builder without the ability to rotate the
  // view while lining up where to place/paste.
  exitMultiSelectMode();
  // Measure repurposes a world tap into placing/moving a ruler point (see
  // exitMeasureMode's own comment) instead of placing the pending item —
  // nothing stops it from still being on when a placement flow starts, and
  // when both are active the canvas click handler always checks Measure
  // first, silently swallowing every placement tap until Measure is
  // toggled off (#422). Exiting it here, the same way exitMultiSelectMode
  // already is, keeps entering a placement flow a clean hand-off away from
  // every other tap-driven tool.
  exitMeasureMode();
  modeControlsEl.classList.remove('visible');
  // #3689: the next tap places the new item, so the old selection's card must not
  // sit where that tap lands. It comes back with the selection (cancelPlacementMode
  // and a placement both run updateSelectionUI).
  hideItemCard();
  translateControls.detach();
  rotateControls.detach();
  pendingPlacement = pending;
  setProductInfo(statusText);
  addItemBtn.textContent = 'Cancel placing';
}

export function cancelPlacementMode() {
  pendingPlacement = null;
  addItemBtn.textContent = 'Add product';
  updateSelectionUI();
}

// Anchors a paste to the current selection's location — the centroid in
// X/Y (a single item's own position, if only one is selected), resting on
// top of whichever selected item is tallest so the pasted group never
// starts out embedded in one it's landing on.
function selectionPlacementAnchor() {
  if (selectedMeshes.size === 0) return null;
  const meshes = [...selectedMeshes];
  const centroid = getSelectionPivot();
  const supportZ = Math.max(...meshes.map((mesh) => mesh.position.z + meshDimensions(mesh).height / 2));
  return { x: centroid.x, y: centroid.y, supportZ };
}

let clipboard = null;
pasteBtn.addEventListener('click', async () => {
  if (!clipboard) return;
  closeCatalogPicker();
  // Something's already selected — paste right there instead of making the
  // builder tap a second time to say where, the same way pasting next to
  // what you just copied would work in any other editor.
  const anchor = selectionPlacementAnchor();
  if (anchor) {
    // #402: placeClipboardItems has a real await per item, so (unlike
    // deleteBtn's fully-synchronous handler above) this needs to hold the
    // gate for that whole span, not just check it once up front.
    if (!beginSceneMutation()) return;
    try {
      exitMultiSelectMode();
      pushUndoSnapshot();
      await placeClipboardItems(clipboard, anchor.x, anchor.y, anchor.supportZ);
    } finally {
      endSceneMutation();
    }
    return;
  }
  const count = clipboard.length;
  enterPlacementMode({ type: 'clipboard', items: clipboard }, `Tap a spot to paste ${count} product${count === 1 ? '' : 's'}`);
});

// A raycast hit against a model's nested mesh (see loadModelInstance)
// returns that inner mesh, not the top-level product Object3D tracked in
// productMeshes — walk back up the parent chain to find it.
export function findRootProduct(object) {
  let current = object;
  while (current && !productMeshes.includes(current)) {
    current = current.parent;
  }
  return current;
}

export function ndcFromEvent(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  return pointerNdc;
}

// The browser's "click" event fires on pointerup as long as press and
// release happened over the same element — it does NOT get suppressed just
// because the pointer moved a lot in between. So an orbit-drag across the
// canvas still fires a click at the release point, which would otherwise
// misread as tapping (or missing) a product. Tracking the press position
// and ignoring clicks that moved more than a few pixels fixes that.
export const CLICK_DRAG_THRESHOLD_PX = 8;
export let pointerDownPos = null;

renderer.domElement.addEventListener('pointerdown', (event) => {
  pointerDownPos = { x: event.clientX, y: event.clientY };
});

// Spawns a copied group anchored at (x, y, supportZ) — shared by both ways
// a paste can be anchored: tapping a spot in the world (handlePlacementClick)
// and pasting directly at whatever's already selected (see pasteBtn above).
// Caller is responsible for pushUndoSnapshot() beforehand, since the
// tap-a-spot flow shares that snapshot with the template-placement branch
// alongside it.
// #2766: `group` defaults newly-placed items to a persisted group (#2764)
// right after they land -- only passed true from the catalog picker's bundle
// "place" button (via enterPlacementMode's own `group` field, threaded
// through handlePlacementClick below), never from pasteBtn's ordinary
// clipboard paste, which should keep placing an ad-hoc copied selection as
// independent items like it always has.
async function placeClipboardItems(items, x, y, supportZ, { group = false, bundleId = null } = {}) {
  const placed = [];
  // #469: a saved bundle can outlive the catalog templates its items point
  // at (deleting a template only checks for currently-*placed* instances,
  // not a bundle's own items_json), so findTemplate returning null here is
  // a real, reachable case, not just defensive coding — silently
  // `continue`-ing past it made placing such a bundle either drop pieces
  // with zero indication, or (if every item was affected) look completely
  // indistinguishable from tapping empty sky. Counted and surfaced below
  // instead, the same way syncBatchCreate already surfaces its own
  // failures for this exact call site.
  let skippedCount = 0;
  for (const item of items) {
    const template = findTemplate(item.templateId);
    if (!template) { skippedCount += 1; continue; }
    const mesh = await spawnInstanceAt(template, x + item.dx, y + item.dy, supportZ + item.dz, {
      rotationX: item.rotationX,
      rotationY: item.rotationY,
      rotationZ: item.rotationZ,
      crop: item.crop,
      scale: item.scale,
    }, { sync: false, clamp: false });
    if (mesh) placed.push(mesh);
  }
  // #903: clamp the whole placed group with one shared offset instead of
  // each item independently — an independent per-item clamp (what used to
  // happen here via spawnInstanceAt's own clamp) lets an item near a
  // landlet boundary get pushed in while others just inside stay put,
  // squishing the group's saved relative arrangement out of shape. Same
  // technique (per-item bounds intersected into one [min, max] per axis,
  // one shared offset applied to everyone) the group-move handler already
  // uses for the identical problem — see its own "group-squish" comment,
  // groupMovePivot's objectChange listener above.
  if (placed.length > 0) {
    const floorZ = levelFloorZ(currentLevelIndex);
    const ceilingZ = floorZ + LANDLET_HEIGHT_M;
    let minOffsetX = -Infinity, maxOffsetX = Infinity;
    let minOffsetY = -Infinity, maxOffsetY = Infinity;
    let minOffsetZ = -Infinity, maxOffsetZ = Infinity;
    for (const mesh of placed) {
      const { width, depth, height } = meshDimensions(mesh);
      if (!getBuildOutline()) {
        const halfSpanX = LANDLET_SIDE_M / 2 - width / 2;
        const halfSpanY = LANDLET_SIDE_M / 2 - depth / 2;
        minOffsetX = Math.max(minOffsetX, -halfSpanX - mesh.position.x);
        maxOffsetX = Math.min(maxOffsetX, halfSpanX - mesh.position.x);
        minOffsetY = Math.max(minOffsetY, -halfSpanY - mesh.position.y);
        maxOffsetY = Math.min(maxOffsetY, halfSpanY - mesh.position.y);
      }
      minOffsetZ = Math.max(minOffsetZ, floorZ + height / 2 - mesh.position.z);
      maxOffsetZ = Math.min(maxOffsetZ, ceilingZ - height / 2 - mesh.position.z);
      // #3372: and by the lándlet's levels, as the server reads them.
      const { minZ, maxZ } = itemCentreZRange();
      minOffsetZ = Math.max(minOffsetZ, minZ - mesh.position.z);
      maxOffsetZ = Math.min(maxOffsetZ, maxZ - mesh.position.z);
    }
    let offsetX = THREE.MathUtils.clamp(0, minOffsetX, maxOffsetX);
    let offsetY = THREE.MathUtils.clamp(0, minOffsetY, maxOffsetY);
    const offsetZ = THREE.MathUtils.clamp(0, minOffsetZ, maxOffsetZ);
    // #4198: the lándlet's own outline, not the square, decides where a placed bundle may stand; the Worker
    // refuses the batch otherwise. The whole bundle slides toward the centre just far enough.
    const placeOutline = getBuildOutline();
    if (placeOutline) {
      const pulled = pullGroupTowardCentre(placeOutline, placed.map((mesh) => {
        const { width, depth } = meshDimensions(mesh);
        return { item: { width, depth, rotationZ: mesh.rotation.z }, x: mesh.position.x, y: mesh.position.y, z: mesh.position.z + offsetZ };
      }), footprintScaleAtHeight);
      offsetX = pulled.x;
      offsetY = pulled.y;
    }
    for (const mesh of placed) {
      mesh.position.x += offsetX;
      mesh.position.y += offsetY;
      mesh.position.z += offsetZ;
      mesh.userData.safePosition = mesh.position.clone();
    }
    persistLayout();
  }
  clearSelection();
  for (const mesh of placed) {
    selectedMeshes.add(mesh);
    addSelectionOutline(mesh);
  }
  updateSelectionUI();
  // One batched request (chunked, see syncBatchCreate) instead of one
  // fire-and-forget request per pasted item — pasting a wall-sized group
  // is exactly the size of paste that used to risk losing a few silently.
  await syncBatchCreate(placed);
  // Only after syncBatchCreate resolves -- POST /instances/group 404s unless
  // every instanceId already exists in placed_instances server-side, and
  // grouping a single surviving item (e.g. the rest were skippedCount above)
  // isn't meaningful either. A failure here (syncBatchCreate's own partial
  // failure left some member unsaved, or a landlet-ownership race) is a
  // "didn't get the default grouping" miss, not a reason to break placement
  // itself or pile a second alert on top of syncBatchCreate's own.
  if (group && placed.length >= 2) {
    try {
      // #3327: a bundle placed from the picker is linked to its saved template.
      const { groupId, bundleId: linkedBundleId } = await groupInstancesRemote(placed.map((mesh) => mesh.userData.instanceId), { bundleId });
      for (const mesh of placed) {
        mesh.userData.groupId = groupId;
        mesh.userData.bundleId = linkedBundleId;
      }
      // The toolbar's Ungroup-enabled state was already computed by the
      // updateSelectionUI() call above, before groupId existed on any of
      // these meshes -- recompute now that it does, same as groupBtn's own
      // click handler calling this again right after setting userData.groupId.
      updateSelectionUI();
    } catch (err) {
      console.warn('Could not default the placed bundle to grouped:', err);
    }
  }
  if (skippedCount > 0) {
    tellBuilder("Some products couldn't be placed", `${skippedCount} product${skippedCount === 1 ? '' : 's'} couldn't be placed — the product ${skippedCount === 1 ? 'it references' : 'they reference'} no longer exists in the catalog.`);
  }
}

// Places whatever's pending (a fresh catalog template, or a copied group)
// at wherever was just tapped — the ground, or directly on top of another
// product if that's what the raycast actually hit, so tapping a tabletop
// rests the new item there instead of on the ground beneath it.
export async function handlePlacementClick() {
  // #402: leave pendingPlacement untouched (rather than silently
  // consuming the tap) while another mutating action is mid-flight, so
  // the builder's pending placement survives for a retry tap once it
  // clears — checked before claiming the gate below since spawnInstanceAt/
  // placeClipboardItems both have a real await per item.
  if (sceneMutationBusy) return;
  const productHits = raycaster.intersectObjects(productMeshes, true);
  const groundHits = raycaster.intersectObject(landlet);

  let point;
  let supportingMesh = null;
  if (productHits.length > 0 && (groundHits.length === 0 || productHits[0].distance < groundHits[0].distance)) {
    point = productHits[0].point;
    supportingMesh = findRootProduct(productHits[0].object);
  } else if (groundHits.length > 0) {
    point = flatGroundHitPoint(groundHits[0]);
  } else {
    return; // tapped empty sky — nothing to place onto, leave placement pending
  }

  // issue #169: tapping bare ground (no supporting product beneath the
  // click) places onto whichever level's own floor is currently being
  // viewed/edited, not always ground's z=0.
  const supportZ = supportingMesh
    ? supportingMesh.position.z + meshDimensions(supportingMesh).height / 2
    : levelFloorZ(currentLevelIndex);

  const pending = pendingPlacement;
  if (!beginSceneMutation()) return;
  pendingPlacement = null;
  addItemBtn.textContent = 'Add product';
  pushUndoSnapshot();
  try {
    if (pending.type === 'template') {
      const mesh = await spawnInstanceAt(pending.template, point.x, point.y, supportZ + pending.template.dimensions.height / 2);
      selectOnly(mesh);
    } else {
      await placeClipboardItems(pending.items, point.x, point.y, supportZ, { group: pending.group, bundleId: pending.bundleId ?? null });
    }
  } finally {
    endSceneMutation();
  }
}


// #4163 (part of #4158, from the keyboard pass of #3818): a person who cannot tap the world places by key. Once an item
// is chosen from the catalog (its tiles are buttons, so Tab and Enter reach them), Enter on the world places it at the
// point the camera is looking at, exactly as a tap there would: the same raycast, the same limits, the same undo step.
// Focus is put on the world when the item is chosen (focusWorldForPlacement), because the control that was last focused
// is now "Cancel placing" and Enter on it would cancel instead.
canvas.tabIndex = 0;
// #4591: the name follows the mode (this canvas is the world in Shop and Sell too).
canvas.setAttribute('aria-label', worldCanvasName(document.body?.dataset.mode));
document.addEventListener('higglehaven:mode', (event) => canvas.setAttribute('aria-label', worldCanvasName(event.detail?.mode)));
export function focusWorldForPlacement() {
  canvas.focus({ preventScroll: true });
}
export async function placePendingAtViewCentre() {
  if (!pendingPlacement) return false;
  raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
  await handlePlacementClick();
  return true;
}
canvas.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.defaultPrevented) return;
  if (!pendingPlacement) return;
  event.preventDefault();
  placePendingAtViewCentre();
});


// Swipe-to-select: while multi-select is on, dragging across several items
// (a course of bricks, say) adds every one the finger passes over, instead
// of requiring a separate tap per item. One-finger drag is free for this
// because multi-select mode already disables OrbitControls' rotate (see
// the multiSelectBtn handler above); two-finger pan/pinch still work
// normally throughout.
//
// A plain tap-to-toggle (the click handler above) must keep working too, so
// this only starts actually adding items once the drag has moved past the
// same threshold the click handler uses to tell a tap from a drag — a
// stationary tap never triggers this, only a genuine swipe does.
let swipePointerId = null;
let swipeStartPos = null;
let swipeArmed = false; // true once this gesture has moved enough to count as a swipe, not a tap

// A second finger landing mid-swipe means the gesture is becoming a
// two-finger pan/pinch, not a selection swipe — the first finger's
// continued movement is now driving the camera, not picking items. Without
// tracking this, the swipe kept adding whatever the first finger passed
// over for the rest of the gesture, even while zooming/panning. Counted
// independently of the other pointer-count tracking further down (for the
// camera-recenter gesture check) since that one increments on the *same*
// pointerdown event this listener also reads, and registration order
// between separate listeners isn't something to depend on.
let activeSwipeTouchCount = 0;

renderer.domElement.addEventListener('pointerdown', (event) => {
  activeSwipeTouchCount++;
  if (activeSwipeTouchCount > 1) {
    swipePointerId = null;
    swipeStartPos = null;
    swipeArmed = false;
    return;
  }
  // A single selected item still shows its move/rotate gizmo even in
  // multi-select mode (see updateSelectionUI) — grabbing that gizmo must
  // not also be read as the start of a selection swipe. TransformControls'
  // own pointerdown handling (registered earlier, so it runs first) sets
  // `.dragging` synchronously when a handle is grabbed, so it's already
  // accurate by the time this listener runs.
  if (!multiSelectMode || pendingPlacement || swipePointerId !== null) return;
  if (translateControls.dragging || rotateControls.dragging) return;
  swipePointerId = event.pointerId;
  swipeStartPos = { x: event.clientX, y: event.clientY };
  swipeArmed = false;
});

function addToSelectionBySwipe(mesh) {
  if (!mesh || selectedMeshes.has(mesh)) return;
  selectedMeshes.add(mesh);
  addSelectionOutline(mesh);
  updateSelectionUI();
}

// #1945: screen-space distance from each candidate's own projected
// position, rather than a real raycast against its geometry (the
// alternative the issue itself flags as an open, non-blocking
// implementation choice) — this runs over every placed item on every
// pointermove while a swipe is live, so the cheaper test matters, and an
// item showing its highlight once any part of the brush circle nears its
// own placement point is exactly the mass-selection behavior being asked
// for here.
const brushScratchVec = new THREE.Vector3();
// Null for something behind the camera, whose projected x/y would
// otherwise alias onto some unrelated on-screen pixel.
function projectMeshToScreen(mesh) {
  brushScratchVec.copy(mesh.position).project(camera);
  if (brushScratchVec.z < -1 || brushScratchVec.z > 1) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  return {
    x: rect.left + (brushScratchVec.x * 0.5 + 0.5) * rect.width,
    y: rect.top + (-brushScratchVec.y * 0.5 + 0.5) * rect.height,
  };
}

// #4489: selecting by tap. A tap has to land on an item to select it, and a small or far-off item is a few pixels wide on
// a phone, which a finger cannot hit (found live: a tap 3 px off a brick selected nothing). When a tap hits no item, the
// nearest SMALL item (its whole size on screen under 22 px) whose middle is within 22 px of the tap is the one tapped,
// the same 44 px a finger needs for a handle. Larger items, and a tap that does hit something, are unchanged.
const SMALL_TAP_PX = 22;
const smallTapCentre = new THREE.Vector3();
export function smallItemNearTap(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  const pxPerMetreAt = (distance) => rect.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * distance);
  let best = null;
  let bestDistance = SMALL_TAP_PX;
  for (const mesh of productMeshes) {
    if (!mesh.visible && !mesh.restsInBatch) continue; // #6102: a batch draws an item that is hidden for the renderer
    smallTapCentre.copy(mesh.position);
    landletElevationGroup.localToWorld(smallTapCentre);
    const distance = camera.position.distanceTo(smallTapCentre);
    smallTapCentre.project(camera);
    if (smallTapCentre.z < -1 || smallTapCentre.z > 1) continue;
    const x = rect.left + (smallTapCentre.x * 0.5 + 0.5) * rect.width;
    const y = rect.top + (-smallTapCentre.y * 0.5 + 0.5) * rect.height;
    const away = Math.hypot(clientX - x, clientY - y);
    if (away >= bestDistance) continue;
    const { width, depth, height } = meshDimensions(mesh);
    if (0.5 * Math.hypot(width, depth, height) * pxPerMetreAt(distance) >= SMALL_TAP_PX) continue; // not small
    best = mesh;
    bestDistance = away;
  }
  return best;
}

function addEverythingInBrushAtClientPos(x, y) {
  const radiusSq = multiselectBrushRadiusPx * multiselectBrushRadiusPx;
  for (const mesh of productMeshes) {
    if (selectedMeshes.has(mesh)) continue;
    const screenPos = projectMeshToScreen(mesh);
    if (!screenPos) continue;
    const dx = screenPos.x - x;
    const dy = screenPos.y - y;
    if (dx * dx + dy * dy <= radiusSq) addToSelectionBySwipe(mesh);
  }
}

// #1945: lets a test read back each placed item's own real current
// screen-space position (the same projection addEverythingInBrushAtClientPos
// uses to decide what a brush drag sweeps up) rather than assuming it
// coincides with wherever it was originally clicked to place — a tall
// model's own footprint renders well above its flat ground-click point
// once the camera's perspective is applied (see handlePlacementClick and
// e2e/bundles.test.mjs's own note on the same effect), so a test needs the
// real value, not the click coordinates, to build a reliable brush-radius
// assertion. Same "inert unless a test calls it" convention as this file's
// other window.__test* hooks.
// #3101: drives the real syncBatchUpdate (what a group move or Undo/Redo calls)
// for the named instances, so a test can exercise a stale tab's save without
// having to mouse-drag the 3D gizmo. Same "inert unless a test calls it" convention.
window.__testSyncsInFlight = () => syncsInFlight; // e2e: saves to the server that have not returned yet
window.__testSyncBatchUpdate = (instanceIds) => syncBatchUpdate(
  productMeshes.filter((mesh) => instanceIds.includes(mesh.userData.instanceId)),
);

// #4403: moves the named instances `dx` metres along x the way a bundle drag does (the Undo snapshot taken first,
// then the move, then one batched save carrying that snapshot), so a test can have the server refuse part of the
// save and see every member come back. Same "inert unless a test calls it" convention.
window.__testMoveAndSyncBatch = (instanceIds, dx) => {
  pushUndoSnapshot();
  const before = undoStack.at(-1);
  const meshes = productMeshes.filter((mesh) => instanceIds.includes(mesh.userData.instanceId));
  for (const mesh of meshes) mesh.position.x += dx;
  return syncBatchUpdate(meshes, { before, editSeq: layoutEditSeq });
};
window.__testInstancePositions = () => Object.fromEntries(productMeshes.map((mesh) => [mesh.userData.instanceId, [mesh.position.x, mesh.position.y, mesh.position.z]]));

// #1062: same convention, for the single-item save (what a one-item drag calls).
window.__testSyncUpdate = (instanceId) => {
  const mesh = productMeshes.find((m) => m.userData.instanceId === instanceId);
  return mesh ? syncUpdate(mesh) : undefined;
};

// #3304: selects every placed product at once (outlines and selection UI
// included), so an e2e can run Group over more than 100 items without clicking
// each one. Same "inert unless a test calls it" convention as the hooks above.
window.__testSelectAllProducts = () => {
  for (const mesh of productMeshes) {
    if (selectedMeshes.has(mesh)) continue;
    selectedMeshes.add(mesh);
    addSelectionOutline(mesh);
  }
  updateSelectionUI();
  return selectedMeshes.size;
};

// #3329: test-only (the window.__test* convention): moves whatever is selected
// along x by `dx` metres, the way a member drag in edit mode would, so a test
// can change a bundle's members without simulating a gizmo drag.
// #3689: test-only: where the single selected item is and how it is turned.
window.__testSelectedItemState = () => {
  if (selectedMeshes.size !== 1) return null;
  const [mesh] = selectedMeshes;
  return { x: mesh.position.x, y: mesh.position.y, z: mesh.position.z, ...anglesFromQuaternion(mesh.quaternion) };
};
window.__testNudgeSelected = (dx) => {
  for (const mesh of selectedMeshes) mesh.position.x += dx;
};
window.__testProductScreenPositions = () => productMeshes.map((mesh) => ({
  instanceId: mesh.userData.instanceId,
  ...projectMeshToScreen(mesh),
}));

// #2871: lets a test confirm every placed product's own elevationM lift
// (landletElevationGroup.position.z, read here directly since that's the
// exact same value applyLandletShape also bakes into the ground mesh's
// own geometry -- see that group's own declaration comment) actually
// reaches world space: worldZ for a product should equal its own
// (landletElevationGroup-local) position.z plus the group's own offset,
// not just the local value alone. Same window.__test* convention as this
// file's other hooks, inert unless a test calls it.
window.__testLandletElevationWorldZ = () => ({
  elevationGroupZ: landletElevationGroup.position.z,
  products: productMeshes.map((mesh) => {
    const worldPos = new THREE.Vector3();
    mesh.getWorldPosition(worldPos);
    return { instanceId: mesh.userData.instanceId, localZ: mesh.position.z, worldZ: worldPos.z };
  }),
});

window.addEventListener('pointermove', (event) => {
  if (event.pointerId !== swipePointerId || !swipeStartPos) return;
  if (translateControls.dragging || rotateControls.dragging) return;
  const dx = event.clientX - swipeStartPos.x;
  const dy = event.clientY - swipeStartPos.y;
  if (!swipeArmed) {
    if (Math.hypot(dx, dy) <= CLICK_DRAG_THRESHOLD_PX) return;
    swipeArmed = true;
    // A real swipe starts by touching down near an item — without this,
    // whatever was already under/near the brush before crossing the
    // tap-vs-drag threshold above never gets a chance to be swept at all
    // and silently drops out of the swipe, which is exactly wrong for
    // closely-packed items like a course of bricks where the threshold
    // alone can already cover the gap to the *next* one.
    addEverythingInBrushAtClientPos(swipeStartPos.x, swipeStartPos.y);
  }
  addEverythingInBrushAtClientPos(event.clientX, event.clientY);
});

function endSwipe(event) {
  activeSwipeTouchCount = Math.max(0, activeSwipeTouchCount - 1);
  if (event.pointerId !== swipePointerId) return;
  swipePointerId = null;
  swipeStartPos = null;
  swipeArmed = false;
}
window.addEventListener('pointerup', endSwipe);
window.addEventListener('pointercancel', endSwipe);

// OrbitControls' native "zoom" (wheel / pinch) is a *dolly*: it changes the
// distance between the camera and a fixed orbit target. That's "zoom to a
// point" — and it has a real failure mode, which is what made zoom feel
// stuck after panning: wherever the target currently sits becomes a wall
// you can approach but never get past. Converting every dolly step into a
// *truck* — moving the camera AND the target forward together, by the same
// amount, along the camera's current view direction — turns "zoom" into
// what it's actually meant to feel like here: flying forward or backward,
// same as e.g. SketchUp's walk tool or a game's fly-camera. There's no
// longer a fixed focus point to get stuck against, since the target is
// continuously redefined as "wherever is dollyDelta ahead of me" rather
// than a stale world-space location.
//
// This only applies with nothing selected, though. With a product selected,
// target gets pinned to it right as a one-finger rotate begins (see below)
// so rotate orbits at the real distance to that product instead of
// whatever radius free-flying left behind — and for the same reason, zoom
// while inspecting a product should be a normal dolly toward/away from it,
// not a truck past it.
//
// This has to hook OrbitControls' own "change" event rather than run once
// per animation frame: wheel/pinch handlers call update() (and dispatch
// "change") synchronously the moment the input event fires, not on the
// next frame — so by the time our own animate() loop calls update(), the
// dolly has already happened and there's nothing left to measure.
let lastKnownDistance = camera.position.distanceTo(controls.target);
// src/build/layoutPreview.js (#2561) needs to resync this on its own
// one-time camera jump (see that module's own comment) — an ES import
// binding is read-only from its side, so it goes through this setter
// rather than a direct assignment.
export function setLastKnownDistance(value) {
  lastKnownDistance = value;
}

// Re-centering on the selected product needs to happen only for an actual
// one-finger rotate — not a two-finger pan, and not the tail end of a pan
// where one finger lifts a moment before the other. Both are harder than
// they sound:
//
// - A two-finger pan's first finger briefly looks identical to a one-finger
//   rotate until the second finger lands and corrects OrbitControls'
//   internal state. Checking controls.state on OrbitControls' "start" event
//   (a first attempt) fires on that first finger and wrongly recenters.
// - Releasing a two-finger pan by lifting one finger before the other hits
//   this same problem from the other end: OrbitControls treats the
//   now-solo remaining finger as if it just started a brand new one-finger
//   rotate (see its onPointerUp, case 1 — "minimal placeholder event -
//   allows state correction on pointer-up"), and dispatches a fresh "start"
//   for it. If we're listening for "start" at all, this false-restart
//   retargets right as you're trying to let go of a pan.
//
// Both are solved by arming the check ourselves, only on a genuine new
// press (our own tracked pointer count going 0 -> 1) rather than on
// OrbitControls' "start" event — that reclassification-on-release never
// fires a pointerdown, so it can't trigger this. We still wait for the
// first "change" event to actually read controls.state, since a real
// two-finger gesture's second finger lands (correcting the state) before
// any meaningful movement happens in practice.
//
// ROTATE (mouse) = 0, TOUCH_ROTATE = 1 finger = 3: OrbitControls' state
// enum isn't exported, so these are hardcoded from its source (pinned
// three version, see package.json) — see _STATE in OrbitControls.js.
const ROTATE_STATE = 0;
const TOUCH_ROTATE_STATE = 3;
let pendingGestureCheck = false;
let activePointerCount = 0;
// Declared here (rather than right next to the 'change' listener that
// mostly uses it below) so this pointerdown handler and the wheel listener
// further down can both reach it — both are genuinely new, unambiguous
// gestures, and need to clear any free-look left sticking around from a
// previous rotate's still-damping tail (see the 'change' listener's own
// comment on why it doesn't clear itself on release) before it wrongly
// hijacks them into pinning the camera in place.
let freeLookActive = false;
const freeLookAnchorPosition = new THREE.Vector3();
// #6121: how far the finger that began this press has moved from where it landed. The check below used to compare the
// last pointer move anywhere with the last press anywhere, so right after a new press (no move yet) it measured from
// the gesture before, and with two fingers down it measured one finger against the other: a press that had not moved
// at all could pass for a rotate if the camera was still easing from the gesture before.
let rotatePress = null; // { id, x, y, moved }
renderer.domElement.addEventListener('pointerdown', (event) => {
  activePointerCount++;
  freeLookActive = false;
  if (activePointerCount === 1) {
    pendingGestureCheck = true;
    rotatePress = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0 };
  }
});
window.addEventListener('pointermove', (event) => {
  if (rotatePress && event.pointerId === rotatePress.id) rotatePress.moved = Math.max(rotatePress.moved, Math.hypot(event.clientX - rotatePress.x, event.clientY - rotatePress.y));
}, { capture: true });
// Wheel-driven dolly never fires a pointerdown, so it needs its own
// explicit clear — registered on window with capture so it reliably runs
// before OrbitControls' own wheel listener (attached directly to
// renderer.domElement in its constructor): two listeners on the very same
// element fire in registration order regardless of capture/bubble, so
// only an ancestor's capture-phase listener is guaranteed to go first.
window.addEventListener('wheel', () => { freeLookActive = false; }, { capture: true, passive: true });
window.addEventListener('pointerup', () => {
  activePointerCount = Math.max(0, activePointerCount - 1);
  // A tap-to-select that never moved enough to count as a rotate (see the
  // "change" handler below) never got the chance to consume this itself —
  // clear it here so it can't leak into whatever gesture comes next.
  if (activePointerCount === 0) pendingGestureCheck = false;
});
window.addEventListener('pointercancel', () => {
  activePointerCount = Math.max(0, activePointerCount - 1);
  if (activePointerCount === 0) pendingGestureCheck = false;
});

// Re-centering used to jump straight to the product's position the instant
// it was triggered. Easing it in over a short tween instead — nudging
// target toward the product a little each frame rather than all at once —
// reads as a deliberate part of the rotate gesture instead of a jump cut.
const TARGET_TWEEN_DURATION_MS = 250;
const targetTween = {
  active: false,
  from: new THREE.Vector3(),
  to: new THREE.Vector3(),
  startTime: 0,
};

function beginTargetTween(destination) {
  targetTween.active = true;
  targetTween.from.copy(controls.target);
  targetTween.to.copy(destination);
  targetTween.startTime = performance.now();
}

function updateTargetTween(now) {
  if (!targetTween.active) return;
  const t = Math.min((now - targetTween.startTime) / TARGET_TWEEN_DURATION_MS, 1);
  const eased = t * t * (3 - 2 * t); // smoothstep
  controls.target.lerpVectors(targetTween.from, targetTween.to, eased);
  if (t >= 1) targetTween.active = false;
}

// Free-look with nothing selected — two earlier raycasting-based stand-in
// pivots were each tried and reverted: both picked a point that rarely
// matched wherever controls.target already was, producing a visible jump
// right as the rotate began. This instead reuses OrbitControls itself
// (rather than a second, parallel camera controller like Shop mode's) but
// continuously cancels out the one part of its behavior that felt wrong:
// with nothing selected, a "rotate" orbits camera.position around a
// stale, arbitrary target, so a builder ends up circling some point that
// isn't where they're looking. Every 'change' event during such a drag
// restores camera.position to exactly where it was when the drag began,
// and instead moves the (otherwise invisible) target to stay a fixed
// distance directly ahead of that anchored position — mathematically,
// "look only" is just "orbit around a phantom point that tracks the
// camera" rather than a fixed world point. The net feel matches Shop
// mode's own look controls (position never moves, only facing direction
// changes) while staying inside OrbitControls' existing rotate/pan/dolly
// machinery rather than replacing it outright. freeLookActive/
// freeLookAnchorPosition themselves are declared up near
// pendingGestureCheck, not here, since the pointerdown/wheel listeners
// there need to reach them too.
controls.addEventListener('change', () => {
  if (pendingGestureCheck) {
    // #6121: a rotate is one finger (or the mouse) on the ground. A drag on a ring, an arrow or a trim handle, a drag on
    // the product's body, and anything with a second finger down are not, whatever the camera's own controls say they
    // are in: after a pinch that began on a handle they can be left saying "one-finger rotate", and the next drag on
    // an arrow then re-centred the camera on the product half way through, which moved the product under the finger
    // by anything from 2.4 m one way to 2.2 m the other for the same 48 px.
    const handleDrag = translateControls.dragging || rotateControls.dragging || trimControls.dragging || Boolean(bodyDrag);
    const isRotate = !handleDrag && activePointerCount <= 1 && (controls.state === ROTATE_STATE || controls.state === TOUCH_ROTATE_STATE);
    if (!isRotate) {
      pendingGestureCheck = false;
      // A pan or dolly starting right on the heels of a previous free-look
      // drag's damping tail (see below for why freeLookActive outlives the
      // drag itself) is a genuinely different gesture — don't keep pinning
      // position against it.
      freeLookActive = false;
    } else {
      // A tap that's about to *select* a different product also starts out
      // looking exactly like a one-finger rotate to OrbitControls (touch
      // jitter between press and release is enough to fire this "change"
      // event) — recentering here immediately would jump to whatever's
      // *currently* selected for an instant, since the tap's own "click"
      // handler (which would change the selection) hasn't run yet at this
      // point. Only committing to the recenter once real movement has
      // happened — reusing the same threshold the click handler itself
      // uses to tell a tap from a drag — means a plain tap never triggers
      // this at all, only an actual rotate does.
      const moved = rotatePress?.moved ?? 0; // #6121: this press's own finger, from where it landed
      if (moved > CLICK_DRAG_THRESHOLD_PX) {
        pendingGestureCheck = false;
        const pivot = getSelectionPivot();
        if (pivot) {
          freeLookActive = false;
          beginTargetTween(pivot);
        } else {
          freeLookActive = true;
          freeLookAnchorPosition.copy(camera.position);
        }
      }
    }
  }

  // Deliberately NOT reset on pointerup/pointercancel the way
  // pendingGestureCheck is — enableDamping means OrbitControls keeps
  // dispatching "change" events for a few frames after release as the
  // rotation coasts to a stop, and those damped frames need the exact same
  // position-pinning or the tail end of every free-look drag would yank
  // back to a stale-target orbit for its last few frames. It only turns
  // off above, once a genuinely different gesture (pan/dolly, or a rotate
  // that lands on a real selection) is confirmed.
  if (freeLookActive) {
    camera.getWorldDirection(cameraDirection);
    camera.position.copy(freeLookAnchorPosition);
    controls.target.copy(freeLookAnchorPosition).addScaledVector(cameraDirection, lastKnownDistance || 1);
  }

  const newDistance = camera.position.distanceTo(controls.target);
  if (selectedMeshes.size === 0 && !freeLookActive) {
    const dollyDelta = lastKnownDistance - newDistance;
    if (Math.abs(dollyDelta) > 1e-6) {
      camera.getWorldDirection(cameraDirection);
      controls.target.addScaledVector(cameraDirection, dollyDelta);
      // Free-flying like this has no built-in floor the way orbiting a
      // fixed target does — controls.maxDistance only bounds a single
      // dolly tick (see this block's own doc comment above), not the total
      // distance flown across many of them. A builder repeatedly zooming
      // to try to reach a product that turned out to be pathologically
      // oversized (an unconverted import defaulting to the wrong real-world
      // scale, say) could otherwise fly the target thousands of kilometers
      // from the landlet with no way back — camera.position ends up out
      // past camera.far, the whole scene renders as nothing but the flat
      // background sky color, and neither scrolling nor rotating gives any
      // visual cue which direction leads home. Clamping keeps every dolly
      // tick within a radius still comfortably inside camera.far, so the
      // landlet and sky stay visible and reachable no matter how much
      // scrolling happened trying to get away from (or into) something huge.
      controls.target.clampLength(0, MAX_FLY_TARGET_DISTANCE_M);
    }
  }
  lastKnownDistance = camera.position.distanceTo(controls.target);
});

const cameraDirection = new THREE.Vector3();

// Auto-pan the camera while dragging a product near a screen edge, so it
// can be moved further than what's currently in view — same idea as
// Figma/Slides' edge-scrolling. Only while the move gizmo itself is being
// dragged (not for camera rotate/pan), and driven every frame (not just on
// pointermove) so holding still right at the edge keeps panning.
const EDGE_PAN_ZONE_PX = 60;
const EDGE_PAN_SPEED_PX = 14;
const EDGE_PAN_MAX_PAN_FROM_DRAG_START_M = 15;
// Orbiting is already kept above ground by controls.maxPolarAngle, but that
// only constrains OrbitControls' own rotation math — it has no say over a
// direct camera.position mutation like this one. Dragging an item down
// toward the ground routinely puts the pointer near the bottom edge (the
// ground is lower on screen than the item started), which is exactly when
// this fires, so without its own floor this was the one path that could
// carry the camera through the ground.
const CAMERA_MIN_HEIGHT_M = 0.3;
let lastPointerClientPos = null;
window.addEventListener('pointermove', (event) => {
  lastPointerClientPos = { x: event.clientX, y: event.clientY };
});

// Standard perspective-camera screen-space pan math (same formula
// OrbitControls itself uses internally): scaling by the target's distance
// and tan(fov/2) makes a given pixel amount correspond to a consistent
// screen-space shift regardless of current zoom.
function panCameraByScreenPixels(dxPixels, dyPixels) {
  const targetDistance =
    camera.position.distanceTo(controls.target) * Math.tan((camera.fov / 2) * (Math.PI / 180));
  const scale = (2 * targetDistance) / renderer.domElement.clientHeight;
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
  const offset = new THREE.Vector3()
    .addScaledVector(right, dxPixels * scale)
    .addScaledVector(up, dyPixels * scale);
  // Shorten just the offset's vertical component, not the whole vector, so
  // a diagonal pan still slides sideways at full speed right up to the
  // floor instead of stopping dead the instant the floor is reached.
  if (offset.z < 0) {
    const headroom = camera.position.z - CAMERA_MIN_HEIGHT_M;
    offset.z = Math.max(offset.z, -Math.max(headroom, 0));
  }
  camera.position.add(offset);
  controls.target.add(offset);
}

function edgeStrength(distanceFromEdge) {
  if (distanceFromEdge >= EDGE_PAN_ZONE_PX) return 0;
  return 1 - Math.max(distanceFromEdge, 0) / EDGE_PAN_ZONE_PX;
}

// TransformControls remembers where the pointer's screen position hit an
// invisible drag plane at drag-start, using the camera at that instant —
// then, on every later pointer event, re-intersects that *same* plane
// using whichever camera exists *now*. Panning the camera mid-drag (see
// applyEdgePanWhileDraggingProduct) is exactly this: the finger hasn't
// moved, but the camera has, so the identical screen position now maps to
// a different 3D point, and the dragged item silently jumps by roughly
// however far the camera just moved — nothing in the UI shows this
// happened, only the final position looks wrong. Simulating a pointer-up
// immediately followed by a pointer-down at that same screen position
// re-anchors the drag to the post-pan camera before any further pointer
// movement can compound with the error. The axis is saved and restored
// directly (rather than re-detected via a fresh hover raycast) so a pan
// large enough to nudge the handle's screen position by a pixel can't
// cause the resync itself to lose the drag. suppressDragCycleSideEffects
// keeps this synthetic up/down pair from being read as a real drag
// ending and restarting (see wireDraggingBehavior).
function resyncTransformControlsDrag(transformControls, clientX, clientY) {
  if (!transformControls.dragging) return;
  const axis = transformControls.axis;
  const rect = renderer.domElement.getBoundingClientRect();
  const pointer = {
    x: ((clientX - rect.left) / rect.width) * 2 - 1,
    y: -((clientY - rect.top) / rect.height) * 2 + 1,
    button: 0,
  };
  suppressDragCycleSideEffects = true;
  transformControls.pointerUp(null);
  transformControls.axis = axis;
  transformControls.pointerDown(pointer);
  suppressDragCycleSideEffects = false;
}

function applyEdgePanWhileDraggingProduct() {
  if (!translateControls.dragging || !lastPointerClientPos) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const { x, y } = lastPointerClientPos;

  const rightStrength = edgeStrength(rect.right - x);
  const leftStrength = edgeStrength(x - rect.left);
  const topStrength = edgeStrength(y - rect.top);
  const bottomStrength = edgeStrength(rect.bottom - y);

  const dx = (rightStrength - leftStrength) * EDGE_PAN_SPEED_PX;
  const dy = (topStrength - bottomStrength) * EDGE_PAN_SPEED_PX;
  if (dx !== 0 || dy !== 0) {
    // The resync above re-anchors the drag plane every frame, but after the
    // camera has panned far enough from where the drag started, the plane
    // raycast itself becomes numerically unstable (the plane is nearly
    // edge-on to the view ray), which can snap the dragged object on the
    // next real pointer move. Capping cumulative edge-pan displacement
    // (relative to the camera's position when the drag began, not distance
    // to the object — a normal drag already starts with the camera tens of
    // meters from the object) keeps the camera clear of that zone.
    if (edgePanDragStartCameraPos) {
      const panned = camera.position.distanceTo(edgePanDragStartCameraPos);
      if (panned >= EDGE_PAN_MAX_PAN_FROM_DRAG_START_M) return;
    }
    panCameraByScreenPixels(dx, dy);
    resyncTransformControlsDrag(translateControls, x, y);
  }
}

// #2552: Build mode (and layout-preview, which shares this same camera/
// selection-adjacent machinery) registers this once on entry via
// registerModeFrameUpdate (world/scene.js) — see that module's own
// comment for why a single registered callback replaced animate()'s old
// `if (shopActive) {...} else {...}` branch. Shop mode registers its own
// movement+sky callback instead (see enterShopMode); Sell mode has no
// per-frame work of its own (paginated, static between page turns) and
// registers null (see enterSellMode).
// #3929: Build's level of detail (src/build/lod.js): the same apparent-size and triangle rules Shop
// uses, with the selected items and those around the orbit target always shown as themselves.
// #3929: identical items the builder is not working on are drawn by one instanced mesh per part
// (src/build/batching.js); every item's own object stays in the scene and is what a tap selects.
const buildBatching = createBuildBatching({ scene, isSelected: (mesh) => selectedMeshes.has(mesh) });
// #6102: the sync runs on the frame after the version pass, so no frame carries both (src/build/syncAfterPass.js).
const buildSyncAfterPass = createSyncAfterPass((objects) => buildBatching.sync(objects));
selectedMeshes.onAdd = (mesh) => buildBatching.releaseNow(mesh);
// #4003: items let in on the first load resolve out of fog (src/build/arrival.js).
const buildArrival = createBuildArrival({ parent: landletElevationGroup, anchor: () => ({ x: controls.target.x, y: controls.target.y }) });
const buildLod = createBuildLod({ camera, target: controls.target, arrival: buildArrival, getMeshes: () => productMeshes, isSelected: (mesh) => selectedMeshes.has(mesh), onTicked: (objects, forced) => buildSyncAfterPass.passed(objects, forced) });
window.__testBuildBatchCounts = () => buildBatching.counts();
window.__testBuildBatchQuietSyncs = () => buildBatching.quietSyncs; // #6096: syncs that returned at once, nothing having changed
window.__testBuildBatchPartialSyncs = () => buildBatching.partialSyncs; // #6102: syncs that looked again only at the groups of what had changed
window.__testBuildFadesInFlight = () => buildBatching.fadesInFlight; // e2e (#4115): version dissolves running now
window.__testBuildFadesStarted = () => buildBatching.fadesStarted; // e2e (#4115): how many have started
window.__testBuildWaitingGroups = () => buildBatching.waitingGroups; // e2e (#4235): a change is waiting for room
window.__testBuildHardSwaps = () => buildBatching.hardSwapCount; // e2e (#4235): items whose version changed in one frame, no dissolve
window.__testSetBuildBatching = (on) => buildBatching.setEnabled(on);
window.__testBuildLodTick = () => buildLod.update(performance.now(), true); // e2e: run a pass now
window.__testBuildLodCounts = () => buildLod.counts();
window.__testBuildCameraPose = () => ({ camera: { x: camera.position.x, y: camera.position.y, z: camera.position.z }, target: { x: controls.target.x, y: controls.target.y, z: controls.target.z } }); // #4159 e2e: where Build's camera is and what it looks at
window.__testBuildArrivingCount = () => buildArrival.arrivingCount(); // e2e: items still dissolving in (not batched yet)
window.__testSetBuildFullTriangleCap = (triangles) => buildLod.setFullTriangleCap(triangles);
window.__testSetBuildLodProtectNear = (on) => buildLod.setProtectNear(on);
window.__testSetBuildImplicitLodSets = (on) => buildLod.setImplicitSets(on); // #4115: loose items judged one by one again
window.__testBuildLodSetCount = () => buildLod.setCount(); // #4115: how many sets (bundles and loose walls) the pass sees
window.__testBuildRenderedTriangles = () => renderer.info.render.triangles; // the last frame's triangles
window.__testBuildRenderedCalls = () => renderer.info.render.calls; // the last frame's draw calls (#3929)
window.__testBuildLodTierOf = (instanceId) => productMeshes.find((mesh) => mesh.userData.instanceId === instanceId)?.userData.lodApplied ?? 'full';

// #4159 (leaf 1 of #4158): Build's camera from a keyboard, with Shop's keys (src/build/keyboardCamera.js).
// Keys held in Build only; a field, a dialog or a leaf with focus keeps its own keys (the same rule Shop
// uses), and every key lets go when the page loses focus so none stays stuck.
const buildKeysDown = new Set();
let buildKeysLastAt = null;
window.addEventListener('keydown', (event) => {
  if (currentMode !== 'build' || !isNavigationKeyEvent(event)) return;
  if (isItemKey(event, selectedMeshes.size === 1)) return; // #4162: Shift with these keys is the selected item's
  event.preventDefault(); // Page Up and Page Down would otherwise scroll the page
  buildKeysDown.add(event.code);
});
window.addEventListener('keyup', (event) => { buildKeysDown.delete(event.code); });
// #4161 (leaf 3 of #4158): Delete and undo/redo by key press the button of the same name, so a key and a
// tap do exactly the same thing (and Delete stays undoable).
window.addEventListener('keydown', (event) => {
  if (currentMode !== 'build') return;
  const usable = (button) => !button.disabled && !button.hidden && !sceneMutationBusy;
  const action = buildEditKeyAction(event, {
    hasSelection: selectedMeshes.size > 0 && usable(deleteBtn),
    canUndo: usable(undoBtn),
    canRedo: usable(redoBtn),
  });
  if (!action) {
    // #4574: Ctrl+Z or Ctrl+Y with nothing to undo or redo did nothing and said nothing; a screen reader hears why.
    const wanted = sceneMutationBusy ? null : buildEditKeyAction(event, { canUndo: true, canRedo: true });
    if (wanted === 'undo' && undoStack.length === 0) announceBuild('Nothing to undo.');
    else if (wanted === 'redo' && redoStack.length === 0) announceBuild('Nothing to redo.');
    return;
  }
  event.preventDefault(); // Backspace would otherwise go back a page, Ctrl+Z reach the browser
  ({ delete: deleteBtn, undo: undoBtn, redo: redoBtn })[action].click();
});
// #4162 (leaf 4 of #4158): Shift with the arrows, Page Up and Page Down, Q and E moves and turns the one
// selected item, a step per press like the card's Nudge pad (same pipeline, same limits and messages).
let lastItemKeyAt = 0;
let announceFlip = false;
// Says one sentence in Build's live region for a screen reader. The same sentence twice in a row is not read again,
// so every other call carries an invisible mark. (#4162 for the item keys, #4574 for Undo and Redo.)
function announceBuild(sentence) {
  if (!buildSelectStatusEl) return;
  announceFlip = !announceFlip;
  buildSelectStatusEl.textContent = sentence + (announceFlip ? '\u200b' : '');
}
function turnSelectedItem(degrees, axis = 'z') {
  if (selectedMeshes.size !== 1 || measureMode || sceneMutationBusy) return;
  const [mesh] = selectedMeshes;
  const next = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0), THREE.MathUtils.degToRad(degrees)).multiply(mesh.quaternion);
  runSyntheticDrag(rotateControls, mesh, () => mesh.quaternion.copy(next));
  refreshCardNumbers();
}
window.addEventListener('keydown', (event) => {
  if (currentMode !== 'build') return;
  const action = buildItemKeyAction(event, { singleSelected: selectedMeshes.size === 1 });
  if (!action) return;
  event.preventDefault();
  const now = performance.now();
  if (now - lastItemKeyAt < ITEM_KEY_MIN_GAP_MS) return;
  lastItemKeyAt = now;
  const [item] = selectedMeshes;
  const was = { position: item.position.clone(), quaternion: item.quaternion.clone() };
  if (action.type === 'nudge') nudgeSelectedItem(action.direction);
  else if (action.type === 'tilt') turnSelectedItem(action.degrees, action.axis);
  else turnSelectedItem(action.degrees);
  // A press that did something says so for a screen reader; one that did nothing already said why.
  const did = action.type === 'nudge' ? item.position.distanceTo(was.position) > 1e-4 : item.quaternion.angleTo(was.quaternion) > 1e-4;
  if (did) announceBuild(itemKeyAnnouncement(action, getUnits()));
});
window.addEventListener('blur', () => { buildKeysDown.clear(); });
function applyBuildKeyboardCamera(now) {
  if (buildKeysDown.size === 0 || currentMode !== 'build') { buildKeysLastAt = null; return; }
  const dt = buildKeysLastAt === null ? 0 : Math.min(0.1, (now - buildKeysLastAt) / 1000);
  buildKeysLastAt = now;
  if (dt <= 0) return;
  const next = stepBuildCamera(
    { camera: camera.position, target: controls.target },
    keyboardAxes(buildKeysDown), keyboardRise(buildKeysDown), dt,
    {
      maxPolarRad: controls.maxPolarAngle,
      maxTargetRadius: MAX_FLY_TARGET_DISTANCE_M,
    },
  );
  controls.target.set(next.target.x, next.target.y, next.target.z);
  camera.position.set(next.camera.x, next.camera.y, next.camera.z);
}

export function buildModeFrameUpdate(now) {
  // #3302: feed the Submit feedback ring buffer from Build too (it is
  // throttled to ~1Hz inside recordRenderStateSample, so calling every frame
  // is cheap). Each field below was added for #3302 so a report sent from
  // Build says where the camera was and what was selected/refused.
  recordRenderStateSample(now, {
    mode: currentMode, // #3302: which mode the report came from
    cameraPosition: { x: camera.position.x, y: camera.position.y, z: camera.position.z }, // #3302: orbit camera pose
    cameraTarget: { x: controls.target.x, y: controls.target.y, z: controls.target.z }, // #3302: what the orbit camera looks at
    selectedInstanceIds: [...selectedMeshes].map((m) => m.userData.instanceId).filter(Boolean).slice(0, 50), // #3302: capped so a wall of 800 items doesn't bloat the report
    selectedCount: selectedMeshes.size, // #3302: true size when the id list above is capped
    lastSelectionActionStatus: lastSelectionActionStatusText || null, // #3302: last Group/refusal text shown
    // added for #4241 -- the owner saw Build zoom way out once while turning a bundle and could not repeat it; the pose
    // above shows THAT the view moved, this shows what the gesture machinery thought was going on at that second (a
    // ring held and which, how many fingers down, a re-centre tween or a free-look pin running), to tell a second
    // finger, a tween and a pin apart. Remove once #4241 is closed and the cause (or its absence) is settled.
    gesture: {
      ringHeld: rotateControls.dragging ? rotateControls.axis : null,
      moveHeld: Boolean(translateControls.dragging),
      pointers: activePointerCount,
      tween: targetTween.active,
      freeLook: freeLookActive,
    },
    // added for #5594 -- the owner finds only one Undo step in Build where the history holds 50; this says how deep the history is and the
    // last few times it was cleared or a gesture's step was not recorded, with the reason, to tell a reconcile with the server from a
    // dropped push. Remove once #5594 is closed and the cause is settled.
    undoHistory: { undo: undoStack.length, redo: redoStack.length, recent: undoHistoryLog.recent(5) },
    ...frameMonitorSample(now), // added for #3396 -- load freeze; need the longest gap between frames in the last second and the long-task count to tell a main-thread stall from a slow network
  });
  // #4413: a bundle's rings hang on a pivot (groupRotatePivot) that was placed at the bundle's centre when it was
  // selected; a single item's rings hang on the item itself, so they follow it. When the bundle moves by a body drag,
  // an undo or redo, a nudge or a paste, the pivot is put back on its centre here, every frame, except while a ring
  // is held (then the pivot is the thing being turned and the turn moves the bundle round it).
  if (rotateControls.object === groupRotatePivot && !rotateControls.dragging && selectedMeshes.size > 0) {
    groupRotatePivot.position.copy(bundlePivot([...selectedMeshes].map((mesh) => mesh.position)));
  }
  if (translateControls.object === groupMovePivot && !translateControls.dragging && !bodyDrag?.started && selectedMeshes.size > 0) {
    groupMovePivot.position.copy(bundlePivot([...selectedMeshes].map((mesh) => mesh.position))); // #4410: the bundle's axes
  }
  updateTargetTween(now);
  applyEdgePanWhileDraggingProduct();
  applyBuildKeyboardCamera(now);
  controls.update();
  buildSyncAfterPass.frame(); // #6102: the batching sync of the pass before, on a frame of its own
  buildLod.update(now); // #3929: what each item is drawn from, a quarter-second tick
  buildBatching.update(now); // #4115: a change of version dissolves; nothing when none is running
  buildArrival.update(); // #4003: fog and dissolve of the items just let in; nothing when none
  // A selected item's box must track it live while the translate/rotate
  // gizmo drags it, so the boxes are recomputed here every frame rather than
  // only on selection change (#3324: one union box per bundle, the fill
  // reading the very same box so the two never drift apart).
  updateSelectionBoxes();
  updateItemCard(selectionBounds, { holding: translateControls.dragging || rotateControls.dragging || trimControls.dragging });
  // #1950: same "recomputed every frame, not just on change" reasoning as
  // selectionOutlines just above -- a highlighted item being dragged by the
  // gizmo (it can be selected and low-stock-matching at once) needs its
  // highlight to track it live too.
  for (const [mesh, { helper, fill }] of lowStockHighlights) {
    helper.update();
    scratchBox.setFromObject(mesh);
    scratchBox.getSize(scratchBoxSize);
    scratchBox.getCenter(scratchBoxCenter);
    fill.scale.copy(scratchBoxSize).multiplyScalar(SELECTION_FILL_PADDING);
    fill.position.copy(scratchBoxCenter);
  }
}

// Which landlet this session builds on: a builder's own claimed landlet if
// they already have one, otherwise a modal letting them claim a fresh one
// from whatever's currently available. Landlets start as `greenbelt`
// (claimable) once procedurally generated and enclosed by the growing world
// circle — see docs/API.md's world/landlet sections. If the backend is
// unreachable, this throws and bootstrap()'s own fallback below takes over
// before the modal is ever shown, same as it always has for catalog/instance
// fetches — there's nothing to claim in offline/local-fallback mode.
// #3873: Build's start used to ask for "my lándlet" only after the builder id had come back (builders/me, then the
// lándlet list: two requests back to back). The list can answer `ownerBuilderId=me` from the session, so for an
// account already known to be verified (the same test the verification step uses, so nothing new is ever refused)
// it is asked while the builder id is still on its way. A failed or skipped early ask falls back to the old order.
let earlyOwnedLandlets = null;
export function startEarlyOwnedLandletLookup() {
  earlyOwnedLandlets = null;
  const user = currentAuthUser;
  if (!user || !user.ageAttested || user.trustTier === 'none') return;
  if (sessionStorage.getItem(BUILD_TARGET_LANDLET_ID_KEY)) return; // a chosen lándlet needs no lookup
  earlyOwnedLandlets = fetchLandlets({ status: 'claimed', ownerBuilderId: 'me', limit: 1 }).catch(() => null);
}

export async function resolveLandletId() {
  // #1150: "My Lands" (a builder can own more than one claimed landlet —
  // auctions can transfer extra ones in, see ownedLandletsByBuilderId's own
  // comment in worker/index.js) sets this to jump straight to a specific
  // one rather than always landing on whichever this plain `limit: 1`
  // query happens to return first.
  const targetLandletId = sessionStorage.getItem(BUILD_TARGET_LANDLET_ID_KEY);
  sessionStorage.removeItem(BUILD_TARGET_LANDLET_ID_KEY);
  if (targetLandletId) return targetLandletId;
  const early = earlyOwnedLandlets;
  earlyOwnedLandlets = null;
  const owned = (early ? await early : null) ?? await fetchLandlets({ status: 'claimed', ownerBuilderId: builderId, limit: 1 });
  if (owned.length > 0) return owned[0].landletId;
  return runClaimFlow();
}

// #2565 (leaf of #2504/#2500, Option A per owner decision 2026-10-28): the
// Settings modal's Build tab -- extracted wholesale from src/main.js.
// settings/modal.js's renderSettingsSection just calls
// renderBuildSettingsSection() below rather than reaching into this
// module's own state directly.

// Land cap (docs/SPEC.md §3, docs/API.md's "Land cap") — a builder-account
// fact, not tied to the currently-active landlet the way Publish/Version
// History below are, so this shows regardless of currentMode/
// currentLandletId (as long as a builder identity has actually been
// chosen at all this session — builderId can still be null if Settings is
// opened from Shop mode before ever entering Build).
async function renderLandCapField() {
  const myToken = settingsRenderToken;
  // builderId can be null here purely because Settings was opened from Shop
  // mode before Build mode ever ran ensureBuilderIdentity() this session —
  // not because the visitor is actually logged out. If they already have a
  // session, silently establish it the same way (requireLogin's own
  // `if (currentAuthUser) return currentAuthUser` means this never pops a
  // login prompt) instead of just leaving this whole field missing.
  if (!builderId && currentAuthUser) setBuilderId(await ensureBuilderIdentity());
  // #905: a tab switch (or modal reopen) during that await already tore
  // down and rebuilt settingsSectionEl for a different tab — appending
  // below would land this field there instead of silently vanishing with
  // it, same as a stale renderNotifications/renderForLandlet call already
  // gets caught by their own load tokens.
  if (myToken !== settingsRenderToken) return;
  if (!builderId) return;
  const field = document.createElement('div');
  field.id = 'land-cap-field';
  field.className = 'settings-field';
  const fieldLabel = document.createElement('span');
  fieldLabel.textContent = 'Lándlet cap';
  field.appendChild(fieldLabel);
  const status = document.createElement('div');
  status.className = 'settings-empty-note';
  status.textContent = 'Loading…';
  field.appendChild(status);
  appendToMoreFold(field);
  try {
    // ownedAreaM2 comes straight from the builder object now (#312) —
    // the backend's own recomputeLandCap already sums every owned
    // landlet's ground area *and* every level's own cap_consumed_m2
    // (docs/API.md's "Vertical construction") to grow landCapM2 itself,
    // so reading it back here is both more accurate (a frontend-side sum
    // over fetchAllLandlets alone silently ignored level area) and
    // cheaper (no second paginated fetch needed at all). Uses
    // fetchMyBuilder (GET /api/builders/me) rather than scanning the full
    // GET /api/builders roster for this account's own row (found via
    // #711's own investigation: the full-roster fetch this used to do
    // would silently stop finding a late-signed-up builder's own row the
    // moment that list endpoint gets capped) — this account's own record
    // is always exactly what's needed here, never anyone else's.
    const me = await fetchMyBuilder();
    const ownedAreaM2 = me.ownedAreaM2 ?? 0;
    status.textContent = `You own ${formatArea(ownedAreaM2, 0)} of your ${formatArea(me.landCapM2, 0)} cap. ` +
      'Your cap grows automatically as you earn higgles from selling lándlets via auction — never purchasable with cash.';
  } catch (err) {
    status.textContent = err.message || 'Couldn\'t load your lándlet cap.';
  }
}

function renderBuilderIdentityField() {
  renderIdentityField('Builder', {
    fetchProfile: fetchMyBuilder,
    idKey: 'builderId',
    renameProfile: (id, label) => renameBuilder(id, label),
    deleteProfile: (id) => deleteBuilder(id),
    // #740: deleteBuilder hard-deletes the builder row, including any
    // real-money-backed higgles balance on it — nothing preserves or
    // refunds it. Disclose the actual amount at stake rather than leaving
    // it a silent side effect of "this can't be undone".
    deleteWarning: (profile) => {
      const balanceCents = profile?.higglesBalanceCents ?? 0;
      const balanceNote = balanceCents > 0
        ? ` You'll also forfeit your ${formatHiggles(balanceCents)} higgles balance — it cannot be recovered.`
        : '';
      return `Reset your builder profile? Any lándlet you currently own is released back to greenbelt (its build is cleared) — this can't be undone.${balanceNote} Your login stays active either way; use Delete account under Account above to delete that too.`;
    },
    // #2068: Reset Profile releases any owned lándlet back to greenbelt
    // server-side (see deleteWarning's own wording above) -- currentLandletId
    // must be cleared alongside builderId, not left stale, since it's no
    // longer a landlet this session owns. Previously harmless (nothing in
    // Settings > Build auto-fetched anything landlet-ownership-gated), but
    // renderSoldOutMarkersSection's own auto-fetch surfaced it: the very
    // next full renderSettingsSection() redraw this same Reset Profile
    // triggers would otherwise still query the old, just-released landlet
    // and get a real 403 back.
    onDeleted: () => { setBuilderId(null); setCurrentLandletId(null); },
    // #741: keep Shop mode's own "Built by X" attribution (populated once
    // in enterShopMode) from showing a stale pre-rename label for the rest
    // of this session.
    onRenamed: (id, label) => { setShopBuilderLabel(id, label); },
    // #4019: the username sits in the "Profile, lándlet cap and stock" row.
    container: moreFoldEl,
  });
}

// #723: #624/#625 shipped GET/POST /api/builders/me/stripe-account and
// .../redeem — a builder's own exit from higgles to real cash — but
// nothing in this file ever called either. Lives alongside Land Cap
// above, not the Sell tab's own payout section, since redeeming a
// higgles balance is a builder-account concern independent of whether
// this account also sells anything. Reuses renderSellSettingsSection's
// own Stripe Custom-account onboarding form almost verbatim (same
// fields, different account row) rather than sharing code with it, to
// avoid touching that already-working, real-money-adjacent flow.
async function renderRedeemHigglesField() {
  const myToken = settingsRenderToken;
  if (!builderId && currentAuthUser) setBuilderId(await ensureBuilderIdentity());
  // #905: see renderLandCapField's own comment — a tab switch/modal reopen
  // during that await already tore down settingsSectionEl for a different
  // tab, so this real-money redemption form must not land there.
  if (myToken !== settingsRenderToken) return;
  if (!builderId) return;

  const statusField = document.createElement('div');
  statusField.className = 'settings-field';
  const statusLabel = document.createElement('span');
  statusLabel.textContent = 'Redeem higgles';
  statusField.appendChild(statusLabel);
  const statusNote = document.createElement('div');
  statusNote.className = 'settings-empty-note';
  statusNote.setAttribute('role', 'status');
  statusNote.setAttribute('aria-live', 'polite');
  statusNote.textContent = 'Loading…';
  statusField.appendChild(statusNote);
  higglesHost().appendChild(statusField);
  // #4709: what the available figure is made of sits right under it, above the payout-account form (which can be a
  // dozen fields long for someone who has not set one up).
  const earningsSlot = document.createElement('div');
  higglesHost().appendChild(earningsSlot);
  renderHigglesEarningsField(earningsSlot, { isCurrent: () => myToken === settingsRenderToken });
  // #5912: and every change to the balance itself, named, under it.
  const historySlot = document.createElement('div');
  higglesHost().appendChild(historySlot);
  renderHigglesHistoryField(historySlot, { isCurrent: () => myToken === settingsRenderToken });

  const formField = document.createElement('div');
  formField.className = 'settings-field';
  higglesHost().appendChild(formField);
  // #1912: exposes this call's own formField so a test can tell a fixed
  // early-return (no children ever appended to it) apart from the
  // pre-fix behavior (the form still gets built and appended onto this
  // now-detached node after a superseded tab switch) -- there's no
  // DOM-visible difference to check otherwise, since this appendChild
  // above (unlike renderSellSettingsSection's later, gated
  // settingsSectionEl.appendChild(payoutsField)) is the last direct
  // append to the live settingsSectionEl either way.
  window.__testLastRedeemFormField = formField;

  let redeemStatus;
  try {
    // #2928: back from Stripe's own onboarding step, re-read Stripe's view
    // first (best-effort) so the status below reflects it.
    if (consumeStripeReturnMarker()) await refreshBuilderStripeAccount().catch(() => {});
    redeemStatus = await fetchBuilderRedeemStatus();
  } catch (err) {
    statusNote.textContent = err.message || 'Couldn\'t load your redemption status.';
    statusNote.classList.add('error');
    return;
  }
  // #1912: a tab switch (or modal reopen) during that await already tore
  // down and rebuilt settingsSectionEl for a different tab — same #1732/#905
  // guard renderSellSettingsSection already has after its own second await.
  if (myToken !== settingsRenderToken) return;

  function describeAccountStatus() {
    if (!redeemStatus.configured) {
      return "Stripe payouts aren't set up on this server yet — check back later.";
    }
    if (redeemStatus.status === 'complete') return 'Your payout account is fully set up.';
    if (redeemStatus.status === 'requirements_due') {
      if ((redeemStatus.requirementProblems || []).length > 0) return redeemStatus.requirementProblems.join(' '); // #5228: same as the seller leaf
      const own = ownRequirementsDue(redeemStatus);
      // Anything only Stripe collects is covered by the "Continue with
      // Stripe" step, not listed here.
      return own.length > 0
        ? ownRequirementsSentence(own) // #5228: the form's own labels, never Stripe's requirement names
        : 'Your account needs one more step with Stripe.';
    }
    if (redeemStatus.status === 'action_needed') {
      // #5228: same wording as the seller leaf.
      if ((redeemStatus.requirementProblems || []).length > 0) return redeemStatus.requirementProblems.join(' '); // #5228
      return (redeemStatus.stripeStepRequirements || []).length > 0
        ? 'Stripe could not verify your details yet and needs a bit more from you.'
        : 'Stripe flagged an issue with this account — resubmit below.';
    }
    if (isStripeChecking(redeemStatus)) return STRIPE_CHECKING_TEXT; // #5228: same words as the seller leaf
    if (redeemStatus.connected) return 'Your account was created — verification is pending.';
    return 'Not set up yet. Redeeming higgles for cash needs this first.';
  }

  function refreshStatusNote() {
    // added for #3077 -- a redemption left pending leaves nothing "available",
    // so say plainly that money is still on its way and how to finish it.
    const pendingNote = redeemStatus.pendingRedemption
      ? ` You have a redemption of ${formatHiggles(redeemStatus.pendingRedemption.amountCents)} that has not been sent to your bank yet. Press the button below to finish it.`
      : '';
    statusNote.textContent = `Available to redeem: ${formatHiggles(redeemStatus.availableCents)} — ${describeAccountStatus()}${pendingNote}`;
    statusNote.classList.remove('error');
    syncStripeStepPrompt(statusField, 'builder', redeemStatus);
  }
  refreshStatusNote();
  // #5228: while Stripe is still checking, ask again a few times (same watch as the seller leaf) and show the answer.
  if (isStripeChecking(redeemStatus)) {
    watchStripeCheck({
      read: async () => { await refreshBuilderStripeAccount(); return fetchBuilderRedeemStatus(); },
      isStale: () => myToken !== settingsRenderToken,
      onSettled: (fresh) => { redeemStatus = fresh; refreshStatusNote(); },
    });
  }

  const fields = [
    ['firstName', 'First name', 'text'],
    ['lastName', 'Last name', 'text'],
    // #5164 B: month, day, year, the order the seller's payout form asks (and the order a box hands over to the next).
    ['dobMonth', 'Birth month', 'number'],
    ['dobDay', 'Birth day', 'number'],
    ['dobYear', 'Birth year', 'number'],
    ['ssnLast4', 'SSN (last 4 digits)', 'text'],
    // #2927: Stripe started requiring this once account creation moved to
    // Accounts v2 (#2924) -- it never asked for it under v1.
    ['phone', 'Phone number', 'tel'],
    ['addressLine1', 'Street address', 'text'],
    ['addressCity', 'City', 'text'],
    ['addressState', 'State', 'text'],
    ['addressPostalCode', 'ZIP code', 'text'],
    ['addressCountry', 'Country', 'text'],
    ['routingNumber', 'Bank routing number', 'text'],
    ['accountNumber', 'Bank account number', 'text'],
  ];
  const inputs = {};
  const form = document.createElement('div');
  form.className = 'stripe-onboarding-form';
  for (const [key, fieldLabel, type] of fields) {
    const label = document.createElement('label');
    label.textContent = fieldLabel;
    const input = document.createElement('input');
    input.type = type;
    if (key === 'phone') attachPhoneFormat(input); // #5164
    if (key === 'dobMonth') { input.min = '1'; input.max = '12'; }
    if (key === 'dobDay') { input.min = '1'; input.max = '31'; }
    label.appendChild(input);
    if (key === 'addressCountry') fixCountryToUnitedStates(input); // #5164
    if (key === 'ssnLast4') attachSsnLast4(input); // #5164 C: the same grey xxx-xx- lead as the seller's payout form (parity across the two payout forms)
    form.appendChild(label);
    inputs[key] = input;
  }
  // #1940: dobDay's own max (31) never accounted for which month was
  // entered -- keep it in sync so the browser's own number-input
  // clamping/invalid-state catches Feb 30 etc. before submit does.
  function refreshDobDayMax() {
    const month = parseInt(inputs.dobMonth.value, 10);
    const year = parseInt(inputs.dobYear.value, 10);
    if (!Number.isFinite(month) || month < 1 || month > 12) return;
    inputs.dobDay.max = String(daysInMonth(Number.isFinite(year) ? year : new Date().getUTCFullYear(), month));
  }
  inputs.dobMonth.addEventListener('input', refreshDobDayMax);
  inputs.dobYear.addEventListener('input', refreshDobDayMax);
  attachDobAutoAdvance({ month: inputs.dobMonth, day: inputs.dobDay, year: inputs.dobYear }); // #5164 B: parity with the seller's payout form
  const submitBtn = document.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'version-action-btn';
  submitBtn.textContent = redeemStatus.connected ? 'Update payout account' : 'Set up payout account';
  form.appendChild(submitBtn);
  const formStatus = document.createElement('div');
  formStatus.className = 'settings-empty-note';
  form.appendChild(formStatus);

  submitBtn.addEventListener('click', async () => {
    formStatus.textContent = '';
    formStatus.classList.remove('error');
    submitBtn.disabled = true;
    // #5233: parity with the seller's payout form: locked (what was typed stays) and says it is working while the request is out.
    const stopWorking = startWorking(form, PAYOUT_WORKING_LINE, { after: formStatus });
    try {
      const updated = await submitBuilderStripeAccount({
        individual: {
          firstName: inputs.firstName.value,
          lastName: inputs.lastName.value,
          dobDay: Number(inputs.dobDay.value),
          dobMonth: Number(inputs.dobMonth.value),
          dobYear: Number(inputs.dobYear.value),
          ssnLast4: inputs.ssnLast4.value,
          phone: phoneToSend(inputs.phone.value),
          addressLine1: inputs.addressLine1.value,
          addressCity: inputs.addressCity.value,
          addressState: inputs.addressState.value,
          addressPostalCode: inputs.addressPostalCode.value,
          addressCountry: inputs.addressCountry.value,
        },
        externalAccount: {
          routingNumber: inputs.routingNumber.value,
          accountNumber: inputs.accountNumber.value,
          currency: 'usd',
        },
      });
      redeemStatus = { ...redeemStatus, ...updated };
      // #1403: submitBtn's "Set up"/"Update payout account" label (line
      // 5918 above) is only ever set once, at this function's own initial
      // render, gated on redeemStatus.connected as it stood then — a
      // first-time submit flips connected from false to true right here,
      // but nothing re-evaluated that gate afterward, so the button kept
      // reading "Set up payout account" until the tab was closed and
      // reopened. Same renderSettingsSection() full-redraw idiom #1373
      // already uses for the sibling Sell tab's own onboarding form.
      renderSettingsSection();
      return;
    } catch (err) {
      formStatus.textContent = err.message || 'Couldn\'t submit — check the fields above.';
      formStatus.classList.add('error');
    } finally {
      stopWorking();
      submitBtn.disabled = false;
    }
  });

  formField.appendChild(form);

  // #5228 (leaf 5; parity with Sell's Payouts leaf): a payout account that exists can have only its bank account changed, without
  // retyping who it belongs to. Two fields and one sentence; the page checks the numbers with the server's own sentences, a refusal is
  // shown as the server says it with what was typed kept, and on success the section is redrawn and says once that the change was made.
  if (redeemStatus.connected) {
    const bankOpen = document.createElement('button');
    bankOpen.type = 'button';
    bankOpen.className = 'version-action-btn';
    bankOpen.textContent = 'Change bank account';
    bankOpen.setAttribute('aria-expanded', 'false');
    const bankForm = document.createElement('div');
    bankForm.className = 'stripe-onboarding-form stripe-bank-only-form';
    bankForm.hidden = true;
    const bankWhy = document.createElement('div');
    bankWhy.className = 'settings-empty-note';
    bankWhy.textContent = BANK_ONLY_WHY;
    bankForm.appendChild(bankWhy);
    const bankInputs = {};
    for (const [key, fieldLabel] of [['routingNumber', 'Routing number'], ['accountNumber', 'Account number']]) {
      const label = document.createElement('label');
      label.textContent = fieldLabel;
      const input = document.createElement('input');
      input.type = 'text';
      input.inputMode = 'numeric';
      input.autocomplete = 'off';
      label.appendChild(input);
      bankForm.appendChild(label);
      bankInputs[key] = input;
    }
    const bankSave = document.createElement('button');
    bankSave.type = 'button';
    bankSave.className = 'version-action-btn';
    bankSave.textContent = 'Save bank account';
    const bankCancel = document.createElement('button');
    bankCancel.type = 'button';
    bankCancel.className = 'version-action-btn';
    bankCancel.textContent = 'Cancel';
    const bankStatus = document.createElement('div');
    bankStatus.className = 'settings-empty-note';
    bankStatus.setAttribute('role', 'status');
    bankStatus.setAttribute('aria-live', 'polite');
    bankForm.append(bankSave, bankCancel, bankStatus);
    const sayBank = (text, isError = true) => { bankStatus.textContent = text; bankStatus.classList.toggle('error', Boolean(text) && isError); };
    bankOpen.addEventListener('click', () => {
      bankForm.hidden = false;
      bankOpen.hidden = true;
      bankOpen.setAttribute('aria-expanded', 'true');
      bankInputs.routingNumber.focus({ preventScroll: true });
    });
    bankCancel.addEventListener('click', () => {
      sayBank('');
      bankInputs.routingNumber.value = '';
      bankInputs.accountNumber.value = '';
      bankForm.hidden = true;
      bankOpen.hidden = false;
      bankOpen.setAttribute('aria-expanded', 'false');
      bankOpen.focus({ preventScroll: true });
    });
    bankSave.addEventListener('click', async () => {
      const wrong = bankNumbersMessage(bankInputs.routingNumber.value, bankInputs.accountNumber.value);
      if (wrong) { sayBank(wrong); (wrong.startsWith('The routing') ? bankInputs.routingNumber : bankInputs.accountNumber).focus({ preventScroll: true }); return; }
      sayBank('');
      bankSave.disabled = true;
      bankCancel.disabled = true;
      const stopWorking = startWorking(bankForm, BANK_ONLY_WORKING_LINE, { after: bankStatus });
      try {
        const updated = await changeBuilderBankAccount({ routingNumber: bankInputs.routingNumber.value, accountNumber: bankInputs.accountNumber.value });
        stopWorking();
        redeemStatus = { ...redeemStatus, ...updated };
        bankInputs.routingNumber.value = '';
        bankInputs.accountNumber.value = '';
        bankForm.hidden = true;
        bankOpen.hidden = false;
        bankOpen.setAttribute('aria-expanded', 'false');
        refreshStatusNote();
        bankChanged.textContent = 'Your bank account was changed.';
      } catch (err) {
        stopWorking();
        sayBank(err.message || 'The bank account could not be changed just now. Nothing was changed. Try again in a moment.');
      } finally {
        bankSave.disabled = false;
        bankCancel.disabled = false;
      }
    });
    const bankChanged = document.createElement('div');
    bankChanged.className = 'settings-empty-note';
    bankChanged.setAttribute('role', 'status');
    bankChanged.setAttribute('aria-live', 'polite');
    formField.append(bankOpen, bankChanged, bankForm);
  }

  // #5492 (parity with the seller leaf's Cash out): Redeem is drawn only for a payout account that can be paid into. The server refuses
  // a redemption for any other account, so for anyone else it is a control that can only refuse ("a control is not drawn for a
  // person it can only refuse"); a line says what is owed and that it is paid once the account is set up.
  const canRedeem = redeemStatus.status === 'complete';
  if (!canRedeem && (redeemStatus.availableCents > 0 || redeemStatus.pendingRedemption)) {
    const waitNote = document.createElement('div');
    waitNote.className = 'settings-empty-note';
    waitNote.textContent = 'This is paid out once your payout account is set up.';
    formField.appendChild(waitNote);
  }
  if (canRedeem && (redeemStatus.availableCents > 0 || redeemStatus.pendingRedemption)) {
    const redeemBtn = document.createElement('button');
    redeemBtn.type = 'button';
    redeemBtn.className = 'version-action-btn';
    redeemBtn.textContent = redeemStatus.pendingRedemption
      ? `Finish pending redemption of ${formatHiggles(redeemStatus.pendingRedemption.amountCents)}`
      : 'Redeem';
    // #5910 (leaf 7): the payment provider's charge, named as theirs, shown before the button and confirmed before anything is sent.
    const chargeView = redeemChargeView(redeemStatus);
    if (chargeView) {
      const chargeNote = document.createElement('div');
      chargeNote.className = 'settings-empty-note redeem-charge-note';
      chargeNote.textContent = chargeView.text;
      formField.appendChild(chargeNote);
    }
    formField.appendChild(redeemBtn);
    const redeemStatusNote = document.createElement('div');
    redeemStatusNote.className = 'settings-empty-note';
    formField.appendChild(redeemStatusNote);

    redeemBtn.addEventListener('click', async () => {
      redeemStatusNote.textContent = '';
      redeemStatusNote.classList.remove('error');
      if (chargeView) {
        const sure = await confirmDestructive({ title: 'Redeem higgles', message: chargeView.confirmMessage, confirmLabel: chargeView.confirmLabel, variant: 'primary' });
        if (!sure) return;
      }
      redeemBtn.disabled = true;
      try {
        const wasPending = !!redeemStatus.pendingRedemption;
        const result = await redeemHiggles(undefined, chargeView ? chargeView.chargeCents : undefined);
        redeemStatusNote.textContent = result.chargeCents > 0
          ? `Redeemed ${formatHiggles(result.redeemedCents)}. The payment provider charged ${formatHiggles(result.chargeCents)}, so ${formatHiggles(result.sentCents)} was sent to your bank.`
          : `Redeemed ${formatHiggles(result.redeemedCents)}.`;
        if (wasPending) {
          // #3077: the pending redemption is finished; nothing left to retry.
          redeemStatus = { ...redeemStatus, pendingRedemption: null };
          redeemBtn.hidden = true;
          refreshStatusNote();
        }
      } catch (err) {
        // Currently always hits here — #653 pauses every redemption
        // pending a fraud-provenance design, and the server's own error
        // message already explains that clearly; surfaced as-is rather
        // than special-cased.
        redeemStatusNote.textContent = err.message || 'Couldn\'t redeem right now.';
        redeemStatusNote.classList.add('error');
      } finally {
        redeemBtn.disabled = false;
      }
    });
  }
}

// Publish + Version History (see docs/API.md's "Landlet drafts"/"Landlet
// versions") — the one place the already-existing draft/version/activate
// backend gets a frontend. Only meaningful while actually in Build mode on
// a claimed landlet (Settings itself stays reachable from Shop too, but
// there's no landlet to publish from there).
// #3652: Redeem Higgles, Sell your lándlet and Active Auctions are occasional money matters, so they
// sit behind one closed row. #4019: the rest of what a builder rarely touches (username and reset,
// lándlet cap, low stock, sold-out markers) sits behind a second closed row, and Version history shows
// only its latest version with the earlier ones folded, so the tab's first screen is Publish and the
// live version (the tall tab covered 86% of a phone screen with all of it open). The folds are made
// first, so fields that load later go into them, whatever order their requests come back in.
let higglesFoldEl = null;
const higglesHost = () => higglesFoldEl || settingsSectionEl;
let moreFoldEl = null;
// Whether the "Profile, lándlet cap and stock" row is open, kept across the redraws one open Settings
// makes (a rename redraws the tab and must not shut the row it was made in); each time Settings opens
// the row starts closed again (resetBuildSettingsFolds).
let buildMoreFoldOpen = false;
export function resetBuildSettingsFolds() { buildMoreFoldOpen = false; }
function appendToMoreFold(el) {
  if (moreFoldEl && moreFoldEl.parentNode === settingsSectionEl) moreFoldEl.appendChild(el);
  else settingsSectionEl.appendChild(el);
}
// Publish, Version history and Saved layouts sit above both closed rows.
function appendAboveFolds(el) {
  if (higglesFoldEl && higglesFoldEl.parentNode === settingsSectionEl) settingsSectionEl.insertBefore(el, higglesFoldEl);
  else settingsSectionEl.appendChild(el);
}

export function renderBuildSettingsSection() {
  const fold = document.createElement('details');
  fold.className = 'settings-account-fold settings-higgles-fold';
  const foldSummary = document.createElement('summary');
  foldSummary.textContent = 'Higgles and auctions';
  fold.appendChild(foldSummary);
  settingsSectionEl.appendChild(fold);
  higglesFoldEl = fold;
  const moreFold = document.createElement('details');
  moreFold.className = 'settings-account-fold settings-more-fold';
  const moreSummary = document.createElement('summary');
  moreSummary.textContent = 'Profile, lándlet cap and stock';
  moreFold.appendChild(moreSummary);
  moreFold.open = buildMoreFoldOpen;
  moreFold.addEventListener('toggle', () => { buildMoreFoldOpen = moreFold.open; });
  settingsSectionEl.appendChild(moreFold);
  moreFoldEl = moreFold;
  renderBuilderIdentityField();
  renderLandCapField();
  renderRedeemHigglesField();
  renderAuctionSection();
  renderLowStockSection();
  renderSoldOutMarkersSection();
  if (currentMode !== 'build' || !currentLandletId) {
    const note = document.createElement('div');
    note.className = 'settings-empty-note';
    note.textContent = 'Enter Build mode on a claimed lándlet to publish or manage versions.';
    settingsSectionEl.insertBefore(note, fold);
    return;
  }
  const landletId = currentLandletId;

  const publishField = document.createElement('div');
  publishField.className = 'settings-field';
  const publishLabel = document.createElement('span');
  publishLabel.textContent = 'Publish';
  publishField.appendChild(publishLabel);
  const publishHint = document.createElement('div');
  publishHint.className = 'settings-empty-note';
  publishHint.textContent = 'Shoppers see whatever was last published here, not your live edits, until you publish again.';
  publishField.appendChild(publishHint);
  const publishBtn = document.createElement('button');
  publishBtn.type = 'button';
  publishBtn.className = 'version-action-btn';
  publishBtn.textContent = 'Publish';
  publishField.appendChild(publishBtn);
  const publishStatus = document.createElement('div');
  publishStatus.id = 'build-publish-status';
  publishStatus.className = 'settings-empty-note';
  publishField.appendChild(publishStatus);
  appendAboveFolds(publishField);

  const historyField = document.createElement('div');
  historyField.className = 'settings-field';
  const historyLabel = document.createElement('span');
  historyLabel.textContent = 'Version history';
  historyField.appendChild(historyLabel);
  const historyList = document.createElement('div');
  historyList.className = 'version-list';
  historyField.appendChild(historyList);
  // #4019: only the newest version is on the first screen; the earlier ones (and Load more) are in a
  // closed row below it, drawn only once there is an earlier version to show.
  const earlierFold = document.createElement('details');
  earlierFold.className = 'settings-account-fold settings-earlier-versions';
  earlierFold.hidden = true;
  const earlierSummary = document.createElement('summary');
  earlierSummary.textContent = 'Earlier versions';
  earlierFold.appendChild(earlierSummary);
  const earlierList = document.createElement('div');
  earlierList.className = 'version-list';
  earlierFold.appendChild(earlierList);
  const historyLoadMoreBtn = document.createElement('button');
  historyLoadMoreBtn.type = 'button';
  historyLoadMoreBtn.className = 'version-action-btn';
  historyLoadMoreBtn.textContent = 'Load more';
  historyLoadMoreBtn.hidden = true;
  earlierFold.appendChild(historyLoadMoreBtn);
  historyField.appendChild(earlierFold);
  const syncEarlierFold = () => {
    earlierFold.hidden = !earlierList.querySelector('.version-row') && !versionHistoryNextCursor;
  };
  appendAboveFolds(historyField);

  // #4094: versions kept from a lándlet this builder no longer has (released for inactivity). Closed, and
  // drawn only when there is one. "Add to my versions" copies it onto this lándlet as one more saved
  // version; nothing live changes, and Restore to editor / Set live then work on it like any other.
  const archivedFold = document.createElement('details');
  archivedFold.className = 'settings-account-fold settings-archived-versions';
  archivedFold.hidden = true;
  const archivedSummary = document.createElement('summary');
  archivedSummary.textContent = 'From an earlier lándlet';
  archivedFold.appendChild(archivedSummary);
  const archivedHint = document.createElement('div');
  archivedHint.className = 'settings-empty-note';
  archivedHint.textContent = 'What you had built on a lándlet you no longer have. Adding one here saves it as a version of this lándlet; nothing live changes.';
  archivedFold.appendChild(archivedHint);
  const archivedList = document.createElement('div');
  archivedList.className = 'version-list';
  archivedFold.appendChild(archivedList);
  appendAboveFolds(archivedFold);

  async function renderArchivedVersions() {
    let archivedVersions;
    try {
      ({ archivedVersions } = await fetchArchivedVersions());
    } catch (err) {
      console.warn('Could not load archived versions:', err); // best effort: the fold simply stays closed and hidden
      return;
    }
    archivedList.innerHTML = '';
    archivedFold.hidden = archivedVersions.length === 0;
    for (const archived of archivedVersions) {
      const row = document.createElement('div');
      row.className = 'version-row';
      const info = document.createElement('div');
      info.className = 'version-row-info';
      info.textContent = `${archived.name} — ${archived.instanceCount} ${archived.instanceCount === 1 ? 'product' : 'products'} — ${dateTimeText(archived.createdAt)}`;
      row.appendChild(info);
      const actions = document.createElement('div');
      actions.className = 'version-row-actions';
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'version-action-btn';
      addBtn.textContent = 'Add to my versions';
      addBtn.addEventListener('click', async () => {
        addBtn.disabled = true;
        try {
          const { version } = await restoreArchivedVersion(archived.versionId, landletId);
          publishStatus.textContent = `Saved as "${version.name}" in your version history. Restore it to the editor from there when you want it.`;
          publishStatus.classList.remove('error');
          renderVersionHistory();
        } catch (err) {
          publishStatus.textContent = err.message || 'Couldn\'t add that version.';
          publishStatus.classList.add('error');
        } finally {
          addBtn.disabled = false;
        }
      });
      actions.appendChild(addBtn);
      row.appendChild(actions);
      archivedList.appendChild(row);
    }
  }

  // #634/#635 (sub-issues of #631): a removed level's swept-out instances
  // (#633) land here — reusing Version History's own .settings-field/
  // .version-list/.version-row/.version-action-btn look immediately above
  // rather than inventing a second list style for what's structurally the
  // same kind of thing (a builder's own named, timestamped, deletable
  // snapshot of instances).
  const savedLayoutsField = document.createElement('div');
  savedLayoutsField.className = 'settings-field';
  const savedLayoutsLabel = document.createElement('span');
  savedLayoutsLabel.textContent = 'Saved layouts';
  savedLayoutsField.appendChild(savedLayoutsLabel);
  const savedLayoutsHint = document.createElement('div');
  savedLayoutsHint.className = 'settings-empty-note';
  savedLayoutsHint.textContent = "Instances swept off active space when you remove a level here, so nothing's really lost.";
  savedLayoutsField.appendChild(savedLayoutsHint);
  const savedLayoutsList = document.createElement('div');
  savedLayoutsList.className = 'version-list';
  savedLayoutsField.appendChild(savedLayoutsList);
  const savedLayoutsLoadMoreBtn = document.createElement('button');
  savedLayoutsLoadMoreBtn.type = 'button';
  savedLayoutsLoadMoreBtn.id = 'saved-layouts-load-more-btn';
  savedLayoutsLoadMoreBtn.textContent = 'Load more';
  savedLayoutsLoadMoreBtn.hidden = true;
  savedLayoutsField.appendChild(savedLayoutsLoadMoreBtn);
  appendAboveFolds(savedLayoutsField);

  let savedLayoutsLoadToken = 0;
  // The cursor for whatever page comes after the ones currently rendered —
  // null once there's nothing more to load. Same shape as
  // notificationsNextCursor (src/main.js ~8974) — #1215 found this panel's
  // own `fetchSavedLayouts({ limit: 20 })` never read the API's own
  // already-supported `nextCursor` at all, silently hiding anything past
  // the first 20 saved layouts.
  let savedLayoutsNextCursor = null;

  function appendSavedLayoutRow(savedLayout) {
    const row = document.createElement('div');
    row.className = 'version-row';

    const info = document.createElement('div');
    info.className = 'version-row-info';
    const itemWord = savedLayout.instanceCount === 1 ? 'product' : 'products';
    info.textContent = `${savedLayout.name} — ${savedLayout.instanceCount} ${itemWord}`;
    row.appendChild(info);

    const actions = document.createElement('div');
    actions.className = 'version-row-actions';

    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'version-action-btn';
    previewBtn.textContent = 'Preview';
    previewBtn.addEventListener('click', () => {
      sessionStorage.setItem(PREVIEW_SAVED_LAYOUT_ID_KEY, savedLayout.savedLayoutId);
      sessionStorage.setItem(START_MODE_KEY, 'layoutPreview');
      location.reload();
    });
    actions.appendChild(previewBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'version-action-btn';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', async () => {
      // #3278: its own in-app modal (not window.confirm), opened over Settings.
      const deleted = await confirmDestructive({
        title: 'Delete this saved layout?',
        message: `Permanently delete "${savedLayout.name}"? This can't be undone.`,
        confirmLabel: 'Delete',
        returnFocusEl: deleteBtn,
        restoreModalEl: document.getElementById('settings-modal'),
        restoreCloseFn: closeSettingsModal,
        onConfirm: async () => {
          try {
            await deleteSavedLayout(savedLayout.savedLayoutId);
          } catch (err) {
            throw new Error(err.message || 'Couldn\'t delete this saved layout.');
          }
        },
      });
      if (deleted) renderSavedLayoutsList();
    });
    actions.appendChild(deleteBtn);

    row.appendChild(actions);
    savedLayoutsList.appendChild(row);
  }

  async function renderSavedLayoutsList() {
    const myLoadToken = ++savedLayoutsLoadToken;
    savedLayoutsList.innerHTML = '<div class="settings-empty-note">Loading…</div>';
    savedLayoutsLoadMoreBtn.hidden = true;
    savedLayoutsNextCursor = null;
    let page;
    try {
      page = await fetchSavedLayouts({ limit: 20 });
    } catch (err) {
      if (myLoadToken !== savedLayoutsLoadToken) return; // superseded while loading — a newer call owns the panel now
      savedLayoutsList.innerHTML = '';
      const errNote = document.createElement('div');
      errNote.className = 'settings-empty-note';
      errNote.textContent = err.message || 'Couldn\'t load saved layouts.';
      savedLayoutsList.appendChild(errNote);
      return;
    }
    if (myLoadToken !== savedLayoutsLoadToken) return; // superseded while loading — a newer call owns the panel now
    savedLayoutsList.innerHTML = '';
    if (page.savedLayouts.length === 0) {
      savedLayoutsList.innerHTML = '<div class="settings-empty-note">Nothing saved yet — removing a level with instances on it saves them here first.</div>';
      return;
    }
    for (const savedLayout of page.savedLayouts) appendSavedLayoutRow(savedLayout);
    savedLayoutsNextCursor = page.nextCursor;
    savedLayoutsLoadMoreBtn.hidden = !savedLayoutsNextCursor;
  }
  renderSavedLayoutsList();

  savedLayoutsLoadMoreBtn.addEventListener('click', async () => {
    const myLoadToken = savedLayoutsLoadToken; // this panel's current, already-rendered load — not a fresh reset
    savedLayoutsLoadMoreBtn.disabled = true;
    try {
      const page = await fetchSavedLayouts({ limit: 20, cursor: savedLayoutsNextCursor });
      if (myLoadToken !== savedLayoutsLoadToken) return; // panel was reset while this page was loading
      for (const savedLayout of page.savedLayouts) appendSavedLayoutRow(savedLayout);
      savedLayoutsNextCursor = page.nextCursor;
      savedLayoutsLoadMoreBtn.hidden = !savedLayoutsNextCursor;
    } catch (err) {
      console.warn('Could not load more saved layouts:', err);
    } finally {
      savedLayoutsLoadMoreBtn.disabled = false;
    }
  });

  // renderVersionHistory() is called from several places in quick
  // succession — the initial render, and again after Publish or after
  // either row's own Set Live resolves — each doing its own network
  // round-trip before touching historyList. Only the button that was
  // clicked gets disabled, so nothing stops a second call (e.g. clicking
  // Set Live on a different row) from starting before an earlier one's
  // response has come back; without a staleness guard, an earlier, slower
  // call's response can land after a later one's and overwrite the DOM
  // with out-of-date version/activeVersionId data. Same monotonic-token
  // fix as friendsLoadToken (#448).
  let versionHistoryLoadToken = 0;
  // The cursor for whatever page comes after the ones currently rendered —
  // null once there's nothing more to load, same shape as
  // notificationsNextCursor (#320) and savedLayoutsNextCursor (#1215).
  // Reset to null every time renderVersionHistory starts a fresh first
  // page; advanced by historyLoadMoreBtn's click handler as later pages
  // come in.
  let versionHistoryNextCursor = null;
  // Set by renderVersionHistory on the initial load; historyLoadMoreBtn's
  // click handler reuses it for later pages rather than re-fetching
  // fetchLandlet on every "Load more" click just to learn the same id again.
  let versionHistoryActiveVersionId = null;

  function appendVersionRow(version, activeVersionId) {
    // The newest version is the first row drawn; every later one goes in the Earlier versions row.
    const target = historyList.querySelector('.version-row') ? earlierList : historyList;
    const row = document.createElement('div');
    row.className = 'version-row';

    const info = document.createElement('div');
    info.className = 'version-row-info';
    const itemWord = version.instanceCount === 1 ? 'product' : 'products';
    const liveTag = version.versionId === activeVersionId ? ' — live' : '';
    info.textContent = `${version.name} — ${version.instanceCount} ${itemWord} — ${dateTimeText(version.createdAt)}${liveTag}`;
    row.appendChild(info);

    const actions = document.createElement('div');
    actions.className = 'version-row-actions';

    const setLiveBtn = document.createElement('button');
    setLiveBtn.type = 'button';
    setLiveBtn.className = 'version-action-btn';
    setLiveBtn.textContent = 'Set live';
    setLiveBtn.disabled = version.versionId === activeVersionId;
    setLiveBtn.addEventListener('click', async () => {
      setLiveBtn.disabled = true;
      try {
        await activateLandletVersion(landletId, version.versionId);
        // Feedback goes through the shared publishStatus, not a status
        // element inside this row — renderVersionHistory() (below) tears
        // down and rebuilds every row's DOM, including this one, so
        // anything set on a per-row element here would be wiped before
        // ever actually being visible.
        publishStatus.textContent = `Shoppers now see "${version.name}".`;
        publishStatus.classList.remove('error');
        renderVersionHistory();
      } catch (err) {
        publishStatus.textContent = err.message || 'Couldn\'t activate.';
        publishStatus.classList.add('error');
        setLiveBtn.disabled = false;
      }
    });
    actions.appendChild(setLiveBtn);

    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'version-action-btn';
    restoreBtn.textContent = 'Restore to editor';
    restoreBtn.addEventListener('click', async () => {
      publishStatus.textContent = '';
      publishStatus.classList.remove('error');
      let restoredDraft = null;
      // #3278: its own in-app modal (not window.confirm), opened over Settings.
      // The restore runs inside it, so a failure is shown where they tapped.
      const restored = await confirmDestructive({
        title: 'Restore this version to the editor?',
        message: `Replace everything currently placed with "${version.name}"? What you have now is saved as its own version first, so you can bring it back from this history.`,
        confirmLabel: 'Restore',
        returnFocusEl: restoreBtn,
        restoreModalEl: document.getElementById('settings-modal'),
        restoreCloseFn: closeSettingsModal,
        onConfirm: async () => {
          try {
            // #4675: the restore replaces the draft, and the version the server writes for it is the restored layout, not
            // the one it replaced, so what stood in the editor (every edit since the last save) went with no way back.
            // Keep it first, as a version of its own: nothing of theirs disappears without a path back.
            const beforeName = `Before restoring "${version.name}"`;
            await saveLandletVersion(landletId, { name: beforeName.length > 100 ? `${beforeName.slice(0, 99)}…` : beforeName });
            clearVersionIdempotencyKey(landletId); // the next save is a different save, not a replay of this one
            const full = await fetchLandletVersion(landletId, version.versionId);
            // #2250: each restore wraps the prior name in this same prefix/
            // suffix, so a chain of restores grows versionName past the
            // server's own MAX_LABEL_LENGTH (100, worker/index.js) and the
            // restore starts failing a 400 that has nothing to do with the
            // instances actually being restored -- this is an auto-generated
            // label the user never typed, so truncate it rather than let the
            // server reject it.
            const wrappedVersionName = `Restored from "${version.name}"`;
            const versionName = wrappedVersionName.length > 100
              ? `${wrappedVersionName.slice(0, 99)}…`
              : wrappedVersionName;
            restoredDraft = await replaceLandletDraft(landletId, {
              instances: full.instances,
              versionName,
            });
            clearDraftIdempotencyKey(landletId);
          } catch (err) {
            throw new Error(err.message || 'Couldn\'t restore.');
          }
        },
      });
      if (!restored) return;
      // #3034: the server leaves out any product whose seller is
      // currently suspended -- say so before the reload below, instead
      // of the builder wondering where those items went.
      const skippedCount = restoredDraft?.skippedInstances?.length ?? 0;
      if (skippedCount > 0) {
        tellBuilder("Some products weren't restored", `${skippedCount} ${skippedCount === 1 ? 'product was' : 'products were'} not restored because ${skippedCount === 1 ? 'its seller is' : 'their sellers are'} currently suspended.`);
      }
      // Simplest correct way to get the live scene back in sync with
      // whatever the server now holds — the same "something changed
      // server-side, reload" pattern claimBackBtn already uses
      // elsewhere in this file.
      sessionStorage.setItem(START_MODE_KEY, 'build');
      location.reload();
    });
    actions.appendChild(restoreBtn);

    row.appendChild(actions);
    target.appendChild(row);
  }

  async function renderVersionHistory() {
    const myLoadToken = ++versionHistoryLoadToken;
    historyList.innerHTML = '<div class="settings-empty-note">Loading…</div>';
    earlierList.innerHTML = '';
    historyLoadMoreBtn.hidden = true;
    versionHistoryNextCursor = null;
    syncEarlierFold();
    let versions;
    let activeVersionId;
    let nextCursor;
    try {
      [{ versions, nextCursor }, { activeVersionId }] = await Promise.all([
        fetchLandletVersions(landletId, { limit: 20 }),
        fetchLandlet(landletId),
      ]);
    } catch (err) {
      if (myLoadToken !== versionHistoryLoadToken) return; // superseded while loading — a newer call owns the panel now
      historyList.innerHTML = '';
      const errNote = document.createElement('div');
      errNote.className = 'settings-empty-note';
      errNote.textContent = err.message || 'Couldn\'t load version history.';
      historyList.appendChild(errNote);
      return;
    }
    if (myLoadToken !== versionHistoryLoadToken) return; // superseded while loading — a newer call owns the panel now
    historyList.innerHTML = '';
    if (versions.length === 0) {
      historyList.innerHTML = '<div class="settings-empty-note">No versions saved yet — Publish creates the first one.</div>';
      return;
    }
    for (const version of versions) appendVersionRow(version, activeVersionId);
    versionHistoryNextCursor = nextCursor;
    versionHistoryActiveVersionId = activeVersionId;
    historyLoadMoreBtn.hidden = !versionHistoryNextCursor;
    syncEarlierFold();
  }

  historyLoadMoreBtn.addEventListener('click', async () => {
    const myLoadToken = versionHistoryLoadToken; // this panel's current, already-rendered load — not a fresh reset
    historyLoadMoreBtn.disabled = true;
    try {
      const { versions, nextCursor } = await fetchLandletVersions(landletId, { limit: 20, cursor: versionHistoryNextCursor });
      if (myLoadToken !== versionHistoryLoadToken) return; // panel was reset while this page was loading
      for (const version of versions) appendVersionRow(version, versionHistoryActiveVersionId);
      versionHistoryNextCursor = nextCursor;
      historyLoadMoreBtn.hidden = !versionHistoryNextCursor;
      syncEarlierFold();
    } catch (err) {
      console.warn('Could not load more versions:', err);
    } finally {
      historyLoadMoreBtn.disabled = false;
    }
  });

  publishBtn.addEventListener('click', async () => {
    publishBtn.disabled = true;
    publishStatus.textContent = 'Publishing…';
    publishStatus.classList.remove('error');
    try {
      const version = await saveLandletVersion(landletId, {});
      clearVersionIdempotencyKey(landletId);
      await activateLandletVersion(landletId, version.versionId);
      publishStatus.textContent = `Published as "${version.name}" — shoppers now see this.`;
      renderVersionHistory();
    } catch (err) {
      publishStatus.textContent = err.message || 'Couldn\'t publish.';
      publishStatus.classList.add('error');
    } finally {
      publishBtn.disabled = false;
    }
  });

  renderVersionHistory();
  renderArchivedVersions();
}

function formatAuctionTimeRemaining(isoString) {
  const ms = new Date(isoString).getTime() - Date.now();
  if (ms <= 0) return 'ending soon';
  const hours = Math.floor(ms / (60 * 60 * 1000));
  const minutes = Math.floor((ms % (60 * 60 * 1000)) / (60 * 1000));
  return hours >= 1 ? `${hours}h ${minutes}m left` : `${minutes}m left`;
}

// #4742: the unsold outcome is written from the reader's side. The seller keeps the lándlet; a bidder reading the same
// row must not be told it stays theirs.
function formatAuctionSummary(auction, { isMine = true } = {}) {
  const bidText = auction.highestBidCents !== null
    // #4897: a bidder whose bid is the high one is told so (the server says it per signed-in viewer, never who leads).
    ? `${auction.youLead ? 'your bid leads at' : 'high bid'} ${formatHiggles(auction.highestBidCents)} (${auction.bidCount} bid${auction.bidCount === 1 ? '' : 's'})`
    : `no bids yet, starts at ${formatHiggles(auction.startingBidCents)}`;
  const outcomeText = auction.startingBidCents === 0
    ? 'free to the highest bidder, or released if unsold'
    : (isMine
      ? `stays yours at ${formatHiggles(auction.startingBidCents)} if unsold`
      : `the seller keeps it at ${formatHiggles(auction.startingBidCents)} if unsold`);
  return `${auction.landletId} — ${bidText} — ${formatAuctionTimeRemaining(auction.endsAt)} — ${outcomeText}`;
}

// Land acquisition auctions (docs/SPEC.md §5, docs/API.md's "Land
// acquisition auctions") — lives in the Build settings tab, alongside Land
// Cap (#197: auctioning a landlet is a Build-mode concern, not a Sell one,
// per the project owner directly). Covers both starting a voluntary
// auction on whatever landlet this identity currently owns and
// browsing/bidding on every other active auction in the world — the
// latter isn't tied to currentLandletId, so it still renders here even
// outside an active Build session, same as Land Cap above it.
async function renderAuctionSection() {
  const myToken = settingsRenderToken;
  // Same Shop-mode-opened-Settings gap as renderLandCapField above — an
  // already-logged-in visitor can still have a null builderId simply
  // because nothing's called ensureBuilderIdentity() yet this session.
  // Establish it silently (no login prompt, since requireLogin short-
  // circuits on an existing currentAuthUser) rather than showing a
  // "choose an identity" dead end to someone who already has one.
  if (!builderId && currentAuthUser) setBuilderId(await ensureBuilderIdentity());
  // #905: see renderLandCapField's own comment — a tab switch/modal reopen
  // during that await already tore down settingsSectionEl for a different
  // tab, so this section (with a live "Start auction" button) must not
  // land there.
  if (myToken !== settingsRenderToken) return;
  if (!builderId) {
    const note = document.createElement('div');
    note.className = 'settings-empty-note';
    note.textContent = 'Set up your profile to start or bid on an auction.';
    settingsSectionEl.appendChild(note);
    return;
  }

  const startField = document.createElement('div');
  startField.className = 'settings-field';
  const startLabel = document.createElement('span');
  startLabel.textContent = 'Sell your lándlet';
  startField.appendChild(startLabel);
  const startStatus = document.createElement('div');
  startStatus.className = 'settings-empty-note';
  // #4750: a refusal ("Enter a starting bid") is said to a screen reader as well as drawn.
  startStatus.setAttribute('role', 'status');
  startField.appendChild(startStatus);
  higglesHost().appendChild(startField);

  const listField = document.createElement('div');
  listField.className = 'settings-field';
  const listLabel = document.createElement('span');
  listLabel.textContent = 'Active auctions';
  listField.appendChild(listLabel);
  const auctionList = document.createElement('div');
  auctionList.className = 'auction-list';
  listField.appendChild(auctionList);
  higglesHost().appendChild(listField);

  // Guards against the picker's `change` handler firing renderForLandlet
  // again before a previous call's own fetchAuctions round-trip has
  // resolved (#442) — without this, switching the picker quickly (A→B, or
  // A→B→A) races two async renders over the same shared startField/
  // startStatus DOM nodes, and whichever fetch happens to resolve last
  // wins regardless of which landlet is actually selected by then. Bumped
  // at the start of every call; a call whose token has been superseded by
  // a newer one bails out without touching the DOM once its await
  // returns, the same generation-counter idiom #424/#425 already use for
  // this exact race shape elsewhere in Settings.
  let landletRenderToken = 0;

  async function renderForLandlet(landletId) {
    const myToken = ++landletRenderToken;
    startStatus.textContent = '';
    startStatus.classList.remove('error');
    for (const el of startField.querySelectorAll('.auction-start-form, .auction-row')) el.remove();
    let activeForMine;
    try {
      activeForMine = await fetchAuctions({ status: 'active', landletId });
    } catch (err) {
      if (myToken !== landletRenderToken) return;
      startStatus.textContent = err.message || 'Couldn\'t check for an existing auction.';
      startStatus.classList.add('error');
      return;
    }
    if (myToken !== landletRenderToken) return;
    if (activeForMine.length > 0) {
      const row = document.createElement('div');
      // #2607: also carries auction-row-mine -- the sibling Active Auctions
      // list (buildAuctionRow, below) renders plain .auction-row elements
      // for every site-wide active auction, so .auction-row alone no longer
      // uniquely identifies this picker's own "your auction is live" row.
      row.className = 'auction-row auction-row-mine';
      const info = document.createElement('div');
      info.className = 'auction-row-info';
      // #4897: the numbers (bids, time left, View bids) are in this auction's row under Active auctions; saying them twice hid which one to act on.
      info.textContent = 'Your auction is live — its bids and time left are under Active auctions.';
      row.appendChild(info);
      startField.appendChild(row);
      return;
    }

    startStatus.textContent = 'A $0 starting bid gives it away free if nobody bids; any other amount keeps it yours if it goes unsold.';
    const form = document.createElement('div');
    form.className = 'auction-start-form';
    const bidLabel = document.createElement('label');
    bidLabel.textContent = 'Starting bid ($)';
    const bidInput = document.createElement('input');
    bidInput.type = 'number';
    bidInput.min = '0';
    bidInput.step = '0.01';
    // #4734: starts empty, not at 0 -- a $0 start gives the lándlet away if nobody bids, so a person types it on purpose.
    bidInput.value = '';
    bidLabel.appendChild(bidInput);
    form.appendChild(bidLabel);
    const durationLabel = document.createElement('label');
    durationLabel.textContent = 'Duration (hours)';
    const durationInput = document.createElement('input');
    durationInput.type = 'number';
    durationInput.min = '1';
    durationInput.max = '8760';
    durationInput.step = '1';
    durationInput.value = '24';
    durationLabel.appendChild(durationInput);
    form.appendChild(durationLabel);
    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'auction-start-btn';
    startBtn.textContent = 'Start auction';
    startBtn.addEventListener('click', async () => {
      const dollars = Number(bidInput.value);
      const hours = Number(durationInput.value);
      if (bidInput.value.trim() === '') {
        startStatus.textContent = 'Enter a starting bid. Enter 0 to give your lándlet away free if nobody bids.';
        startStatus.classList.add('error');
        return;
      }
      if (!Number.isFinite(dollars) || dollars < 0) {
        startStatus.textContent = 'Starting bid must be zero or more.';
        startStatus.classList.add('error');
        return;
      }
      if (Math.round(dollars * 100) > MAX_MONEY_CENTS) {
        startStatus.textContent = `Starting bid must be ${formatHiggles(MAX_MONEY_CENTS)} or less.`;
        startStatus.classList.add('error');
        return;
      }
      if (!Number.isFinite(hours) || hours < 1) {
        startStatus.textContent = 'Duration must be at least 1 hour.';
        startStatus.classList.add('error');
        return;
      }
      // #1922: mirrors the server's own cap (worker/index.js's handleAuctions
      // POST, "durationHours must be 8760 (one year) or fewer") -- without
      // this, an unusually large value passes client validation and
      // surfaces that raw server message instead of a friendly one.
      if (hours > 8760) {
        startStatus.textContent = 'Duration must be 8760 hours (one year) or fewer.';
        startStatus.classList.add('error');
        return;
      }
      // #4734: a $0 start gives the lándlet away if nobody bids, so it is confirmed in its own in-app modal first.
      if (Math.round(dollars * 100) === 0) {
        const confirmed = await confirmDestructive({
          title: 'Give your lándlet away if nobody bids?',
          message: 'A $0 starting bid means that if nobody bids, your lándlet goes to the next person for free. To keep it if it goes unsold, start above $0.',
          confirmLabel: 'Start at $0',
          returnFocusEl: startBtn,
          restoreModalEl: document.getElementById('settings-modal'),
          restoreCloseFn: closeSettingsModal,
        });
        if (!confirmed) return;
      }
      startBtn.disabled = true;
      try {
        await startAuction(landletId, {
          startingBidCents: Math.round(dollars * 100),
          durationHours: Math.round(hours),
        });
        await renderForLandlet(landletId);
        await renderAuctionList();
      } catch (err) {
        startStatus.textContent = err.message || 'Couldn\'t start the auction.';
        startStatus.classList.add('error');
        startBtn.disabled = false;
      }
    });
    form.appendChild(startBtn);
    startField.appendChild(form);
  }

  async function renderStartSection() {
    startStatus.textContent = '';
    startStatus.classList.remove('error');
    for (const el of startField.querySelectorAll('.auction-start-form, .auction-row, .landlet-picker')) el.remove();
    let owned;
    try {
      // fetchAllLandlets pages through every one of this builder's owned
      // landlets, not just fetchLandlets's own first 100-per-page limit
      // (#186's own shape). Needed here too now that #199 lets a seller
      // hold two simultaneously-claimed landlets (starting a $0 auction,
      // or getting a first bid on any starting amount, frees the claim
      // lock immediately rather than waiting for resolution) — "exactly
      // one owned landlet" is no longer a safe assumption (#249).
      owned = await fetchAllLandlets({ status: 'claimed', ownerBuilderId: builderId });
    } catch (err) {
      startStatus.textContent = err.message || 'Couldn\'t check your lándlets.';
      startStatus.classList.add('error');
      return;
    }
    if (owned.length === 0) {
      startStatus.textContent = 'Claim a lándlet first to auction it off.';
      return;
    }

    // Per the owner's own #249 product call: a picker across every
    // claimed landlet the builder owns, defaulting to whichever one
    // they're currently in Build mode on (falling back to the first
    // owned landlet when that one isn't in this list at all — e.g.
    // Settings opened from Shop mode with no Build-mode landlet active).
    let selectedLandletId = owned.some((l) => l.landletId === currentLandletId)
      ? currentLandletId
      : owned[0].landletId;

    if (owned.length > 1) {
      const pickerRow = document.createElement('div');
      pickerRow.className = 'landlet-picker';
      const pickerLabel = document.createElement('label');
      pickerLabel.textContent = 'Lándlet';
      const picker = document.createElement('select');
      for (const landlet of owned) {
        const option = document.createElement('option');
        option.value = landlet.landletId;
        option.textContent = landlet.name || landlet.landletId;
        if (landlet.landletId === selectedLandletId) option.selected = true;
        picker.appendChild(option);
      }
      picker.addEventListener('change', () => {
        selectedLandletId = picker.value;
        renderForLandlet(selectedLandletId);
      });
      pickerLabel.appendChild(picker);
      pickerRow.appendChild(pickerLabel);
      startField.appendChild(pickerRow);
    }

    await renderForLandlet(selectedLandletId);
  }

  // #2016: each row's own bid button only disables itself (see its click
  // handler below), not the whole panel or any other row — so a bid on
  // row A and a bid on row B can both be in flight at once, each
  // triggering its own renderAuctionList() call. Without this guard,
  // whichever fetchAllAuctions() round-trip happens to resolve last wins
  // regardless of which bid was actually placed most recently, the same
  // "slower, earlier-issued fetch lands after a faster, newer one" race
  // landletRenderToken already guards against for renderForLandlet just
  // above.
  let auctionListLoadToken = 0;

  async function renderAuctionList() {
    const myToken = ++auctionListLoadToken;
    auctionList.innerHTML = '<div class="settings-empty-note">Loading…</div>';
    let auctions;
    try {
      // The world's full active-auction list, not one landlet's own — use
      // the paginating fetch so this doesn't silently truncate past 100
      // simultaneously active auctions (#190, same shape as #186).
      auctions = await fetchAllAuctions({ status: 'active' });
    } catch (err) {
      if (myToken !== auctionListLoadToken) return;
      auctionList.innerHTML = '';
      const errNote = document.createElement('div');
      errNote.className = 'settings-empty-note';
      errNote.textContent = err.message || 'Couldn\'t load auctions.';
      auctionList.appendChild(errNote);
      return;
    }
    if (myToken !== auctionListLoadToken) return;
    auctionList.innerHTML = '';
    if (auctions.length === 0) {
      auctionList.innerHTML = '<div class="settings-empty-note">No active auctions right now.</div>';
      return;
    }
    for (const auction of auctions) {
      auctionList.appendChild(buildAuctionRow(auction));
    }
  }

  // Split out of renderAuctionList so a single row can be re-fetched and
  // swapped in place (see the Refresh button below) without re-rendering
  // — and re-requesting bid history for — every other row in the list.
  function buildAuctionRow(auction) {
    const row = document.createElement('div');
    row.className = 'auction-row';
    const info = document.createElement('div');
    info.className = 'auction-row-info';
    info.textContent = formatAuctionSummary(auction, { isMine: auction.sellerBuilderId === builderId });
    row.appendChild(info);

    // Single-auction detail refetch (fetchAuction, #733) — a per-row
    // way to see this one auction's own current status/highest bid
    // without waiting for or triggering the full-list refresh already
    // used after placeBid/resolveAuctionNow below.
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'auction-refresh-btn';
    refreshBtn.textContent = 'Refresh';
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      try {
        const updated = await fetchAuction(auction.auctionId);
        row.replaceWith(buildAuctionRow(updated));
      } catch (err) {
        showInlineActionStatus(row, err.message || 'Couldn\'t refresh this auction.');
        refreshBtn.disabled = false;
      }
    });
    row.appendChild(refreshBtn);

    // Bid history — GET /auctions already gives every row its own
    // bidCount (auctionsFromRowsBatch), so this button only renders once
    // there's actually something to show. The full per-bid list
    // (amount, bidder, timestamp) itself is fetched lazily via
    // fetchAuctionBids on first expand, not eagerly for every row in the
    // list — same "don't fetch what nobody asked to see yet" shape as
    // the rest of this settings panel.
    if (auction.bidCount > 0) {
      const bidHistoryToggle = document.createElement('button');
      bidHistoryToggle.type = 'button';
      bidHistoryToggle.className = 'auction-bid-history-btn';
      bidHistoryToggle.textContent = `View bids (${auction.bidCount})`;
      const bidHistoryList = document.createElement('div');
      bidHistoryList.className = 'auction-bid-history';
      bidHistoryList.hidden = true;
      bidHistoryToggle.addEventListener('click', async () => {
        if (!bidHistoryList.hidden) {
          bidHistoryList.hidden = true;
          bidHistoryToggle.textContent = `View bids (${auction.bidCount})`;
          return;
        }
        bidHistoryToggle.disabled = true;
        bidHistoryList.hidden = false;
        bidHistoryList.innerHTML = '<div class="settings-empty-note">Loading…</div>';
        try {
          const { bids, totalCount } = await fetchAuctionBids(auction.auctionId);
          // Bidder labels resolved via the batch-by-ids lookup (#717/
          // #720), scoped to just the distinct bidders on this one
          // auction rather than the whole roster.
          const labels = new Map(
            (await fetchBuildersByIds(bids.map((bid) => bid.bidderBuilderId)))
              .map((b) => [b.builderId, b.label]),
          );
          bidHistoryList.innerHTML = '';
          // Already highest-first from the server (ORDER BY amount_cents
          // DESC, created_at in handleAuctionBids) — no client-side sort
          // needed.
          for (const bid of bids) {
            const bidRow = document.createElement('div');
            bidRow.className = 'auction-bid-history-row';
            const label = labels.get(bid.bidderBuilderId) || 'an unknown builder';
            bidRow.textContent = `${formatHiggles(bid.amountCents)} — ${label} — ${dateTimeText(bid.createdAt)}`;
            bidHistoryList.appendChild(bidRow);
          }
          // #1275: the server caps this list at 200 rows — flag it when
          // that cap actually bites, instead of silently showing a
          // partial list under a "Hide bids (N)" label that implies it's
          // everything.
          if (totalCount > bids.length) {
            const truncationNote = document.createElement('div');
            truncationNote.className = 'settings-empty-note';
            truncationNote.textContent = `Showing top ${bids.length} of ${totalCount} bids.`;
            bidHistoryList.appendChild(truncationNote);
          }
          bidHistoryToggle.textContent = `Hide bids (${auction.bidCount})`;
        } catch (err) {
          bidHistoryList.innerHTML = '';
          const errNote = document.createElement('div');
          errNote.className = 'settings-empty-note';
          errNote.textContent = err.message || 'Couldn\'t load bid history.';
          bidHistoryList.appendChild(errNote);
        } finally {
          bidHistoryToggle.disabled = false;
        }
      });
      row.appendChild(bidHistoryToggle);
      row.appendChild(bidHistoryList);
    }

    // GET /auctions already resolves anything past its end time before
    // this list is built (see resolveDueAuctions in worker/index.js) —
    // this button exists only for the narrow gap between that moment
    // and the *next* fetch, e.g. a second tab that loaded the list a
    // moment before this one's own timer ran out. Anyone can trigger
    // it; resolution is an objective time-based fact, not a seller- or
    // bidder-specific action.
    const isPastDue = new Date(auction.endsAt).getTime() <= Date.now();
    if (isPastDue) {
      const resolveBtn = document.createElement('button');
      resolveBtn.type = 'button';
      resolveBtn.className = 'auction-resolve-btn';
      resolveBtn.textContent = 'Resolve now';
      resolveBtn.addEventListener('click', async () => {
        resolveBtn.disabled = true;
        try {
          await resolveAuctionNow(auction.auctionId);
          // #1346: resolution happens synchronously server-side, before
          // this await returns -- it credits the seller's higgles balance
          // and transfers the landlet immediately, the exact figures Land
          // Cap/Redeem Higgles display. Those are sibling fields with their
          // own fetch, not refreshed by renderAuctionList/renderStartSection
          // below. Same #1124 idiom (a full renderSettingsSection() redraw,
          // the same thing a manual tab switch already triggers) rather
          // than patching only this section's own calls.
          renderSettingsSection();
          return;
        } catch (err) {
          showInlineActionStatus(row, err.message || 'Couldn\'t resolve this auction.');
          resolveBtn.disabled = false;
        }
      });
      row.appendChild(resolveBtn);
    } else if (auction.sellerBuilderId !== builderId) {
      // A seller doesn't bid on their own listing — same row, just no
      // bid form, rather than a disabled one (nothing useful to type
      // into it).
      const form = document.createElement('div');
      form.className = 'auction-row-bid-form';
      const minCents = auction.highestBidCents !== null ? auction.highestBidCents + 1 : auction.startingBidCents;
      const bidInput = document.createElement('input');
      bidInput.type = 'number';
      bidInput.className = 'auction-row-bid-input';
      bidInput.min = (minCents / 100).toFixed(2);
      bidInput.step = '0.01';
      bidInput.placeholder = `${formatHiggles(minCents)}+`;
      form.appendChild(bidInput);
      const bidBtn = document.createElement('button');
      bidBtn.type = 'button';
      bidBtn.className = 'auction-bid-btn';
      bidBtn.textContent = 'Place bid';
      bidBtn.addEventListener('click', async () => {
        const dollars = Number(bidInput.value);
        if (!Number.isFinite(dollars) || dollars < 0) {
          showInlineActionStatus(row, 'Enter a bid amount of zero or more.');
          return;
        }
        const amountCents = Math.round(dollars * 100);
        if (amountCents > MAX_MONEY_CENTS) {
          showInlineActionStatus(row, `Enter a bid of ${formatHiggles(MAX_MONEY_CENTS)} or less.`);
          return;
        }
        if (amountCents < minCents) {
          showInlineActionStatus(row, `Enter a bid of at least ${formatHiggles(minCents)}.`);
          return;
        }
        showInlineActionStatus(row, ''); // clear an earlier validation message
        bidBtn.disabled = true;
        try {
          await placeBid(auction.auctionId, { amountCents });
          await renderAuctionList();
          await renderStartSection();
        } catch (err) {
          showInlineActionStatus(row, err.message || 'Couldn\'t place bid.');
          bidBtn.disabled = false;
        }
      });
      form.appendChild(bidBtn);
      row.appendChild(form);
    }
    return row;
  }

  renderStartSection();
  renderAuctionList();
}

// #1949 (sub-issue of #1947): a builder-wide list of their own placed
// products carrying finite stock, each annotated with the server's own
// estimated days-remaining figure -- same "builder-wide, independent of
// which/any landlet is active" placement as renderAuctionSection just
// above, filterable client-side by remaining quantity and/or days
// remaining the same way the catalog picker's own search box filters
// already-fetched tiles (filterCatalogTiles) rather than re-fetching per
// keystroke.
async function renderLowStockSection() {
  const myToken = settingsRenderToken;
  if (!builderId && currentAuthUser) setBuilderId(await ensureBuilderIdentity());
  if (myToken !== settingsRenderToken) return;
  if (!builderId) {
    const note = document.createElement('div');
    note.className = 'settings-empty-note';
    note.textContent = 'Set up your profile to see which of your placed products are low on stock.';
    settingsSectionEl.appendChild(note);
    return;
  }

  const field = document.createElement('div');
  field.className = 'settings-field';
  const label = document.createElement('span');
  label.textContent = 'Low stock';
  field.appendChild(label);

  const filterRow = document.createElement('div');
  filterRow.className = 'low-stock-filter-row';
  const qtyLabel = document.createElement('label');
  qtyLabel.textContent = 'Max remaining';
  const qtyInput = document.createElement('input');
  qtyInput.type = 'number';
  qtyInput.min = '0';
  qtyInput.placeholder = 'Any';
  qtyInput.className = 'low-stock-filter-input';
  // #1950: restores whatever threshold was active last time this section
  // was rendered -- without this, merely reopening Settings (or switching
  // tabs and back) would reset the inputs to blank and silently clear the
  // in-world highlight these drive, even though the builder never asked
  // for that.
  qtyInput.value = lowStockFilterMaxQty == null ? '' : String(lowStockFilterMaxQty);
  qtyLabel.appendChild(qtyInput);
  filterRow.appendChild(qtyLabel);
  const daysLabel = document.createElement('label');
  daysLabel.textContent = 'Max days remaining';
  const daysInput = document.createElement('input');
  daysInput.type = 'number';
  daysInput.min = '0';
  daysInput.placeholder = 'Any';
  daysInput.className = 'low-stock-filter-input';
  daysInput.value = lowStockFilterMaxDays == null ? '' : String(lowStockFilterMaxDays);
  daysLabel.appendChild(daysInput);
  filterRow.appendChild(daysLabel);
  field.appendChild(filterRow);

  const list = document.createElement('div');
  list.className = 'low-stock-list';
  field.appendChild(list);
  const empty = document.createElement('div');
  empty.className = 'settings-empty-note';
  field.appendChild(empty);
  appendToMoreFold(field);

  // A days-remaining threshold only ever excludes a row that actually has a
  // number -- 'unpredictable'/'notEnoughData' rows (daysRemaining: null)
  // have nothing to compare against a numeric threshold, so they stay
  // filtered out once that threshold is set rather than matching by
  // accident on a missing value.
  function applyFilter() {
    const maxQty = qtyInput.value === '' ? null : Number(qtyInput.value);
    const maxDays = daysInput.value === '' ? null : Number(daysInput.value);
    setLowStockFilterMaxQty(maxQty);
    setLowStockFilterMaxDays(maxDays);
    let anyVisible = false;
    const matchingTemplateIds = new Set();
    for (const row of list.children) {
      const qty = Number(row.dataset.stockQuantity);
      const days = row.dataset.daysRemaining === '' ? null : Number(row.dataset.daysRemaining);
      const matchesQty = maxQty == null || qty <= maxQty;
      const matchesDays = maxDays == null || (days != null && days <= maxDays);
      const matches = matchesQty && matchesDays;
      row.hidden = !matches;
      if (matches) {
        anyVisible = true;
        matchingTemplateIds.add(row.dataset.templateId);
      }
    }
    empty.hidden = list.children.length === 0 || anyVisible;
    empty.textContent = list.children.length === 0
      ? 'None of your placed products carry finite stock yet.'
      : 'No placed products match this filter.';
    // #1950: only an actually-set threshold counts as "the filter is
    // active" -- the unfiltered full list (both inputs still "Any")
    // highlights nothing in the 3D view, matching the issue's own
    // "matching the active filter" wording rather than highlighting every
    // finite-stock item by default.
    updateLowStockHighlights((maxQty != null || maxDays != null) ? matchingTemplateIds : null);
  }
  qtyInput.addEventListener('input', applyFilter);
  daysInput.addEventListener('input', applyFilter);

  let templates;
  try {
    templates = await fetchLowStock();
  } catch (err) {
    if (myToken !== settingsRenderToken) return;
    empty.hidden = false;
    empty.textContent = err.message || 'Couldn\'t load low-stock products.';
    return;
  }
  if (myToken !== settingsRenderToken) return;

  for (const t of templates) {
    const row = document.createElement('div');
    row.className = 'low-stock-row';
    row.dataset.templateId = t.templateId;
    row.dataset.stockQuantity = String(t.stockQuantity);
    row.dataset.daysRemaining = t.daysRemaining == null ? '' : String(t.daysRemaining);
    const info = document.createElement('div');
    info.className = 'low-stock-row-info';
    const countLabel = t.placedInstanceCount === 1 ? '1 placed' : `${t.placedInstanceCount} placed`;
    const stockLabel = t.stockQuantity === 1 ? '1 left (one-of-a-kind)' : `${t.stockQuantity} left`;
    let estimateLabel;
    if (t.predictability === 'unpredictable') estimateLabel = 'hard to predict';
    else if (t.predictability === 'notEnoughData') estimateLabel = 'not enough data yet';
    else if (t.predictability === 'estimatedFromCategory') estimateLabel = `~${t.daysRemaining}d left (est. from similar products)`;
    else estimateLabel = `~${t.daysRemaining}d left`;
    info.textContent = `"${t.name}" — ${stockLabel}, ${countLabel} — ${estimateLabel}`;
    row.appendChild(info);
    list.appendChild(row);
  }
  applyFilter();
}

// #4201: the one switch for everything not live (sold out, removed, suspended), in the Tools leaf (it used to be
// a checkbox in Settings > Build). On draws each as a faint ghost where it stood, for the builder only; the
// setting is remembered on this device. The sold-out list is fetched here when the switch goes on, since the
// Settings section that used to fetch it may never be opened.
const ghostsBtn = document.getElementById('toggle-ghosts');
const GHOSTS_PREF_KEY = 'hh_build_show_ghosts';
function readGhostsPref() {
  try { return localStorage.getItem(GHOSTS_PREF_KEY) === '1'; } catch { return false; }
}
async function setGhostsOn(on, { remember = true } = {}) {
  setShowSoldOutMarkers(on);
  ghostsBtn?.setAttribute('aria-pressed', String(on));
  ghostsBtn?.classList.toggle('active', on);
  if (remember) { try { localStorage.setItem(GHOSTS_PREF_KEY, on ? '1' : '0'); } catch { /* the switch still works for this visit */ } }
  if (on && currentLandletId) {
    // #4315: a failed read is not "nothing sold out". Ask again (2 s, 6 s, 18 s) while the switch stays on, and if it still
    // fails say so in the status line; switching it off and on again tries once more. The removed ghosts show meanwhile.
    const landletAtStart = currentLandletId;
    const retryWaitsMs = window.__testGhostRetryWaitsMs || [2000, 6000, 18000];
    for (let attempt = 0; ; attempt += 1) {
      try {
        setSoldOutMarkers(await fetchSoldOutMarkers(landletAtStart));
        break;
      } catch {
        if (!showSoldOutMarkers || currentLandletId !== landletAtStart) return;
        if (attempt >= retryWaitsMs.length) {
          setProductInfo('Couldn\'t load the markers for sold-out products. Switch the ghosts off and on to try again.');
          break;
        }
        applySoldOutMarkerVisibility(); // the removed ghosts show while we wait
        await new Promise((resolve) => setTimeout(resolve, retryWaitsMs[attempt]));
        if (!showSoldOutMarkers || currentLandletId !== landletAtStart) return;
      }
    }
    if (!showSoldOutMarkers) return; // switched off while the list loaded
  }
  applySoldOutMarkerVisibility();
}
ghostsBtn?.addEventListener('click', () => { setGhostsOn(ghostsBtn.getAttribute('aria-pressed') !== 'true'); });
// Entering Build: the switch shows, and applies, what this device remembered.
function restoreGhostsSwitch() { setGhostsOn(readGhostsPref(), { remember: false }); }

// #2068 (leaf sub-issue of #1973/#1947, owner requirement): "On the build
// screen looking at their land, they should be able to toggle on/off
// grayed-out items that have disappeared which they haven't dismissed
// yet." Unlike renderLowStockSection above (which decorates an already-
// placed, still-live mesh), a sold-out marker has no live instance left to
// attach to -- each one gets its own standalone ghost box at its own
// recorded position instead. Landlet-scoped (fetchSoldOutMarkers takes
// currentLandletId), not a cross-landlet "mine" list, since a marker's x/y
// only mean anything inside the one landlet's own scene.
async function renderSoldOutMarkersSection() {
  const myToken = settingsRenderToken;
  if (currentMode !== 'build' || !currentLandletId) return;

  const field = document.createElement('div');
  field.className = 'settings-field';
  const label = document.createElement('span');
  label.textContent = 'Sold-out markers';
  field.appendChild(label);

  const list = document.createElement('div');
  list.className = 'sold-out-marker-list';
  field.appendChild(list);
  const empty = document.createElement('div');
  empty.className = 'settings-empty-note';
  field.appendChild(empty);
  appendToMoreFold(field);

  let markers;
  try {
    markers = await fetchSoldOutMarkers(currentLandletId);
  } catch (err) {
    if (myToken !== settingsRenderToken) return;
    empty.hidden = false;
    empty.textContent = err.message || 'Couldn\'t load sold-out markers.';
    return;
  }
  if (myToken !== settingsRenderToken) return;

  setSoldOutMarkers(markers);
  applySoldOutMarkerVisibility();
  empty.hidden = markers.length > 0;
  empty.textContent = 'Nothing sold out on this lándlet yet.';

  for (const marker of markers) {
    const row = document.createElement('div');
    row.className = 'sold-out-marker-row';
    row.dataset.markerId = marker.markerId;
    const info = document.createElement('div');
    info.className = 'sold-out-marker-row-info';
    info.textContent = `"${marker.templateName}" sold out`;
    row.appendChild(info);
    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'sold-out-marker-row-dismiss';
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.addEventListener('click', async () => {
      dismissBtn.disabled = true;
      try {
        await dismissSoldOutMarker(currentLandletId, marker.markerId);
        setSoldOutMarkers(soldOutMarkers.filter((m) => m.markerId !== marker.markerId));
        removeSoldOutMarkerMesh(marker.markerId);
        row.remove();
        empty.hidden = list.children.length > 0;
      } catch (err) {
        showInlineActionStatus(row, err.message || 'Couldn\'t dismiss this marker.');
        dismissBtn.disabled = false;
      }
    });
    row.appendChild(dismissBtn);
    list.appendChild(row);
  }
}

