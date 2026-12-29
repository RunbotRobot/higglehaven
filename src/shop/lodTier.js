// #3373: Shop's level of detail for a placed item is decided by how big the item
// looks on screen, not by a fixed distance. A fixed 75 m swapped a teacup and an
// item many metres tall at the same range, so a huge item turned into a plain box
// while it was still a prominent object on the shopper's screen (owner report,
// 2026-11-10). #3412 (Model tiers) then removed the box: an item is always its
// own model, in one of three versions of it. 'full' is the model as uploaded,
// 'mid' is about a tenth of its triangles, and 'far' is a few dozen to about two
// hundred (src/modelTiers.js). The tier an item needs is "would the cheaper
// version be told apart from the better one": that depends on its size over its
// distance, and on the lens.
//
// Pure (no three.js, no DOM) so the rule is unit-tested directly
// (src/shop/lodTier.test.js); src/shop/presenceAndContent.js feeds it the real
// camera and item sizes.

export const TIER_FULL = 'full';
export const TIER_MID = 'mid';
export const TIER_FAR = 'far';

// An item steps down to the next cheaper version when its diameter on screen
// falls below an ENTER size in CSS pixels, and back up once it is above the
// matching EXIT size. The gap between the two is the hysteresis: an item
// hovering at a boundary does not flip every tick.
//   full <-> mid: below MID_ENTER_PX a tenth of the triangles reads the same.
//   mid  <-> far: below FAR_ENTER_PX only the silhouette and colour read, which
//                 is what the far version keeps (the sizes the old stand-in box
//                 used, a few dozen pixels).
export const LOD_MID_ENTER_PX = 80;
export const LOD_MID_EXIT_PX = 110;
export const LOD_FAR_ENTER_PX = 24;
export const LOD_FAR_EXIT_PX = 36;
// #4113: the same two sizes for the members of a set (a wall, a house: things built together). The far
// version keeps a silhouette and a colour, which reads as a different object once a wall's bricks are
// more than a few pixels wide: the owner watched a wall of 14 to 20 px bricks go dull and flat, then
// jump to full in one frame at 10 m. A set steps full, mid, far, and takes the far version only where
// its parts are too small to tell from a colour.
export const LOD_SET_FAR_ENTER_PX = 10;
export const LOD_SET_FAR_EXIT_PX = 14;

// The most items kept at each detail level at once, however big they look: the
// budget that stands in for the old fixed distance as the cost bound on a phone.
// When more want full detail than MAX_FULL_DETAIL_ITEMS, the smallest on screen
// drop to mid; when more want mid (including those just dropped) than
// MAX_MID_DETAIL_ITEMS, the smallest of those drop to far. Nothing drops to a
// box. Well above anything on screen in an ordinary build; they exist so one
// enormous build (hundreds of large items in view) cannot ask the GPU for all
// of them.
export const MAX_FULL_DETAIL_ITEMS = 600;
export const MAX_MID_DETAIL_ITEMS = 1500;

// #3920: the same bound in triangles, because an item count is no bound on cost: 600 bricks of 5,320
// triangles is 3.2 million, and a bundled wall beside the avatar is protected whole and was outside
// every cap (4.4 to 8.8 million triangles in one frame, seconds in software GL). Protected items
// count against it. Over budget, the items nearest the avatar keep full detail and the farthest drop
// to mid, so a wall steps down from its far end; an item that is already full gets a few metres'
// credit (FULL_TRIANGLE_HYSTERESIS_M) so the boundary does not flicker as the avatar moves a step.
// What a phone draws comfortably in one frame, with the rest of the world's few hundred thousand.
export const MAX_FULL_DETAIL_TRIANGLES = 1_200_000;
export const FULL_TRIANGLE_HYSTERESIS_M = 3;

// #5738: the middle version is bounded in triangles too. Counting items alone (MAX_MID_DETAIL_ITEMS, cut by size on
// screen, protected items outside it) is no bound on cost: standing in the court of a 3,945-brick build every set is
// beside the avatar, the full budget sends all but 224 bricks to the middle version, and 3,720 of them at 1,458
// triangles is 5.4 million in one draw (6.6 million a frame, measured on the live site). Build has had this bound
// since #5701. A middle version is about 0.27 of its full model (the live brick: 1,458 of 5,320); the estimate is
// MID_TRIANGLE_RATIO of the full count where the real count is not known; an item may carry `midTris`, what its
// middle version really costs (Shop knows it for a batch whose versions are loaded: 1,458, or the full count for a
// product with no middle version, which is drawn from its full model).
export const MAX_MID_DETAIL_TRIANGLES = 1_200_000;
export const MID_TRIANGLE_RATIO = 0.3;
// A set that is already on its middle version keeps it within this much over the budget, so a marginal change
// (a step, one more thing arriving) does not flip a wall. #5251: a set arriving is taken whole within half of it,
// so a wall a hair over the budget (829 of the live brick is 1.209 million) is not drawn with a few bricks left behind.
export const MID_SET_TOLERANCE = 0.1;

