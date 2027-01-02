// #3929 (follows the level of detail in src/build/lod.js): draw calls in Build.
//
// After level of detail a wall of 1,650 bricks is a few hundred thousand triangles but still about
// 1,300 draw calls, one per item, because every item is its own Object3D with its own meshes. Shop
// answered this with instanced batches (src/shop/instancedBatches.js); Build cannot swap an item's
// object for a handle, because selection, the gizmos, undo and about sixty other places hold the
// item's own object. So this leaves every item exactly as it is and changes only what draws it:
//   - Items that look the same (same template, same scale, same version shown) and that the builder
//     is not working on are drawn by ONE InstancedMesh per part, one matrix per item.
//   - The item's own copy of that version stays in the scene with `visible = false`. A tap still hits
//     it (three.js's raycaster does not look at `visible`), so selecting, moving, deleting and undo
//     find the same object as before.
//   - Selected products are never batched. The moment an item is selected or deleted `releaseNow` zeroes
//     its instance and shows its own copy, so a drag starts on the real object with nothing left
//     behind; the next tick rebuilds the batch without it.
//   - Items near the orbit target are batched too (they are drawn in full, identically): the batch
//     is what makes a dense wall cheap where the builder works.
// Runs at the end of every level-of-detail tick, so a version flip and the batch it moves into happen
// in the same synchronous step and no frame draws both.
//
// #4115 (part 2): a change of version dissolves instead of swapping in one frame, as it does in Shop
// (src/shop/batchCrossfade.js, #4093; the dissolve itself is shared, src/shop/arrivalEffect.js). When a
// tick moves items from one group into a group of another version, the OLD group's meshes are kept drawing
// while the NEW group's meshes dissolve in over them (a discard-based dissolve: no transparency, no
// sorting), and the old ones are given back when it ends. Both versions draw for the length of a fade,
// so the work is bounded exactly as Shop's is (cohorts, meshes and triangles in flight; the same
// constants); under reduced motion, or when a change could never fit (over a bound on its own, or nothing running
// to make room), it swaps at once as it always did. #4235: a change the bounds cannot take YET waits for the
// running fades to end (the old version keeps drawing, the new groups are taken back, tried again on the next tick,
// biggest first), as Shop's placements do since #4113; it swaps at once only when no fade has been admitted for
// BATCH_CROSSFADE_MAX_WAIT_MS. `hardSwapCount` counts what still changed in one frame. An item
// that is selected or deleted while a fade runs is zeroed in the old group too (releaseNow), so nothing
// is left behind under a drag.
import * as THREE from 'three';
import { batchKey, MIN_BATCH_SIZE } from '../shop/instanceBatching.js';
import { TIER_FULL, TIER_MID, TIER_FAR } from '../shop/lodTier.js';
import { createArrivalDissolve } from '../shop/arrivalEffect.js';
import { refreshRestingParts } from '../world/restingParts.js';
import { BATCH_CROSSFADE_MS, BATCH_CROSSFADE_MAX_COHORTS, BATCH_CROSSFADE_MAX_TRANSIENT_MESHES, BATCH_CROSSFADE_MAX_TRIANGLES, BATCH_CROSSFADE_MAX_WAIT_MS } from '../shop/batchCrossfade.js';

// A batch is culled as a whole, so one batch for a whole wall is drawn while any of it is in view.
// Items are grouped by the square of the ground they stand on (identical items in one square share a
// batch), so a batch whose square is off screen is skipped. Measured on the 1,690-item heavy lándlet.
export const BATCH_CELL_M = 16;

const scratch = new THREE.Matrix4();
const inverse = new THREE.Matrix4();

// The subtree that draws the version an item is showing now.
export function shownRoot(object) {
  const shown = object.userData.lodShown ?? TIER_FULL;
  if (shown === TIER_MID || shown === TIER_FAR) {
    const root = object.userData.lodTiers?.[shown];
    if (root) return root;
  }
  return object.userData.model ?? null;
}

// The drawable parts of a subtree: geometry, material and where the mesh sits relative to the item.
function partsOf(object, root) {
  object.updateMatrixWorld(true);
  inverse.copy(object.matrixWorld).invert();
  const parts = [];
  root.traverse((child) => {
    if (!child.isMesh || child.isSkinnedMesh || child.isInstancedMesh) return;
    parts.push({
      geometry: child.geometry,
      material: child.material,
      matrix: new THREE.Matrix4().multiplyMatrices(inverse, child.matrixWorld),
      castShadow: child.castShadow,
      receiveShadow: child.receiveShadow,
    });
  });
  return parts;
}

