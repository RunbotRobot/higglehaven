import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createFarView, FAR_FADE_MS, TILE_REFRESH_MS, TILE_REFRESH_MAX_INTERVALS } from './farView.js';
import { createFrameBudgetQueue } from '../world/frameBudgetQueue.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup({ loaded = new Set(), arriving = new Set(), arrivingTemplatesOf = null, payloads, reducedMotion = true, createDissolve, fetchOverride, loadSourceOverride, batch = false, batchOverride } = {}) {
  let clock = 0;
  const queue = createFrameBudgetQueue({ now: () => clock, schedule: () => {} });
  const root = new THREE.Group();
  const fetched = [];
  const batches = [];
  const disposed = [];
  const view = createFarView({
    queue, root,
    fetchTile: async (x, y) => { fetched.push(`${x},${y}`); fetchOverride?.(`${x},${y}`); return payloads[`${x},${y}`] ?? { templates: [], landlets: [] }; },
    ...(batch ? { fetchTiles: async (tiles) => { const keys = tiles.map((t) => `${t.x},${t.y}`); batches.push(keys); batchOverride?.(keys); return keys.map((k) => payloads[k] ?? { templates: [], landlets: [] }); } } : {}),
    loadSource: async (id) => {
      // the override may throw, or answer 'none' (the loader's own "no far model" answer, null)
      if (loadSourceOverride?.(id) === 'none') return null;
      return {
        container: new THREE.Group(),
        parts: [{ geometry: new THREE.BoxGeometry(1, 1, 1), material: new THREE.MeshBasicMaterial(), matrix: new THREE.Matrix4() }],
        dispose: () => disposed.push(id),
      };
    },
    dimensionsFor: () => ({ width: 2, depth: 2, height: 2 }),
    elevationFor: () => 0,
    loadedLandletIds: () => loaded,
    arrivingLandletIds: () => arriving,
    ...(arrivingTemplatesOf ? { arrivingTemplatesOf } : {}),
    getCamera: () => ({ x: 0, y: 0, z: 50 }),
    getView: () => ({ fovDeg: 60, viewportHeightPx: 844 }),
    now: () => clock,
    rangeM: 600,
    reducedMotion,
    ...(createDissolve ? { createDissolve } : {}),
  });
  const advance = (ms) => { clock += ms; };
  const settle = async () => { for (let i = 0; i < 14; i += 1) { advance(1000); view.update(); await flush(); await flush(); } await queue.drain(); };
  return { view, queue, root, fetched, batches, disposed, advance, settle };
}

const payload = { templates: ['tpl'], landlets: [
  { id: 'near', cx: 300, cy: 0, items: [[0, 0, 0, 1, 0, 0, 0, 1], [0, 5, 0, 1, 0, 0, 0, 1]] },
  { id: 'loaded', cx: 100, cy: 0, items: [[0, 0, 0, 1, 0, 0, 0, 1]] },
] };

describe('createFarView reads tiles together (#5670)', () => {
  it('reads the tiles in range in a few requests, not one each, and a refresh round is one request', async () => {
    const { view, fetched, batches, advance, settle } = setup({ payloads: { '0,0': payload }, batch: true });
    await settle();
    expect(fetched).toHaveLength(0);
    const first = batches.length;
    expect(first).toBeGreaterThan(0);
    expect(batches.flat().filter((k) => k === '0,0')).toHaveLength(1);
    const tilesRead = batches.flat().length;
    expect(tilesRead / first).toBeGreaterThan(1);
    advance(TILE_REFRESH_MS + 1000);
    view.update();
    await flush(); await flush();
    expect(batches.length).toBe(first + 1);
    expect(batches[batches.length - 1].length).toBe(tilesRead);
  });

  it('keeps what it drew when a batched refresh fails, and asks again after the retry wait', async () => {
    let fail = false;
    const { view, batches, advance, settle } = setup({ payloads: { '0,0': payload }, batch: true, batchOverride: () => { if (fail) throw new Error('offline'); } });
    await settle();
    const before = batches.length;
    fail = true;
    advance(TILE_REFRESH_MS + 1000);
    view.update();
    await flush(); await flush();
    expect(batches.length).toBe(before + 1);
    fail = false;
    advance(40000);
    view.update();
    await flush(); await flush();
    expect(batches.length).toBe(before + 2);
  });
});

