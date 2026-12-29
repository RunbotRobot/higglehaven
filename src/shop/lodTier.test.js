// #3373 / #3416: the pure level-of-detail rule: apparent size, three tiers with
// hysteresis, and the budget.
import { describe, expect, it } from 'vitest';
import {
  apparentSizePx, nextTier, nextSetTier, versionOverdue, setApparentPx, LOD_SET_FAR_ENTER_PX, LOD_SET_FAR_EXIT_PX, budgetedTiers, fullDetailFloorPx, isNearFullDetail, distanceFromAvatarM, NEAR_FULL_DETAIL_M, MAX_MID_DETAIL_TRIANGLES, MID_TRIANGLE_RATIO,
  LOD_MID_ENTER_PX, LOD_MID_EXIT_PX, LOD_FAR_ENTER_PX, LOD_FAR_EXIT_PX, MAX_FULL_DETAIL_ITEMS, MAX_MID_DETAIL_ITEMS,
  TIER_FULL, TIER_MID, TIER_FAR, setBoundingSphere, largestFirst, holdBackUnready, MAX_FULL_DETAIL_TRIANGLES, isTierUpgrade, orderViolations, tierSizeSummary, MID_SOFT_DETAIL_TRIANGLES,
} from './lodTier.js';

const FOV = 60;
const VIEWPORT_H = 860; // a phone

describe('apparentSizePx', () => {
  it('is the diameter on screen: halves as the distance doubles', () => {
    const near = apparentSizePx(1, 20, FOV, VIEWPORT_H);
    const far = apparentSizePx(1, 40, FOV, VIEWPORT_H);
    expect(near / far).toBeCloseTo(2);
  });

  it('grows with the item size and the viewport height', () => {
    expect(apparentSizePx(2, 50, FOV, VIEWPORT_H)).toBeCloseTo(2 * apparentSizePx(1, 50, FOV, VIEWPORT_H));
    expect(apparentSizePx(1, 50, FOV, 2 * VIEWPORT_H)).toBeCloseTo(2 * apparentSizePx(1, 50, FOV, VIEWPORT_H));
  });

  it('gets bigger when the lens is zoomed in (narrower field of view)', () => {
    expect(apparentSizePx(1, 50, 30, VIEWPORT_H)).toBeGreaterThan(apparentSizePx(1, 50, 60, VIEWPORT_H));
  });

  it('does not blow up at zero distance', () => {
    expect(Number.isFinite(apparentSizePx(1, 0, FOV, VIEWPORT_H))).toBe(true);
  });
});

describe('the cases the owner reported', () => {
  const tierAt = (radiusM, distanceM) => nextTier(null, apparentSizePx(radiusM, distanceM, FOV, VIEWPORT_H));

  it('an enormous item (the toilet, ~6 m across) is never reduced to the far version at 75 m or 100 m', () => {
    expect(tierAt(3, 75)).not.toBe(TIER_FAR);
    expect(tierAt(3, 100)).not.toBe(TIER_FAR);
  });

  it('a small item (a teacup, ~0.3 m across) is already a reduced version at 75 m', () => {
    expect(tierAt(0.15, 75)).not.toBe(TIER_FULL);
  });

  it('every item steps down eventually, farther the bigger it is, and never to a box', () => {
    const farDistance = (radiusM) => {
      let d = 1;
      while (tierAt(radiusM, d) !== TIER_FAR && d < 100000) d += 1;
      return d;
    };
    expect(farDistance(0.15)).toBeLessThan(farDistance(1));
    expect(farDistance(1)).toBeLessThan(farDistance(3));
    expect([TIER_FULL, TIER_MID, TIER_FAR]).toContain(tierAt(0.01, 5000));
  });
});

describe('nextTier', () => {
  it('goes full -> mid -> far as the item shrinks on screen', () => {
    expect(nextTier(null, LOD_MID_ENTER_PX + 1)).toBe(TIER_FULL);
    expect(nextTier(null, LOD_MID_ENTER_PX - 1)).toBe(TIER_MID);
    expect(nextTier(null, LOD_FAR_ENTER_PX - 1)).toBe(TIER_FAR);
  });

  it('has a hysteresis band at each boundary', () => {
    expect(LOD_MID_EXIT_PX).toBeGreaterThan(LOD_MID_ENTER_PX);
    expect(LOD_FAR_EXIT_PX).toBeGreaterThan(LOD_FAR_ENTER_PX);
    const midBand = (LOD_MID_ENTER_PX + LOD_MID_EXIT_PX) / 2;
    expect(nextTier(TIER_MID, midBand)).toBe(TIER_MID);
    expect(nextTier(TIER_FULL, midBand)).toBe(TIER_FULL);
    expect(nextTier(TIER_MID, LOD_MID_EXIT_PX + 1)).toBe(TIER_FULL);
    const farBand = (LOD_FAR_ENTER_PX + LOD_FAR_EXIT_PX) / 2;
    expect(nextTier(TIER_FAR, farBand)).toBe(TIER_FAR);
    expect(nextTier(TIER_MID, farBand)).toBe(TIER_MID);
    expect(nextTier(TIER_FAR, LOD_FAR_EXIT_PX + 1)).toBe(TIER_MID);
  });

  it('a far item that suddenly looks huge jumps straight to full', () => {
    expect(nextTier(TIER_FAR, LOD_MID_EXIT_PX + 50)).toBe(TIER_FULL);
  });
});

describe('budgetedTiers', () => {
  const item = (px, wanted, isProtected = false) => ({ px, wanted, protected: isProtected });

  it('changes nothing when everything fits', () => {
    const items = [item(200, TIER_FULL), item(50, TIER_MID), item(10, TIER_FAR)];
    expect(budgetedTiers(items)).toEqual([TIER_FULL, TIER_MID, TIER_FAR]);
  });

  it('full overflow drops the smallest on screen to mid', () => {
    const items = [item(300, TIER_FULL), item(200, TIER_FULL), item(150, TIER_FULL), item(100, TIER_FULL)];
    expect(budgetedTiers(items, 2, 10)).toEqual([TIER_FULL, TIER_FULL, TIER_MID, TIER_MID]);
  });

  it('mid overflow (including those just dropped) drops the smallest to far, never skipping mid', () => {
    const items = [item(300, TIER_FULL), item(200, TIER_FULL), item(60, TIER_MID), item(40, TIER_MID)];
    expect(budgetedTiers(items, 1, 2)).toEqual([TIER_FULL, TIER_MID, TIER_MID, TIER_FAR]);
  });

  it('protected items stay full and use no budget', () => {
    const items = [item(5, TIER_FULL, true), item(5, TIER_FULL, true), item(300, TIER_FULL), item(200, TIER_FULL)];
    expect(budgetedTiers(items, 3, 10)).toEqual([TIER_FULL, TIER_FULL, TIER_FULL, TIER_MID]);
  });

  it('has sensible default budgets', () => {
    expect(MAX_MID_DETAIL_ITEMS).toBeGreaterThan(MAX_FULL_DETAIL_ITEMS);
  });
});

