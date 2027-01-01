import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ATTENTION_FLOOR_TOP_M,
  ATTENTION_MAX_BELOW_RAD,
  attentionAimZ,
  attentionBearingAndDistance,
  attentionDistanceAndDot,
  couldBeWithinAttention,
  couldBeWithinAttentionBearing,
  createAttentionNearby,
  ATTENTION_NEARBY_SLACK_M,
  ATTENTION_NEARBY_MAX_AGE_MS,
  hasSustainedAttention,
  isWithinAttentionRange,
  nextAttentionElapsedS,
  pickNearestInRange,
  yawRotatedForward,
} from './attention.js';

const RANGE = { radiusM: 4, fovCos: Math.cos((20 * Math.PI) / 180) };

describe('isWithinAttentionRange', () => {
  it('accepts a close, centered candidate', () => {
    expect(isWithinAttentionRange(2, 1, RANGE)).toBe(true);
  });

  it('rejects a candidate beyond the radius, even dead-center', () => {
    expect(isWithinAttentionRange(5, 1, RANGE)).toBe(false);
  });

  it('rejects a close candidate outside the field of view', () => {
    expect(isWithinAttentionRange(2, 0, RANGE)).toBe(false);
  });

  it('treats the radius and FOV edges as inclusive', () => {
    expect(isWithinAttentionRange(RANGE.radiusM, RANGE.fovCos, RANGE)).toBe(true);
  });
});

describe('pickNearestInRange', () => {
  it('returns null when nothing qualifies', () => {
    const candidates = [
      { id: 'far', distanceM: 10, dot: 1 },
      { id: 'off-center', distanceM: 1, dot: 0 },
    ];
    expect(pickNearestInRange(candidates, RANGE)).toBeNull();
  });

  it('picks the nearest of several qualifying candidates', () => {
    const candidates = [
      { id: 'far', distanceM: 3, dot: 1 },
      { id: 'near', distanceM: 1, dot: 1 },
      { id: 'mid', distanceM: 2, dot: 1 },
    ];
    expect(pickNearestInRange(candidates, RANGE)).toBe('near');
  });

  it('ignores out-of-range/out-of-view candidates even if they would otherwise be nearest', () => {
    const candidates = [
      { id: 'closer-but-behind', distanceM: 0.5, dot: -1 },
      { id: 'qualifies', distanceM: 3, dot: 1 },
    ];
    expect(pickNearestInRange(candidates, RANGE)).toBe('qualifies');
  });

  it('keeps the first-seen candidate on an exact distance tie', () => {
    const candidates = [
      { id: 'first', distanceM: 2, dot: 1 },
      { id: 'second', distanceM: 2, dot: 1 },
    ];
    expect(pickNearestInRange(candidates, RANGE)).toBe('first');
  });
});

describe('nextAttentionElapsedS', () => {
  it('accumulates dt while the same target stays current', () => {
    expect(nextAttentionElapsedS('a', 'a', 1.2, 0.5)).toBeCloseTo(1.7, 10);
  });

  it('resets to 0 when the target changes', () => {
    expect(nextAttentionElapsedS('b', 'a', 1.2, 0.5)).toBe(0);
  });

  it('resets to 0 when there is no candidate at all', () => {
    expect(nextAttentionElapsedS(null, 'a', 1.2, 0.5)).toBe(0);
  });

  it('starts accumulating from 0 on a brand-new target', () => {
    expect(nextAttentionElapsedS('a', null, 0, 0.5)).toBe(0);
  });
});

