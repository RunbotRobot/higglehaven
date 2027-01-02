// #3929 (follows #3902, #3403): level of detail in Build mode.
//
// Build drew every placement of the builder's own lándlet from its full model, every frame: a wall of
// 1,650 bricks of 5,120 triangles was about 1,350 draw calls and 6.4 million triangles standing still
// (8.5 million orbiting), where Shop had already been bounded by apparent size and a triangle budget
// (src/shop/lodTier.js). This runs the same rule over Build's items, so "Everything built is always
// shown as itself: simplified with distance, never replaced by a stand-in and never left out" holds
// where the builder works too.
//
// What differs from Shop, on purpose:
//   - Items are protected (always their real model, outside the budget) when they are selected, or
//     within NEAR_FULL_DETAIL_M of the point the orbit camera looks at, which is where the builder is
//     working; Shop protects the neighbourhood of the avatar.
//   - An item is one Object3D that stays the item's identity (selection, the gizmos, undo): its mid and
//     far versions are hidden children (attachInstanceTiers), and the one shown is the only one a tap
//     can hit (setInstanceLodState keeps hit-testability in step with visibility). A tap on a far item
//     therefore selects it by the version that is drawn, and the moment it is selected it is protected,
//     so the next tick (a quarter of a second) draws it in full.
//   - A bundle, and loose items that stand together (a wall the builder never bundled), are one set and
//     change version as one, from the set's size on screen, exactly as in Shop (src/shop/lodSets.js; #4115): without it each brick chose by its own
//     distance from the camera, and a wall was cut by an edge between two versions that swept across it as
//     the camera moved. Nothing about the grouping reaches the builder (no selection, no undo, no saved
//     layout). A flip dissolves from the old version to the new one where the batches allow (src/build/batching.js, #4115); beyond
//     its bounds, or under reduced motion, it is an instant swap.
//   - The pass runs on a quarter-second tick inside the frame loop, and its work (attaching versions,
//     flipping items) stops when its slice of a frame is spent (#3396); what it did not reach waits for
//     the next tick, and the biggest on screen go first.
import * as THREE from 'three';
import {
  apparentSizePx, nextTier, nextSetTier, budgetedTiers, isNearFullDetail, TIER_FULL, TIER_MID, TIER_FAR,
  MAX_FULL_DETAIL_TRIANGLES, MID_TRIANGLE_RATIO, countModelTriangles, holdBackUnready, LOD_MID_ENTER_PX, LOD_MID_EXIT_PX, setApparentPx, LOD_SET_FAR_ENTER_PX, LOD_SET_FAR_EXIT_PX,
} from '../shop/lodTier.js';
import { startLodSetsJob, stepLodSetsJob } from '../shop/lodSets.js';
import { createAttachQueue } from './attachQueue.js';
import { attachInstanceTiers, setInstanceLodState, setLodChildHitTestable, loadTierScenes, extensibleAxes, meshDimensions } from '../world/models.js';

export const BUILD_LOD_INTERVAL_MS = 250;
export const BUILD_SETS_SLICE_MS = 2; // #4189: the part of a tick the sets' discovery may use
// #6117: a set with at least this many placements of one product gets batches of its own (src/build/batching.js), so a
// wall that changes version builds its own batches and leaves the other walls' alone. Smaller sets share the batch of
// their product as before: a batch is a draw call, every frame, and a small set saves little when it changes. (What it
// saved, twelve walls of 490: the part of a sync that builds batches went from about 12 ms to about 5 ms at phone speed,
// for 22 batches where there were 8.)
export const BATCH_SET_MIN_MEMBERS = 200;

// Writes userData.batchSet: the set's id on every member of a large enough run of one product in one set, undefined on
// everything else. Called in the same step that puts the new sets in use, so no pass and no batching sync sees half of
// it. Counted by product (the template): a bundle of many products, a few of each, stays in the shared batches.
export function markBatchSets(objects, sets, minMembers = BATCH_SET_MIN_MEMBERS) {
  for (let i = 0; i < objects.length; i++) {
    if (objects[i].userData.batchSet !== undefined) objects[i].userData.batchSet = undefined;
  }
  const counts = new Map();
  for (const [id, set] of sets) {
    const members = set.members;
    if (members.length < minMembers) continue;
    counts.clear();
    for (let n = 0; n < members.length; n++) {
      const product = members[n].userData.template?.templateId;
      counts.set(product, (counts.get(product) ?? 0) + 1);
    }
    for (let n = 0; n < members.length; n++) {
      if (counts.get(members[n].userData.template?.templateId) >= minMembers) members[n].userData.batchSet = id;
    }
  }
}
export const BUILD_LOD_SLICE_MS = 4; // the part of a frame one tick's attaching and flipping may use
export const BUILD_ATTACH_REORDER_M = 1; // #6098: how far the point looked at moves before the attach queue is put in order again
export const BUILD_ATTACH_WAIT_SHARE = 0.1; // #6098: the share of its wait a drain of the attach queue may use, when it had to wait for its turn
export const BUILD_ATTACH_SLICE_MAX_MS = 32; // and the most one drain may take however long it waited (two frames at 60 a second)
// #4003: items whose versions have not attached yet are drawn from their full model, so on a heavy
// lándlet the way in drew up to 8.4 million triangles in a frame. Those beyond this many triangles
// (nearest first, and an item already drawn stays drawn) wait, undrawn, until their versions attach
// and then arrive in the version they should be in. The budget is for the way in: an item counts
// against it, and can be held, only for HOLD_MAX_MS after it was first seen, so a placement or a paste
// long after entering is judged on its own, and a single new item is always drawn.
export const BUILD_HOLD_BACK_TRIANGLES = MAX_FULL_DETAIL_TRIANGLES;
export const BUILD_HOLD_MAX_MS = 20000;
// #4208: an item keeps the version it is drawn at until a finished set job has covered it, for at most this long
// after it was first seen (a layout that keeps changing under the jobs must not pin items above the triangle cap).
export const BUILD_SETS_HOLD_MAX_MS = 3000;