describe('the full-detail triangle budget (#3920)', () => {
  const brick = (dist, extra = {}) => ({ px: 200, wanted: TIER_FULL, protected: false, tris: 5000, dist, current: TIER_FULL, ...extra });

  it('changes nothing while the triangles fit the budget', () => {
    const items = [brick(1), brick(2), brick(3)];
    expect(budgetedTiers(items, 600, 1500, 15_000)).toEqual([TIER_FULL, TIER_FULL, TIER_FULL]);
  });

  it('keeps the nearest items full and drops the farthest to mid when over budget', () => {
    const items = [brick(30), brick(1), brick(20), brick(5), brick(10)];
    // budget for three bricks: the three nearest (1, 5, 10 m) stay full, the 20 and 30 m ones go to mid
    expect(budgetedTiers(items, 600, 1500, 15_000)).toEqual([TIER_MID, TIER_FULL, TIER_MID, TIER_FULL, TIER_FULL]);
  });

  it('counts protected items too: a protected wall over the budget still steps down from its far end', () => {
    const wall = Array.from({ length: 10 }, (_, i) => brick(2 + i * 2, { protected: true }));
    const tiers = budgetedTiers(wall, 600, 1500, 20_000); // four bricks of budget
    expect(tiers.slice(0, 4)).toEqual([TIER_FULL, TIER_FULL, TIER_FULL, TIER_FULL]);
    expect(tiers.slice(4)).toEqual(Array(6).fill(TIER_MID));
  });

  it('gives an item that is already full a few metres of credit, so the boundary does not flicker', () => {
    const items = [brick(10, { current: TIER_MID }), brick(11, { current: TIER_FULL }), brick(30)];
    // budget for one brick: the 10 m one is mid now, the 11 m one is full now: the full one keeps its place
    expect(budgetedTiers(items, 600, 1500, 5_000)).toEqual([TIER_MID, TIER_FULL, TIER_MID]);
  });

  it('does not count or drop items with no triangle count, nor items already below full', () => {
    const items = [brick(1, { tris: 0 }), brick(2, { tris: undefined }), brick(3, { wanted: TIER_MID }), brick(4)];
    expect(budgetedTiers(items, 600, 1500, 1)).toEqual([TIER_FULL, TIER_FULL, TIER_MID, TIER_MID]);
  });

  it('is the cost bound: a thousand big bricks around an avatar cost at most the budget plus one brick', () => {
    const items = Array.from({ length: 1000 }, (_, i) => brick(i * 0.05, { protected: true, tris: 5320 }));
    const tiers = budgetedTiers(items, 600, 1500, 1_200_000);
    const full = tiers.filter((tier) => tier === TIER_FULL).length;
    expect(full * 5320).toBeLessThanOrEqual(1_200_000);
    expect(full).toBeGreaterThan(200);
    expect(tiers.slice(0, full).every((tier) => tier === TIER_FULL)).toBe(true); // the nearest ones
  });
});

describe('fullDetailFloorPx (the cap)', () => {
  it('is 0 when everything fits', () => {
    expect(fullDetailFloorPx([10, 20, 30], 5)).toBe(0);
    expect(fullDetailFloorPx([], 5)).toBe(0);
  });

  it('drops the smallest on screen first: keeps exactly the cap largest', () => {
    const pxs = [5, 90, 40, 70, 10, 60, 80, 20];
    const floor = fullDetailFloorPx(pxs, 3);
    expect(pxs.filter((p) => p >= floor).sort((a, b) => b - a)).toEqual([90, 80, 70]);
  });

  it('keeps ties at the boundary', () => {
    const floor = fullDetailFloorPx([50, 50, 50, 10], 2);
    expect([50, 50, 50, 10].filter((p) => p >= floor)).toEqual([50, 50, 50]);
  });

  it('has a sensible default budget', () => {
    expect(MAX_FULL_DETAIL_ITEMS).toBeGreaterThan(100);
    expect(fullDetailFloorPx(new Array(MAX_FULL_DETAIL_ITEMS).fill(40))).toBe(0);
  });
});

describe('the protected radius around the avatar (#3443)', () => {
  it('covers everything within NEAR_FULL_DETAIL_M on the ground, and nothing beyond', () => {
    expect(isNearFullDetail(0)).toBe(true);
    expect(isNearFullDetail(NEAR_FULL_DETAIL_M)).toBe(true);
    expect(isNearFullDetail(NEAR_FULL_DETAIL_M + 0.01)).toBe(false);
  });

  it('counts height like any other distance: a person flying far above a thing is not beside it (#5251)', () => {
    // On the ground the two distances are the same, so nothing changes for someone standing beside a wall.
    expect(distanceFromAvatarM(8, 0)).toBe(8);
    expect(isNearFullDetail(distanceFromAvatarM(8, 0))).toBe(true);
    // Straight above it at the height every arrival starts from: 80 m away, not 0.
    expect(distanceFromAvatarM(0, -80)).toBe(80);
    expect(isNearFullDetail(distanceFromAvatarM(0, -80))).toBe(false);
    // Hovering a few metres over a wall is still beside it; the same band holds on the way up (10 m in, 13 m out).
    expect(isNearFullDetail(distanceFromAvatarM(3, 6))).toBe(true);
    expect(isNearFullDetail(distanceFromAvatarM(3, 12), true)).toBe(true);
    expect(isNearFullDetail(distanceFromAvatarM(3, 12), false)).toBe(false);
    expect(isNearFullDetail(distanceFromAvatarM(3, 13), true)).toBe(false);
  });

  it('a brick 10 m away would otherwise be inside the swap band, which is why it is protected', () => {
    const px = apparentSizePx(0.2, NEAR_FULL_DETAIL_M, FOV, VIEWPORT_H);
    expect(px).toBeLessThan(LOD_MID_EXIT_PX);
  });

  it('protected items use up the cap: with none left, every unprotected item simplifies', () => {
    const floor = fullDetailFloorPx([10, 20, 30], Math.max(MAX_FULL_DETAIL_ITEMS - 829, 0));
    expect([10, 20, 30].filter((p) => p >= floor)).toEqual([]);
  });

  it('and with protected items fewer than the cap, the rest keep the remaining budget', () => {
    const floor = fullDetailFloorPx([10, 20, 30, 40], 2);
    expect([10, 20, 30, 40].filter((p) => p >= floor)).toEqual([30, 40]);
  });
});

