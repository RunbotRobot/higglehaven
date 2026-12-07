// #5018: a loaded model's textures are handed to the renderer one per animation frame, once each, and a failure never fails the load.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createTexturePreuploader, texturesOf, boundSkinnedMeshes } from './texturePreupload.js';

function modelWith(...textureSets) {
  const root = new THREE.Group();
  for (const set of textureSets) {
    const material = new THREE.MeshStandardMaterial();
    for (const [key, texture] of Object.entries(set)) material[key] = texture;
    root.add(new THREE.Mesh(new THREE.BufferGeometry(), material));
  }
  return root;
}
const texture = () => new THREE.Texture({ width: 1, height: 1 });

// A frame clock the test advances by hand: each await frame() waits for the next tick().
function frameClock() {
  const waiting = [];
  return {
    frame: () => new Promise((resolve) => waiting.push(resolve)),
    async tick() { const next = waiting.shift(); if (next) next(); await Promise.resolve(); await Promise.resolve(); },
    waiting: () => waiting.length,
  };
}

describe('texture pre-upload (#5018)', () => {
  it('gives each distinct texture its own frame, once, however many materials share it', async () => {
    const shared = texture();
    const normal = texture();
    const root = modelWith({ map: shared, normalMap: normal }, { map: shared });
    expect(texturesOf(root)).toHaveLength(2);
    const uploaded = [];
    const clock = frameClock();
    const preupload = createTexturePreuploader({ renderer: { initTexture: (t) => uploaded.push(t) }, frame: clock.frame });
    const pending = preupload(root);
    await Promise.resolve();
    expect(uploaded).toHaveLength(0); // nothing is sent before a frame comes
    await clock.tick();
    expect(uploaded).toHaveLength(1); // one texture on the first frame, not both
    await clock.tick();
    expect(await pending).toBe(2);
    expect(new Set(uploaded)).toEqual(new Set([shared, normal]));
  });

  it('does not hand a texture over a second time (a second placed copy shares it)', async () => {
    const shared = texture();
    const uploaded = [];
    const preupload = createTexturePreuploader({ renderer: { initTexture: (t) => uploaded.push(t) }, frame: async () => {} });
    expect(await preupload(modelWith({ map: shared }))).toBe(1);
    expect(await preupload(modelWith({ map: shared }))).toBe(0);
    expect(uploaded).toHaveLength(1);
  });

  it('never fails the load: a renderer that throws, or a model with no textures, resolves', async () => {
    const preupload = createTexturePreuploader({ renderer: { initTexture: () => { throw new Error('lost context'); } }, frame: async () => {} });
    await expect(preupload(modelWith({ map: texture() }))).resolves.toBe(1);
    await expect(preupload(modelWith({}))).resolves.toBe(0);
  });
});

describe('a rigged model\'s bounding sphere is worked out before its first draw (#5018)', () => {
  // A small rigged cube whose second bone moves half the vertices: the sphere has to come out of the bones, not the rest pose alone.
  function riggedModel(segments = 8) {
    const geometry = new THREE.BoxGeometry(1, 1, 1, segments, segments, segments);
    const count = geometry.attributes.position.count;
    const indices = new Uint16Array(count * 4);
    const weights = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const up = geometry.attributes.position.getY(i) > 0;
      indices[i * 4] = up ? 1 : 0;
      weights[i * 4] = 1;
    }
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
    const root = new THREE.Bone();
    const arm = new THREE.Bone();
    arm.position.y = 0.5;
    root.add(arm);
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
    mesh.add(root);
    mesh.bind(new THREE.Skeleton([root, arm]));
    arm.position.set(2, 3, 0); // posed after binding: the upper half of the cube moves with it
    const scene = new THREE.Group();
    scene.add(mesh);
    return { scene, mesh };
  }

  it('matches what three works out itself, and is set before the clock is needed again', async () => {
    const { scene, mesh } = riggedModel();
    const reference = riggedModel().mesh;
    reference.parent.updateMatrixWorld(true);
    reference.skeleton.update();
    reference.computeBoundingSphere();
    await boundSkinnedMeshes(scene, { frame: async () => {} });
    expect(mesh.boundingSphere.center.distanceTo(reference.boundingSphere.center)).toBeLessThan(1e-5);
    expect(mesh.boundingSphere.radius).toBeCloseTo(reference.boundingSphere.radius, 5);
    reference.computeBoundingBox();
    expect(mesh.boundingBox.min.distanceTo(reference.boundingBox.min)).toBeLessThan(1e-5);
    expect(mesh.boundingBox.max.distanceTo(reference.boundingBox.max)).toBeLessThan(1e-5);
    expect(mesh.userData.boundsAtBind).toBe(true);
  });

  it('works a few milliseconds of vertices at a time, waiting for a frame between slices', async () => {
    const { scene, mesh } = riggedModel(16); // 1,734 vertices: seven checks of 256
    let t = 0;
    let frames = 0;
    // Every call of now() costs a millisecond: a 4 ms slice then holds about 256 vertices at this check rate (it checks every 256).
    await boundSkinnedMeshes(scene, { now: () => (t += 1), frame: async () => { frames += 1; } });
    expect(mesh.geometry.attributes.position.count).toBeGreaterThan(1500);
    expect(frames).toBe(1); // the check at the fourth 256 reads 4 ms and waits; the three left do not reach 4 again
    expect(mesh.boundingSphere).not.toBeNull();
  });

  it('leaves a mesh that already has a sphere, and a clone of the loaded scene starts with it', async () => {
    const { scene, mesh } = riggedModel();
    await boundSkinnedMeshes(scene, { frame: async () => {} });
    const first = mesh.boundingSphere;
    expect(await boundSkinnedMeshes(scene, { frame: async () => {} })).toBe(0);
    expect(mesh.boundingSphere).toBe(first);
    const clone = mesh.clone();
    expect(clone.boundingSphere).not.toBeNull();
    expect(clone.boundingSphere).not.toBe(first); // its own copy
    expect(clone.boundingSphere.radius).toBe(first.radius);
  });

  it('is part of the pre-upload, and a model without a rig is untouched', async () => {
    const { scene, mesh } = riggedModel();
    const preupload = createTexturePreuploader({ renderer: { initTexture() {} }, frame: async () => {} });
    await preupload(scene);
    expect(mesh.boundingSphere).not.toBeNull();
    expect(await boundSkinnedMeshes(new THREE.Group(), { frame: async () => {} })).toBe(0);
  });
});
