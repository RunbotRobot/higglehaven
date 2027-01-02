// #4115 (part of #4062): Build judges a bundle, and loose items that stand together, as one set, so a wall
// changes version as one and no edge runs through it. These use real objects with versions attached.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

// The pass counts version changes on window for e2e; the node environment has none.
globalThis.window ??= {};
const noop = () => {};
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: () => noop, set: () => true }) }),
};
const { createBuildLod, markBatchSets, BATCH_SET_MIN_MEMBERS } = await import('./lod.js');

const templateOf = (id) => ({ templateId: id, modelUrl: '', dimensions: { width: 1, depth: 1, height: 1 } });

// A placed item as createMeshForInstance builds it: a container whose model is the full version, with a
// mid and a far version attached and ready. One metre box, so its radius is about 0.87 m.
function brick(templateId, x, y, z, groupId) {
  const object = new THREE.Group();
  const make = () => {
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
    return group;
  };
  // The full model is heavy, like the real brick (about 5,000 triangles), so a wall of them costs more than a set
  // is judged whole for (src/shop/lodTier.js SET_WHOLE_JUDGEMENT_MAX_TRIANGLES) and is judged by its biggest member.
  const model = new THREE.Group();
  model.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 10, 10, 10), new THREE.MeshBasicMaterial()));
  const mid = make();
  const far = make();
  mid.visible = false;
  far.visible = false;
  object.add(model, mid, far);
  object.userData = {
    instanceId: `${templateId}-${x}-${y}-${z}`, template: templateOf(templateId), model, lodTiers: { mid, far }, lodTiersState: 'ready', groupId,
  };
  object.position.set(x, y, z);
  object.updateMatrixWorld(true);
  return object;
}

function wall(templateId, width, height, { x0 = 0, y = 0, groupId } = {}) {
  const out = [];
  for (let i = 0; i < width; i++) for (let k = 0; k < height; k++) out.push(brick(templateId, x0 + i, y, k, groupId));
  return out;
}

function setup(objects, { target = new THREE.Vector3(500, 500, 0), selected = new Set() } = {}) {
  const scene = new THREE.Scene();
  objects.forEach((object) => scene.add(object));
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  camera.position.set(0, -30, 20);
  camera.updateMatrixWorld(true);
  const lod = createBuildLod({
    camera, target, getMeshes: () => objects, isSelected: (object) => selected.has(object), viewportHeight: () => 844,
  });
  const look = (x, y, z) => {
    camera.position.set(x, y, z);
    camera.updateMatrixWorld(true);
  };
  let clock = 1000;
  const tick = (times = 2) => { for (let n = 0; n < times; n++) { clock += 300; lod.update(clock, true); } };
  const place = (more) => { more.forEach((object) => scene.add(object)); objects.push(...more); };
  return { lod, camera, look, tick, place };
}

const tierOf = (object) => object.userData.lodApplied ?? 'full';
const tiersOf = (objects) => new Set(objects.map(tierOf));