// #3443: what is right beside the person is always the real model. An item
// within this many metres (along the ground) of the avatar never takes a cheaper version,
// neither from the per-item size rule (a single brick is small, so it sits near
// the enter/exit sizes even at close range) nor from the cap. The owner stood
// next to an 829-brick wall and watched bricks flip between textured and plain
// as he moved a metre; the cap's ranking by apparent size reshuffled which 229
// bricks were simplified at every step. Protected items do not count against the cap
// either, so the rest of the world's budget is what is left over.
export const NEAR_FULL_DETAIL_M = 10;
// #3443: the protection has its own hysteresis, like every other boundary here.
// An item enters it at NEAR_FULL_DETAIL_M and leaves only past this distance, so
// standing, or walking back and forth, at the 10 m line does not toggle the
// bricks that straddle it (a simulation of the 829-brick wall flipped thousands
// of tier changes in 200 ticks of a few centimetres' jitter without this).
export const NEAR_FULL_DETAIL_EXIT_M = 13;

// `wasNear` is whether the item was protected on the previous tick (false for
// an item with no history, which uses the plain enter distance).
export function isNearFullDetail(groundDistanceM, wasNear = false) {
  return groundDistanceM <= (wasNear ? NEAR_FULL_DETAIL_EXIT_M : NEAR_FULL_DETAIL_M);
}

// #5251: how far a thing is from the avatar for the protection above, in Shop, where a person flies. Along the ground
// alone, someone 80 m up (every arrival starts there) was "beside" whatever stood under them: an 829-brick wall 8 px
// tall on screen was asked for at full detail, 234 bricks drawn from the real model and the rest held at the middle
// version by the triangle budget (1.96 million triangles where the far versions are a tenth of that), and the wall then
// changed version on the way down for no reason a person could see. Height counts like any other distance. On the
// ground the two are the same, so nothing changes for a person standing beside a wall.
export function distanceFromAvatarM(groundDistanceM, heightM) {
  return Math.hypot(groundDistanceM, heightM);
}

// The item's diameter on screen in CSS pixels: a sphere of `radiusM` at
// `distanceM`, seen through a vertical field of view of `fovDeg` on a viewport
// `viewportHeightPx` tall. Distance is floored so an item the camera is inside
// reads as very large, not infinite.
export function apparentSizePx(radiusM, distanceM, fovDeg, viewportHeightPx) {
  const distance = Math.max(distanceM, 0.1);
  const halfFovRad = (fovDeg * Math.PI) / 360;
  const pxPerMetre = viewportHeightPx / (2 * distance * Math.tan(halfFovRad));
  return 2 * radiusM * pxPerMetre;
}

// The tier an item should be in now, from its current tier (null/undefined for
// an item with no tier yet, which starts at the plain enter sizes with no
// hysteresis) and its apparent size in CSS pixels. Hysteresis applies at each
// boundary separately: an item in 'mid' stays there until it falls below the far
// enter size or rises above the mid exit size.
export function nextTier(currentTier, apparentPx, farEnterPx = LOD_FAR_ENTER_PX, farExitPx = LOD_FAR_EXIT_PX) {
  if (currentTier === TIER_FAR) {
    if (apparentPx < farExitPx) return TIER_FAR;
    return apparentPx < LOD_MID_EXIT_PX ? TIER_MID : TIER_FULL;
  }
  if (currentTier === TIER_MID) {
    if (apparentPx < farEnterPx) return TIER_FAR;
    return apparentPx < LOD_MID_EXIT_PX ? TIER_MID : TIER_FULL;
  }
  // 'full', or no tier yet: both step down at the plain enter sizes.
  if (apparentPx < farEnterPx) return TIER_FAR;
  return apparentPx < LOD_MID_ENTER_PX ? TIER_MID : TIER_FULL;
}