const scratchSetPosition = new THREE.Vector3();
// #5692: the mid version is capped by triangles too, a set at a time, farthest first. Counting items alone
// (MAX_MID_DETAIL_ITEMS) let a 4,000-brick wall, whose members all share one size on screen and so tie at the
// cut, stay mid whole: about 6 million triangles settled. A brick's mid version is about 0.27 of its full one.
export const BUILD_MID_TRIANGLE_CAP = 1_200_000;
export { MID_TRIANGLE_RATIO }; // one estimate for Shop and Build (src/shop/lodTier.js, #5738)
const SET_OVERFLOW_TOLERANCE = 0.1; // #4115: see the set pass in update()
const TIER_COST = { [TIER_FULL]: 0, [TIER_MID]: 1, [TIER_FAR]: 2 };

// A cheap number for "which product and which bundle this item is", kept on the item and worked out again
// only when either changes, so noticing that the layout changed does not allocate for every item.
function setKeyHashOf(data) {
  if (data.lodSigGroup !== data.groupId || data.lodSigTemplate !== data.template) {
    data.lodSigGroup = data.groupId;
    data.lodSigTemplate = data.template;
    const text = `${data.template?.templateId ?? ''}|${data.groupId ?? ''}`;
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) % 1000003;
    data.lodSigHash = hash;
  }
  return data.lodSigHash;
}

// A placed model that is not cropped to a per-placement shape has versions to switch between (a box
// fallback or flooring has no loaded model container).
function hasLodTiers(object) {
  return Boolean(object.userData.model) && !extensibleAxes(object.userData.template);
}

function radiusOf(object) {
  let radiusM = object.userData.lodRadiusM;
  if (radiusM === undefined) {
    const { width, depth, height } = meshDimensions(object);
    radiusM = 0.5 * Math.hypot(width, depth, height);
    object.userData.lodRadiusM = radiusM;
  }
  return radiusM;
}

function fullTrianglesOf(object) {
  let triangles = object.userData.lodFullTris;
  if (triangles === undefined) {
    triangles = countModelTriangles(object, new Set(Object.values(object.userData.lodTiers ?? {})));
    object.userData.lodFullTris = triangles;
  }
  return triangles;
}

