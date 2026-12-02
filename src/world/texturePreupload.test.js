// #5018: a loaded model's textures are handed to the renderer one per animation frame, once each, and a failure never fails the load.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createTexturePreuploader, texturesOf } from './texturePreupload.js';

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