// #4113: the tier a member of a set wants (see LOD_SET_FAR_ENTER_PX).
// #5845 (the owner's recording, 2026-12-26: one wall drawn in two versions with an edge that moved as they walked): the
// cautious sizes above were set when a far version was an outline in one colour. They ask for the middle version on every
// brick of a wall within about 30 m, and on a lot of 5,873 bricks only 823 fit the middle budget, so the budget, not
// distance, decided where the wall changed. A far version made since #5747 carries a small picture of each of its
// model's sides (the live brick: colour shift 0.06 and pixel difference 0.11 against the full model as a wall at 24, 36
// and 54 px, inside both limits; the flat far version stored before it 0.14 and 0.17 at every size). `farPictured`: every
// member's far version carries that picture. Such a set steps to far where a product standing alone does, no sooner
// and no later; a set with any flat far version, or whose versions are not loaded yet, keeps the cautious sizes.
export function nextSetTier(currentTier, apparentPx, farPictured = false) {
  if (farPictured) return nextTier(currentTier, apparentPx);
  return nextTier(currentTier, apparentPx, LOD_SET_FAR_ENTER_PX, LOD_SET_FAR_EXIT_PX);
}

// #4113 (the owner's recording, 2026-11-26): a member that is waiting for room to fade (batchCrossfade.js) keeps the
// version it has, and on a wall of 1,650 bricks the wait outlasted the walk: two to three metres from the wall a third
// of it was still the far version, each brick 60 to 80 px tall. A fade is the nicety; the right version is the rule.
// A member whose version has been left behind by this much stops waiting and changes at once if no fade has room.
// Only an upgrade counts (the better version wanted than the one drawn): drawing a better version than needed is
// never something a person can see.
export const LOD_OVERDUE_FACTOR = 1.5;
const TIER_RANK = { [TIER_FAR]: 0, [TIER_MID]: 1, [TIER_FULL]: 2 };
// `farPictured` (#5845): the set's far versions carry their sides' picture, so it leaves far at the size a lone product does.
export function versionOverdue(currentTier, wantedTier, apparentPx, inSet = false, farPictured = false) {
  if ((TIER_RANK[wantedTier] ?? 2) <= (TIER_RANK[currentTier] ?? 2)) return false;
  const limitPx = currentTier === TIER_FAR
    ? (inSet && !farPictured ? LOD_SET_FAR_EXIT_PX : LOD_FAR_EXIT_PX)
    : currentTier === TIER_MID ? LOD_MID_EXIT_PX : Infinity;
  return apparentPx >= limitPx * LOD_OVERDUE_FACTOR;
}

// The tier every item ends up in once the budget is applied. `items` is a list
// of { px, wanted, protected }: its apparent size, the tier nextTier asked for,
// and whether it is protected (beside the avatar: always full, outside the
// budget). Returns an array of the final tiers in the same order. The smallest
// on screen drop first: full overflow goes to mid, and mid overflow (the items
// that wanted mid plus those just dropped) goes to far.
export function budgetedTiers(items, fullCap = MAX_FULL_DETAIL_ITEMS, midCap = MAX_MID_DETAIL_ITEMS, fullTriangleCap = MAX_FULL_DETAIL_TRIANGLES, reasons = null, midTriangleCap = Infinity, midSoft = null) {
  let protectedCount = 0;
  const fullPxs = [];
  for (const item of items) {
    if (item.protected) protectedCount += 1;
    else if (item.wanted === TIER_FULL) fullPxs.push(item.px);
  }
  const fullFloorPx = fullDetailFloorPx(fullPxs, Math.max(fullCap - protectedCount, 0));
  const afterFull = items.map((item) => {
    if (item.protected) return TIER_FULL;
    if (item.wanted === TIER_FULL && item.px < fullFloorPx) return TIER_MID;
    return item.wanted;
  });
  const afterItemCap = reasons ? afterFull.slice() : null;
  applyFullTriangleBudget(items, afterFull, fullTriangleCap);
  const midPxs = [];
  items.forEach((item, index) => {
    if (!item.protected && !item.ring && afterFull[index] === TIER_MID) midPxs.push(item.px);
  });
  const midFloorPx = fullDetailFloorPx(midPxs, midCap);
  const finalTiers = items.map((item, index) => {
    if (afterFull[index] === TIER_MID && item.px < midFloorPx && !item.ring) return TIER_FAR; // #5721: Build's ring is outside the mid count cap
    return afterFull[index];
  });
  const afterMidCount = reasons && midTriangleCap !== Infinity ? finalTiers.slice() : null;
  const hardTook = midTriangleCap !== Infinity && applyMidTriangleBudget(items, finalTiers, midTriangleCap);
  // #5985: the soft budget, after everything the hard one decided: only where the hard one already had to send something
  // to its far version, and only where the caller can say each item's own size.
  const softOn = hardTook && midSoft && midSoft.cap < midTriangleCap && typeof midSoft.ownPxAt === 'function';
  const afterHardMid = reasons && softOn ? finalTiers.slice() : null;
  if (softOn) applyMidSoftBudget(items, finalTiers, midSoft.cap, midSoft.ownPxAt);
  if (reasons) {
    // #4113: why each item ended where it did, for the read-out (window.__testShopSetTiers). Only filled when asked.
    reasons.length = 0;
    items.forEach((item, index) => {
      let reason;
      if (afterHardMid && finalTiers[index] !== afterHardMid[index]) reason = 'mid soft budget';
      else if (afterMidCount && finalTiers[index] !== afterMidCount[index]) reason = 'mid triangle budget';
      else if (finalTiers[index] === TIER_FAR && afterFull[index] === TIER_MID && item.wanted !== TIER_FAR) reason = 'mid cap (count)';
      else if (afterFull[index] !== afterItemCap[index]) reason = 'triangle budget';
      else if (afterItemCap[index] !== item.wanted && !item.protected) reason = 'full cap (count)';
      else if (item.protected) reason = 'beside the avatar';
      else reason = 'size';
      reasons.push(reason);
    });
  }
  return finalTiers;
}