describe('setBoundingSphere (#3443)', () => {
  it('is a zero sphere for no members', () => {
    expect(setBoundingSphere([])).toEqual({ x: 0, y: 0, z: 0, radiusM: 0 });
  });

  it('is the member\'s own half-diagonal for a single member', () => {
    const sphere = setBoundingSphere([{ x: 4, y: 5, z: 6, radiusM: 2 }]);
    expect(sphere.x).toBe(4);
    expect(sphere.y).toBe(5);
    expect(sphere.z).toBe(6);
    expect(sphere.radiusM).toBeCloseTo(0.5 * Math.hypot(4, 4, 4), 9);
  });

  it('covers a wall of members far wider than any one of them', () => {
    // 100 bricks 0.2 m wide in a row 20 m long.
    const members = Array.from({ length: 100 }, (_, i) => ({ x: i * 0.2, y: 0, z: 0.1, radiusM: 0.1 }));
    const sphere = setBoundingSphere(members);
    expect(sphere.x).toBeCloseTo(9.9, 6);
    expect(sphere.radiusM).toBeGreaterThan(9.9); // at least the half-length
    // A single brick would look tiny; the wall as a whole does not.
    expect(apparentSizePx(sphere.radiusM, 40, 60, 800)).toBeGreaterThan(apparentSizePx(0.1, 40, 60, 800) * 50);
  });

  it('is never smaller than any member\'s own extent', () => {
    const members = [{ x: 0, y: 0, z: 0, radiusM: 1 }, { x: 3, y: 0, z: 0, radiusM: 0.5 }];
    const sphere = setBoundingSphere(members);
    for (const member of members) {
      expect(Math.hypot(member.x - sphere.x, member.y - sphere.y, member.z - sphere.z) + member.radiusM)
        .toBeLessThanOrEqual(sphere.radiusM * Math.sqrt(3) + 1e-9);
    }
  });
});

// #3494: which items change version first when many are due at once.
describe('largestFirst', () => {
  it('orders the items due to change by size on screen, biggest first', () => {
    const items = [{ px: 40 }, { px: 120 }, { px: 15 }, { px: 80 }];
    expect(largestFirst([0, 1, 2, 3], items)).toEqual([1, 3, 0, 2]);
  });

  it('keeps equal sizes in their original order and handles none or one', () => {
    const items = [{ px: 50 }, { px: 50 }, { px: 50 }];
    expect(largestFirst([2, 0, 1], items)).toEqual([2, 0, 1]);
    expect(largestFirst([], items)).toEqual([]);
    expect(largestFirst([1], items)).toEqual([1]);
  });
});

// #4113: among equal sizes (a set's members share its size) an upgrade goes before a downgrade, the nearer upgrade
// first and the farther downgrade first: a wall improves from the front and degrades from the back.
describe('largestFirst, ties by direction and distance', () => {
  it('serves the nearer upgrade first, and a bigger one before a nearer smaller one', () => {
    const items = [
      { px: 50, dist: 9, upgrade: true }, { px: 50, dist: 2, upgrade: true }, { px: 50, dist: 5, upgrade: true },
      { px: 80, dist: 30, upgrade: true },
    ];
    expect(largestFirst([0, 1, 2, 3], items)).toEqual([3, 1, 2, 0]);
  });

  it('serves the farther downgrade first, after the upgrades of the same size', () => {
    const items = [
      { px: 50, dist: 2, upgrade: false }, { px: 50, dist: 9, upgrade: false }, { px: 50, dist: 4, upgrade: true },
      { px: 50, dist: 6, upgrade: false },
    ];
    expect(largestFirst([0, 1, 2, 3], items)).toEqual([2, 1, 3, 0]);
  });

  it('serves an upgrade that cannot wait before a nearer one that can (#5251)', () => {
    // The far ends of a wall still on the far version at the ring, and the bricks in front on the middle one.
    const items = [
      { px: 30, dist: 9, upgrade: true }, { px: 30, dist: 14, upgrade: true, overdue: true },
      { px: 30, dist: 12, upgrade: true, overdue: true }, { px: 30, dist: 20, upgrade: false },
    ];
    expect(largestFirst([0, 1, 2, 3], items)).toEqual([2, 1, 0, 3]);
  });

  it('puts an unknown distance last, in a consistent order (upgrades and downgrades alike)', () => {
    const ups = [{ px: 50, dist: 9, upgrade: true }, { px: 50, upgrade: true }, { px: 50, dist: 2, upgrade: true }];
    expect(largestFirst([0, 1, 2], ups)).toEqual([2, 0, 1]);
    const downs = [{ px: 50, dist: 2, upgrade: false }, { px: 50, upgrade: false }, { px: 50, dist: 9, upgrade: false }];
    expect(largestFirst([0, 1, 2], downs)).toEqual([2, 0, 1]);
    expect(largestFirst([1, 0, 2], ups)).toEqual([2, 0, 1]); // the same whatever order they arrive in
  });
});

// #4113: which changes are upgrades.
describe('isTierUpgrade', () => {
  it('an upgrade is a better version than the one drawn', () => {
    expect(isTierUpgrade(TIER_FAR, TIER_MID)).toBe(true);
    expect(isTierUpgrade(TIER_FAR, TIER_FULL)).toBe(true);
    expect(isTierUpgrade(TIER_MID, TIER_FULL)).toBe(true);
    expect(isTierUpgrade(TIER_FULL, TIER_MID)).toBe(false);
    expect(isTierUpgrade(TIER_MID, TIER_MID)).toBe(false);
  });
});

