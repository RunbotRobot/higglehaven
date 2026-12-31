// #3401: a geometry-free placement handle has the same transform and userData
// as the mesh createMeshForInstance builds, and meshDimensions needs nothing
// else from it.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createPlacementHandle, handleHolderOf, PlacementHandleHolder } from './placementHandle.js';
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

  // #6063: handles hang under a holder the frame does not walk, and each is asked for its place in the world when wanted.
  describe('under its lándlet group\'s holder', () => {
    function world() {
      const scene = new THREE.Scene();
      const landlet = new THREE.Group();
      landlet.position.set(100, 200, 5);
      scene.add(landlet);
      return { scene, landlet };
    }
    const at = (object) => object.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(9));

    it('one holder for each lándlet group, attached the first time it is asked for', () => {
      const { landlet } = world();
      const holder = handleHolderOf(landlet);
      expect(holder).toBeInstanceOf(PlacementHandleHolder);
      expect(holder.parent).toBe(landlet);
      expect(handleHolderOf(landlet)).toBe(holder);
      expect(landlet.children).toEqual([holder]);
      expect(handleHolderOf(new THREE.Group())).not.toBe(holder);
    });

    it('a frame visits no handle: not to update matrices, not to look for things to draw', () => {
      const { scene, landlet } = world();
      const holder = handleHolderOf(landlet);
      const visits = { matrices: 0, draw: 0 };
      for (let i = 0; i < 50; i++) {
        const handle = createPlacementHandle({ instanceId: `h${i}`, x: i, y: 0, z: 1 }, template);
        const plain = handle.updateMatrixWorld;
        handle.updateMatrixWorld = function counted(force) { visits.matrices += 1; return plain.call(this, force); };
        holder.add(handle);
      }
      const mesh = new THREE.Mesh(); // something that is drawn stands beside the holder, as a batch's own meshes do
      landlet.add(mesh);
      scene.updateMatrixWorld(); // what the renderer does first every frame
      scene.updateMatrixWorld(true);
      expect(visits.matrices).toBe(0);
      // and its search for things to draw goes into visible objects only (WebGLRenderer's projectObject)
      const seen = [];
      (function project(object) {
        if (object.visible === false) return;
        seen.push(object);
        if (object.userData.isPlacementHandle) visits.draw += 1;
        for (const child of object.children) project(child);
      })(scene);
      expect(visits.draw).toBe(0);
      expect(seen).toEqual([scene, landlet, mesh]);
      expect(mesh.matrixWorld.elements[12]).toBe(100); // the rest of the lándlet is updated as before
    });

    it('says where a turned, scaled handle is, right away and however the lándlet has moved since', () => {
      const { scene, landlet } = world();
      const holder = handleHolderOf(landlet);
      const instance = { instanceId: 'h5', x: 3, y: -2, z: 1, rotationX: 0.3, rotationY: -0.2, rotationZ: 1.5, scale: 2 };
      const handle = createPlacementHandle(instance, template);
      holder.add(handle);
      expect(at(handle)).toEqual([103, 198, 6]); // before any frame at all
      scene.updateMatrixWorld();
      expect(at(handle)).toEqual([103, 198, 6]);
      landlet.position.z = 7.5; // the lándlet's elevation arriving later
      expect(at(handle)).toEqual([103, 198, 8.5]); // with no frame in between
      landlet.position.x = 90;
      scene.updateMatrixWorld();
      expect(at(handle)).toEqual([93, 198, 8.5]);
      // the whole matrix, not only the place: what the same handle straight under the group would have
      const plain = createPlacementHandle(instance, template);
      landlet.add(plain);
      plain.updateWorldMatrix(true, false);
      handle.updateWorldMatrix(true, false);
      expect(handle.matrixWorld.toArray()).toEqual(plain.matrixWorld.toArray());
    });

    it('a handle taken out is out, whichever way it is removed', () => {
      const { landlet } = world();
      const holder = handleHolderOf(landlet);
      const handle = createPlacementHandle({ instanceId: 'h7' }, template);
      holder.add(handle);
      expect(handle.parent).toBe(holder);
      handle.removeFromParent();
      expect(handle.parent).toBeNull();
      expect(holder.children).toEqual([]);
    });
  });
});