describe('attentionDistanceAndDot', () => {
  it('measures distance and dot from the given anchor, not the world origin', () => {
    const anchor = { x: 10, y: 0, z: 0 };
    const forward = { x: 0, y: 1, z: 0 };
    const item = { x: 10, y: 3, z: 0 }; // 3m ahead of the anchor along forward
    const { distanceM, dot } = attentionDistanceAndDot(anchor, forward, item);
    expect(distanceM).toBeCloseTo(3, 10);
    expect(dot).toBeCloseTo(1, 10);
  });

  it('reports a negative dot for an item behind the anchor', () => {
    const anchor = { x: 0, y: 0, z: 0 };
    const forward = { x: 0, y: 1, z: 0 };
    const item = { x: 0, y: -2, z: 0 };
    const { dot } = attentionDistanceAndDot(anchor, forward, item);
    expect(dot).toBeCloseTo(-1, 10);
  });

  it('does not divide by zero for an item exactly at the anchor', () => {
    const anchor = { x: 1, y: 2, z: 3 };
    const forward = { x: 0, y: 1, z: 0 };
    const { distanceM, dot } = attentionDistanceAndDot(anchor, forward, { x: 1, y: 2, z: 3 });
    expect(distanceM).toBe(0);
    expect(Number.isFinite(dot)).toBe(true);
  });

  it('regression (#1592): an item behind the shopper must not register as in view, even though it would from a trailing chase camera\'s own position', () => {
    const shopperAnchor = { x: 0, y: 0, z: 0 };
    const forward = { x: 0, y: 1, z: 0 }; // shopper (and camera) facing +y
    const itemBehindShopper = { x: 0, y: -2, z: 0 }; // 2m behind the shopper

    // Correct: anchored on the shopper's own position.
    const correct = attentionDistanceAndDot(shopperAnchor, forward, itemBehindShopper);
    expect(correct.dot).toBeLessThan(0);

    // The bug this replaced: anchoring on a chase camera trailing 4.2m
    // behind the shopper along `forward` puts the camera at y=-4.2 — from
    // there, the item at y=-2 is actually *ahead* of the camera (dot > 0),
    // which is exactly how #1592's "reaches behind himself" symptom
    // happened.
    const trailingCameraAnchor = { x: 0, y: -4.2, z: 0 };
    const fromTrailingCamera = attentionDistanceAndDot(trailingCameraAnchor, forward, itemBehindShopper);
    expect(fromTrailingCamera.dot).toBeGreaterThan(0);
  });
});

describe('yawRotatedForward', () => {
  it('returns the same vector unchanged when the two yaws match', () => {
    const forward = { x: 0.6, y: 0.8, z: 0.1 };
    expect(yawRotatedForward(forward, 1.2, 1.2)).toEqual(forward);
  });

  it('rotates a horizontal forward vector by the angular difference between the yaws', () => {
    const forward = { x: 0, y: 1, z: 0 };
    const rotated = yawRotatedForward(forward, 0, Math.PI / 2);
    expect(rotated.x).toBeCloseTo(-1, 10);
    expect(rotated.y).toBeCloseTo(0, 10);
    expect(rotated.z).toBeCloseTo(0, 10);
  });

  it('carries the input z component through unchanged', () => {
    const forward = { x: 1, y: 0, z: 0.5 };
    const rotated = yawRotatedForward(forward, 0, Math.PI);
    expect(rotated.z).toBe(0.5);
  });

  it('regression (#1814): a body facing away from an item the camera is still looking at must not register as in view', () => {
    const anchor = { x: 0, y: 0, z: 0 };
    const itemAheadOfCamera = { x: 0, y: 5, z: 0 }; // 5m along the camera's own look direction
    const cameraForward = { x: 0, y: 1, z: 0 };
    const cameraYaw = 0;

    // The old bug: gating directly on the camera's forward registers the
    // item as in view regardless of which way the avatar's body faces.
    const fromCamera = attentionDistanceAndDot(anchor, cameraForward, itemAheadOfCamera);
    expect(fromCamera.dot).toBeGreaterThan(0);

    // The fix: with the avatar's body turned 180 degrees away from the
    // camera's own look direction (backed up facing away from the item),
    // the body-facing-derived forward must report the item as behind it.
    const avatarFacing = Math.PI;
    const bodyForward = yawRotatedForward(cameraForward, cameraYaw, avatarFacing);
    const fromBody = attentionDistanceAndDot(anchor, bodyForward, itemAheadOfCamera);
    expect(fromBody.dot).toBeLessThan(0);
  });
});

