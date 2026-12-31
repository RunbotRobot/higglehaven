// #3401: a geometry-free placement handle has the same transform and userData
// as the mesh createMeshForInstance builds, and meshDimensions needs nothing
// else from it.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createPlacementHandle } from './placementHandle.js';
import { placementUserData } from '../shop/instanceBatching.js';

const template = {
  templateId: 'brick', modelUrl: '/m/brick.glb', color: '#aa5533', metadata: {},
  dimensions: { width: 0.2, depth: 0.1, height: 0.07 },
};

describe('createPlacementHandle', () => {
  it('places and rotates like a built mesh, resting on the ground by default', () => {
    const handle = createPlacementHandle({ instanceId: 'h1', x: 3, y: -2, rotationZ: 1.5 }, template);
    expect(handle.position.toArray()).toEqual([3, -2, 0.035]);
    expect(handle.rotation.z).toBeCloseTo(1.5);
    expect(handle.children).toHaveLength(0);
    expect(handle.geometry).toBeUndefined();
  });

  it('honours a stored z and scale', () => {
    const handle = createPlacementHandle({ instanceId: 'h2', z: 4, scale: 2 }, template);
    expect(handle.position.z).toBe(4);
    expect(handle.scale.x).toBe(2);
  });

  it('carries exactly the shared userData, plus the handle marker', () => {
    const instance = { instanceId: 'h3', groupId: 'g1', bundleId: 'b1', label: 'wall' };
    const handle = createPlacementHandle(instance, template);
    expect(handle.userData).toEqual({ ...placementUserData(instance, template), isPlacementHandle: true });
  });

  it('carries what meshDimensions reads (template, crop, scale), so it measures without geometry', () => {
    const handle = createPlacementHandle({ instanceId: 'h4', scale: 2, crop: { x: 0.1 } }, template);
    expect(handle.userData.template).toBe(template);
    expect(handle.userData.crop).toEqual({ x: 0.1 });
    expect(handle.userData.scale).toBe(2);
  });

  it('rests a cropped-height placement on the ground at half its cropped height', () => {
    const handle = createPlacementHandle({ instanceId: 'h5', crop: { z: 0.04 } }, template);
    expect(handle.position.z).toBeCloseTo(0.02);
  });

  // #6063: the matrix is composed once here and never again by the renderer, so it has to be right from the start and
  // still follow its lándlet when the lándlet's ground moves.
  it('keeps a matrix that is right without the renderer recomposing it, and still follows its lándlet', () => {
    const instance = { instanceId: 'h5', x: 3, y: -2, z: 1, rotationX: 0.3, rotationY: -0.2, rotationZ: 1.5, scale: 2 };
    const handle = createPlacementHandle(instance, template);
    expect(handle.matrixAutoUpdate).toBe(false);
    const expected = new THREE.Matrix4().compose(
      new THREE.Vector3(3, -2, 1), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.2, 1.5)), new THREE.Vector3(2, 2, 2),
    );
    expect(handle.matrix.toArray().map((v) => +v.toFixed(9))).toEqual(expected.toArray().map((v) => +v.toFixed(9)));

    const scene = new THREE.Scene();
    const landlet = new THREE.Group();
    landlet.position.set(100, 200, 5);
    scene.add(landlet);
    landlet.add(handle);
    scene.updateMatrixWorld(); // what a frame does
    expect(new THREE.Vector3().setFromMatrixPosition(handle.matrixWorld).toArray()).toEqual([103, 198, 6]);
    expect(handle.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([103, 198, 6]);

    landlet.position.z = 7.5; // the lándlet's elevation arriving later
    scene.updateMatrixWorld();
    expect(new THREE.Vector3().setFromMatrixPosition(handle.matrixWorld).toArray()).toEqual([103, 198, 8.5]);
    // Read with no frame in between: the code that moves a lándlet tells its children at once (updateMatrixWorld(true),
    // src/shop/presenceAndContent.js); without that, three.js hands back where the handle stood before the move.
    landlet.position.x = 90;
    landlet.updateMatrixWorld(true);
    expect(handle.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([93, 198, 8.5]);

    // A handle asked where it is before it has ever been through a frame, straight after it joins its lándlet.
    const late = createPlacementHandle({ instanceId: 'h6', x: 1, y: 1, z: 1 }, template);
    landlet.add(late);
    expect(late.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([91, 201, 8.5]);
  });
});
