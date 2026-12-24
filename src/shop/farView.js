// #3478 (2/4 of #3418, part of #3412, owner decision "Everything built is
// always shown as itself"): draws every landlet in view that the normal loader
// has not loaded, from its products' far models, out to the horizon. The
// planner (farViewPlan.js) decides what; farViewDraw.js builds the instanced
// meshes; this module reads the tiles, loads each product's model once, and
// feeds the builds through the frame-budgeted queue (#3396) so moving, looking
// and drawing never wait on it. Every dependency is passed in, so it runs in
// the plain unit-test pool.
//
// Hand-over with the normal loader (#3479, 3/4 of #3418): `loadedLandletIds`
// means "landlets whose real content is fully drawn" (not merely "started
// loading"), so a landlet keeps its far models until the loaded one has arrived
// out of its fog (arrivalRun.js, #3407): no frame with neither. The moment a
// landlet joins that set its far instances are hidden in place (a zero-scale
// matrix, a cheap in-memory write, same frame), so there is no frame with both
// either; the meshes are rebuilt without it later, behind nearby work. When a
// landlet leaves the set (unload) the next plan is made at once and its builds
// jump the queue, so the far version replaces the real one with the shortest
// gap the frame budget allows.
import * as THREE from 'three';
import { farViewTilesInRange, farViewTileKey, decodeFarPlacementsPayload, planFarView, FAR_VIEW_RANGE_M, FAR_VIEW_TILE_M } from './farViewPlan.js';
import { buildFarMeshes, triangleCount, farItemsSignature } from './farViewDraw.js';
import { createArrivalDissolve } from './arrivalEffect.js';

const REPLAN_MIN_INTERVAL_MS = 500;
const REPLAN_MAX_INTERVAL_MS = 3000;
const REPLAN_MOVE_M = 25;
const TILE_RETRY_MS = 30000;
// #4310: a product's far model that failed to load (a network blip) is asked for again after this long, like a tile.
// Only a product that legitimately has no far source (the loader answered nothing) stays 'none' for the session.
const SOURCE_RETRY_MS = 30000;
// #4147: a tile is not read once for the whole session. While it is in range it is read again after this long, so a
// lándlet emptied or returned to the greenbelt while a Shop is open is gone from the far view within a couple of minutes
// without a reload (the owner's report: far models drawn where a table could be walked through). It is one small request
// per tile, which the server edge-caches for 60 s, and what changed is replaced through the same plan and build
// path as any other change (no flash: unchanged products keep their meshes).
export const TILE_REFRESH_MS = 120000;
// #5670: the rows the server reads for a heavy tile are the larger cost of standing still (a heavily built lándlet's tile reads thousands
// of rows, and the same tile is read again every refresh). A tile whose last read came back identical to the one before is read again
// less often, one more refresh interval each time it stays the same, up to this many intervals in all; a tile that changed starts again
// at one interval. Walking brings fresh tiles on arrival, so only a person standing still sees the longer wait, for tiles that were not
// changing. The way back is one constant: set it to 1 for the old fixed refresh.
export const TILE_REFRESH_MAX_INTERVALS = 3;
// #3396 ("moving, looking and drawing never wait on loading"): the far view is
// the last thing the world does. It starts only after START_DELAY_MS since the
// first call and once the world's work queue has been quiet for QUIET_MS, then
// reads one tile and loads one product at a time, with a gap between, so the
// page's own loading (and a network that goes idle) is never kept busy by it,
// and its builds sit behind every nearby build in the queue.
const START_DELAY_MS = 4000;
const QUIET_MS = 1500;
const TILE_FETCH_GAP_MS = 1000;
const SOURCE_LOAD_GAP_MS = 500;
const MAX_TILE_FETCHES_IN_FLIGHT = 1;
// #5670: tiles read together in one request, when the page gives fetchTiles (the server answers at most this many).
export const MAX_TILES_PER_READ = 16;
const MAX_SOURCE_LOADS_IN_FLIGHT = 1;
// #5678: a lándlet the normal loader is still building (a person has just arrived at it) is not left as an empty field for
// the length of that build: its far models go up first. For such a lándlet the far view does not wait for the world to be
// quiet (the build it would be waiting for is the very thing being covered for): the tiles within this distance of the camera
// are read at once, the far models its products need are loaded a few at a time with no gap, and their builds run ahead of
// the nearby ones (an instanced mesh per product, a few milliseconds). Everything further out keeps the patient pace above.
const ARRIVING_TILE_REACH_M = 240; // the widest the normal loader ever reaches (SHOP_MAX_LOAD_RADIUS_M)
const ARRIVING_SOURCE_LOADS_IN_FLIGHT = 4;
const FAR_BUILD_PRIORITY = 1e6; // minus apparent size: after any nearby build, whose priority is minus its size
const URGENT_PRIORITY = -1e6; // #3479: an unloaded landlet's far models, ahead of everything
const DISPOSE_PRIORITY = 1e9;
const HIDDEN_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
// #3479 ("Things arrive in the world through fog; nothing pops in", applied to
// the far models): a product's freshly built meshes dissolve in over this long
// (the arrival dither of arrivalEffect.js, one uniform for the whole product)
// while the meshes they replace stay drawn underneath, so a landlet coming into
// range is never a pop and never a gap. Skipped under prefers-reduced-motion.
export const FAR_FADE_MS = 600;