describe('hasSustainedAttention', () => {
  it('is false with no target regardless of elapsed time', () => {
    expect(hasSustainedAttention(null, 100, 1.5)).toBe(false);
  });

  it('is false before the dwell threshold is reached', () => {
    expect(hasSustainedAttention('a', 1.49, 1.5)).toBe(false);
  });

  it('is true once the dwell threshold is reached or passed', () => {
    expect(hasSustainedAttention('a', 1.5, 1.5)).toBe(true);
    expect(hasSustainedAttention('a', 5, 1.5)).toBe(true);
  });
});

// #6063: the cheap test stands in front of the exact one for every placement of every loaded lándlet, every frame.
describe('couldBeWithinAttention', () => {
  const anchor = { x: 100, y: 200, z: 1.5 };
  const group = { x: 90, y: 190, z: 0.25 };

  it('passes over a placement far out of reach and keeps one inside it', () => {
    expect(couldBeWithinAttention(anchor, group, { x: 60, y: 10, z: 0 }, 4)).toBe(false);
    expect(couldBeWithinAttention(anchor, group, { x: 11, y: 11, z: 1 }, 4)).toBe(true);
  });

  it('counts height, as the exact test does', () => {
    expect(couldBeWithinAttention(anchor, group, { x: 10, y: 10, z: 30 }, 4)).toBe(false);
  });

  it('keeps what stands within its margin of the edge, so the exact test decides there', () => {
    expect(couldBeWithinAttention(anchor, group, { x: 10 + 4.9, y: 10, z: 1.25 }, 4)).toBe(true);
    expect(couldBeWithinAttention(anchor, group, { x: 10 + 5.1, y: 10, z: 1.25 }, 4)).toBe(false);
  });

  it('never passes over a placement the exact test would keep: a turned, scaled child of a moved group', () => {
    const landlet = new THREE.Group();
    landlet.position.set(group.x, group.y, group.z);
    const world = new THREE.Vector3();
    let kept = 0;
    for (let i = 0; i < 400; i++) {
      const placement = new THREE.Object3D();
      // a ring of placements from 1 m to 9 m off the anchor, at every bearing and a spread of heights
      const bearing = i * 0.37;
      const reach = 1 + (i % 17) * 0.5;
      placement.position.set(10 + Math.cos(bearing) * reach, 10 + Math.sin(bearing) * reach, 1.25 + ((i % 5) - 2) * 0.6);
      placement.rotation.set(i * 0.1, i * 0.2, i * 0.3);
      placement.scale.setScalar(0.5 + (i % 4));
      landlet.add(placement);
      const { distanceM } = attentionDistanceAndDot(anchor, { x: 1, y: 0, z: 0 }, placement.getWorldPosition(world));
      if (distanceM <= 4) {
        kept += 1;
        expect(couldBeWithinAttention(anchor, landlet.position, placement.position, 4)).toBe(true);
      }
      if (distanceM > 5) expect(couldBeWithinAttention(anchor, landlet.position, placement.position, 4)).toBe(false);
    }
    expect(kept).toBeGreaterThan(50);
  });
});

