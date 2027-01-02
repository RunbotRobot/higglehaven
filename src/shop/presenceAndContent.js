// #2626 (leaf of #2563, itself part of #2504/#2500's src/main.js module
// split -- see #2503's design comment and #2563's own breakdown comment
// for the full dependency map): Shop mode's proximity-driven landlet
// instance loading/unloading and LOD banding, multiplayer presence
// (report/poll/smoothing/despawn), and credit orbs (load/unload, shimmer,
// collection, the +1-credit toast and offline notice) -- bundled together
// because updateShopProximity's own landlet load/unload directly drives
// loadCreditOrbsForLandlet/unloadCreditOrbsForLandlet, so splitting credit
// orbs out further would just mean this module importing from both anyway
// with no real decoupling benefit.
//
// Depends on shop/avatar.js (#2623, avatar creation for other shoppers) and
// shop/flightMovement.js (#2624, flight/altitude state for credit-orb
// collection's altitude gate and the spawn-location picker's own max
// radius) -- both already landed.
//
// Deliberately NOT included here, even though it's declared and called
// right alongside this module's own functions in main.js -- a genuinely
// different concern that happens to be interleaved there, not
// presence/content: unloadShopLandletInstances (the claimed-landlet
// counterpart to loadShopLandletInstances above) stays in main.js -- it
// tears down signs/calendars/reviews (now shop/worldSprites.js's own
// territory, #2627, landed) alongside a landlet's placed instances, so
// moving it here would mean importing all of that back just to dispose it.
// This module calls it as a forward import instead, the same shape
// shop/avatar.js's own header comment documents for its own not-yet-
// extracted dependents. growShopDomeIfNeeded (shop/sky.js's own territory,
// #2625) and registerShopSign/registerShopCalendar/registerShopReview
// (shop/worldSprites.js, #2627) are each called here but defined in their
// own leaf modules, not main.js -- imported directly from there below,
// not forwarded through main.js.
//
// shopAvatarPosition/shopAvatarFacing (the avatar's own real, authoritative
// ground-truth position/facing) stay in main.js, same reasoning
// shop/avatar.js's own header comment gives -- read here, never reassigned
// by this module.
//
// shopBuilderLabels/shopCurrentLandletEntry move here (updateShopLandletInfo's
// own state), but main.js's enterShopMode still needs to reset/replace them
// at Shop-mode bootstrap -- an ES import binding is read-only from the
// importing side, so main.js gets setShopBuilderLabel/setShopBuilderLabels/
// resetShopCurrentLandletEntry rather than reassigning directly, same shape
// shop/avatar.js's own setShopAvatar/main.js's own setShopAvatarFacing
// already established. accountSessionEnding/setAccountSessionEnding move
// here too (hasVerifiedSession's own exclusive dependency, flagged by its
// own prior comment as "pending its own future extraction") --
// src/account/auth.js's delete-account flow now imports setAccountSessionEnding
// from here instead of main.js.
//
// pointInPolygonXY stays in main.js -- shared with computeGaplessWorldRadius
// there (an unrelated world-generation-preview calculation), not exclusive
// to this module's own landletContainsPoint. SHOP_LOAD_RADIUS_M is exported
// back to main.js for the same reason -- addBuildModeNeighborOutlines there
// reuses it for an unrelated Build-mode neighbor-outline radius.
import * as THREE from 'three';
import { showBudPlace, hideBudPlace } from '../ui/budPlace.js';
import { setBudWord, clearBudWord, openLeaf } from '../ui/bud.js';
import { sayAtHead, clearSaying } from '../ui/headSaying.js';
import { camera, scene, renderer } from '../world/scene.js';
import { lightModelMetal } from '../world/productEnvironment.js'; // #5767
import { worldWorkQueue } from '../world/frameBudgetQueue.js';
import { createArrivalRun, aliveArrivalFogCount } from './arrivalRun.js';
import { createTierCrossfades, TIER_CROSSFADE_MS } from './tierCrossfade.js';
import { createBatchCrossfades, BATCH_WAITING, BATCH_CROSSFADE_MS } from './batchCrossfade.js';
import { fadeStretch } from './fadeStretch.js'; // #5251: ?fadeSlow=N runs every version fade N times slower, for stills
import { setInstanceLodState, attachInstanceTiers, loadTierScenes, loadBatchTierSources, loadFarViewSource, disposeObject, extensibleAxes, createMeshForInstance, createPlacementHandle, handleHolderOf, loadBatchSource, modelReadyFor, batchReadyFor, loadModelInstance, loadModelAnimations, meshDimensions, findTemplate } from '../world/models.js';
import { groupPlacements, placementTopZ, SHOP_BATCH_CELL_M } from './instanceBatching.js';
import { allocateInstancedBatch, fillInstancedBatch } from './instancedBatches.js';
import { startSlice } from './sliceBudget.js';
import { beginBatchTiers, stepBatchTiers, addBatchTier, beginPartition, stepPartition, endPartition, resolveBatchTier } from './batchTiers.js';
import { advanceBatchEnclosure, MIN_ENCLOSURE_BATCH, ENCLOSURE_SLICE_MS } from './enclosedBatch.js';
import { createFarView } from './farView.js';
import { apparentSizePx, nextTier, nextSetTier, versionOverdue, budgetedTiers, isNearFullDetail, distanceFromAvatarM, MAX_MID_DETAIL_TRIANGLES, MID_SOFT_DETAIL_TRIANGLES, setApparentPx, TIER_FULL, TIER_MID, largestFirst, orderViolations, tierSizeSummary, isTierUpgrade, MAX_FULL_DETAIL_TRIANGLES, trianglesOfGeometry, countModelTriangles } from './lodTier.js';
import { startLodSetsJob, stepLodSetsJob, isHeldForSets } from './lodSets.js';
import { partsCarrySidesPicture, objectCarriesSidesPicture, setFarPictured } from './farPicture.js'; // #5845
import { sampleUniformDiskRadiusM } from '../spawnLocation.js';
import { pickAvatarClips } from '../avatarClipNames.js';
import { closeClipLoop } from './loopClip.js';
import { playInPlace } from './inPlaceClip.js'; // #5867
import { isNetworkError } from '../build/scene.js';
import { currentAuthUser } from '../account/auth.js';
import {
  fetchLandlet, fetchLandletVersion, fetchInstances, fetchAllLandlets,
  fetchFarPlacements, fetchFarPlacementsBatch, fetchCreditOrbs, fetchCreditOrbsForLandlets, CREDIT_ORB_LANDLETS_PER_REQUEST, fetchCreditOrbStanding, collectCreditOrb, reportPresence, reportPresenceAskingNearby, fetchNearbyPresence, fetchMyBuilder,
} from '../api.js';
import { creditOrbAboutText, creditOrbBalanceWord, creditOrbCollectedText } from './creditOrbInfo.js';
import { noteOrbLoadFailed, orbLoadDue } from './orbLoadRetry.js';
import { applyAssistantLook, AVATAR_HEAD_TOP_Z_M } from './assistantAvatar.js';
import { showSpeechCue, setNearbySpeechHandler } from './speechCue.js';
import { idleState } from './assistantIdle.js';
import { createAssistantTransition, assistantArrivalLevels, assistantDepartureLevels } from './assistantFog.js';
import { createArrivalFog, createArrivalDissolve } from './arrivalEffect.js';
import { createCreditOrbFades } from './creditOrbArrival.js';
import { beginAvatarSwapFog } from './avatarSwapFog.js';
import { beginOtherAvatarWait } from './otherAvatarWait.js';
import { standAvatarModel } from './avatarStanding.js'; // #5841
import { createShopAvatar, isShopAvatarAfk, setShopAvatarAnimationState, CUSTOM_AVATAR_FRONT_YAW_RAD, shopAvatarCollisionHalfM } from './avatar.js';
import { createBuiltinMotion, stepBuiltinMotion } from './builtinMotion.js';
import {
  createOtherLimbMotion, stepOtherLimbMotion, shouldAnimateOtherAvatar, OTHER_AVATAR_WALK_MAGNITUDE,
  createOtherIdleMotion, stepOtherIdleMotion, otherIdleActive, idleSeedFor,
} from './otherAvatarMotion.js';
import { isEngagedOnProductCard } from './cardAttention.js'; // #4390
import { creditOrbContact, creditOrbRefusalKind, creditOrbMayRetry, CREDIT_ORB_RETRY_INTERVAL_MS } from './creditOrbCollect.js';
import {
  normalizeEquippedAvatar, normalizeEquippedAnimation, chooseAllowedTemplateIds, desiredAvatarFor, otherAvatarBodyAction, isTemporarilyFailed,
  animationForAvatar, locomotionStateFor,
} from './otherAvatarModels.js';
import { shopMaxRadiusM, shopFlightState, shopFlightAltitudeM, shopStandingZAt, SHOP_PROXIMITY_INTERVAL_MS } from './flightMovement.js';
import { otherAvatarHeightStep } from './otherAvatarHeight.js';
import { barrierOffset, easeCrowdOffset } from './avatarCrowding.js';
import { createFarPeople } from './farPeople.js';
import { farAskDue, FAR_BLEND_MS } from './farPeopleState.js';
import { walkedOutOfNearRing, farLookOfNearPerson, handoverArrivalLevels, handoverDepartureLevels } from './farHandover.js';
import { presencePollIntervalMs, reportAsksWhoIsNear, SHOP_PRESENCE_POLL_INTERVAL_MS, creditOrbRefreshIntervalMs, CREDIT_ORB_FULL_REFRESH_INTERVAL_MS } from './presencePollRate.js'; // #5659: the poll's own rates and rule live there
import { growShopDomeIfNeeded, growShopDomeToHeight } from './sky.js';
import {
  SHOP_BASE_LOAD_RADIUS_M, SHOP_BASE_UNLOAD_RADIUS_M, shopUnloadRadiusM, horizontalDistanceM, pickLandletsToLoad,
} from './loadRadius.js';
import {
  shopAvatarPosition, shopAvatarFacing, pointInPolygonXY, plotColorKeyForLandlet,
} from '../main.js';
// #2629: disposeObject3D/unloadShopLandletInstances now live in
// src/shop/mode.js (a sibling-module, not reverse-, import) -- mode.js's
// own enterShopMode in turn imports shopLandlets/pickShopSpawnLocation/etc.
// from this module, same mutually-dependent shape flightMovement.js's own
// header comment already documents for shop/avatar.js and itself.
import { disposeObject3D, unloadShopLandletInstances, unregisterShopObjects, buildShopGroundMesh } from './mode.js';
import { diffVersionInstances, instanceIdOf, planVersionChange } from './versionDiff.js'; // #4391
import { createDepartureRun } from './departureRun.js'; // #4391
import { registerShopSign, registerShopCalendar, registerShopReview } from './worldSprites.js';
import { rateLimitNoticeText } from '../rateLimitNotice.js';
import { creditOrbStandingState, creditOrbLimitNow } from './creditOrbStanding.js';
import { recordVisibleMessage } from '../ui/visibleMessages.js';
import { presenceAreaId, presenceReadAreaIds, PRESENCE_NEAR_REACH_M } from '../../shared/presence-area.js'; // #5500

export const accountMenuLandletInfoEl = document.getElementById('account-menu-landlet-info');

// #1630: how many times pickShopSpawnLocation will reroll a candidate that
// landed on a water landlet before giving up and using it anyway -- a
// bound, not a tuned value, purely so a (realistically impossible) world
// that's entirely water can't spin this loop forever.
const SHOP_SPAWN_LOCATION_MAX_ATTEMPTS = 20;

// This near/far load-unload distance (plus the per-item level of detail just
// below, docs/SPEC.md §1 "Chunk loading") is the only chunk loading that
// exists today — the far view of every landlet out to the horizon (#3412,
// #3418) isn't built yet (still just the flat sky-dome color beyond
// SHOP_UNLOAD_RADIUS_M), so there's no per-band curvature concern to check
// for it yet. And even if there were:
// worker/earthCurvature.js's curvatureDropM says the real curved surface
// sags a mere ~0.3-0.6mm below the flat plane at these radii, ~2cm even out
// at 500m, and still only ~8cm at a hypothetical 1km world radius (this
// world starts at ~31.6m and grows just 10m per expansion, so reaching even
// 500m is already a very mature world) — all comfortably imperceptible
// against a 60m-tall wall/dome backdrop and typical camera distances. The
// same conclusion covers the middle-LOD band's own two thresholds below,
// since both sit inside this already-analyzed 60-90m range. Revisit only
// once the far band's actual backdrop rendering exists to hang a per-band
// decision on; there's nothing here today for curvature to change.
// #2626: exported -- main.js's own addBuildModeNeighborOutlines (Build
// mode, unrelated to Shop presence) reuses this same radius for its own
// neighbor-outline cutoff.
// #3261: these two are the GROUND-LEVEL radii (see src/shop/loadRadius.js for
// the altitude-scaled ones updateShopProximity actually uses for claimed
// landlets' content, and why). They still anchor the middle-LOD band below
// and the credit-orb load, and SHOP_LOAD_RADIUS_M is still what main.js reuses.
export const SHOP_LOAD_RADIUS_M = SHOP_BASE_LOAD_RADIUS_M;
const SHOP_UNLOAD_RADIUS_M = SHOP_BASE_UNLOAD_RADIUS_M;
// #2378/#3373: an item's level of detail (full model near, a coloured box once it
// is small on screen) is decided per item by its apparent size, not by a fixed
// distance from the landlet; see src/shop/lodTier.js for the rule, its
// hysteresis and the cap on full-detail items, and updateInstanceLodTiers below.

// #1100 (sub-issue of #1095, multiplayer presence): report/poll cadence
// for seeing other avatars live in Shop mode. Report stays comfortably
// under #1098's own server-side rate limit (600 per the shared 15-minute
// window, ~1 write per 1.5s sustained) even at this interval's floor;
// poll is independent of the report interval -- it only bounds how often
// this client re-renders other avatars, not how often it writes its own.
const SHOP_PRESENCE_REPORT_INTERVAL_MS = 1500;
// #5500: presence now runs off claimed lándlets too, so an area with nobody else in it (the common case on open ground) is read slowly: one
// request in three seconds instead of one a second, which keeps a person standing alone well inside the free tier. Whoever arrives is
// drawn within one slow tick, and the very next answer that has someone in it is read quickly again.
// #5659: the same on a claimed lándlet. It was left at one a second there, and a person alone at the spawn (a claimed lándlet) was
// measured at about 37 polls a minute, each a Worker request and a row written, against 100,000 of each a day for everyone.
// #5782: the far ring of other people, asked for on its own slow clock by the position report and drawn by one instanced mesh.
let farPeople = null;
let shopLastFarAskAt = null;
const handoverTrades = { arrive: 0, depart: 0 };
window.__shopHandoverTrades = () => ({ ...handoverTrades }); // read-only diagnostic for e2e (#6024), like __shopOtherAvatars
function farPeopleDrawn() {
  if (!farPeople) {
    farPeople = createFarPeople(scene, { loadFigure: loadFarAvatarFigure });
    window.__shopFarPeopleCount = () => farPeople.count(); // read-only diagnostic for e2e, like __shopOtherAvatars
    window.__shopFarPeople = () => farPeople.drawn(performance.now());
  }
  return farPeople;
}

// #5782: the handovers between the far ring and the near one. The near ring gives each person the far ring's id for them (`farId`),
// so a person is drawn by one ring at a time: `nearFarIds` are those the near ring is drawing now, which a far list (cut from a
// snapshot a few seconds old) may still hold.
function nearFarIds() {
  const ids = new Set();
  for (const entry of shopOtherAvatars.values()) {
    // Someone whose own avatar is still loading stands in the fog of that wait (#4067): their far figure stays until there is a body
    // to take its place (#6024), so they are not counted as drawn here yet.
    if (entry.farId && entry.transitionKind !== 'depart' && !entry.modelWait) ids.add(entry.farId);
  }
  return ids;
}
function applyFarAnswer(far) {
  farPeopleDrawn().setList(far, performance.now(), nearFarIds());
}
// Whether a point is in the viewer's near ring as it is now: within reach of where they stand, whatever area it is in, or in their own
// area (the lándlet they stand on, or on open ground their square and the eight around it; a point on a lándlet belongs to that
// lándlet, never to a square).
function nearRingTest(areaId) {
  const areas = new Set(presenceReadAreaIds(areaId));
  const { x: meX, y: meY } = shopAvatarPosition;
  return (px, py) => {
    if (Math.hypot(px - meX, py - meY) <= PRESENCE_NEAR_REACH_M) return true;
    let containing = null;
    for (const candidate of shopLandlets.values()) {
      if (landletContainsPoint(candidate.record, px, py)) { containing = candidate.record; break; }
    }
    return areas.has(presenceAreaId(containing, px, py));
  };
}
// Someone the near ring has stopped naming: if they walked out of it (farHandover.js), a far figure stands where they were last
// seen as their avatar resolves away, so nobody vanishes at a boundary to grow back seconds later. Answers whether they walked out:
// the avatar then trades places with the figure on the spot, without fog (#6024).
function handOverToFarRing(entry, inNearRing) {
  if (!entry.farId || !walkedOutOfNearRing({ x: entry.toX, y: entry.toY }, inNearRing)) return false;
  farPeopleDrawn().seed({
    id: entry.farId, x: entry.toX, y: entry.toY, z: entry.toZ, heading: entry.toHeading,
    look: farLookOfNearPerson({ assistant: Boolean(entry.assistantName), ownAvatar: Boolean(entry.equippedAvatar) }),
    figure: entry.equippedAvatar?.farModelUrl ? { url: entry.equippedAvatar.farModelUrl, orientation: entry.equippedAvatar.orientation ?? null } : null, // #5782: their avatar's far figure, if it has one
  }, performance.now());
  return true;
}
let shopPresenceQuietArea = null; // the area whose last answer was empty; else null
// #2436: how many consecutive polls an avatar must be missing from before
// pollNearbyPresenceIfNeeded actually despawns it -- see that function's
// own comment for why a single missed poll isn't enough.
const SHOP_OTHER_AVATAR_MISSED_POLLS_BEFORE_DESPAWN = 2;
// Below this, a report would just be re-sending the same position/heading
// the server already has -- skip it entirely (client-side throttling,
// #1098's own POST endpoint explicitly left to this sub-issue) rather than
// spending part of the per-builder rate-limit budget on a no-op write.
const SHOP_PRESENCE_MOVE_THRESHOLD_M = 0.1;
const SHOP_PRESENCE_HEADING_THRESHOLD_RAD = 0.05;
// A player who stops moving entirely (reading a sign, browsing a shop
// item) shouldn't silently vanish from everyone else's screen once
// #1099's own PRESENCE_STALE_AFTER_MS (10s) passes with no fresh write —
// that's exactly the "flicker out" migrations/0100 says a few merely-
// missed reports shouldn't cause. This keeps a motionless player's row
// fresh regardless of movement, with a margin under that 10s cutoff so
// even one dropped heartbeat doesn't go stale.
// #5654: four seconds, not three. A person standing still was measured at about 20 reports a minute, nearly every row the site
// writes for them; four is a quarter fewer requests and rows written, and one missed heartbeat (8 s) still stays under the cutoff.
const SHOP_PRESENCE_HEARTBEAT_INTERVAL_MS = 4000;

// Credit orbs (#1995, sub-issue of #1976) — a much tighter radius than
// SIGN_INTERACT_RADIUS_M, since collection is automatic on proximity alone
// (the owner's own spec: "the orb stays there until an avatar collects
// it" — no tap required), not a hint a shopper opts into by tapping.
// Floats at a fixed height above the spawned ground position (#1994's own
// z_m is always 0) purely for visual legibility — walking "through" it at
// avatar height is the intended collection gesture, not a bug.
// #3392: horizontal tolerance for the altitude rule below only; contact itself is
// the avatar's body meeting the orb's surface (creditOrbContact, reach =
// avatar footprint half-width + CREDIT_ORB_RADIUS_M), no longer a 1.5 m ring.
const CREDIT_ORB_COLLECT_RADIUS_M = 1.5;
const CREDIT_ORB_FLOAT_HEIGHT_M = 1.2;
// #2443: how far above local ground (shopFlightAltitudeM, not world z --
// a landlet's own group sits at a fixed world z of exactly 0 regardless of
// distance from the origin, per #1871's "addLandletToScene" group.position
// call, while shopAvatarPosition.z is deliberately sunk by
// curvatureDropM(distance from origin) as a pure rendering trick; comparing
// world z values would conflate that offset with real altitude) the avatar
// can be and still have this count as a ground walk-in rather than flying
// over it. Reuses CREDIT_ORB_COLLECT_RADIUS_M's own scale as a reasonable
// near-ground margin (covers the walk cycle's own small vertical bob and any
// ground-incline slack) -- tight enough that a real flight altitude no
// longer collects, per the owner's own report.
const CREDIT_ORB_COLLECT_ALTITUDE_TOLERANCE_M = CREDIT_ORB_COLLECT_RADIUS_M;
const CREDIT_ORB_RADIUS_M = 0.25;
const CREDIT_ORB_ROTATION_SPEED_RAD_S = 1.4;
// Shimmer: emissiveIntensity oscillates between these two bounds rather
// than sitting at one fixed brightness — "shimmery" per the owner's own
// spec, not just "glowing."
const CREDIT_ORB_SHIMMER_SPEED_RAD_S = 3.2;
const CREDIT_ORB_SHIMMER_MIN = 0.6;
const CREDIT_ORB_SHIMMER_MAX = 1.8;
// How long the "Credit +1" word stays beside the head after a successful collect, then goes by
// itself (a success may fade). #4072: it is also a door to what was collected, so it stays long
// enough to be read and tapped, not just glimpsed.
const CREDIT_ORB_TOAST_VISIBLE_MS = 7000;
// #2447: how long an unbroken streak of genuine network failures (fetch()
// itself rejecting, never a real HTTP response -- see isNetworkError)
// collecting any orb has to persist before this reads as "offline" rather
// than a single dropped frame. A real HTTP response of any status (403/
// 404/429/500) proves the server is reachable and resets this streak --
// only true network errors count toward it.
const CREDIT_ORB_OFFLINE_NOTICE_THRESHOLD_MS = 3000;
// Reported directly by a player ("It won't let me collect more orbs!"):
// a 429 from CREDIT_ORB_COLLECT_RATE_LIMIT_MAX (worker/lib/credit-orbs.js)
// used to fall into the generic "leave it in place, retry next frame"
// branch below with no message at all -- and since updateCreditOrbs runs
// unthrottled every frame, standing near any orb past the limit retried
// (and got 429'd) up to 60 times a second for as long as the shopper stood
// there, not just once. This both surfaces a clear reason and stops that
// retry storm for a cooldown once the limit is actually hit.
const CREDIT_ORB_RATE_LIMIT_RETRY_COOLDOWN_MS = 30000;