// #4113: the measure the walk e2e reads each frame.
describe('tierSizeSummary (#5845)', () => {
  it('reads the largest size each version is shown at, in view and in all, and counts what stands above each mark', () => {
    const rows = [
      { tier: 'far', px: 20, inView: true },
      { tier: 'far', px: 40, inView: true }, // above 36
      { tier: 'far', px: 60, inView: true }, // above 36 and 54
      { tier: 'far', px: 95.26, inView: false }, // above every mark, but behind the camera
      { tier: 'mid', px: 70, inView: true },
      { tier: 'mid', px: 120, inView: true }, // above 110
      { tier: 'full', px: 200, inView: true },
      { tier: 'hidden', px: 500, inView: true }, // not drawn: not counted
      { tier: 'far', px: NaN, inView: true },
    ];
    const sizes = tierSizeSummary(rows);
    expect(sizes.inView.far).toEqual({ count: 3, pxMax: 60, pxMin: 20, overPx: { 36: 2, 54: 1, 80: 0 } });
    expect(sizes.all.far).toEqual({ count: 4, pxMax: 95.3, pxMin: 20, overPx: { 36: 3, 54: 2, 80: 1 } });
    expect(sizes.inView.mid).toEqual({ count: 2, pxMax: 120, pxMin: 70, overPx: { 110: 1, 165: 0 } });
    expect(sizes.inView.full).toEqual({ count: 1, pxMax: 200, pxMin: 200, overPx: {} });
  });

  it('answers empty buckets for a scene with nothing drawn', () => {
    const sizes = tierSizeSummary([]);
    expect(sizes.inView.far).toEqual({ count: 0, pxMax: null, pxMin: null, overPx: { 36: 0, 54: 0, 80: 0 } });
    expect(sizes.all.mid.count).toBe(0);
  });
});

describe('orderViolations', () => {
  it('is 0 for a wall that improves from the front, however many versions it shows', () => {
    const wall = [{ d: 2, rank: 2 }, { d: 4, rank: 2 }, { d: 6, rank: 1 }, { d: 8, rank: 1 }, { d: 10, rank: 0 }];
    expect(orderViolations(wall)).toBe(0);
    expect(orderViolations([])).toBe(0);
    expect(orderViolations([{ d: 3, rank: 0 }])).toBe(0);
  });

  it("counts the owner's band: near bricks on far while farther ones already have mid", () => {
    const wall = [
      ...Array.from({ length: 4 }, (_, i) => ({ d: 2 + i, rank: 0 })), // nearest four still far
      ...Array.from({ length: 6 }, (_, i) => ({ d: 8 + i, rank: 1 })), // the ones behind have mid
    ];
    expect(orderViolations(wall)).toBe(4);
  });

  it('does not count bricks at the same distance against each other', () => {
    expect(orderViolations([{ d: 5, rank: 0 }, { d: 5, rank: 2 }])).toBe(0);
    expect(orderViolations([{ d: 5, rank: 0 }, { d: 6, rank: 2 }])).toBe(1);
  });
});

// #4003: entering a heavy lándlet. The measured case: 1,650 bricks of 5,120 triangles (8,448,000) plus
// 40 mixed items, all drawn from their full model until their versions attach.
describe('holdBackUnready', () => {
  const BRICK = 5120;
  const wall = (count) => Array.from({ length: count }, (_, i) => ({ tris: BRICK, dist: i, sticky: false }));

  it('lets in the nearest items up to the triangle budget and holds the rest', () => {
    const items = wall(1650);
    const held = holdBackUnready(items);
    const drawn = items.filter((_, i) => !held[i]);
    const drawnTriangles = drawn.reduce((sum, item) => sum + item.tris, 0);
    expect(drawnTriangles).toBeLessThanOrEqual(MAX_FULL_DETAIL_TRIANGLES);
    expect(drawn.length).toBe(Math.floor(MAX_FULL_DETAIL_TRIANGLES / BRICK)); // 234
    // The nearest are the ones drawn, never a far one in front of a near one.
    held.forEach((isHeld, i) => { if (!isHeld) expect(i).toBeLessThan(drawn.length); });
    // From 8,448,000 triangles in the first frame to at most the budget.
    expect(items.reduce((sum, item) => sum + item.tris, 0)).toBe(8_448_000);
    expect(drawnTriangles).toBeLessThan(items.length * BRICK * 0.15);
  });

  it('draws everything when it fits, and never holds an item of unknown size', () => {
    expect(holdBackUnready(wall(100))).toEqual(Array(100).fill(false));
    expect(holdBackUnready([{ tris: 0, dist: 1 }, { tris: undefined, dist: 2 }])).toEqual([false, false]);
  });

  it('always lets in the nearest item, even one bigger than the budget', () => {
    expect(holdBackUnready([{ tris: 5_000_000, dist: 1 }, { tris: 10, dist: 2 }])).toEqual([false, true]);
  });

  it('keeps an item that is already drawn drawn, and counts it against the budget first', () => {
    const items = wall(300);
    items[299].sticky = true; // far away but already on screen
    const held = holdBackUnready(items);
    expect(held[299]).toBe(false);
    const drawn = items.filter((_, i) => !held[i]).reduce((sum, item) => sum + item.tris, 0);
    expect(drawn).toBeLessThanOrEqual(MAX_FULL_DETAIL_TRIANGLES);
  });

  it('is empty for no items', () => {
    expect(holdBackUnready([])).toEqual([]);
  });
});

