// #5692: the way into Build on a heavy lándlet, seen from far enough that the ring round the point looked at protects
// nothing. A product is drawn from its own full model while its versions load (within the way in's triangle budget), and
// when they are there it takes its version, even though the set it belongs to is still waiting for other members. Before,
// such a product stood at full detail until the last member of its set was ready, and since a ready product no longer
// counts against the budget the next ones were let in behind it: measured live on the fleet's lándlet, 29 million
// triangles a frame for half a minute on the way in.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

globalThis.window ??= {};
const noop = () => {};
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: () => noop, set: () => true }) }),
};
const { createBuildLod, BUILD_HOLD_BACK_TRIANGLES } = await import('./lod.js');

const FULL_TRIANGLES = 1200; // a 10x10x10 box
const template = { templateId: 'brick', modelUrl: '', dimensions: { width: 0.35, depth: 0.18, height: 0.11 } };

function brick(x, y, z) {
  const object = new THREE.Group();
  const model = new THREE.Group();
  model.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 10, 10, 10), new THREE.MeshBasicMaterial()));
  object.add(model);
  object.userData = { instanceId: `b-${x}-${y}-${z}`, template, model };
  object.position.set(x, y, z);
  object.updateMatrixWorld(true);
  return object;
}

// What the loader does when a product's versions arrive.
function attachVersions(object) {
  const make = () => {
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
    group.visible = false;
    return group;
  };
  const mid = make();
  const far = make();
  object.add(mid, far);
  object.userData.lodTiers = { mid, far };
  object.userData.lodTiersState = 'ready';
}

describe('the way into Build when the ring protects nothing (#5692)', () => {
  it('never draws more from full models than the way in allows, and gives each product its version as it is ready', () => {
    // 2,400 bricks in one block (one set), all within 10 m of the point looked at, each under 10 px from 31 m.
    const objects = [];
    for (let i = 0; i < 60; i += 1) for (let k = 0; k < 40; k += 1) objects.push(brick(-9 + i * 0.3, (k % 4) * 0.2, Math.floor(k / 4) * 0.12));
    const scene = new THREE.Scene();
    objects.forEach((object) => scene.add(object));
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    camera.position.set(0, -24.8, 18.6);
    camera.updateMatrixWorld(true);
    const lod = createBuildLod({ camera, target: new THREE.Vector3(0, 0, 0), getMeshes: () => objects, isSelected: () => false, viewportHeight: () => 844 });
    objects.forEach((object) => lod.holdNew(object));

    const PER_TICK = 60; // versions attach nearest first, this many a pass
    const allowed = BUILD_HOLD_BACK_TRIANGLES + PER_TICK * FULL_TRIANGLES; // and those that attached since the last pass
    let clock = 1000;
    let farAtSixSeconds = null;
    for (let step = 0; step < 60; step += 1) {
      clock += 300;
      lod.update(clock, true);
      const fullDrawn = objects.filter((object) => object.userData.model.visible && !object.userData.lodHeld).length * FULL_TRIANGLES;
      // The first three seconds an item no set job has looked at keeps what it is drawn at (#4208); after that the bound holds.
      if (clock - 1000 > 3600) expect(fullDrawn).toBeLessThanOrEqual(allowed);
      if (step === 20) farAtSixSeconds = lod.counts().far;
      if (step >= 2) {
        objects.filter((object) => object.userData.lodTiersState === 'loading')
          .sort((a, b) => a.userData.lodDistM - b.userData.lodDistM).slice(0, PER_TICK).forEach(attachVersions);
      }
    }
    // Long before the last member was ready (at about 12 s), the ready ones were already on their version.
    expect(farAtSixSeconds).toBeGreaterThan(600);
    expect(lod.counts()).toMatchObject({ full: 0, mid: 0, far: 2400, withoutVersions: 0, held: 0 }); // counts() also carries `budget` since #5703
  });
});