export const shopLandlets = new Map(); // landletId -> { record, group, loaded, loadToken, objects }
export let shopBuilderLabels = new Map(); // builderId -> label, fetched once in enterShopMode, patched on an in-session rename (#741) — see updateShopLandletInfo
// #2626: main.js's own enterShopMode replaces this wholesale once the real
// labels are fetched -- an ES import binding is read-only from the
// importing side, so that reassignment needs this setter rather than a
// direct assignment, same shape main.js's own setShopAvatarFacing already
// established.
export function setShopBuilderLabels(map) {
  shopBuilderLabels = map;
}
// #2626: src/build/scene.js's own renderBuilderIdentityField onRenamed
// callback (#2565) patches a single label in place on a successful rename
// (#741) -- a
// dedicated setter rather than exposing the Map itself for `.set()`, same
// "narrow the exposed surface to the one real operation" reasoning as
// shop/avatar.js's own addShopIdleSwayYawOffset.
export function setShopBuilderLabel(builderId, label) {
  shopBuilderLabels.set(builderId, label);
}
// #2852: exported (same plain-`let`-binding shape shopDomeRiseM already
// uses, per that export's own comment -- a live ES binding, no getter
// needed for a read-only consumer) so flightMovement.js's landing code can
// read the current landlet's own elevationM for bare-ground resting
// height, the same landlet updateShopLandletInfo below already resolves
// for presence reporting.
export let shopCurrentLandletEntry = null; // whichever shopLandlets entry the shopper is standing on, else null — see updateShopLandletInfo
// #2626: main.js's own enterShopMode forces this back to null at Shop-mode
// bootstrap (and again once shopBuilderLabels' real labels land) to force
// updateShopLandletInfo's own change-detection to recompute/re-render --
// see that function's own comment. Exported setter, same reasoning as
// setShopBuilderLabels above.
export function resetShopCurrentLandletEntry() {
  shopCurrentLandletEntry = null;
}
// #3647: read-only, for the e2e that pins that a record refresh never leaves
// the shopper standing on no lándlet (window.__testShopCurrentLandletId).
export function currentShopLandletId() {
  return shopCurrentLandletEntry?.record.landletId ?? null;
}
// #1100: the own-position report loop's own throttle state — see
// reportOwnPresenceIfNeeded.
let shopLastPresenceReportAt = 0;
let shopLastReportedPosition = null; // { x, y, z }, whatever was last actually sent
let shopLastReportedHeading = null;
let shopLastReportedLandletId; // undefined until the first report ever goes out — see reportOwnPresenceIfNeeded
let shopLastReportedAfk; // #4390: same undefined-until-first-report shape
let shopLastReportedEngaged; // #4390: same shape; one bit, never which product
let shopLastReportedFlying; // #2043: same undefined-until-first-report shape as shopLastReportedLandletId above
// #1100: the other-avatars poll loop's own throttle state and live set —
// see pollNearbyPresenceIfNeeded/updateOtherShopAvatars. builderId -> {
// group, fromX/Y/Z/Heading (previous poll's position, lerp start),
// toX/Y/Z/Heading (latest poll's position, lerp target), receivedAt (when
// the latest poll landed, for timing the lerp against), lerpDurationMs
// (#2864: the real elapsed time since the *previous* snapshot, used as
// this lerp's own duration instead of always assuming exactly
// SHOP_PRESENCE_POLL_INTERVAL_MS — see pollNearbyPresenceIfNeeded's own
// comment on why that fixed assumption produces a visible freeze/catch-up
// snap under an uneven poll cadence) }.
export const shopOtherAvatars = new Map();
// #4508: how long a departure may take before the poll removes the avatar itself (the fog takes 1.5 s; a hidden tab
// draws no frames, so nothing else would finish it).
const OTHER_AVATAR_DEPART_STALL_MS = 3000;

// #3447: the assistant, if any, whose drawn avatar a raycast hit belongs to.
// Walks up from the hit mesh to the avatar's group; only assistants answer a tap.
export function assistantFromHit(hit) {
  for (const [builderId, entry] of shopOtherAvatars) {
    if (!entry.assistantName || !entry.userId) continue;
    for (let node = hit.object; node; node = node.parent) {
      // builderId is what blocking someone is keyed on (src/blocks.js).
      if (node === entry.group) return { userId: entry.userId, builderId, name: entry.assistantName };
    }
  }
  return null;
}

// #3447: every assistant avatar currently drawn, as raycast targets.
export function assistantGroups() {
  return [...shopOtherAvatars.values()].filter((entry) => entry.assistantName && entry.userId).map((entry) => entry.group);
}

// #3555: the other shoppers' avatars (an assistant answers a tap with its chat,
// above), as raycast targets for "tap a person to offer friendship".
export function otherPersonGroups() {
  return [...shopOtherAvatars.values()].filter((entry) => !entry.assistantName && entry.transitionKind !== 'depart').map((entry) => entry.group);
}

// #3555: the person, if any, whose drawn avatar a raycast hit belongs to. The
// label is the one the rest of Shop shows for them (shopBuilderLabels); null
// until labels have loaded, in which case the caller words the offer without it.
export function personFromHit(hit) {
  for (const [builderId, entry] of shopOtherAvatars) {
    if (entry.assistantName || entry.transitionKind === 'depart') continue; // #4508: someone leaving is not there to tap
    for (let node = hit.object; node; node = node.parent) {
      if (node === entry.group) return personForBuilderId(builderId);
    }
  }
  return null;
}

// #3555: a drawn person (not an assistant) by their builder id, or null. Also
// what the e2e hook in main.js uses, since the suite never aims at a pixel.
export function personForBuilderId(builderId) {
  const entry = shopOtherAvatars.get(builderId);
  if (!entry || entry.assistantName) return null;
  return { builderId, label: shopBuilderLabels.get(builderId) ?? null };
}
// #2045: templateId -> when its model last failed to load (fail open: the
// default body is shown and the load is retried only after
// CUSTOM_AVATAR_RETRY_AFTER_MS, see otherAvatarModels.js).
const otherAvatarModelFailedAt = new Map();
// #3230: same idea for applied-animation files that failed to load -- the
// avatar plays its own clips until the retry window (see
// CUSTOM_AVATAR_RETRY_AFTER_MS) passes.
const otherAvatarAnimationFailedAt = new Map();
let shopLastPresencePollAt = 0;
let presenceAppliedToken = 0; // #3349: token of the newest poll response applied so far
let presencePollToken = 0; // #1911: guards pollNearbyPresenceIfNeeded against a stale out-of-order response
// #1995: every currently-loaded credit orb: { mesh, group, orbId, landletId }.
// Unlike shopSigns/shopCalendars (main.js, worldSprites.js's own not-yet-
// extracted territory), an orb isn't a placed instance at all (#1994's own
// data model, a separate credit_orbs table keyed only by landlet) — so
// it's fetched and added alongside a landlet's own instances in
// loadShopLandletInstances rather than discovered via any instance's
// userData, but torn down the identical way in unloadShopLandletInstances.
const shopCreditOrbs = [];
// #4174: orbs arrive and leave through fog (src/shop/creditOrbArrival.js), the same fog and dissolve a lándlet's
// products use.
const creditOrbFades = createCreditOrbFades({
  createFog: createArrivalFog, createDissolve: createArrivalDissolve, reducedMotion: () => otherAvatarReducedMotion(),
});

// #3261: distance is measured from the AVATAR (horizontal), not the camera --
// in flight the chase camera trails well behind and above the avatar, so a
// camera-based distance left the plot directly under the shopper unloaded. A
// claimed landlet's content loads inside an altitude-scaled radius
// (loadRadius.js: 60 m on the ground, wider from up high, hard-capped, and at
// most SHOP_MAX_LOADED_LANDLETS at once, nearest first) and unloads past that
// radius plus a hysteresis band. Each loaded item's level of detail is then set
// from how big it looks on screen (#3373, updateInstanceLodTiers), so flying
// high doesn't mean full-detail meshes for everything in view, and a large item
// keeps its real model for as long as it is a prominent object. Credit orbs
// keep the ground-level 60/90 m radii.
export function updateShopProximity({ wholeLodPass = false } = {}) {
  const avatarX = shopAvatarPosition.x;
  const avatarY = shopAvatarPosition.y;
  const unloadRadiusM = shopUnloadRadiusM(shopFlightAltitudeM);
  let loadedCount = 0;
  const loadCandidates = [];
  const orbRefreshEntries = []; // #5658: every lándlet whose orbs are loaded, asked about together
  for (const entry of shopLandlets.values()) {
    const distance = horizontalDistanceM(entry.record.center.x, entry.record.center.y, avatarX, avatarY);
    if (entry.record.status === 'claimed') {
      if (entry.loaded && distance > unloadRadiusM) {
        unloadShopLandletInstances(entry);
      } else if (entry.loaded) {
        loadedCount += 1;
      } else {
        loadCandidates.push({ entry, distance });
      }
    } else if (entry.record.status === 'greenbelt') {
      // #1995: credit orbs only ever spawn into greenbelt landlets
      // (spawnCreditOrbIfDue's own `WHERE status = 'greenbelt'`) -- an
      // unclaimed plot otherwise has nothing built on it to load at all
      // (see the claimed-only branch above, and its own "nothing built to
      // show for anything else" precedent), so this is a separate, narrower
      // load/unload decision scoped to orbs alone, independent of
      // entry.loaded/entry.objects (which stay permanently empty/false for
      // every greenbelt landlet).
      if (orbLoadDue(entry, distance, SHOP_LOAD_RADIUS_M, performance.now())) {
        entry.orbsLoaded = true;
        loadCreditOrbsForLandlet(entry, ++entry.orbLoadToken);
      } else if (entry.orbsLoaded && distance > SHOP_UNLOAD_RADIUS_M) {
        unloadCreditOrbsForLandlet(entry);
      } else if (entry.orbsLoaded) {
        orbRefreshEntries.push(entry);
      }
    }
  }
  // #4387: an orb someone else collects while I am here is told to me, so I see the same pop. #5658: one request for every
  // lándlet whose orbs are loaded, not one each.
  if (orbRefreshEntries.length > 0 && !document.hidden && performance.now() >= shopOrbsRefreshAt) {
    const orbsNow = performance.now();
    // #5654: more slowly while nobody is near (the presence poll's own last answer); see presencePollRate.js.
    shopOrbsRefreshAt = orbsNow + creditOrbRefreshIntervalMs({ quietArea: shopPresenceQuietArea });
    // #5672: most refreshes ask only which orbs were collected; the whole list is asked for once a minute.
    const full = orbsNow >= shopOrbsFullRefreshAt;
    if (full) shopOrbsFullRefreshAt = orbsNow + CREDIT_ORB_FULL_REFRESH_INTERVAL_MS;
    refreshCreditOrbsForLandlets(orbRefreshEntries, full);
  }
  // Unloads above already ran, so loadedCount is what remains loaded.
  for (const { entry, distance } of pickLandletsToLoad(loadCandidates, loadedCount, shopFlightAltitudeM)) {
    entry.loaded = true; // set before awaiting so a second tick can't double-load
    // Each load gets its own token (see loadShopLandletInstances) so a
    // fast unload-then-reload cycle can't let an earlier, still in-flight
    // fetch resurrect itself once entry.loaded flips back to true.
    loadShopLandletInstances(entry, ++entry.loadToken);
  }
  updateInstanceLodTiers({ whole: wholeLodPass });
  updateFarView();
}

// #3478 (part of #3418): distant landlets drawn from their products' far
// models, in one shared group in the scene. Created on first use; the world
// frame budget (#3396) paces every build, so this only schedules work.
let shopFarView = null;
function updateFarView() {
  if (!shopFarView) {
    const root = new THREE.Group();
    root.name = 'shop-far-view';
    scene.add(root);
    shopFarView = createFarView({
      queue: worldWorkQueue,
      root,
      // e2e only (#4147): a test sets this before the page loads so a refresh does not take two minutes.
      tileRefreshMs: typeof window.__testFarTileRefreshMs === 'number' ? window.__testFarTileRefreshMs : undefined,
      fetchTile: fetchFarPlacements,
      fetchTiles: fetchFarPlacementsBatch, // #5670
      loadSource: async (templateId) => {
        const template = findTemplate(templateId);
        const source = template ? await loadFarViewSource(template) : null;
        return source && { ...source, dispose: () => disposeObject(source.container) };
      },
      dimensionsFor: (templateId) => findTemplate(templateId)?.dimensions ?? null,
      elevationFor: (landletId) => shopLandlets.get(landletId)?.record.elevationM ?? 0,
      loadedLandletIds: () => {
        const ids = new Set();
        // #3479: a landlet counts as loaded for the far view only once its real
        // content has finished arriving out of its fog, so the far models stay
        // until then and nothing is ever missing.
        // #5678: arrived(), not settled(): a slow arrival is force-settled after twenty seconds with its content still
        // being built, and the far models were hidden at that moment (measured live under the phone profile: an empty
        // field from 22 s until the real content came).
        for (const [id, entry] of shopLandlets) if (entry.loaded && entry.arrivalRun?.arrived()) ids.add(id);
        return ids;
      },
      // #5678: begun by the normal loader and not yet arrived out of its fog. Its far models go up first, so a person who
      // has just arrived at a large lándlet sees it standing while the real content is still being built.
      arrivingLandletIds: () => {
        const ids = new Set();
        for (const [id, entry] of shopLandlets) if (entry.loaded && !entry.arrivalRun?.arrived()) ids.add(id);
        return ids;
      },
      // #5678: of such a lándlet, the products whose real items are not on screen yet; null until its list is in.
      arrivingTemplatesOf: (landletId) => shopLandlets.get(landletId)?.arrivalRun?.templatesStillArriving() ?? null,
      getCamera: () => camera.position,
      getView: () => ({ fovDeg: camera.fov, viewportHeightPx: window.innerHeight }),
    });
    // Read by the 390px e2e (#3480): draw calls and instances in view.
    window.__shopFarViewStats = () => shopFarView.stats();
    // #5685: how the shared work queue paced content arriving after a teleport (live-site.mjs `probe`).
    window.__worldWorkQueueStats = () => ({
      ...worldWorkQueue.stats(),
      landlets: shopLandlets.size,
      loaded: [...shopLandlets.values()].filter((entry) => entry.loaded).length,
      arrived: [...shopLandlets.values()].filter((entry) => entry.loaded && entry.arrivalRun?.settled()).length,
    });
  }
  shopFarView.update();
}

// #3373: how big a placed item looks on screen right now (its bounding sphere's
// diameter in CSS pixels), from the real camera. The item's radius is half the
// diagonal of its declared size, cached on the object.
function lodRadiusM(object) {
  let radiusM = object.userData.lodRadiusM;
  if (radiusM === undefined) {
    const { width, depth, height } = meshDimensions(object);
    radiusM = 0.5 * Math.hypot(width, depth, height);
    object.userData.lodRadiusM = radiusM;
  }
  return radiusM;
}

function lodApparentPx(entry, object) {
  const radiusM = lodRadiusM(object);
  const dx = entry.group.position.x + object.position.x - camera.position.x;
  const dy = entry.group.position.y + object.position.y - camera.position.y;
  const dz = entry.group.position.z + object.position.z - camera.position.z;
  return apparentSizePx(radiusM, Math.hypot(dx, dy, dz), camera.fov, window.innerHeight);
}

// #3373 / #3416: whether an item has reduced versions to switch between: a
// placed model (not a box fallback or flooring, neither of which has a loaded model
// container) that is not cropped to a per-placement shape (the versions are of
// the whole product), or (#3403) a placement drawn by a batch, whose batch holds
// the versions.
function hasLodTiers(object) {
  // #3403: a batched placement has no model of its own, but its batch has the versions.
  if (object.userData.batch) return true;
  return Boolean(object.userData.model) && !extensibleAxes(object.userData.template);
}

// Where an item's versions are prepared: on the item itself, or (#3403) once for the whole batch of
// identical placements it is drawn by.
function lodTiersStateOf(object) {
  const batch = object.userData.batch;
  return batch ? batch.tiersState : object.userData.lodTiersState;
}

// #3403: a batch's mid and far sets are built once, when its first placement first needs a version
// below full: the cached versions of the product are fetched or built, then one instanced mesh per
// part of each is added (empty), inside the frame budget. A product with no reduced version leaves
// the batch on its full set, as an item with none stays on its full model.
function requestBatchTiers(entry, batch) {
  batch.tiersState = 'loading';
  const template = batch.handles[0]?.userData.template;
  if (!template) { batch.tiersState = 'none'; return; }
  loadBatchTierSources(template).then((sources) => {
    const release = () => { for (const source of Object.values(sources)) if (source) disposeObject3D(source.container); };
    worldWorkQueue.enqueue(() => {
      if (!entry.batches.includes(batch)) { release(); batch.tiersState = 'none'; return; } // unloaded meanwhile
      let added = false;
      batch.tierContainers = [];
      for (const name of ['mid', 'far']) {
        if (!sources[name]) continue;
        addBatchTier(batch, name, sources[name].parts);
        batch.tierContainers.push(sources[name].container);
        added = true;
      }
      batch.tiersState = added ? 'ready' : 'none';
    }, { group: entry.loadGroup, priority: -(batch.handles[0]?.userData.lodPx ?? 0) });
  }).catch(() => { batch.tiersState = 'none'; });
}

// #3416: an item's mid and far versions are fetched or built only once the
// item first needs one, so a landlet the shopper only ever stands beside never
// pays for them. Until they are ready the item stays on its full model.
function requestInstanceTiers(entry, object) {
  object.userData.lodTiersState = 'loading';
  loadTierScenes(object.userData.template).then((scenes) => {
    if (!object.parent) { object.userData.lodTiersState = 'none'; return; } // unloaded meanwhile
    // Attaching clones the versions into this item: a small unit of work run
    // inside the per-frame budget, largest on screen first (#3396).
    worldWorkQueue.enqueue(() => {
      if (!object.parent) { object.userData.lodTiersState = 'none'; return; }
      object.userData.lodTiersState = attachInstanceTiers(object, scenes) ? 'ready' : 'none';
    }, { group: entry.loadGroup, priority: -(object.userData.lodPx ?? 0) });
  });
}

// #3373 / #3416: sets every loaded item's level of detail from its apparent
// size (with hysteresis): its full model, a mid version, or a far version of the
// same model, never a box. If more items want full detail than the budget
// allows, the smallest on screen drop to mid, and past the mid budget to far.
// Runs on the proximity tick (SHOP_PROXIMITY_INTERVAL_MS), so an item flips
// within a fraction of a second of crossing a threshold. An item without
// versions (a box fallback, flooring, a cropped item) has nothing to switch.
// #3403: a batched placement is decided here like any other, and "changes
// version" by moving between its batch's instanced sets (src/shop/batchTiers.js).
const lodItemsScratch = [];
const lodObjectsScratch = [];
const lodFlipScratch = []; // positions of the items due to change version this tick

// #3443: the placed bundles of a loaded landlet that have more than one
// member with versions to switch between, each with its bounding sphere, found once per change in the
// landlet's object count (Shop items do not move). Members drawn by an instanced
// batch (#3403) are members like any other: a bundle's bricks change detail together.
// #4063: e2e-only switch for the grouping of loose placements, so a test of one placement's own stepping
// (shop-batch-lod) can keep judging items one by one. Changing it makes every landlet work its sets out again.
let implicitSetsEnabled = true;
let implicitSetsVersion = 0;
window.__testSetImplicitLodSets = (enabled) => {
  implicitSetsEnabled = enabled !== false;
  implicitSetsVersion += 1;
};

// #4189: worked out in slices of SHOP_SETS_SLICE_MS a frame, not in one. A running job always finishes on the
// items it started with and then replaces the sets at once (a job is only dropped when its load is gone, so
// continuous placements cannot starve it); if the count changed meanwhile, the next job starts on the next
// call. While a landlet has no finished sets for this load, updateInstanceLodTiers holds every item's version
// (see lodSetsSeen there): a change of version is never seen, so nothing is judged alone and then re-judged.
const SHOP_SETS_SLICE_MS = 2;
const NO_SETS = new Map();
function lodSetsFor(entry) {
  const current = entry.lodSetsToken === entry.loadToken;
  // #4391: a change of the live version swaps items without always changing their count, so it bumps
  // entry.lodSetsEpoch; a job that started before it worked from the old list and is dropped, and sets worked out
  // before it are kept for the frames until the new ones are done (never reported as up to date).
  const epoch = entry.lodSetsEpoch ?? 0;
  if (entry.lodSetsJob && (entry.lodSetsJob.token !== entry.loadToken || entry.lodSetsJob.version !== implicitSetsVersion
    || (entry.lodSetsJob.epoch ?? 0) !== epoch)) {
    entry.lodSetsJob = null; // its load is gone (the members are disposed), the e2e switch changed, or the items did
  }
  const upToDate = entry.lodSets && current && entry.lodSetsObjectCount === entry.objects.length
    && entry.lodSetsVersion === implicitSetsVersion && (entry.lodSetsEpochSeen ?? 0) === epoch;
  if (upToDate && !entry.lodSetsJob) return entry.lodSets;
  if (!entry.lodSetsJob) {
    entry.lodSetsFailed = false;
    entry.lodSetsJob = {
      token: entry.loadToken,
      count: entry.objects.length,
      version: implicitSetsVersion,
      epoch,
      // #4115: the rule for which items are one set is shared with Build (src/shop/lodSets.js).
      job: startLodSetsJob(entry.objects, {
        hasTiers: hasLodTiers,
        groupIdOf: (object) => object.userData.groupId,
        templateKeyOf: (object) => object.userData.template?.templateId,
        positionOf: (object) => object.position,
        radiusOf: lodRadiusM,
        implicit: implicitSetsEnabled,
        idOf: (object) => object.userData.instanceId, // #6117: the same names as Build gives ("One model, not a hybrid")
      }),
    };
  }
  const running = entry.lodSetsJob;
  const sets = stepLodSetsJob(running.job, SHOP_SETS_SLICE_MS);
  if (sets) {
    entry.lodSets = sets;
    entry.lodSetsObjectCount = running.count;
    entry.lodSetsVersion = running.version;
    entry.lodSetsEpochSeen = running.epoch;
    entry.lodSetsToken = running.token; // an unload and reload with the same count must not reuse stale members
    entry.lodSetsFailed = running.job.failed;
    entry.lodSetsJob = null;
    return sets;
  }
  // Not done: the previous sets of this same load, if any, else none. (A changed load token means the old
  // members are gone, so they are never reused.)
  return entry.lodSets && current ? entry.lodSets : NO_SETS;
}

// #3920: what the full model of an item costs to draw, in triangles, counted once and kept. A
// batched placement reads its batch's full parts; any other placed model is walked once, leaving out
// the mid and far versions attached to it.
function fullTrianglesOf(object) {
  let triangles = object.userData.lodFullTris;
  if (triangles !== undefined) return triangles;
  const batch = object.userData.batch;
  if (batch) {
    if (batch.fullTriangles === undefined) batch.fullTriangles = batch.tiers.full.parts.reduce((sum, part) => sum + trianglesOfGeometry(part.geometry), 0);
    triangles = batch.fullTriangles;
  } else {
    triangles = countModelTriangles(object, new Set(Object.values(object.userData.lodTiers ?? {})));
  }
  object.userData.lodFullTris = triangles;
  return triangles;
}

// #5251: what the middle version of a batched placement really costs to draw, once its versions are loaded (0 until
// then, and for anything not batched: the budget estimates from the full count). A product with no middle version
// is drawn from its full model in its place (resolveBatchTier), so that is what it costs.
function midTrianglesOf(object) {
  const batch = object.userData.batch;
  if (!batch || lodTiersStateOf(object) !== 'ready') return 0;
  const tier = batch.tiers[resolveBatchTier(batch, TIER_MID)];
  if (!tier) return 0;
  if (batch.midTrianglesOf !== tier) {
    batch.midTrianglesOf = tier;
    batch.midTriangles = tier.parts.reduce((sum, part) => sum + trianglesOfGeometry(part.geometry), 0);
  }
  return batch.midTriangles;
}

// #5845: a placement's far version and whether it carries its sides' picture, each read once and kept (a batch's far
// version is the same object for as long as the batch lives; a rebuilt batch is a new one).
function farVersionOf(object) {
  const batch = object.userData.batch;
  return batch ? (batch.tiers.far ?? null) : (object.userData.lodTiers?.far ?? null);
}
function farVersionPictured(far) {
  const kept = far.parts ? far : far.userData;
  if (kept.sidesPictured === undefined) kept.sidesPictured = far.parts ? partsCarrySidesPicture(far.parts) : objectCarriesSidesPicture(far);
  return kept.sidesPictured;
}

// #3920: the full-detail triangle budget; e2e-only hook to lower it so a small test scene can exceed it.
let fullTriangleCap = MAX_FULL_DETAIL_TRIANGLES;
window.__testSetShopFullTriangleCap = (triangles) => { fullTriangleCap = triangles ?? MAX_FULL_DETAIL_TRIANGLES; };
// #5738: the middle version's triangle budget. On since the stills from the fleet's build (2026-12-25): standing in
// its court a frame went from 6.6 million triangles to 2.4 million, and what steps down to the far version (from about
// 3 m out in the densest spot) keeps its shape and colour and loses its surface shading. To undo, set this to
// Infinity. The hook sets it for one page, for a still or a figure with and without it from the same spot.
const SHOP_MID_TRIANGLE_BUDGET = MAX_MID_DETAIL_TRIANGLES;
// #5904: the ground cell Shop's batches are split by (src/shop/instanceBatching.js); the hook is for a still or a figure
// with and without the split (0 is one batch a product, as before) and takes effect for lándlets loaded after it is called.
let shopBatchCellM = SHOP_BATCH_CELL_M;
window.__testSetShopBatchCellM = (metres) => { shopBatchCellM = metres ?? SHOP_BATCH_CELL_M; };
let midTriangleCap = SHOP_MID_TRIANGLE_BUDGET;
window.__testSetShopMidTriangleCap = (triangles) => { midTriangleCap = triangles ?? SHOP_MID_TRIANGLE_BUDGET; };
// #5985: the soft budget under it (src/shop/lodTier.js applyMidSoftBudget): over this many triangles the middle version is
// also taken from placements whose own size on screen is under the size a far version hands over at. The hook is the way
// back for one page (pass MAX_MID_DETAIL_TRIANGLES for none) and how a walk or a measurement holds it to another figure.
const midSoftBudget = {
  cap: MID_SOFT_DETAIL_TRIANGLES,
  ownPxAt: (index) => lodApparentPx(lodObjectsScratch[index].entry, lodObjectsScratch[index].object),
};
window.__testSetShopMidSoftTriangleCap = (triangles) => { midSoftBudget.cap = triangles ?? MID_SOFT_DETAIL_TRIANGLES; };

