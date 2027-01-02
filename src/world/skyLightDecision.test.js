// #5767: a placed product's metal reflects the world's sky, decided once per product before its first copy is made, and only
// when its far version will be lit with it. Models are real (tiny) model files answered by a stubbed fetch.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

const noop = () => {};
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: () => noop, set: () => true }) }),
};
// three.js reports a download's progress with a browser event that node does not have.
// A build that runs longer than its slice pauses by asking for the next frame; this test's stand-in for a browser must answer (#6107).
globalThis.requestAnimationFrame ??= (callback) => setTimeout(callback, 0);
globalThis.ProgressEvent ??= class ProgressEvent { constructor(type, init) { Object.assign(this, { type }, init); } };
const { prepareSkyLight, setSkyEnvironmentSource, createMeshForInstance, loadTierScenes, loadBatchSource, disposeObject } = await import('./models.js');
const { releaseMetalEnvironment, mountProductEnvironmentForModel } = await import('./productEnvironment.js');

// One triangle with one material, as a binary model file.
function tinyGlb({ metallicFactor, extras = null }) {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const material = { pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1], ...(metallicFactor === undefined ? {} : { metallicFactor }) }, ...(extras ? { extras } : {}) };
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }], materials: [material],
    buffers: [{ byteLength: positions.byteLength }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
  };
  let text = new TextEncoder().encode(JSON.stringify(json));
  const padded = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  padded.set(text);
  text = padded;
  const out = new DataView(new ArrayBuffer(12 + 8 + text.length + 8 + positions.byteLength));
  out.setUint32(0, 0x46546c67, true); out.setUint32(4, 2, true); out.setUint32(8, out.byteLength, true);
  out.setUint32(12, text.length, true); out.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out.buffer, 20, text.length).set(text);
  out.setUint32(20 + text.length, positions.byteLength, true); out.setUint32(24 + text.length, 0x004e4942, true);
  new Uint8Array(out.buffer, 28 + text.length).set(new Uint8Array(positions.buffer));
  return out.buffer;
}

const FILES = {
  'http://models.test/metal.glb': () => tinyGlb({ metallicFactor: 1 }),
  'http://models.test/metal-2.glb': () => tinyGlb({ metallicFactor: 1 }),
  'http://models.test/metal-3.glb': () => tinyGlb({ metallicFactor: 1 }),
  'http://models.test/metal-4.glb': () => tinyGlb({ metallicFactor: 1 }),
  'http://models.test/metal-5.glb': () => tinyGlb({ metallicFactor: 1 }),
  'http://models.test/metal-6.glb': () => tinyGlb({ metallicFactor: 1 }),
  'http://models.test/metal-7.glb': () => tinyGlb({ metallicFactor: 1 }),
  'http://models.test/plain.glb': () => tinyGlb({ metallicFactor: 0 }),
  'http://models.test/plain-2.glb': () => tinyGlb({ metallicFactor: 0 }),
  'http://models.test/far-old-2.glb': () => tinyGlb({ metallicFactor: 0 }),
  'http://models.test/far-marked-2.glb': () => tinyGlb({ metallicFactor: 0, extras: { skyLit: true } }),
  'http://models.test/far-old.glb': () => tinyGlb({ metallicFactor: 0 }), // a far version from before: a darkened colour, no metal, no mark
  'http://models.test/far-marked.glb': () => tinyGlb({ metallicFactor: 0, extras: { skyLit: true } }),
};
const sky = new THREE.Texture();
sky.userData = { sharedEnvironment: true };
const materialsOf = (root) => { const found = []; root.traverse((o) => { if (o.isMesh) found.push(o.material); }); return found; };
const instanceOf = (template) => createMeshForInstance({ templateId: template.templateId, x: 0, y: 0, z: 0, crop: {} }, template);
const templateOf = (id, modelUrl, modelFarUrl = null) => ({ templateId: id, modelUrl, modelFarUrl, modelMidUrl: null, dimensions: { width: 1, depth: 1, height: 1 }, color: '#888888' });

const asked = []; // every model file asked for, in order
let failNext = 0; // how many of the next requests are answered as a server that is down
beforeAll(() => {
  vi.stubGlobal('fetch', vi.fn(async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    asked.push(url);
    if (failNext > 0) { failNext -= 1; return new Response('', { status: 503 }); }
    const make = FILES[url];
    return make ? new Response(make(), { status: 200 }) : new Response('', { status: 404 });
  }));
  globalThis.window ??= globalThis; // createMeshForInstance leaves its e2e hooks on window
});
afterEach(() => { setSkyEnvironmentSource(null); });