describe('createFarView backs off a tile that keeps coming back the same (#5670)', () => {
  it('waits one more refresh interval each time a tile is unchanged, up to the cap, and starts again when it changes', async () => {
    const payloads = { '0,0': payload };
    const { view, batches, advance, settle } = setup({ payloads, batch: true });
    await settle();
    const roundsAfter = async (ms) => { advance(ms); view.update(); await flush(); await flush(); return batches.length; };
    const first = batches.length;
    // First refresh is one interval after the first read.
    expect(await roundsAfter(TILE_REFRESH_MS + 1000)).toBe(first + 1);
    // The same again: the next one waits two intervals, so one interval later nothing is asked.
    expect(await roundsAfter(TILE_REFRESH_MS + 1000)).toBe(first + 1);
    expect(await roundsAfter(TILE_REFRESH_MS + 1000)).toBe(first + 2);
    // Then three intervals (the cap), and it does not grow past that.
    expect(TILE_REFRESH_MAX_INTERVALS).toBe(3);
    expect(await roundsAfter(2 * TILE_REFRESH_MS + 1000)).toBe(first + 2);
    expect(await roundsAfter(TILE_REFRESH_MS + 1000)).toBe(first + 3);
    expect(await roundsAfter(3 * TILE_REFRESH_MS + 1000)).toBe(first + 4);
    // A change starts it again at one interval.
    payloads['0,0'] = { templates: ['tpl'], landlets: [payload.landlets[1]] };
    expect(await roundsAfter(3 * TILE_REFRESH_MS + 1000)).toBe(first + 5);
    expect(await roundsAfter(TILE_REFRESH_MS + 1000)).toBe(first + 6);
  });
});

