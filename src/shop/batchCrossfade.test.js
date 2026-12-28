// #4062: a batch's change of version dissolves instead of swapping in one frame.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildInstancedBatch } from './instancedBatches.js';
import { initBatchTiers, addBatchTier, batchTierCounts, BATCH_TIER_FULL, BATCH_TIER_MID, BATCH_TIER_FAR } from './batchTiers.js';
import { createBatchCrossfades, BATCH_CROSSFADE_MS, BATCH_CROSSFADE_MAX_WAIT_MS, BATCH_CROSSFADE_MAX_STARTS_PER_FRAME, BATCH_CROSSFADE_MIN_WAIT_FRAMES, BATCH_WAITING } from './batchCrossfade.js';

function handleAt(i) {
  const handle = new THREE.Object3D();
  handle.position.set(i * 2, (i % 7) * 3, 1 + (i % 3));
  handle.rotation.z = i * 0.1;
  handle.userData.id = `h${i}`;
  handle.updateMatrix();
  return handle;
}

const part = (matrix = new THREE.Matrix4(), size = 1, segments = 1) => ({
  geometry: new THREE.BoxGeometry(size, size, size, segments, segments, segments), material: new THREE.MeshStandardMaterial(), matrix,
});

// A batch of `count` placements with its three sets, under a root that is in a scene.
function makeBatch(count) {
  const handles = Array.from({ length: count }, (_, i) => handleAt(i));
  const fullParts = [part(new THREE.Matrix4().makeTranslation(0, 0, 0.5), 1, 4)];
  const batch = buildInstancedBatch(fullParts, handles);
  batch.root = new THREE.Group();
  new THREE.Group().add(batch.root);
  for (const mesh of batch.meshes) batch.root.add(mesh);
  initBatchTiers(batch, fullParts);
  addBatchTier(batch, BATCH_TIER_MID, [part(new THREE.Matrix4().makeTranslation(0, 0, 0.25), 1, 2)]);
  addBatchTier(batch, BATCH_TIER_FAR, [part()]);
  return { batch, handles };
}

function fakeDissolve() {
  const dissolve = { level: null, restored: false, setLevel(l) { dissolve.level = l; }, restore() { dissolve.restored = true; } };
  return dissolve;
}

function makeFades(overrides = {}) {
  const state = { now: 1000, dissolves: [], reducedReads: 0 };
  const fades = createBatchCrossfades({
    createDissolve: () => { const d = fakeDissolve(); state.dissolves.push(d); return d; },
    clock: () => state.now,
    reducedMotion: () => { state.reducedReads++; return false; },
    ...overrides,
  });
  return { fades, state };
}

const m = new THREE.Matrix4();
const expected = new THREE.Matrix4();

// The matrix of `handle` drawn by slot `slot` of `tier`'s first mesh.
function drawnScale(tier, slot) {
  tier.meshes[0].getMatrixAt(slot, m);
  return new THREE.Vector3().setFromMatrixScale(m).x;
}

function expectRealMatrix(batch, handle) {
  const tier = batch.tiers[handle.userData.batchTier];
  tier.meshes.forEach((mesh, index) => {
    mesh.getMatrixAt(handle.userData.batchSlot, m);
    handle.updateMatrix();
    expected.multiplyMatrices(handle.matrix, tier.parts[index].matrix);
    for (let k = 0; k < 16; k++) expect(m.elements[k]).toBeCloseTo(expected.elements[k], 5);
  });
}

