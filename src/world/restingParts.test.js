import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { countScenePasses, restHiddenParts, restBatchedChildren, refreshRestingParts } from './restingParts.js';

// #6094: a placement as Build holds one: its model shown or hidden, and two cheaper versions hidden, each a small tree.
function part(name, visible) {
  const container = new THREE.Group();
  container.name = name;
  container.visible = visible;
  const inner = new THREE.Group();
  inner.position.set(0.1, 0.2, 0.3);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
  mesh.position.set(0, 0, 0.5);
  inner.add(mesh);
  container.add(inner);
  return { container, mesh };
}
function setUp({ modelVisible = false } = {}) {
  const scene = countScenePasses(new THREE.Scene());
  const landlet = new THREE.Group();
  landlet.position.set(100, 200, 0);
  scene.add(landlet);
  const placement = new THREE.Group();
  placement.position.set(3, 4, 0.5);
  const model = part('model', modelVisible);
  const mid = part('mid', false);
  placement.add(model.container, mid.container);
  landlet.add(restHiddenParts(placement));
  return { scene, landlet, placement, model, mid };
}
// How many times an object's own matrix is worked out, counted through updateMatrix (the pass calls it every visit).
function counted(object) {
  let n = 0;
  const original = object.updateMatrix;
  object.updateMatrix = function countedUpdateMatrix() { n += 1; return original.call(this); };
  return () => n;
}
const placeOf = (object) => new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
// Where a mesh of a part stands when its placement stands at `at` inside the landlet at (100, 200, 0).
const expected = (at) => new THREE.Vector3(100 + at.x + 0.1, 200 + at.y + 0.2, at.z + 0.3 + 0.5);