// #6096: does each member's world matrix still equal the one stored for it? The stored array is float32, so a member's
// float64 elements are rounded the same way before the compare (what Matrix4.toArray into a Float32Array did), and a tick
// on which nothing moved builds no array at all.
function sameWorld(members, stored) {
  if (!stored || stored.length !== members.length * 16) return false;
  for (let i = 0, at = 0; i < members.length; i++) {
    const e = members[i].matrixWorld.elements;
    for (let j = 0; j < 16; j++, at++) if (Math.fround(e[j]) !== stored[at]) return false;
  }
  return true;
}

function worldArray(members) {
  const matrices = new Float32Array(members.length * 16);
  members.forEach((member, index) => member.matrixWorld.toArray(matrices, index * 16));
  return matrices;
}

// The subtree a batch would draw an item from, or null when the item cannot be batched now.
function eligibleRoot(object, isSelected) {
  const data = object.userData;
  if (!object.parent || !data.template || !data.model) return null;
  if (isSelected(object)) return null;
  if (data.lodHeld) return null; // #4003: waiting for its versions, not drawn at all
  if (data.lodArriving) return null; // #4003: its own materials are dissolving in; batched once it has arrived
  return shownRoot(object);
}

function sameElements(elements, stored) {
  if (!stored) return false;
  for (let i = 0; i < 16; i++) if (elements[i] !== stored[i]) return false;
  return true;
}

// scene: where the instanced meshes go. getMeshes(): the placed items. isSelected(mesh).
// minBatchSize: groups smaller than this stay as they are.
function meshTriangles(mesh) {
  const index = mesh.geometry.index;
  const perInstance = index ? index.count / 3 : (mesh.geometry.attributes?.position?.count ?? 0) / 3;
  return perInstance * mesh.count;
}