describe('a batched placement changes version through a dissolve (#4062)', () => {
  it('moves the books at once but draws the old version until the new one has dissolved in', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades();
    const before = batch.root.children.length;
    expect(fades.move(batch, handles[1], BATCH_TIER_MID)).toBe(BATCH_TIER_MID);

    // The books: the placement is in the mid set, the counts add up, a tap resolves to it.
    expect(handles[1].userData.batchTier).toBe(BATCH_TIER_MID);
    expect(batchTierCounts(batch)).toEqual({ full: 3, mid: 1, far: 0 });
    expect(fades.inFlightCount).toBe(1);

    // The mid set's own slot draws nothing while the fade runs.
    expect(drawnScale(batch.tiers.mid, handles[1].userData.batchSlot)).toBe(0);
    // Two transient meshes (outgoing, incoming) are in the batch's root, each with one placement.
    const transient = batch.root.children.slice(before);
    const meshes = [];
    for (const child of transient) child.isInstancedMesh ? meshes.push(child) : child.children.forEach((c) => meshes.push(c));
    expect(meshes).toHaveLength(2);
    expect(meshes.every((mesh) => mesh.count === 1)).toBe(true);
    expect(meshes.every((mesh) => mesh.userData.instanceHandles[0] === handles[1])).toBe(true);
    // A tap can hit them: the batch lists them, and instance n is members[n].
    expect([...batch.fadeMeshes]).toHaveLength(2);
    expect(meshes.every((mesh) => batch.fadeMeshes.has(mesh))).toBe(true);
    const dissolve = state.dissolves[0];
    expect(dissolve.level).toBe(0);

    state.now += BATCH_CROSSFADE_MS / 2;
    fades.update();
    expect(dissolve.level).toBeCloseTo(0.5, 5);
    expect(drawnScale(batch.tiers.mid, handles[1].userData.batchSlot)).toBe(0);

    state.now += BATCH_CROSSFADE_MS;
    fades.update();
    expect(fades.inFlightCount).toBe(0);
    expect(dissolve.restored).toBe(true);
    expectRealMatrix(batch, handles[1]);
    expect(handles[1].userData.batchFade).toBeUndefined();
    expect(batch.root.children.length).toBe(before); // transient meshes and their group are gone
    expect(batch.fadeMeshes.size).toBe(0);
  });

  it('is never drawn behind where it started when a frame\'s time is a little before the fade\'s start (#5904)', () => {
    // A fade begun outside a frame is dated by the real clock; the next frame's own time can be just before it.
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades();
    fades.move(batch, handles[1], BATCH_TIER_MID);
    state.now -= 12;
    fades.update();
    expect(state.dissolves[0].level).toBe(0);
    expect(fades.inFlightCount).toBe(1);
    state.now += 12 + BATCH_CROSSFADE_MS / 2;
    fades.update();
    expect(state.dissolves[0].level).toBeCloseTo(0.5, 5);
  });

  it('rebuilds the set\'s bounds when the fade ends, so it is neither culled nor missed by a tap on stale ones', () => {
    const { batch, handles } = makeBatch(3);
    const { fades, state } = makeFades();
    fades.move(batch, handles[1], BATCH_TIER_MID);
    const mid = batch.tiers.mid.meshes[0];
    mid.computeBoundingSphere(); // a render or raycast mid-fade measures the hidden slot
    expect(mid.boundingSphere).not.toBeNull();
    state.now += BATCH_CROSSFADE_MS + 1;
    fades.update();
    expect(mid.boundingSphere).toBeNull();
    mid.computeBoundingSphere();
    const center = new THREE.Vector3(...[0, 0, 0]);
    handles[1].updateMatrix();
    center.setFromMatrixPosition(handles[1].matrix);
    expect(mid.boundingSphere.center.distanceTo(center)).toBeLessThan(2); // around the placement, not the origin
  });

  it('keeps the outgoing version at the old matrix and the incoming at the new one', () => {
    const { batch, handles } = makeBatch(3);
    const { fades } = makeFades();
    const fromMatrix = new THREE.Matrix4();
    batch.tiers.full.meshes[0].getMatrixAt(handles[2].userData.batchSlot, fromMatrix);
    fades.move(batch, handles[2], BATCH_TIER_FAR);
    const outgoing = batch.root.children.find((c) => c.isInstancedMesh && !batch.meshes.includes(c) && !batch.tiers.mid.meshes.includes(c) && !batch.tiers.far.meshes.includes(c));
    outgoing.getMatrixAt(0, m);
    for (let k = 0; k < 16; k++) expect(m.elements[k]).toBeCloseTo(fromMatrix.elements[k], 5);
    expect(outgoing.geometry).toBe(batch.tiers.full.meshes[0].geometry); // nothing cloned for it
  });

  it('lets placements that change together share one cohort, and later ones start another', () => {
    const { batch, handles } = makeBatch(6);
    const { fades, state } = makeFades();
    fades.move(batch, handles[0], BATCH_TIER_MID);
    fades.move(batch, handles[1], BATCH_TIER_MID);
    state.now += 10;
    fades.move(batch, handles[2], BATCH_TIER_MID);
    expect(fades.inFlightCount).toBe(1);
    expect(state.dissolves).toHaveLength(1);
    state.now += BATCH_CROSSFADE_MS * 0.5; // part-way through: a late one must not appear half dissolved
    fades.update();
    fades.move(batch, handles[3], BATCH_TIER_MID);
    expect(fades.inFlightCount).toBe(2);
    expect(state.dissolves).toHaveLength(2);
    expect(state.dissolves[1].level).toBe(0);
  });

  it('swaps instantly past the number of cohorts at once', () => {
    const { batch, handles } = makeBatch(8);
    const { fades, state } = makeFades({ maxCohorts: 1 });
    fades.move(batch, handles[0], BATCH_TIER_MID);
    state.now += BATCH_CROSSFADE_MS * 0.5;
    fades.move(batch, handles[1], BATCH_TIER_MID); // would need a second cohort
    expect(fades.inFlightCount).toBe(1);
    expect(handles[1].userData.batchTier).toBe(BATCH_TIER_MID);
    expect(handles[1].userData.batchFade).toBeUndefined();
    expectRealMatrix(batch, handles[1]); // drawn at once, as before
  });

  it('swaps instantly past the triangle ceiling', () => {
    const { batch, handles } = makeBatch(10);
    const { fades } = makeFades({ maxTriangles: 200 }); // one box of 4x4 segments is 192 triangles
    fades.move(batch, handles[0], BATCH_TIER_MID);
    expect(fades.inFlightCount).toBe(0); // the first placement alone is over the ceiling
    expectRealMatrix(batch, handles[0]);
    expect(handles[0].userData.batchFade).toBeUndefined();
  });

  it('swaps instantly for a protected placement and for reduced motion, reading the preference rarely', () => {
    const { batch, handles } = makeBatch(8);
    const near = makeFades();
    near.fades.move(batch, handles[0], BATCH_TIER_MID, { instant: true });
    expect(near.fades.inFlightCount).toBe(0);
    expectRealMatrix(batch, handles[0]);

    const reduced = makeFades({ reducedMotion: () => { reduced.state.reducedReads++; return true; } });
    for (let i = 1; i < 6; i++) reduced.fades.move(batch, handles[i], BATCH_TIER_FAR);
    expect(reduced.fades.inFlightCount).toBe(0);
    expect(reduced.state.reducedReads).toBe(1); // five moves, one read
    for (let i = 1; i < 6; i++) expectRealMatrix(batch, handles[i]);
    reduced.state.now += 1500;
    reduced.fades.move(batch, handles[6], BATCH_TIER_FAR);
    expect(reduced.state.reducedReads).toBe(2);
  });

  it('lets one placement change again part way without popping the others in its cohort', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades();
    for (const i of [0, 1, 2]) fades.move(batch, handles[i], BATCH_TIER_MID);
    expect(state.dissolves).toHaveLength(1);
    const outgoing = batch.root.children.find((c) => c.isInstancedMesh && !batch.meshes.includes(c)
      && !batch.tiers.mid.meshes.includes(c) && !batch.tiers.far.meshes.includes(c));
    const midSlot = (i) => handles[i].userData.batchSlot;
    state.now += 100;
    fades.update();
    fades.move(batch, handles[1], BATCH_TIER_FAR); // the middle one reverses
    // The cohort is still running with the other two, un-popped: their mid slots stay hidden, the
    // dissolve is not restored, and the transient instances follow the swap-remove.
    expect(state.dissolves[0].restored).toBe(false);
    expect(handles[0].userData.batchFade).toBe(handles[2].userData.batchFade);
    expect(handles[0].userData.batchFade).toBeDefined();
    expect(drawnScale(batch.tiers.mid, midSlot(0))).toBe(0);
    expect(drawnScale(batch.tiers.mid, midSlot(2))).toBe(0);
    expect(outgoing.count).toBe(2);
    expect(outgoing.userData.instanceHandles).toEqual([handles[0], handles[2]]);
    const fullMatrix = new THREE.Matrix4();
    handles[2].updateMatrix();
    fullMatrix.multiplyMatrices(handles[2].matrix, batch.tiers.full.parts[0].matrix);
    outgoing.getMatrixAt(1, m);
    for (let k = 0; k < 16; k++) expect(m.elements[k]).toBeCloseTo(fullMatrix.elements[k], 5);
    // The one that reversed is in the far set, fading on its own from its real mid matrix.
    expect(handles[1].userData.batchTier).toBe(BATCH_TIER_FAR);
    expect(batchTierCounts(batch)).toEqual({ full: 1, mid: 2, far: 1 });
    expect(state.dissolves).toHaveLength(2);
    expect(fades.inFlightCount).toBe(2);
    state.now += BATCH_CROSSFADE_MS;
    fades.update();
    expect(fades.inFlightCount).toBe(0);
    for (const handle of handles) expectRealMatrix(batch, handle);
  });

  it('a placement turned round half way fades back from the level it had reached, not from nothing (#5251)', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades();
    fades.move(batch, handles[0], BATCH_TIER_MID);
    state.now += BATCH_CROSSFADE_MS * 0.5;
    fades.update();
    expect(state.dissolves[0].level).toBeCloseTo(0.5, 5); // half way in
    // Back out: the full version is wanted again. Its fade starts at the part of it not yet covered.
    fades.move(batch, handles[0], BATCH_TIER_FULL);
    expect(handles[0].userData.batchTier).toBe(BATCH_TIER_FULL);
    expect(state.dissolves).toHaveLength(2);
    expect(state.dissolves[1].level).toBeCloseTo(0.5, 5); // 1 - 0.5: it does not drop to 0 and step
    // It runs the rest of the way in half the time, and then everything is given back.
    state.now += BATCH_CROSSFADE_MS * 0.25;
    fades.update();
    expect(state.dissolves[1].level).toBeCloseTo(0.75, 5);
    state.now += BATCH_CROSSFADE_MS * 0.25;
    fades.update();
    expect(fades.inFlightCount).toBe(0);
    for (const handle of handles) expectRealMatrix(batch, handle);
    expect(batchTierCounts(batch)).toEqual({ full: 4, mid: 0, far: 0 });
  });

  it('turned round a second time, it starts from the level it has reached then, and never above 0.9', () => {
    const { batch, handles } = makeBatch(3);
    const { fades, state } = makeFades();
    fades.move(batch, handles[0], BATCH_TIER_MID);
    state.now += BATCH_CROSSFADE_MS * 0.1;
    fades.update();
    fades.move(batch, handles[0], BATCH_TIER_FULL); // level 0.1 -> starts at 0.9
    expect(state.dissolves[1].level).toBeCloseTo(0.9, 5);
    state.now += BATCH_CROSSFADE_MS * 0.4; // 0.9 + 0.4 would be past the end: settled
    fades.update();
    expect(fades.inFlightCount).toBe(0);
    fades.move(batch, handles[0], BATCH_TIER_MID);
    state.now += BATCH_CROSSFADE_MS * 0.6;
    fades.update();
    fades.move(batch, handles[0], BATCH_TIER_FULL); // 0.6 -> starts at 0.4
    expect(state.dissolves.at(-1).level).toBeCloseTo(0.4, 5);
    fades.finishAll();
    for (const handle of handles) expectRealMatrix(batch, handle);
  });

  it('placements turned round together share one cohort, and a fresh change does not join it', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades();
    for (const i of [0, 1]) fades.move(batch, handles[i], BATCH_TIER_MID);
    state.now += BATCH_CROSSFADE_MS * 0.5;
    fades.update();
    for (const i of [0, 1]) fades.move(batch, handles[i], BATCH_TIER_FULL);
    expect(handles[0].userData.batchFade).toBe(handles[1].userData.batchFade);
    // A placement making the same change as the first fades for the first time: it starts from nothing, in a cohort of its own
    // (on a later frame: one cohort is started a frame).
    fades.update();
    fades.move(batch, handles[2], BATCH_TIER_MID);
    expect(handles[2].userData.batchFade).not.toBe(handles[0].userData.batchFade);
    expect(state.dissolves.at(-1).level).toBeCloseTo(0, 5);
    fades.finishAll();
    for (const handle of handles) expectRealMatrix(batch, handle);
  });

  it('settles a cohort whose last placement leaves it', () => {
    const { batch, handles } = makeBatch(3);
    const { fades, state } = makeFades();
    fades.move(batch, handles[0], BATCH_TIER_MID);
    state.now += 50;
    fades.update();
    fades.move(batch, handles[0], BATCH_TIER_FAR);
    expect(state.dissolves[0].restored).toBe(true);
    expect(fades.inFlightCount).toBe(1); // only the new fade
    expect(fades.transientMeshCount).toBe(2);
  });

  it('keeps the transient meshes within the cap on draw calls', () => {
    const { batch, handles } = makeBatch(6);
    // One cohort full -> mid is two meshes (one part each); a cap of 2 allows only one cohort.
    const { fades, state } = makeFades({ maxTransientMeshes: 2 });
    fades.move(batch, handles[0], BATCH_TIER_MID);
    expect(fades.transientMeshCount).toBe(2);
    state.now += 10;
    fades.update();
    fades.move(batch, handles[1], BATCH_TIER_FAR); // a second cohort would be four meshes
    expect(fades.inFlightCount).toBe(1);
    expect(fades.transientMeshCount).toBe(2);
    expectRealMatrix(batch, handles[1]); // swapped at once
    state.now += BATCH_CROSSFADE_MS + 1;
    fades.update();
    expect(fades.transientMeshCount).toBe(0);
  });

  it('counts the hidden slot in the new set in the triangle ceiling', () => {
    // far (12 triangles) -> mid (48): 12 + 48 = 60 without the hidden slot, 12 + 2 x 48 = 108 with it.
    function inFar() {
      const made = makeBatch(4);
      makeFades().fades.move(made.batch, made.handles[0], BATCH_TIER_FAR, { instant: true });
      return made;
    }
    const tight = inFar();
    const under = makeFades({ maxTriangles: 100 });
    under.fades.move(tight.batch, tight.handles[0], BATCH_TIER_MID);
    expect(under.fades.inFlightCount).toBe(0);
    const roomyBatch = inFar();
    const roomy = makeFades({ maxTriangles: 120 });
    roomy.fades.move(roomyBatch.batch, roomyBatch.handles[0], BATCH_TIER_MID);
    expect(roomy.fades.inFlightCount).toBe(1);
    expect(roomy.fades.trianglesInFlight).toBe(108);
  });

  it('starts at most maxStartsPerFrame cohorts per frame (here one); the rest swap at once, and a later frame can start another', () => {
    const { batch, handles } = makeBatch(6);
    const { fades, state } = makeFades({ maxStartsPerFrame: 1 });
    fades.move(batch, handles[0], BATCH_TIER_MID); // starts one (full -> mid)
    fades.move(batch, handles[1], BATCH_TIER_FAR); // would start another (full -> far): not this frame
    expect(fades.inFlightCount).toBe(1);
    expectRealMatrix(batch, handles[1]);
    fades.move(batch, handles[2], BATCH_TIER_MID); // joins the running one: costs no start
    expect(fades.inFlightCount).toBe(1);
    expect(handles[2].userData.batchFade).toBe(handles[0].userData.batchFade);
    state.now += 10;
    fades.update(); // the next frame
    fades.move(batch, handles[3], BATCH_TIER_FAR);
    expect(fades.inFlightCount).toBe(2);
  });

  it('swaps at once while the batch arrival dissolve is running, and fades after it', () => {
    const { batch, handles } = makeBatch(4);
    let arriving = true;
    const { fades, state } = makeFades({ isArriving: () => arriving });
    fades.move(batch, handles[0], BATCH_TIER_MID);
    expect(fades.inFlightCount).toBe(0);
    expect(state.dissolves).toHaveLength(0); // nothing cloned from the arrival's materials
    expectRealMatrix(batch, handles[0]);
    arriving = false;
    fades.move(batch, handles[1], BATCH_TIER_MID);
    expect(fades.inFlightCount).toBe(1);
  });

  it('keeps a hidden placement hidden when another placement leaves its set, and shows it at the end', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades();
    fades.move(batch, handles[0], BATCH_TIER_MID, { instant: true }); // slot 0 of mid, real
    fades.move(batch, handles[1], BATCH_TIER_MID); // slot 1 of mid, hidden while it fades
    expect(drawnScale(batch.tiers.mid, 1)).toBe(0);
    // The placement in slot 0 leaves; the hidden one is last, so it takes slot 0.
    fades.move(batch, handles[0], BATCH_TIER_FAR, { instant: true });
    expect(handles[1].userData.batchSlot).toBe(0);
    expect(drawnScale(batch.tiers.mid, 0)).toBe(0);
    state.now += BATCH_CROSSFADE_MS + 1;
    fades.update();
    expectRealMatrix(batch, handles[1]); // written where it is now
    expectRealMatrix(batch, handles[0]);
  });

  it('gives everything back when the batch is unloaded or its root leaves the scene', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades();
    const before = batch.root.children.length;
    fades.move(batch, handles[0], BATCH_TIER_MID);
    fades.finishBatch(batch);
    expect(fades.inFlightCount).toBe(0);
    expect(fades.trianglesInFlight).toBe(0);
    expect(state.dissolves[0].restored).toBe(true);
    expect(batch.root.children.length).toBe(before);

    fades.update();
    fades.move(batch, handles[1], BATCH_TIER_MID);
    batch.root.removeFromParent();
    fades.update();
    expect(fades.inFlightCount).toBe(0);
    expect(state.dissolves[1].restored).toBe(true);
  });

  it('uses clones of the incoming materials and puts the originals back (the real dissolve)', () => {
    const { batch, handles } = makeBatch(3);
    const state = { now: 0 };
    const fades = createBatchCrossfades({ clock: () => state.now, reducedMotion: () => false });
    const original = batch.tiers.mid.meshes[0].material;
    fades.move(batch, handles[0], BATCH_TIER_MID);
    const group = batch.root.children.find((c) => !c.isInstancedMesh);
    const incoming = group.children[0];
    expect(incoming.material).not.toBe(original); // a clone, so the set's own material is never touched
    expect(batch.tiers.mid.meshes[0].material).toBe(original);
    expect(batch.tiers.full.meshes[0].material).toBe(batch.meshes[0].material);
    state.now += BATCH_CROSSFADE_MS + 1;
    fades.update();
    expect(batch.root.children.some((c) => !c.isInstancedMesh)).toBe(false);
    expect(batch.tiers.mid.meshes[0].material).toBe(original);
  });

  it('costs nothing at rest and the books always add up', () => {
    const { batch, handles } = makeBatch(5);
    const { fades, state } = makeFades();
    fades.update();
    expect(fades.inFlightCount).toBe(0);
    handles.forEach((handle, i) => fades.move(batch, handle, i % 2 ? BATCH_TIER_MID : BATCH_TIER_FAR));
    const counts = batchTierCounts(batch);
    expect(counts.full + counts.mid + counts.far).toBe(5);
    state.now += BATCH_CROSSFADE_MS + 1;
    fades.update();
    expect(fades.inFlightCount).toBe(0);
    for (const handle of handles) expectRealMatrix(batch, handle);
  });
});