// #5845: a set whose far versions carry their sides' picture is judged at a lone product's sizes. The hook turns that
// off for one page (window.__testSetShopFarPictured(false)), for a figure or a still with and without it from one spot.
let farPicturedOn = true;
window.__testSetShopFarPictured = (enabled) => { farPicturedOn = enabled !== false; };

// #4113: the read-out the issue asked for first: per set (and per item not in one), the version shown and
// why, as of the last tick. e2e/console only; it costs nothing until it is asked for once.
let tierReadoutOn = false;
let lastTierReadout = null;
window.__testShopSetTiers = () => {
  tierReadoutOn = true;
  if (!lastTierReadout) return [];
  const groups = new Map();
  for (const row of lastTierReadout.items) {
    const key = row.object.userData.lodSetId ?? `item:${row.object.userData.instanceId ?? row.object.uuid}`;
    let group = groups.get(key);
    if (!group) groups.set(key, group = { set: row.object.userData.lodSetId ? key : null, members: 0, px: row.px, near: row.near, wanted: row.wanted, farPictured: row.farPictured, tiers: {}, reasons: {} });
    group.members += 1;
    group.tiers[row.tier] = (group.tiers[row.tier] ?? 0) + 1;
    group.reasons[row.reason] = (group.reasons[row.reason] ?? 0) + 1;
  }
  return [...groups.values()].filter((g) => g.set).map((g) => ({ ...g, px: Math.round(g.px * 10) / 10 }));
};

// #4365: placements enclosed by their neighbours are left out of what is drawn (src/shop/enclosedBatch.js). A big
// batch of solid boxes is asked for its reduced versions (the rule needs to know every version is a box too),
// then worked in slices of about 1.5 ms a tick.
// e2e / measurement only: set before the landlet loads (window.__testSetShopEnclosure(false), as an init script) to
// see the same wall without the cull. A batch already culled does not come back.
let enclosureEnabled = true;
window.__testSetShopEnclosure = (enabled) => { enclosureEnabled = enabled !== false; };
// e2e / measurement only (#4365): draws the left-out placements again, each from the version it would have been
// drawn from, as extra instanced meshes under the batch's root. `'marker'` draws them in flat magenta with the
// ordinary depth test: a still with no magenta in it proves nothing of them could be seen. `'xray'` draws the same
// with the depth test off, the control that shows the markers are on screen and findable. `false` removes them.
// Returns how many placements it drew.
const proofMeshes = [];
window.__testShopDrawEnclosed = (on) => {
  for (const mesh of proofMeshes.splice(0)) { mesh.removeFromParent(); mesh.dispose(); }
  if (!on) return 0;
  let drawn = 0;
  const m = new THREE.Matrix4();
  for (const entry of shopLandlets.values()) {
    for (const batch of entry.batches) {
      const hidden = batch.handles.filter((h) => h.userData.batchTier === 'hidden');
      if (!hidden.length) continue;
      const tier = batch.tiers[resolveBatchTier(batch, hidden[0].userData.lodApplied ?? 'full')];
      const proofMaterial = new THREE.MeshBasicMaterial({ color: 0xff00ff, depthTest: on !== 'xray' });
      tier.parts.forEach((part) => {
        const mesh = new THREE.InstancedMesh(part.geometry, proofMaterial, hidden.length);
        mesh.renderOrder = 1000;
        hidden.forEach((h, i) => { h.updateMatrix(); m.multiplyMatrices(h.matrix, part.matrix); mesh.setMatrixAt(i, m); });
        mesh.frustumCulled = false;
        batch.root.add(mesh);
        proofMeshes.push(mesh);
      });
      drawn += hidden.length;
    }
  }
  return drawn;
};
// One deadline serves every batch of every landlet for the tick (a shared ENCLOSURE_SLICE_MS, not one slice each).
function updateBatchEnclosure(entry, deadline) {
  if (!enclosureEnabled) return;
  for (const batch of entry.batches) {
    if (batch.enclosure?.state === 'done' || batch.enclosure?.state === 'off') continue;
    if (batch.handles.length < MIN_ENCLOSURE_BATCH) continue;
    if (performance.now() >= deadline) return;
    if (advanceBatchEnclosure(batch, { deadline }) === 'needTiers') requestBatchTiers(entry, batch);
  }
}

// #6063: how long one frame's piece of the first part may run, and how many placements it reads between looks at the
// clock. 3 ms: at phone speed about 2,000 placements, so the fleet's lándlet takes four frames; a wall of 829 bricks
// fits in one with room to spare on a machine a quarter the speed.
const LOD_BUILD_SLICE_MS = 3;
// e2e: a piece with no time at all (0) reads LOD_BUILD_CHECK_EVERY placements and stops, so a pass over a few hundred
// placements is spread over several frames on any machine and that path can be walked
// (e2e/shop-version-choice-spread.test.mjs). No argument puts the real length back.
let lodBuildSliceMs = LOD_BUILD_SLICE_MS;
window.__testSetShopLodSliceMs = (ms) => { lodBuildSliceMs = Number.isFinite(ms) ? ms : LOD_BUILD_SLICE_MS; };
const LOD_BUILD_CHECK_EVERY = 128;
let lodPass = null; // the pass in flight: { steps, stamp, built }
let lodPassWanted = false; // the tick has asked for a pass that has not started yet
let lodLastApplyAtMs = null; // the frame time of the last pass's changes
let lodLastBuildSpanMs = 0; // how long the last pass's first part was spread over (0 when it fitted in one frame)
let lodPassesSpread = 0; // e2e: passes that did not fit in the frame of their tick
let lodLastPassEnds = null; // e2e: the frame times of the last spread pass's three parts (#6081)
let lodPassesDone = 0; // e2e: passes that have made their changes, spread or not