describe('a set steps full, mid, far, and takes far only where its parts are tiny (#4113)', () => {
  it('keeps a part that is 14 to 20 px wide on mid, where a lone item would already be far', () => {
    for (const px of [14, 17, 20, 23]) {
      expect(nextSetTier(TIER_MID, px)).toBe(TIER_MID);
      expect(nextSetTier(TIER_FULL, px)).toBe(TIER_MID);
    }
    expect(nextTier(TIER_MID, 17)).toBe(TIER_FAR); // the old rule for a single item, unchanged
  });

  it('takes far only under the set far size, and has a gap before coming back', () => {
    expect(LOD_SET_FAR_ENTER_PX).toBeLessThan(LOD_FAR_ENTER_PX);
    expect(LOD_SET_FAR_EXIT_PX).toBeGreaterThan(LOD_SET_FAR_ENTER_PX);
    expect(nextSetTier(TIER_MID, LOD_SET_FAR_ENTER_PX - 1)).toBe(TIER_FAR);
    expect(nextSetTier(TIER_FAR, (LOD_SET_FAR_ENTER_PX + LOD_SET_FAR_EXIT_PX) / 2)).toBe(TIER_FAR);
    expect(nextSetTier(TIER_FAR, LOD_SET_FAR_EXIT_PX + 1)).toBe(TIER_MID);
  });

  it('walking in from far reads far, mid, mid..., full, never skipping mid', () => {
    let tier = TIER_FAR;
    const seen = [];
    for (let px = 6; px <= 130; px += 1) {
      tier = nextSetTier(tier, px);
      if (seen[seen.length - 1] !== tier) seen.push(tier);
    }
    expect(seen).toEqual([TIER_FAR, TIER_MID, TIER_FULL]);
  });
});

describe('the read-out says why each item ended where it did (#4113)', () => {
  it('names the rule that decided each one', () => {
    const items = [
      { px: 200, wanted: TIER_FULL, protected: true, tris: 5000, dist: 2 },
      { px: 200, wanted: TIER_FULL, protected: true, tris: 5000, dist: 9 },
      { px: 50, wanted: TIER_MID, protected: false, tris: 5000, dist: 30 },
    ];
    const reasons = [];
    const tiers = budgetedTiers(items, undefined, undefined, 6000, reasons);
    expect(tiers).toEqual([TIER_FULL, TIER_MID, TIER_MID]);
    expect(reasons).toEqual(['beside the avatar', 'triangle budget', 'size']);
  });

  it('leaves a call without a read-out untouched', () => {
    const items = [{ px: 50, wanted: TIER_MID, protected: false }];
    expect(budgetedTiers(items)).toEqual([TIER_MID]);
  });
});

describe('a set whose far versions carry their sides\' picture is judged at a lone product\'s sizes (#5845)', () => {
  it('between the cautious sizes and a lone product\'s, such a set stays on far where a set of flat far versions wants the middle version', () => {
    for (const px of [LOD_SET_FAR_EXIT_PX + 1, 20, LOD_FAR_ENTER_PX - 1]) {
      expect(nextSetTier(TIER_MID, px)).toBe(TIER_MID); // as before
      expect(nextSetTier(TIER_MID, px, true)).toBe(TIER_FAR);
      expect(nextSetTier(TIER_FAR, px, true)).toBe(TIER_FAR);
      expect(nextSetTier(TIER_FAR, px, true)).toBe(nextTier(TIER_FAR, px));
    }
  });
  it('it takes and leaves far exactly where a lone product does, with the same hysteresis', () => {
    for (const current of [undefined, TIER_FULL, TIER_MID, TIER_FAR]) {
      for (let px = 2; px <= 140; px += 1) expect(nextSetTier(current, px, true)).toBe(nextTier(current, px));
    }
    expect(nextSetTier(TIER_FAR, LOD_FAR_EXIT_PX - 1, true)).toBe(TIER_FAR);
    expect(nextSetTier(TIER_FAR, LOD_FAR_EXIT_PX, true)).toBe(TIER_MID);
  });
  it('the live brick (0.414 m across, a 60 degree view 844 px tall): outside the 10 m ring a pictured wall asks for no middle version at all on the way in', () => {
    // On the way in a brick is on far until it is 36 px, which is 8.4 m off: inside the ring, where it is the full model.
    const pxAt = (m) => apparentSizePx(0.207, m, 60, 844);
    let wantedMid = 0;
    let tier = TIER_FAR;
    for (let m = 60; m >= 10; m -= 0.25) {
      tier = nextSetTier(tier, pxAt(m), true);
      if (tier === TIER_MID) wantedMid++;
    }
    expect(wantedMid).toBe(0);
    // The same wall with flat far versions asks for the middle version from about 21 m in: every brick between there and the ring.
    tier = TIER_FAR;
    let firstMidM = null;
    for (let m = 60; m >= 10; m -= 0.25) {
      tier = nextSetTier(tier, pxAt(m));
      if (tier === TIER_MID && firstMidM === null) firstMidM = m;
    }
    expect(firstMidM).toBeGreaterThan(20);
    expect(firstMidM).toBeLessThan(23);
  });
  it('such a set is judged by its biggest member seen from its nearest one, however little the whole set costs', () => {
    // Twelve bricks, 1.5 m across as a set, 60 m off: 64,000 triangles whole, far under the whole-judgement limit.
    const set = { sphere: { radiusM: 0.9 }, centerDistanceM: 60, maxMemberRadiusM: 0.207, nearestMemberDistanceM: 59.5, fullTriangles: 12 * 5320 };
    const whole = setApparentPx(set, 60, 844);
    const byMember = setApparentPx({ ...set, farPictured: true }, 60, 844);
    expect(whole).toBeCloseTo(apparentSizePx(0.9, 60, 60, 844), 6);
    expect(byMember).toBeCloseTo(apparentSizePx(0.207, 59.5, 60, 844), 6);
    expect(nextSetTier(TIER_FAR, whole)).toBe(TIER_MID); // 22 px as a whole: past the cautious size, so it asked for the middle version
    expect(nextSetTier(TIER_FAR, byMember, true)).toBe(TIER_FAR); // each brick is 5 px wide
    // A flat set, or one whose versions are not in yet, is judged as before.
    expect(setApparentPx({ ...set, farPictured: false }, 60, 844)).toBe(whole);
  });
  it('an upgrade is overdue at a lone product\'s size, not the cautious one', () => {
    expect(versionOverdue('far', 'mid', LOD_SET_FAR_EXIT_PX * 1.5, true)).toBe(true);
    expect(versionOverdue('far', 'mid', LOD_SET_FAR_EXIT_PX * 1.5, true, true)).toBe(false);
    expect(versionOverdue('far', 'mid', LOD_FAR_EXIT_PX * 1.5 - 1, true, true)).toBe(false);
    expect(versionOverdue('far', 'mid', LOD_FAR_EXIT_PX * 1.5, true, true)).toBe(true);
  });
});