describe('Build judges a wall as one set (#4115)', () => {
  afterEach(() => vi.restoreAllMocks());

  // The camera stands close to one end of the wall and above it: bricks nearest are 12 m away and the far end
  // is 31 m away, which spans the full, mid and far steps for a brick of this size.
  const positions = [[0, -12, 0], [0, -14, 6], [3, -16, 12], [10, -20, 18], [19, -25, 3], [-6, -10, 8]];

  it('would give a wall more than one version at these distances when each brick is judged alone', () => {
    const objects = wall('brick', 20, 20);
    const { lod, look, tick } = setup(objects);
    lod.setImplicitSets(false);
    let mixed = 0;
    for (const position of positions) {
      look(...position);
      tick(3);
      if (tiersOf(objects).size > 1) mixed += 1;
    }
    expect(mixed).toBeGreaterThan(0); // the premise: this is the edge the owner saw
  });

  it('gives every brick of a loose wall the same version, whatever height the camera is at', () => {
    const objects = wall('brick', 20, 20);
    const { lod, look, tick } = setup(objects);
    for (const position of positions) {
      look(...position);
      tick(3);
      expect(tiersOf(objects).size).toBe(1);
    }
    expect(lod.setCount()).toBe(1);
  });

  it('does the same for a bundle (the items sharing a group)', () => {
    const objects = wall('brick', 20, 20, { groupId: 'wall-1' });
    const { look, tick } = setup(objects);
    for (const position of positions) {
      look(...position);
      tick(3);
      expect(tiersOf(objects).size).toBe(1);
    }
  });

  it('leaves a loose item far from the wall to be judged on its own', () => {
    const objects = [...wall('brick', 6, 6), brick('brick', 40, 0, 0)];
    const lone = objects[objects.length - 1];
    const { lod, look, tick } = setup(objects);
    look(0, -14, 3);
    tick(3);
    expect(lod.setCount()).toBe(1);
    expect(lone.userData.lodSetId).toBeUndefined();
    expect(objects[0].userData.lodSetId).toBeDefined();
  });

  it('keeps two products side by side as two sets, each on one version', () => {
    const objects = [...wall('brick', 10, 10), ...wall('stone', 10, 10, { x0: 10 })];
    const { lod, look, tick } = setup(objects);
    look(0, -14, 3);
    tick(3);
    expect(lod.setCount()).toBe(2);
    expect(tiersOf(objects.slice(0, 100)).size).toBe(1);
    expect(tiersOf(objects.slice(100)).size).toBe(1);
  });

  it('holds the whole set at full detail when any member is beside the point being looked at', () => {
    const objects = wall('brick', 20, 20);
    const { look, tick } = setup(objects, { target: new THREE.Vector3(2, 0, 0) });
    look(0, -60, 30); // far: every brick alone would be far
    tick(3);
    expect(tiersOf(objects)).toEqual(new Set(['full']));
  });

  it('never spends a budget on a set it does not fit: the wall drops as one, not half of it', () => {
    const objects = wall('brick', 16, 16); // 256 bricks of 1,200 triangles = 307k, with a budget of 100k
    const { lod, look, tick } = setup(objects);
    lod.setFullTriangleCap(100_000);
    look(0, -14, 6); // close enough that every brick alone would want full detail
    tick(3);
    const tiers = tiersOf(objects);
    expect(tiers.size).toBe(1);
    expect(tiers.has('full')).toBe(false); // over the budget: reduced, all of it
  });

  it('judges the selected item on its own: always full, while the rest of the wall stays together', () => {
    const objects = wall('brick', 20, 20);
    const selected = new Set([objects[399]]);
    const { look, tick } = setup(objects, { selected });
    look(0, -60, 30);
    tick(3);
    expect(tierOf(objects[399])).toBe('full');
    expect(tiersOf(objects.slice(0, 399)).size).toBe(1);
    expect(tiersOf(objects.slice(0, 399)).has('full')).toBe(false);
  });

  it('changes a set whole, in one pass, even when it is larger than the slice and another set waits its turn', () => {
    const left = wall('brick', 16, 16); // 256 bricks
    const right = wall('stone', 16, 16, { x0: 20 });
    const objects = [...left, ...right];
    const { look, tick } = setup(objects);
    look(10, -90, 40); // far away: both on far
    // (flake, #4228 pass): 512 bricks is a job of several slices of real time (BUILD_SETS_SLICE_MS), and every brick keeps the
    // version it has until it is done (#4208), so how many passes this takes depends on the machine. Pass until they
    // have settled instead of counting on three.
    for (let n = 0; n < 60 && !(tiersOf(objects).size === 1 && tiersOf(objects).has('far')); n++) tick(1);
    expect(tiersOf(objects)).toEqual(new Set(['far']));
    // Every call to the clock advances 50 ms, so a pass is out of slice after its first set.
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 50));
    look(10, -14, 6); // close: both want to change
    let passes = 0;
    for (let n = 0; n < 40 && !(tiersOf(left).size === 1 && tiersOf(right).size === 1 && !tiersOf(objects).has('far')); n++) {
      tick(1);
      passes += 1;
      expect(tiersOf(left).size).toBe(1); // never part way over
      expect(tiersOf(right).size).toBe(1);
    }
    expect(tiersOf(objects).has('far')).toBe(false);
    expect(passes).toBeGreaterThan(1); // the second set did wait for a later pass
  });

  const fullTriangles = (objects) => objects.filter((object) => tierOf(object) === 'full').length * 1200;

  it('keeps a selection inside the triangle budget: selecting everything does not draw it all in full', () => {
    const objects = wall('brick', 20, 15); // 300 bricks of 1,200 triangles
    const { lod, look, tick } = setup(objects, { selected: new Set(objects) });
    lod.setFullTriangleCap(100_000);
    look(0, -14, 6);
    tick(3);
    expect(fullTriangles(objects)).toBeLessThanOrEqual(100_000 + 1200);
    expect(fullTriangles(objects)).toBeGreaterThan(0);
  });

  it('keeps a selected bundle inside the triangle budget', () => {
    const objects = wall('brick', 20, 15, { groupId: 'big' });
    const { lod, look, tick } = setup(objects, { selected: new Set(objects) });
    lod.setFullTriangleCap(100_000);
    look(0, -14, 6);
    tick(3);
    expect(fullTriangles(objects)).toBeLessThanOrEqual(100_000 + 1200);
  });

  it('keeps the selected item full while a wall beside it competes for the budget', () => {
    const objects = wall('brick', 12, 12);
    const far = objects[objects.length - 1]; // the far corner, not the one nearest the target
    const { lod, look, tick } = setup(objects, { selected: new Set([far]), target: new THREE.Vector3(0, 0, 0) });
    lod.setFullTriangleCap(3 * 1200);
    look(0, -14, 6);
    tick(3);
    expect(tierOf(far)).toBe('full');
  });

  it('keeps the part of a too-heavy set around the orbit target full, within the budget, and drops the rest as one', () => {
    const objects = wall('brick', 20, 15); // 300 bricks, 360k triangles
    const { lod, look, tick } = setup(objects, { target: new THREE.Vector3(2, 0, 0) });
    lod.setFullTriangleCap(100_000); // the set does not fit
    look(2, -4, 3);
    tick(3);
    const full = objects.filter((object) => tierOf(object) === 'full');
    expect(full.length).toBeGreaterThan(0); // the nearest bricks are not all dropped
    expect(full.length * 1200).toBeLessThanOrEqual(100_000 + 1200);
    const dropped = objects.filter((object) => tierOf(object) !== 'full');
    expect(new Set(dropped.map(tierOf)).size).toBe(1); // the far part is on one version
    // and they are the ones near the target that stayed
    expect(Math.max(...full.map((object) => Math.hypot(object.position.x - 2, object.position.y)))).toBeLessThan(Math.min(...dropped.map((object) => Math.hypot(object.position.x - 2, object.position.y))) + 0.01);
  });

  it('does not protect ring bricks that are too small on screen to need the full model (#5721)', () => {
    const objects = wall('brick', 40, 40); // 1,600 bricks, far past the cap whole
    const { lod, look, tick } = setup(objects, { target: new THREE.Vector3(20, 0, 20) });
    lod.setFullTriangleCap(300_000); // room for 250 bricks
    look(20, -40, 20); // about 40 m out: a brick is a few tens of pixels
    tick(12);
    // before, the 250 or so bricks of the ring round the target were drawn in full whatever their size on screen
    expect(objects.filter((object) => tierOf(object) === 'full').length).toBe(0);
    look(20, -6, 20); // close enough that bricks need the full model
    tick(4);
    expect(objects.filter((object) => tierOf(object) === 'full').length).toBeGreaterThan(0);
  });

  it('holds several near sets whole together only while they fit the budget, nearest first', () => {
    const a = wall('brick', 6, 6); // 36 bricks, 43k triangles
    const b = wall('stone', 6, 6, { x0: 20 }); // outside the 13 m ring
    const objects = [...a, ...b];
    const { lod, look, tick } = setup(objects, { target: new THREE.Vector3(3, 0, 0) });
    lod.setFullTriangleCap(60_000); // room for one
    look(3, -10, 5);
    tick(3);
    expect(tiersOf(a)).toEqual(new Set(['full'])); // the nearer one
    expect(tiersOf(b).has('full')).toBe(true); // what the budget has room for, nearest first, as for a loose wall
    expect(tiersOf(b.filter((object) => tierOf(object) !== 'full')).size).toBe(1); // and the rest of it on one version
    expect(fullTriangles(objects)).toBeLessThanOrEqual(60_000 + 1200);
  });

  it('does not flip a whole wall that is full for a marginal overflow', () => {
    const objects = wall('brick', 12, 12); // 144 bricks, 172,800 triangles
    const { lod, look, tick } = setup(objects, { target: new THREE.Vector3(500, 500, 0) });
    lod.setFullTriangleCap(1_000_000);
    look(0, -14, 6);
    tick(3);
    expect(tiersOf(objects)).toEqual(new Set(['full']));
    lod.setFullTriangleCap(160_000); // the budget now cuts about 7% of the wall
    tick(3);
    expect(tiersOf(objects)).toEqual(new Set(['full']));
    lod.setFullTriangleCap(60_000); // a real overflow
    tick(3);
    expect(tiersOf(objects).has('mid')).toBe(true);
    expect(fullTriangles(objects)).toBeLessThanOrEqual(60_000 + 1200);
    expect(tiersOf(objects.filter((object) => tierOf(object) !== 'full')).size).toBe(1);
  });

  it('keeps a brick just outside the ring full where the budget has room, and drops only the far part', () => {
    // A line of 40 bricks, the target at x=5: the ring covers x up to about 15, a brick at 17 is just outside it.
    const objects = Array.from({ length: 40 }, (_, i) => brick('brick', i, 0, 0));
    const { lod, look, tick } = setup(objects, { target: new THREE.Vector3(5, -300, 0) });
    lod.setFullTriangleCap(40_000); // the 48k wall does not fit whole; 33 bricks do
    look(5, -6, 3);
    tick(4);
    expect(tierOf(objects[17])).toBe('full'); // main drew it full: so does this
    expect(tierOf(objects[39])).not.toBe('full');
    expect(tiersOf(objects.slice(36)).size).toBe(1);
    expect(fullTriangles(objects)).toBeLessThanOrEqual(40_000 + 1200);
  });

  it('does not swap two near sets between full and reduced as the target moves a few centimetres', () => {
    const a = wall('brick', 6, 6); // x 0..5
    const b = wall('stone', 6, 6, { x0: 7 }); // x 7..12
    const objects = [...a, ...b];
    const target = new THREE.Vector3(6, 0, 0); // between them
    const { lod, look, tick } = setup(objects, { target });
    lod.setFullTriangleCap(60_000); // one of them fits whole, not both
    look(6, -12, 5);
    tick(4);
    const snapshot = () => objects.map(tierOf).join(',');
    const settled = snapshot();
    for (let n = 0; n < 24; n++) {
      target.x = 6 + (n % 2 === 0 ? 0.04 : -0.04) + (n % 4 < 2 ? 0.01 : -0.01);
      tick(1);
      expect(snapshot()).toBe(settled);
    }
  });

  it('does not let a set whose versions never arrive hold up another set', () => {
    const stuck = wall('brick', 6, 6);
    const free = wall('stone', 6, 6, { x0: 20 });
    stuck[0].userData.lodTiersState = 'loading'; // never becomes ready
    const objects = [...stuck, ...free];
    const { look, tick } = setup(objects);
    look(10, -90, 40);
    tick(4);
    expect(tiersOf(free).has('full')).toBe(false); // it changed, the stuck set did not hold it
    expect(tiersOf(stuck.slice(1)).has('far')).toBe(false); // the stuck set waits as a whole, unchanged
  });

  it('is not reset by a member without a tier yet: a newly placed item does not change the wall', () => {
    const objects = wall('brick', 6, 6);
    const { look, tick, place } = setup(objects);
    look(0, -14, 3);
    tick(3);
    const before = [...tiersOf(objects)];
    const fresh = brick('brick', 6, 0, 0);
    delete fresh.userData.lodTier;
    place([fresh]);
    tick(1);
    expect([...tiersOf(objects.slice(0, 36))]).toEqual(before);
  });

  // #4208: the first pass has found no sets yet, so no item changes version in it; the wall then changes as one.
  it('changes nothing in the first pass, then gives the whole wall one version', () => {
    const objects = wall('brick', 20, 20);
    const { lod, look, tick } = setup(objects);
    look(0, -12, 0);
    tick(1);
    expect(tiersOf(objects)).toEqual(new Set(['full']));
    tick(3);
    expect(lod.setCount()).toBe(1);
    expect(tiersOf(objects).size).toBe(1);
  });

  // #4208 (review): the hold is per item, as Shop's is: an item no finished set job has looked at keeps what it is drawn at.
  it('holds a wall that arrives after an empty first layout until a job has covered it', () => {
    const objects = [];
    const { lod, look, tick, place } = setup(objects);
    look(0, -12, 0);
    tick(2); // an empty layout: its job finishes at once, and says nothing about a wall that is not there yet
    place(wall('brick', 20, 20));
    tick(1);
    expect(tiersOf(objects)).toEqual(new Set(['full']));
    tick(3);
    expect(lod.setCount()).toBe(1);
    expect(tiersOf(objects).size).toBe(1);
  });

  it('holds items that stream in later until a job has covered them, then they join the wall', () => {
    const objects = wall('brick', 10, 20);
    const { lod, look, tick, place } = setup(objects);
    look(0, -12, 0);
    tick(4);
    const more = wall('brick', 10, 20, { x0: 10 });
    place(more);
    tick(1);
    expect(tiersOf(more)).toEqual(new Set(['full']));
    tick(4);
    expect(lod.setCount()).toBe(1);
    expect(tiersOf(objects).size).toBe(1);
  });

  // #6102: the pass remembers, place by place in the list, that a job has covered the item standing there, so it does
  // not ask about every item on every pass. These are the two ways that memory could be wrong.
  it('does not take a new item for covered because the item that stood at its place in the list was', () => {
    const objects = wall('brick', 20, 10);
    const { look, tick, place } = setup(objects);
    look(0, -100, 30); // far: a brick alone, or a small wall, is on a reduced version
    tick(6);
    // in one step: a product is taken away near the start of the list (every later place moves down one) and a new
    // wall arrives at its end, so each new brick stands at a place where a covered brick stood the pass before
    objects.splice(3, 1);
    const more = wall('brick', 6, 6, { x0: 40 });
    place(more);
    tick(1);
    expect(tiersOf(more)).toEqual(new Set(['full'])); // held at what it is drawn at: no job has looked at it
    tick(5);
    expect(tiersOf(more).has('full')).toBe(false); // covered now, and judged
  });

  it('does not take an item for covered after the sets are started afresh', () => {
    const objects = wall('brick', 20, 10);
    const { lod, look, tick, place } = setup(objects);
    look(0, -100, 30);
    tick(6);
    const more = wall('brick', 6, 6, { x0: 40 });
    place(more);
    tick(4); // covered and judged within their first seconds (a tick is 300 ms; the hold lasts 3 s)
    const judgedFar = [...tiersOf(more)];
    expect(judgedFar).not.toContain('full');
    lod.setImplicitSets(true); // the sets, and what the jobs have covered, start afresh
    look(40, -3, 1); // right up to the new wall: judged now, it would be drawn in full
    tick(1);
    expect([...tiersOf(more)]).toEqual(judgedFar); // but no job has covered it since: it keeps what it is drawn at
    tick(5);
    expect(tiersOf(more)).toEqual(new Set(['full'])); // covered again, and judged
  });

  // #6102: on a settled lándlet the pass writes to an item only what changed. The mark "drawn while its versions
  // loaded" is one of those writes: left standing, the item's next change of version would be taken apart from its set's.
  it('takes the drawn-while-waiting mark off an item that stands at its version, on a settled pass', () => {
    const objects = wall('brick', 20, 10);
    const { look, tick } = setup(objects);
    look(0, -100, 30);
    tick(6);
    const applied = objects.map((object) => object.userData.lodApplied ?? 'full');
    objects[7].userData.lodDrawnWaiting = true;
    tick(1);
    expect(objects[7].userData.lodDrawnWaiting).toBe(false);
    expect(objects.map((object) => object.userData.lodApplied ?? 'full')).toEqual(applied);
  });

  it('lets a held item in at the version it is drawn at, not at a version no set has judged', () => {
    const objects = wall('brick', 20, 20);
    const late = objects[objects.length - 1];
    late.userData.lodTiersState = 'loading'; // its versions are still on their way
    const { lod, look, tick } = setup(objects);
    look(0, -12, 0);
    lod.holdNew(late);
    late.userData.lodTiersState = 'ready'; // they have attached
    tick(1);
    expect(tierOf(late)).toBe('full');
  });

  it('serves a selected item in the first pass, and a reset starts a first load again', () => {
    const objects = wall('brick', 20, 20);
    const selected = new Set([objects[0]]);
    const { lod, look, tick } = setup(objects, { selected });
    look(0, -12, 0);
    tick(1);
    expect(tierOf(objects[0])).toBe('full');
    tick(4);
    expect(lod.setCount()).toBe(1);
    lod.reset();
    expect(lod.setCount()).toBe(0);
    look(0, -40, 10);
    tick(1);
    const before = objects.map(tierOf);
    expect(objects.map(tierOf)).toEqual(before);
    tick(4);
    expect(lod.setCount()).toBe(1);
  });

  // #4208 (review): the hold must not take the selected item's first call on the cap, and the cap holds once released.
  it('keeps a selected item at full under the cap while the wall is held, and the cap holds once the wall is covered', () => {
    const objects = wall('brick', 20, 20);
    const selected = new Set([objects[objects.length - 1]]); // the far end of the wall
    const { lod, look, tick } = setup(objects, { selected });
    lod.setProtectNear(false);
    lod.setFullTriangleCap(24 * 1200); // room for about twenty of these bricks in full
    look(0, -12, 0);
    tick(1);
    expect(tierOf(objects[objects.length - 1])).toBe('full');
    tick(5); // the set job has finished and covered the wall
    expect(lod.setCount()).toBe(1);
    expect(tierOf(objects[objects.length - 1])).toBe('full'); // still first on the cap
    const others = objects.slice(0, -1);
    expect(tiersOf(others).has('full')).toBe(false); // the wall itself no longer fits, so it is on one reduced version
    expect(tiersOf(others).size).toBe(1);
  });

  it('works the sets out again after the layout changes and stands still', () => {
    const objects = wall('brick', 6, 6);
    const { lod, look, tick, place } = setup(objects);
    look(0, -14, 3);
    tick(3);
    expect(lod.setCount()).toBe(1);
    // A second wall is placed beside it.
    place(wall('stone', 6, 6, { x0: 10 }));
    tick(1); // changed this pass
    tick(2); // and unchanged since: the sets are found again
    expect(lod.setCount()).toBe(2);
  });

  it('leaves no trace on what the builder sees: no bundle id appears on a loose item, and each stays its own item', () => {
    const objects = wall('brick', 6, 6);
    const ids = objects.map((object) => object.userData.instanceId);
    const { look, tick } = setup(objects);
    look(0, -14, 3);
    tick(3);
    for (const object of objects) expect(object.userData.groupId).toBeUndefined();
    expect(objects.map((object) => object.userData.instanceId)).toEqual(ids);
    expect(objects.every((object) => object.parent !== null)).toBe(true);
  });
});

