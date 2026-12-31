// #3401 (part of #3398): a placement with no geometry of its own. Same
// transform and userData as the mesh createMeshForInstance would build (the
// non-flooring path), so everything that walks entry.objects -- collision,
// sit/lean search, attention, level of detail, sign/calendar/review
// registration -- treats it like any other placed object. meshDimensions reads
// only template, crop and scale from userData, never geometry, so the handle
// needs no cached dimensions. Drawing is done by a shared InstancedMesh
// (#3402), which also owns this placement's matrix.
//
// Its own file (importing only three.js) so it is unit-testable: models.js
// touches `document` at import time.
import * as THREE from 'three';
import { placementUserData } from '../shop/instanceBatching.js';

export function createPlacementHandle(instance, template) {
  // Same value as models.js effectiveLength(template, instance, 'z', 'height').
  const height = instance.crop?.z ?? template.dimensions.height;
  const handle = new THREE.Object3D();
  handle.position.set(instance.x ?? 0, instance.y ?? 0, instance.z ?? height / 2);
  handle.rotation.set(instance.rotationX ?? 0, instance.rotationY ?? 0, instance.rotationZ ?? 0);
  Object.assign(handle.userData, placementUserData(instance, template));
  handle.scale.setScalar(handle.userData.scale);
  handle.userData.isPlacementHandle = true;
  return handle;
}

// #6063: the parent of a lándlet's placement handles, which three.js does not walk.
//
// A handle draws nothing and never moves, yet as a plain child of the lándlet's group every one of them was visited
// twice a frame: once to update its matrices and once by the renderer looking for things to draw. On a lándlet of 7,500
// placements that was several ms of every frame at phone speed, for nothing. (Composing the matrix once instead of every
// frame, the first try, bought nothing that could be measured: the cost is the visit.)
//
// So the handles hang under this holder instead. It is not visible, which is where the renderer's search stops, and the
// frame's matrix pass updates the holder alone. A handle's own place in the world is worked out when something asks for
// it (getWorldPosition and the like go up through the holder, which then brings itself up to date from the lándlet's
// group first), so it is right at any moment, with or without a frame in between, however the lándlet has moved.
// Nothing reads a handle's matrixWorld without asking that way.
export class PlacementHandleHolder extends THREE.Object3D {
  constructor() {
    super();
    this.isPlacementHandleHolder = true;
    this.visible = false;
    this.matrixAutoUpdate = false; // it stands exactly where its lándlet's group does
  }

  // The frame's pass: itself only, never its handles.
  updateMatrixWorld() {
    if (this.parent) this.matrixWorld.copy(this.parent.matrixWorld);
    else this.matrixWorld.identity();
    this.matrixWorldNeedsUpdate = false;
  }

  // What a handle calls on its parent when it is asked where it is.
  updateWorldMatrix(updateParents) {
    if (updateParents === true && this.parent) this.parent.updateWorldMatrix(true, false);
    this.updateMatrixWorld();
  }
}

// The holder of this lándlet group's handles, made and attached the first time it is needed.
export function handleHolderOf(group) {
  if (!group.userData.handleHolder) {
    group.userData.handleHolder = new PlacementHandleHolder();
    group.add(group.userData.handleHolder);
  }
  return group.userData.handleHolder;
}