describe('restHiddenParts (#6094)', () => {
  it('works out hidden parts once, then leaves them out of the frame\'s pass while nothing moves', () => {
    const { scene, placement, model, mid } = setUp();
    const modelVisits = counted(model.mesh);
    const midVisits = counted(mid.mesh);
    for (let frame = 0; frame < 10; frame += 1) scene.updateMatrixWorld();
    expect(modelVisits()).toBe(1);
    expect(midVisits()).toBe(1);
    // And they stand where the placement stands, which is what a tap on a batched product is judged by.
    expect(placeOf(model.mesh).distanceTo(expected(placement.position))).toBeLessThan(1e-9);
    expect(placeOf(mid.mesh).distanceTo(expected(placement.position))).toBeLessThan(1e-9);
  });

  it('composes its own matrix once while its position, turn and scale stand still (#6102), and again when any of them changes', () => {
    const { scene, placement } = setUp();
    const composed = counted(placement);
    for (let frame = 0; frame < 10; frame += 1) scene.updateMatrixWorld();
    expect(composed()).toBe(1);
    placement.position.x += 1;
    scene.updateMatrixWorld();
    expect(composed()).toBe(2);
    placement.rotation.z = 0.5; // an Euler turn reaches the quaternion
    scene.updateMatrixWorld();
    expect(composed()).toBe(3);
    placement.scale.set(2, 2, 2);
    scene.updateMatrixWorld();
    expect(composed()).toBe(4);
    for (let frame = 0; frame < 5; frame += 1) scene.updateMatrixWorld();
    expect(composed()).toBe(4);
  });

  it('still follows a landlet that moves above it without composing its own matrix again (#6102)', () => {
    const { scene, landlet, placement, model } = setUp({ modelVisible: true });
    scene.updateMatrixWorld();
    const composed = counted(placement);
    landlet.position.set(300, 400, 0);
    scene.updateMatrixWorld();
    expect(composed()).toBe(0);
    expect(placeOf(placement).distanceTo(new THREE.Vector3(303, 404, 0.5))).toBeLessThan(1e-9);
    expect(placeOf(model.mesh).distanceTo(new THREE.Vector3(303.1, 404.2, 0.5 + 0.3 + 0.5))).toBeLessThan(1e-9);
  });

  it('goes into a shown part on every frame, as before', () => {
    const { scene, model, mid } = setUp({ modelVisible: true });
    const modelVisits = counted(model.mesh);
    const midVisits = counted(mid.mesh);
    for (let frame = 0; frame < 10; frame += 1) scene.updateMatrixWorld();
    expect(modelVisits()).toBe(10);
    expect(midVisits()).toBe(1);
  });

  it('brings hidden parts along in the same pass when the placement is moved, turned or scaled', () => {
    const { scene, placement, model, mid } = setUp();
    scene.updateMatrixWorld();
    const midVisits = counted(mid.mesh);
    placement.position.set(-7, 9, 2);
    scene.updateMatrixWorld();
    expect(midVisits()).toBe(1);
    expect(placeOf(mid.mesh).distanceTo(expected(placement.position))).toBeLessThan(1e-9);
    expect(placeOf(model.mesh).distanceTo(expected(placement.position))).toBeLessThan(1e-9);
    placement.rotation.z = Math.PI / 2;
    scene.updateMatrixWorld();
    expect(midVisits()).toBe(2);
    placement.scale.setScalar(2);
    scene.updateMatrixWorld();
    expect(midVisits()).toBe(3);
    scene.updateMatrixWorld();
    scene.updateMatrixWorld();
    expect(midVisits()).toBe(3);
  });

  it('brings hidden parts along when something above the placement moves', () => {
    const { scene, landlet, mid } = setUp();
    scene.updateMatrixWorld();
    landlet.position.set(0, 0, 10);
    scene.updateMatrixWorld();
    expect(placeOf(mid.mesh).distanceTo(new THREE.Vector3(3 + 0.1, 4 + 0.2, 10 + 0.5 + 0.3 + 0.5))).toBeLessThan(1e-9);
  });

  it('works out a part added later (a version attached, a model that loaded late) on the next pass, hidden or not', () => {
    const { scene, placement } = setUp();
    scene.updateMatrixWorld();
    const far = part('far', false);
    placement.add(far.container);
    const farVisits = counted(far.mesh);
    scene.updateMatrixWorld();
    scene.updateMatrixWorld();
    expect(farVisits()).toBe(1);
    expect(placeOf(far.mesh).distanceTo(expected(placement.position))).toBeLessThan(1e-9);
  });

  it('does the whole tree when asked in so many words, outside the scene\'s own pass', () => {
    const { scene, placement, mid } = setUp();
    scene.updateMatrixWorld();
    const midVisits = counted(mid.mesh);
    placement.position.x = 50;
    placement.updateMatrixWorld(true); // what the batching and a bounding box do
    expect(midVisits()).toBe(1);
    expect(placeOf(mid.mesh).distanceTo(expected(placement.position))).toBeLessThan(1e-9);
    // The frame that follows has nothing left to do for the hidden part.
    scene.updateMatrixWorld();
    expect(midVisits()).toBe(1);
    // And an explicit call is whole every time, moved or not.
    placement.updateMatrixWorld(true);
    expect(midVisits()).toBe(2);
  });

  it('picks a part up again in the frame it is shown, and lets it go when hidden', () => {
    const { scene, model } = setUp();
    scene.updateMatrixWorld();
    const modelVisits = counted(model.mesh);
    model.container.visible = true;
    scene.updateMatrixWorld();
    scene.updateMatrixWorld();
    expect(modelVisits()).toBe(2);
    model.container.visible = false;
    scene.updateMatrixWorld();
    expect(modelVisits()).toBe(2);
  });

  it('a ray finds a hidden part where its placement stands after an undo moved it with nothing selected', () => {
    const { scene, placement, model } = setUp();
    scene.updateMatrixWorld();
    placement.position.set(20, -5, 0.5); // moved while every part is hidden (drawn from a batch)
    scene.updateMatrixWorld();
    const at = expected(placement.position);
    const ray = new THREE.Raycaster(new THREE.Vector3(at.x, at.y, 50), new THREE.Vector3(0, 0, -1));
    expect(ray.intersectObject(model.container, true).length).toBeGreaterThan(0);
  });

  it('leaves an object it was not asked about alone, and is safe to ask twice', () => {
    const scene = countScenePasses(new THREE.Scene());
    expect(countScenePasses(scene)).toBe(scene);
    const plain = new THREE.Group();
    const hidden = part('hidden', false);
    plain.add(hidden.container);
    scene.add(plain);
    const visits = counted(hidden.mesh);
    for (let frame = 0; frame < 3; frame += 1) scene.updateMatrixWorld();
    expect(visits()).toBe(3);
    const placement = new THREE.Group();
    expect(restHiddenParts(restHiddenParts(placement))).toBe(placement);
  });
});

