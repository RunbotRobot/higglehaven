// #5030: a rigged model placed as an item (an avatar bought and placed in Build) is a skinned mesh. A plain Object3D.clone() leaves
// its copy bound to the cached original's bones, so the figure was drawn at the origin while Build's box stood where the item was
// placed, and the item could not be picked. Each placed copy has its own bones.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

const noop = () => {};
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: () => noop, set: () => true }) }),
};
const { instantiateScene, disposeMaterialTextures } = await import('./models.js');
const { boundSkinnedMeshes } = await import('./texturePreupload.js');

// A two-bone skinned figure, 1.8 tall along Z (a Z-up file whose armature carries an offset), like test-rigged-avatar.glb.
function riggedScene({ armatureOffset = 0 } = {}) {
  const root = new THREE.Bone();
  root.position.set(0, 0, 0.5 + armatureOffset);
  const leg = new THREE.Bone();
  leg.position.set(0, 0, -0.5);
  root.add(leg);
  const geometry = new THREE.BoxGeometry(0.4, 0.4, 1.8);
  const count = geometry.getAttribute('position').count;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(count * 4).fill(0), 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: count * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
  const group = new THREE.Group();
  group.add(root, mesh);
  mesh.bind(new THREE.Skeleton([root, leg]));
  group.updateMatrixWorld(true);
  return group;
}

const skinnedOf = (object) => { let found = null; object.traverse((c) => { if (c.isSkinnedMesh) found = c; }); return found; };

// Where the figure is drawn: every vertex through its skin matrices, then the mesh's world matrix (what the GPU does).
function drawnBox(object) {
  const mesh = skinnedOf(object);
  mesh.skeleton.update();
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const position = mesh.geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    v.fromBufferAttribute(position, i);
    mesh.applyBoneTransform(i, v);
    box.expandByPoint(v.applyMatrix4(mesh.matrixWorld));
  }
  return box;
}

describe('a placed rigged model (#5030)', () => {
  for (const [armatureOffset, precomputed] of [[0, false], [1.5, false], [0, true], [1.5, true]]) {
    it(`is drawn where Build's box says it stands (armature offset ${armatureOffset}, bounds worked out at load: ${precomputed})`, async () => {
      const cached = riggedScene({ armatureOffset });
      if (precomputed) await boundSkinnedMeshes(cached, { frame: async () => {} }); // #5018: what loading a model does
      const placed = instantiateScene(cached);
      placed.position.set(10, 20, 0.9);
      placed.rotation.z = Math.PI / 3;
      placed.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(placed); // what Build's selection box and picking use
      const drawn = drawnBox(placed);
      const gap = box.getCenter(new THREE.Vector3()).distanceTo(drawn.getCenter(new THREE.Vector3()));
      expect(gap).toBeLessThan(0.01);
      expect(drawn.getSize(new THREE.Vector3()).distanceTo(box.getSize(new THREE.Vector3()))).toBeLessThan(0.01);
    });
  }

  it('copies the bounds worked out at load instead of working them out again for each placed copy (#5018)', async () => {
    const original = { box: THREE.SkinnedMesh.prototype.computeBoundingBox, sphere: THREE.SkinnedMesh.prototype.computeBoundingSphere };
    let worked = 0;
    THREE.SkinnedMesh.prototype.computeBoundingBox = function counted(...args) { worked += 1; return original.box.apply(this, args); };
    THREE.SkinnedMesh.prototype.computeBoundingSphere = function counted(...args) { worked += 1; return original.sphere.apply(this, args); };
    try {
      const withBounds = riggedScene({ armatureOffset: 1.5 });
      await boundSkinnedMeshes(withBounds, { frame: async () => {} });
      const before = worked;
      for (let i = 0; i < 3; i++) {
        const placed = instantiateScene(withBounds);
        placed.updateMatrixWorld(true);
        new THREE.Box3().setFromObject(placed);
      }
      expect(worked).toBe(before); // three copies, no vertex walked again
      const without = riggedScene({ armatureOffset: 1.5 });
      const placed = instantiateScene(without);
      placed.updateMatrixWorld(true);
      new THREE.Box3().setFromObject(placed);
      expect(worked).toBeGreaterThan(before); // a source with no bounds still has its copy work them out, as before
    } finally {
      THREE.SkinnedMesh.prototype.computeBoundingBox = original.box;
      THREE.SkinnedMesh.prototype.computeBoundingSphere = original.sphere;
    }
  });

  it('has its own skeleton, so placing one never moves another or the cached original', () => {
    const cached = riggedScene();
    const a = instantiateScene(cached);
    const b = instantiateScene(cached);
    expect(skinnedOf(a).skeleton).not.toBe(skinnedOf(cached).skeleton);
    expect(skinnedOf(a).skeleton).not.toBe(skinnedOf(b).skeleton);
  });

  it('leaves a model with no skin as the plain clone it always was', () => {
    const cached = new THREE.Group();
    cached.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    const placed = instantiateScene(cached);
    expect(skinnedOf(placed)).toBeNull();
    expect(placed.userData.model.children.length).toBe(1);
  });
});

// #5767: the sky a metal surface reflects is one texture for the whole renderer. Freeing a model's textures must leave it standing,
// or every other metal thing on screen loses its reflection when one avatar leaves.
describe('freeing a material\'s textures', () => {
  it('frees its own textures and leaves the shared sky environment alone', () => {
    const disposed = [];
    const textureNamed = (name, userData = {}) => { const t = new THREE.Texture(); t.userData = userData; t.addEventListener('dispose', () => disposed.push(name)); return t; };
    const material = new THREE.MeshStandardMaterial({ metalness: 1 });
    material.map = textureNamed('map');
    material.metalnessMap = textureNamed('metalnessMap');
    material.envMap = textureNamed('envMap', { sharedEnvironment: true });
    disposeMaterialTextures(material);
    expect(disposed.sort()).toEqual(['map', 'metalnessMap']);
  });
});