function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function createFarView({
  queue, root, fetchTile, fetchTiles = null, loadSource, dimensionsFor, elevationFor, loadedLandletIds, getCamera, getView,
  arrivingLandletIds = () => new Set(), // #5678: lándlets the normal loader has begun and not finished
  arrivingTemplatesOf = () => null, // #5678: for one of those, the products still to come (a Set), or null while unknown
  now = () => performance.now(), rangeM = FAR_VIEW_RANGE_M, tileRefreshMs = TILE_REFRESH_MS,
  createDissolve = createArrivalDissolve, reducedMotion = prefersReducedMotion(),
}) {
  const group = {}; // queue group, so dispose() cancels what has not run
  const tiles = new Map(); // key -> { state, landlets, failedAt }
  const sources = new Map(); // templateId -> { state, source, triangles }
  const drawn = new Map(); // templateId -> { signature, object, meshes, items, fade }
  const fading = new Set(); // entries whose meshes are dissolving in
  const wanted = new Map(); // templateId -> signature the latest plan asks for
  let tilesInFlight = 0;
  let sourcesInFlight = 0;
  let dirty = true;
  let lastPlanAt = -Infinity;
  let lastPlanCamera = null;
  let lastLoadedKey = '';
  let lastStats = null;
  let disposed = false;
  let firstUpdateAt = null;
  let quietSince = null;
  let lastTileStartAt = -Infinity;
  let lastSourceStartAt = -Infinity;
  let ownPending = 0; // units this view has queued and not yet run
  let previousLoaded = new Set();
  let urgent = false; // a landlet just unloaded: replan now, build first
  const aheadBuilds = []; // #5678: builds for an arriving lándlet, run one per frame outside the queue (see scheduleBuild)
  let lastStill = new Map(); // #5678: per arriving lándlet, the products that were still to come at the last update

  // #5670: tiles that are due together are read in one request when the page can (fetchTiles answers an array of payloads
  // in the order asked, or throws for the whole group); a page that gives only fetchTile reads them one by one as before.
  // `entries` are { tile, record, refresh }: a refresh keeps its old answer in use until the new one arrives and, on a
  // failure, is retried after TILE_RETRY_MS like any other (#4147); a first read marks the tile failed.
  // How long a ready tile is kept before it is read again: one refresh interval, plus one for each time in a row it came back the same.
  const refreshIntervalOf = (record) => tileRefreshMs * (1 + (record.sameReads || 0));

  function readTiles(entries) {
    tilesInFlight += 1;
    for (const entry of entries) {
      if (entry.refresh) entry.record.refreshing = true;
    }
    const asked = entries.map((entry) => entry.tile);
    const answers = fetchTiles
      ? Promise.resolve().then(() => fetchTiles(asked)).then((payloads) => entries.map((_, i) => ({ payload: payloads?.[i] })))
        .catch(() => entries.map(() => ({ failed: true })))
      : Promise.all(entries.map((entry) => Promise.resolve().then(() => fetchTile(entry.tile.x, entry.tile.y)).then(
        (payload) => ({ payload }), () => ({ failed: true }))));
    answers.then((results) => {
      results.forEach((result, i) => {
        const { record, refresh } = entries[i];
        let landlets = null;
        if (!result.failed) {
          try { landlets = decodeFarPlacementsPayload(result.payload); } catch { /* an unreadable answer is a failed read */ }
        }
        if (landlets) {
          // Identical to the last read: wait one more interval next time; different (or a first read): start again at one.
          const signature = JSON.stringify(result.payload);
          record.sameReads = refresh && record.signature === signature ? Math.min(record.sameReads + 1, TILE_REFRESH_MAX_INTERVALS - 1) : 0;
          record.signature = signature;
          record.landlets = landlets;
          record.readAt = now();
          if (!refresh) record.state = 'ready';
        } else if (refresh) {
          record.readAt = now() - refreshIntervalOf(record) + TILE_RETRY_MS;
        } else {
          record.state = 'failed';
          record.failedAt = now();
        }
        if (refresh) record.refreshing = false;
      });
    }).finally(() => {
      tilesInFlight -= 1;
      dirty = true;
    });
  }

  function startTile(tile) {
    const key = farViewTileKey(tile);
    const record = { state: 'loading', landlets: [], failedAt: 0, readAt: 0, refreshing: false, signature: null, sameReads: 0 };
    tiles.set(key, record);
    return { tile, record, refresh: false };
  }

  function startSource(templateId) {
    const record = { state: 'loading', source: null, triangles: 0, failedAt: 0 };
    sources.set(templateId, record);
    sourcesInFlight += 1;
    Promise.resolve().then(() => loadSource(templateId)).then((source) => {
      if (disposed) { source?.dispose?.(); return; }
      if (source) {
        record.source = source;
        record.triangles = triangleCount(source.parts);
        record.state = 'ready';
      } else {
        record.state = 'none';
      }
    }).catch(() => {
      // #4310: a thrown load is a failure to try again later, not the answer 'there is no far model'.
      record.state = 'failed';
      record.failedAt = now();
    }).finally(() => {
      sourcesInFlight -= 1;
      dirty = true;
    });
  }

  function gatherLandlets() {
    const landlets = [];
    const templateIds = new Set();
    for (const record of tiles.values()) {
      if (record.state !== 'ready') continue;
      for (const landlet of record.landlets) {
        landlets.push(landlet);
        for (const item of landlet.items) templateIds.add(item.templateId);
      }
    }
    return { landlets, templateIds };
  }

  function scheduleBuild(templateId, items, signature, ahead = false) {
    wanted.set(templateId, signature);
    const source = sources.get(templateId).source;
    const priority = (urgent || ahead ? URGENT_PRIORITY : FAR_BUILD_PRIORITY) - Math.max(...items.map((item) => item.px));
    const build = () => {
      if (disposed || wanted.get(templateId) !== signature) return; // a newer plan replaced this one
      const dimensions = dimensionsFor(templateId);
      const meshes = buildFarMeshes(source.parts, items, elevationFor, dimensions);
      const object = new THREE.Group();
      for (const mesh of meshes) object.add(mesh);
      root.add(object);
      const previous = drawn.get(templateId);
      // A build arriving while the previous one is still fading in: that one is
      // complete now (it is what the new one replaces).
      if (previous?.fade) finishFade(previous);
      const entry = { signature, object, meshes, items, fade: null };
      drawn.set(templateId, entry);
      if (reducedMotion) {
        if (previous) retire(previous);
      } else {
        // #3479: dissolve in over FAR_FADE_MS; the replaced meshes stay drawn
        // underneath until it is done (same geometry, same places).
        const dissolve = createDissolve(object);
        dissolve.setLevel(0);
        entry.fade = { dissolve, startedAt: now(), previous: previous || null };
        fading.add(entry);
      }
    };
    // #5678: the far models of an arriving lándlet are not built through the world's work queue. The queue runs one unit at a
    // time and waits for it, and the nearby loader's units wait on model downloads: measured live on the fleet's lot, the far
    // models' sources were ready 1.7 s after arriving and their build then sat in the queue for nine more seconds, first
    // priority or not. An instanced mesh per product is a few milliseconds, so these are built here, one per frame (update()).
    if (ahead) { aheadBuilds.push(build); return; }
    ownPending += 1;
    queue.enqueue(() => { ownPending -= 1; build(); }, { group, priority });
  }

  // The fade is over (or cut short): the real materials come back, and the
  // meshes it covered are released.
  function finishFade(entry) {
    const fade = entry.fade;
    if (!fade) return;
    entry.fade = null;
    fading.delete(entry);
    fade.dissolve.restore();
    if (fade.previous) retire(fade.previous);
  }

  // Called once per frame (cheap: only what is still fading in).
  function tick() {
    if (disposed || fading.size === 0) return;
    const t = now();
    for (const entry of [...fading]) {
      const level = (t - entry.fade.startedAt) / FAR_FADE_MS;
      if (level >= 1) finishFade(entry);
      else entry.fade.dissolve.setLevel(level);
    }
  }

  // Every entry whose meshes are in the scene, including the ones a fade is
  // still keeping underneath a newer build.
  function* drawnEntries() {
    for (const entry of drawn.values()) {
      yield entry;
      if (entry.fade?.previous) yield entry.fade.previous;
    }
  }

  // Meshes leave the scene now; their instance buffers are released later,
  // a few at a time, behind anything still being built. Geometry and the
  // model's materials belong to the product's source and stay until dispose().
  function retire(entry) {
    root.remove(entry.object);
    ownPending += 1;
    queue.enqueue(() => { ownPending -= 1; for (const mesh of entry.meshes) mesh.dispose(); }, { priority: DISPOSE_PRIORITY });
  }

  // #3479: hides, in place, every drawn instance that belongs to one of
  // `landletIds` (the real landlet has just finished arriving over it).
  function hideLandlets(landletIds) {
    for (const entry of drawnEntries()) {
      let touched = false;
      entry.items.forEach((item, index) => {
        if (!landletIds.has(item.landletId)) return;
        for (const mesh of entry.meshes) mesh.setMatrixAt(index, HIDDEN_MATRIX);
        touched = true;
      });
      if (touched) {
        entry.hidden = true; // drawn with holes: a plan that wants the same list again must rebuild
        for (const mesh of entry.meshes) mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  // #5678: an arriving lándlet's far copies of one product, hidden in place the frame that product's real items are on
  // screen (the same cheap write as hideLandlets), so the simpler copy never covers the real thing while slower products
  // on the same lándlet are still coming.
  function hideTemplatesOf(landletId, templateIds) {
    for (const [templateId, current] of drawn) {
      if (!templateIds.has(templateId)) continue;
      for (const entry of [current, current.fade?.previous]) {
        if (!entry) continue;
        let touched = false;
        entry.items.forEach((item, index) => {
          if (item.landletId !== landletId) return;
          for (const mesh of entry.meshes) mesh.setMatrixAt(index, HIDDEN_MATRIX);
          touched = true;
        });
        if (touched) {
          entry.hidden = true;
          for (const mesh of entry.meshes) mesh.instanceMatrix.needsUpdate = true;
        }
      }
    }
  }

  function scheduleRemoval(templateId) {
    wanted.set(templateId, null);
    ownPending += 1;
    queue.enqueue(() => {
      ownPending -= 1;
      if (wanted.get(templateId) !== null) return;
      const entry = drawn.get(templateId);
      if (!entry) return;
      drawn.delete(templateId);
      finishFade(entry);
      retire(entry);
    }, { group, priority: DISPOSE_PRIORITY - 1 });
  }

  function update() {
    if (disposed) return;
    aheadBuilds.shift()?.(); // #5678: one a frame
    const camera = getCamera();
    const t = now();
    if (firstUpdateAt === null) firstUpdateAt = t;
    // Quiet = nothing but this view's own work waiting in the world queue.
    if (queue.pending() > ownPending) quietSince = null;
    else if (quietSince === null) quietSince = t;
    const mayStart = t - firstUpdateAt >= START_DELAY_MS && quietSince !== null && t - quietSince >= QUIET_MS;
    // Tiles: read one when it comes into range, retry a failed one after a
    // while, forget one that has left range by more than a tile.
    const inRange = farViewTilesInRange(camera.x, camera.y, rangeM);
    const keep = new Set();
    const due = [];
    for (const tile of inRange) {
      const key = farViewTileKey(tile);
      keep.add(key);
      const record = tiles.get(key);
      if (!record) due.push({ tile, record: null, refresh: false });
      else if (record.state === 'failed' && t - record.failedAt > TILE_RETRY_MS) due.push({ tile, record, refresh: false, retry: true });
      else if (record.state === 'ready' && !record.refreshing && t - record.readAt > refreshIntervalOf(record)) due.push({ tile, record, refresh: true });
    }
    // #5678: while a lándlet is arriving, the never-read tiles around the camera do not wait for the start or for quiet.
    const arriving = arrivingLandletIds();
    const nearUnread = arriving.size === 0 ? [] : due.filter(({ tile, record }) => !record && tile.distance <= ARRIVING_TILE_REACH_M);
    // One read at a time, a gap between reads; with fetchTiles a read carries up to MAX_TILES_PER_READ tiles.
    if (nearUnread.length > 0 && tilesInFlight < MAX_TILE_FETCHES_IN_FLIGHT) {
      lastTileStartAt = t;
      readTiles(nearUnread.slice(0, fetchTiles ? MAX_TILES_PER_READ : 1).map((item) => startTile(item.tile)));
    } else if (due.length > 0 && mayStart && tilesInFlight < MAX_TILE_FETCHES_IN_FLIGHT && t - lastTileStartAt >= TILE_FETCH_GAP_MS) {
      lastTileStartAt = t;
      const batch = due.slice(0, fetchTiles ? MAX_TILES_PER_READ : 1).map((item) => (item.record && !item.retry ? item : startTile(item.tile)));
      readTiles(batch);
    }
    for (const [key, record] of tiles) {
      if (keep.has(key) || record.state === 'loading') continue;
      const [tx, ty] = key.split(',').map(Number);
      const nearestX = Math.min(Math.max(camera.x, tx * FAR_VIEW_TILE_M), (tx + 1) * FAR_VIEW_TILE_M);
      const nearestY = Math.min(Math.max(camera.y, ty * FAR_VIEW_TILE_M), (ty + 1) * FAR_VIEW_TILE_M);
      if (Math.hypot(nearestX - camera.x, nearestY - camera.y) > rangeM + FAR_VIEW_TILE_M) { tiles.delete(key); dirty = true; }
    }

    const gathered = gatherLandlets();
    const { templateIds } = gathered;
    // #5678: of an arriving lándlet, only the products whose real items are not on screen yet are drawn from far models.
    // One that has just been shown has its far copies hidden this frame, and the next plan leaves it out.
    const stillByLandlet = new Map();
    for (const id of arriving) {
      const still = arrivingTemplatesOf(id);
      if (!still) continue;
      stillByLandlet.set(id, still);
      const before = lastStill.get(id);
      if (before) {
        const shown = new Set([...before].filter((templateId) => !still.has(templateId)));
        if (shown.size > 0) { hideTemplatesOf(id, shown); dirty = true; }
      }
    }
    lastStill = new Map([...stillByLandlet].map(([id, still]) => [id, new Set(still)]));
    const landlets = stillByLandlet.size === 0 ? gathered.landlets : gathered.landlets.map((landlet) => {
      const still = stillByLandlet.get(landlet.id);
      return still ? { ...landlet, items: landlet.items.filter((item) => still.has(item.templateId)) } : landlet;
    });
    // #5678: the far models an arriving lándlet needs, loaded first and without the wait.
    const arrivingTemplateIds = new Set();
    if (arriving.size > 0) {
      for (const landlet of landlets) {
        if (!arriving.has(landlet.id)) continue;
        for (const item of landlet.items) arrivingTemplateIds.add(item.templateId);
      }
    }
    for (const templateId of [...arrivingTemplateIds, ...templateIds]) {
      const sourceRecord = sources.get(templateId);
      const wantsLoad = !sourceRecord || (sourceRecord.state === 'failed' && t - sourceRecord.failedAt > SOURCE_RETRY_MS);
      if (!wantsLoad) continue;
      if (arrivingTemplateIds.has(templateId)) {
        if (sourcesInFlight < ARRIVING_SOURCE_LOADS_IN_FLIGHT) { lastSourceStartAt = t; startSource(templateId); }
      } else if (mayStart && sourcesInFlight < MAX_SOURCE_LOADS_IN_FLIGHT && t - lastSourceStartAt >= SOURCE_LOAD_GAP_MS) {
        lastSourceStartAt = t;
        startSource(templateId);
      }
    }

    const loaded = loadedLandletIds();
    const loadedKey = [...loaded].sort().join('|');
    if (loadedKey !== lastLoadedKey) {
      const joined = new Set([...loaded].filter((id) => !previousLoaded.has(id)));
      if (joined.size > 0) hideLandlets(joined);
      if ([...previousLoaded].some((id) => !loaded.has(id))) urgent = true;
      previousLoaded = new Set(loaded);
    }
    const moved = lastPlanCamera
      ? Math.hypot(camera.x - lastPlanCamera.x, camera.y - lastPlanCamera.y, camera.z - lastPlanCamera.z) > REPLAN_MOVE_M
      : true;
    const changed = dirty || loadedKey !== lastLoadedKey;
    const since = t - lastPlanAt;
    if (since < REPLAN_MIN_INTERVAL_MS && !urgent) return;
    if (!changed && !moved && since < REPLAN_MAX_INTERVAL_MS) return;
    dirty = false;
    lastPlanAt = t;
    lastPlanCamera = { x: camera.x, y: camera.y, z: camera.z };
    lastLoadedKey = loadedKey;

    const view = getView();
    const models = {
      has: (id) => sources.get(id)?.state === 'ready',
      triangles: (id) => sources.get(id).triangles,
      radiusM: (id, scale) => {
        const d = dimensionsFor(id);
        return d ? 0.5 * Math.hypot(d.width, d.depth, d.height) * scale : 0;
      },
    };
    const plan = planFarView({ landlets, loadedIds: loaded, camera, view, models });
    lastStats = plan.stats;
    // Largest on screen first: the queue runs lower priority first.
    for (const [templateId, items] of plan.byTemplate) {
      const signature = farItemsSignature(items);
      const current = drawn.get(templateId);
      if (current?.signature === signature && !current.hidden && wanted.get(templateId) === signature) continue;
      if (wanted.get(templateId) === signature && current?.signature !== signature) continue; // already queued
      scheduleBuild(templateId, items, signature, arriving.size > 0 && items.some((item) => arriving.has(item.landletId)));
    }
    urgent = false;
    for (const templateId of drawn.keys()) {
      if (!plan.byTemplate.has(templateId) && wanted.get(templateId) !== null) scheduleRemoval(templateId);
    }
  }

  function dispose() {
    disposed = true;
    queue.dropGroup(group);
    for (const entry of [...drawnEntries()]) {
      entry.fade?.dissolve.restore();
      root.remove(entry.object);
      for (const mesh of entry.meshes) mesh.dispose();
    }
    drawn.clear();
    fading.clear();
    for (const record of sources.values()) record.source?.dispose?.();
    sources.clear();
    tiles.clear();
  }

  return {
    update,
    tick,
    dispose,
    stats: () => ({
      tiles: tiles.size, products: drawn.size, plan: lastStats,
      drawCalls: [...drawn.values()].reduce((n, entry) => n + entry.meshes.length, 0),
    }),
  };
}