describe('The ring round the point looked at protects only what is big enough to tell apart (#5692)', () => {
  // One-metre bricks (radius about 0.87 m) on a 60 degree camera and an 844 px view: about 1,270 px at one metre,
  // so 14 px at about 90 m and 10 px at about 127 m.
  it('lets a wall beside the point looked at take the far version once its bricks are under 10 px', () => {
    const objects = wall('brick', 20, 20);
    const { look, tick } = setup(objects, { target: new THREE.Vector3(2, 0, 0) });
    look(2, -300, 150); // every brick about 4 px
    tick(4);
    expect(tiersOf(objects)).toEqual(new Set(['far']));
  });

  it('protects it again once the camera is near enough for the bricks to be 14 px, and keeps it down to 10', () => {
    const objects = wall('brick', 6, 6); // 36 bricks: fits the full budget whole (and, a small set, is judged by its whole size)
    const { look, tick } = setup(objects, { target: new THREE.Vector3(2, 0, 0) });
    look(2, -300, 150);
    tick(4);
    expect(tiersOf(objects).has('full')).toBe(false);
    look(2, -100, 20); // about 12 px: between the two sizes, and not protected before, so not yet
    tick(4);
    expect(tiersOf(objects).has('full')).toBe(false);
    look(2, -60, 20); // about 20 px
    tick(4);
    expect(tiersOf(objects)).toEqual(new Set(['full']));
    look(2, -100, 20); // back to about 12 px: protected before, so it stays
    tick(4);
    expect(tiersOf(objects)).toEqual(new Set(['full']));
    look(2, -300, 150);
    tick(4);
    expect(tiersOf(objects).has('full')).toBe(false);
  });

  it('does not count the small far side of the ring as protected when the mid version is capped', () => {
    // Two walls inside the ring, seen from far: neither is protected, so the cap sends the farther one to far whole.
    const a = wall('brick', 10, 10, { x0: -5, y: 0 });
    const b = wall('brick', 10, 10, { x0: -5, y: 8 });
    const objects = [...a, ...b];
    const { lod, look, tick } = setup(objects, { target: new THREE.Vector3(0, -1, 0) });
    look(0, -100, 30); // about 12 px: mid by size, the ring does not hold them
    tick(4);
    expect([[...tiersOf(a)], [...tiersOf(b)]]).toEqual([['mid'], ['mid']]);
    lod.setMidTriangleCap(50_000); // fits one wall's mid triangles
    tick(4);
    expect([[...tiersOf(a)], [...tiersOf(b)]]).toEqual([['mid'], ['far']]);
  });
});

