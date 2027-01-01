import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { restWhileHidden } from './restingHelper.js';

// #6093: a real set of three.js transform controls in a real scene, as Build and Sell make them.
function setUp() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
  camera.position.set(0, -10, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const controls = new TransformControls(camera, null);
  const helper = controls.getHelper();
  const gizmo = controls._gizmo;
  let gizmoPasses = 0;
  const gizmoPass = gizmo.updateMatrixWorld;
  gizmo.updateMatrixWorld = function counted(force) { gizmoPasses += 1; return gizmoPass.call(this, force); };
  scene.add(restWhileHidden(helper));
  const thing = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
  scene.add(thing);
  return { scene, camera, controls, helper, gizmo, thing, passes: () => gizmoPasses };
}
const placeOf = (object) => new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);

describe('restWhileHidden (#6093)', () => {
  it('skips the handles\' matrix pass while nothing is attached, frame after frame', () => {
    const { scene, helper, passes } = setUp();
    expect(helper.visible).toBe(false);
    for (let frame = 0; frame < 10; frame += 1) scene.updateMatrixWorld();
    expect(passes()).toBe(0);
  });

  it('runs the pass every frame while shown, as before', () => {
    const { scene, controls, thing, passes } = setUp();
    controls.attach(thing);
    const atShow = passes();
    for (let frame = 0; frame < 10; frame += 1) scene.updateMatrixWorld();
    expect(passes() - atShow).toBe(10);
  });

  it('brings the handles to the thing the moment they are shown, before any frame', () => {
    const { controls, gizmo, thing } = setUp();
    thing.position.set(7, 3, 1);
    controls.attach(thing);
    // No frame has been drawn since: every handle a press could land on already stands on the thing.
    for (const handle of gizmo.picker.translate.children) expect(placeOf(handle).distanceTo(new THREE.Vector3(7, 3, 1))).toBeLessThan(1e-9);
  });

  it('stands on the next thing when shown again after resting somewhere else', () => {
    const { scene, controls, gizmo, thing } = setUp();
    thing.position.set(7, 3, 1);
    controls.attach(thing);
    scene.updateMatrixWorld();
    controls.detach();
    for (let frame = 0; frame < 3; frame += 1) scene.updateMatrixWorld();
    const other = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    other.position.set(-20, 5, 0.5);
    scene.add(other);
    controls.attach(other);
    for (const handle of gizmo.picker.translate.children) expect(placeOf(handle).distanceTo(new THREE.Vector3(-20, 5, 0.5))).toBeLessThan(1e-9);
  });

  it('reads back what was set, and rests again when hidden by hand', () => {
    const { scene, controls, helper, thing, passes } = setUp();
    controls.attach(thing);
    expect(helper.visible).toBe(true);
    helper.visible = false; // Build puts the move axes away for a drag from the product itself
    const atHide = passes();
    for (let frame = 0; frame < 5; frame += 1) scene.updateMatrixWorld();
    expect(passes()).toBe(atHide);
    helper.visible = true;
    expect(helper.visible).toBe(true);
    expect(passes()).toBe(atHide + 1);
  });

  it('waits for the frame when the thing attached is not in the scene yet, as the controls always did', () => {
    const { scene, controls, passes } = setUp();
    const loose = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    controls.attach(loose); // no parent: the controls' own pass would complain if run now
    expect(passes()).toBe(0);
    scene.add(loose);
    scene.updateMatrixWorld();
    expect(passes()).toBe(1);
  });
});