describe('couldBeWithinAttentionBearing (#6083)', () => {
  const anchor = { x: 100, y: 200, z: 1.444 };
  const group = { x: 90, y: 190, z: 0 };
  const fovCos = Math.cos((20 * Math.PI) / 180);
  const forward = { x: 0, y: 1, z: 0 };
  // The local position of a placement at a level offset from the anchor.
  const at = (dx, dy, z = 0.6) => ({ x: anchor.x - group.x + dx, y: anchor.y - group.y + dy, z });

  it('lets through what is ahead within the cone and turns away what is to the side or behind', () => {
    expect(couldBeWithinAttentionBearing(anchor, forward, group, at(0, 3), fovCos)).toBe(true);
    expect(couldBeWithinAttentionBearing(anchor, forward, group, at(1, 3), fovCos)).toBe(true); // 18.4 degrees off
    expect(couldBeWithinAttentionBearing(anchor, forward, group, at(1.2, 3), fovCos)).toBe(false); // 21.8 degrees off
    expect(couldBeWithinAttentionBearing(anchor, forward, group, at(3, 0), fovCos)).toBe(false);
    expect(couldBeWithinAttentionBearing(anchor, forward, group, at(0, -3), fovCos)).toBe(false);
  });

  it('does not look at height: that is the full test\'s to judge', () => {
    expect(couldBeWithinAttentionBearing(anchor, forward, group, at(0, 3, 0.05), fovCos)).toBe(true);
    expect(couldBeWithinAttentionBearing(anchor, forward, group, at(0, 3, 30), fovCos)).toBe(true);
  });

  it('leaves what is straight above or below the anchor to the full test', () => {
    expect(couldBeWithinAttentionBearing(anchor, forward, group, at(0, 0, 0.2), fovCos)).toBe(true);
  });

  it('lets everything through when the facing has no length, as the full test has no bearing to judge then', () => {
    expect(couldBeWithinAttentionBearing(anchor, { x: 0, y: 0, z: 0 }, group, at(3, 0), fovCos)).toBe(true);
    expect(couldBeWithinAttentionBearing(anchor, { x: 0, y: 0, z: 0 }, group, at(0, -3), fovCos)).toBe(true);
  });

  // The full test as Shop runs it (#6090): the point looked at, then its bearing and distance.
  const fullTestPicks = (facing, local, heightM) => {
    const world = { x: group.x + local.x, y: group.y + local.y, z: attentionAimZ(anchor.z, group.z + local.z, heightM) };
    const { distanceM, dot } = attentionBearingAndDistance(anchor, facing, world);
    return isWithinAttentionRange(distanceM, dot, { radiusM: 4, fovCos });
  };

  it('never turns away a placement the full test would pick, wherever on its height the point looked at is', () => {
    // A fixed scatter, so a failure is the same failure every run.
    let seed = 12345;
    const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    let picked = 0;
    let turnedAway = 0;
    for (let i = 0; i < 20000; i += 1) {
      const yaw = random() * Math.PI * 2;
      const facing = { x: Math.sin(yaw), y: Math.cos(yaw), z: 0 };
      const local = at((random() - 0.5) * 12, (random() - 0.5) * 12, random() * 5);
      const heightM = random() * 4;
      const quick = couldBeWithinAttentionBearing(anchor, facing, group, local, fovCos);
      if (fullTestPicks(facing, local, heightM)) { picked += 1; expect(quick).toBe(true); }
      if (!quick) turnedAway += 1;
    }
    expect(picked).toBeGreaterThan(100);
    // The cone is 40 of 360 degrees: about eight in nine are turned away.
    expect(turnedAway).toBeGreaterThan(20000 * 0.85);
  });

  it('judges a facing shorter than one by its direction, as the full test does', () => {
    const short = { x: 0, y: 0.01, z: 0 };
    let seed = 777;
    const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    let picked = 0;
    for (let i = 0; i < 4000; i += 1) {
      const local = at((random() - 0.5) * 6, (random() - 0.5) * 6, random() * 3);
      expect(couldBeWithinAttentionBearing(anchor, short, group, local, fovCos)).toBe(couldBeWithinAttentionBearing(anchor, forward, group, local, fovCos));
      if (fullTestPicks(short, local, 1)) { picked += 1; expect(couldBeWithinAttentionBearing(anchor, short, group, local, fovCos)).toBe(true); }
    }
    expect(picked).toBeGreaterThan(20);
  });
});