describe('createFarView (#3478)', () => {
  it('reads each tile once, loads each product once, and draws one instanced mesh per part', async () => {
    const { view, root, fetched, settle } = setup({ loaded: new Set(['loaded']), payloads: { '0,0': payload } });
    await settle();
    expect(fetched.filter((k) => k === '0,0')).toHaveLength(1);
    const meshes = root.children.flatMap((child) => child.children);
    expect(meshes).toHaveLength(1);
    expect(meshes[0].count).toBe(2); // the loaded landlet's item is left to the normal loader
    expect(view.stats().drawCalls).toBe(1);
  });

  // #4147: a lándlet emptied while a Shop is open must leave the far view without a reload.
  it('reads a tile in range again after TILE_REFRESH_MS, and a lándlet the server no longer lists leaves the view', async () => {
    const payloads = { '0,0': payload };
    const { view, queue, root, fetched, advance, settle } = setup({ payloads });
    await settle();
    expect(fetched.filter((k) => k === '0,0')).toHaveLength(1);
    expect(root.children.flatMap((child) => child.children)[0].count).toBe(3);
    payloads['0,0'] = { templates: ['tpl'], landlets: [payload.landlets[1]] }; // 'near' was emptied on the server
    advance(TILE_REFRESH_MS - 20000);
    view.update(); await flush();
    expect(fetched.filter((k) => k === '0,0')).toHaveLength(1); // not yet
    advance(TILE_REFRESH_MS);
    for (let i = 0; i < 14; i += 1) { advance(1000); view.update(); await flush(); await flush(); } // one tile a second
    await queue.drain();
    expect(fetched.filter((k) => k === '0,0')).toHaveLength(2);
    expect(root.children.flatMap((child) => child.children)[0].count).toBe(1);
  });

  it('keeps what it drew when the refresh read fails', async () => {
    const payloads = { '0,0': payload };
    let failing = false;
    const { view, queue, root, advance, settle } = setup({
      payloads, fetchOverride: () => { if (failing) throw new Error('offline'); },
    });
    await settle();
    failing = true;
    advance(TILE_REFRESH_MS + 1000);
    for (let i = 0; i < 14; i += 1) { advance(1000); view.update(); await flush(); await flush(); }
    await queue.drain();
    expect(root.children.flatMap((child) => child.children)[0].count).toBe(3);
  });

  // #4310: a thrown load of a product's far model was kept as the answer 'no far model', so the product was never
  // drawn in the distance for the rest of the session. It is asked for again after a while, like a tile.
  it('asks again for a product model that failed to load, and draws it once it comes (#4310)', async () => {
    let calls = 0;
    const { view, root, advance, settle, queue } = setup({
      payloads: { '0,0': payload },
      loadSourceOverride: () => { calls += 1; if (calls === 1) throw new Error('blip'); return undefined; },
    });
    await settle();
    expect(calls).toBe(1);
    expect(root.children).toHaveLength(0); // nothing drawn: no model, and never a stand-in
    advance(31000);
    for (let i = 0; i < 14; i += 1) { advance(1000); view.update(); await flush(); await flush(); }
    await queue.drain();
    expect(calls).toBe(2);
    expect(root.children.flatMap((child) => child.children)[0].count).toBe(3);
  });

  it('does not ask again for a product that legitimately has no far model (#4310)', async () => {
    let calls = 0;
    const { view, root, advance, settle, queue } = setup({
      payloads: { '0,0': payload },
      loadSourceOverride: () => { calls += 1; return 'none'; },
    });
    await settle();
    advance(120000);
    for (let i = 0; i < 14; i += 1) { advance(1000); view.update(); await flush(); await flush(); }
    await queue.drain();
    expect(calls).toBe(1);
    expect(root.children).toHaveLength(0);
  });

  it('does not draw before the product model is ready, and never draws a stand-in', async () => {
    const { view, root } = setup({ payloads: { '0,0': payload } });
    view.update();
    await flush();
    expect(root.children).toHaveLength(0);
  });

  it('starts nothing in the first seconds, so the page load is never kept busy by it (#3396)', async () => {
    const { view, fetched, advance } = setup({ payloads: { '0,0': payload } });
    view.update();
    advance(2000); view.update();
    await flush();
    expect(fetched).toEqual([]);
  });

  it('waits while the world queue has nearby work, then goes one tile at a time with a gap', async () => {
    const { view, queue, fetched, advance } = setup({ payloads: { '0,0': payload } });
    queue.enqueue(() => {}, { priority: -50 }); // a nearby build waiting
    for (let i = 0; i < 8; i += 1) { advance(1000); view.update(); await flush(); }
    expect(fetched).toEqual([]);
    await queue.drain();
    for (let i = 0; i < 6; i += 1) { advance(1000); view.update(); await flush(); }
    expect(fetched.length).toBeGreaterThan(0);
    expect(fetched.length).toBeLessThanOrEqual(6); // at most one per second
  });

  it('queues its builds behind any nearby build', async () => {
    const { view, queue, root, settle } = setup({ loaded: new Set(['loaded']), payloads: { '0,0': payload } });
    await settle();
    expect(root.children).toHaveLength(1);
    const order = [];
    queue.enqueue(() => order.push('nearby'), { priority: -1 });
    queue.enqueue(() => order.push('far'), { priority: 1e6 - 1 });
    await queue.drain();
    expect(order).toEqual(['nearby', 'far']);
    expect(view.stats().products).toBe(1);
  });

  it('removes a product that leaves the plan and frees everything on dispose', async () => {
    const loaded = new Set();
    const { view, queue, root, advance, disposed, settle } = setup({ loaded, payloads: { '0,0': payload } });
    await settle();
    expect(root.children).toHaveLength(1);
    loaded.add('near'); loaded.add('loaded'); // the normal loader took over every landlet
    advance(1000); view.update(); await queue.drain();
    expect(root.children).toHaveLength(0);
    view.dispose();
    expect(disposed).toEqual(['tpl']);
  });

  // #3479: hand-over with the normal loader.
  const scaleOf = (mesh, index) => {
    const m = new THREE.Matrix4();
    mesh.getMatrixAt(index, m);
    return new THREE.Vector3().setFromMatrixScale(m).x;
  };

  it('hides a landlet\'s far instances in place the moment its real content has arrived, then rebuilds without it', async () => {
    const loaded = new Set();
    const { view, queue, root, advance, settle } = setup({ loaded, payloads: { '0,0': payload } });
    await settle();
    const mesh = root.children[0].children[0];
    expect(mesh.count).toBe(3);
    const hiddenIndexBefore = [0, 1, 2].filter((i) => scaleOf(mesh, i) === 0);
    expect(hiddenIndexBefore).toEqual([]);
    loaded.add('loaded'); // its arrival run has settled
    advance(1000); view.update(); // no await, no queue: same frame
    expect([0, 1, 2].filter((i) => scaleOf(mesh, i) === 0)).toHaveLength(1);
    expect(root.children[0].children[0]).toBe(mesh); // still the same mesh, nothing popped
    await queue.drain();
    expect(root.children[0].children[0].count).toBe(2); // rebuilt without it
  });

  it('draws a landlet\'s far models again, ahead of other far work, as soon as the real one unloads', async () => {
    const loaded = new Set(['loaded']);
    const { view, queue, root, advance, settle } = setup({ loaded, payloads: { '0,0': payload } });
    await settle();
    expect(root.children[0].children[0].count).toBe(2);
    loaded.delete('loaded'); // unloaded
    advance(10); view.update(); // well inside the usual replan gap
    const order = [];
    queue.enqueue(() => order.push('nearby'), { priority: -1 });
    queue.enqueue(() => order.push('far-late'), { priority: 1e6 - 1 });
    queue.enqueue(() => order.push('far-urgent'), { priority: -1e6 });
    await queue.drain();
    expect(root.children[0].children[0].count).toBe(3);
    expect(order[0]).toBe('far-urgent');
  });

  it('rebuilds when a landlet that was hidden in place unloads before the rebuild ran', async () => {
    const loaded = new Set();
    const { view, queue, root, advance, settle } = setup({ loaded, payloads: { '0,0': payload } });
    await settle();
    loaded.add('loaded');
    advance(1000); view.update();
    loaded.delete('loaded'); // unloads again before the queue ever rebuilt
    advance(1000); view.update();
    await queue.drain();
    const mesh = root.children[0].children[0];
    expect(mesh.count).toBe(3);
    expect([0, 1, 2].filter((i) => scaleOf(mesh, i) === 0)).toEqual([]);
  });

  // #3479: far models resolve in rather than pop.
  describe('dissolving in', () => {
    function recorder() {
      const made = [];
      const createDissolve = (object) => {
        const record = { object, levels: [], restored: false };
        made.push(record);
        return { setLevel: (l) => record.levels.push(l), restore: () => { record.restored = true; } };
      };
      return { made, createDissolve };
    }

    it('starts a product at nothing and brings it to full over FAR_FADE_MS, then gives back the real materials', async () => {
      const { made, createDissolve } = recorder();
      const { view, advance, settle } = setup({ loaded: new Set(['loaded']), payloads: { '0,0': payload }, reducedMotion: false, createDissolve });
      await settle();
      expect(made).toHaveLength(1);
      expect(made[0].levels).toEqual([0]);
      advance(FAR_FADE_MS / 2); view.tick();
      expect(made[0].levels.at(-1)).toBeCloseTo(0.5, 1);
      expect(made[0].restored).toBe(false);
      advance(FAR_FADE_MS); view.tick();
      expect(made[0].restored).toBe(true);
      const calls = made[0].levels.length;
      view.tick(); // nothing left to drive
      expect(made[0].levels).toHaveLength(calls);
    });

    it('keeps what a rebuild replaces drawn underneath until the new meshes are fully in, so there is never a gap', async () => {
      const loaded = new Set(['loaded']);
      const { made, createDissolve } = recorder();
      const { view, root, queue, advance, settle } = setup({ loaded, payloads: { '0,0': payload }, reducedMotion: false, createDissolve });
      await settle();
      advance(FAR_FADE_MS * 2); view.tick(); // the first build is done fading
      expect(root.children).toHaveLength(1);
      loaded.delete('loaded'); // its far models are wanted again: a rebuild
      advance(1000); view.update(); await queue.drain();
      expect(root.children).toHaveLength(2); // old and new both in the scene
      expect(made.at(-1).restored).toBe(false);
      advance(FAR_FADE_MS * 2); view.tick();
      expect(root.children).toHaveLength(1);
      await queue.drain();
      expect(made.at(-1).restored).toBe(true);
    });

    it('completes a fade that a newer build interrupts, and hides a landlet in the meshes still underneath', async () => {
      const loaded = new Set(['loaded']);
      const { made, createDissolve } = recorder();
      const { view, root, queue, advance, settle } = setup({ loaded, payloads: { '0,0': payload }, reducedMotion: false, createDissolve });
      await settle();
      advance(FAR_FADE_MS * 2); view.tick();
      loaded.delete('loaded');
      advance(1000); view.update(); await queue.drain(); // second build, fading, first underneath
      loaded.add('near'); // a landlet's real content arrives while that fade runs
      advance(10); view.update();
      const scales = root.children.flatMap((child) => child.children).map((mesh) => {
        const out = [];
        for (let i = 0; i < mesh.count; i += 1) out.push(scaleOf(mesh, i));
        return out.filter((v) => v === 0).length;
      });
      expect(scales.every((n) => n >= 1)).toBe(true); // hidden in the new meshes and in the ones underneath
      advance(1000); view.update(); await queue.drain(); // third build while the second was still fading
      expect(made.filter((m) => m.restored).length).toBeGreaterThanOrEqual(2);
      expect(root.children.length).toBeLessThanOrEqual(2);
    });

    it('with the real dissolve, the meshes carry a patched clone while fading and the shared material afterwards', async () => {
      const { view, root, advance, settle } = setup({ loaded: new Set(['loaded']), payloads: { '0,0': payload }, reducedMotion: false });
      await settle();
      const mesh = root.children[0].children[0];
      const during = mesh.material;
      expect(during.type).toBe('MeshBasicMaterial');
      advance(FAR_FADE_MS * 2); view.tick();
      expect(mesh.material).not.toBe(during); // the clone is gone, the product's own material is back
    });

    it('skips the dissolve entirely when the person prefers reduced motion', async () => {
      const { made, createDissolve } = recorder();
      const { settle } = setup({ loaded: new Set(['loaded']), payloads: { '0,0': payload }, reducedMotion: true, createDissolve });
      await settle();
      expect(made).toHaveLength(0);
    });

    it('releases the dissolve on dispose, mid-fade', async () => {
      const { made, createDissolve } = recorder();
      const { view, settle } = setup({ loaded: new Set(['loaded']), payloads: { '0,0': payload }, reducedMotion: false, createDissolve });
      await settle();
      expect(made[0].restored).toBe(false);
      view.dispose();
      expect(made[0].restored).toBe(true);
    });
  });
});

