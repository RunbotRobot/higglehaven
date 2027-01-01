// #6094: the parts of a placement that are not shown are left out of the every-frame matrix pass.
//
// A placed product is one object whose children are its model and its cheaper versions (src/world/models.js,
// attachInstanceTiers). All but the one shown are hidden, and in Build a product drawn from a batch has every one of
// them hidden (src/build/batching.js). three.js does not stop its matrix pass at what is not visible, so on the fleet's
// lándlet Build went through about 123,000 objects on every frame, 21 for each of 5,873 bricks, and worked each one's
// matrices out again although nothing had moved: two thirds of a frame's script at phone speed.
//
// A hidden part cannot simply be skipped: Build picks a batched product by its hidden copy (three.js's raycaster does
// not look at `visible`), so a hidden part has to stand where its product stands at all times. What is true is that a
// hidden part only goes stale when its product moves or gains a part. So during the scene's own pass (the renderer's,
// every frame) a placement works out its own matrices as always, and goes into its hidden children only when
//   - its world matrix is not the one they were last worked out under (it was moved, turned or scaled, or something
//     above it was), or
//   - a child has been added since (a version attached, a model that loaded late).
// A shown child is gone into on every frame exactly as before, so anything that moves inside it (an animated model)
// is untouched by this.
//
// Any other call (`object.updateMatrixWorld(true)` from the batching, a bounding box, a sign's face) is not the
// scene's pass and does the whole tree, as three.js would: whoever asks in so many words gets everything current.
import * as THREE from 'three';

const REST = Symbol('restingParts');
const wholePass = THREE.Object3D.prototype.updateMatrixWorld;
const plainAdd = THREE.Object3D.prototype.add;
let scenePasses = 0; // above zero while a scene marked with countScenePasses is running its own pass

// Marks a scene so that its own matrix pass can be told from a call made on one object.
export function countScenePasses(scene) {
  if (scene[REST]) return scene;
  scene[REST] = true;
  const pass = scene.updateMatrixWorld;
  scene.updateMatrixWorld = function sceneMatrixPass(force) {
    scenePasses += 1;
    try { pass.call(this, force); } finally { scenePasses -= 1; }
  };
  return scene;
}

function sameElements(a, b) {
  for (let i = 0; i < 16; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

// Position (3), quaternion (4) and scale (3): what Object3D.updateMatrix composes from. `local[0]` is NaN until the first
// composition so the first pass always composes.
function sameTransform(object, local) {
  const p = object.position, q = object.quaternion, c = object.scale;
  return local[0] === p.x && local[1] === p.y && local[2] === p.z
    && local[3] === q._x && local[4] === q._y && local[5] === q._z && local[6] === q._w
    && local[7] === c.x && local[8] === c.y && local[9] === c.z;
}

function rememberTransform(object, local) {
  const p = object.position, q = object.quaternion, c = object.scale;
  local[0] = p.x; local[1] = p.y; local[2] = p.z;
  local[3] = q._x; local[4] = q._y; local[5] = q._z; local[6] = q._w;
  local[7] = c.x; local[8] = c.y; local[9] = c.z;
}

function restingAdd(...objects) {
  this[REST].added = true;
  return plainAdd.apply(this, objects);
}

function restingMatrixPass(force) {
  const state = this[REST];
  if (scenePasses === 0) {
    wholePass.call(this, force);
    state.under.set(this.matrixWorld.elements);
    state.added = false;
    return;
  }
  // Its own matrices, as Object3D.updateMatrixWorld works them out. #6102: a root whose position, turn and scale are the
  // ten numbers its matrix was last composed from does not compose it again (updateMatrix also raises
  // matrixWorldNeedsUpdate, so skipping it skips the world multiply too unless something above moved).
  if (this.matrixAutoUpdate && !sameTransform(this, state.local)) {
    this.updateMatrix();
    rememberTransform(this, state.local);
  }
  if (this.matrixWorldNeedsUpdate || force) {
    if (this.matrixWorldAutoUpdate === true) {
      if (this.parent === null) this.matrixWorld.copy(this.matrix);
      else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    }
    this.matrixWorldNeedsUpdate = false;
    force = true;
  }
  const elements = this.matrixWorld.elements;
  const moved = state.added || !sameElements(elements, state.under);
  if (moved) {
    state.under.set(elements);
    state.added = false;
  }
  const children = this.children;
  for (let i = 0, count = children.length; i < count; i += 1) {
    const child = children[i];
    if (moved) child.updateMatrixWorld(true);
    else if (child.visible) child.updateMatrixWorld(force);
  }
}

// #6102: a placement that a batch draws is left out of the scene's pass altogether.
//
// After #6094 and #6103 the pass still called into every placement on every frame to find that it had not moved: on the
// fleet's lándlet 5,873 calls, about 8 ms a frame at phone speed, for bricks drawn by five batches. Build's batching
// (src/build/batching.js) knows which placements a batch draws and looks at each one's position, turn and scale on
// its own quarter-second pass, so while a placement is marked `restsInBatch` the group that holds it does not go into
// it during the scene's pass. The batching brings a marked placement up to date itself when it finds it changed
// (refreshRestingParts), and takes the mark off the moment the placement draws itself again (selected, held, let go).
// When the group itself moves, everything under it is worked out, marked or not.
function holderMatrixPass(force) {
  const state = this[REST];
  if (scenePasses === 0) {
    wholePass.call(this, force);
    state.under.set(this.matrixWorld.elements);
    return;
  }
  if (this.matrixAutoUpdate) this.updateMatrix();
  if (this.matrixWorldNeedsUpdate || force) {
    if (this.matrixWorldAutoUpdate === true) {
      if (this.parent === null) this.matrixWorld.copy(this.matrix);
      else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    }
    this.matrixWorldNeedsUpdate = false;
    force = true;
  }
  const elements = this.matrixWorld.elements;
  const moved = !sameElements(elements, state.under);
  if (moved) state.under.set(elements);
  const children = this.children;
  for (let i = 0, count = children.length; i < count; i += 1) {
    const child = children[i];
    if (child.restsInBatch === true && !moved) continue;
    child.updateMatrixWorld(force);
  }
}

// Makes a group leave its `restsInBatch` children out of the scene's matrix pass. Safe to call twice; returns the group.
export function restBatchedChildren(group) {
  if (group[REST]) return group;
  group[REST] = { under: new Float64Array(16).fill(NaN) };
  group.restsBatchedChildren = true; // read by the scene count of scripts/live-site.mjs
  group.updateMatrixWorld = holderMatrixPass;
  return group;
}

// For whoever has just worked out a placement's own world matrix outside the scene's pass (the batching): brings its
// parts, hidden ones included, under that matrix if they are not there already. Nothing to do for an object that does
// not rest its parts: the scene's pass keeps those current.
export function refreshRestingParts(object) {
  const state = object[REST];
  if (!state || !state.local) return;
  if (state.added || !sameElements(object.matrixWorld.elements, state.under)) object.updateMatrixWorld(true);
}

// Makes a placement's object rest its hidden parts. Safe to call twice; returns the object.
export function restHiddenParts(object) {
  if (object[REST]) return object;
  // `added` starts true: whatever it holds now is worked out on the first pass, shown or not.
  object[REST] = { under: new Float64Array(16), added: true, local: new Float64Array(10).fill(NaN) };
  object.restsHiddenParts = true; // read by the scene count of scripts/live-site.mjs
  object.add = restingAdd;
  object.updateMatrixWorld = restingMatrixPass;
  return object;
}
