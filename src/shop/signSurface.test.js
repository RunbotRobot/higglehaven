import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { faceTransform } from './signSurface.js';
import { chooseSignFace } from './signSurfaceLayout.js';

const box = (x, y, z) => ({ min: { x: -x / 2, y: -y / 2, z: -z / 2 }, max: { x: x / 2, y: y / 2, z: z / 2 } });

describe('faceTransform (#5026)', () => {
  it('puts the plane on the +Y face, facing out, text up and reading left to right for a viewer at +Y', () => {
    const face = chooseSignFace(box(2, 0.1, 1));
    const m = faceTransform(face);
    const origin = new THREE.Vector3().setFromMatrixPosition(m);
    expect(origin.y).toBeGreaterThan(0.05); // just off the face at y = 0.05
    expect(origin.y).toBeLessThan(0.07);
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(m); // the plane's front
    expect(normal.toArray().map((v) => Math.round(v))).toEqual([0, 1, 0]);
    const up = new THREE.Vector3(0, 1, 0).transformDirection(m);
    expect(up.toArray().map((v) => Math.round(v))).toEqual([0, 0, 1]);
    // A viewer at +Y looking toward -Y with Z up has -X on their right; the plane's +X (its right) must point there.
    const right = new THREE.Vector3(1, 0, 0).transformDirection(m);
    expect(right.toArray().map((v) => Math.round(v))).toEqual([-1, 0, 0]);
  });
  it('puts the plane on the +X face when that one is larger', () => {
    const face = chooseSignFace(box(0.1, 2, 1));
    const m = faceTransform(face);
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(m);
    expect(normal.toArray().map((v) => Math.round(v))).toEqual([1, 0, 0]);
    const right = new THREE.Vector3(1, 0, 0).transformDirection(m);
    expect(right.toArray().map((v) => Math.round(v))).toEqual([0, 1, 0]); // viewer at +X looking -X, Z up: +Y on their right
  });
});