describe('versionOverdue (#4113)', () => {
  it('a set member on far is overdue once it is 1.5x past the set far exit, not before', () => {
    expect(versionOverdue('far', 'mid', LOD_SET_FAR_EXIT_PX * 1.5 - 1, true)).toBe(false);
    expect(versionOverdue('far', 'mid', LOD_SET_FAR_EXIT_PX * 1.5, true)).toBe(true);
    // the owner's recording: a far brick 60 to 80 px tall
    expect(versionOverdue('far', 'full', 70, true)).toBe(true);
  });
  it('a lone item on far uses the plain far exit', () => {
    expect(versionOverdue('far', 'mid', LOD_FAR_EXIT_PX * 1.5 - 1, false)).toBe(false);
    expect(versionOverdue('far', 'mid', LOD_FAR_EXIT_PX * 1.5, false)).toBe(true);
  });
  it('a member on mid is overdue well past the mid exit', () => {
    expect(versionOverdue('mid', 'full', LOD_MID_EXIT_PX * 1.5 - 1, true)).toBe(false);
    expect(versionOverdue('mid', 'full', LOD_MID_EXIT_PX * 1.5, true)).toBe(true);
  });
  it('only an upgrade can be overdue: a better version than needed is never seen', () => {
    expect(versionOverdue('full', 'mid', 1, true)).toBe(false);
    expect(versionOverdue('mid', 'far', 1, true)).toBe(false);
    expect(versionOverdue('far', 'far', 500, true)).toBe(false);
  });
});