describe('a placement the caps cannot take yet waits instead of swapping in one frame (#4113)', () => {
  it('keeps its old version and its books until a running fade ends, then fades', () => {
    const { batch, handles } = makeBatch(6);
    // One box of 4x4 segments is 192 triangles; mid is 2x2 (48): a full -> mid placement costs 192 + 2 * 48 = 288.
    const { fades, state } = makeFades({ maxTriangles: 300 });
    expect(fades.move(batch, handles[0], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_TIER_MID);
    expect(fades.move(batch, handles[1], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_WAITING);
    expect(handles[1].userData.batchTier).toBe(BATCH_TIER_FULL); // untouched
    expect(handles[1].userData.batchFade).toBeUndefined();
    expect(batchTierCounts(batch)).toEqual({ full: 5, mid: 1, far: 0 });
    expectRealMatrix(batch, handles[1]);
    expect(fades.hardSwapCount).toBe(0);
    expect(fades.capRefusals).toEqual({ triangles: 1, cohorts: 0, start: 0 }); // #5845: the triangle ceiling is what said no
    state.now += BATCH_CROSSFADE_MS + 1;
    fades.update(); // the first fade ends and gives its room back
    expect(fades.move(batch, handles[1], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_TIER_MID);
    expect(handles[1].userData.batchFade).toBeDefined();
    expect(fades.hardSwapCount).toBe(0);
  });

  it('swaps at once after waiting too long, and counts it', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades({ maxTriangles: 300 });
    fades.move(batch, handles[0], BATCH_TIER_MID, { canWait: true });
    expect(fades.move(batch, handles[1], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_WAITING);
    // The first fade stays busy (the clock does not move while the frames are drawn), then the time runs out.
    for (let frame = 0; frame < BATCH_CROSSFADE_MIN_WAIT_FRAMES; frame++) fades.update();
    state.now += BATCH_CROSSFADE_MAX_WAIT_MS + 1;
    expect(fades.move(batch, handles[1], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_TIER_MID);
    expect(handles[1].userData.batchTier).toBe(BATCH_TIER_MID);
    expect(handles[1].userData.batchFade).toBeUndefined(); // swapped, not faded
    expectRealMatrix(batch, handles[1]);
    expect(fades.hardSwapCount).toBe(1);
  });

  it('a stall is one frame: it does not run a wait out, however long it lasted (#4113)', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades({ maxTriangles: 300 });
    fades.move(batch, handles[0], BATCH_TIER_MID, { canWait: true });
    expect(fades.move(batch, handles[1], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_WAITING);
    fades.update(); // a frame is drawn, then the page stalls for ten times the wait limit with the fade still open
    state.now += 10 * BATCH_CROSSFADE_MAX_WAIT_MS;
    expect(fades.move(batch, handles[1], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_WAITING); // not a hard swap
    expect(fades.hardSwapCount).toBe(0);
    expect(handles[1].userData.batchTier).toBe(BATCH_TIER_FULL);
  });

  it('never waits for what could not fit on its own, or when nothing is running to make room', () => {
    const { batch, handles } = makeBatch(4);
    const alone = makeFades({ maxTriangles: 200 }); // one placement costs 288: over the ceiling even alone
    expect(alone.fades.move(batch, handles[0], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_TIER_MID);
    expect(handles[0].userData.batchFade).toBeUndefined();
    expect(alone.fades.hardSwapCount).toBe(1);
  });

  it('still swaps at once when the caller cannot retry (the default)', () => {
    const { batch, handles } = makeBatch(4);
    const { fades } = makeFades({ maxTriangles: 300 });
    fades.move(batch, handles[0], BATCH_TIER_MID);
    expect(fades.move(batch, handles[1], BATCH_TIER_MID)).toBe(BATCH_TIER_MID);
    expect(handles[1].userData.batchFade).toBeUndefined();
    expect(fades.hardSwapCount).toBe(1);
  });

  it('waits for the next frame when the frame\'s cohort starts are spent (here one)', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades({ maxStartsPerFrame: 1 });
    fades.move(batch, handles[0], BATCH_TIER_MID, { canWait: true });
    expect(fades.move(batch, handles[1], BATCH_TIER_FAR, { canWait: true })).toBe(BATCH_WAITING); // would start a second cohort
    state.now += 16;
    fades.update();
    expect(fades.move(batch, handles[1], BATCH_TIER_FAR, { canWait: true })).toBe(BATCH_TIER_FAR);
    expect(fades.inFlightCount).toBe(2);
    expect(fades.hardSwapCount).toBe(0);
  });

  it('by default several cohorts start in one frame: a wall of several sets crossing at once is not made to wait for one start a frame (#5845)', () => {
    expect(BATCH_CROSSFADE_MAX_STARTS_PER_FRAME).toBeGreaterThanOrEqual(8);
    const { batch, handles } = makeBatch(6);
    const { fades } = makeFades();
    fades.move(batch, handles[0], BATCH_TIER_MID, { canWait: true }); // full -> mid
    fades.move(batch, handles[1], BATCH_TIER_FAR, { canWait: true }); // full -> far: a second cohort in the same frame
    expect(fades.inFlightCount).toBe(2);
    expect(fades.hardSwapCount).toBe(0);
    expect(fades.capRefusals.start).toBe(0);
  });

  it('a wall as big as the owner\'s moves every brick through a fade, in a sweep of a few seconds, with no hard swap', () => {
    // The wall of #4113: 829 bricks of 5,000 / 1,200 / 12 triangles. Before, mid -> full swapped 728 of the 829 in one frame.
    const count = 829;
    const handles = Array.from({ length: count }, (_, i) => handleAt(i));
    const big = (segments) => ({ geometry: new THREE.BoxGeometry(1, 1, 1, segments, segments, segments), material: new THREE.MeshStandardMaterial(), matrix: new THREE.Matrix4() });
    const fullParts = [big(20)];
    const batch = buildInstancedBatch(fullParts, handles);
    batch.root = new THREE.Group();
    new THREE.Group().add(batch.root);
    for (const mesh of batch.meshes) batch.root.add(mesh);
    initBatchTiers(batch, fullParts);
    addBatchTier(batch, BATCH_TIER_MID, [big(10)]);
    addBatchTier(batch, BATCH_TIER_FAR, [big(1)]);
    const { fades, state } = makeFades();
    for (const h of handles) fades.move(batch, h, BATCH_TIER_MID, { instant: true });
    const pending = new Set(handles);
    let frames = 0;
    while (pending.size && frames < 1000) {
      for (const h of [...pending]) if (fades.move(batch, h, BATCH_TIER_FULL, { canWait: true }) !== BATCH_WAITING) pending.delete(h);
      frames++;
      state.now += 16;
      fades.update();
    }
    expect(pending.size).toBe(0);
    expect(fades.hardSwapCount).toBe(0);
    expect(frames * 16).toBeLessThan(BATCH_CROSSFADE_MAX_WAIT_MS); // the last brick is reached before any wait runs out
    expect(fades.trianglesInFlight).toBeLessThanOrEqual(1_200_000);
    expect(batchTierCounts(batch).full).toBe(count);
  });

  it('answers a retry in O(1) while nothing has given room back, even for thousands of waiting placements', () => {
    const { batch, handles } = makeBatch(5000);
    const { fades, state } = makeFades({ maxTriangles: 300 });
    expect(fades.move(batch, handles[0], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_TIER_MID);
    for (let i = 1; i < handles.length; i++) expect(fades.move(batch, handles[i], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_WAITING);
    expect(fades.waitSkipCount).toBe(0); // the first look at each placement is a real one
    state.now += 16; // the next frame gives the one cohort start back: one real look each
    fades.update();
    for (let i = 1; i < handles.length; i++) fades.move(batch, handles[i], BATCH_TIER_MID, { canWait: true });
    state.now += 16; // and the frame after: the fade runs, nothing has ended, nothing is new
    fades.update();
    for (let i = 1; i < handles.length; i++) fades.move(batch, handles[i], BATCH_TIER_MID, { canWait: true });
    expect(fades.waitSkipCount).toBe(handles.length - 1); // every retry was a comparison, none a look at the caps
    state.now += BATCH_CROSSFADE_MS;
    fades.update(); // the fade ends: room is back, so the next look is a real one again
    const before = fades.waitSkipCount;
    expect(fades.move(batch, handles[1], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_TIER_MID);
    expect(fades.waitSkipCount).toBe(before);
  });

  it('forgets a wait when the placement wants what it has again, so a later wait starts a fresh clock', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades({ maxTriangles: 300 });
    fades.move(batch, handles[0], BATCH_TIER_MID, { canWait: true });
    expect(fades.move(batch, handles[1], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_WAITING);
    expect(handles[1].userData.batchWaitSince).toBe(1000);
    state.now += 100;
    expect(fades.move(batch, handles[1], BATCH_TIER_FULL, { canWait: true })).toBe(BATCH_TIER_FULL); // it wants what it has
    expect(handles[1].userData.batchWaitSince).toBeUndefined();
    state.now += 100;
    expect(fades.move(batch, handles[1], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_WAITING);
    expect(handles[1].userData.batchWaitSince).toBe(1200); // a new wait, not the old one carried over
    fades.clearWait(handles[1]); // what the caller does when it sees the wanted version equal the applied one
    expect(handles[1].userData.batchWaitSince).toBeUndefined();
  });

  it('starts a new clock when the placement now wants a different version', () => {
    const { batch, handles } = makeBatch(4);
    const { fades, state } = makeFades({ maxTriangles: 300 });
    fades.move(batch, handles[0], BATCH_TIER_MID, { canWait: true });
    fades.move(batch, handles[1], BATCH_TIER_MID, { canWait: true });
    expect(handles[1].userData.batchWaitSince).toBe(1000);
    state.now += 200;
    fades.move(batch, handles[1], BATCH_TIER_FAR, { canWait: true }); // wants far now: a different target
    expect(handles[1].userData.batchWaitTo).toBe(BATCH_TIER_FAR);
    expect(handles[1].userData.batchWaitSince).toBe(1200);
  });

  it('fades at once, without waiting, when nothing is running and the caps have room', () => {
    const { batch, handles } = makeBatch(4);
    const { fades } = makeFades();
    expect(fades.move(batch, handles[0], BATCH_TIER_MID, { canWait: true })).toBe(BATCH_TIER_MID);
    expect(handles[0].userData.batchFade).toBeDefined();
    expect(fades.waitSkipCount).toBe(0);
    expect(fades.hardSwapCount).toBe(0);
  });

  it('does not swap the tail of a very long sweep at once: the wait runs only while nothing is admitted', () => {
    // 3,000 bricks mid -> full is a sweep of about twelve seconds, three times the wait limit.
    const count = 3000;
    const handles = Array.from({ length: count }, (_, i) => handleAt(i));
    const big = (segments) => ({ geometry: new THREE.BoxGeometry(1, 1, 1, segments, segments, segments), material: new THREE.MeshStandardMaterial(), matrix: new THREE.Matrix4() });
    const fullParts = [big(20)];
    const batch = buildInstancedBatch(fullParts, handles);
    batch.root = new THREE.Group();
    new THREE.Group().add(batch.root);
    for (const mesh of batch.meshes) batch.root.add(mesh);
    initBatchTiers(batch, fullParts);
    addBatchTier(batch, BATCH_TIER_MID, [big(10)]);
    addBatchTier(batch, BATCH_TIER_FAR, [big(1)]);
    const { fades, state } = makeFades();
    for (const h of handles) fades.move(batch, h, BATCH_TIER_MID, { instant: true });
    const pending = new Set(handles);
    let frames = 0;
    while (pending.size && frames < 3000) {
      for (const h of [...pending]) if (fades.move(batch, h, BATCH_TIER_FULL, { canWait: true }) !== BATCH_WAITING) pending.delete(h);
      frames++;
      state.now += 16;
      fades.update();
    }
    expect(pending.size).toBe(0);
    expect(frames * 16).toBeGreaterThan(BATCH_CROSSFADE_MAX_WAIT_MS); // longer than any one wait limit...
    expect(fades.hardSwapCount).toBe(0); // ...and still no brick swapped at once
  });
});
