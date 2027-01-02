// #6107: the versions built in a viewer's browser are built with a small share of a frame, not the upload step's.
// The model is a real (tiny) model file answered by a stubbed fetch; the builder is watched, not replaced.
import { beforeAll, describe, expect, it, vi } from 'vitest';

const noop = () => {};
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: () => noop, set: () => true }) }),
};
// The build pauses between slices by asking for the next frame; a run that takes longer than its 2 ms slice (a cold start, a busy machine) does ask.
globalThis.requestAnimationFrame ??= (callback) => setTimeout(callback, 0);
globalThis.ProgressEvent ??= class ProgressEvent { constructor(type, init) { Object.assign(this, { type }, init); } };

const seen = [];
vi.mock('../modelTiers.js', async (original) => {
  const real = await original();
  return { ...real, buildModelTiers: (model, options) => { seen.push(options); return real.buildModelTiers(model, options); } };
});
const { loadTierScenes, viewerTierBuildBudgetMs, VIEWER_TIER_BUILD_BUDGET_MS, VIEWER_TIER_BUILD_BUDGET_MAX_MS } = await import('./models.js');
const { DEFAULT_FRAME_BUDGET_MS, buildModelTiers } = await import('../modelTiers.js');

// One triangle as a binary model file.
function tinyGlb() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1], metallicFactor: 0 } }],
    buffers: [{ byteLength: positions.byteLength }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
  };
  const raw = new TextEncoder().encode(JSON.stringify(json));
  const text = new Uint8Array(Math.ceil(raw.length / 4) * 4).fill(0x20);
  text.set(raw);
  const out = new DataView(new ArrayBuffer(12 + 8 + text.length + 8 + positions.byteLength));
  out.setUint32(0, 0x46546c67, true); out.setUint32(4, 2, true); out.setUint32(8, out.byteLength, true);
  out.setUint32(12, text.length, true); out.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out.buffer, 20, text.length).set(text);
  out.setUint32(20 + text.length, positions.byteLength, true); out.setUint32(24 + text.length, 0x004e4942, true);
  new Uint8Array(out.buffer, 28 + text.length, positions.byteLength).set(new Uint8Array(positions.buffer));
  return out.buffer;
}

beforeAll(() => {
  vi.stubGlobal('fetch', vi.fn(async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    return url === 'http://models.test/no-versions.glb' ? new Response(tinyGlb(), { status: 200 }) : new Response('', { status: 404 });
  }));
  globalThis.window ??= globalThis;
});

describe('the build of a product\'s versions in a viewer\'s browser (#6107)', () => {
  it('takes 2 ms a frame where frames come quickly, a tenth of the wait where they come slowly, never more than the upload step\'s slice', () => {
    expect(viewerTierBuildBudgetMs(0)).toBe(VIEWER_TIER_BUILD_BUDGET_MS);
    expect(viewerTierBuildBudgetMs(16.7)).toBe(2); // sixty frames a second
    expect(viewerTierBuildBudgetMs(33.3)).toBeCloseTo(3.33, 2); // thirty
    expect(viewerTierBuildBudgetMs(60)).toBe(6);
    expect(viewerTierBuildBudgetMs(500)).toBe(VIEWER_TIER_BUILD_BUDGET_MAX_MS);
    expect(VIEWER_TIER_BUILD_BUDGET_MAX_MS).toBeLessThanOrEqual(DEFAULT_FRAME_BUDGET_MS);
  });

  it('is what the viewer\'s build is paced by', async () => {
    const scenes = await loadTierScenes({ templateId: 't-6107', modelUrl: 'http://models.test/no-versions.glb', modelMidUrl: null, modelFarUrl: null, dimensions: { width: 1, depth: 1, height: 1 }, color: '#888888' });
    expect(scenes.failed).toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(seen[0].frameBudgetMs).toBe(viewerTierBuildBudgetMs);
    expect(typeof seen[0].nextFrame).toBe('function');
  });
});

describe('a model remembered as having no middle version (#6107)', () => {
  it('is built without trying the middle version, and one not remembered is built as ever', async () => {
    const { TIER_MEMORY_KEY, tierMemoryStamp } = await import('./tierMemory.js');
    const store = { [TIER_MEMORY_KEY]: JSON.stringify({ stamp: tierMemoryStamp(), noMid: ['http://models.test/no-versions.glb'] }) };
    vi.stubGlobal('localStorage', { getItem: (key) => store[key] ?? null, setItem: (key, value) => { store[key] = String(value); } });
    try {
      const before = seen.length;
      await loadTierScenes({ templateId: 't-6107-remembered', modelUrl: 'http://models.test/no-versions.glb', modelMidUrl: null, modelFarUrl: 'http://models.test/remembered-far.glb', // a stored far version that does not load: the product is built instead (and the key is its own)
         dimensions: { width: 1, depth: 1, height: 1 }, color: '#888888' });
      expect(seen.slice(before)).toHaveLength(1);
      expect(seen[before].midFractionLadder).toEqual([]);
      store[TIER_MEMORY_KEY] = JSON.stringify({ stamp: 'older rules', noMid: ['http://models.test/no-versions.glb'] });
      await loadTierScenes({ templateId: 't-6107-forgotten', modelUrl: 'http://models.test/no-versions.glb', modelMidUrl: null, modelFarUrl: 'http://models.test/forgotten-far.glb', dimensions: { width: 1, depth: 1, height: 1 }, color: '#888888' });
      expect(seen.at(-1).midFractionLadder).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal('fetch', globalThis.fetch);
    }
  });
});

// The builder itself: a budget given as a function is asked before the first slice and after every wait, with how long
// the wait was, and each slice runs for about what it answered.
describe('buildModelTiers with a budget that follows the wait (#6107)', () => {
  it('asks for the budget after each wait and keeps each slice to it', async () => {
    const THREE = await import('three');
    const model = new THREE.Group();
    model.add(new THREE.Mesh(new THREE.IcosahedronGeometry(1, 12), new THREE.MeshStandardMaterial())); // a few thousand triangles: many steps
    let clock = 0;
    const waits = [60, 20, 500];
    const asked = [];
    const slices = [];
    let sliceStart = 0;
    let waited = 0;
    await buildModelTiers(model, {
      now: () => { clock += 0.25; return clock; }, // every reading of the clock costs a quarter of a millisecond of "work"
      nextFrame: async () => { slices.push(clock - sliceStart); clock += waits[waited % waits.length]; waited += 1; sliceStart = clock; },
      frameBudgetMs: (waitedMs) => { asked.push(Math.round(waitedMs)); return viewerTierBuildBudgetMs(waitedMs); },
    });
    expect(asked[0]).toBe(0);
    expect(asked.slice(1, 4)).toEqual([60, 20, 500]);
    expect(slices.length).toBeGreaterThan(3);
    // First slice at the floor (2 ms), then 6 ms after a 60 ms wait, 2 after 20, 8 after 500; each within a step of its budget.
    for (const [index, budget] of [[0, 2], [1, 6], [2, 2], [3, 8]]) {
      expect(slices[index]).toBeGreaterThanOrEqual(budget);
      expect(slices[index]).toBeLessThan(budget + 1.5);
    }
  });

  it('still takes a plain number, and the default when none is given', async () => {
    const THREE = await import('three');
    const model = new THREE.Group();
    model.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    const result = await buildModelTiers(model, { frameBudgetMs: 4 });
    expect(result.mid).toBeTruthy();
    expect((await buildModelTiers(model)).far).toBeTruthy();
  });
});