// #5678: a person who has just arrived at a large lándlet saw an empty field for as long as its real content took to build,
// because the far view waits four seconds and then for the world's work queue to be quiet, and that build is what keeps it busy.
describe('createFarView puts an arriving lándlet up first (#5678)', () => {
  const busy = (queue) => { for (let i = 0; i < 50; i += 1) queue.enqueue(() => {}, { priority: 0 }); }; // the nearby build, never drained here

  it('with nothing arriving it still waits for the start and for quiet', async () => {
    const { view, queue, fetched, advance } = setup({ payloads: { '0,0': payload } });
    busy(queue);
    for (let i = 0; i < 10; i += 1) { advance(1000); view.update(); await flush(); }
    expect(fetched).toEqual([]);
  });

  it('reads the tiles round the camera at once, loads what the lándlet needs, and builds it without waiting for the work queue', async () => {
    const { view, queue, root, batches, advance } = setup({ arriving: new Set(['near']), payloads: { '0,0': payload }, batch: true });
    // The nearby loader's unit is waiting on a model download: the queue runs one unit at a time and waits for it, so nothing
    // queued behind it runs, whatever its priority. (Measured live: the far build sat there for nine seconds.)
    let nearbyRan = 0;
    for (let i = 0; i < 3; i += 1) queue.enqueue(() => { nearbyRan += 1; }, { priority: -500 });
    view.update(); // the very first frame: no four-second wait, no quiet
    await flush(); await flush();
    expect(batches).toHaveLength(1); // one request...
    expect([...batches[0]].sort()).toEqual(['-1,-1', '-1,0', '0,-1', '0,0']); // ...for the tiles within reach of the camera, and no others
    advance(100); view.update(); await flush(); await flush(); // the tile is in: its product's far model is asked for
    advance(600); view.update(); await flush(); // the plan (half a second apart) has the build ready
    const before = root.children.length;
    advance(16); view.update(); // the next frame builds it, with the queue never having run
    expect(nearbyRan).toBe(0);
    expect(queue.pending()).toBe(3);
    expect(root.children.length).toBeGreaterThan(before);
    expect(view.stats().plan.instances).toBeGreaterThan(0);
    expect(view.stats().products).toBe(1);
  });

  it('tiles further out, and products the arriving lándlet does not use, keep the patient pace', async () => {
    const other = { templates: ['far-tpl'], landlets: [{ id: 'elsewhere', cx: 300, cy: 0, items: [[0, 0, 0, 1, 0, 0, 0, 1]] }] };
    const asked = [];
    const { view, queue, batches, advance } = setup({
      arriving: new Set(['near']), payloads: { '0,0': payload, '1,0': other }, batch: true,
      loadSourceOverride: (id) => { asked.push(id); },
    });
    busy(queue);
    for (let i = 0; i < 6; i += 1) { advance(300); view.update(); await flush(); await flush(); }
    expect(batches.flat()).not.toContain('1,0'); // 512 m away: not within reach of an arriving lándlet
    expect(asked).toEqual(['tpl']);
  });
});