// #3920: items may also carry `tris` (the triangle count of the item's full model; 0 or absent when
// unknown, which are not counted), `dist` (its own ground distance to the avatar in metres) and
// `current` (the tier it is drawn in now). Of the items ending up full, the nearest keep full detail
// until `cap` triangles are used; the rest go to mid. Edits `tiers` in place.
function applyFullTriangleBudget(items, tiers, cap) {
  let total = 0;
  const candidates = [];
  items.forEach((item, index) => {
    if (tiers[index] === TIER_FULL && item.tris > 0) {
      total += item.tris;
      candidates.push(index);
    }
  });
  if (total <= cap) return;
  const priority = (index) => (items[index].dist ?? Infinity) - (items[index].current === TIER_FULL ? FULL_TRIANGLE_HYSTERESIS_M : 0);
  candidates.sort((a, b) => priority(a) - priority(b));
  let used = 0;
  for (const index of candidates) {
    used += items[index].tris;
    if (used > cap) tiers[index] = TIER_MID;
  }
}

// #5738: of the items ending up on the middle version, the nearest keep it until `cap` triangles are used (each
// counted as MID_TRIANGLE_RATIO of its full model); the rest take the far version. Edits `tiers` in place.
// An item beside the avatar (`protected`) is judged alone by its own distance, as the full budget judges it, with the
// same few metres' credit when it is already on the middle version, so a wall beside a person steps down from its far
// end and the line does not flicker as they move a step. Anything else that carries a `group` (the set it changes
// detail with) is served at the distance of its nearest member and kept whole when it fits, and a group already on
// the middle version keeps it within MID_SET_TOLERANCE over (one arriving, within half that). A group that does not fit is cut from its far end, like
// a wall beside the avatar: its nearest members keep the middle version while there is room. (#5251: cut whole, as
// first built, a wall whose middle versions alone pass the budget, 829 of the live brick, stayed on its far version
// from 21 m to the ring at 10 m, bricks 14 to 30 px tall, and then 716 of them changed in one frame.)
// Items whose triangle count is unknown (0 or absent) are not counted or cut.
// A thing on its own (no set, not beside the avatar) is served before any of those, nearest first: its size on screen
// asked for the middle version, and the thousands of copies this budget exists for always stand in sets (#4063) or
// beside the avatar; without this a lone product some way off would lose its middle version to the bricks nearer than
// it. (No live case of that has been seen: the grey figure in the first stills of #5738, read then as a statue, was
// most likely another person's avatar, since no statue stands on that build.) MAX_MID_DETAIL_ITEMS still bounds how
// many such things there can be.
function applyMidTriangleBudget(items, tiers, cap) {
  const units = [];
  const groups = new Map();
  let total = 0;
  items.forEach((item, index) => {
    if (tiers[index] !== TIER_MID || !(item.tris > 0)) return;
    const tris = item.midTris > 0 ? item.midTris : item.tris * MID_TRIANGLE_RATIO;
    total += tris;
    const dist = item.dist ?? Infinity;
    // On the middle version already, or on a better one (a wall the avatar has just stepped away from still has its
    // nearest bricks on full): without counting those the cut fell on the bricks in front of the avatar.
    const isMid = item.current === TIER_MID || item.current === TIER_FULL;
    // A member's own place in the line: a few metres nearer when it is already drawn that well.
    const own = dist - (isMid ? FULL_TRIANGLE_HYSTERESIS_M : 0);
    if (item.protected || item.group === undefined) {
      units.push({ members: [index], tris, dist: own, room: cap, alone: !item.protected });
      return;
    }
    let unit = groups.get(item.group);
    if (!unit) { unit = { members: [], own: [], each: [], tris: 0, dist: Infinity, allMid: true }; groups.set(item.group, unit); units.push(unit); }
    unit.members.push(index);
    unit.own.push(own);
    unit.each.push(tris);
    unit.tris += tris;
    if (dist < unit.dist) unit.dist = dist;
    if (!isMid) unit.allMid = false;
  });
  if (total <= cap) return false;
  units.sort((a, b) => (a.alone === b.alone ? a.dist - b.dist : a.alone ? -1 : 1));
  let used = 0;
  let took = false; // #5985: whether this budget sent anything to its far version (the soft budget only acts where it did)
  for (const unit of units) {
    const room = unit.room ?? cap * (1 + (unit.allMid ? MID_SET_TOLERANCE : MID_SET_TOLERANCE / 2));
    if (used + unit.tris <= room) { used += unit.tris; continue; }
    if (!unit.own) { tiers[unit.members[0]] = TIER_FAR; took = true; continue; }
    // A set that does not fit whole: its nearest members keep the middle version while there is room.
    const order = unit.members.map((_, k) => k).sort((a, b) => unit.own[a] - unit.own[b]);
    for (const k of order) {
      if (used + unit.each[k] <= cap) used += unit.each[k];
      else { tiers[unit.members[k]] = TIER_FAR; took = true; }
    }
  }
  return took;
}