describe('a placed product\'s metal reflects the world\'s sky (#5767)', () => {
  it('nothing is lit where the app has given no sky (tests, no renderer)', async () => {
    const template = templateOf('t-none', 'http://models.test/metal.glb');
    expect(await prepareSkyLight(template)).toBe(false);
    const object = await instanceOf(template);
    expect(materialsOf(object).every((material) => material.envMap === null)).toBe(true);
    disposeObject(object);
  });

  it('a metal product with no stored far version is lit before its first copy, and every copy and version carries the sky', async () => {
    const source = vi.fn(() => sky);
    setSkyEnvironmentSource(source);
    const template = templateOf('t-metal', 'http://models.test/metal-2.glb');
    const object = await instanceOf(template);
    expect(materialsOf(object).map((material) => material.envMap)).toEqual([sky]);
    expect(await prepareSkyLight(template)).toBe(true);
    const batch = await loadBatchSource(template);
    expect(batch.parts.map((part) => part.material.envMap)).toEqual([sky]);
    // The versions built here in the browser are lit with it (one triangle is its own version, so there are none to light).
    const scenes = await loadTierScenes(template);
    for (const scene of [scenes.mid, scenes.far]) if (scene) expect(materialsOf(scene).every((material) => material.envMap === sky)).toBe(true);
    // Freeing a copy leaves the shared sky standing.
    const disposed = vi.fn();
    sky.addEventListener('dispose', disposed);
    disposeObject(object);
    disposeObject(batch.container);
    expect(disposed).not.toHaveBeenCalled();
    sky.removeEventListener('dispose', disposed);
  });

  it('a product whose stored far version was made before stays exactly as it was: a lit full model beside it would show the change of version', async () => {
    setSkyEnvironmentSource(() => sky);
    const template = templateOf('t-old-far', 'http://models.test/metal-3.glb', 'http://models.test/far-old.glb');
    expect(await prepareSkyLight(template)).toBe(false);
    const object = await instanceOf(template);
    expect(materialsOf(object).map((material) => material.envMap)).toEqual([null]);
    const scenes = await loadTierScenes(template);
    expect(materialsOf(scenes.far).map((material) => material.envMap)).toEqual([null]);
    disposeObject(object);
  });

  it('a product whose stored far version carries the mark is lit, and so is that far version', async () => {
    setSkyEnvironmentSource(() => sky);
    const template = templateOf('t-new-far', 'http://models.test/metal-4.glb', 'http://models.test/far-marked.glb');
    expect(await prepareSkyLight(template)).toBe(true);
    const object = await instanceOf(template);
    expect(materialsOf(object).map((material) => material.envMap)).toEqual([sky]);
    const scenes = await loadTierScenes(template);
    expect(materialsOf(scenes.far).map((material) => material.envMap)).toEqual([sky]);
    disposeObject(object);
  });

  it('a product with no metal never asks for the sky', async () => {
    const source = vi.fn(() => sky);
    setSkyEnvironmentSource(source);
    const template = templateOf('t-plain', 'http://models.test/plain.glb');
    expect(await prepareSkyLight(template)).toBe(false);
    const object = await instanceOf(template);
    expect(materialsOf(object).map((material) => material.envMap)).toEqual([null]);
    expect(source).not.toHaveBeenCalled();
    disposeObject(object);
  });

  it('deciding never asks for a model file again: one request for a product, and one more for its stored far version (#2438)', async () => {
    setSkyEnvironmentSource(() => sky);
    const before = asked.length;
    const template = templateOf('t-count', 'http://models.test/metal-5.glb');
    for (const object of await Promise.all([instanceOf(template), instanceOf(template), instanceOf(template)])) {
      expect(materialsOf(object).map((material) => material.envMap)).toEqual([sky]);
      disposeObject(object);
    }
    expect(asked.slice(before)).toEqual(['http://models.test/metal-5.glb']);
    const stored = templateOf('t-count-far', 'http://models.test/metal-6.glb', 'http://models.test/far-marked-2.glb');
    const mark = asked.length;
    disposeObject(await instanceOf(stored));
    await loadTierScenes(stored);
    expect(asked.slice(mark).sort()).toEqual(['http://models.test/far-marked-2.glb', 'http://models.test/metal-6.glb']);
  });

  it('a model that does not load is asked for exactly as often as before, and a product with no metal never has its far version fetched to decide', async () => {
    setSkyEnvironmentSource(() => sky);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The first try and the one retry both fail: a box stands in, and nothing else was asked for.
    failNext = 2;
    const mark = asked.length;
    const failing = templateOf('t-fails', 'http://models.test/metal-7.glb');
    const box = await instanceOf(failing);
    expect(box.userData.fallbackBox).toBeTruthy();
    expect(asked.slice(mark)).toEqual(['http://models.test/metal-7.glb', 'http://models.test/metal-7.glb']);
    disposeObject(box);
    // A plain product with a stored far version: making a copy asks for the model only.
    const plain = templateOf('t-plain-far', 'http://models.test/plain-2.glb', 'http://models.test/far-old-2.glb');
    const from = asked.length;
    disposeObject(await instanceOf(plain));
    expect(asked.slice(from)).toEqual(['http://models.test/plain-2.glb']);
    vi.restoreAllMocks();
  });

  it('a copy drawn outside the world gives the world\'s sky up, and the product in the world keeps it', async () => {
    setSkyEnvironmentSource(() => sky);
    const template = templateOf('t-metal', 'http://models.test/metal-2.glb'); // lit above
    const inWorld = await instanceOf(template);
    const copy = await instanceOf(template);
    expect(releaseMetalEnvironment(copy)).toBe(1);
    expect(materialsOf(copy).map((material) => [material.envMap, material.envMapIntensity])).toEqual([[null, 1]]);
    expect(materialsOf(inWorld).map((material) => material.envMap)).toEqual([sky]);
    expect(releaseMetalEnvironment(copy)).toBe(0);
    // A preview that mounts its own environment releases the copy's first; with a renderer that cannot bake it is simply unlit.
    const preview = await instanceOf(template);
    const scene = new THREE.Scene();
    expect(mountProductEnvironmentForModel(scene, {}, preview)).toBe(false);
    expect(materialsOf(preview).map((material) => material.envMap)).toEqual([null]);
    for (const object of [inWorld, copy, preview]) disposeObject(object);
  });
});