// #5678: with the far view holding an arriving lándlet until everything on it had arrived, bricks that were already drawn
// stayed covered by their simpler far copies until the slowest product on the lot was in (measured live: real bricks on screen
// at 15 s before, 24 to 33 s after). The hand-over is product by product.
describe('createFarView hands an arriving lándlet over product by product (#5678)', () => {
  const twoProducts = { templates: ['brick', 'avatar'], landlets: [
    { id: 'near', cx: 300, cy: 0, items: [[0, 0, 0, 1, 0, 0, 0, 1], [0, 5, 0, 1, 0, 0, 0, 1], [1, -5, 0, 1, 0, 0, 0, 1]] },
  ] };
  const hiddenCount = (root) => {
    let hidden = 0;
    const m = new THREE.Matrix4();
    root.traverse((node) => {
      if (!node.isInstancedMesh) return;
      for (let i = 0; i < node.count; i += 1) { node.getMatrixAt(i, m); if (m.elements[0] === 0 && m.elements[5] === 0) hidden += 1; }
    });
    return hidden;
  };

  it('hides a product\'s far copies the frame its real items are on screen, and plans only what is still to come', async () => {
    const still = new Set(['brick', 'avatar']);
    const { view, root, advance } = setup({ arriving: new Set(['near']), arrivingTemplatesOf: () => still, payloads: { '0,0': twoProducts }, batch: true });
    view.update(); await flush(); await flush();
    for (let i = 0; i < 6; i += 1) { advance(300); view.update(); await flush(); await flush(); }
    expect(view.stats().products).toBe(2);
    expect(view.stats().plan.instances).toBe(3);
    expect(hiddenCount(root)).toBe(0);
    still.delete('brick'); // the real bricks have resolved out of their fog
    advance(16); view.update();
    expect(hiddenCount(root)).toBe(2); // both brick copies gone this frame; the avatar's copy still stands
    for (let i = 0; i < 4; i += 1) { advance(300); view.update(); await flush(); }
    expect(view.stats().plan.instances).toBe(1);
  });

  it('draws the whole lándlet while it does not yet know what is to come', async () => {
    const { view, advance } = setup({ arriving: new Set(['near']), arrivingTemplatesOf: () => null, payloads: { '0,0': twoProducts }, batch: true });
    view.update(); await flush(); await flush();
    for (let i = 0; i < 6; i += 1) { advance(300); view.update(); await flush(); await flush(); }
    expect(view.stats().plan.instances).toBe(3);
  });
});