// #5985: a soft budget under the hard one. The hard budget above (MAX_MID_DETAIL_TRIANGLES) is sized so that one
// 829-brick wall keeps its middle version whole (#5251), and it cannot simply be lowered: at half, such a wall seen face
// on is cut in two with far bricks at 40 px beside middle ones, the one wall in two versions of #5845. But at a deep build
// most of what it leaves on the middle version is small: measured on the live site at the 5,872-brick build, halving it
// took a frame down by 16% to 46% and the largest far brick in view grew by 2 px at most, all under the 36 px at which a
// far version hands over (#5747, 2026-12-29). So where the hard budget has already sent something to its far version (a
// build that fits it whole is left exactly as it was: one 829-brick wall seen at an angle has no line across it, and gets
// none from this), and what is left is over `softCap` triangles, the middle version is also taken from items
// whose OWN size on screen is under that size, the smallest first, until the soft budget is met or none is left; an
// item at or over the size is never taken, so a wall seen face on keeps its middle version whole. The band a lone
// product changes in keeps the line still as the eye moves a step: an item on the far version (or not drawn yet) can be
// taken under LOD_FAR_EXIT_PX, one already on the middle version or better only under LOD_FAR_ENTER_PX. Only an item
// whose far version carries its sides' picture (`farPictured`, #5845) is taken: an older far version is an outline in one
// colour and is shown no larger than it is today. `ownPxAt(index)` is the item's own size on screen (a set's members all
// carry the set's size in `px`); it is asked only for items still on the middle version when the soft budget is passed.
export const MID_SOFT_DETAIL_TRIANGLES = 600_000;
const midCostOf = (item) => (item.midTris > 0 ? item.midTris : item.tris * MID_TRIANGLE_RATIO);
function applyMidSoftBudget(items, tiers, softCap, ownPxAt) {
  let total = 0;
  const onMid = [];
  items.forEach((item, index) => {
    if (tiers[index] !== TIER_MID || !(item.tris > 0)) return;
    total += midCostOf(item);
    onMid.push(index);
  });
  if (total <= softCap) return;
  const takeable = [];
  for (const index of onMid) {
    const item = items[index];
    if (item.farPictured !== true) continue;
    const ownPx = ownPxAt(index);
    const drawnWell = item.current === TIER_MID || item.current === TIER_FULL;
    if (ownPx < (drawnWell ? LOD_FAR_ENTER_PX : LOD_FAR_EXIT_PX)) takeable.push({ index, ownPx });
  }
  takeable.sort((a, b) => a.ownPx - b.ownPx);
  for (const { index } of takeable) {
    if (total <= softCap) break;
    tiers[index] = TIER_FAR;
    total -= midCostOf(items[index]);
  }
}

