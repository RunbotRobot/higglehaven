import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { avatarStandingQuaternion, normalizeAvatarOrientation } from './avatarStanding.js';

const FRONT = Math.PI;
const forwardOf = (q) => new THREE.Vector3(0, -1, 0).applyQuaternion(q); // a glTF model's front lands on -Y (src/shop/avatar.js)

describe('avatarStandingQuaternion (#5841)', () => {
  it('with no orientation is exactly the old fixed half turn: the front leads along +Y', () => {
    for (const none of [null, undefined, {}, { rotationX: 0, rotationY: 0, rotationZ: 0 }]) {
      const f = forwardOf(avatarStandingQuaternion(none, FRONT));
      expect(f.x).toBeCloseTo(0); expect(f.y).toBeCloseTo(1); expect(f.z).toBeCloseTo(0);
    }
  });
  it('a quarter turn the seller gave about the vertical turns where the front leads, and the order is orientation first', () => {
    const f = forwardOf(avatarStandingQuaternion({ rotationX: 0, rotationY: 0, rotationZ: Math.PI / 2 }, FRONT));
    // the seller's turn takes -Y to +X; the half turn then takes +X to -X
    expect(f.x).toBeCloseTo(-1); expect(f.y).toBeCloseTo(0);
  });
  it('a model stood upright by a quarter turn about the left-right axis stays level for travel', () => {
    const f = forwardOf(avatarStandingQuaternion({ rotationX: Math.PI / 2, rotationY: 0, rotationZ: 0 }, FRONT));
    expect(Math.hypot(f.x, f.y)).toBeLessThan(1.0001);
  });
  it('a seller changing the turn changes what is worn (two orientations, two standings)', () => {
    const a = avatarStandingQuaternion({ rotationX: 0, rotationY: 0, rotationZ: 0 }, FRONT);
    const b = avatarStandingQuaternion({ rotationX: 0, rotationY: 0, rotationZ: Math.PI / 2 }, FRONT);
    expect(a.angleTo(b)).toBeGreaterThan(1);
  });
});

describe('normalizeAvatarOrientation', () => {
  it('keeps finite angles, zeroes the rest, and reads all zero as none', () => {
    expect(normalizeAvatarOrientation({ rotationX: 1, rotationY: 'x', rotationZ: NaN })).toEqual({ rotationX: 1, rotationY: 0, rotationZ: 0 });
    expect(normalizeAvatarOrientation({ rotationX: 0 })).toBeNull();
    expect(normalizeAvatarOrientation('no')).toBeNull();
  });
});