// What a pass in flight relies on staying as it was: which lándlets are loaded, each one's list of placements (a
// reload or a change of version assigns a new array; an arriving stage only lengthens it, which is allowed) and its sets.
function lodWorldStamp() {
  const stamp = [];
  for (const entry of shopLandlets.values()) {
    if (entry.loaded) stamp.push(entry, entry.objects, entry.loadToken, entry.lodSets ?? null, entry.lodSetsEpoch ?? 0);
  }
  return stamp;
}
function sameLodWorld(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// One frame's work on the version choice. `whole`: do all of it now, whatever it costs (the e2e hook that forces a
// tick, which reads the result straight after).
// #6081: a pass that was spread over frames keeps its three parts in three frames: the frame that finishes the reading
// does nothing more, the next runs the budgets, the next starts the changes. Measured on the fleet's lándlet at phone
// speed after #6069, the end of a pass (its last piece of reading, the budgets over 7,500 records, and the changes)
// still ran in one frame: 26 to 32 ms of script, in the two longest frames but one of a 13 s walk. A pass that fits in
// its first piece (every small world) still runs whole in the frame of its tick.
function runLodPass({ whole = false } = {}) {
  if (lodPass && (whole || !sameLodWorld(lodPass.stamp, lodWorldStamp()))) {
    lodPass = null; // the world changed under it (or a whole pass was asked for): start again from what is there now
    lodPassWanted = true;
  }
  const frameNow = shopFrameNowMs ?? performance.now();
  if (!lodPass) {
    if (!whole && !lodPassWanted) return;
    // A pass whose last one was spread over frames starts only as early as it needs to, so that what it read is not
    // left waiting for the gap below and applied stale.
    if (!whole && lodLastBuildSpanMs > 0 && lodLastApplyAtMs !== null && frameNow - lodLastApplyAtMs < SHOP_PROXIMITY_INTERVAL_MS - lodLastBuildSpanMs) return;
    lodPassWanted = false;
    lodPass = { steps: lodBuildSteps(), stamp: lodWorldStamp(), built: false, tiers: null, spread: false, startedAtMs: frameNow, builtAtMs: frameNow, budgetsAtMs: frameNow };
  }
  const apart = !whole; // whether this call may leave a part for the next frame
  if (!lodPass.built) {
    lodBuildDeadlineMs = whole ? Infinity : performance.now() + lodBuildSliceMs;
    if (!lodPass.steps.next().done) {
      lodPass.spread = true;
      return; // the rest in the next frame
    }
    lodPass.built = true;
    lodPass.builtAtMs = frameNow;
    if (apart && lodPass.spread) return; // the budgets in a frame of their own
  }
  if (!lodPass.tiers) {
    // #5904: the changes of two passes are a fade's length apart (a fade lasts as long as a tick is apart), or the second
    // finds the first one's fades still counted and admits nothing. A pass that ran in the frame of its tick always is;
    // one that was spread over frames can come round a little early, and then waits the frame or two it takes. It waits
    // here, before its budgets, so that they are a frame old when the changes are made and no older.
    if (apart && lodPass.spread && lodLastApplyAtMs !== null && frameNow - lodLastApplyAtMs < SHOP_PROXIMITY_INTERVAL_MS) return;
    lodPass.tiers = lodBudgets();
    lodPass.budgetsAtMs = frameNow;
    if (apart && lodPass.spread) return; // the changes in the frame after
  }
  const pass = lodPass;
  lodPass = null;
  if (pass.spread) {
    lodPassesSpread += 1;
    // What the next pass allows itself: the reading, and the two frames its budgets and changes now take after it.
    lodLastBuildSpanMs = (pass.builtAtMs - pass.startedAtMs) + 2 * Math.max(frameNow - pass.budgetsAtMs, 0);
    lodLastPassEnds = { builtAtMs: pass.builtAtMs, budgetsAtMs: pass.budgetsAtMs, changesAtMs: frameNow };
  } else lodLastBuildSpanMs = 0;
  lodLastApplyAtMs = frameNow;
  applyLodChanges(pass.tiers);
  lodPassesDone += 1;
}
// The tick asks for a pass; every other frame carries on with one that is in flight (src/shop/flightMovement.js).
function updateInstanceLodTiers({ whole = false } = {}) {
  lodPassWanted = true;
  runLodPass({ whole });
}
export function continueShopLodPass() {
  if (lodPass || lodPassWanted) runLodPass();
}
// e2e: how many passes were spread over more than one frame, and whether one is in flight now.
// #6081: and when the last spread pass finished its reading, ran its budgets and started its changes (frame times).
// `done` counts every pass that has made its changes, so a walk can wait for passes and not for seconds.
window.__testShopLodPass = () => ({ spread: lodPassesSpread, done: lodPassesDone, inFlight: Boolean(lodPass), ends: lodLastPassEnds });

// #6063 (leaf 3): the version choice in two parts. On a lándlet of 7,500 placements one run cost about 22 ms at phone
// speed, all in the frame of the 0.4 s tick: a frame or two dropped, two and a half times a second, while walking.
// About half of that is this first part, which reads where every set and placement stands and makes a record of each.
// It is a generator so that it can stop when its piece of the frame is spent and carry on in the next frame; the budgets
// (lodBudgets) and the changes they decide (applyLodChanges) run once it is done, each in a frame of its own when the
// reading was spread (#6081). A pass that fits in one piece, which is every small
// world, runs exactly as it always did, whole, in the frame of the tick.
// What a pass in flight relies on is checked every frame (lodWorldStamp); placements that arrive while it is in flight
// are at the end of their lándlet's list and wait for the next pass.
let lodBuildDeadlineMs = Infinity; // set by runLodPass before each piece
function* lodBuildSteps() {
  lodItemsScratch.length = 0;
  lodObjectsScratch.length = 0;
  let sinceCheck = 0;
  const enclosureDeadline = performance.now() + ENCLOSURE_SLICE_MS;
  for (const entry of shopLandlets.values()) {
    if (!entry.loaded) continue;
    updateBatchEnclosure(entry, enclosureDeadline);
    const objects = entry.objects;
    const objectCount = objects.length;
    // #3443: a bundle changes detail as one set, from the set's size on screen,
    // and is protected as a whole when any member is beside the avatar.
    const sets = lodSetsFor(entry);
    for (const set of sets.values()) {
      if ((sinceCheck += set.members.length) >= LOD_BUILD_CHECK_EVERY) {
        sinceCheck = 0;
        if (performance.now() >= lodBuildDeadlineMs) yield;
      }
      const { sphere } = set;
      const dx = entry.group.position.x + sphere.x - camera.position.x;
      const dy = entry.group.position.y + sphere.y - camera.position.y;
      const dz = entry.group.position.z + sphere.z - camera.position.z;
      // The protection has its own hysteresis (enter at 10 m, leave past 13 m),
      // judged from last tick's answer.
      const wasNear = set.near;
      set.near = false;
      // #4089: one pass over the members also finds the nearest one and what the set costs whole.
      let nearestSquared = Infinity;
      let fullTriangles = 0;
      set.shownMember = undefined; // #4365: the set's current version is read from its first member that is drawn
      for (const member of set.members) {
        if (!set.shownMember && member.userData.batchTier !== 'hidden') set.shownMember = member;
        if (!set.near && isNearFullDetail(distanceFromAvatarM(horizontalDistanceM(
          entry.group.position.x + member.position.x, entry.group.position.y + member.position.y,
          shopAvatarPosition.x, shopAvatarPosition.y,
        ), entry.group.position.z + member.position.z - shopAvatarPosition.z), wasNear)) set.near = true;
        const mx = entry.group.position.x + member.position.x - camera.position.x;
        const my = entry.group.position.y + member.position.y - camera.position.y;
        const mz = entry.group.position.z + member.position.z - camera.position.z;
        nearestSquared = Math.min(nearestSquared, mx * mx + my * my + mz * mz);
        fullTriangles += fullTrianglesOf(member);
      }
      // #5845: a set whose far versions all carry their sides' picture is judged by its biggest member, at the sizes a
      // lone product is (src/shop/lodTier.js setApparentPx, nextSetTier).
      set.farPictured = farPicturedOn && setFarPictured(set.members, lodTiersStateOf, farVersionOf, farVersionPictured);
      set.px = setApparentPx({
        sphere, centerDistanceM: Math.hypot(dx, dy, dz), maxMemberRadiusM: set.maxMemberRadiusM,
        nearestMemberDistanceM: Math.sqrt(nearestSquared), fullTriangles, farPictured: set.farPictured,
      }, camera.fov, window.innerHeight);
    }
    for (let objectIndex = 0; objectIndex < objectCount; objectIndex++) {
      const object = objects[objectIndex];
      if (++sinceCheck >= LOD_BUILD_CHECK_EVERY) {
        sinceCheck = 0;
        if (performance.now() >= lodBuildDeadlineMs) yield;
      }
      if (!hasLodTiers(object)) continue;
      // #4365: a placement left out of every set draws nothing: it spends none of the full-detail budget and is not
      // flipped. It stays in the set above (nearness, size on screen) and in entry.objects, so nothing else changes.
      if (object.userData.batchTier === 'hidden') continue;
      // #4189: an item no finished set job has looked at yet (first load, a reload, anything added since) keeps the
      // version it has and is not judged: judged alone it would take a different version from the set it is
      // about to join, and a person would see the change when the job finishes. A failed job releases the hold.
      const held = isHeldForSets(object, entry.lodSetsFailed);
      const set = object.userData.lodSetId ? sets.get(object.userData.lodSetId) : undefined;
      const px = set ? set.px : lodApparentPx(entry, object);
      object.userData.lodPx = px;
      // #3443: beside the avatar is always the real model, outside the budget too.
      const ownDistanceM = horizontalDistanceM(
        entry.group.position.x + object.position.x, entry.group.position.y + object.position.y,
        shopAvatarPosition.x, shopAvatarPosition.y,
      );
      // #5251: height counts (someone flying far above a thing is not beside it); the budget still ranks by ground distance.
      const nearAvatar = set ? set.near : isNearFullDetail(
        distanceFromAvatarM(ownDistanceM, entry.group.position.z + object.position.z - shopAvatarPosition.z), object.userData.lodNear === true,
      );
      if (!set) object.userData.lodNear = nearAvatar;
      // A set's current tier is its first member's, so the hysteresis band
      // applies to the set as a whole rather than to each member's own state;
      // every member of a set carries the set's size, so the budget drops or
      // keeps the set together.
      const currentTier = set ? (set.shownMember ?? set.members[0]).userData.lodTier : object.userData.lodTier;
      lodItemsScratch.push({
        px,
        protected: nearAvatar,
        wanted: held ? (currentTier ?? TIER_FULL) : nearAvatar ? TIER_FULL : (set ? nextSetTier(currentTier, px, set.farPictured) : nextTier(currentTier, px)),
        tris: fullTrianglesOf(object), // #3920: the triangle budget counts protected items too
        midTris: midTrianglesOf(object), // #5251: the middle version's real cost, where it is known
        dist: ownDistanceM,
        current: object.userData.lodApplied,
        held,
        group: set, // #5738: a set not beside the avatar keeps or leaves the middle version whole
        farPictured: set ? set.farPictured === true : false, // #5985: the soft budget takes only what has a pictured far version
      });
      lodObjectsScratch.push({ entry, object });
    }
  }
}

// The second part: the budgets over every record. Answers the version each record is to have.
function lodBudgets() {
  const reasons = tierReadoutOn ? [] : null;
  const tiers = budgetedTiers(lodItemsScratch, undefined, undefined, fullTriangleCap, reasons, midTriangleCap, midSoftBudget);
  // #4189: a held item (no finished set job has looked at it) keeps its version, whatever the budget says.
  for (let i = 0; i < lodItemsScratch.length; i++) {
    if (lodItemsScratch[i].held) tiers[i] = lodObjectsScratch[i].object.userData.lodTier ?? TIER_FULL;
  }
  if (reasons) lastTierReadout = { items: lodObjectsScratch.map(({ object }, i) => ({ object, px: lodItemsScratch[i].px, near: lodItemsScratch[i].protected, wanted: lodItemsScratch[i].wanted, farPictured: lodItemsScratch[i].group?.farPictured === true, tier: tiers[i], reason: reasons[i] })) };
  return tiers;
}
// The third part: the changes the budgets decided, largest first, inside their own slice.
function applyLodChanges(tiers) {
  // First note every item's wanted version (and ask for the reduced versions of
  // any that will need them); the ones due to change are collected to be applied
  // largest first.
  lodFlipScratch.length = 0;
  for (let i = 0; i < lodObjectsScratch.length; i++) {
    const { entry, object } = lodObjectsScratch[i];
    const tier = tiers[i];
    object.userData.lodTier = tier;
    if (tier !== TIER_FULL && lodTiersStateOf(object) === undefined) {
      if (object.userData.batch) requestBatchTiers(entry, object.userData.batch);
      else requestInstanceTiers(entry, object);
    }
    if (lodTiersStateOf(object) !== 'ready') continue;
    if (tier === object.userData.lodApplied) {
      // #4113: a placement that wanted a change and then wants what it has is no longer waiting for it.
      if (object.userData.batchWaitSince !== undefined) batchCrossfades.clearWait(object);
      continue;
    }
    // #4113: the order below (nearest upgrade first, farthest downgrade first, see largestFirst). A batched placement lands on the version its batch resolves the wanted one to.
    lodItemsScratch[i].upgrade = isTierUpgrade(object.userData.lodApplied, object.userData.batch ? resolveBatchTier(object.userData.batch, tier) : tier);
    // #4113: a version already well past its size does not wait for a fade; #5251: and is served before those that can.
    lodItemsScratch[i].overdue = !!object.userData.batch && versionOverdue(object.userData.lodApplied, tier, lodItemsScratch[i].px, !!object.userData.lodSetId, lodItemsScratch[i].group?.farPictured === true);
    lodFlipScratch.push(i);
  }
  // #3396: flipping hundreds of items in one tick is a batch like any other, so
  // it stops when its slice of the frame is spent; the items not reached keep
  // their state and flip on the next tick. #3494: the biggest on screen go first,
  // so they are the ones that get a cross-fade (few can run at once) and the
  // ones served before the slice runs out.
  const flipStartMs = performance.now();
  // #5904: fades that have run their time end now, so the room they held is there for what this tick admits.
  if (lodFlipScratch.length) batchCrossfades.update();
  for (const i of largestFirst(lodFlipScratch, lodItemsScratch)) {
    const object = lodObjectsScratch[i].object;
    const tier = tiers[i];
    const appliedBefore = object.userData.lodApplied;
    object.userData.lodApplied = tier;
    // #3403: a batched placement changes version by moving between the batch's instanced sets.
    // #4062: the ones that change dissolve from the old version to the new (a few at a time).
    // #4113: no exception for what is beside the avatar any more: that was the one change a person saw most (the owner's
    // wall went from flat to full in one frame at 10 m). A placement the fade caps cannot take yet WAITS (it keeps its
    // old version and is tried again next tick, biggest first, for a few seconds) instead of swapping in one frame: an
    // 829-brick wall used to have about nine in ten of its bricks swap at once, a hard-edged wedge across the wall.
    if (object.userData.batch) {
      // #4113: unless the version it has is already well past its size (versionOverdue), then no wait: it fades if a fade
      // has room and otherwise changes at once.
      if (batchCrossfades.move(object.userData.batch, object, tier, { canWait: !lodItemsScratch[i].overdue }) === BATCH_WAITING) {
        object.userData.lodApplied = appliedBefore;
        // A waiting placement is a comparison when nothing has changed, but a pass over thousands of them still
        // spends the slice like any other flip, so the ones behind them are reached on a later tick.
        if (performance.now() - flipStartMs > SHOP_LOD_FLIP_BUDGET_MS) return;
        continue;
      }
    } else setInstanceLodState(object, tier, tierCrossfades);
    window.__shopLodFlipCount = (window.__shopLodFlipCount ?? 0) + 1; // #3443: e2e counts tier changes
    if (performance.now() - flipStartMs > SHOP_LOD_FLIP_BUDGET_MS) return;
  }
}
// #3494: the incoming version of a changing item dissolves in over the outgoing one.
const tierCrossfades = createTierCrossfades({ durationMs: TIER_CROSSFADE_MS * fadeStretch() });
// #4062: the same for batched placements (src/shop/batchCrossfade.js).
// The arrival dissolve (#3407) and a cross-fade both swap the materials under a batch's root: no
// cross-fade starts for a batch while its landlet's arrival is running.
// #5904: the batch fades count time by the frame, not by the clock at the moment a placement happens to be moved, and the
// tick that asks for changes first lets the fades that have run their time end (updateInstanceLodTiers). A fade lasts as
// long as a tick is apart (0.4 s), and the tick used to run before the fades' own update in the frame, reading a clock a
// few milliseconds on: so the tick after a fade started always found it still counted as running, its triangles still
// held against the ceiling, and admitted nothing. A wall whose changes fill the ceiling took two ticks a group where one
// would do (frame records of e2e/shop-wall-walk-continuous: 132 to the full version, a tick of nothing, 132 more, a tick
// of nothing, then the 535 that want the middle version, which by then were sometimes far enough past their size that
// they could not wait and changed in one frame, all 532 of them, in 3 runs of 20).
// It is null outside a frame (the frame clears it when it ends), where the real clock is read: the last frame's
// time is stale there by however long that frame took.
let shopFrameNowMs = null;
export function setShopFrameNow(nowMs) { shopFrameNowMs = nowMs; }
const batchCrossfades = createBatchCrossfades({
  durationMs: BATCH_CROSSFADE_MS * fadeStretch(),
  clock: () => shopFrameNowMs ?? performance.now(),
  isArriving: (batch) => !!batch.arrivalRun && !batch.arrivalRun.settled(),
});
// A batch about to be unloaded settles its fades first.
export function finishBatchCrossfades(batch) {
  batchCrossfades.finishBatch(batch);
}
// e2e-only (main.js's draw stats): settle every running fade, so a frame counts the sets the books
// say and not the two versions both drawn for the length of a dissolve.
export function settleAllBatchCrossfades() {
  batchCrossfades.finishAll();
}
// e2e: how many batch fades are running, and how many are in all (a fade started).
export function batchCrossfadeStats() {
  return {
    inFlight: batchCrossfades.inFlightCount, started: batchCrossfades.startedCount,
    transientMeshes: batchCrossfades.transientMeshCount, triangles: batchCrossfades.trianglesInFlight,
    hardSwaps: batchCrossfades.hardSwapCount,
    hardSwapReasons: batchCrossfades.hardSwapReasons, // #4113: why they happened (e2e diagnostics)
    capRefusals: batchCrossfades.capRefusals, // #5845: which cap refused (triangles, cohorts, start)
  };
}
// #4113 (e2e): how many drawn batched placements show a worse version than some placement farther from the avatar.
export function batchOrderViolations() {
  const bricks = [];
  const rankOf = { far: 0, mid: 1, full: 2 };
  for (const entry of shopLandlets.values()) {
    for (const batch of entry.batches) {
      for (const handle of batch.handles) {
        const rank = rankOf[handle.userData.batchTier];
        if (rank === undefined) continue;
        bricks.push({
          rank,
          d: horizontalDistanceM(
            entry.group.position.x + handle.position.x, entry.group.position.y + handle.position.y,
            shopAvatarPosition.x, shopAvatarPosition.y,
          ),
        });
      }
    }
  }
  return orderViolations(bricks);
}
// #5845 (e2e and the live look): how large on screen the batched placements drawn in each version are, in view and in all
// (tierSizeSummary in lodTier.js). A budget can leave a brick on the far version at a size it would not choose, and this is the
// figure that says how large.
const scratchTierSizePoint = new THREE.Vector3();
export function batchTierSizes() {
  const rows = [];
  camera.updateMatrixWorld();
  for (const entry of shopLandlets.values()) {
    for (const batch of entry.batches) {
      for (const handle of batch.handles) {
        const tier = handle.userData.batchTier;
        if (tier !== 'far' && tier !== 'mid' && tier !== 'full') continue;
        scratchTierSizePoint.set(
          entry.group.position.x + handle.position.x, entry.group.position.y + handle.position.y, entry.group.position.z + handle.position.z,
        ).project(camera);
        const inView = Math.abs(scratchTierSizePoint.x) <= 1 && Math.abs(scratchTierSizePoint.y) <= 1 && scratchTierSizePoint.z > -1 && scratchTierSizePoint.z < 1;
        rows.push({ tier, px: lodApparentPx(entry, handle), inView });
      }
    }
  }
  return tierSizeSummary(rows);
}
const SHOP_LOD_FLIP_BUDGET_MS = 4; // #3396: the part of a frame one tick's tier flips may use

// True if the given world point falls inside this landlet's own footprint
// — the same shape shapeForLandlet draws for its Shop-mode ground mesh
// (a real polygon where one's stored, else the same default square used
// for a plain areaM2). record.polygon (when present) is landlet-local,
// like a placed instance's own position, so the point is translated into
// that local space first.
function landletContainsPoint(record, worldX, worldY) {
  const localX = worldX - record.center.x;
  const localY = worldY - record.center.y;
  if (record.polygon && record.polygon.length >= 3) return pointInPolygonXY(localX, localY, record.polygon);
  const half = Math.sqrt(record.areaM2) / 2;
  return Math.abs(localX) <= half && Math.abs(localY) <= half;
}

// True if (worldX, worldY) falls inside any currently-known water landlet
// -- shopLandlets is already fully populated by the time enterShopMode
// picks a spawn location (built from the same allLandlets fetch, earlier
// in that same function), so this can check synchronously.
function isShopLocationOnWater(worldX, worldY) {
  for (const entry of shopLandlets.values()) {
    if (entry.record.landType === 'water' && landletContainsPoint(entry.record, worldX, worldY)) return true;
  }
  return false;
}

// #1630: the spawn-orbit's location used to be a uniform Math.random()
// pick over the whole world circle, with no check against landing on a
// water landlet. Rerolls (bounded by SHOP_SPAWN_LOCATION_MAX_ATTEMPTS) a
// candidate radius/angle until it lands outside every water landlet's
// footprint -- same radius/angle-to-world-position formula
// updateShopSpawnRotation itself uses for the orbit.
//
// #1816: the radius draw itself must be sqrt-corrected (sampleUniformDiskRadiusM),
// not sampled directly from Math.random() -- see that function's own header
// for why a direct draw statistically biases spawns toward the center.
// #3597 piece 3 (AGENTS.md, "The fleet has a lándlet of its own in the live world and may use it
// freely; it is never used to steer people"): A new Shop spawn is a uniform draw over the whole world disk (no landlet is chosen or weighted). Never add a branch that favours the
// fleet's lot here; scripts/fleet-lot-never-steers.test.mjs pins it.
export function pickShopSpawnLocation() {
  let radiusM = 0;
  let yaw = 0;
  for (let attempt = 0; attempt < SHOP_SPAWN_LOCATION_MAX_ATTEMPTS; attempt++) {
    radiusM = sampleUniformDiskRadiusM(shopMaxRadiusM(), Math.random());
    yaw = Math.random() * Math.PI * 2;
    const worldX = radiusM * Math.sin(yaw);
    const worldY = -radiusM * Math.cos(yaw);
    if (!isShopLocationOnWater(worldX, worldY)) break;
  }
  return { radiusM, yaw };
}

// Which claimed landlet (if any) the shopper is currently standing on, and
// who built it — otherwise the world gives a shopper no way to tell whose
// land they're on at all. shopBuilderLabels is populated once at Shop-mode
// bootstrap (see enterShopMode) and patched in place whenever a rename
// succeeds through the Builder Identity field (#741) — no live-refresh
// subscription for anyone else's rename, just the common case of your own.
export function updateShopLandletInfo() {
  let found = null;
  for (const entry of shopLandlets.values()) {
    if (entry.record.status !== 'claimed') continue;
    if (landletContainsPoint(entry.record, shopAvatarPosition.x, shopAvatarPosition.y)) {
      found = entry;
      break;
    }
  }
  if (found === shopCurrentLandletEntry) return;
  shopCurrentLandletEntry = found;
  if (!found) {
    hideBudPlace();
    return;
  }
  const ownerLabel = shopBuilderLabels.get(found.record.ownerBuilderId) || 'an unknown builder';
  // #3770: named at the top of the open menu, in the brand's lettering, with the builder under it.
  showBudPlace({ name: found.record.name, builder: ownerLabel, wordmarkStyle: found.record.wordmarkStyle, wordmarkColors: found.record.wordmarkColors });
}

// #5500: where the shopper is present, for the report and the poll alike: the lándlet they stand on (of any status, so greenbelt and
// unclaimed ground count) or, off every lándlet, a coarse cell of the ground. null only until the lándlets have loaded, so a first
// report never names a cell that a lándlet is about to replace. Everyone in the same area sees and chats with everyone in it.
function shopPresenceAreaId() {
  if (shopLandlets.size === 0) return null;
  const { x, y } = shopAvatarPosition;
  let containing = shopCurrentLandletEntry?.record ?? null;
  if (!containing) {
    for (const entry of shopLandlets.values()) {
      if (landletContainsPoint(entry.record, x, y)) { containing = entry.record; break; }
    }
  }
  return presenceAreaId(containing, x, y);
}

// #2853 (leaf of #2373, Option C real terrain): the real per-landlet
// elevationM offset (#2850/#2851) that flightMovement.js's own altitude
// math needs to add wherever it used to assume ground is flat at 0 --
// same unconditional full-scan-over-shopLandlets shape updateShopLandletInfo
// above already uses for its own landletContainsPoint lookup, but without
// that one's `status === 'claimed'` filter: elevationM applies to every
// landlet regardless of claim status, same as group.position.z's own
// unconditional application in enterShopMode (src/shop/mode.js).
export function shopTerrainHeightAtM(worldX, worldY) {
  for (const entry of shopLandlets.values()) {
    if (landletContainsPoint(entry.record, worldX, worldY)) return entry.record.elevationM ?? 0;
  }
  return 0;
}

// #2996: enterShopMode (mode.js) fetches every landlet's own record
// exactly once, at Shop-mode bootstrap — status/ownerBuilderId/polygon/
// areaM2/elevationM/name never change again for the rest of the session,
// even though claims, auctions, and admin reassignment are real, frequent
// mutations on the very same landlets this snapshot came from. The one
// existing per-landlet refresh (loadShopLandletInstances' own
// activeVersionId re-fetch, #1282) deliberately left everything else
// stale — see that fix's own comment. This re-syncs the rest, on its own
// much slower interval since (unlike that one, scoped to a single landlet
// already being loaded) it means a real network round-trip over every
// landlet in the world.
const SHOP_RECORD_REFRESH_INTERVAL_MS = 20000;
let shopLastRecordRefreshAt = 0;
let shopRecordRefreshInFlight = false; // guards against overlapping fetches if one runs long

export function refreshShopLandletRecordsIfNeeded(now) {
  if (now - shopLastRecordRefreshAt < SHOP_RECORD_REFRESH_INTERVAL_MS) return;
  shopLastRecordRefreshAt = now;
  refreshShopLandletRecordsNow();
}

// Split out of refreshShopLandletRecordsIfNeeded above so a test can force
// this to run right now regardless of SHOP_RECORD_REFRESH_INTERVAL_MS —
// window.__testForceShopLandletRecordRefresh (main.js) calls this directly.
// Returns the in-flight promise so a test can await it rather than polling
// for completion.
export function refreshShopLandletRecordsNow() {
  if (shopRecordRefreshInFlight) return Promise.resolve();
  shopRecordRefreshInFlight = true;
  return fetchAllLandlets()
    .then((freshRecords) => {
      let currentEntryChanged = false;
      for (const freshRecord of freshRecords) {
        const entry = shopLandlets.get(freshRecord.landletId);
        // A landlet shopLandlets doesn't already know about is outside this
        // session's own world-radius cull (enterShopMode's own
        // distanceFromOrigin check) or materialized after bootstrap --
        // backfilling either is outside this issue's own scope; this only
        // keeps already-visible landlets' own fields current.
        if (!entry) continue;
        const oldRecord = entry.record;
        // #1995/#2378: leaving a status this entry had something loaded
        // for needs an explicit unload here — updateShopProximity only
        // ever *loads* based on whatever entry.record.status reads on its
        // next tick (so just swapping entry.record below already makes a
        // fresh load pick up a new 'claimed'/'greenbelt' status on its
        // own), but its branch for the status being *left* never runs
        // again once that swap happens, so nothing else would ever tear
        // down what it already loaded.
        if (oldRecord.status !== freshRecord.status) {
          if (oldRecord.status === 'claimed' && entry.loaded) unloadShopLandletInstances(entry);
          else if (oldRecord.status === 'greenbelt' && entry.orbsLoaded) unloadCreditOrbsForLandlet(entry);
        } else if (
          // #3004: an admin reassign-owner (POST .../reassign-owner) leaves
          // `status` at 'claimed' on both sides of the change -- only
          // ownerBuilderId moves -- but still wipes the previous owner's
          // placed_instances/landlet_versions/landlet_levels server-side
          // (land.js's own #1280 cleanup batch). Without this branch,
          // entry.loaded never resets, so updateShopProximity (which only
          // reloads on a false -> true transition) never notices and a
          // shopper who already loaded this landlet keeps seeing the old
          // owner's now-deleted content indefinitely.
          oldRecord.status === 'claimed' && entry.loaded
          && oldRecord.ownerBuilderId !== freshRecord.ownerBuilderId
        ) {
          unloadShopLandletInstances(entry);
        }
        // #3005: status alone doesn't catch a suspension -- a suspended
        // builder's landlet stays 'claimed' on both sides of the change,
        // only ownerSuspended flips. #2993 already hides this landlet's
        // instances from GET /instances for everyone but the owner once
        // suspended, but a shopper who already had it loaded keeps
        // rendering the stale content until something tears it down.
        // Unloading on either direction of the flip is enough: going
        // suspended clears the now-hidden content, and going unsuspended
        // resets entry.loaded to false so the next proximity tick reloads
        // it (auto-restored server-side per #2986) the same way any other
        // false -> true load already works.
        if (oldRecord.ownerSuspended !== freshRecord.ownerSuspended && entry.loaded) {
          unloadShopLandletInstances(entry);
        }
        // The ground mesh's color/texture (plotColorKeyForLandlet) and
        // shape (shapeForLandlet, keyed off polygon/areaM2) are baked into
        // geometry/materials at construction time — nothing rebuilds them
        // on their own the way entry.record's plain fields just get
        // overwritten below. Only pay for a rebuild when one of their
        // actual inputs changed.
        if (
          plotColorKeyForLandlet(oldRecord) !== plotColorKeyForLandlet(freshRecord)
          || oldRecord.biome !== freshRecord.biome
          || oldRecord.areaM2 !== freshRecord.areaM2
          || JSON.stringify(oldRecord.polygon) !== JSON.stringify(freshRecord.polygon)
        ) {
          entry.group.remove(entry.groundMesh);
          disposeObject3D(entry.groundMesh);
          entry.groundMesh = buildShopGroundMesh(freshRecord);
          entry.group.add(entry.groundMesh);
        }
        // #2871: group.position already carries the real elevationM lift
        // (and the landlet's own center) so every placed instance/orb
        // riding on it moves too — updating it here is enough to pick up
        // an elevationM or center edit (both reachable via #2967's PUT/
        // PATCH endpoint) with no extra per-child work.
        entry.group.position.set(freshRecord.center.x, freshRecord.center.y, freshRecord.elevationM ?? 0);
        entry.record = freshRecord;
        // #4391: the builder switched which version is live while this shopper has the lándlet loaded: what is
        // drawn follows it, in the same breath as the other fields above (the first line of a load already reads
        // the live version, so a lándlet that is not loaded needs nothing).
        if (entry.loaded && entry.shownVersionId !== undefined && (freshRecord.activeVersionId ?? null) !== entry.shownVersionId) {
          applyShopVersionChange(entry).catch((error) => console.warn("version change failed", error));
        }
        if (entry === shopCurrentLandletEntry) currentEntryChanged = true;
      }
      // updateShopLandletInfo only re-renders on an actual landlet
      // *transition* (found === shopCurrentLandletEntry short-circuits
      // otherwise) — so if the shopper's own current landlet is the one
      // whose record just changed in place (e.g. its ownerBuilderId after
      // an auction win), force a recompute the same way enterShopMode's
      // own bootstrap already does for the equivalent "labels just became
      // current" case, rather than leaving the "built by" label showing
      // stale data for the rest of the session.
      // #3647: recompute in the same breath. Resetting alone left
      // shopCurrentLandletEntry null until the next proximity tick (a few
      // frames later), and a presence report or poll landing in that gap read
      // "standing on no lándlet": the report put the shopper's own row on no
      // lándlet (so their own nearby-avatars GET answered nobody and they
      // vanished for everyone else) and the poll despawned every other
      // avatar. It happened on every 20 s refresh while standing on a lándlet.
      if (currentEntryChanged) {
        resetShopCurrentLandletEntry();
        updateShopLandletInfo();
      }
    })
    .catch(() => {}) // best-effort, same as every other background refresh in this file
    .finally(() => {
      shopRecordRefreshInFlight = false;
    });
}

// Same "logged in AND actually verified" check assertVerified enforces
// server-side (worker/index.js: age_attested_at set, trust_tier !== 'none')
// — mirrors the existing ageAttested/trustTier idiom requireCurrentUser's
// own caller (ensureBuilderIdentity) already uses client-side.
// #1771: set true as the delete-account submit handler's first line, before
// its own await -- the account is deleted server-side well before that
// await resolves client-side (a real network round-trip, many render-loop
// ticks), and currentAuthUser itself isn't nulled until after it resolves.
// Without this, a presence report/poll tick firing in that window still
// passes this guard and 401s against a session that's already gone.
let accountSessionEnding = false;

// #2554 (sub-issue of #2626's own extraction): src/account/auth.js's own
// delete-account flow needs to set this flag before deleteAccount()'s own
// await resolves (see the comment at its declaration above) -- imports
// this directly from here now, not via main.js.
export function setAccountSessionEnding(value) {
  accountSessionEnding = value;
}

// #3498: read by the Shop avatar mount, which makes two authenticated fetches
// one after the other and must not send the second once a logout has begun.
export function isAccountSessionEnding() {
  return accountSessionEnding;
}

function hasVerifiedSession() {
  return !!currentAuthUser && currentAuthUser.ageAttested && currentAuthUser.trustTier !== 'none' && !accountSessionEnding;
}

// #1100: the client-side half of #1098's own throttling split — the POST
// endpoint stays safe to call often, so this is what actually keeps calls
// infrequent: a minimum interval AND a minimum movement/turn delta, same
// "both gates, not either" shape #1098's own issue body asked for. Never
// awaited by its caller (updateShopMovement) — a slow or failed report
// should never stall the render loop; errors are swallowed the same way
// updateShopLandletInfo's own best-effort neighbors in this file are.
export function reportOwnPresenceIfNeeded(now) {
  // Shop mode itself never requires a real account, let alone a verified
  // one (anonymous browsing is the whole point — only Build/Sell/
  // purchasing gate on either) — calling an authenticated endpoint for a
  // not-logged-in or not-yet-verified shopper would just fail every single
  // time (401 logged out, 403 unverified per the backend's own
  // assertVerified), logging a browser-level "Failed to load resource"
  // console error that the catch below can't suppress — a `fetch()` call
  // doesn't reject on a non-2xx response (only on a real network failure),
  // and Chromium logs that console line itself, independent of anything
  // the JS layer does with the response afterward. Confirmed via
  // e2e/auth.test.mjs's own logout-reloads-into-Shop step, and separately
  // its freshly-signed-up-but-unverified second account, which both leave
  // the page in exactly one of these two states.
  if (!hasVerifiedSession()) return;
  const sinceLastReport = now - shopLastPresenceReportAt;
  if (sinceLastReport < SHOP_PRESENCE_REPORT_INTERVAL_MS) return;
  const { x, y, z } = shopAvatarPosition;
  const heading = shopAvatarFacing;
  const landletId = shopPresenceAreaId(); // #5500: any lándlet or, off them all, a cell; null only before the lándlets load
  // #2043: docs/SPEC.md's "Flying avatars are invisible to other users" --
  // airborne covers takeoff/flying/landing, same boolean updateShopMovement
  // already derives from this state for its own speed-multiplier logic.
  const flying = shopFlightState !== 'grounded';
  const moved = !shopLastReportedPosition || Math.hypot(
    x - shopLastReportedPosition.x, y - shopLastReportedPosition.y, z - shopLastReportedPosition.z,
  ) >= SHOP_PRESENCE_MOVE_THRESHOLD_M;
  const turned = shopLastReportedHeading === null
    || Math.abs(shortestAngleDelta(shopLastReportedHeading, heading)) >= SHOP_PRESENCE_HEADING_THRESHOLD_RAD;
  const flyingChanged = shopLastReportedFlying === undefined || flying !== shopLastReportedFlying;
  // #4390: a person standing still sends nothing else, so stepping away (or coming back) is itself a reason to report.
  const afk = isShopAvatarAfk();
  const afkChanged = shopLastReportedAfk === undefined || afk !== shopLastReportedAfk;
  // #4390: a product card held open for a few seconds; a change of it is itself a reason to report.
  const engaged = isEngagedOnProductCard(now);
  const engagedChanged = shopLastReportedEngaged === undefined || engaged !== shopLastReportedEngaged;
  // shopLandlets is only populated once enterShopMode's own fetchAllLandlets
  // resolves, which races against this function's very first eligible
  // tick -- a player standing perfectly still (the common case right after
  // spawning, before taking a first step) could otherwise have its first-
  // ever report go out with landletId still null (shopCurrentLandletEntry
  // not resolved yet) and then never get corrected, since moved/turned both
  // stay false forever with no further movement. shopLastReportedLandletId
  // starts undefined (distinct from the real, legitimate null of "not on
  // any landlet") specifically so this always fires at least once more
  // once the real landlet resolves, even with zero movement in between.
  const landletChanged = shopLastReportedLandletId === undefined || landletId !== shopLastReportedLandletId;
  const heartbeatDue = sinceLastReport >= SHOP_PRESENCE_HEARTBEAT_INTERVAL_MS;
  // #5659: a flying avatar is shown to nobody (GET /api/presence withholds it), so where it is and how it faces are not news while
  // it flies: the heartbeat keeps its row fresh and its last place within three seconds, and landing, a new area or a change of
  // state still report at once. A person in the spawn orbit was measured at 36 reports a minute, each a Worker request and two rows
  // written, against 100,000 of each a day for everyone.
  const movedInView = !flying && (moved || turned);
  if (!movedInView && !landletChanged && !flyingChanged && !afkChanged && !engagedChanged && !heartbeatDue) return;
  shopLastPresenceReportAt = now;
  shopLastReportedPosition = { x, y, z };
  shopLastReportedHeading = heading;
  shopLastReportedLandletId = landletId;
  shopLastReportedFlying = flying;
  shopLastReportedAfk = afk;
  shopLastReportedEngaged = engaged;
  // #5676: alone, the report asks who is near too, and the poll below is not sent (its clock is moved on here; the report runs
  // first in a frame). The answer goes through the same code as a poll's, under the same order guard.
  if (reportAsksWhoIsNear({ quietArea: shopPresenceQuietArea, flightState: shopFlightState, areaId: landletId })) {
    shopLastPresencePollAt = now;
    const askToken = ++presencePollToken;
    const askFar = farAskDue(shopLastFarAskAt, now);
    if (askFar) shopLastFarAskAt = now;
    reportPresenceAskingNearby({ x, y, z, heading, landletId, flying, afk, engaged, far: askFar })
      .then(({ avatars, far }) => {
        // The near answer first (#6024): someone who has just come into reach is named here and left out of `far` in the same
        // answer, and their far figure has to be handed over to their avatar before the far list is seen to have dropped them.
        if (avatars) applyNearbyAnswer(avatars, askToken, landletId, now);
        if (far) applyFarAnswer(far);
        if (avatars) return;
        // A server that does not know the question (an older Worker behind a newer page, after a rollback) answers without
        // a list: stop relying on the report and let the poll ask, or nobody who arrives would ever be seen.
        shopPresenceQuietArea = null;
      })
      .catch(() => {});
    return;
  }
  const askFar = farAskDue(shopLastFarAskAt, now);
  if (askFar) shopLastFarAskAt = now;
  reportPresence({ x, y, z, heading, landletId, flying, afk, engaged, far: askFar })
    .then((reported) => { if (reported?.far) applyFarAnswer(reported.far); })
    .catch(() => {});
}

// Shared by the report-throttle turn-check above and the other-avatars
// heading lerp below — the signed angular delta via the shortest direction,
// same idiom updateShopMovement's own facing-turn logic already uses.
function shortestAngleDelta(from, to) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

// #1100: the read side — other builders' last-reported positions in
// whichever landlet this shopper currently stands on. Nothing to scope the
// query by off a landlet (#1099's own GET requires one), so this despawns
// whoever was being tracked rather than keep showing stale others from
// wherever the shopper stood before. Never awaited by its caller
// (updateShopMovement) for the same reason as the report side above.
export async function pollNearbyPresenceIfNeeded(now) {
  // Same reasoning as reportOwnPresenceIfNeeded's own guard above — GET
  // /api/presence requires a verified session too, so skip it entirely
  // rather than failing every poll tick. An anonymous or not-yet-verified
  // shopper simply doesn't see other avatars; the moment they do log in
  // and verify, this starts working on the very next tick with no extra
  // wiring.
  if (!hasVerifiedSession()) {
    despawnOtherShopAvatars();
    return;
  }
  // #5659 follow-up: never slowly while landing. Where the avatar comes down is chosen from who is standing there (#2044), on the
  // tick it lands, two seconds after the landing starts; a person alone and polling every three seconds could land on someone who
  // arrived a moment before. So a landing is polled at the usual rate from its first frame, whatever the last answer said.
  if (now - shopLastPresencePollAt < presencePollIntervalMs({ quietArea: shopPresenceQuietArea, flightState: shopFlightState })) return;
  shopLastPresencePollAt = now;
  const landletId = shopPresenceAreaId(); // #5500: the same area the report names, so a person sees whoever is in it
  if (!landletId) {
    shopPresenceQuietArea = null;
    despawnOtherShopAvatars();
    return;
  }
  // #1911: called unawaited every frame, with no AbortController -- a
  // slower, earlier-issued fetch landing after a faster, newer one would
  // otherwise overwrite shopOtherAvatars with stale positions/headings and
  // wrongly despawn avatars only missing from the stale response. Same
  // monotonic-load-token guard every other async render/poll path in this
  // file already uses (friendsLoadToken, dmLoadToken, etc.).
  const myPresencePollToken = ++presencePollToken;
  let avatars;
  try {
    avatars = await fetchNearbyPresence();
  } catch {
    return; // best-effort -- try again next poll tick, same as a dropped report
  }
  applyNearbyAnswer(avatars, myPresencePollToken, landletId, now);
}

// What an answer to "who is near" does to the scene, whether it came from the poll above or from a report that asked (#5676).
// `token` is the order the question was asked in; `landletId` the area it was asked about.
function applyNearbyAnswer(avatars, token, landletId, now) {
  // #3349: drop only a response OLDER than one already applied. The old test
  // (`!== presencePollToken`) dropped every response while a newer poll had
  // merely been *issued*, so whenever GET latency exceeded the 1 s poll
  // interval each response was discarded as stale and nothing was ever
  // applied (a livelock; seen as the flaky background-tab despawn e2e).
  if (token < presenceAppliedToken) return;
  presenceAppliedToken = token;
  const seenBuilderIds = new Set();
  for (const avatar of avatars) {
    seenBuilderIds.add(avatar.builderId);
    let entry = shopOtherAvatars.get(avatar.builderId);
    const isNewEntry = !entry;
    if (!entry) {
      // #2045: entry.group is a stable outer transform (position/heading are
      // lerped on it, and flightMovement/voiceChat read it); the visible body
      // lives inside it as entry.body so it can be swapped for the builder's
      // equipped custom model without disturbing anything holding the entry.
      // Always starts as the default procedural body -- a custom model only
      // replaces it once it has loaded (reconcileOtherAvatarBodies). The presence
      // row carries only root position/heading, so limb pose and clips are
      // driven client-side from the movement observed between polls (#3230,
      // #3777: see stepOtherAvatarMotion).
      const group = new THREE.Group();
      // #4067: someone who wears a model is never drawn as the default body while it loads ("never
      // replaced by a stand-in", "things arrive through fog"): nothing stands there but soft fog until
      // their own body is ready. The default body is drawn only for someone who wears it, or when the
      // model cannot be had (failed, or over the distinct-models cap): reconcileOtherAvatarBodies ends the fog
      // and puts the default body in (#4107: it used to skip someone who asked for null from the start).
      const waitsForModel = !avatar.assistant && !!normalizeEquippedAvatar(avatar.equippedAvatar)
        && !isTemporarilyFailed(otherAvatarModelFailedAt, normalizeEquippedAvatar(avatar.equippedAvatar).templateId, now);
      const defaultAvatar = waitsForModel ? null : createShopAvatar();
      const body = defaultAvatar ? defaultAvatar.group : new THREE.Group();
      group.add(body);
      group.position.set(avatar.x, avatar.y, avatar.z);
      scene.add(group);
      entry = {
        group,
        body,
        afk: false,
        engaged: false, // #4390
        // #4067: the fog that stands in for a body still loading; null once it is in place.
        modelWait: waitsForModel
          ? beginOtherAvatarWait({ createFog: createArrivalFog, parent: scene, getPosition: () => group.position, nowMs: performance.now(), reducedMotion: otherAvatarReducedMotion() })
          : null,
        bodySwapFog: null, // #4109: the fog hiding a change of avatar, while there is one
        // #3777: the built-in walk this body wears (see otherAvatarMotion.js);
        // replaced whenever the visible body is, by installOtherAvatarBody.
        idleSeedKey: avatar.builderId, // #4509: keeps two people's away fidgets from running in step
        motion: defaultOtherAvatarMotion(defaultAvatar, avatar.builderId),
        bodyTemplateId: null, // the template the visible body was built from; null = default body
        bodyRequestedTemplateId: null, // latest template asked for (incl. one still loading)
        bodySwapToken: 0,
        // #3230: per-avatar clip playback. mixer/actions are null until the
        // custom body's clips have loaded (and stay null for the default body or
        // a model with no idle/walk clip); clipsFor remembers which (body,
        // applied animation) pair they were built for so a poll only rebuilds
        // them when one of those changes.
        mixer: null,
        actions: null,
        animState: null,
        animationSource: null,
        clipsFor: null,
        lastFrameAt: null,
        fromX: avatar.x, fromY: avatar.y, fromZ: avatar.z, fromHeading: avatar.heading ?? 0,
        lerpDurationMs: SHOP_PRESENCE_POLL_INTERVAL_MS, // nothing to compare against yet; from === to anyway
      };
      shopOtherAvatars.set(avatar.builderId, entry);
    } else {
      entry.fromX = entry.toX;
      entry.fromY = entry.toY;
      entry.fromZ = entry.toZ;
      entry.fromHeading = entry.toHeading;
      // #2864: this snapshot's own real arrival gap, not a fixed
      // assumption — an uneven/delayed poll cadence (network jitter, a
      // throttled/backgrounded tab, a skipped tick) would otherwise make
      // updateOtherShopAvatars clamp at t=1 and sit frozen until the next
      // snapshot finally lands, then visibly snap through the real
      // distance covered in too short a window.
      entry.lerpDurationMs = Math.max(1, now - entry.receivedAt);
    }
    entry.toX = avatar.x;
    entry.toY = avatar.y;
    entry.toZ = avatar.z;
    entry.toHeading = avatar.heading ?? entry.fromHeading;
    entry.afk = avatar.afk === true; // #4390
    entry.engaged = avatar.engaged === true; // #4390
    entry.receivedAt = now;
    entry.missedPolls = 0; // #2436: seen again -- clear any pending despawn countdown
    entry.equippedAvatar = normalizeEquippedAvatar(avatar.equippedAvatar); // #2045
    entry.equippedAnimation = normalizeEquippedAnimation(avatar.equippedAnimation); // #3230
    applyAssistantLook(entry, avatar.assistant); // #3445: a fleet account is drawn as a named assistant
    // #5782: the far ring's id for this person, and the handover from it. Their far figure, if one is drawn, gives way to the avatar:
    // on the spot when it stands close (`trade.together`), else by shrinking away where it is. Asked on every answer (a far list that
    // was already on its way can name them once more), but not while their own avatar is still loading: the figure stays until
    // there is a body to take its place.
    entry.farId = typeof avatar.farId === 'string' ? avatar.farId : null;
    const trade = entry.farId && farPeople && !entry.modelWait
      ? farPeople.handOver(entry.farId, { x: avatar.x, y: avatar.y, z: avatar.z }, performance.now())
      : null;
    // #3449: an assistant that comes on shift appears out of fog; one that was
    // on its way out and is back (a late heartbeat) simply stays.
    if (entry.transitionKind === 'depart') {
      entry.transition?.cancel();
      entry.transition = null;
      entry.transitionKind = null;
    } else if (isNewEntry && trade?.together) {
      // #6024: they were already in view, as a far figure a few metres from here. No fog, and no arriving somewhere else: the
      // avatar starts where the figure stands, walks with it to where the person is, and resolves in on the way, while the figure
      // stays whole until it is done. The frame clock, so the two walk in step.
      const startedAt = performance.now();
      entry.fromX = trade.x;
      entry.fromY = trade.y;
      entry.fromZ = trade.z;
      entry.receivedAt = startedAt;
      entry.lerpDurationMs = FAR_BLEND_MS;
      entry.group.position.set(trade.x, trade.y, trade.z);
      entry.drawnZ = trade.z; // #5754: the height it is drawn at starts where the figure stands
      startAssistantTransition(entry, 'arrive', startedAt, { handover: true });
    } else if (isNewEntry && (entry.assistantName || !entry.modelWait)) {
      // #4508: everyone arrives through fog, not only assistants ("things arrive in the world through fog",
      // "one event looks the same to everyone"). Someone wearing a model still loading already stands in the
      // fog of its wait (#4067), so no second fog is laid over it.
      startAssistantTransition(entry, 'arrive', performance.now()); // the frame clock, not the poll's `now`, which is stale by the fetch's latency
    }
    entry.userId = avatar.userId ?? null; // #3447: the account to ask when a shopper taps an assistant
  }
  // #2436: a single poll missing an avatar that's genuinely still nearby
  // (report/poll cadence phase gap, or the avatar's own report briefly
  // going stale) used to despawn it outright -- including on the exact
  // frame updateShopFlight's landing branch reads shopOtherAvatars to run
  // the #2044 collision-avoidance nudge, silently skipping it. Requiring
  // SHOP_OTHER_AVATAR_MISSED_POLLS_BEFORE_DESPAWN consecutive misses before
  // actually removing the avatar costs at most a couple of poll intervals
  // of a stale ghost avatar lingering -- far cheaper than a missed landing
  // nudge, which never gets a second chance once that frame has passed.
  let inNearRing = null; // #5782: built only when someone has stopped being named
  for (const [builderId, entry] of shopOtherAvatars) {
    if (seenBuilderIds.has(builderId)) continue;
    if (entry.transitionKind === 'depart') {
      // Already leaving; updateOtherShopAvatars removes it. A frame loop that is not running (a hidden tab)
      // cannot finish the fog, so one that has been leaving for longer than it takes goes at once.
      if (performance.now() - (entry.transitionStartedAtMs ?? 0) > OTHER_AVATAR_DEPART_STALL_MS) {
        releaseOtherAvatarEntry(entry);
        shopOtherAvatars.delete(builderId);
      }
      continue;
    }
    entry.missedPolls = (entry.missedPolls ?? 0) + 1;
    if (entry.missedPolls < SHOP_OTHER_AVATAR_MISSED_POLLS_BEFORE_DESPAWN) continue;
    // #3449, #4508: anyone whose report lapsed goes back into the fog, not out with a pop (an assistant
    // since #3449, everyone else since #4508). The frame loop removes them once the fog has cleared.
    // #5782, #6024: someone who walked out of reach is handed to the far ring: their figure stands there whole and the avatar
    // resolves away around it, without fog (they have not left the world, only come to be drawn another way).
    const walkedOut = handOverToFarRing(entry, inNearRing ??= nearRingTest(landletId));
    startAssistantTransition(entry, 'depart', performance.now(), { handover: walkedOut });
  }
  // #5500, #5659: nobody else here, and nobody still drawn (someone missed once is asked about again at the usual rate, so the
  // two-missed-polls rule and their leaving through fog keep their timing): read this area slowly until someone is in it.
  shopPresenceQuietArea = avatars.length === 0 && shopOtherAvatars.size === 0 ? landletId : null;
  reconcileOtherAvatarBodies(now);
  reconcileOtherAvatarAnimations(now); // #3230: also covers an animation equipped/changed with the body unchanged
  refreshOtherShopAvatarsDiagnostic();
}

// #2045: decides, once per poll, which nearby builders get their equipped
// custom model and which keep (or return to) the default body, then starts
// whichever swaps are needed. Never awaited and never throws -- fail open.
function reconcileOtherAvatarBodies(now) {
  const wanted = new Map();
  const shown = new Set();
  for (const [builderId, entry] of shopOtherAvatars) {
    wanted.set(builderId, entry.equippedAvatar ?? null);
    if (entry.bodyRequestedTemplateId) shown.add(entry.bodyRequestedTemplateId);
  }
  const allowed = chooseAllowedTemplateIds(wanted, shown, otherAvatarModelFailedAt, now);
  for (const [builderId, entry] of shopOtherAvatars) {
    const desired = desiredAvatarFor(entry.equippedAvatar ?? null, allowed);
    const desiredId = desired ? desired.templateId : null;
    // #4107: not just "is it the template already asked for": a wearer over the distinct-models cap asks
    // for null from the start and still has fog standing, which must become the default body.
    const action = otherAvatarBodyAction(desiredId, entry.bodyRequestedTemplateId, Boolean(entry.modelWait));
    if (action === 'keep') continue;
    entry.bodyRequestedTemplateId = desiredId;
    const myToken = ++entry.bodySwapToken;
    if (!desired) {
      const defaultAvatar = createShopAvatar();
      installOtherAvatarBody(entry, defaultAvatar.group, null, defaultAvatar);
      continue;
    }
    loadOtherAvatarCustomBody(desired.modelUrl, desired.orientation ?? null)
      .then((body) => {
        // Gone, or asked for something else while this was loading: the
        // result is stale. Only the instance's own cloned materials are freed
        // (disposeObject3D skips the geometry/textures shared with the
        // cached model, #1560).
        if (shopOtherAvatars.get(builderId) !== entry || entry.bodySwapToken !== myToken) {
          disposeObject3D(body);
          return;
        }
        installOtherAvatarBody(entry, body, desired.templateId);
        reconcileOtherAvatarAnimations(performance.now());
        refreshOtherShopAvatarsDiagnostic();
      })
      .catch((err) => {
        otherAvatarModelFailedAt.set(desired.templateId, performance.now());
        console.warn(`Failed to load another builder's avatar model (${desired.modelUrl}), showing the default body:`, err);
        if (shopOtherAvatars.get(builderId) === entry && entry.bodySwapToken === myToken) {
          entry.bodyRequestedTemplateId = null;
          // A previous custom model may still be showing (the builder switched
          // avatars and the new one failed): never leave the old one up as if
          // it were current.
          if (entry.bodyTemplateId !== null || entry.modelWait) {
            const defaultAvatar = createShopAvatar();
            installOtherAvatarBody(entry, defaultAvatar.group, null, defaultAvatar);
          }
          refreshOtherShopAvatarsDiagnostic();
        }
      });
  }
}

function installOtherAvatarBody(entry, body, templateId, defaultAvatar = null) {
  // #4109: someone changing what they wear is seen changing inside a puff of fog, not in one frame ("nothing
  // pops in"). Only when a body is already standing there to be replaced: an arrival still waiting for its
  // model (modelWait, #4067) has its own fog, and the first body of an entry goes straight in. A change
  // that lands while an earlier one is still in its fog finishes that one first (its commit runs at once).
  entry.bodySwapFog?.cancel();
  entry.bodySwapFog = null;
  const replacing = !entry.modelWait && entry.body && entry.body.children.length > 0;
  const place = () => {
    placeOtherAvatarBody(entry, body, templateId, defaultAvatar);
    reconcileOtherAvatarAnimations(performance.now());
    refreshOtherShopAvatarsDiagnostic();
  };
  if (!replacing) {
    placeOtherAvatarBody(entry, body, templateId, defaultAvatar);
    return;
  }
  const swap = beginAvatarSwapFog({
    createFog: createArrivalFog, parent: scene, getPosition: () => entry.group.position,
    commit: place, nowMs: performance.now(), reducedMotion: otherAvatarReducedMotion(),
  });
  entry.bodySwapFog = swap.released ? null : swap;
}

function placeOtherAvatarBody(entry, body, templateId, defaultAvatar = null) {
  // #4067: the real body is in place, so the fog thins away over it; a default body put in instead
  // (the model cannot be had) ends the wait at once.
  if (templateId !== null) entry.modelWait?.ready(performance.now());
  else {
    entry.modelWait?.cancel();
    entry.modelWait = null;
  }
  entry.group.remove(entry.body);
  disposeOtherAvatarClips(entry); // the mixer was bound to the body being removed
  disposeObject3D(entry.body);
  entry.group.add(body);
  entry.body = body;
  entry.bodyTemplateId = templateId;
  entry.motion = templateId === null ? defaultOtherAvatarMotion(defaultAvatar, entry.idleSeedKey) : customOtherAvatarMotion(body, entry.idleSeedKey);
}

// #3777: what another person's avatar does with its body on your screen,
// since presence carries only a position. A default body swings its limbs, the
// way your own does; a custom body with no clips of its own (the rigid case:
// it used to glide) wears the same small whole-body motion your own does. A
// custom body that does get clips plays those instead (see stepOtherAvatarMotion).
function defaultOtherAvatarMotion(defaultAvatar, seedKey) {
  if (!defaultAvatar) return null;
  // #4509: and the same standing fidget your own default body does once you step away.
  return { kind: 'limbs', limbs: defaultAvatar, state: createOtherLimbMotion(), idle: createOtherIdleMotion(idleSeedFor(seedKey)) };
}

function customOtherAvatarMotion(body, seedKey) {
  const target = body.children[0]; // the wrapper loadOtherAvatarCustomBody put the model in, centred at half its height
  if (!target) return null;
  const baseZ = target.position.z;
  // #4960: the engaged pose's blend (a card held open) eases on this, as for a default body; only its lean is used here.
  return { kind: 'rigid', target, baseZ, scaleM: baseZ * 2, state: createBuiltinMotion(), applied: false, idle: createOtherIdleMotion(idleSeedFor(seedKey)) };
}

// One frame of that motion for one avatar. Allocates nothing. `state` is the
// 'walk' or 'idle' updateOtherShopAvatars already worked out for this avatar.
function stepOtherAvatarMotion(entry, dt, state) {
  const motion = entry.motion;
  if (motion.kind === 'rigid' && entry.actions) {
    // Clips arrived after the rigid pose was applied: put the wrapper back
    // where the model's own animation expects it, once, and leave it to them.
    if (motion.applied) {
      motion.target.position.z = motion.baseZ;
      motion.target.rotation.x = 0;
      motion.target.rotation.y = 0;
      motion.applied = false;
    }
    return;
  }
  // Far away or hidden: keep the last pose rather than spend this frame's work
  // on something too small to read (#3396).
  if (!shouldAnimateOtherAvatar(shopAvatarPosition.x - entry.group.position.x, shopAvatarPosition.y - entry.group.position.y, entry.group.visible)) return;
  const walking = state === 'walk';
  if (motion.kind === 'limbs') {
    const limbs = stepOtherLimbMotion(motion.state, dt, walking);
    const avatar = motion.limbs;
    avatar.legPivotL.rotation.x = limbs.legL;
    avatar.legPivotR.rotation.x = limbs.legR;
    avatar.armPivotL.rotation.x = limbs.armL;
    avatar.armPivotR.rotation.x = limbs.armR;
    // #4509: a person who has stepped away shows it through the avatar (#4441: no label): the same
    // weight shift, arm sway and head glance your own default body does when idle. Skipped, with
    // nothing allocated, for everyone who is standing or walking normally.
    const idle = motion.idle;
    const away = entry.afk === true && !walking;
    // #4390: a person holding a product card open leans toward it and bows the head, never a label.
    const engagedPose = entry.engaged === true && !walking;
    if (otherIdleActive(idle, away, engagedPose)) {
      stepOtherIdleMotion(idle, dt, away, engagedPose);
      avatar.group.rotation.z = idle.yawRad;
      // Negative about +X is forward (src/shop/builtinMotion.js), so the lean and the bow both go negative.
      avatar.group.rotation.x = -idle.leanRad;
      avatar.headPivot.rotation.x = -idle.headPitchRad;
      avatar.armPivotL.rotation.x += idle.armRad;
      avatar.armPivotR.rotation.x -= idle.armRad;
      avatar.headPivot.rotation.z = idle.headOutRad;
    }
  } else {
    const pose = stepBuiltinMotion(motion.state, dt, walking ? 'walk' : 'idle', walking ? OTHER_AVATAR_WALK_MAGNITUDE : 0, motion.scaleM);
    // #4960: a person holding a product card open leans toward it on a custom body too (the head's bow needs a rig, so
    // it stays a default-body detail; a body with clips of its own is left to them, above). Nothing runs for anyone else.
    const engagedPose = entry.engaged === true && !walking;
    let engagedLeanRad = 0;
    if (motion.idle && otherIdleActive(motion.idle, false, engagedPose)) {
      stepOtherIdleMotion(motion.idle, dt, false, engagedPose);
      engagedLeanRad = motion.idle.leanRad;
    }
    motion.target.position.z = motion.baseZ + pose.bobM;
    motion.target.rotation.x = pose.leanRad - engagedLeanRad; // forward is negative about +X, as for the default body
    motion.target.rotation.y = pose.swayRad;
    motion.applied = true;
  }
}

// A cloned custom model with its feet at local z=0, matching the default
// body's contract (createCustomShopAvatar does the same measurement for the
// shopper's own avatar). No animation for other players: the
// presence row carries none (#4441: nor an AFK label).
async function loadOtherAvatarCustomBody(modelUrl, orientation = null) {
  // #3230: skeletonSafe, so each avatar's own AnimationMixer drives only its
  // own bones even when several nearby players wear the same model.
  const container = await loadModelInstance(modelUrl, { skeletonSafe: true });
  lightModelMetal(container, renderer); // #5767: as the shopper's own avatar, so the same person looks the same to everyone
  // #2744, #5841: the same standing as the shopper's own avatar: the seller's turn first, then the half turn so the model's front leads.
  // Before measuring, since a quarter turn about the left-right axis changes the height.
  standAvatarModel(container, orientation, CUSTOM_AVATAR_FRONT_YAW_RAD);
  const box = new THREE.Box3().setFromObject(container);
  container.position.z = Math.max(box.max.z - box.min.z, 0) / 2;
  const body = new THREE.Group();
  body.add(container);
  body.userData.clipRoot = container.userData.model; // what clips bind against (as createCustomShopAvatar does)
  body.userData.modelUrl = modelUrl;
  return body;
}

// #5782 (leaf d): a worn avatar's still far figure, stood exactly as the near body is (the seller's turn, the front to +y, feet at z=0), so a
// person trades one for the other without changing size or facing. Not skeleton-safe: the figure was baked and has no skeleton.
async function loadFarAvatarFigure(url, orientation = null) {
  const container = await loadModelInstance(url);
  lightModelMetal(container, renderer);
  standAvatarModel(container, orientation, CUSTOM_AVATAR_FRONT_YAW_RAD);
  const box = new THREE.Box3().setFromObject(container);
  container.position.z = Math.max(box.max.z - box.min.z, 0) / 2;
  const holder = new THREE.Group();
  holder.add(container);
  holder.updateMatrixWorld(true);
  return holder;
}

// #3230: stops and forgets one avatar's clip playback. Safe on an entry that
// never had any. The clips themselves live in the shared GLTF cache, so there
// is nothing to free here beyond the mixer's own bindings.
function disposeOtherAvatarClips(entry) {
  if (entry.mixer) {
    entry.mixer.stopAllAction();
    if (entry.body?.userData?.clipRoot) entry.mixer.uncacheRoot(entry.body.userData.clipRoot);
  }
  entry.mixer = null;
  entry.actions = null;
  entry.animState = null;
  entry.animationSource = null;
  entry.clipsFor = null;
}

// #3230: decides, per nearby custom-bodied avatar, whose clips it plays: the
// applied animation's, when it is compatible with the avatar's skeleton
// (#1162) and within the cap on distinct animation files drawn at once, else
// the avatar's own idle/walk clips -- the same rule createCustomShopAvatar
// follows for the shopper's own avatar. Fail open everywhere: a clip file that
// will not load leaves the avatar with its own clips (or none), never an error.
// Never awaited and never throws.
function reconcileOtherAvatarAnimations(now) {
  const wanted = new Map();
  const shown = new Set();
  for (const [builderId, entry] of shopOtherAvatars) {
    wanted.set(builderId, entry.bodyTemplateId !== null ? animationForAvatar(entry.equippedAvatar, entry.equippedAnimation) : null);
    if (entry.clipsFor?.animationId) shown.add(entry.clipsFor.animationId);
  }
  const allowed = chooseAllowedTemplateIds(wanted, shown, otherAvatarAnimationFailedAt, now);
  for (const [builderId, entry] of shopOtherAvatars) {
    if (entry.bodyTemplateId === null) continue; // default body: no clips to play
    const body = entry.body;
    const desired = desiredAvatarFor(wanted.get(builderId), allowed);
    const animationId = desired ? desired.templateId : null;
    // #3314: the seller's chosen clips arrive with every poll, so a change to
    // them (not only a new body or animation) rebuilds this avatar's clips.
    const rolesKey = JSON.stringify(entry.equippedAvatar?.clipRoles ?? null);
    if (entry.clipsFor && entry.clipsFor.body === body && entry.clipsFor.animationId === animationId && entry.clipsFor.rolesKey === rolesKey) continue;
    entry.clipsFor = { body, animationId, rolesKey };
    setUpOtherAvatarClips(entry, body, desired, animationId, rolesKey).catch(() => {});
  }
}

async function setUpOtherAvatarClips(entry, body, appliedAnimation, animationId, rolesKey) {
  let animations = [];
  let source = 'own';
  if (appliedAnimation) {
    try {
      animations = await loadModelAnimations(appliedAnimation.modelUrl);
      source = 'applied';
    } catch (err) {
      otherAvatarAnimationFailedAt.set(appliedAnimation.templateId, performance.now());
      console.warn(`Failed to load another builder's applied animation (${appliedAnimation.modelUrl}), using the avatar's own clips:`, err);
    }
  }
  if (source === 'own') {
    try {
      animations = await loadModelAnimations(body.userData.modelUrl);
    } catch {
      animations = [];
    }
  }
  // The body was swapped or the avatar despawned (both reset clipsFor), or a
  // newer request replaced this one, while the files loaded: nothing to install.
  if (entry.body !== body || entry.clipsFor?.body !== body || entry.clipsFor.animationId !== animationId || entry.clipsFor.rolesKey !== rolesKey) return;
  let mixer = null;
  let actions = null;
  if (animations.length > 0 && body.userData.clipRoot) {
    mixer = new THREE.AnimationMixer(body.userData.clipRoot);
    actions = {};
    // #3287: same role matching as the shopper's own avatar and the upload wizard.
    // #3314: the seller's chosen clips name clips of the avatar's OWN file, so
    // they apply only when this body plays its own clips, not an applied animation's.
    const picked = pickAvatarClips(animations, ['idle', 'walk', 'engaged'], source === 'own' ? JSON.parse(rolesKey) : null);
    for (const state of ['idle', 'walk', 'engaged']) { // #4960: engaged is optional
      if (picked[state]) actions[state] = mixer.clipAction(closeClipLoop(playInPlace(picked[state], body.userData.clipRoot, picked.idle))); // #5024: the same seam as the shopper's own avatar; #5867: and the same in-place walk
    }
    if (Object.keys(actions).length === 0) { mixer = null; actions = null; }
  }
  entry.mixer = mixer;
  entry.actions = actions;
  entry.animState = null;
  entry.animationSource = actions ? source : null;
  refreshOtherShopAvatarsDiagnostic();
}

// #3449: an assistant comes into the world out of fog and leaves into it
// (#3397's treatment, assistantFog.js). The transition owns a fog and a dissolve
// on the entry's group; every place that removes an entry cancels it first so
// nothing it made outlives the avatar.
function otherAvatarReducedMotion() {
  try {
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function startAssistantTransition(entry, kind, now, { handover = false } = {}) {
  entry.transition?.cancel();
  const reducedMotion = otherAvatarReducedMotion();
  const blendS = FAR_BLEND_MS / 1000;
  let levels;
  // #6024: trading places with a far figure is a plain resolve over the blend, with no fog (farHandover.js).
  if (handover) levels = kind === 'depart' ? (age) => handoverDepartureLevels(age, blendS) : (age) => handoverArrivalLevels(age, blendS);
  else levels = kind === 'depart'
    ? (age) => assistantDepartureLevels(age, { reducedMotion })
    : (age) => assistantArrivalLevels(age, { reducedMotion });
  // added for #6024 -- e2e needs to see that someone handed over from or to the far ring resolves on the spot, without fog. A count the
  // page keeps, not a state to catch: the trade lasts 0.7 s, and a walk that samples a few times a second on a slow machine missed it.
  if (handover) handoverTrades[kind === 'depart' ? 'depart' : 'arrive'] += 1;
  entry.transitionKind = kind;
  entry.transitionStartedAtMs = now;
  entry.transition = createAssistantTransition({
    entry, parent: scene, levels, startedAtMs: now,
    effects: { createFog: createArrivalFog, createDissolve: createArrivalDissolve },
  });
}

// #3556: a nearby-chat line from this builder just arrived: a soft mark stands over their avatar for a
// moment (no name, no id: nearby chat is anonymous). Not drawn for an avatar that is not in view.
setNearbySpeechHandler((builderId) => {
  const entry = shopOtherAvatars.get(builderId);
  if (!entry || entry.transitionKind === 'depart') return;
  if (entry.speechCue && !entry.speechCue.gone) {
    entry.speechCue.refresh();
    return;
  }
  entry.speechCue = showSpeechCue(THREE, entry.group, AVATAR_HEAD_TOP_Z_M, {
    reducedMotion: otherAvatarReducedMotion(),
    onGone: refreshOtherShopAvatarsDiagnostic, // the e2e hook follows the mark itself, not the next poll
  });
  refreshOtherShopAvatarsDiagnostic();
});

function releaseOtherAvatarEntry(entry) {
  entry.bodySwapFog?.cancel(); // #4109: a swap still in its fog finishes (its commit runs) before the entry goes
  entry.bodySwapFog = null;
  entry.modelWait?.cancel();
  entry.modelWait = null;
  entry.speechCue?.dispose();
  entry.speechCue = null;
  entry.transition?.cancel();
  entry.transition = null;
  scene.remove(entry.group);
  disposeOtherAvatarClips(entry);
  disposeObject3D(entry.group);
}

function despawnOtherShopAvatars() {
  farPeople?.clear();
  for (const entry of shopOtherAvatars.values()) releaseOtherAvatarEntry(entry);
  shopOtherAvatars.clear();
  refreshOtherShopAvatarsDiagnostic();
}

// Read-only diagnostic exposed for e2e tests, same pattern as the existing
// window.__shopAvatarMetrics (#1091) — a real multiplayer scenario needs
// two separate browser sessions in the same landlet, so a test can't just
// read local in-memory state the way a single-session feature would; this
// is what lets it confirm the *other* session's reported position actually
// made it through the full report -> GET -> poll round trip.
// #5754: e2e-only. Where one other person's avatar is drawn right now (the list below is written when a report arrives,
// about once a second, which is too seldom to see a climb or a fall as it is drawn frame by frame).
window.__testShopOtherAvatarDrawn = (builderId) => {
  const entry = shopOtherAvatars.get(builderId);
  return entry ? { x: entry.group.position.x, y: entry.group.position.y, z: entry.group.position.z, reportedZ: entry.toZ } : null;
};
function refreshOtherShopAvatarsDiagnostic() {
  window.__shopOtherAvatars = [...shopOtherAvatars.entries()].map(([builderId, entry]) => ({
    builderId, x: entry.toX, y: entry.toY, z: entry.toZ, heading: entry.toHeading,
    drawnZ: entry.group.position.z, // added for #5754 -- e2e needs the height the avatar is drawn at between two reports (a climb at the step, a fall from the edge), apart from the height reported
    drawnX: entry.group.position.x, drawnY: entry.group.position.y, // added for #5781 -- e2e needs where the avatar is actually drawn (after the viewer's barrier keeps it out), apart from where it was reported
    afk: Boolean(entry.afk), // added for #4390 -- e2e needs to see that another person's away state arrived
    engaged: Boolean(entry.engaged), // added for #4390 -- e2e needs to see that another person's engaged bit arrived
    userId: entry.userId ?? null, // added for #3447 -- e2e taps an assistant by its account, as it cannot aim at a pixel
    assistantName: entry.assistantName ?? null, // added for #3445 -- e2e needs to see that a fleet avatar carries its name and shirt (no tag since #5780), and an ordinary one does not
    hasAssistantShirt: Boolean(entry.assistantShirt), // added for #3445, same reason
    hasAssistantTag: Boolean(entry.assistantTag), // added for #5780 -- e2e needs to see that no label is drawn above an assistant (always false)
    hasSpeechCue: Boolean(entry.speechCue && !entry.speechCue.gone), // added for #3556 -- e2e needs to see the anonymous mark over whoever just spoke in nearby chat
    bodyTemplateId: entry.bodyTemplateId, // added for #2045 -- e2e needs to see which model each other avatar actually drew
    animationSource: entry.animationSource, // added for #3230 -- e2e needs to see whether an avatar plays its own clips, an applied animation's, or none
    animState: entry.animState, // added for #3230 -- idle vs walk, to check clips follow observed movement
    playingClip: (entry.actions && entry.animState && entry.actions[entry.animState]?.getClip().name) || null, // added for #3314 -- which named clip actually plays, to check the seller's chosen clip roles beat name matching
    swappingBody: Boolean(entry.bodySwapFog), // added for #4109 -- e2e needs to see that someone changing avatar is fog first, with the old body still standing until the new one goes in
    waitingForModel: Boolean(entry.modelWait), // added for #4067 -- e2e needs to see that someone wearing a model still loading is fog, never the default body, and that the fog is gone once the body is in
    arriving: entry.transitionKind === 'arrive', // added for #4508 -- e2e needs to see that a person who comes into view comes through fog
    departing: entry.transitionKind === 'depart', // added for #4508 -- someone whose report lapsed leaves through fog and stays listed until it clears; e2e counts that as gone
    motionKind: entry.motion ? entry.motion.kind : null, // added for #3777 -- 'limbs' (default body swings), 'rigid' (clip-less custom body wears the built-in motion) or null; e2e checks others no longer glide
  }));
}

// #3449: read-only test hook for the pose each other avatar is actually drawn
// at this frame (the polled position plus an assistant's client-side wander),
// as opposed to the once-a-poll snapshot above. e2e needs it to see that an
// assistant on shift moves, stays near its spot and turns to a shopper.
window.__testShopOtherAvatarPoses = () => [...shopOtherAvatars.values()].map((entry) => ({
  assistantName: entry.assistantName ?? null,
  busy: Boolean(entry.assistantBusy),
  departing: entry.transitionKind === 'depart',
  offsetX: entry.idleOffsetX ?? 0, offsetY: entry.idleOffsetY ?? 0, // the wander alone, relative to the placed spot
  x: entry.group.position.x, y: entry.group.position.y, heading: entry.group.rotation.z,
  spotX: entry.toX, spotY: entry.toY,
  // added for #3777 -- the pose this avatar is drawn in this frame, to check that others walk instead of gliding
  motion: !entry.motion ? null : entry.motion.kind === 'limbs'
    ? {
      kind: 'limbs', legL: entry.motion.limbs.legPivotL.rotation.x, armL: entry.motion.limbs.armPivotL.rotation.x,
      // added for #4509 -- the away fidget as actually drawn this frame (not once a poll): how far in it is, and the weight shift and head glance written onto the body
      awayBlend: entry.motion.idle.blend, bodyYawRad: entry.motion.limbs.group.rotation.z, headRad: entry.motion.limbs.headPivot.rotation.z,
      // added for #4390 -- the engaged pose as actually drawn this frame: the lean and the bowed head written onto the body
      engagedBlend: entry.motion.idle.engagedBlend, bodyLeanRad: entry.motion.limbs.group.rotation.x, headPitchRad: entry.motion.limbs.headPivot.rotation.x,
    }
    : { kind: 'rigid', bobM: entry.motion.target.position.z - entry.motion.baseZ, leanRad: entry.motion.target.rotation.x, swayRad: entry.motion.target.rotation.y, applied: entry.motion.applied },
}));

// #1100: lerps every tracked other-avatar from its previous poll snapshot
// toward its latest one over the poll interval, every frame — what makes a
// once-a-second polling transport read as continuous motion rather than a
// visible snap/teleport on each poll tick (the issue's own "smoothing").
export function updateOtherShopAvatars(now) {
  farPeople?.update(performance.now());
  for (const [builderId, entry] of shopOtherAvatars) {
    const t = Math.min(1, (now - entry.receivedAt) / entry.lerpDurationMs);
    const walkedX = THREE.MathUtils.lerp(entry.fromX, entry.toX, t);
    const walkedY = THREE.MathUtils.lerp(entry.fromY, entry.toY, t);
    // #5754: the height is not a straight line between the two reports. The avatar stands on what is under the spot it is
    // drawn at, climbs a step at the step and falls from an edge at the edge (src/shop/otherAvatarHeight.js). On level
    // ground nothing is asked of the world.
    const height = otherAvatarHeightStep({
      drawnZ: entry.drawnZ, fallSpeedM_S: entry.fallSpeedM_S ?? 0, fromZ: entry.fromZ, toZ: entry.toZ, t,
      dt: entry.lastFrameAt === null ? 0 : Math.min((now - entry.lastFrameAt) / 1000, 0.1),
      standingZ: (feetZ) => shopStandingZAt(walkedX, walkedY, feetZ),
      reportedStandingZ: (feetZ) => shopStandingZAt(entry.toX, entry.toY, feetZ),
    });
    entry.drawnZ = height.z;
    entry.fallSpeedM_S = height.fallSpeedM_S;
    entry.group.position.set(walkedX, walkedY, height.z);
    entry.group.rotation.z = entry.fromHeading + shortestAngleDelta(entry.fromHeading, entry.toHeading) * t;
    // #3449: an assistant on shift is placed by the server and never reports a
    // position of its own, so it wanders a little around that spot on the
    // client (assistantIdle.js: seeded from its name and the clock, nothing to
    // fetch) and faces a shopper who walks up. Positions are the player's own,
    // read here, never sent anywhere.
    let idle = null;
    if (entry.assistantName) {
      idle = idleState({
        seed: entry.assistantName,
        nowMs: Date.now(),
        busy: Boolean(entry.assistantBusy),
        toShopper: { dx: shopAvatarPosition.x - entry.group.position.x, dy: shopAvatarPosition.y - entry.group.position.y },
        baseHeading: entry.group.rotation.z,
      });
      entry.group.position.x += idle.x;
      entry.group.position.y += idle.y;
      entry.group.rotation.z = idle.heading;
      entry.idleOffsetX = idle.x; // for the e2e hook below: the wander alone, apart from the polled spot's own lerp
      entry.idleOffsetY = idle.y;
    }
    // #5781: whoever stands (or wanders, or lags) inside the viewer's own space is drawn at its edge instead, eased, never
    // snapped. Only the drawn spot moves; flying is above everyone, as it is for the walker's own crowding.
    if (!entry.crowd) entry.crowd = { x: 0, y: 0 };
    const crowdDt = entry.lastFrameAt === null ? 0 : Math.min((now - entry.lastFrameAt) / 1000, 0.1);
    const crowdWanted = shopFlightState === 'grounded' && entry.transitionKind !== 'depart'
      ? barrierOffset(entry.group.position.x, entry.group.position.y, shopAvatarPosition.x, shopAvatarPosition.y)
      : { x: 0, y: 0 };
    easeCrowdOffset(entry.crowd, crowdWanted, crowdDt);
    entry.group.position.x += entry.crowd.x;
    entry.group.position.y += entry.crowd.y;
    // #3230: clips follow the movement the lerp above is already showing.
    const locomotion = idle ? (idle.moving ? 'walk' : 'idle') : locomotionStateFor(entry.fromX, entry.fromY, entry.toX, entry.toY, entry.lerpDurationMs, t);
    const dt = entry.lastFrameAt === null ? 0 : Math.min((now - entry.lastFrameAt) / 1000, 0.1); // same clamp the other per-frame dt uses
    if (entry.mixer) {
      // #4960: a person looking at a product plays the avatar's own engaged clip when it has one.
      const clipState = locomotion === 'idle' && entry.engaged === true && entry.actions?.engaged ? 'engaged' : locomotion;
      setShopAvatarAnimationState(entry, clipState);
      entry.mixer.update(dt);
    }
    // #3777: a body with no clips of its own walks too, instead of gliding.
    if (entry.motion) stepOtherAvatarMotion(entry, dt, locomotion);
    entry.lastFrameAt = now;
    if (entry.modelWait && entry.modelWait.step(now)) entry.modelWait = null; // #4067
    if (entry.bodySwapFog && entry.bodySwapFog.step(now)) entry.bodySwapFog = null; // #4109: a change of avatar, in fog
    // #3449: advance an assistant's arrival or departure; a finished departure
    // removes the avatar for good.
    if (entry.transition && entry.transition.step(now)) {
      const departed = entry.transitionKind === 'depart';
      entry.transition = null;
      entry.transitionKind = null;
      if (departed) {
        releaseOtherAvatarEntry(entry);
        shopOtherAvatars.delete(builderId);
      }
    }
  }
}

// myToken pins this call to the specific load that started it (see the
// ++entry.loadToken call site) — entry.loaded alone can't tell "still this
// load" from "unloaded and reloaded again while this was in flight," since
// both leave entry.loaded === true. Every checkpoint below compares against
// entry.loadToken instead, so a superseded call quietly stops contributing
// meshes/signs/calendars/reviews rather than duplicating whatever the
// current load already added.
async function loadShopLandletInstances(entry, myToken) {
  let instances;
  let loadedVersionId = null; // #4391: the version this load draws, read once (the record refresh may replace entry.record meanwhile)
  try {
    // #1282: entry.record is a one-time snapshot taken when Shop mode was
    // entered (fetchAllLandlets, far above) and was never refreshed after
    // that — a builder publishing a new version, or switching which
    // version is live, while a shopper's session was already open went
    // unnoticed indefinitely, since every reload here (updateShopProximity
    // walking the shopper toward/away from the landlet) kept branching on
    // that same stale activeVersionId. Re-fetching the landlet record
    // fresh on every load keeps this decision current, the same way a
    // fresh page load already would, without changing anything else
    // entry.record is used for.
    loadedVersionId = (await fetchLandlet(entry.record.landletId)).activeVersionId ?? null;
    entry.record.activeVersionId = loadedVersionId;
    // A landlet that's actually been published (see the Build settings
    // tab's "Publish"/Version History) shows shoppers a frozen snapshot,
    // not the builder's own live in-progress edits — the whole point of a
    // draft/publish split. A landlet with no activeVersionId has never
    // been published, so this falls back to the live draft (today's
    // behavior for every landlet that existed before this feature).
    instances = loadedVersionId
      ? (await fetchLandletVersion(entry.record.landletId, loadedVersionId)).instances
      : await fetchInstances(entry.record.landletId, { forShop: true });
    instances = onlyOnSaleInstances(instances); // #5160
  } catch {
    if (myToken === entry.loadToken) entry.loaded = false; // allow a later pass to retry
    return;
  }
  // #4295: a load that was put away while its requests were in flight (an unload, then a newer load) must not go
  // on: its group would replace the newer load's group below, cancelling that load's items, and its own items are
  // stale, so nothing would be drawn at all.
  if (myToken !== entry.loadToken) return;
  // #4391: what this load draws, so a later change of the live version can be told apart from it (versionDiff.js).
  // After the check above: a superseded load must not overwrite what the current one recorded.
  entry.shownVersionId = loadedVersionId;
  entry.shownInstances = new Map(instances.map((instance) => [instanceIdOf(instance), instance]));
  // #3396: moving, looking and drawing never wait on loading. Each item is its
  // own small unit of work, run inside the per-frame time budget (see
  // src/world/frameBudgetQueue.js), nearest and largest on screen first, so a
  // landlet of hundreds of items arrives over several frames instead of
  // freezing one. Dropping the group on unload (or on a newer load) cancels
  // whatever has not run yet.
  if (entry.loadGroup) worldWorkQueue.dropGroup(entry.loadGroup);
  const group = {};
  entry.loadGroup = group;
  // #3407 ("things arrive in the world through fog; nothing pops in"): the
  // instance list is known now, long before any model is built, so each
  // cluster's fog starts at its known position right away and its items
  // resolve out of it as they become ready (src/shop/arrivalRun.js). A newer
  // load replaces the previous run, releasing its fogs and materials.
  entry.arrivalRun?.dispose();
  const run = createArrivalRun({
    parent: entry.group,
    instances,
    templateFor: findTemplate,
    anchor: shopArrivalAnchor(entry),
  });
  entry.arrivalRun = run;
  exposeArrivalStats(run);
  // #3402: placements that look exactly the same (same product, same size, no
  // crop) are drawn by one instanced mesh per model part instead of one cloned
  // mesh each; everything else is built one by one as before.
  const { batches, singles } = groupPlacements(instances, findTemplate, undefined, shopBatchCellM);
  const batchCounter = (entry.batchBuildCounter ??= { n: 0 }); // #4483: counted from the moment a build is queued
  // Nearest first, so the downloads their units wait for are asked for in that order (#5685).
  const prioritised = [...batches.values()]
    .map((members) => ({ members, priority: Math.min(...members.map((instance) => instanceLoadPriority(entry, instance))) }))
    .sort((a, b) => a.priority - b.priority);
  for (const { members, priority } of prioritised) {
    batchCounter.n += 1;
    worldWorkQueue.enqueue(() => buildAndAttachBatch(entry, members, myToken, group, run, null, batchCounter, priority), { group, priority, ready: batchReadyFor(members[0]), label: 'batch' });
  }
  for (const instance of [...singles].sort((a, b) => instanceLoadPriority(entry, a) - instanceLoadPriority(entry, b))) {
    worldWorkQueue.enqueue(() => buildAndAttachInstance(entry, instance, myToken, run), {
      group,
      priority: instanceLoadPriority(entry, instance),
      ready: modelReadyFor(instance),
        label: 'instance',
    });
  }
}

// #4391 (leaf 1 of the version-change transition, docs/SPEC.md section 3): the live version of a lándlet a shopper
// has loaded changed. What is in both versions, unchanged, is not touched at all; what is only in the old one fades
// out where it stands (departureRun.js); what is only in the new one arrives through the same fog as any first load
// (a second arrival run over just those, built by the same functions). Instances keep their id from the draft into
// every version, so they are matched by id (versionDiff.js). Not everything can go this way, and then the lándlet
// loads again plainly (unload now; the next proximity tick reads the live version and arrives through fog, as a
// first visit does): a load or arrival still in progress, a diff too big to fade piece by piece, and anything that
// touches a drawn-together batch (its meshes and enclosure books are one thing), a sign or a calendar.
const VERSION_DIFF_MAX_CHANGES = 300;
const DISPOSE_QUEUE_PRIORITY = 1e9; // behind any load, as in mode.js
const VERSION_CHANGE_COUNTERS = { diffed: 0, plainReload: 0, leaving: 0, arriving: 0, unchanged: 0 };
window.__shopVersionChange = VERSION_CHANGE_COUNTERS; // e2e and console only

async function applyShopVersionChange(entry) {
  if (entry.versionChangeInFlight) return;
  entry.versionChangeInFlight = true;
  try {
    const token = entry.loadToken;
    let landletRecord;
    let instances;
    try {
      landletRecord = await fetchLandlet(entry.record.landletId);
      const versionId = landletRecord.activeVersionId ?? null;
      if (versionId === entry.shownVersionId) return;
      instances = versionId
        ? (await fetchLandletVersion(entry.record.landletId, versionId)).instances
        : await fetchInstances(entry.record.landletId, { forShop: true });
      instances = onlyOnSaleInstances(instances); // #5160
    } catch {
      return; // nothing changed here: the next record refresh asks again
    }
    // The load this was compared with is gone (an unload, or a reload that already reads the live version).
    if (token !== entry.loadToken || !entry.loaded || !entry.shownInstances) return;
    // A load or arrival still under way has not drawn everything it will: wait for the next refresh, which
    // compares against the then-settled picture.
    if (entry.loadGroup && worldWorkQueue.hasPending(entry.loadGroup)) return;
    // #4483: nor while a batch is still being built (in slices over several frames, or waiting on its model): the diff
    // would not see its unattached placements, and the batch would attach the old version's ghosts afterwards. The
    // arrival cluster's own settled() is no guard: it is force-finished after ARRIVAL_MAX_WAIT_S.
    if ((entry.batchBuildCounter?.n ?? 0) > 0) return;
    if (entry.arrivalRun && !entry.arrivalRun.settled()) return;
    if (entry.versionRuns?.some((run) => !run.settled())) return;
    const newVersionId = landletRecord.activeVersionId ?? null;
    const diff = diffVersionInstances(entry.shownInstances, instances);
    const byId = new Map();
    for (const object of entry.objects) byId.set(object.userData.instanceId, object);
    const plan = planVersionChange(diff, byId, VERSION_DIFF_MAX_CHANGES);
    if (plan.plain) {
      VERSION_CHANGE_COUNTERS.plainReload += 1;
      unloadShopLandletInstances(entry); // the next proximity tick loads the live version, arriving through fog
      return;
    }
    const { leaving, arriving } = plan;
    VERSION_CHANGE_COUNTERS.diffed += 1;
    VERSION_CHANGE_COUNTERS.leaving += leaving.length;
    VERSION_CHANGE_COUNTERS.arriving += arriving.length;
    VERSION_CHANGE_COUNTERS.unchanged += diff.unchanged;
    entry.shownVersionId = newVersionId;
    entry.record.activeVersionId = newVersionId;
    entry.shownInstances = new Map(instances.map((instance) => [instanceIdOf(instance), instance]));
    // Leaving: out of everything a shopper can touch now (collision, sit and lean search, reviews, the tap), still
    // drawn while it fades; then removed and released a few at a time inside the frame budget.
    if (leaving.length) {
      const gone = new Set(leaving);
      entry.objects = entry.objects.filter((object) => !gone.has(object));
      unregisterShopObjects(entry, gone); // one pass over the reviews, not one per item
      // Each item's fade is set up as its own small unit inside the frame budget (the dissolve clones its materials),
      // so a change of several hundred does not land in one frame and the fades start a few at a time. Until its
      // turn an item simply stays drawn, as it was.
      const departure = createDepartureRun(); // reads reduced motion afresh for each change
      departure.expect(leaving.length);
      (entry.departureRuns ??= []).push(departure);
      const departureGroup = entry.departureGroup ??= {};
      entry.leavingObjects ??= new Set();
      leaving.forEach((object, index) => {
        entry.leavingObjects.add(object);
        worldWorkQueue.enqueue(() => {
          if (!entry.leavingObjects.has(object)) { departure.giveUp(); return; } // the lándlet was unloaded meanwhile
          // A version cross-fade still running on it would put the plain materials back over this fade.
          tierCrossfades.finish(object);
          departure.add(object, (done) => {
            entry.leavingObjects.delete(done);
            done.removeFromParent(); // a batched placement's handle hangs under the group's holder, not the group (#6063)
            worldWorkQueue.enqueue(() => disposeObject3D(done), { priority: DISPOSE_QUEUE_PRIORITY });
          });
        }, { group: departureGroup, priority: index });
      });
    }
    // The sets worked out for this load name the objects that just left, and a swap can keep the count: they are
    // worked out again (kept meanwhile, so the rest of the lándlet does not lose its sets for a moment).
    entry.lodSetsEpoch = (entry.lodSetsEpoch ?? 0) + 1;
    // Arriving: a run over just these, so each cluster gets its fog and resolves out of it like a first visit.
    if (arriving.length) {
      const run = createArrivalRun({
        parent: entry.group,
        instances: arriving,
        templateFor: findTemplate,
        anchor: shopArrivalAnchor(entry),
      });
      (entry.versionRuns ??= []).push(run);
      const group = entry.loadGroup ?? (entry.loadGroup = {});
      const { batches, singles } = groupPlacements(arriving, findTemplate, undefined, shopBatchCellM);
      const batchCounter = (entry.batchBuildCounter ??= { n: 0 });
      for (const members of batches.values()) {
        const priority = Math.min(...members.map((instance) => instanceLoadPriority(entry, instance)));
        batchCounter.n += 1;
        worldWorkQueue.enqueue(() => buildAndAttachBatch(entry, members, token, group, run, run, batchCounter, priority), { group, priority, ready: batchReadyFor(members[0]), label: 'batch' });
      }
      for (const instance of singles) {
        worldWorkQueue.enqueue(() => buildAndAttachInstance(entry, instance, token, run, run), {
          group,
          priority: instanceLoadPriority(entry, instance),
          ready: modelReadyFor(instance),
        label: 'instance',
        });
      }
    }
  } finally {
    entry.versionChangeInFlight = false;
  }
}

// #3402: one batch of identical placements. Each placement still gets its own
// lightweight handle (createPlacementHandle) in entry.objects, so collision,
// sit/lean search, attention and reviews see it like any placed item; only the
// drawing is shared. A model that cannot be drawn this way falls back to
// ordinary per-item meshes for the whole batch.
// #3403: the version a batched placement should first be drawn from: the real model beside the
// avatar, otherwise by how big it looks on screen (the same rule as every later tick, with no
// history yet). The per-tick pass reconciles anything the full-detail budget or a bundle's size
// changes from here.
function initialBatchItem(entry, handle, fullTriangles) {
  const dist = horizontalDistanceM(
    entry.group.position.x + handle.position.x, entry.group.position.y + handle.position.y,
    shopAvatarPosition.x, shopAvatarPosition.y,
  );
  const nearAvatar = isNearFullDetail(distanceFromAvatarM(dist, entry.group.position.z + handle.position.z - shopAvatarPosition.z)); // #5251
  const px = lodApparentPx(entry, handle);
  return { px, protected: nearAvatar, wanted: nearAvatar ? TIER_FULL : nextTier(null, px), tris: fullTriangles, dist };
}

// #4483: the batch build is a job of slices, each its own unit of the world work queue (same group and priority, so the
// queue's other units -- nearer items, other landlets, undo rebuilds, disposals -- interleave between slices). A slice
// works in chunks of BATCH_BUILD_CHUNK placements and ends once its few milliseconds (or what is left of the queue's tick)
// are spent; the next slice is queued behind whatever else is waiting. The build used to be one call (about 26 ms at
// 3,000 placements here, over 100 ms at a phone's CPU: tens of times the 4 ms a frame gives world content).
// Nothing of the batch is in the scene until the 'attach' step, which is one call; a load superseded meanwhile is dropped
// (checked at the start of every slice).
const BATCH_BUILD_CHUNK = 64;
const FIRST_BATCH_STAGE = 'handles';

// Runs `step(from, to)` over [job.index, count) in chunks until the slice is over (at least one chunk). Returns true
// when the stage's whole range is done (and rewinds job.index for the next stage).
function batchChunks(job, slice, count, step) {
  do {
    const to = Math.min(job.index + BATCH_BUILD_CHUNK, count);
    step(job.index, to);
    job.index = to;
  } while (job.index < count && !slice.over());
  if (job.index < count) return false;
  job.index = 0;
  return true;
}

// Each stage does its share of the slice and returns the next stage's name, or null while it has more to do.
const BATCH_STAGES = {
  handles(job, slice) {
    const { members, template, handles } = job;
    return batchChunks(job, slice, members.length, (from, to) => {
      for (let index = from; index < to; index++) handles.push(createPlacementHandle(members[index], template));
    }) ? 'items' : null;
  },
  // #3403: a batch arrives drawn from the versions its first decision calls for (size on screen, the protected radius
  // around the avatar), not at full detail for its first frames and then converted: a wall of a thousand bricks seen
  // from afar was one draw of millions of triangles until its reduced versions loaded.
  items(job, slice) {
    return batchChunks(job, slice, job.handles.length, (from, to) => {
      for (let index = from; index < to; index++) job.items.push(initialBatchItem(job.entry, job.handles[index], job.fullTriangles));
    }) ? 'initialSort' : null;
  },
  initialSort(job) {
    // #3920: the same budget as every later tick (only this batch's own placements are known here; the next tick
    // reconciles with the rest of the world).
    job.initialTiers = budgetedTiers(job.items, undefined, undefined, fullTriangleCap, null, midTriangleCap);
    job.items = null;
    return 'tierSources';
  },
  // The versions are fetched before anything is added to the scene. (The one stage that waits for a download: it holds
  // its place in the queue as every model download does.)
  async tierSources(job) {
    if (job.initialTiers.some((tier) => tier !== TIER_FULL)) {
      job.tierSources = await loadBatchTierSources(job.template).catch(() => null);
    }
    return 'alloc';
  },
  alloc(job) {
    const batch = allocateInstancedBatch(job.source.parts, job.handles);
    batch.container = job.source.container;
    batch.arrivalRun = job.run ?? null; // #4062: read by the batch cross-fades
    beginBatchTiers(batch, job.source.parts);
    job.batch = batch;
    return 'fill';
  },
  // The full set's matrices, and every placement's starting books.
  fill(job, slice) {
    const { batch, handles, source } = job;
    return batchChunks(job, slice, handles.length, (from, to) => {
      fillInstancedBatch(batch, source.parts, from, to);
      stepBatchTiers(batch, from, to);
      for (let index = from; index < to; index++) {
        const handle = handles[index];
        handle.userData.lodTier = TIER_FULL;
        handle.userData.lodApplied = TIER_FULL;
        batchCrossfades.clearWait(handle); // #4113: a rebuilt batch starts from its books, not from a placement's old wait
      }
    }) ? 'tiers' : null;
  },
  // One root for the batch's instanced meshes: the arrival dissolve (#3407) swaps the materials of everything under the
  // root it is given, and unload removes the root.
  tiers(job) {
    const { batch, tierSources } = job;
    batch.root = new THREE.Group();
    for (const mesh of batch.meshes) batch.root.add(mesh);
    if (!tierSources) return 'topZ';
    let added = false;
    batch.tierContainers = [];
    for (const name of ['mid', 'far']) {
      if (!tierSources[name]) continue;
      addBatchTier(batch, name, tierSources[name].parts);
      batch.tierContainers.push(tierSources[name].container);
      added = true;
    }
    batch.tiersState = added ? 'ready' : 'none';
    if (!added) return 'topZ';
    job.applied = beginPartition(batch, job.initialTiers);
    return 'partition';
  },
  partition(job, slice) {
    const { batch, handles, applied } = job;
    const complete = batchChunks(job, slice, handles.length, (from, to) => {
      stepPartition(batch, applied, from, to);
      for (let index = from; index < to; index++) {
        const handle = handles[index];
        handle.userData.lodTier = applied[index];
        handle.userData.lodApplied = applied[index];
        batchCrossfades.clearWait(handle);
      }
    });
    if (!complete) return null;
    endPartition(batch);
    return 'topZ';
  },
  topZ(job, slice) {
    const { entry, handles } = job;
    return batchChunks(job, slice, handles.length, (from, to) => {
      for (let index = from; index < to; index++) {
        const handle = handles[index];
        job.topZ = Math.max(job.topZ, entry.group.position.z + placementTopZ(handle.position.z, handle.rotation.x, handle.rotation.y, meshDimensions(handle)));
      }
    }) ? 'attach' : null;
  },
  // The one step that puts the batch in the world: its placements, the batch root and the draw, all at once. What
  // grows with the batch beyond this (their review sprites, settling the arrival cluster's other members) is done
  // in chunks after it ('reviews'), a few frames later, which nothing a person can see depends on.
  attach(job) {
    const { entry, batch, handles, members, run, solidAfter } = job;
    // #6063: under a holder the frame does not walk (src/world/placementHandle.js), not straight under the group.
    const holder = handleHolderOf(entry.group);
    for (const handle of handles) holder.add(handle);
    entry.group.add(batch.root);
    entry.batches.push(batch);
    for (const handle of handles) {
      entry.objects.push(handle);
      markPendingSolid(handle, solidAfter);
    }
    growShopDomeToHeight(job.topZ);
    // #3407: the batch dissolves in with its first member's cluster; the other members have nothing of their own to
    // dissolve, so they settle at once (in 'reviews') and never hold their clusters' fog.
    run?.itemReady(members[0].instanceId, batch.root);
    job.attached = true;
    return 'reviews';
  },
  reviews(job, slice) {
    const { entry, handles, members, run } = job;
    return batchChunks(job, slice, handles.length, (from, to) => {
      for (let index = from; index < to; index++) {
        registerShopReview(handles[index], entry);
        if (index > 0) run?.itemSettled(members[index].instanceId);
      }
    }) ? 'done' : null;
  },
};

function finishBatchJob(job) {
  job.finished = true;
  if (job.counter) job.counter.n = Math.max(0, job.counter.n - 1);
  // added for #4483 -- is a batch of thousands built in one frame? Timings of the build (ms): `syncMs` is the work in
  // total, `longestSliceMs` the most of it done in any one slice (the figure the frame budget is about), and `stages`
  // the same per stage (total, and the longest unbroken stretch of it).
  const recorded = (window.__shopBatchBuildTimings ??= []);
  recorded.push(job.timings);
  if (recorded.length > 20) recorded.shift(); // a long session builds many batches: keep the last few
}

// Superseded while it was being built: nothing was attached (or, past the attach, the unload that superseded it
// already took the batch and its placements down with the rest of the landlet).
function abandonBatchJob(job) {
  if (!job.attached) {
    for (const tierSource of Object.values(job.tierSources ?? {})) if (tierSource) disposeObject3D(tierSource.container);
    disposeObject3D(job.source.container);
    window.__shopInstanceDisposedCount = (window.__shopInstanceDisposedCount ?? 0) + 1;
    for (const instance of job.members) job.run?.itemSettled(instance.instanceId);
  }
  job.timings.abandoned = true;
  finishBatchJob(job);
}

// One slice of the job: runs its stages until the slice is over, then queues the next slice (or finishes).
async function stepBatchJob(job) {
  if (job.finished) return;
  if (job.myToken !== job.entry.loadToken) {
    abandonBatchJob(job);
    return;
  }
  const slice = startSlice({ remainingMs: worldWorkQueue.tickRemainingMs() });
  const { timings } = job;
  let workedMs = 0;
  while (job.stage !== 'done') {
    const t0 = performance.now();
    const next = await BATCH_STAGES[job.stage](job, slice);
    // The wait for a download is not work.
    const took = job.stage === 'tierSources' ? 0 : performance.now() - t0;
    workedMs += took;
    const stats = (timings.stages[job.stage] ??= { totalMs: 0, longestMs: 0 });
    stats.totalMs += took;
    if (took > stats.longestMs) stats.longestMs = took;
    if (job.stage === 'tierSources' && job.myToken !== job.entry.loadToken) { // superseded while the versions loaded
      abandonBatchJob(job);
      return;
    }
    if (next === null) break; // the slice ran out mid-stage
    job.stage = next;
    if (job.stage === 'done') break;
    if (job.stage !== 'tierSources' && slice.over()) break;
  }
  timings.slices += 1;
  timings.syncMs += workedMs;
  if (workedMs > timings.longestSliceMs) timings.longestSliceMs = workedMs;
  if (job.stage === 'done') {
    finishBatchJob(job);
    return;
  }
  const next = worldWorkQueue.enqueue(() => stepBatchJob(job), { group: job.group, priority: job.priority, label: 'batch-slice' });
  // An unload drops the group's pending units: a continuation dropped that way must still release the model it holds.
  next.onDrop = () => abandonBatchJob(job);
}

// `counter` is the landlet's count of batch builds in flight (entry.batchBuildCounter), counted from the moment one is
// queued: a version change (applyShopVersionChange) waits while any is, since the diff would not see placements that
// are not attached yet.
async function buildAndAttachBatch(entry, members, myToken, group, run, solidAfter = null, counter = null, priority = 0) {
  const settleAll = () => { for (const instance of members) run?.itemSettled(instance.instanceId); };
  const done = () => { if (counter) counter.n = Math.max(0, counter.n - 1); };
  if (myToken !== entry.loadToken) { // superseded while queued
    settleAll();
    done();
    return;
  }
  const template = findTemplate(members[0].templateId);
  const source = await loadBatchSource(template);
  if (!source) {
    for (const instance of members) {
      worldWorkQueue.enqueue(() => buildAndAttachInstance(entry, instance, myToken, run, solidAfter), {
        group,
        priority: instanceLoadPriority(entry, instance),
        ready: modelReadyFor(instance),
        label: 'instance',
      });
    }
    done();
    return;
  }
  if (myToken !== entry.loadToken) {
    // Same hazard and same e2e-visible counter as buildAndAttachInstance below.
    disposeObject3D(source.container);
    window.__shopInstanceDisposedCount = (window.__shopInstanceDisposedCount ?? 0) + 1;
    settleAll();
    done();
    return;
  }
  const job = {
    entry, members, myToken, group, run, solidAfter, counter, priority, template, source,
    stage: FIRST_BATCH_STAGE, index: 0, finished: false, attached: false,
    handles: [], items: [], initialTiers: null, tierSources: null, batch: null, applied: null, topZ: -Infinity,
    fullTriangles: source.parts.reduce((sum, part) => sum + trianglesOfGeometry(part.geometry), 0),
    timings: { placements: members.length, slices: 0, syncMs: 0, longestSliceMs: 0, stages: {} },
  };
  await stepBatchJob(job); // the first slice is this unit's own; the rest are queued units
}

// #5160: a product that is not on sale yet is never drawn in Shop, even on the builder's own lándlet (Build draws it as a ghost;
// the catalog the builder reads carries it, flagged notOnSale, for that).
function onlyOnSaleInstances(instances) {
  return instances.filter((instance) => !findTemplate(instance.templateId)?.notOnSale);
}

// How soon an item should be built: the bigger it will look on screen, the
// sooner (a lower number runs first). Uses the template's declared size, since
// the mesh does not exist yet.
function instanceLoadPriority(entry, instance) {
  const template = findTemplate(instance.templateId);
  const dims = template?.dimensions;
  const scale = instance.scale ?? 1;
  const radiusM = dims ? 0.5 * Math.hypot(dims.width, dims.depth, dims.height) * scale : 0.5;
  const dx = entry.group.position.x + (instance.x ?? 0) - camera.position.x;
  const dy = entry.group.position.y + (instance.y ?? 0) - camera.position.y;
  const dz = entry.group.position.z + (instance.z ?? 0) - camera.position.z;
  return -apparentSizePx(radiusM, Math.hypot(dx, dy, dz), camera.fov, window.innerHeight);
}

// One item of a landlet load (#3396): build it, attach it, register it. The
// loop this came from checked its token before and after the build; those
// checks are unchanged.
async function buildAndAttachInstance(entry, instance, myToken, run, solidAfter = null) {
  if (myToken !== entry.loadToken) return; // superseded while queued
  const object = await createMeshForInstance(instance);
  if (!object) {
    run?.itemSettled(instance.instanceId); // never arrives; do not hold its fog
    return;
  }
  // #1445: object was already fully built above (a real GLTF load) before
  // this guard runs — same hazard #1426/#1427 already fixed for their own
  // async-supersede loaders. Without disposing it here, the superseded-
  // but-already-built instance's geometry/materials/textures leak for the
  // rest of the tab's lifetime, since nothing else ever references it.
  if (myToken !== entry.loadToken) {
    disposeObject3D(object);
    // Nothing else observes this branch (object is never added to
    // entry.group, so it's never drawn and therefore never counted by
    // reportRendererMemoryDiagnostic's renderer.info.memory snapshot
    // either) -- exposed purely so an e2e test can confirm the dispose
    // above actually ran, same reasoning as window.__sellerShowcaseDisposedMeshCount
    // (#1427/#1432) and window.__supersededAvatarDisposals (#1426).
    window.__shopInstanceDisposedCount = (window.__shopInstanceDisposedCount ?? 0) + 1;
    run?.itemSettled(instance.instanceId);
    return;
  }
  entry.group.add(object);
  entry.objects.push(object);
  markPendingSolid(object, solidAfter);
  growShopDomeIfNeeded(object);
  // #3416: the item starts on its full model. Its mid and far versions are
  // added the first time updateInstanceLodTiers asks for one (see
  // requestInstanceTiers), after growShopDomeIfNeeded above has measured the
  // full model alone.
  object.userData.lodTier = TIER_FULL;
  object.userData.lodApplied = TIER_FULL;
  if (object.userData.isCommunitySign) registerShopSign(object, entry);
  if (object.userData.isCommunityCalendar) registerShopCalendar(object, entry);
  // Unlike signs/calendar above, reviews have no builder opt-in flag at
  // all — every placed instance's underlying catalog template is
  // reviewable by definition (see docs/API.md's "Product reviews"), so
  // this registers unconditionally.
  registerShopReview(object, entry);
  // #3407: last, so the dissolve covers everything attached above. The item stays fully dissolved until its whole cluster has
  // arrived, then resolves out of the fog.
  run?.itemReady(instance.instanceId, object);
}

// Where the fogs of a landlet are ranked from when there are more clusters
// than the cap allows: the shopper's position in the landlet's own frame.
function shopArrivalAnchor(entry) {
  return {
    x: camera.position.x - entry.group.position.x,
    y: camera.position.y - entry.group.position.y,
  };
}

// #4391: an item that arrives through a change of version is not an obstacle until its arrival has finished and the
// avatar is not standing where it is: it is invisible while its fog gathers, and one that appeared on top of a walking
// shopper would hold them for good (flightMovement.js blocks any step from inside an overlap). movementWorld.js
// skips an object with `pendingSolid`; flightMovement.js releases them each frame (releasePendingSolid).
export const shopPendingSolid = new Set(); // { object, run }
function markPendingSolid(object, run) {
  if (!run) return;
  object.userData.pendingSolid = true;
  shopPendingSolid.add({ object, run });
}

// Drives every landlet's arrival effects (one cheap loop over the clusters
// still arriving; a landlet at rest has none). Called once per frame from
// updateShopWorldServices.
export function updateShopArrivals() {
  for (const entry of shopLandlets.values()) {
    entry.arrivalRun?.update();
    // #4391: the arrivals and departures of a change of version.
    if (entry.versionRuns?.length) {
      for (const run of entry.versionRuns) run.update();
      entry.versionRuns = entry.versionRuns.filter((run) => !run.settled());
    }
    if (entry.departureRuns?.length) {
      for (const run of entry.departureRuns) run.update();
      entry.departureRuns = entry.departureRuns.filter((run) => !run.settled());
    }
  }
  // #3479: far models dissolving in (a no-op when none are).
  shopFarView?.tick();
  tierCrossfades.update(); // #3494
  batchCrossfades.update(); // #4062
}

// Diagnostics for the e2e (and a bug report): what the latest arrival did.
function exposeArrivalStats(run) {
  window.__shopArrivalRun = run;
  window.__shopArrivalFogsAlive = aliveArrivalFogCount;
}

// Unlike signs/calendars/reviews above, a credit orb isn't a placed
// instance at all (#1994's own data model — a separate credit_orbs table
// keyed only by landlet), and unlike those, it only ever loads for a
// greenbelt landlet (see updateShopProximity's own comment on why that's a
// separate load/unload decision from loadShopLandletInstances' claimed-only
// one) — so its mesh is never added to entry.objects; it's tracked solely
// in shopCreditOrbs, and disposed either here-ish (on collect, see
// updateCreditOrbs) or in unloadCreditOrbsForLandlet below, not via
// entry.objects' own generic disposal loop. Fetched once, right as the
// landlet enters load range — same "not kept in sync afterward" tradeoff
// registerShopSign's own posts fetch already accepts; an orb collected by
// another shopper while this one is still nearby just lingers visually
// until the next reload, exactly like registerShopSign's own stale-posts
// case.
async function loadCreditOrbsForLandlet(entry, myToken) {
  let orbs;
  try {
    orbs = await fetchCreditOrbs(entry.record.landletId);
  } catch {
    noteOrbLoadFailed(entry, myToken, performance.now()); // #4252: tried again after a wait, not left empty until the person leaves and returns
    return;
  }
  if (myToken !== entry.orbLoadToken) return; // superseded while this was in flight
  // #3441: so a reload at the limit does not buy one more pop that the next
  // 429 takes back. Best effort; the server still enforces the limit.
  if (orbs.length > 0) fetchCreditOrbStanding().then(applyCreditOrbStanding);
  for (const orb of orbs) {
    const mesh = createCreditOrbMesh();
    mesh.position.set(orb.x, orb.y, orb.z + CREDIT_ORB_FLOAT_HEIGHT_M);
    entry.group.add(mesh);
    const loadedOrb = { mesh, group: entry.group, orbId: orb.orbId, collecting: false };
    shopCreditOrbs.push(loadedOrb);
    creditOrbFades.arrive(loadedOrb); // #4174: resolves out of fog instead of popping in
  }
}

// #4387 ("One event in the world looks the same to everyone who sees it"): a lándlet whose orbs are loaded asks again which
// of them are gone, so an onlooker's pop can trail the collector's by one refresh. The rates are in presencePollRate.js.
let shopOrbsRefreshAt = 0; // #5658: one clock for all loaded lándlets (it was one per lándlet, so one request per lándlet)
// #5672: an orb someone collects must pop for an onlooker within seconds, and that needs only the ids collected a moment ago.
// The whole list (which re-reads every uncollected orb in range, and they only pile up) is asked for once a minute, for an orb
// that is gone for any other reason; a claimed lándlet's orbs already leave when its record changes. The first refresh after
// the orbs load is a collected-only one: the load itself was the whole list.
let shopOrbsFullRefreshAt = performance.now() + CREDIT_ORB_FULL_REFRESH_INTERVAL_MS;

async function refreshCreditOrbsForLandlets(entries, full) {
  // The token each lándlet's orbs had when asked: one unloaded or reloaded meanwhile is left alone.
  const asked = entries.map((entry) => ({ entry, token: entry.orbLoadToken }));
  for (let start = 0; start < asked.length; start += CREDIT_ORB_LANDLETS_PER_REQUEST) {
    const slice = asked.slice(start, start + CREDIT_ORB_LANDLETS_PER_REQUEST);
    let reply;
    try {
      reply = await fetchCreditOrbsForLandlets(slice.map(({ entry }) => entry.record.landletId), { collectedOnly: !full });
    } catch {
      continue; // best effort: asked again after the next interval
    }
    // null: this answer names only what was collected, so an orb it does not mention is not thereby gone.
    const stillThere = reply.orbs ? new Set(reply.orbs.map((orb) => orb.orbId)) : null;
    const collected = new Set(reply.collectedOrbIds);
    for (const { entry, token } of slice) {
      if (token === entry.orbLoadToken) applyCreditOrbRefresh(entry, stillThere, collected);
    }
  }
}

function applyCreditOrbRefresh(entry, stillThere, collected) {
  for (const orb of [...shopCreditOrbs]) {
    if (orb.group !== entry.group || orb.collecting) continue; // another lándlet's, or mine in the act of collecting
    if (stillThere ? stillThere.has(orb.orbId) : !collected.has(orb.orbId)) continue; // still standing, as far as this answer says
    if (collected.has(orb.orbId)) {
      // Someone collected it: the pop the collector saw, at the orb's place; no balance text (that is theirs).
      if (!otherAvatarReducedMotion()) spawnCreditOrbPopEffect(orb);
      removeCreditOrb(orb);
    } else {
      // Gone for another reason (the lándlet was claimed, it was removed): it leaves the way an orb leaving range does.
      shopCreditOrbs.splice(shopCreditOrbs.indexOf(orb), 1);
      creditOrbFades.depart(orb, () => { orb.group.remove(orb.mesh); disposeObject3D(orb.mesh); });
    }
  }
}

// updateShopProximity's own greenbelt-landlet unload branch — mirrors
// unloadShopLandletInstances' shape for the claimed-only path, but only
// ever needs to clean up shopCreditOrbs (entry.objects/loaded/loadToken
// stay permanently empty/false/0 for a greenbelt landlet, since nothing
// else ever loads for one).
function unloadCreditOrbsForLandlet(entry) {
  entry.orbsLoaded = false;
  entry.orbLoadToken++; // invalidate any in-flight loadCreditOrbsForLandlet call
  for (const orb of [...shopCreditOrbs]) {
    if (orb.group !== entry.group) continue;
    shopCreditOrbs.splice(shopCreditOrbs.indexOf(orb), 1);
    // #4174: out of the list now (so it cannot be collected), and dissolved into fog before it is released.
    creditOrbFades.depart(orb, () => {
      orb.group.remove(orb.mesh);
      disposeObject3D(orb.mesh);
    });
  }
}

// A small shimmering sphere — emissiveIntensity is animated per-frame in
// updateCreditOrbs (the "shimmer"), rotation.y likewise (the "rotating"),
// per the owner's own spec phrase "a shimmery, rotating orb."
function createCreditOrbMesh() {
  const geometry = new THREE.SphereGeometry(CREDIT_ORB_RADIUS_M, 16, 16);
  const material = new THREE.MeshStandardMaterial({
    color: 0xfff176,
    emissive: 0xffe066,
    emissiveIntensity: CREDIT_ORB_SHIMMER_MIN,
    metalness: 0.2,
    roughness: 0.25,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.isCreditOrb = true;
  return mesh;
}

// #2441: a brief scale-up-then-fade pop, played on a detached clone of the
// just-collected orb's own mesh rather than the real orb -- same "own
// geometry/material, disposed once its short lifespan ends" shape as
// spawnConfettiBurst/updateConfettiBursts below, just for a single growing,
// fading sphere instead of a particle burst. Spawned on a clone (never
// orb.mesh itself, which removeCreditOrb disposes immediately after) so
// this purely cosmetic effect never has to finish before collection logic/
// collision moves on.
// #3392: halved from 0.4 s so the pop reads as a snap on contact.
const CREDIT_ORB_POP_LIFESPAN_S = 0.2;
// #3392: the reversal shown when the server says someone else got the orb first:
// a grey puff that collapses where the orb was, distinct from the bright pop.
const CREDIT_ORB_REVERSAL_LIFESPAN_S = 0.35;
// #3392: how long a returned orb takes to scale back in.
const CREDIT_ORB_RETURN_SCALE_IN_S = 0.25;
const CREDIT_ORB_POP_END_SCALE = 2.5;
const creditOrbPopEffects = [];

// e2e only (#4387, #4427): how many pops have been spawned in all. The effect lives under half a second and a slow
// frame can remove it before a sampler looks, so a test reads this instead of catching it playing.
let creditOrbPopsSpawned = 0;
window.__testCreditOrbPopsSpawned = () => creditOrbPopsSpawned;
window.__testCreditOrbRotations = () => shopCreditOrbs.map((o) => o.mesh.rotation.y); // added for #4574 -- e2e checks the ambient spin stops under reduced motion
function spawnCreditOrbPopEffect(orb) {
  creditOrbPopsSpawned += 1;
  const mesh = new THREE.Mesh(orb.mesh.geometry.clone(), orb.mesh.material.clone());
  mesh.material.transparent = true;
  mesh.position.copy(orb.mesh.position);
  orb.group.add(mesh);
  creditOrbPopEffects.push({ mesh, group: orb.group, elapsed: 0, kind: 'pop' });
}

// #3392: the orb's position kept after it has popped, so a refusal can put an
// orb back (429) or play the reversal where it was (404).
function spawnCreditOrbReversalEffect(snapshot) {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(CREDIT_ORB_RADIUS_M, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0x8a8f98, transparent: true, opacity: 0.7 }),
  );
  mesh.position.copy(snapshot.position);
  snapshot.group.add(mesh);
  creditOrbPopEffects.push({ mesh, group: snapshot.group, elapsed: 0, kind: 'reversal' });
}

export function updateCreditOrbPopEffects(dt) {
  for (const effect of [...creditOrbPopEffects]) {
    effect.elapsed += dt;
    const lifespanS = effect.kind === 'reversal' ? CREDIT_ORB_REVERSAL_LIFESPAN_S : CREDIT_ORB_POP_LIFESPAN_S;
    const t = THREE.MathUtils.clamp(effect.elapsed / lifespanS, 0, 1);
    if (effect.kind === 'reversal') {
      effect.mesh.scale.setScalar(1.8 - 1.5 * t); // collapses, the opposite of the pop
      effect.mesh.material.opacity = 0.7 * (1 - t);
    } else {
      effect.mesh.scale.setScalar(1 + (CREDIT_ORB_POP_END_SCALE - 1) * t);
      effect.mesh.material.opacity = 1 - t;
    }
    if (effect.elapsed >= lifespanS) {
      effect.group.remove(effect.mesh);
      effect.mesh.geometry.dispose();
      effect.mesh.material.dispose();
      creditOrbPopEffects.splice(creditOrbPopEffects.indexOf(effect), 1);
    }
  }
}

let creditOrbShimmerElapsedS = 0;
const scratchCreditOrbWorldPos = new THREE.Vector3();
// Set to the timestamp collection attempts may resume at, once a 429 is
// actually hit — null otherwise. A single shared cooldown, not per-orb:
// CREDIT_ORB_COLLECT_RATE_LIMIT_MAX is keyed by builder id, so hitting it
// near one orb means every other orb in range would 429 too if retried.
let creditOrbRateLimitedUntilMs = null;
// #3441: where the server says the person stands against that limit (see
// creditOrbStanding.js), from the orb list load and from every collect reply.
// An orb touched while this says "at the limit" is left in place and the
// notice shows, instead of popping and being reversed by the next 429.
let creditOrbStanding = null;
// #4123: how many free credits the person holds, as the server last said (null until it has). Collecting an
// orb adds one at once ("felt the instant it happens", #3392) and a refusal takes it back.
let creditOrbBalance = null;
function applyCreditOrbStanding(reply) {
  // #4123: the server's balance (the standing read and a collect's reply both carry it) replaces whatever
  // was expected, and the word beside the head follows it while it is still showing.
  if (typeof reply?.credits === 'number') {
    creditOrbBalance = reply.credits;
    refreshCreditOrbWord();
  }
  const state = creditOrbStandingState(reply, performance.now());
  if (state) creditOrbStanding = state;
}

// Called every Shop-mode frame, unthrottled like updateSignFade/
// updateCalendarFade — the shimmer needs to read as continuous, and
// collection should feel immediate, not stepped to SHOP_PROXIMITY_INTERVAL_MS.
export function updateCreditOrbs(dt) {
  creditOrbFades.update(dt); // #4174
  creditOrbShimmerElapsedS += dt;
  // #4574: under prefers-reduced-motion an orb stands still and steady (no spin, no pulsing glow);
  // collecting it already skips the pop (#4657).
  const stillOrbs = otherAvatarReducedMotion();
  const shimmer = CREDIT_ORB_SHIMMER_MIN + (CREDIT_ORB_SHIMMER_MAX - CREDIT_ORB_SHIMMER_MIN)
    * (stillOrbs ? 0.5 : 0.5 + 0.5 * Math.sin(creditOrbShimmerElapsedS * CREDIT_ORB_SHIMMER_SPEED_RAD_S));
  const standingLimit = creditOrbLimitNow(creditOrbStanding, performance.now());
  const rateLimited = standingLimit !== null
    || (creditOrbRateLimitedUntilMs !== null && performance.now() < creditOrbRateLimitedUntilMs);
  // Deliberately the avatar's own position, not camera.position (unlike
  // updateSignFade/updateCalendarFade's fade distance) -- positionShopCamera
  // holds the third-person camera SHOP_CAMERA_FOLLOW_DISTANCE_M (4.2m) behind
  // the avatar, so camera.position would never read as "touching" an orb.
  // #3392: and the segment since last frame, so a fast flyer cannot pass
  // through an orb between two frames.
  const to = { x: shopAvatarPosition.x, y: shopAvatarPosition.y };
  const from = creditOrbPreviousAvatarXY;
  creditOrbPreviousAvatarXY = to;
  const reachM = shopAvatarCollisionHalfM() + CREDIT_ORB_RADIUS_M;
  for (const orb of [...shopCreditOrbs]) {
    if (!stillOrbs) orb.mesh.rotation.y += CREDIT_ORB_ROTATION_SPEED_RAD_S * dt;
    orb.mesh.material.emissiveIntensity = shimmer;
    // #3392: a returned orb (429 / unconfirmed) scales back in rather than appearing.
    if (orb.appearT !== undefined && orb.appearT < 1) {
      orb.appearT = Math.min(1, orb.appearT + dt / CREDIT_ORB_RETURN_SCALE_IN_S);
      orb.mesh.scale.setScalar(Math.max(0.01, orb.appearT));
    }
    // Mid-collect orbs are removed from shopCreditOrbs the frame they pop
    // (#3392), so this only guards against a stray double trigger.
    if (orb.collecting) continue;
    const world = orb.mesh.getWorldPosition(scratchCreditOrbWorldPos);
    if (!creditOrbContact({ orbX: world.x, orbY: world.y, from, to, reachM })) {
      orb.noticeShownForContact = false;
      orb.rearmOnLeave = false;
      continue;
    }
    // #3392: an orb that came back (429 / never confirmed) does not pop again
    // under an avatar still standing on it; the person steps off and back.
    if (orb.rearmOnLeave) continue;
    // #2443: horizontal proximity alone also fired for flying directly over
    // an orb at any altitude, since height above ground was never checked.
    // shopFlightAltitudeM (not world z -- see CREDIT_ORB_COLLECT_ALTITUDE_
    // TOLERANCE_M's own comment on why) is the curvature-independent "how
    // high above local ground" signal already tracked for flight, so this
    // excludes real flight altitude without touching an ordinary ground
    // walk-in.
    if (Math.abs(shopFlightAltitudeM) > CREDIT_ORB_COLLECT_ALTITUDE_TOLERANCE_M) continue;
    // Cooling down after a 429 (see creditOrbRateLimitedUntilMs): the person
    // is at the limit already, so the orb does not pop; touching it says why,
    // once per contact, instead of silently doing nothing (#3392, and
    // "A message that limits or refuses an action states the limit").
    if (rateLimited) {
      if (!orb.noticeShownForContact) {
        orb.noticeShownForContact = true;
        showCreditOrbRateLimitNotice(standingLimit ?? creditOrbLastRateLimit);
      }
      continue;
    }
    popAndCollectCreditOrb(orb);
  }
}

// #3392: the frame the avatar touches the orb it pops, the toast shows and the
// request goes out; the server stays the authority and a refusal is reversed
// visibly with the reason (404: someone else got it, 429: the limit, anything
// else: retried quietly for a few seconds, then the orb comes back).
let creditOrbPreviousAvatarXY = null;
// #6070: e2e-only caller (window.__testTeleportShopAvatar). A move made by the test hook is a teleport however short it
// is, so the next frame judges orb contact where the avatar now stands and not along the way there. Without this a
// walk whose random spawn point fell within CREDIT_ORB_SWEEP_MAX_STEP_M of where it first sent the avatar collected
// any orb lying between the two, and then waited for an orb that was gone.
export function forgetCreditOrbSweep() {
  creditOrbPreviousAvatarXY = null;
}
let creditOrbLastRateLimit = null;

function popAndCollectCreditOrb(orb) {
  orb.collecting = true;
  creditOrbFades.finish(orb); // #4174: the orb a person touches is plain and whole, so its pop is instant (#3392)
  // Kept so a refusal can put the orb back or play the reversal where it was.
  const snapshot = { orbId: orb.orbId, group: orb.group, position: orb.mesh.position.clone() };
  // #2441: spawned before removeCreditOrb disposes the real orb.mesh -- the pop
  // clones it first, so it has its own geometry/material to animate.
  // #4574: under reduced motion the orb simply goes (as it does for someone looking on, #4387).
  if (!otherAvatarReducedMotion()) spawnCreditOrbPopEffect(orb);
  removeCreditOrb(orb);
  const countedIntoBalance = showCreditOrbToast();
  // #4123: a refused collect takes the expected credit back, with the word it showed.
  const takeBackCredit = () => { if (countedIntoBalance && creditOrbBalance !== null && creditOrbBalance > 0) creditOrbBalance -= 1; };
  const startedAt = performance.now();
  const attempt = () => {
    collectCreditOrb(snapshot.orbId).then((reply) => {
      applyCreditOrbStanding(reply?.standing ? { ...reply.standing, credits: reply.credits } : { credits: reply?.credits });
      markCreditOrbCollectReachedServer();
      hideCreditOrbRateLimitNotice(); // #3303: a successful collect means the limit lifted
    }).catch((error) => {
      const refusal = creditOrbRefusalKind(error);
      if (refusal === 'retry') {
        // #2447: a 403/5xx is still a real HTTP response proving the server is
        // reachable; only fetch() itself rejecting counts toward "offline".
        if (isNetworkError(error)) markCreditOrbCollectFailedToReachServer();
        else markCreditOrbCollectReachedServer();
        if (creditOrbMayRetry(performance.now() - startedAt)) {
          setTimeout(attempt, CREDIT_ORB_RETRY_INTERVAL_MS);
          return;
        }
        // Gave up: the orb was never confirmed, so it comes back and the
        // person is told, instead of the pop standing for something that did
        // not happen (#2264: it must not vanish for the session either).
        takeBackCredit();
        hideCreditOrbToast();
        restoreCreditOrb(snapshot);
        showCreditOrbProblemNotice(isNetworkError(error)
          ? "Couldn't collect that orb. You appear to be offline."
          : "Couldn't collect that orb. Try touching it again in a moment.");
        return;
      }
      markCreditOrbCollectReachedServer();
      takeBackCredit();
      hideCreditOrbToast();
      if (refusal === 'gone') {
        // The server's own atomic claim is authoritative: another shopper
        // collected it first. It stays gone; the reversal shows where it was.
        if (!otherAvatarReducedMotion()) spawnCreditOrbReversalEffect(snapshot); // #4574: the sentence below says it
        showCreditOrbProblemNotice('Someone else collected that orb just before you.');
        return;
      }
      // 429, CREDIT_ORB_COLLECT_RATE_LIMIT_MAX: the orb comes back, the limit
      // and when it lifts are shown, and collecting pauses for a cooldown so
      // standing in range is not a retry storm.
      creditOrbRateLimitedUntilMs = performance.now() + CREDIT_ORB_RATE_LIMIT_RETRY_COOLDOWN_MS;
      creditOrbLastRateLimit = error.rateLimit;
      if (error.rateLimit) applyCreditOrbStanding({ ...error.rateLimit, remaining: 0 });
      restoreCreditOrb(snapshot);
      // #3441: said in the same sentence as the limit, so a person who saw the
      // pop knows the orb was given back.
      showCreditOrbRateLimitNotice(error.rateLimit, { orbCameBack: true });
    });
  };
  attempt();
}

// A popped orb the server did not confirm: a fresh mesh at the same spot,
// scaling back in. Skipped if its landlet unloaded meanwhile.
function restoreCreditOrb(snapshot) {
  if (!snapshot.group.parent) return;
  const mesh = createCreditOrbMesh();
  mesh.position.copy(snapshot.position);
  mesh.scale.setScalar(0.01);
  snapshot.group.add(mesh);
  shopCreditOrbs.push({ mesh, group: snapshot.group, orbId: snapshot.orbId, collecting: false, appearT: otherAvatarReducedMotion() ? 1 : 0, rearmOnLeave: true }); // #4574: reduced motion: back at once
}

// #2447: null while no genuine network failure is currently in progress;
// set to the timestamp of the *first* one in an unbroken streak once one
// starts, across every orb's own collect attempts (this is a connectivity
// signal, not a per-orb one). markCreditOrbCollectReachedServer resets it
// the moment any attempt gets a real response, same as it clears the
// notice -- a single dropped frame shouldn't flash anything, only a
// sustained outage should.
let creditOrbOfflineStreakStartedAt = null;

function markCreditOrbCollectReachedServer() {
  creditOrbOfflineStreakStartedAt = null;
  clearSaying(ORB_OFFLINE_KEY);
}

function markCreditOrbCollectFailedToReachServer() {
  const now = performance.now();
  if (creditOrbOfflineStreakStartedAt === null) {
    creditOrbOfflineStreakStartedAt = now;
    return;
  }
  if (now - creditOrbOfflineStreakStartedAt >= CREDIT_ORB_OFFLINE_NOTICE_THRESHOLD_MS) {
    sayCreditOrbOffline();
  }
}

function removeCreditOrb(orb) {
  const index = shopCreditOrbs.indexOf(orb);
  if (index === -1) return; // already removed (e.g. its landlet was unloaded while the request was in flight)
  shopCreditOrbs.splice(index, 1);
  creditOrbFades.finish(orb);
  orb.group.remove(orb.mesh);
  disposeObject3D(orb.mesh);
}

// #2264: e2e-only hook, same window.__test* convention as
// window.__testLowStockHighlightedInstanceIds/window.__testSoldOutMarkerMeshIds
// -- lets a test confirm an orb survives a transient collect failure
// (429/500/network) instead of being wrongly removed from the scene.
window.__testActiveCreditOrbIds = () => shopCreditOrbs.map((orb) => orb.orbId);
// #4174: how many orbs are fading in or out, or waiting their turn; the e2e reads it to see an arrival and its end.
window.__testCreditOrbFadeStats = () => creditOrbFades.stats();
// #2441: same e2e-only convention as window.__testActiveCreditOrbIds just
// above -- lets a test confirm a pop effect actually spawned on collection
// (and, after waiting out CREDIT_ORB_POP_LIFESPAN_S, that it cleaned itself
// up again) without depending on fragile pixel-level visual assertions.
window.__testActiveCreditOrbPopEffectCount = () => creditOrbPopEffects.filter((e) => e.kind === 'pop').length;
// #3392: same convention, for the reversal puff shown when someone else got the orb.
window.__testActiveCreditOrbReversalEffectCount = () => creditOrbPopEffects.filter((e) => e.kind === 'reversal').length;

// #3889: the orb messages are said by the flower, not on the world. A success is a short word
// beside the head that goes by itself (shape (c), a success may fade); a refusal or a failure is a
// word that stays until its sentence has been opened and read (#3303: an error or refusal stays,
// and the sentence is selectable text in the leaf). The numbers in the limit sentence come from
// the server's reply (rateLimitNoticeText), never a second copy here (#3392, "A message that
// limits or refuses an action states the limit and when it lifts"). Mode switches reload the
// page, so none of these can linger into Build/Sell.
const ORB_CREDIT_KEY = 'orb-credit';
const ORB_LIMIT_KEY = 'orb-limit';
const ORB_OFFLINE_KEY = 'orb-offline';
const ORB_PROBLEM_KEY = 'orb-problem';
let creditOrbToastHideTimer = null;
// #4072: the word is a door ("anything the head announces is a door to it, one tap"). The leaf opens
// with the builder's own count in it, read from the server just before; if that cannot be read the
// sentence is said without it.
async function openCreditOrbCollectedLeaf() {
  let credits = creditOrbBalance; // the note's own number, so the card agrees with it (#4123)
  if (credits === null) {
    try { credits = (await fetchMyBuilder())?.videoGenerationCredits ?? null; } catch { /* said without the count */ }
  }
  openLeaf({
    id: 'orb-collected',
    title: 'Credit collected',
    render: (body) => {
      const p = document.createElement('p');
      p.textContent = creditOrbCollectedText(credits);
      body.appendChild(p);
    },
  });
}
let creditOrbWordShowing = false;
function setCreditOrbWord() {
  const word = creditOrbBalanceWord(creditOrbBalance);
  setBudWord(ORB_CREDIT_KEY, word, {
    open: () => { openCreditOrbCollectedLeaf(); },
    label: `${word}. You collected a free credit. Open for details.`,
  });
}
// The word follows the server's number if it arrives while the word is still up.
function refreshCreditOrbWord() {
  if (creditOrbWordShowing) setCreditOrbWord();
}
// Returns whether it counted this orb into the expected balance, so a refusal can take it back.
function showCreditOrbToast() {
  const counted = creditOrbBalance !== null;
  if (counted) creditOrbBalance += 1;
  creditOrbWordShowing = true;
  setCreditOrbWord();
  clearTimeout(creditOrbToastHideTimer);
  creditOrbToastHideTimer = setTimeout(() => { creditOrbWordShowing = false; clearBudWord(ORB_CREDIT_KEY); }, CREDIT_ORB_TOAST_VISIBLE_MS);
  return counted;
}
// #4072: the meshes a tap can land on to ask what an orb is, and the answer. Tapping never
// collects: collecting stays a touch of the avatar, felt at once (#3392).
export function creditOrbMeshes() {
  return shopCreditOrbs.map((orb) => orb.mesh);
}
// #4072: e2e-only, the same convention as the window.__test* hooks above (a real tap needs aiming at a pixel,
// which this suite never automates): opens the card a tap on an orb opens.
window.__testShowCreditOrbAbout = () => showCreditOrbAbout();
export function showCreditOrbAbout() {
  openLeaf({
    id: 'orb-about',
    title: 'Glowing orb',
    render: (body) => {
      const p = document.createElement('p');
      p.textContent = creditOrbAboutText(creditOrbStanding);
      body.appendChild(p);
    },
  });
}
function hideCreditOrbToast() {
  creditOrbWordShowing = false;
  clearTimeout(creditOrbToastHideTimer);
  clearBudWord(ORB_CREDIT_KEY);
}

function sayCreditOrbOffline() {
  const message = "Can't collect orbs right now. You appear to be offline.";
  sayAtHead(ORB_OFFLINE_KEY, { word: 'Offline', title: "Can't collect orbs", message });
  recordVisibleMessage(message); // #3303
}

function showCreditOrbRateLimitNotice(rateLimit, { orbCameBack = false } = {}) {
  const text = rateLimitNoticeText('orbs', rateLimit);
  let message = text || "You've reached the orb limit for now. Try again in a bit.";
  if (orbCameBack) message = `That orb is back where it was. ${message}`;
  sayAtHead(ORB_LIMIT_KEY, { word: 'Orb limit', title: 'Orb limit reached', message, readOnce: true });
  recordVisibleMessage(message);
}
function hideCreditOrbRateLimitNotice() {
  clearSaying(ORB_LIMIT_KEY);
}

// #3392: a collect the server refused after the orb had popped (someone else got it first, or it
// could not be confirmed). The reversal effect plays where the orb was; the sentence is said here.
function showCreditOrbProblemNotice(text) {
  sayAtHead(ORB_PROBLEM_KEY, { word: 'Orb missed', title: 'That orb did not count', message: text, readOnce: true });
  recordVisibleMessage(text);
}