// #4003: items whose simpler versions have not attached yet can only be drawn from their full
// model, which on a heavy lándlet is millions of triangles in the first frames. This picks which of
// them wait (are not drawn) until their versions are there: `items` is a list of { tris, dist,
// sticky }, the triangle count of the full model (0 when unknown, which is never held), its ground
// distance to the point being looked at, and whether it is already being drawn (an item that is
// drawn stays drawn: nothing that appeared blinks out again). The sticky ones count first, then the
// nearest of the rest are let in while the total stays within `cap`; the nearest is always let in.
// Returns the held flags in the same order. Nothing is ever replaced by a stand-in: a held item is
// drawn, from its own real model, the moment its versions arrive or it is let in.
export function holdBackUnready(items, cap = MAX_FULL_DETAIL_TRIANGLES) {
  const held = items.map(() => false);
  let used = 0;
  items.forEach((item) => {
    if (item.sticky && item.tris > 0) used += item.tris;
  });
  const candidates = [];
  items.forEach((item, index) => {
    if (!item.sticky && item.tris > 0) candidates.push(index);
  });
  candidates.sort((a, b) => (items[a].dist ?? Infinity) - (items[b].dist ?? Infinity));
  for (const index of candidates) {
    const { tris } = items[index];
    if (used === 0 || used + tris <= cap) used += tris;
    else held[index] = true;
  }
  return held;
}

// Given the apparent sizes (px) of every item that wants a detail level, the
// size below which items must drop to the next cheaper level so no more than
// `cap` stay at it: the cap-th largest size (items strictly smaller drop). 0 when they all
// fit. Ties at the boundary keep full detail, so the count can exceed the cap by
// the size of the tie; that is cheaper than splitting equals arbitrarily.
export function fullDetailFloorPx(nearPxs, cap = MAX_FULL_DETAIL_ITEMS) {
  if (nearPxs.length <= cap) return 0;
  if (cap <= 0) return Infinity; // no budget left: every unprotected item simplifies
  const sorted = Float64Array.from(nearPxs).sort();
  return sorted[sorted.length - cap];
}

// #3443: items placed together as one bundle (a wall of bricks that are not all
// the same product, a house) change detail together: one decision for the whole
// set, from the set's size on screen, not item by item. "A wall is a wall; it
// does not dissolve piecemeal." Each member is { x, y, z, radiusM } in a common
// space (its landlet's local coordinates, the same space for every member of a
// set). Returns the smallest axis-aligned box's centre and half-diagonal around
// every member's own bounding sphere, which is cheap and never smaller than the
// set. An empty list is a zero sphere.
export function setBoundingSphere(members) {
  if (members.length === 0) return { x: 0, y: 0, z: 0, radiusM: 0 };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const member of members) {
    if (member.x - member.radiusM < minX) minX = member.x - member.radiusM;
    if (member.y - member.radiusM < minY) minY = member.y - member.radiusM;
    if (member.z - member.radiusM < minZ) minZ = member.z - member.radiusM;
    if (member.x + member.radiusM > maxX) maxX = member.x + member.radiusM;
    if (member.y + member.radiusM > maxY) maxY = member.y + member.radiusM;
    if (member.z + member.radiusM > maxZ) maxZ = member.z + member.radiusM;
  }
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    z: (minZ + maxZ) / 2,
    radiusM: 0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ),
  };
}

// #4089 (part of #4063): a set's whole size is the right input for keeping every member on one decision
// (no line sweeping across a wall, #4062) and the wrong input for how much detail each member gets: a brick
// 60 m away is a few pixels wide whatever the wall's width, but the 27 m wall it belongs to is hundreds of
// pixels, so judged by its whole size the wall kept most of its bricks on full or mid detail out to 60 m
// (1.66 M triangles a frame on the 1,650-brick wall, above what a phone takes comfortably, #3920).
// So a set that would cost more than this to draw whole in full detail is judged by its biggest member,
// seen from its nearest one. A set that costs less (a house, a short wall) keeps being judged by its whole
// size, exactly as before: drawing it whole is cheap and it reads as one thing at a distance.
export const SET_WHOLE_JUDGEMENT_MAX_TRIANGLES = 300_000;