describe('createAttentionNearby (#6083)', () => {
  // 2,000 placements scattered over 120 m, in two groups standing at different places.
  const world = () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const groups = [{ x: 0, y: 0, z: 0 }, { x: 40, y: -25, z: 0.5 }];
    const placements = [];
    for (let i = 0; i < 2000; i += 1) placements.push({ group: groups[i % 2], mesh: { position: { x: rnd() * 120 - 60, y: rnd() * 120 - 60, z: rnd() * 3 } } });
    let visits = 0;
    const each = (visit) => { for (const p of placements) { visits += 1; visit(p.group, p.mesh); } };
    return { placements, each, visits: () => visits };
  };
  const RADIUS = 4;
  const inReach = (anchor, placements) => placements.filter((p) => couldBeWithinAttention(anchor, p.group, p.mesh.position, RADIUS)).map((p) => p.mesh);
  const listed = (nearby, anchor, ms, each) => nearby.near(anchor, ms, each).filter(({ groupPosition, mesh }) => couldBeWithinAttention(anchor, groupPosition, mesh.position, RADIUS)).map(({ mesh }) => mesh);

  it('makes the list once and answers it again while the anchor stays near and the list is young', () => {
    const { placements, each, visits } = world();
    const nearby = createAttentionNearby({ radiusM: RADIUS });
    const first = nearby.near({ x: 5, y: 5, z: 1.5 }, 1000, each);
    expect(nearby.made).toBe(1);
    expect(visits()).toBe(placements.length);
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(placements.length / 4);
    for (let frame = 1; frame <= 20; frame += 1) nearby.near({ x: 5 + frame * 0.02, y: 5, z: 1.5 }, 1000 + frame * 16, each);
    expect(nearby.made).toBe(1);
    expect(visits()).toBe(placements.length);
  });

  it('holds everything within reach of wherever the anchor has moved to inside the slack', () => {
    const { placements, each } = world();
    const nearby = createAttentionNearby({ radiusM: RADIUS, maxAgeMs: Infinity });
    nearby.near({ x: 10, y: -8, z: 1.5 }, 0, each);
    let checked = 0;
    for (let step = 0; step <= 40; step += 1) {
      const angle = step * 0.7;
      const anchor = { x: 10 + Math.cos(angle) * ATTENTION_NEARBY_SLACK_M * 0.99, y: -8 + Math.sin(angle) * ATTENTION_NEARBY_SLACK_M * 0.99, z: 1.5 };
      const want = inReach(anchor, placements);
      expect(new Set(listed(nearby, anchor, step, each))).toEqual(new Set(want));
      checked += want.length;
    }
    expect(nearby.made).toBe(1);
    expect(checked).toBeGreaterThan(40); // the comparison was not of empty lists
  });

  it('is made again in the same call when the anchor has moved past the slack (a teleport)', () => {
    const { placements, each } = world();
    const nearby = createAttentionNearby({ radiusM: RADIUS });
    nearby.near({ x: -50, y: -50, z: 1.5 }, 0, each);
    const far = { x: 45, y: 30, z: 1.5 };
    expect(new Set(listed(nearby, far, 16, each))).toEqual(new Set(inReach(far, placements)));
    expect(nearby.made).toBe(2);
  });

  it('is made again when it is half a second old, so a placement that has just arrived is seen', () => {
    const { placements, each } = world();
    const nearby = createAttentionNearby({ radiusM: RADIUS });
    const anchor = { x: 0, y: 0, z: 1.5 };
    nearby.near(anchor, 0, each);
    const arrival = { group: placements[0].group, mesh: { position: { x: 1, y: 1, z: 0 } } };
    placements.push(arrival);
    expect(listed(nearby, anchor, ATTENTION_NEARBY_MAX_AGE_MS - 1, each)).not.toContain(arrival.mesh);
    expect(nearby.made).toBe(1);
    expect(listed(nearby, anchor, ATTENTION_NEARBY_MAX_AGE_MS, each)).toContain(arrival.mesh);
    expect(nearby.made).toBe(2);
  });

  it('is made again if the clock goes backwards', () => {
    const { each } = world();
    const nearby = createAttentionNearby({ radiusM: RADIUS });
    nearby.near({ x: 0, y: 0, z: 0 }, 5000, each);
    nearby.near({ x: 0, y: 0, z: 0 }, 100, each);
    expect(nearby.made).toBe(2);
  });
});