// #6102: a placement a batch draws is marked, and the group that holds it leaves it out of the scene's pass.
describe('restBatchedChildren (#6102)', () => {
  function held() {
    const made = setUp();
    restBatchedChildren(made.landlet);
    made.scene.updateMatrixWorld();
    return made;
  }
  // How many times the scene's pass goes into an object.
  function visits(object) {
    let n = 0;
    const original = object.updateMatrixWorld;
    object.updateMatrixWorld = function countedPass(force) { n += 1; return original.call(this, force); };
    return () => n;
  }

  it('goes into an unmarked placement on every frame, and not at all into a marked one', () => {
    const { scene, placement } = held();
    const seen = visits(placement);
    scene.updateMatrixWorld();
    scene.updateMatrixWorld();
    expect(seen()).toBe(2);
    placement.restsInBatch = true;
    for (let frame = 0; frame < 5; frame += 1) scene.updateMatrixWorld();
    expect(seen()).toBe(2);
    placement.restsInBatch = false;
    scene.updateMatrixWorld();
    expect(seen()).toBe(3);
  });

  it('a marked placement that is moved stays where it was until it is brought up to date, then its hidden parts stand with it', () => {
    const { scene, placement, mid } = held();
    placement.restsInBatch = true;
    placement.position.set(7, 8, 0.5);
    scene.updateMatrixWorld();
    expect(placeOf(mid.mesh).distanceTo(expected({ x: 3, y: 4, z: 0.5 }))).toBeLessThan(1e-9);
    // What the batching does when it finds the placement changed: its own world matrix, then its parts.
    placement.updateWorldMatrix(false, false);
    refreshRestingParts(placement);
    expect(placeOf(mid.mesh).distanceTo(expected({ x: 7, y: 8, z: 0.5 }))).toBeLessThan(1e-9);
  });

  it('refreshRestingParts does nothing when the parts already stand under the placement\'s matrix', () => {
    const { placement, mid } = held();
    placement.restsInBatch = true;
    const worked = counted(mid.mesh);
    placement.updateWorldMatrix(false, false);
    refreshRestingParts(placement);
    refreshRestingParts(placement);
    expect(worked()).toBe(0);
  });

  it('works out marked placements too when the group itself moves', () => {
    const { scene, landlet, placement, mid } = held();
    placement.restsInBatch = true;
    scene.updateMatrixWorld();
    landlet.position.z = 6;
    scene.updateMatrixWorld();
    const at = expected({ x: 3, y: 4, z: 0.5 });
    at.z += 6;
    expect(placeOf(mid.mesh).distanceTo(at)).toBeLessThan(1e-9);
    const seen = visits(placement);
    scene.updateMatrixWorld();
    expect(seen()).toBe(0);
  });

  it('picks a marked placement up in the frame its mark comes off, where it now stands', () => {
    const { scene, placement, model } = held();
    placement.restsInBatch = true;
    placement.position.set(1, 1, 0.5);
    scene.updateMatrixWorld();
    placement.restsInBatch = false;
    model.container.visible = true;
    scene.updateMatrixWorld();
    expect(placeOf(model.mesh).distanceTo(expected({ x: 1, y: 1, z: 0.5 }))).toBeLessThan(1e-9);
  });

  it('does the whole tree when asked outside the scene\'s pass, and is safe to ask twice', () => {
    const { landlet, placement, mid } = held();
    expect(restBatchedChildren(landlet)).toBe(landlet);
    placement.restsInBatch = true;
    placement.position.set(2, 2, 0.5);
    landlet.updateMatrixWorld(true);
    expect(placeOf(mid.mesh).distanceTo(expected({ x: 2, y: 2, z: 0.5 }))).toBeLessThan(1e-9);
  });
});