// The apparent size a set is decided from, in CSS pixels. `set`: { sphere: { radiusM }, centerDistanceM,
// maxMemberRadiusM, nearestMemberDistanceM, fullTriangles }. For a big set the answer is the biggest
// member's size at the nearest member's distance, which is never smaller than any member's own apparent
// size (radius over distance), so no member loses detail it would have had alone; it is still one number
// for the whole set, so all members still make one decision.
// #5845: a set whose far versions all carry their sides' picture (`farPictured`, see nextSetTier) is judged by its biggest
// member too, however little it costs. Judged whole, a dozen bricks a metre and a half across read as 100 px from 60 m and
// asked for the middle or the full version there, each brick 7 px wide; a lot built of hundreds of such sets asked for
// several times the middle budget from every distance (the fleet's: 823 of 5,873 fit), and the budget split its walls.
// The whole-size rule kept a small set from going flat while it was still large on screen; a far version that carries
// its picture is the model at the sizes a lone product shows it, so each member is held to its own size and no more.
export function setApparentPx(set, fovDeg, viewportHeightPx) {
  if (set.fullTriangles > SET_WHOLE_JUDGEMENT_MAX_TRIANGLES || set.farPictured === true) {
    return apparentSizePx(set.maxMemberRadiusM, set.nearestMemberDistanceM, fovDeg, viewportHeightPx);
  }
  return apparentSizePx(set.sphere.radiusM, set.centerDistanceM, fovDeg, viewportHeightPx);
}

// #3494 / #3396: when several items are due to change version in one tick, the
// biggest on screen go first ("nearest and largest first"). That decides which
// of them get one of the few cross-fades that can run at once, and who is
// served before the tick's time slice runs out; the rest follow on later ticks.
// `indices` are positions in `items` ({ px }); returns them, largest first, with
// ties (every member of a set shares the set's size) are ordered by what the change is. #4113: a wall improves from the
// front and degrades from the back, so among equal sizes an UPGRADE (`upgrade`: a better version than the one drawn)
// goes before a downgrade, the NEARER upgrade first and the FARTHER downgrade first (`dist`; a missing one goes last in
// its group); the rest keep their original order (the sort is stable). Without that a wall of loose bricks changed in the
// order they were placed, so a brick a metre away could wait behind one ten metres away. Sorts in place.
export function largestFirst(indices, items) {
  return indices.sort((a, b) => {
    const bySize = items[b].px - items[a].px;
    if (bySize !== 0) return bySize;
    const ua = items[a].upgrade === true;
    const ub = items[b].upgrade === true;
    if (ua !== ub) return ua ? -1 : 1;
    // #5251: a change that cannot wait (`overdue`, see versionOverdue) is served before one that can, so it is the
    // one that finds room in a fade; served after, it changed in one frame while the others took the fades and waited.
    const oa = items[a].overdue === true;
    const ob = items[b].overdue === true;
    if (oa !== ob) return oa ? -1 : 1;
    // A total order: an unknown distance is the farthest for an upgrade (last) and the nearest for a downgrade (last).
    const missing = ua ? Infinity : -Infinity;
    const da = Number.isFinite(items[a].dist) ? items[a].dist : missing;
    const db = Number.isFinite(items[b].dist) ? items[b].dist : missing;
    if (da === db) return 0;
    return (da < db) === ua ? -1 : 1;
  });
}

// #4113: whether a change is an upgrade (a better version than the one drawn): the order flips are served in, see largestFirst.
// A gate that also HELD the upgrades behind a placement waiting for room (so the cheap far-to-mid changes of the back of a wall
// could not take the room a far-to-full change at the front was waiting for) was built and measured against this order alone
// (PR #4452): it made the order exact but starved the mid bricks behind the full ones until they passed 1.5x their size limit,
// and then all of them changed in one frame (500 to 535 bricks, 2 runs of 5, against none in 8 without it): a pop, which is worse.
// So the order is the rule and nothing holds a placement back.
const TIER_RANK_ORDER = { [TIER_FAR]: 0, [TIER_MID]: 1, [TIER_FULL]: 2 };
export function isTierUpgrade(currentTier, wantedTier) {
  return (TIER_RANK_ORDER[wantedTier] ?? 2) > (TIER_RANK_ORDER[currentTier] ?? 2);
}