// getMeshes(): the placed items. isSelected(mesh): whether the builder has it selected. target: the
// orbit camera's look-at point (world space). Returns { update(now, force), counts() }.
// onTicked(objects, forced): called at the end of every pass with the items it considered, after any version
// flips, so what draws them (src/build/batching.js) is brought in step: at once after a forced pass, on the next
// frame otherwise (#6102, src/build/syncAfterPass.js). The list is the pass's own and is refilled by the next pass.
export function createBuildLod({ camera, target, getMeshes, isSelected, onTicked = null, arrival = null, viewportHeight = () => window.innerHeight }) {
  let lastTickMs = -Infinity;
  let fullTriangleCap = MAX_FULL_DETAIL_TRIANGLES;
  let midTriangleCap = BUILD_MID_TRIANGLE_CAP;
  let protectNear = true; // e2e-only switch: false leaves only the selected items protected
  const items = [];
  const records = []; // #6102: the records `items` is filled from, one a place in the list, kept between passes
  const objects = [];
  const flips = [];
  const firstFlips = []; // #5692: products taking their first version after being drawn while it loaded
  // #4115: the sets of items that change version as one. They are worked out again only once the layout
  // has stood still for a tick (a drag changes it every tick, and the items being dragged are selected
  // and so judged on their own anyway), and each tick only reads them.
  let implicitSets = true; // e2e-only switch: false leaves loose items judged one by one (bundles stay sets)
  let sets = new Map();
  let setsSignature = null; // what `sets` was worked out from
  let lastSignature = null; // what the previous pass saw
  // #4189: the sets are worked out in slices of BUILD_SETS_SLICE_MS a tick, not in one frame; the sets in use stay
  // the previous ones until the new ones are complete, then change at once.
  let setsJob = null; // { job, signature, objects } while one is running
  // #4208: the items a finished set job has looked at. An item not in it (first load, streaming in, just pasted) has
  // not been seen by any job, so it would be judged alone and then flip when the sets arrive: it keeps what is drawn.
  let covered = new WeakSet();
  let coverEpoch = 0; // raised whenever `covered` is started afresh: a record's memory of "covered" is for one epoch
  let justCovered = null;
  let wholeIds = new Set(); // the sets held whole at full detail last pass
  const accs = new Map(); // setId -> what this pass has found out about the members it saw

  // #6098: the products whose versions have loaded and wait to be attached, nearest first. The queue keeps
  // its own order (src/build/attachQueue.js); it is told when the point looked at has moved.
  const attachQueue = createAttachQueue({
    distanceOf: (object) => object.userData.lodDistM,
    sliceMs: BUILD_LOD_SLICE_MS,
    waitShare: BUILD_ATTACH_WAIT_SHARE,
    maxSliceMs: BUILD_ATTACH_SLICE_MAX_MS,
    attach(object) {
      const scenes = object.userData.lodScenes;
      object.userData.lodScenes = undefined;
      if (!object.parent) { object.userData.lodTiersState = 'none'; return; }
      object.userData.lodTiersState = attachInstanceTiers(object, scenes) ? 'ready' : 'none';
    },
  });
  let queueOrderedAtX = NaN; // where the point looked at stood when the queue was last told it had moved
  let queueOrderedAtY = NaN;

  function requestTiers(object) {
    object.userData.lodTiersState = 'loading';
    loadTierScenes(object.userData.template).then((scenes) => {
      if (!object.parent) { object.userData.lodTiersState = 'none'; return; }
      object.userData.lodScenes = scenes;
      object.userData.lodTiersState = 'loaded';
      attachQueue.push(object);
      scheduleDrain();
    });
  }

  // The queue drains on its own short timeouts, not on frame ticks: a slow frame (a phone drawing a
  // heavy lándlet, or software GL) would otherwise leave it a few items per second, and the frames only
  // get cheap once the versions are attached. Each slice is BUILD_LOD_SLICE_MS, so nothing holds the
  // main thread (#3396).
  let drainScheduled = false;
  function scheduleDrain() {
    if (drainScheduled || attachQueue.size === 0) return;
    drainScheduled = true;
    setTimeout(() => {
      drainScheduled = false;
      attachQueue.drain();
      scheduleDrain();
    }, 0);
  }

  // #4003: what has no versions yet and does not fit the triangle budget is not drawn until they are
  // there. A held item is unready, unselected and has never been drawn; everything else draws.
  // `tiers` are the versions the budget gave each item, used to show a released item in the right one.
  function applyHoldBack(list, listItems, tiers, nowMs) {
    const candidates = [];
    list.forEach((object, i) => {
      const data = object.userData;
      if (data.lodSeenMs === undefined) data.lodSeenMs = nowMs;
      const waiting = data.lodTiersState !== 'ready' && data.lodTiersState !== 'none';
      const recent = nowMs - data.lodSeenMs <= BUILD_HOLD_MAX_MS;
      if (!waiting || !recent) { setHeld(object, false, tiers[i]); return; }
      // A selected item is always drawn, but its triangles still count against the budget, so what is
      // held back is what is left after them. It is drawn, so it stays drawn when it is deselected.
      // The near ring is not exempt while versions are still attaching (#4003): on a dense wall it is
      // most of the lándlet, 1,000 bricks and 5 million triangles in the first frames. Its nearest items
      // are drawn first, within the same budget, and the rest arrive as their versions attach, nearest
      // first (the attach queue is nearest first too).
      if (listItems[i].selected) { data.lodDrawnWaiting = true; setHeld(object, false, tiers[i]); candidates.push(i); return; }
      candidates.push(i);
    });
    const flags = holdBackUnready(candidates.map((i) => ({
      tris: listItems[i].tris, dist: listItems[i].dist, sticky: listItems[i].selected || list[i].userData.lodDrawnWaiting === true,
    })), BUILD_HOLD_BACK_TRIANGLES);
    candidates.forEach((i, k) => {
      const object = list[i];
      if (listItems[i].selected) return;
      if (flags[k]) {
        setHeld(object, true, tiers[i]);
        // The versions of a held item must be on their way, whichever tier it will end up in.
        if (object.userData.lodTiersState === undefined) requestTiers(object);
      } else {
        object.userData.lodDrawnWaiting = true;
        setHeld(object, false, tiers[i]);
      }
    });
  }

  // A held item is not drawn and cannot be tapped (a hidden object still absorbs a raycast unless its
  // own raycast says no, src/world/models.js). Letting it in shows it in the version it should be in
  // when its versions are there (so it never draws in full for a tick first), else its own model.
  function setHeld(object, held, tier = TIER_FULL) {
    const data = object.userData;
    if (!held && !data.lodHeld) return;
    if (held && data.lodHeld) return;
    data.lodHeld = held;
    if (!data.model) return;
    if (held) {
      data.model.visible = false;
      setLodChildHitTestable(data.model, false);
    } else if (data.lodTiersState === 'ready') {
      data.lodApplied = tier;
      setInstanceLodState(object, tier);
    } else {
      data.model.visible = true;
      setLodChildHitTestable(data.model, true);
    }
  }

  // #5692: why each item ended where it did in the last pass and what the mid cap below saw, for counts(): the live
  // settled figure did not move after the first mid budget went in, and a reader needs to tell "the cap saw nothing" from
  // "it cut and something put it back".
  const budgetReasons = [];
  let lastReasons = null;
  let lastMidCap = null;
  function tallyBudget(listed, reasons) {
    const byReason = {};
    for (let i = 0; i < listed.length; i++) byReason[reasons[i]] = (byReason[reasons[i]] ?? 0) + 1;
    lastReasons = byReason;
  }

  // #5692: of the groups (a set, or an item on its own) that end up mid, the nearest keep it while their mid
  // triangles fit BUILD_MID_TRIANGLE_CAP; the rest take the far version whole. A group already mid keeps its
  // place within a tenth over, so a marginal change does not flip a wall.
  function capMidTriangles(list, objs, tiers) {
    const groups = new Map();
    for (let i = 0; i < list.length; i++) {
      if (tiers[i] !== TIER_MID || list[i].selected || list[i].protected || list[i].ring) continue; // the ring is outside the mid cap (#5721)
      const key = objs[i].userData.lodSetId ?? `i${i}`;
      let g = groups.get(key);
      if (!g) { g = { members: [], tris: 0, dist: Infinity, wasMid: true }; groups.set(key, g); }
      g.members.push(i);
      g.tris += list[i].tris * MID_TRIANGLE_RATIO;
      if (list[i].dist < g.dist) g.dist = list[i].dist;
      if ((objs[i].userData.lodApplied ?? TIER_FULL) !== TIER_MID) g.wasMid = false;
    }
    let used = 0;
    let cutGroups = 0;
    let cutItems = 0;
    let candidateTriangles = 0;
    for (const g of groups.values()) candidateTriangles += g.tris;
    for (const g of [...groups.values()].sort((a, b) => a.dist - b.dist)) {
      const room = midTriangleCap * (g.wasMid ? 1 + SET_OVERFLOW_TOLERANCE : 1);
      if (used + g.tris <= room) { used += g.tris; continue; }
      for (const i of g.members) tiers[i] = TIER_FAR;
      cutGroups += 1;
      cutItems += g.members.length;
    }
    lastMidCap = { cap: midTriangleCap, groups: groups.size, candidateTriangles: Math.round(candidateTriangles), keptTriangles: Math.round(used), cutGroups, cutItems };
  }

  function update(now = performance.now(), force = false) {
    if (!force && now - lastTickMs < BUILD_LOD_INTERVAL_MS) return;
    lastTickMs = now;
    const startMs = performance.now();
    attachQueue.drain();
    // The distances the queue is ordered by are the ones this pass writes below. They change order only when
    // the point looked at moves, so the queue is told then (a metre is well inside what "nearest first" needs).
    if (!(Math.hypot(target.x - queueOrderedAtX, target.y - queueOrderedAtY) < BUILD_ATTACH_REORDER_M)) {
      queueOrderedAtX = target.x;
      queueOrderedAtY = target.y;
      attachQueue.moved();
    }
    if (justCovered) { for (const covering of justCovered) covered.add(covering); justCovered = null; }
    items.length = 0;
    objects.length = 0;
    accs.clear();
    const height = viewportHeight();
    const fov = camera.fov;
    const cameraX = camera.position.x;
    const cameraY = camera.position.y;
    const cameraZ = camera.position.z;
    const targetX = target.x;
    const targetY = target.y;
    let holdWork = 0;
    let signatureHash = 0x811c9dc5; // order-sensitive hash of every item's place, size and product (#4115)
    for (const object of getMeshes()) {
      if (!hasLodTiers(object) || !object.parent) { if (object.userData.lodHeld) setHeld(object, false); continue; }
      const data = object.userData;
      const world = object.matrixWorld.elements;
      const x = world[12];
      const y = world[13];
      const z = world[14];
      const radiusM = radiusOf(object);
      const squaredToCamera = (x - cameraX) * (x - cameraX) + (y - cameraY) * (y - cameraY) + (z - cameraZ) * (z - cameraZ);
      const px = apparentSizePx(radiusM, Math.sqrt(squaredToCamera), fov, height);
      const groundDistanceM = Math.sqrt((x - targetX) * (x - targetX) + (y - targetY) * (y - targetY));
      const inRing = isNearFullDetail(groundDistanceM, data.lodNear === true);
      data.lodNear = inRing;
      // #5692: the ring is for what the builder is working on, and a product too small on screen to tell from a
      // colour is not that. The ring is measured along the ground from the point looked at, whatever the camera's
      // distance, so from the view Build opens in (about 31 m out) it held 3,400 bricks of 7 to 13 px on the mid
      // version, outside both mid budgets: 5 million of the 6.4 million triangles of a settled frame on the
      // fleet's lándlet. Below the size at which a set's parts already take the far version (#4113) the ring
      // stops protecting a product, with that rule's own hysteresis, and it is judged like the rest of its set.
      const bigEnough = px >= (data.lodNearBig === true ? LOD_SET_FAR_ENTER_PX : LOD_SET_FAR_EXIT_PX);
      data.lodNearBig = bigEnough;
      const near = inRing && bigEnough;
      data.lodDistM = groundDistanceM;
      const selectedItem = isSelected(object);
      signatureHash = Math.imul(signatureHash ^ Math.round(x * 100), 0x01000193);
      signatureHash = Math.imul(signatureHash ^ Math.round(y * 100), 0x01000193);
      signatureHash = Math.imul(signatureHash ^ Math.round(z * 100), 0x01000193);
      signatureHash = Math.imul(signatureHash ^ Math.round(radiusM * 100), 0x01000193);
      signatureHash = Math.imul(signatureHash ^ setKeyHashOf(data), 0x01000193);
      // #5721: the ring spends the full-detail budget only on what is big enough on screen to need the full model, the
      // sizes at which a product leaves its mid version everywhere else (80 px in, 110 px out). From the opening view the
      // ring held about 234 bricks of 20 px, 1.2 of the 3.0 million triangles settled, on a version no one can tell from
      // the mid one at that size. A ring product that is smaller is no longer protected: it is judged like the rest (alone,
      // or by its set), so it takes the mid version, where its set does, instead of the full one. It stays outside the
      // mid caps (the ring is where the builder works, so it is never cut to far above LOD_SET_FAR_EXIT_PX), and is
      // protected again the moment it is big enough.
      const needsFull = px >= (data.lodNearFull === true ? LOD_MID_ENTER_PX : LOD_MID_EXIT_PX);
      data.lodNearFull = needsFull;
      const ring = protectNear && near && !selectedItem;
      const own = (protectNear && near && needsFull) || selectedItem;
      const fullTriangles = fullTrianglesOf(object);
      // The record of this place in the list is kept between passes and written over (5,873 records a pass, four
      // passes a second, were made and thrown away).
      const at = objects.length;
      let record = records[at];
      if (record === undefined) { record = { px: 0, protected: false, selected: false, ring: false, wanted: TIER_FULL, tris: 0, dist: 0, current: TIER_FULL, acc: null, tier: undefined, state: undefined, drawnWaiting: false, coveredObject: null, coveredEpoch: -1 }; records[at] = record; }
      record.px = px;
      record.protected = own;
      record.selected = selectedItem;
      record.ring = ring && !own; // in the ring but too small on screen to need the full model: judged like the rest, outside the mid caps
      record.wanted = own ? TIER_FULL : (ring ? nextSetTier(data.lodTier, px) : nextTier(data.lodTier, px));
      record.tris = fullTriangles;
      record.dist = groundDistanceM;
      record.current = data.lodApplied ?? TIER_FULL;
      // The hold-back sweep below has work only for an item not seen before, held back, or still waiting for its
      // versions; counted here, while the item's data is at hand, so a settled lándlet is not swept once more for it.
      const tiersState = data.lodTiersState;
      if (data.lodSeenMs === undefined || data.lodHeld || (tiersState !== 'ready' && tiersState !== 'none')) holdWork += 1;
      // #6102: what the sweeps after this one ask of every item, kept from here, where the item's data is at hand. On a
      // settled lándlet (nothing new, held or waiting for versions: holdWork is 0) nothing changes these between this
      // sweep and those, so they read the record and do not go back to 5,873 items' data three more times.
      record.tier = data.lodTier;
      record.state = tiersState;
      record.drawnWaiting = data.lodDrawnWaiting === true;
      record.acc = null; // what this pass finds out about its set, when it has one (below): read again by the sweeps after this one
      items.push(record);
      objects.push(object);
      // #4115: what this pass sees of the item's set, from the members that are still placed.
      const setId = data.lodSetId;
      if (setId !== undefined && sets.has(setId)) {
        let acc = accs.get(setId);
        if (!acc) {
          acc = {
            members: [], minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity,
            maxRadiusM: 0, nearestSquared: Infinity, triangles: 0, near: false, nearestGround: Infinity,
            currentTier: undefined, px: 0, whole: false,
          };
          accs.set(setId, acc);
        }
        record.acc = acc;
        acc.members.push(objects.length - 1);
        acc.minX = Math.min(acc.minX, x - radiusM); acc.maxX = Math.max(acc.maxX, x + radiusM);
        acc.minY = Math.min(acc.minY, y - radiusM); acc.maxY = Math.max(acc.maxY, y + radiusM);
        acc.minZ = Math.min(acc.minZ, z - radiusM); acc.maxZ = Math.max(acc.maxZ, z + radiusM);
        if (radiusM > acc.maxRadiusM) acc.maxRadiusM = radiusM;
        if (squaredToCamera < acc.nearestSquared) acc.nearestSquared = squaredToCamera;
        acc.triangles += fullTriangles;
        if (near) acc.near = true;
        if (groundDistanceM < acc.nearestGround) acc.nearestGround = groundDistanceM;
        // The selected item is judged on its own (it is always full, and highlighted); the set's version so far
        // is that of a member that is not selected.
        // (a member without a tier yet, one just placed, does not reset the set to plain thresholds.)
        if (!selectedItem && acc.currentTier === undefined) acc.currentTier = data.lodTier;
      }
    }
    if (records.length > objects.length) records.length = objects.length; // a record remembers the item it saw covered: none is kept for a place that is gone
    // #4115: the layout stood still for a tick: work the sets out again. (The first time, at once.)
    const signature = `${objects.length}:${signatureHash >>> 0}`;
    if (setsJob && setsJob.signature !== signature) setsJob = null; // the layout changed under it: start over
    if (signature !== setsSignature && !setsJob && (signature === lastSignature || setsSignature === null)) {
      setsJob = {
        signature,
        objects: objects.slice(),
        job: startLodSetsJob(objects, {
          hasTiers: () => true,
          groupIdOf: (object) => object.userData.groupId,
          templateKeyOf: (object) => object.userData.template?.templateId,
          positionOf: (object) => scratchSetPosition.setFromMatrixPosition(object.matrixWorld),
          radiusOf,
          implicit: implicitSets,
          idOf: (object) => object.userData.instanceId, // #6117: a loose wall keeps its set's name
        }),
      };
    }
    if (setsJob) {
      const done = stepLodSetsJob(setsJob.job, BUILD_SETS_SLICE_MS);
      if (done) {
        sets = done;
        markBatchSets(setsJob.objects, done); // #6117: with the new sets, in this step
        setsSignature = setsJob.signature;
        justCovered = setsJob.objects; // counts from the next pass: this one judged them with the sets before
        setsJob = null;
        wholeIds = new Set(); // set ids are worked out again
      }
    }
    lastSignature = signature;
    // One decision for a whole set, from its size on screen (src/shop/lodTier.js setApparentPx), and the whole
    // set is beside the builder's work when any member is: "a wall is a wall; it does not dissolve piecemeal."
    for (const acc of accs.values()) {
      if (acc.members.length < 2) continue;
      const centerX = (acc.minX + acc.maxX) / 2;
      const centerY = (acc.minY + acc.maxY) / 2;
      const centerZ = (acc.minZ + acc.maxZ) / 2;
      acc.px = setApparentPx({
        sphere: { radiusM: 0.5 * Math.hypot(acc.maxX - acc.minX, acc.maxY - acc.minY, acc.maxZ - acc.minZ) },
        centerDistanceM: Math.hypot(centerX - camera.position.x, centerY - camera.position.y, centerZ - camera.position.z),
        maxMemberRadiusM: acc.maxRadiusM,
        nearestMemberDistanceM: Math.sqrt(acc.nearestSquared),
        fullTriangles: acc.triangles,
      }, camera.fov, height);
    }
    // The sets beside the builder's work stay whole at full detail, nearest first, while they and the selected
    // items fit the triangle cap together. A set that does not fit is not held whole: its members within the ring
    // stay protected one by one (as before sets) and the rest of it drops as one part.
    // Hysteresis, as the ring has (10 m in, 13 m out): a set that was held whole last pass keeps its place first and
    // stays whole while it fits within the cap plus a tenth, and a set not held whole needs the cap itself. So two
    // sets that do not both fit cannot swap places as the target moves a few centimetres, or when a selection
    // changes the room a little.
    let wholeUsed = 0;
    for (const item of items) if (item.selected && item.tris > 0) wholeUsed += item.tris;
    const wholeNow = new Set();
    if (protectNear) {
      const near = [...accs.entries()].filter(([, acc]) => acc.members.length >= 2 && acc.near)
        .sort(([idA, a], [idB, b]) => (wholeIds.has(idB) - wholeIds.has(idA)) || (a.nearestGround - b.nearestGround));
      for (const [id, acc] of near) {
        const room = wholeIds.has(id) ? fullTriangleCap * (1 + SET_OVERFLOW_TOLERANCE) : fullTriangleCap;
        if (wholeUsed + acc.triangles > room) continue;
        wholeUsed += acc.triangles;
        acc.whole = true;
        wholeNow.add(id);
      }
    }
    wholeIds = wholeNow;
    for (const acc of accs.values()) {
      if (acc.members.length < 2) continue;
      for (const index of acc.members) {
        const entry = items[index];
        entry.px = acc.px;
        if (acc.whole) { entry.protected = true; entry.ring = false; }
        entry.wanted = entry.protected ? TIER_FULL : nextSetTier(acc.currentTier, acc.px) // #4113: a set takes the far version only where its parts are tiny, as in Shop;
      }
    }
    // The budget spends the triangle cap nearest first and does not know of sets. The selected items and the
    // sets held whole are served first (they already fit the cap together, above), then everything else by
    // its distance, so a selection is never pushed out by a wall beside it and the cap still holds for all.
    for (let i = 0; i < items.length; i++) {
      if (items[i].selected || items[i].acc?.whole) items[i].dist -= 1e6;
    }
    const tiers = budgetedTiers(items, undefined, undefined, fullTriangleCap, budgetReasons);
    tallyBudget(items, budgetReasons);
    for (let i = 0; i < items.length; i++) {
      if (items[i].selected || items[i].acc?.whole) items[i].dist += 1e6;
    }
    // A set that is not held whole: the members the budget kept full stay full, as they do for a loose wall (it
    // serves the nearest first), and the part the budget cut takes the cheapest version it gave any of them, so
    // the far part is on one version. Hysteresis: a set drawn full that the budget cuts by no more than a tenth
    // of its cost stays full, so a marginal overflow from some other item does not flip a whole wall.
    for (const acc of accs.values()) {
      if (acc.members.length < 2) continue;
      if (acc.whole) { for (const index of acc.members) tiers[index] = TIER_FULL; continue; }
      let tier = TIER_FULL;
      let cutTriangles = 0;
      for (const index of acc.members) {
        const item = items[index];
        if (item.selected || item.protected || item.ring || tiers[index] === TIER_FULL) continue;
        if (TIER_COST[tiers[index]] > TIER_COST[tier]) tier = tiers[index];
        cutTriangles += item.tris;
      }
      if (acc.currentTier === TIER_FULL && cutTriangles <= acc.triangles * SET_OVERFLOW_TOLERANCE) tier = TIER_FULL;
      for (const index of acc.members) {
        if (!items[index].selected && !items[index].protected && !items[index].ring && tiers[index] !== TIER_FULL) tiers[index] = tier;
      }
    }
    capMidTriangles(items, objects, tiers);
    // #4208: an item no finished set job has looked at yet keeps the version it is drawn at (a selected item is
    // always served by the budget, above, and is never held). It is let go after BUILD_SETS_HOLD_MAX_MS, so a
    // layout that keeps changing under the jobs cannot pin items at full detail past the cap for long, and on
    // the way in the #4003 hold-back still keeps what does not fit the budget undrawn.
    const judged = tiers.slice(); // what each item would be without the hold: its memory for the next pass's hysteresis
    // (#6102: an item a job has covered stays covered until `covered` is started afresh, so the record of its place
    // remembers it, for that item and that epoch, and the set is not asked about every item on every pass.)
    for (let i = 0; i < objects.length; i++) {
      const record = items[i];
      if (record.selected) continue;
      const object = objects[i];
      if (record.coveredObject === object && record.coveredEpoch === coverEpoch) continue;
      if (covered.has(object)) { record.coveredObject = object; record.coveredEpoch = coverEpoch; continue; }
      const data = object.userData;
      if (now - (data.lodSeenMs ?? now) > BUILD_SETS_HOLD_MAX_MS) continue;
      tiers[i] = data.lodApplied ?? TIER_FULL;
    }
    if (holdWork > 0) applyHoldBack(objects, items, tiers, now);
    flips.length = 0;
    firstFlips.length = 0;
    // A set whose members are not all ready to change (a versions still loading) waits, so it never shows two
    // versions for as long as that takes.
    // #6102: with no hold-back work every item's versions are there (or it has none to have), so no set is blocked, no
    // versions are asked for, and what the first sweep read of an item still stands: the two sweeps below read the
    // record, and write to the item only what changed.
    const settled = holdWork === 0;
    const blocked = new Set();
    if (!settled) {
      for (let i = 0; i < objects.length; i++) {
        const state = objects[i].userData.lodTiersState;
        const setId = objects[i].userData.lodSetId;
        if (setId !== undefined && !items[i].selected && state !== 'ready' && state !== 'none' && tiers[i] !== TIER_FULL) blocked.add(setId);
      }
    }
    for (let i = 0; i < objects.length; i++) {
      const object = objects[i];
      const tier = tiers[i];
      if (settled) {
        const record = items[i];
        if (record.tier !== judged[i]) object.userData.lodTier = judged[i];
        if (record.state !== 'ready') continue;
        if (tier === record.current) { if (judged[i] === tier && record.drawnWaiting) object.userData.lodDrawnWaiting = false; continue; } // (kept by the #4208 hold: not yet its version)
      } else {
        object.userData.lodTier = judged[i];
        if (judged[i] !== TIER_FULL && object.userData.lodTiersState === undefined) requestTiers(object);
        if (object.userData.lodTiersState !== 'ready') continue;
        if (tier === (object.userData.lodApplied ?? TIER_FULL)) { if (judged[i] === tier) object.userData.lodDrawnWaiting = false; continue; } // (kept by the #4208 hold: not yet its version)
      }
      // #5692: a product drawn from its own model while its versions loaded takes its version as soon as they are there,
      // as one that waited undrawn does when it is let in. Its set is still waiting for the other members' versions, and
      // waiting with it meant standing at full detail until the last of them arrived: on the fleet's lándlet the way in
      // drew up to 29 million triangles a frame for half a minute (measured live), because what is ready no longer counts
      // against the way in's budget and the next 1.2 million triangles were let in behind it.
      // They are taken apart from the other changes: a pass that is out of its slice stops between sets, and on a heavy
      // way in every pass is out of its slice, so only the first set's ready products were served and the rest stood at
      // full (the fleet's lándlet, eight sets: still 21.8 million triangles at the peak after the first fix).
      if (object.userData.lodDrawnWaiting === true) { firstFlips.push(i); continue; }
      if (object.userData.lodSetId !== undefined && !items[i].selected && blocked.has(object.userData.lodSetId)) continue;
      flips.push(i);
    }
    // The biggest on screen first, a set's members together. A set changes in one pass, whole, even if that
    // runs past the slice (flipping a member is a visibility toggle, measured at well under a millisecond per
    // hundred), because a half-changed set is the edge this exists to remove; the slice is checked between sets.
    // First versions are not rationed by the slice: each is a visibility toggle, and leaving one for a later pass costs a
    // full model drawn every frame until then.
    for (const i of firstFlips) {
      const object = objects[i];
      object.userData.lodApplied = tiers[i];
      object.userData.lodDrawnWaiting = false;
      setInstanceLodState(object, tiers[i]);
      window.__buildLodFlipCount = (window.__buildLodFlipCount ?? 0) + 1;
    }
    flips.sort((a, b) => (items[b].px - items[a].px)
      || ((objects[a].userData.lodSetId ?? '') < (objects[b].userData.lodSetId ?? '') ? -1 : (objects[a].userData.lodSetId ?? '') > (objects[b].userData.lodSetId ?? '') ? 1 : 0)
      || (items[a].dist - items[b].dist));
    for (let k = 0; k < flips.length; k++) {
      const i = flips[k];
      const object = objects[i];
      object.userData.lodApplied = tiers[i];
      object.userData.lodDrawnWaiting = false;
      setInstanceLodState(object, tiers[i]);
      window.__buildLodFlipCount = (window.__buildLodFlipCount ?? 0) + 1; // e2e counts tier changes
      const setId = object.userData.lodSetId;
      const lastOfRun = k + 1 >= flips.length || setId === undefined || objects[flips[k + 1]].userData.lodSetId !== setId || items[i].selected;
      if (lastOfRun && performance.now() - startMs > BUILD_LOD_SLICE_MS * 2) break;
    }
    // #4003: what was let in this pass from the first load's hold resolves out of fog together.
    if (arrival) {
      const arriving = objects.filter((object) => object.userData.lodArrive && !object.userData.lodHeld);
      if (arriving.length > 0) {
        for (const object of arriving) object.userData.lodArrive = false;
        arrival.start(arriving);
      }
    }
    onTicked?.(objects, force);
  }

  // How many items are drawn in each version now (only items that have versions attached).
  function counts() {
    const out = { full: 0, mid: 0, far: 0, withoutVersions: 0, held: 0, budget: { byReason: lastReasons, midCap: lastMidCap } };
    for (const object of getMeshes()) {
      if (object.userData.lodHeld) out.held += 1;
      if (object.userData.lodTiersState !== 'ready') { out.withoutVersions += 1; continue; }
      out[object.userData.lodApplied ?? TIER_FULL] += 1;
    }
    return out;
  }

  // #4003: an item that arrives while a lándlet is first loading waits, undrawn, for the next pass to
  // decide whether the budget has room for it. Items arrive in bursts between the quarter-second passes
  // (1,400 bricks in one frame), and a burst drawn before a pass is a whole wall at full detail. The pass
  // lets it in at once when it fits or has no versions to wait for.
  function holdNew(object) {
    if (!hasLodTiers(object) || !object.userData.model) return;
    object.userData.lodArrive = true; // #4003: let in later, it arrives through fog; a placement never comes here
    setHeld(object, true);
  }

  return {
    update,
    counts,
    holdNew,
    setMidTriangleCap(triangles) { midTriangleCap = triangles ?? BUILD_MID_TRIANGLE_CAP; },
    setFullTriangleCap(triangles) { fullTriangleCap = triangles ?? MAX_FULL_DETAIL_TRIANGLES; },
    setProtectNear(on) { protectNear = on !== false; },
    // #4115: e2e-only switch for the grouping of loose items; the sets are worked out again on the next pass.
    setImplicitSets(on) { implicitSets = on !== false; setsSignature = null; setsJob = null; covered = new WeakSet(); coverEpoch += 1; justCovered = null; },
    setCount() { return sets.size; },
    // #4208: a new lándlet or a return to Build starts as a first load: nothing has been looked at by a set job.
    reset() { records.length = 0; sets = new Map(); setsSignature = null; lastSignature = null; setsJob = null; wholeIds = new Set(); covered = new WeakSet(); coverEpoch += 1; justCovered = null; },
  };
}