describe('The mid version is capped by triangles, a set at a time (#5692)', () => {
  it('sends the farther of two walls to far whole when both do not fit, and keeps both when they do', () => {
    const near = wall('brick', 10, 10, { x0: 0, y: 0 });
    const farWall = wall('brick', 10, 10, { x0: 0, y: 60 });
    const objects = [...near, ...farWall];
    const { lod, look, tick } = setup(objects, { target: new THREE.Vector3(5, -300, 0) });
    look(0, -120, 60);
    tick(4);
    expect([[...tiersOf(near)], [...tiersOf(farWall)]]).toEqual([['mid'], ['mid']]);
    // Each wall is 100 bricks of 1,200 triangles; a cap that fits one wall's mid triangles only:
    lod.setMidTriangleCap(50_000);
    tick(4);
    expect([[...tiersOf(near)], [...tiersOf(farWall)]]).toEqual([['mid'], ['far']]);
    lod.setMidTriangleCap(1_000_000);
    tick(4);
    expect([[...tiersOf(near)], [...tiersOf(farWall)]]).toEqual([['mid'], ['mid']]);
  });
});

// #6117: a large wall is marked for batches of its own (src/build/batching.js cuts its batches by userData.batchSet),
// in the step that puts the new sets in use.
describe('A large wall is marked for batches of its own (#6117)', () => {
  it('marks every brick of a wall of 400 with its set, and leaves a wall of 100 and a lone brick unmarked', () => {
    const big = wall('brick', 20, 20);
    const small = wall('brick', 10, 10, { x0: 60 });
    const lone = brick('brick', 120, 0, 0);
    const objects = [...big, ...small, lone];
    const { look, tick } = setup(objects);
    look(0, -14, 3);
    tick(3);
    expect(BATCH_SET_MIN_MEMBERS).toBeGreaterThan(100);
    expect(BATCH_SET_MIN_MEMBERS).toBeLessThanOrEqual(400);
    const ids = new Set(big.map((object) => object.userData.batchSet));
    expect(ids.size).toBe(1);
    expect([...ids][0]).toBe(big[0].userData.lodSetId);
    expect(big[0].userData.lodSetId).toMatch(/^auto:i:brick-/); // named after a member, so it stays while the wall does
    for (const object of small) {
      expect(object.userData.lodSetId).toBeDefined(); // still a set for its version
      expect(object.userData.batchSet).toBeUndefined(); // but it shares the batch of its product
    }
    expect(lone.userData.batchSet).toBeUndefined();
  });

  it('keeps the mark, under the same name, when a product is placed elsewhere or taken off the wall', () => {
    const big = wall('brick', 20, 20);
    const objects = [...big];
    const { look, tick, place } = setup(objects);
    look(0, -14, 3);
    tick(3);
    const name = big[0].userData.batchSet;
    expect(name).toBeDefined();
    place([...wall('brick', 3, 3, { x0: -40 })]); // another, small wall: found before this one, it used to renumber it
    tick(4);
    expect(new Set(big.map((object) => object.userData.batchSet))).toEqual(new Set([name]));
    big[399].position.set(200, 0, 0); // the last brick dragged away
    big[399].updateMatrixWorld(true);
    tick(4);
    expect(big[399].userData.batchSet).toBeUndefined();
    expect(new Set(big.slice(0, 399).map((object) => object.userData.batchSet))).toEqual(new Set([name]));
  });

  const plain = (templateId) => ({ userData: { template: { templateId } } });
  it('counts by product: a bundle of many products, a few of each, is not marked; its one large run is', () => {
    const bricks = Array.from({ length: 5 }, () => plain('brick'));
    const chairs = Array.from({ length: 2 }, () => plain('chair'));
    const members = [...bricks, ...chairs];
    markBatchSets(members, new Map([['bundle', { members }]]), 4);
    expect(bricks.map((object) => object.userData.batchSet)).toEqual(Array(5).fill('bundle'));
    expect(chairs.map((object) => object.userData.batchSet)).toEqual([undefined, undefined]);
  });

  it('takes the mark away from what is no longer in a large set', () => {
    const bricks = Array.from({ length: 6 }, () => plain('brick'));
    markBatchSets(bricks, new Map([['a', { members: bricks }]]), 4);
    expect(bricks.every((object) => object.userData.batchSet === 'a')).toBe(true);
    markBatchSets(bricks, new Map([['a', { members: bricks.slice(0, 3) }]]), 4); // the set shrank below the size
    expect(bricks.every((object) => object.userData.batchSet === undefined)).toBe(true);
    markBatchSets(bricks, new Map([['a', { members: bricks.slice(0, 4) }]]), 4);
    expect(bricks.map((object) => object.userData.batchSet)).toEqual(['a', 'a', 'a', 'a', undefined, undefined]);
    markBatchSets(bricks, new Map(), 4); // a failed job gives no sets: nothing stays marked
    expect(bricks.every((object) => object.userData.batchSet === undefined)).toBe(true);
  });
});