// #4113 (e2e measure): how many of `bricks` ({ d: distance from the avatar, rank: 0 far, 1 mid, 2 full }) show a worse
// version than some brick strictly farther away. A wall improving from the front has none (in a settled wall); the
// owner's band, the near bricks on far while the ones behind have mid, has many.
export function orderViolations(bricks) {
  const sorted = bricks.slice().sort((a, b) => b.d - a.d);
  let violations = 0;
  let bestFarther = -1;
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    let groupBest = bestFarther;
    while (j < sorted.length && sorted[j].d === sorted[i].d) {
      if (sorted[j].rank < bestFarther) violations++;
      groupBest = Math.max(groupBest, sorted[j].rank);
      j++;
    }
    bestFarther = groupBest;
    i = j;
  }
  return violations;
}

// #5845 (the measured figure the issue asks for): how large on screen the placements drawn in each version are. `rows` are
// { tier: 'far' | 'mid' | 'full', px: the placement's own size on screen, inView: whether it is in front of the camera and inside
// the picture }. A budget can leave a placement on a cheaper version than its size asks for, and a version is only as good as the
// sizes it was checked at, so the walk reads: the largest size a far (and a middle) placement is shown at, and how many are shown
// above each size in `farOverPx` / `midOverPx` (36 px is where a lone product leaves far, 54 px where it would stop waiting for a
// fade, 80 px the largest size the pictured far brick was measured at; 110 and 165 px the same two marks for the middle version).
// Counted for what is in view, which is what a person can see; `all` is every drawn placement wherever it stands.
export const FAR_SIZE_MARKS_PX = Object.freeze([LOD_FAR_EXIT_PX, LOD_FAR_EXIT_PX * LOD_OVERDUE_FACTOR, 80]);
export const MID_SIZE_MARKS_PX = Object.freeze([LOD_MID_EXIT_PX, LOD_MID_EXIT_PX * LOD_OVERDUE_FACTOR]);
export function tierSizeSummary(rows, farMarksPx = FAR_SIZE_MARKS_PX, midMarksPx = MID_SIZE_MARKS_PX) {
  const blank = (marks) => ({ count: 0, pxMax: null, pxMin: null, overPx: Object.fromEntries(marks.map((mark) => [String(mark), 0])) });
  const make = () => ({ far: blank(farMarksPx), mid: blank(midMarksPx), full: blank([]) });
  const out = { inView: make(), all: make() };
  const marksOf = { far: farMarksPx, mid: midMarksPx, full: [] };
  const add = (bucket, px, marks) => {
    bucket.count += 1;
    if (bucket.pxMax === null || px > bucket.pxMax) bucket.pxMax = px;
    if (bucket.pxMin === null || px < bucket.pxMin) bucket.pxMin = px;
    for (const mark of marks) if (px > mark) bucket.overPx[String(mark)] += 1;
  };
  for (const row of rows) {
    if (!marksOf[row.tier] || !Number.isFinite(row.px)) continue;
    add(out.all[row.tier], row.px, marksOf[row.tier]);
    if (row.inView) add(out.inView[row.tier], row.px, marksOf[row.tier]);
  }
  const round = (bucket) => { if (bucket.pxMax !== null) { bucket.pxMax = Math.round(bucket.pxMax * 10) / 10; bucket.pxMin = Math.round(bucket.pxMin * 10) / 10; } };
  for (const group of [out.inView, out.all]) for (const tier of ['far', 'mid', 'full']) round(group[tier]);
  return out;
}

// #3920 (moved here by #3929 so Build counts the same way): what a model costs to draw, in triangles.
// `skip` is a set of nodes (the mid and far versions attached to an item) left out of the walk.
export function trianglesOfGeometry(geometry) {
  return (geometry.index ? geometry.index.count : geometry.attributes.position.count) / 3;
}
export function countModelTriangles(node, skip) {
  if (skip.has(node)) return 0;
  let triangles = node.isMesh && node.geometry ? trianglesOfGeometry(node.geometry) : 0;
  for (const child of node.children) triangles += countModelTriangles(child, skip);
  return triangles;
}
