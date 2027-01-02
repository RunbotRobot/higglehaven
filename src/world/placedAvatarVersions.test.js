// #6034: a model with a skeleton can have a stored far version: the still figure of the avatar in its idle pose, made for a person
// wearing it who is seen from far off (#5782). A placed copy of the same product is drawn as its file rests, so it must never step
// down to that figure: it stays on its full model at every distance. A model without a skeleton uses its stored versions as before.
// Models are real (tiny) model files answered by a stubbed fetch.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

const noop = () => {};
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: () => noop, set: () => true }) }),
};
// A build that runs longer than its slice pauses by asking for the next frame; this test's stand-in for a browser must answer (#6107).
globalThis.requestAnimationFrame ??= (callback) => setTimeout(callback, 0);
globalThis.ProgressEvent ??= class ProgressEvent { constructor(type, init) { Object.assign(this, { type }, init); } };
const { loadTierScenes, storedVersionsForPlacedCopy } = await import('./models.js');

// One triangle as a binary model file; with `skinned`, bound to one bone.
function tinyGlb({ skinned = false } = {}) {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const weights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  const inverseBind = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const joints = new Uint8Array(12); // every vertex on joint 0
  const chunks = skinned ? [positions, weights, inverseBind, joints] : [positions];
  const views = [];
  let offset = 0;
  for (const chunk of chunks) { views.push({ buffer: 0, byteOffset: offset, byteLength: chunk.byteLength }); offset += chunk.byteLength; }
  const json = {
    asset: { version: '2.0' }, scene: 0,
    scenes: [{ nodes: skinned ? [0, 1] : [0] }],
    nodes: skinned ? [{ mesh: 0, skin: 0 }, { name: 'bone' }] : [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: skinned ? { POSITION: 0, WEIGHTS_0: 1, JOINTS_0: 3 } : { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1], metallicFactor: 0 } }],
    ...(skinned ? { skins: [{ joints: [1], inverseBindMatrices: 2 }] } : {}),
    buffers: [{ byteLength: offset }], bufferViews: views,
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      ...(skinned ? [
        { bufferView: 1, componentType: 5126, count: 3, type: 'VEC4' },
        { bufferView: 2, componentType: 5126, count: 1, type: 'MAT4' },
        { bufferView: 3, componentType: 5121, count: 3, type: 'VEC4' },
      ] : []),
    ],
  };
  let text = new TextEncoder().encode(JSON.stringify(json));
  const padded = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  padded.set(text);
  text = padded;
  const out = new DataView(new ArrayBuffer(12 + 8 + text.length + 8 + offset));
  out.setUint32(0, 0x46546c67, true); out.setUint32(4, 2, true); out.setUint32(8, out.byteLength, true);
  out.setUint32(12, text.length, true); out.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out.buffer, 20, text.length).set(text);
  out.setUint32(20 + text.length, offset, true); out.setUint32(24 + text.length, 0x004e4942, true);
  let at = 28 + text.length;
  for (const chunk of chunks) { new Uint8Array(out.buffer, at, chunk.byteLength).set(new Uint8Array(chunk.buffer)); at += chunk.byteLength; }
  return out.buffer;
}

const FILES = {
  'http://models.test/avatar.glb': () => tinyGlb({ skinned: true }),
  'http://models.test/avatar-figure.glb': () => tinyGlb(),
  'http://models.test/chair.glb': () => tinyGlb(),
  'http://models.test/chair-far.glb': () => tinyGlb(),
};
const templateOf = (id, modelUrl, modelFarUrl) => ({ templateId: id, modelUrl, modelFarUrl, modelMidUrl: null, dimensions: { width: 1, depth: 1, height: 1 }, color: '#888888' });
const hasSkin = (scene) => { let found = false; scene.traverse((o) => { if (o.isSkinnedMesh) found = true; }); return found; };

beforeAll(() => {
  vi.stubGlobal('fetch', vi.fn(async (input) => {
    const make = FILES[typeof input === 'string' ? input : input.url];
    return make ? new Response(make(), { status: 200 }) : new Response('', { status: 404 });
  }));
  globalThis.window ??= globalThis;
});

describe('the versions a placed copy steps down to (#6034)', () => {
  it('a model with a skeleton never uses its stored far figure: the placed copy stays on its full model', async () => {
    const scenes = await loadTierScenes(templateOf('t-avatar', 'http://models.test/avatar.glb', 'http://models.test/avatar-figure.glb'));
    expect(scenes).toEqual({ mid: null, far: null });
    expect(scenes.failed).toBeUndefined();
  });

  it('a model without a skeleton uses its stored far version as before', async () => {
    const scenes = await loadTierScenes(templateOf('t-chair', 'http://models.test/chair.glb', 'http://models.test/chair-far.glb'));
    expect(scenes.far).toBeTruthy();
    expect(hasSkin(scenes.far)).toBe(false);
  });

  it('judges by the full model, not by what is stored', () => {
    const stored = { mid: null, far: new THREE.Group() };
    const plain = new THREE.Group();
    plain.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial()));
    expect(storedVersionsForPlacedCopy(stored, plain)).toBe(stored);
    const rigged = new THREE.Group();
    const geometry = new THREE.BufferGeometry();
    rigged.add(new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial()));
    expect(storedVersionsForPlacedCopy(stored, rigged)).toEqual({ mid: null, far: null });
    expect(storedVersionsForPlacedCopy(stored, null)).toBe(stored);
  });
});