describe('the middle version has a triangle budget (#5738)', () => {
  const BRICK = 5320; // the live brick; its middle version is counted as MID_TRIANGLE_RATIO of this
  const midTriangles = (tiers) => tiers.filter((t) => t === TIER_MID).length * BRICK * MID_TRIANGLE_RATIO;
  const budget = (items, reasons = null) => budgetedTiers(items, undefined, undefined, undefined, reasons, MAX_MID_DETAIL_TRIANGLES);

  it('standing inside a 3,942-brick build: the nearest are full, the next are middle within the budget, the rest far', () => {
    // Every set is beside the avatar, so every brick is protected and asks for its full model (the live court).
    const items = Array.from({ length: 3942 }, (_, i) => ({ px: 100, wanted: TIER_FULL, protected: true, tris: BRICK, dist: 1 + i * 0.006 }));
    const before = budgetedTiers(items);
    expect(before.filter((t) => t === TIER_MID).length).toBe(3942 - 225); // what Shop drew: 3,717 middle versions, 5.9 M by this estimate
    const tiers = budget(items);
    expect(tiers.filter((t) => t === TIER_FULL).length).toBe(225);
    expect(midTriangles(tiers)).toBeLessThanOrEqual(MAX_MID_DETAIL_TRIANGLES);
    expect(midTriangles(tiers)).toBeGreaterThan(MAX_MID_DETAIL_TRIANGLES - BRICK);
    // In order of distance: full, then middle, then far, with no better version beyond a worse one.
    const rank = { [TIER_FULL]: 2, [TIER_MID]: 1, [TIER_FAR]: 0 };
    for (let i = 1; i < tiers.length; i++) expect(rank[tiers[i]]).toBeLessThanOrEqual(rank[tiers[i - 1]]);
  });

  it('a set away from the avatar is kept whole when it fits, nearest set first, even though its members tie on size', () => {
    const wall = (group, count, dist) => Array.from({ length: count }, () => ({ px: 20, wanted: TIER_MID, protected: false, tris: BRICK, dist, group }));
    const items = [...wall('near', 400, 15), ...wall('next', 300, 25), ...wall('farther', 300, 40)];
    const tiers = budget(items);
    expect(new Set(tiers.slice(0, 700))).toEqual(new Set([TIER_MID]));
    // 300 more do not fit after the two nearer sets: the third keeps the middle version for the 51 that do.
    expect(tiers.slice(700).filter((t) => t === TIER_MID).length).toBe(Math.floor(MAX_MID_DETAIL_TRIANGLES / (BRICK * MID_TRIANGLE_RATIO)) - 700);
    expect(tiers.slice(700).filter((t) => t === TIER_FAR).length).toBe(1000 - Math.floor(MAX_MID_DETAIL_TRIANGLES / (BRICK * MID_TRIANGLE_RATIO)));
    expect(midTriangles(tiers)).toBeLessThanOrEqual(MAX_MID_DETAIL_TRIANGLES);
  });

  it('a set that does not fit is cut from its far end, not sent to the far version whole (#5251: the 829-brick wall)', () => {
    // The wall seen from 15 m, square on: 83 bricks a course, ten courses, each brick at its own distance.
    const items = Array.from({ length: 829 }, (_, i) => ({
      px: 20, wanted: TIER_MID, protected: false, tris: BRICK, dist: Math.hypot(15, ((i % 83) - 41) * 0.19), group: 'wall', current: TIER_FAR,
    }));
    const tiers = budget(items);
    const mid = tiers.filter((t) => t === TIER_MID).length;
    expect(mid).toBe(Math.floor(MAX_MID_DETAIL_TRIANGLES / (BRICK * MID_TRIANGLE_RATIO))); // 751 of 829
    // The ones left on the far version are the farthest: no brick is on a worse version than one farther away.
    const farthestMid = Math.max(...items.filter((_, i) => tiers[i] === TIER_MID).map((item) => item.dist));
    const nearestFar = Math.min(...items.filter((_, i) => tiers[i] === TIER_FAR).map((item) => item.dist));
    expect(nearestFar).toBeGreaterThanOrEqual(farthestMid);
  });

  it('the cut through a set does not move for a step: a member already on the middle version keeps it', () => {
    const count = Math.floor(MAX_MID_DETAIL_TRIANGLES / (BRICK * MID_TRIANGLE_RATIO));
    // As many bricks as the budget holds, on the middle version 22 m off, and 200 of the same set a metre nearer on far.
    const items = [
      ...Array.from({ length: count }, () => ({ px: 20, wanted: TIER_MID, protected: false, tris: BRICK, dist: 22, group: 'wall', current: TIER_MID })),
      ...Array.from({ length: 200 }, () => ({ px: 20, wanted: TIER_MID, protected: false, tris: BRICK, dist: 21, group: 'wall', current: TIER_FAR })),
    ];
    const tiers = budget(items);
    expect(new Set(tiers.slice(0, count))).toEqual(new Set([TIER_MID]));
    expect(new Set(tiers.slice(count))).toEqual(new Set([TIER_FAR]));
  });

  it('stepping back from a wall, the cut falls on its far ends, not on the full bricks in front of the avatar', () => {
    // The 829-brick wall just outside the ring: the 225 nearest are still on full, the rest on the middle version.
    const items = Array.from({ length: 829 }, (_, i) => ({
      px: 22, wanted: TIER_MID, protected: false, tris: BRICK, dist: Math.hypot(13.5, ((i % 83) - 41) * 0.19), group: 'wall',
    }));
    const byDistance = items.map((_, i) => i).sort((a, b) => items[a].dist - items[b].dist);
    byDistance.forEach((index, rank) => { items[index].current = rank < 225 ? TIER_FULL : TIER_MID; });
    const tiers = budget(items);
    const farthestMid = Math.max(...items.filter((_, i) => tiers[i] === TIER_MID).map((item) => item.dist));
    const nearestFar = Math.min(...items.filter((_, i) => tiers[i] === TIER_FAR).map((item) => item.dist));
    expect(tiers.filter((t) => t === TIER_FAR).length).toBe(78);
    expect(nearestFar).toBeGreaterThanOrEqual(farthestMid);
  });

  it('a set already on its middle version keeps it a little over the budget, and one arriving that far over takes what fits', () => {
    const count = Math.ceil((MAX_MID_DETAIL_TRIANGLES * 1.08) / (BRICK * MID_TRIANGLE_RATIO));
    const wall = (current) => Array.from({ length: count }, () => ({ px: 20, wanted: TIER_MID, protected: false, tris: BRICK, dist: 20, group: 'wall', current }));
    expect(new Set(budget(wall(TIER_MID)))).toEqual(new Set([TIER_MID]));
    const arriving = budget(wall(TIER_FAR));
    expect(arriving.filter((t) => t === TIER_MID).length).toBe(Math.floor(MAX_MID_DETAIL_TRIANGLES / (BRICK * MID_TRIANGLE_RATIO)));
    expect(arriving.filter((t) => t === TIER_FAR).length).toBeGreaterThan(0);
  });

  it('counts what the middle version really costs where that is known: the 829-brick wall arrives whole (#5251)', () => {
    const wall = (midTris) => Array.from({ length: 829 }, (_, i) => ({
      px: 20, wanted: TIER_MID, protected: false, tris: BRICK, midTris, dist: Math.hypot(15, ((i % 83) - 41) * 0.19), group: 'wall', current: TIER_FAR,
    }));
    // 829 x 1,458 is 1,208,682: a hair over the budget, inside what an arriving set is allowed.
    expect(new Set(budget(wall(1458)))).toEqual(new Set([TIER_MID]));
    // A product with no middle version is drawn from its full model, and is counted as that.
    expect(budget(wall(BRICK)).filter((t) => t === TIER_MID).length).toBe(Math.floor(MAX_MID_DETAIL_TRIANGLES / BRICK));
    // Not known yet (versions still loading): the estimate, which cuts the far ends.
    expect(budget(wall(0)).filter((t) => t === TIER_MID).length).toBe(751);
  });

  it('beside the avatar the line between middle and far does not move for a step', () => {
    const count = Math.floor(MAX_MID_DETAIL_TRIANGLES / (BRICK * MID_TRIANGLE_RATIO));
    // Exactly the budget of bricks already on the middle version at 12 m, and as many on the far version a metre nearer.
    // (The 225 nearest of all use up the full budget, as they do in the court.)
    const items = [
      ...Array.from({ length: 225 }, () => ({ px: 60, wanted: TIER_FULL, protected: true, tris: BRICK, dist: 2, current: TIER_FULL })),
      ...Array.from({ length: count }, () => ({ px: 60, wanted: TIER_FULL, protected: true, tris: BRICK, dist: 12, current: TIER_MID })),
      ...Array.from({ length: count }, () => ({ px: 60, wanted: TIER_FULL, protected: true, tris: BRICK, dist: 11, current: TIER_FAR })),
    ];
    const tiers = budget(items);
    expect(new Set(tiers.slice(0, 225))).toEqual(new Set([TIER_FULL]));
    expect(new Set(tiers.slice(225, 225 + count))).toEqual(new Set([TIER_MID]));
    expect(new Set(tiers.slice(225 + count))).toEqual(new Set([TIER_FAR]));
  });

  it('a thing on its own keeps the middle version its size asked for, though nearer bricks would use the budget up', () => {
    // Thousands of bricks beside the avatar, and one product standing alone 33 m off, 40 px tall.
    const bricks = Array.from({ length: 3000 }, (_, i) => ({ px: 100, wanted: TIER_FULL, protected: true, tris: BRICK, dist: 1 + i * 0.01 }));
    const statue = { px: 40, wanted: TIER_MID, protected: false, tris: 24000, dist: 33 };
    const tiers = budget([...bricks, statue]);
    expect(tiers[3000]).toBe(TIER_MID);
    expect(midTriangles(tiers.slice(0, 3000)) + statue.tris * MID_TRIANGLE_RATIO).toBeLessThanOrEqual(MAX_MID_DETAIL_TRIANGLES);
    expect(tiers.filter((t) => t === TIER_FAR).length).toBeGreaterThan(2000);
  });

  it('says why, leaves what it cannot count alone, and does nothing unless a budget is given', () => {
    const items = [
      ...Array.from({ length: 1000 }, (_, i) => ({ px: 30, wanted: TIER_MID, protected: false, tris: BRICK, dist: 5 + i * 0.01 })),
      { px: 30, wanted: TIER_MID, protected: false, tris: 0, dist: 500 },
    ];
    const reasons = [];
    const tiers = budget(items, reasons);
    expect(tiers[1000]).toBe(TIER_MID); // unknown triangle count: not counted, not cut
    expect(tiers[999]).toBe(TIER_FAR);
    expect(reasons[999]).toBe('mid triangle budget');
    expect(reasons[0]).toBe('size');
    expect(new Set(budgetedTiers(items))).toEqual(new Set([TIER_MID])); // Build calls it without one and has its own (#5701)
  });
});