function readReducedMotion() {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function createBuildBatching({
  scene, isSelected, minBatchSize = MIN_BATCH_SIZE,
  createDissolve = (root) => createArrivalDissolve(root, { uniformName: 'uTierFadeLevel' }),
  clock = () => performance.now(),
  durationMs = BATCH_CROSSFADE_MS,
  maxCohorts = BATCH_CROSSFADE_MAX_COHORTS,
  maxTransientMeshes = BATCH_CROSSFADE_MAX_TRANSIENT_MESHES,
  maxTriangles = BATCH_CROSSFADE_MAX_TRIANGLES,
  maxWaitMs = BATCH_CROSSFADE_MAX_WAIT_MS,
  reducedMotion = readReducedMotion,
  quiet = true, // tests only: false runs every sync in full, the reference the quiet path is compared with
}) {
  // key -> { members: Object3D[], roots: Object3D[], matrices: Float32Array, meshes: InstancedMesh[] }
  const groups = new Map();
  const slots = new Map(); // item -> { group, index }, rewritten by a sync that made, replaced or removed a group
  // #6096: the text of each item's batch key and group key, kept while what they are made of is unchanged (a brick's
  // template, crop, scale, flags, version and ground square change rarely; the sync runs four times a second).
  const keyCache = new WeakMap(); // item -> { template, crop, scale, sign, calendar, key, shown, cx, cy, full }
  let fadesStarted = 0;
  // #4235: changes that wait for room. key of the NEW group -> { members, roots, matrices, epoch, cohorts, old, since }:
  // what was tried last and not admitted. While the room has not changed (no fade ended, the same number running) and
  // the same items stand in the same places, the next tick does not build it again: the answer would be the same.
  let waiting = new Map();
  let nextWaiting = new Map();
  let roomEpoch = 0; // moves every time a fade ends: room may have opened
  let deferrals = 0;
  let hardSwaps = 0; // #4235: items whose group changed version in one frame (no fade): the cap, a limit or reduced motion said so
  const cohorts = new Set(); // #4115: fades in flight: { dissolve, entering: group[], leaving: group[], startMs }
  let enabled = true;
  // #6096, second part: what the last full sync saw of every item it was given. On the fleet's lándlet (5,873 bricks, all
  // on their far version, nothing moving) a sync cost about 60 ms at phone speed four times a second, all of it spent
  // finding out that nothing had changed: each member's world matrix worked out again, sixteen numbers a member compared,
  // the keys filed in maps, the slots copied. A pass now first reads, for each item in order, only what a sync's outcome
  // depends on (is it the same item, can it be batched, which subtree it shows, the product fields its key is made of,
  // its own position, turn and scale, where its parent stands, and that its own copy is still hidden), and returns when
  // all of it is as the last sync left it. (Since #6102 a change no longer runs the whole sync either: see `lists` below.)
  // A change waiting for room is time's business (it is tried again as fades end), so a pass is never quiet while one
  // waits: the groups that wait are looked at again (since #6102 only those, see `lists` below).
  // #6102: a fade in flight is not: with nothing waiting, a full sync during a fade or after its end finds the same
  // groups and starts nothing, so the pass that follows a change of version is quiet again. (A fade used to cost three
  // whole syncs, the one that started it, one while it ran and one after it ended, about 55 ms each at phone speed on
  // 5,800 bricks, and the last two changed nothing.)
  let seenValid = false;
  let seenCount = 0;
  let seenObjects = [];
  let seenRoots = []; // the subtree each item showed; null when it could not be batched
  let seenBatched = []; // whether a group draws it
  let seenParents = [];
  let seenProduct = []; // five entries an item: template, crop, scale, sign, calendar
  let seenShown = [];
  const seenSet = [];
  let seenPose = new Float64Array(0); // ten numbers an item: position, quaternion, scale
  const seenParentWorld = new Map(); // parent -> its world matrix then
  let quietSyncs = 0;

  // #6102, the sync's second half: a change is followed group by group. The pass above used to answer only "did anything
  // change?", and any change ran the whole sync: every item's root, key and matrix again, every group checked member by
  // member, 45 to 70 ms at phone speed on the fleet's lándlet, on about half the passes of a zoom (different sets cross
  // their sizes on different passes) and on the pass after every tap that selects something. It now answers "which
  // items changed?". The items are kept filed under their group keys between syncs (`lists`), a changed item is moved
  // from the key it was filed under to the one it belongs under now, and only the groups of those keys are looked at
  // again, by the same code as before. Anything the pass cannot place item by item still runs the whole sync: another
  // list, an item under another parent or a parent that moved, the batching switched off or on. While a change waits
  // for room, the groups that wait are looked at again on every pass, with the groups of whatever else changed. (Run with `quiet: false`, every sync is whole: the reference the tests compare the rest with.)
  let lists = new Map(); // group key -> the places (ascending) in the list of the items filed under it
  let seenFull = []; // the key each item is filed under; null when under none
  let nowRoots = []; // this sync: the subtree a batch would draw each item from; null when it cannot be batched now
  const dirty = []; // this sync: the places of the items that differ from what was remembered
  let partialSyncs = 0;

  // The items that differ from what the last sync remembered, as places in the list: empty when nothing changed, null
  // when everything has to be looked at.
  function changes(objects) {
    if (!quiet || !seenValid) return null;
    const count = objects.length;
    if (count !== seenCount) return null;
    dirty.length = 0;
    let checkedParent = null;
    for (let i = 0; i < count; i++) {
      const object = objects[i];
      if (object !== seenObjects[i]) return null;
      const data = object.userData;
      const root = eligibleRoot(object, isSelected);
      nowRoots[i] = root;
      if (root !== seenRoots[i]) { dirty.push(i); continue; }
      if (root === null) {
        if (data.batchRoot) dirty.push(i); // still hidden for a group it has left: it is given back
        continue;
      }
      const at5 = i * 5;
      if (seenProduct[at5] !== data.template || seenProduct[at5 + 1] !== data.crop || seenProduct[at5 + 2] !== data.scale
        || seenProduct[at5 + 3] !== data.isCommunitySign || seenProduct[at5 + 4] !== data.isCommunityCalendar) { dirty.push(i); continue; }
      if (seenShown[i] !== (data.lodShown ?? TIER_FULL)) { dirty.push(i); continue; }
      if (seenSet[i] !== data.batchSet) { dirty.push(i); continue; } // #6117: its wall was given a batch of its own, or lost it
      if (seenBatched[i]) {
        // #6102: only the item is read, not the copy under it. A batch draws an item that is itself hidden
        // (restsInBatch), so the renderer stops at the item and a copy under it that something showed again is not
        // drawn; the item shown again is what would draw it twice. Reading `visible` on every copy was about a third
        // of this scan at phone speed on 5,880 products: a cold object for each product.
        if (data.batchRoot !== root || object.visible) { dirty.push(i); continue; } // the item was shown again: its group hides it
      } else if (data.batchRoot) { dirty.push(i); continue; }
      const parent = object.parent;
      if (parent !== seenParents[i] || !object.matrixAutoUpdate) return null;
      if (parent !== checkedParent) {
        if (!sameElements(parent.matrixWorld.elements, seenParentWorld.get(parent))) return null;
        checkedParent = parent;
      }
      const at = i * 10;
      const p = object.position;
      const q = object.quaternion;
      const k = object.scale;
      if (seenPose[at] !== p.x || seenPose[at + 1] !== p.y || seenPose[at + 2] !== p.z
        || seenPose[at + 3] !== q.x || seenPose[at + 4] !== q.y || seenPose[at + 5] !== q.z || seenPose[at + 6] !== q.w
        || seenPose[at + 7] !== k.x || seenPose[at + 8] !== k.y || seenPose[at + 9] !== k.z) dirty.push(i);
    }
    return dirty;
  }

  // What a sync saw of one item (its root is in nowRoots), for the next pass to compare with. False when the item
  // cannot be watched this way.
  function rememberOne(objects, i) {
    const object = objects[i];
    const data = object.userData;
    const root = nowRoots[i];
    seenObjects[i] = object;
    seenRoots[i] = root;
    if (root === null) return true;
    // An item that keeps its own matrix by hand is read through that matrix, which this does not watch: never skip.
    if (!object.matrixAutoUpdate) return false;
    const at5 = i * 5;
    seenProduct[at5] = data.template;
    seenProduct[at5 + 1] = data.crop;
    seenProduct[at5 + 2] = data.scale;
    seenProduct[at5 + 3] = data.isCommunitySign;
    seenProduct[at5 + 4] = data.isCommunityCalendar;
    seenShown[i] = data.lodShown ?? TIER_FULL;
    seenSet[i] = data.batchSet;
    seenBatched[i] = slots.has(object);
    const parent = object.parent;
    seenParents[i] = parent;
    if (!sameElements(parent.matrixWorld.elements, seenParentWorld.get(parent))) seenParentWorld.set(parent, Float64Array.from(parent.matrixWorld.elements));
    const at = i * 10;
    const p = object.position;
    const q = object.quaternion;
    const k = object.scale;
    seenPose[at] = p.x; seenPose[at + 1] = p.y; seenPose[at + 2] = p.z;
    seenPose[at + 3] = q.x; seenPose[at + 4] = q.y; seenPose[at + 5] = q.z; seenPose[at + 6] = q.w;
    seenPose[at + 7] = k.x; seenPose[at + 8] = k.y; seenPose[at + 9] = k.z;
    return true;
  }

  // After a whole sync: what it saw of every item.
  function remember(objects) {
    const count = objects.length;
    seenValid = false;
    seenCount = count;
    seenObjects.length = count;
    seenRoots.length = count;
    seenBatched.length = count;
    seenParents.length = count;
    seenShown.length = count;
    seenSet.length = count;
    seenProduct.length = count * 5;
    if (seenPose.length < count * 10) seenPose = new Float64Array(count * 10);
    seenParentWorld.clear();
    for (let i = 0; i < count; i++) if (!rememberOne(objects, i)) return;
    seenValid = true;
  }

  function dispose(group) {
    for (const mesh of group.meshes) {
      scene.remove(mesh);
      mesh.dispose();
    }
  }

  const zero = new THREE.Matrix4().makeScale(0, 0, 0);

  // At once, without waiting for the next tick: the item draws itself and its instance stops drawing.
  function releaseNow(object) {
    for (const cohort of cohorts) {
      for (const group of cohort.leaving) {
        const at = group.members.indexOf(object);
        if (at < 0) continue;
        for (const mesh of group.meshes) {
          mesh.setMatrixAt(at, zero);
          mesh.instanceMatrix.needsUpdate = true;
        }
      }
    }
    const slot = slots.get(object);
    if (slot) {
      for (const mesh of slot.group.meshes) {
        mesh.setMatrixAt(slot.index, zero);
        mesh.instanceMatrix.needsUpdate = true;
      }
      slots.delete(object);
      slot.group.members[slot.index] = null; // the next sync sees the group changed and rebuilds it
    }
    unhide(object);
    // (The next pass finds the item changed, selected or no longer hidden, and looks at its group again.)
  }

  function unhide(object) {
    const root = object.userData.batchRoot;
    object.userData.batchRoot = undefined;
    if (object.restsInBatch) object.visible = true; // #6102: the item itself was left out of the renderer's walk so it is walked again
    object.restsInBatch = false; // #6102: draws itself again, so the scene's pass keeps it current again
    if (!root) return;
    if (object.userData.lodHeld) return; // #4003: a held item stays undrawn until it is let in
    // Drawn as itself again if the version it hid is still the one it shows (a version the item has
    // since left was already hidden by the level of detail pass).
    if (shownRoot(object) === root) root.visible = true;
  }

  function finishCohort(cohort) {
    roomEpoch += 1; // room may have opened: a change that waits is tried again (nothing is skipped while one waits)
    cohort.dissolve.restore();
    for (const group of cohort.leaving) dispose(group);
    cohorts.delete(cohort);
  }

  // Every frame: the incoming versions rise, and a fade that has run its length gives back what it held.
  function update(now = clock()) {
    for (const cohort of [...cohorts]) {
      const level = (now - cohort.startMs) / durationMs;
      if (level >= 1) finishCohort(cohort);
      else cohort.dissolve.setLevel(level);
    }
  }

  function inFlight() {
    let meshes = 0;
    let triangles = 0;
    for (const cohort of cohorts) {
      for (const group of [...cohort.entering, ...cohort.leaving]) {
        meshes += group.meshes.length;
        for (const mesh of group.meshes) triangles += meshTriangles(mesh);
      }
    }
    return { meshes, triangles };
  }

  // The text of the key of the group an item belongs in now (its product, the version it shows, the square of ground it
  // stands on, and its wall when the wall is large), or null when its product is never batched. Its world matrix must be
  // up to date.
  function fullKeyOf(object) {
    const data = object.userData;
    const shown = data.lodShown ?? TIER_FULL;
    const e = object.matrixWorld.elements;
    const cx = Math.floor(e[12] / BATCH_CELL_M);
    const cy = Math.floor(e[13] / BATCH_CELL_M);
    let seen = keyCache.get(object);
    if (!seen || seen.template !== data.template || seen.crop !== data.crop || seen.scale !== data.scale
      || seen.sign !== data.isCommunitySign || seen.calendar !== data.isCommunityCalendar) {
      const key = batchKey({ crop: data.crop, scale: data.scale, isCommunitySign: data.isCommunitySign, isCommunityCalendar: data.isCommunityCalendar }, data.template);
      seen = { template: data.template, crop: data.crop, scale: data.scale, sign: data.isCommunitySign, calendar: data.isCommunityCalendar, key, shown: null, cx: null, cy: null, full: null };
      keyCache.set(object, seen);
    }
    if (seen.key === null) return null;
    // #6117: a large wall (userData.batchSet, written by the version pass when the sets are worked out: src/build/lod.js)
    // has batches of its own. A set changes version as one, so cut by set a wall that changes version builds its own
    // batches and nobody else's; cut only by product, version and square, every wall of that product in the square was
    // taken out of one batch and put into another, and both were built again whole. An item with no such set shares
    // the batch of its product, version and square as before.
    const set = data.batchSet;
    if (seen.full === null || seen.shown !== shown || seen.cx !== cx || seen.cy !== cy || seen.set !== set) {
      seen.shown = shown; seen.cx = cx; seen.cy = cy; seen.set = set;
      seen.full = `${seen.key}|${shown}|${cx},${cy}|${set ?? ''}`;
    }
    return seen.full;
  }

  // The key an item is filed under now. #6094: only the item's own world matrix is worked out, not its whole tree (its
  // model and both cheaper versions, 21 objects for a brick). #6102: an item a batch draws is not visited by the scene's
  // pass (restsInBatch), so its matrix is brought up to date here, before the square of ground it stands on is read from
  // it, and its parts, the hidden copy it is picked by among them, are brought under that matrix when it is not the one
  // they stand under.
  function keyNow(object, root) {
    if (!enabled || root === null) return null;
    object.updateWorldMatrix(false, false);
    refreshRestingParts(object);
    return fullKeyOf(object);
  }

  function sync(objects) {
    const changed = changes(objects);
    if (changed !== null && changed.length === 0 && waiting.size === 0) { quietSyncs += 1; return; }
    seenValid = false;
    if (changed === null) {
      // Everything: each item filed afresh, every group looked at.
      const count = objects.length;
      lists = new Map();
      nowRoots.length = count;
      seenFull.length = count;
      for (let i = 0; i < count; i++) {
        const object = objects[i];
        const root = eligibleRoot(object, isSelected);
        nowRoots[i] = root;
        const full = keyNow(object, root);
        seenFull[i] = full;
        if (full === null) continue;
        let list = lists.get(full);
        if (!list) { list = []; lists.set(full, list); }
        list.push(i);
      }
      apply(objects, null);
      return;
    }
    // Some items: each is moved from the key it was filed under to the one it belongs under now, and the groups of
    // those keys are looked at again.
    partialSyncs += 1;
    const keys = new Set();
    const out = new Map(); // key -> the places that leave its list
    const into = new Map(); // key -> the places that enter it, ascending (the changed places are in list order)
    for (const i of changed) {
      const full = keyNow(objects[i], nowRoots[i]);
      const was = seenFull[i];
      if (was !== full) {
        if (was !== null) {
          let gone = out.get(was);
          if (!gone) { gone = new Set(); out.set(was, gone); }
          gone.add(i);
        }
        if (full !== null) {
          let come = into.get(full);
          if (!come) { come = []; into.set(full, come); }
          come.push(i);
        }
        seenFull[i] = full;
      }
      if (was !== null) keys.add(was);
      if (full !== null) keys.add(full);
    }
    // Each list that lost or gained places is written once, in order (a wall of hundreds changing version is hundreds
    // of places leaving one list and entering another).
    for (const key of keys) {
      const gone = out.get(key);
      const come = into.get(key);
      if (!gone && !come) continue;
      const next = [];
      let c = 0;
      for (const i of lists.get(key) ?? []) {
        if (gone && gone.has(i)) continue;
        while (come && c < come.length && come[c] < i) next.push(come[c++]);
        next.push(i);
      }
      while (come && c < come.length) next.push(come[c++]);
      if (next.length === 0) lists.delete(key); else lists.set(key, next);
    }
    // #6102: a change that waits for room is time's business: it is tried again on every pass, as fades end. Its own
    // group and the old groups it keeps drawing are looked at again; nothing else is (the whole sync used to run on every
    // pass while anything waited, and on the fleet's lándlet a zoom spends most of its passes waiting).
    for (const [key, attempt] of waiting) {
      keys.add(key);
      for (const was of attempt.old) keys.add(was.key);
    }
    apply(objects, keys);
  }

  // Brings the groups of these keys (all of them when keys is null) in step with the items filed under them.
  function apply(objects, keys) {
    const whole = keys === null;
    const leaving = []; // groups this sync replaces or removes: given back now, or kept for a fade
    const created = []; // groups this sync draws that did not exist before
    const kept = new Set();
    const heldOld = new Set(); // old groups a waiting change keeps drawing: not to be given back below
    nextWaiting = new Map();
    // In the order of each key's first item in the list, which is the order the whole sync files them in.
    const ordered = [];
    for (const key of (whole ? lists.keys() : keys)) {
      const list = lists.get(key);
      if (list && list.length >= minBatchSize) ordered.push(key);
    }
    if (!whole) ordered.sort((a, b) => lists.get(a)[0] - lists.get(b)[0]);
    for (const key of ordered) {
      const places = lists.get(key);
      const members = places.map((i) => objects[i]);
      const roots = places.map((i) => nowRoots[i]);
      const attempt = waiting.get(key);
      if (attempt && attempt.epoch === roomEpoch && attempt.cohorts === cohorts.size
        && clock() - attempt.since <= maxWaitMs
        && attempt.members.length === members.length
        && attempt.members.every((member, index) => member === members[index] && attempt.roots[index] === roots[index])
        && sameWorld(members, attempt.matrices)
        && attempt.old.every((was) => groups.get(was.key) === was)) {
        // Still waiting, nothing changed: the old groups keep drawing, nothing is built.
        nextWaiting.set(key, attempt);
        for (const was of attempt.old) heldOld.add(was);
        for (let i = 0; i < members.length; i++) {
          members[i].userData.batchRoot = roots[i];
          roots[i].visible = false;
          members[i].restsInBatch = true;
          members[i].visible = false; // #6102: the renderer stops at the item instead of walking into its hidden versions
        }
        continue;
      }
      const old = groups.get(key);
      const unchanged = old && old.members.length === members.length
        && old.members.every((member, index) => member === members[index] && old.roots[index] === roots[index])
        && sameWorld(members, old.matrices);
      if (!unchanged) {
        const matrices = worldArray(members);
        if (old) leaving.push(old);
        const parts = partsOf(members[0], roots[0]);
        const meshes = parts.map((part) => {
          const mesh = new THREE.InstancedMesh(part.geometry, part.material, members.length);
          members.forEach((member, index) => {
            scratch.fromArray(matrices, index * 16).multiply(part.matrix);
            mesh.setMatrixAt(index, scratch);
          });
          mesh.instanceMatrix.needsUpdate = true;
          mesh.castShadow = part.castShadow;
          mesh.receiveShadow = part.receiveShadow;
          scene.add(mesh);
          return mesh;
        });
        const group = { key, members, roots, matrices, meshes, tier: members[0].userData.lodShown ?? TIER_FULL };
        groups.set(key, group);
        created.push(group);
      }
      for (let i = 0; i < members.length; i++) {
        members[i].userData.batchRoot = roots[i];
        roots[i].visible = false;
        members[i].restsInBatch = true; // #6102: out of the scene's every-frame matrix pass while a batch draws it
        members[i].visible = false; // #6102: and the renderer stops at the item instead of walking into its hidden versions (a tap still finds it: the raycaster ignores `visible`; keyboardSelect and smallItemNearTap read `restsInBatch`)
      }
      kept.add(key);
    }
    // A group that no longer exists: its meshes go, and its members draw themselves again unless
    // they moved into another group above (their batchRoot was then set to a hidden root).
    for (const [key, group] of [...groups]) {
      if (!whole && !keys.has(key)) continue;
      if (kept.has(key) || heldOld.has(group)) continue;
      leaving.push(group);
      groups.delete(key);
    }
    // Where each item was drawn until now is the map of slots as it stands: nothing has written to it yet.
    const putBack = startFade(slots, leaving, created);
    waiting = nextWaiting;
    // Everything is gone over again after a whole sync, and after one in which a change was made to wait: its new
    // groups were taken back and the old ones put back as they were, so the groups are not the ones made above.
    if (whole || putBack) {
      // #6096: the groups are the same groups when this sync made none, replaced none and removed none, so the map of where
      // each item is drawn is the same too: a tick on which nothing changed does not fill it again.
      if (created.length > 0 || leaving.length > 0 || slots.size === 0) {
        slots.clear();
        for (const group of groups.values()) {
          group.members.forEach((member, index) => { slots.set(member, { group, index }); });
        }
      }
      for (const object of objects) {
        if (object.userData.batchRoot && !slots.has(object)) unhide(object);
      }
      remember(objects);
      return;
    }
    // Only the groups that went and came: their items leave the map of slots and enter it.
    for (const group of leaving) {
      for (const member of group.members) if (member && slots.get(member)?.group === group) slots.delete(member);
    }
    for (const group of created) {
      if (groups.get(group.key) !== group) continue;
      group.members.forEach((member, index) => { slots.set(member, { group, index }); });
    }
    // The items this sync touched: the changed ones and everything filed under the keys it looked at.
    const touched = new Set(dirty);
    for (const key of keys) {
      const list = lists.get(key);
      if (list) for (const i of list) touched.add(i);
    }
    let watched = true;
    for (const i of touched) {
      const object = objects[i];
      if (object.userData.batchRoot && !slots.has(object)) unhide(object);
      if (!rememberOne(objects, i)) watched = false;
    }
    seenValid = watched;
  }

  // Returns whether any change was made to wait (its new groups taken back, the old ones put back).
  function startFade(before, leaving, created) {
    const now = clock();
    const reduced = created.length > 0 && reducedMotion();
    const leavingSet = new Set(leaving);
    // Components: new groups and the old groups their members were drawn from.
    const parent = new Map();
    const find = (group) => {
      let root = group;
      while (parent.get(root) !== root) root = parent.get(root);
      parent.set(group, root);
      return root;
    };
    const entersFrom = new Map(); // new group -> old groups of another version its members came from
    if (!reduced && leaving.length > 0 && created.length > 0) {
      for (const group of created) parent.set(group, group);
      for (const group of created) {
        for (const member of group.members) {
          const was = before.get(member)?.group;
          if (!was || !leavingSet.has(was)) continue;
          if (!parent.has(was)) parent.set(was, was);
          parent.set(find(group), find(was));
          if (was.tier !== group.tier) {
            if (!entersFrom.has(group)) entersFrom.set(group, new Set());
            entersFrom.get(group).add(was);
          }
        }
      }
    }
    const components = new Map();
    for (const group of parent.keys()) {
      const root = find(group);
      if (!components.has(root)) components.set(root, { created: [], old: [], entering: [], keep: new Set(), items: 0 });
      const component = components.get(root);
      if (created.includes(group)) {
        component.created.push(group);
        if (entersFrom.has(group)) {
          component.entering.push(group);
          component.items += group.members.length;
          for (const was of entersFrom.get(group)) component.keep.add(was);
        }
      } else component.old.push(group);
    }
    const trianglesOf = (groups) => {
      let meshes = 0;
      let triangles = 0;
      for (const group of groups) {
        meshes += group.meshes.length;
        for (const mesh of group.meshes) triangles += meshTriangles(mesh);
      }
      return { meshes, triangles };
    };
    // Triangles one item costs in these groups (a group with fewer items than another is not cheaper for that).
    const perItemTriangles = (list) => list.reduce((sum, group) => sum + group.meshes.reduce((inner, mesh) => inner + meshTriangles(mesh) / Math.max(1, mesh.count), 0), 0) / Math.max(1, list.length);
    const candidates = [...components.values()].filter((component) => component.entering.length > 0).sort((a, b) => b.items - a.items);
    const used = inFlight();
    const runningBefore = cohorts.size > 0;
    const canStart = cohorts.size < maxCohorts;
    let meshes = used.meshes;
    let triangles = used.triangles;
    const fadingIn = [];
    const keep = new Set();
    const deferred = [];
    for (const component of candidates) {
      const own = trianglesOf([...component.entering, ...component.keep]);
      if (canStart && meshes + own.meshes <= maxTransientMeshes && triangles + own.triangles <= maxTriangles) {
        meshes += own.meshes;
        triangles += own.triangles;
        fadingIn.push(...component.entering);
        for (const was of component.keep) keep.add(was);
        continue;
      }
      const fitsAlone = own.meshes <= maxTransientMeshes && own.triangles <= maxTriangles;
      // Only this component's own wait counts (a small one admitted every tick must not keep a big one waiting for ever).
      const since = Math.min(now, ...component.old.map((old) => old.waitSince ?? now));
      const stalled = now - since > maxWaitMs;
      // A change that SHEDS triangles (the pass is over its budget) never waits: the old, dearer group would keep
      // drawing on top of the budget for the whole wait.
      const sheds = perItemTriangles(component.entering) < perItemTriangles([...component.keep]);
      let restorable = component.old.every((old) => {
        const current = groups.get(old.key);
        return current === undefined || current === old || component.created.includes(current);
      });
      // An item that stands somewhere else than the old group drew it (undo, a programmatic move) cannot be left in it.
      if (restorable) {
        for (const group of component.created) {
          for (const member of group.members) {
            const slot = before.get(member);
            if (!slot || !leavingSet.has(slot.group)) continue;
            const at = slot.index * 16;
            const elements = member.matrixWorld.elements;
            for (let k = 0; k < 16 && restorable; k++) if (slot.group.matrices[at + k] !== Math.fround(elements[k])) restorable = false;
            if (!restorable) break;
          }
          if (!restorable) break;
        }
      }
      if (fitsAlone && !sheds && (runningBefore || fadingIn.length > 0) && !stalled && restorable) {
        for (const old of component.old) old.waitSince = since;
        deferred.push(component);
      }
    }
    // A component that waits: the old groups go back as they were, the new ones are taken back.
    const restored = new Set();
    const takenBack = new Set();
    for (const component of deferred) {
      const stays = new Set();
      for (const group of component.created) for (const member of group.members) stays.add(member);
      for (const group of component.created) {
        if (groups.get(group.key) === group) groups.delete(group.key);
        takenBack.add(group);
      }
      for (const old of component.old) {
        groups.set(old.key, old);
        restored.add(old);
        // What the old group drew but no new group of this component takes (selected, held, removed, below the minimum): stops drawing.
        old.members.forEach((member, index) => {
          if (member && stays.has(member)) return;
          for (const mesh of old.meshes) mesh.setMatrixAt(index, zero);
          for (const mesh of old.meshes) mesh.instanceMatrix.needsUpdate = true;
          old.members[index] = null;
        });
      }
    }
    // Remember what waits, so the next tick does not build it again while the room is the same.
    const cohortsAfter = cohorts.size + (fadingIn.length > 0 ? 1 : 0);
    for (const component of deferred) {
      deferrals += 1;
      const since = Math.min(now, ...component.old.map((old) => old.waitSince ?? now));
      for (const group of component.created) {
        nextWaiting.set(group.key, { members: group.members, roots: group.roots, matrices: group.matrices, epoch: roomEpoch, cohorts: cohortsAfter, old: component.old, since });
      }
    }
    // Counted: what changes version in this frame without a fade (reduced motion is the person's own choice).
    if (!reduced) {
      const fading = new Set(fadingIn);
      for (const group of created) {
        if (fading.has(group) || takenBack.has(group)) continue;
        for (const member of group.members) {
          const was = before.get(member)?.group;
          if (was && was.tier !== group.tier) hardSwaps += 1;
        }
      }
    }
    for (const group of takenBack) dispose(group);
    for (const group of leaving) if (!keep.has(group) && !restored.has(group)) dispose(group);
    if (fadingIn.length === 0) return deferred.length > 0;
    // One dissolve over every incoming group: only their materials are swapped, level 0 shows none of them yet.
    const incoming = fadingIn.flatMap((group) => group.meshes);
    const dissolve = createDissolve({ traverse(visit) { for (const mesh of incoming) visit(mesh); } });
    dissolve.setLevel(0);
    cohorts.add({ dissolve, entering: fadingIn, leaving: [...keep], startMs: clock() });
    fadesStarted += 1;
    return deferred.length > 0;
  }

  // Settles every fade now (a teardown, or a test that wants the end state).
  function finishAll() {
    for (const cohort of [...cohorts]) finishCohort(cohort);
    waiting = new Map();
    seenValid = false;
  }

  function counts() {
    let items = 0;
    let drawCalls = 0;
    for (const group of groups.values()) { items += group.members.length; drawCalls += group.meshes.length; }
    return { groups: groups.size, items, drawCalls };
  }

  return {
    sync,
    update,
    finishAll,
    get fadesInFlight() { return cohorts.size; },
    get fadesStarted() { return fadesStarted; },
    get hardSwapCount() { return hardSwaps; },
    get waitingGroups() { return waiting.size > 0; },
    get deferredCount() { return deferrals; },
    releaseNow,
    counts,
    setEnabled(on) { enabled = on !== false; if (!enabled) waiting = new Map(); seenValid = false; },
    // #6096: syncs that returned at once because nothing they read had changed since the last full one.
    get quietSyncs() { return quietSyncs; },
    // #6102: syncs that looked again only at the groups of the items that had changed.
    get partialSyncs() { return partialSyncs; },
  };
}