describe('attentionAimZ (#6084)', () => {
  const HEAD = 1.44;
  it('looks at the top of a low product, whose middle is far below the head', () => {
    expect(attentionAimZ(HEAD, 0.2, 0.4)).toBeCloseTo(0.4);
  });
  it('looks at eye level on a tall product', () => {
    expect(attentionAimZ(HEAD, 3, 6)).toBeCloseTo(HEAD);
  });
  it('is unchanged when the head is level with the product', () => {
    expect(attentionAimZ(HEAD, 1.44, 1)).toBeCloseTo(1.44);
  });
  it('takes the bottom of a product hanging above the head', () => {
    expect(attentionAimZ(HEAD, 3.5, 1)).toBeCloseTo(3);
  });
  it('puts a low box inside the 20 degree cone at 3 m, where its middle was not', () => {
    const fovCos = Math.cos((20 * Math.PI) / 180);
    const anchor = { x: 0, y: 0, z: HEAD };
    const forward = { x: 0, y: 1, z: 0 };
    const middle = attentionDistanceAndDot(anchor, forward, { x: 0, y: 3, z: 0.2 });
    expect(isWithinAttentionRange(middle.distanceM, middle.dot, { radiusM: 4, fovCos })).toBe(false);
    const aimed = attentionDistanceAndDot(anchor, forward, { x: 0, y: 3, z: attentionAimZ(HEAD, 0.2, 0.4) });
    expect(isWithinAttentionRange(aimed.distanceM, aimed.dot, { radiusM: 4, fovCos })).toBe(true);
  });
});

describe('attentionBearingAndDistance (#6090)', () => {
  const HEAD = 1.44;
  const anchor = { x: 0, y: 0, z: HEAD };
  const forward = { x: 0, y: 1, z: 0 };
  const fovCos = Math.cos((20 * Math.PI) / 180);
  const looked = (aim) => {
    const { distanceM, dot } = attentionBearingAndDistance(anchor, forward, aim);
    return isWithinAttentionRange(distanceM, dot, { radiusM: 4, fovCos });
  };
  it('looks at a low product from close by, where the 3-D cone did not (a 0.4 m top from 2 m)', () => {
    expect(looked({ x: 0, y: 2, z: 0.4 })).toBe(true);
    const old = attentionDistanceAndDot(anchor, forward, { x: 0, y: 2, z: 0.4 });
    expect(isWithinAttentionRange(old.distanceM, old.dot, { radiusM: 4, fovCos })).toBe(false);
  });
  it('still judges left and right by the bearing: 20 degrees off the facing counts, 30 does not', () => {
    const at = (deg) => ({ x: 3 * Math.sin((deg * Math.PI) / 180), y: 3 * Math.cos((deg * Math.PI) / 180), z: HEAD });
    expect(looked(at(15))).toBe(true);
    expect(looked(at(30))).toBe(false);
  });
  it('leaves out what is behind', () => {
    expect(looked({ x: 0, y: -2, z: HEAD })).toBe(false);
  });
  it('does not pick what is steeply below the head, at the avatar\'s feet', () => {
    expect(looked({ x: 0, y: 0.5, z: 0.2 })).toBe(false);
    expect(looked({ x: 0, y: 1, z: 0.4 })).toBe(true); // about 46 degrees down
    expect(ATTENTION_MAX_BELOW_RAD).toBeCloseTo((50 * Math.PI) / 180);
  });
  it('keeps the distance the straight line, so 4 m is still the limit', () => {
    expect(looked({ x: 0, y: 3.9, z: HEAD })).toBe(true);
    expect(looked({ x: 0, y: 4.1, z: HEAD })).toBe(false);
  });
  it('picks a product above the head', () => {
    expect(looked({ x: 0, y: 2, z: 3 })).toBe(true);
  });
  it('names the height under which a product lying on the ground is a floor', () => {
    expect(ATTENTION_FLOOR_TOP_M).toBeGreaterThan(0.11); // a brick lying down
    expect(ATTENTION_FLOOR_TOP_M).toBeLessThan(0.23); // the DVD player in the live world
  });
});