describe('under the middle version\'s budget, a soft one takes the small ones first (#5985)', () => {
  const BRICK = 5320;
  const MID = 1458; // the live brick's middle version
  const HARD_KEEPS = Math.floor(MAX_MID_DETAIL_TRIANGLES / MID); // 823 bricks
  // What Shop passes: the hard budget, and the soft one with each item's own size on screen (`own`).
  const hardOnly = (items) => budgetedTiers(items, undefined, undefined, undefined, null, MAX_MID_DETAIL_TRIANGLES);
  const budget = (items, reasons = null, softCap = MID_SOFT_DETAIL_TRIANGLES) => budgetedTiers(
    items, undefined, undefined, undefined, reasons, MAX_MID_DETAIL_TRIANGLES, { cap: softCap, ownPxAt: (index) => items[index].own },
  );
  // One brick `distM` from the eye and the avatar alike: 150 px tall at 2 m, 36 px at 8.33 m.
  const brick = (distM, extra = {}) => ({ px: 150, own: 300 / distM, wanted: TIER_MID, protected: false, tris: BRICK, midTris: MID, dist: distM, group: 'wall', farPictured: true, current: TIER_FAR, ...extra });
  // A deep build: one set of 1,600 bricks running away from the eye, from 2 m to 82 m. 2.3 million triangles of middle
  // version, so the hard budget keeps its nearest 823 (out to 43 m, 7 px) and sends the rest far.
  const deep = (extraAt = () => ({})) => Array.from({ length: 1600 }, (_, i) => brick(2 + i * 0.05, extraAt(i)));
  const midCount = (tiers) => tiers.filter((t) => t === TIER_MID).length;

  it('the soft budget is half the hard one', () => {
    expect(MID_SOFT_DETAIL_TRIANGLES).toBe(MAX_MID_DETAIL_TRIANGLES / 2);
  });

  it('a build the hard budget takes whole is left exactly as it was: an 829-brick wall, face on or at an angle (#5251, #5845)', () => {
    const faceOn = Array.from({ length: 829 }, () => brick(7.5)); // every brick 40 px
    expect(new Set(budget(faceOn))).toEqual(new Set([TIER_MID]));
    const atAnAngle = Array.from({ length: 829 }, (_, i) => brick(3 + i * 0.03)); // 100 px down to 11 px along the wall
    expect(new Set(hardOnly(atAnAngle))).toEqual(new Set([TIER_MID]));
    expect(new Set(budget(atAnAngle))).toEqual(new Set([TIER_MID])); // no line across it
  });

  it('a deep build gives up its smallest bricks down to the soft budget, and none at or over the size a far version hands over at', () => {
    const items = deep();
    const hard = hardOnly(items);
    expect(midCount(hard)).toBe(HARD_KEEPS);
    const tiers = budget(items);
    const taken = items.filter((_, i) => hard[i] === TIER_MID && tiers[i] === TIER_FAR);
    expect(midCount(tiers)).toBe(Math.floor(MID_SOFT_DETAIL_TRIANGLES / MID)); // 411
    expect(Math.max(...taken.map((item) => item.own))).toBeLessThan(LOD_FAR_EXIT_PX);
    // Smallest first: everything it took is smaller on screen than everything it left.
    expect(Math.max(...taken.map((item) => item.own))).toBeLessThan(Math.min(...items.filter((_, i) => tiers[i] === TIER_MID).map((item) => item.own)));
    // What the hard budget sent far stays far.
    items.forEach((_, i) => { if (hard[i] === TIER_FAR) expect(tiers[i]).toBe(TIER_FAR); });
  });

  it('the size is the promise, not the budget: asked for far less, it still takes nothing at or over 36 px', () => {
    const items = deep();
    const tiers = budget(items, null, 1);
    const left = items.filter((_, i) => tiers[i] === TIER_MID);
    expect(left.length).toBe(127); // the bricks within 8.33 m
    expect(Math.min(...left.map((item) => item.own))).toBeGreaterThanOrEqual(LOD_FAR_EXIT_PX);
  });

  it('a brick already on the middle version is only taken under the size a lone product leaves it at, so the line does not flip as the eye moves a step', () => {
    // Index 150 is 9.5 m off (31.6 px), index 151 is 9.55 m (31.4 px), index 300 is 17 m (17.6 px).
    const items = deep((i) => (i === 150 || i === 300 ? { current: TIER_MID } : i === 152 ? { current: undefined } : {}));
    const tiers = budget(items, null, 1);
    expect(tiers[150]).toBe(TIER_MID); // inside the 24 to 36 px band and drawn on the middle version: stays
    expect(tiers[151]).toBe(TIER_FAR); // the same size, drawn far: stays far
    expect(tiers[152]).toBe(TIER_FAR); // not drawn yet: judged as far
    expect(tiers[300]).toBe(TIER_FAR); // under 24 px: goes, whatever it is drawn on
    expect(items[150].own).toBeGreaterThan(LOD_FAR_ENTER_PX);
    expect(items[300].own).toBeLessThan(LOD_FAR_ENTER_PX);
  });

  it('only a far version that carries its sides\' picture is shown in place of a middle one', () => {
    const items = deep(() => ({ farPictured: false }));
    expect(budget(items)).toEqual(hardOnly(items));
  });

  it('says why, for the read-out, and does nothing where no soft budget is passed (Build) or it is set to the hard one', () => {
    const items = deep();
    const reasons = [];
    const tiers = budget(items, reasons);
    expect(tiers[HARD_KEEPS - 1]).toBe(TIER_FAR);
    expect(reasons[HARD_KEEPS - 1]).toBe('mid soft budget'); // the smallest brick the hard budget had kept
    expect(reasons[1599]).toBe('mid triangle budget');
    expect(reasons[0]).toBe('size');
    expect(budget(items, null, MAX_MID_DETAIL_TRIANGLES)).toEqual(hardOnly(items)); // the way back
  });
});
