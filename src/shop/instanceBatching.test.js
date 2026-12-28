// #3400: the pure batching rules.
import { describe, expect, it } from 'vitest';
import { MIN_BATCH_SIZE, SHOP_BATCH_CELL_M, batchKey, groupPlacements, handleForInstanceHit, placementTopZ, placementUserData } from './instanceBatching.js';

const brick = { templateId: 'brick', modelUrl: '/m/brick.glb', metadata: {} };
const chair = { templateId: 'chair', modelUrl: '/m/chair.glb', metadata: {} };
const floor = { templateId: 'floor', modelUrl: '/m/floor.glb', metadata: { flooring: true } };
const crate = { templateId: 'crate', modelUrl: null, metadata: {} };
const templates = { brick, chair, floor, crate };
const templateFor = (id) => templates[id];
const place = (id, templateId, extra = {}) => ({ instanceId: id, templateId, ...extra });

describe('batchKey', () => {
  it('is the same for placements that look identical', () => {
    expect(batchKey(place('a', 'brick'), brick)).toBe(batchKey(place('b', 'brick', { x: 5, rotationZ: 1 }), brick));
  });

  it('separates different templates and different scales', () => {
    expect(batchKey(place('a', 'brick'), brick)).not.toBe(batchKey(place('b', 'chair'), chair));
    expect(batchKey(place('a', 'brick'), brick)).not.toBe(batchKey(place('b', 'brick', { scale: 2 }), brick));
    expect(batchKey(place('a', 'brick'), brick)).toBe(batchKey(place('b', 'brick', { scale: 1 }), brick));
  });

  it('is null for anything that must keep its own mesh', () => {
    expect(batchKey(place('a', 'brick', { crop: { x: 0.2 } }), brick)).toBeNull();
    expect(batchKey(place('a', 'floor'), floor)).toBeNull();
    expect(batchKey(place('a', 'crate'), crate)).toBeNull();
    expect(batchKey(place('a', 'brick', { isCommunitySign: true }), brick)).toBeNull();
    expect(batchKey(place('a', 'brick', { isCommunityCalendar: true }), brick)).toBeNull();
    expect(batchKey(place('a', 'brick'), { ...brick, metadata: { extensible: { x: { minM: 0.05 } } } })).toBeNull();
    expect(batchKey(place('a', 'ghost'), undefined)).toBeNull();
    expect(batchKey(null, brick)).toBeNull();
  });

  it('treats an empty crop as uncropped', () => {
    expect(batchKey(place('a', 'brick', { crop: {} }), brick)).not.toBeNull();
    expect(batchKey(place('a', 'brick', { crop: null }), brick)).not.toBeNull();
  });
});

describe('groupPlacements', () => {
  it('groups identical placements in file order and keeps the rest as singles in file order', () => {
    const wall = Array.from({ length: 6 }, (_, i) => place(`b${i}`, 'brick'));
    const input = [wall[0], place('c1', 'chair'), wall[1], place('f1', 'floor'), wall[2], wall[3], wall[4], place('s1', 'brick', { isCommunitySign: true }), wall[5]];
    const { batches, singles } = groupPlacements(input, templateFor);
    expect([...batches.values()]).toHaveLength(1);
    expect([...batches.values()][0].map((p) => p.instanceId)).toEqual(['b0', 'b1', 'b2', 'b3', 'b4', 'b5']);
    expect(singles.map((p) => p.instanceId)).toEqual(['c1', 'f1', 's1']);
  });

  it('puts a group below the minimum back into singles, keeping file order', () => {
    const input = Array.from({ length: MIN_BATCH_SIZE - 1 }, (_, i) => place(`c${i}`, 'chair'));
    const { batches, singles } = groupPlacements(input, templateFor);
    expect(batches.size).toBe(0);
    expect(singles.map((p) => p.instanceId)).toEqual(input.map((p) => p.instanceId));
  });

  it('every placement lands in exactly one place', () => {
    const input = [
      ...Array.from({ length: 5 }, (_, i) => place(`b${i}`, 'brick')),
      ...Array.from({ length: 2 }, (_, i) => place(`c${i}`, 'chair')),
      place('x', 'brick', { crop: { z: 0.1 } }),
    ];
    const { batches, singles } = groupPlacements(input, templateFor);
    const ids = [...[...batches.values()].flat(), ...singles].map((p) => p.instanceId).sort();
    expect(ids).toEqual(input.map((p) => p.instanceId).sort());
  });

  it('tolerates empty and missing input', () => {
    expect(groupPlacements([], templateFor)).toEqual({ batches: new Map(), singles: [] });
    expect(groupPlacements(undefined, templateFor)).toEqual({ batches: new Map(), singles: [] });
  });
});

describe('groupPlacements split by ground cell (#5904)', () => {
  // A row of bricks along x, one every metre from `from`, on the line y.
  const row = (prefix, from, count, y = 1) => Array.from({ length: count }, (_, i) => place(`${prefix}${i}`, 'brick', { x: from + i, y }));

  it('with no cell size it is one batch a product, as before', () => {
    const instances = row('a', 0, 20);
    const { batches, singles } = groupPlacements(instances, templateFor, 2);
    expect([...batches.values()]).toEqual([instances]);
    expect(singles).toEqual([]);
  });

  it('one batch a cell, each holding the placements that stand in it, in file order', () => {
    const instances = row('a', 0, 24); // x 0 to 23 with 8 m cells: three cells of eight
    const { batches, singles } = groupPlacements(instances, templateFor, 2, 8);
    expect(batches.size).toBe(3);
    expect([...batches.values()].map((members) => members.map((m) => m.instanceId))).toEqual([
      instances.slice(0, 8).map((m) => m.instanceId), instances.slice(8, 16).map((m) => m.instanceId), instances.slice(16).map((m) => m.instanceId),
    ]);
    expect(singles).toEqual([]);
    // Every key is its own, and still says which product it is.
    const keys = [...batches.keys()];
    expect(new Set(keys).size).toBe(3);
    for (const key of keys) expect(key.startsWith(batchKey(instances[0], brick))).toBe(true);
  });

  it('cells are square on the ground: y splits as x does, and negative coordinates fall in their own cells', () => {
    const instances = [...row('a', -8, 8, -3), ...row('b', 0, 8, -3), ...row('c', 0, 8, 5), ...row('d', 0, 8, 13)];
    const { batches } = groupPlacements(instances, templateFor, 2, 8);
    expect([...batches.values()].map((members) => members[0].instanceId[0]).sort()).toEqual(['a', 'b', 'c', 'd']);
    for (const members of batches.values()) expect(new Set(members.map((m) => m.instanceId[0])).size).toBe(1);
  });

  it('a product that stands in one cell keeps its plain key (nothing to split)', () => {
    const instances = row('a', 0, 6);
    const { batches } = groupPlacements(instances, templateFor, 2, 8);
    expect([...batches.keys()]).toEqual([batchKey(instances[0], brick)]);
  });

  it('cells too thin to batch share one batch of leftovers, in file order, so nothing goes back to a mesh of its own', () => {
    // Three in the first cell, one in each of three more: with a minimum of 3 the three strays batch together.
    const instances = [place('a0', 'brick', { x: 1, y: 1 }), place('s0', 'brick', { x: 9, y: 1 }), place('a1', 'brick', { x: 2, y: 1 }), place('s1', 'brick', { x: 17, y: 1 }), place('a2', 'brick', { x: 3, y: 1 }), place('s2', 'brick', { x: 25, y: 1 })];
    const { batches, singles } = groupPlacements(instances, templateFor, 3, 8);
    expect(singles).toEqual([]);
    expect([...batches.values()].map((members) => members.map((m) => m.instanceId))).toEqual([['a0', 'a1', 'a2'], ['s0', 's1', 's2']]);
  });

  it('only leftovers too few to batch at all become singles, and every placement still lands in exactly one place', () => {
    const instances = [...row('a', 0, 8), place('s0', 'brick', { x: 30, y: 1 }), place('chair0', 'chair', { x: 2, y: 2 }), ...row('b', 8, 8)];
    const { batches, singles } = groupPlacements(instances, templateFor, 3, 8);
    expect(singles.map((m) => m.instanceId)).toEqual(['s0', 'chair0']);
    const seen = [...[...batches.values()].flat(), ...singles].map((m) => m.instanceId).sort();
    expect(seen).toEqual(instances.map((m) => m.instanceId).sort());
  });

  it('a placement with no position counts as standing at the origin', () => {
    const instances = [place('a', 'brick'), place('b', 'brick', { x: 1, y: 1 }), place('c', 'brick', { x: 9, y: 1 }), place('d', 'brick', { x: 10, y: 1 })];
    const { batches } = groupPlacements(instances, templateFor, 2, 8);
    expect([...batches.values()].map((members) => members.map((m) => m.instanceId))).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('Shop splits by eight metres', () => {
    expect(SHOP_BATCH_CELL_M).toBe(8);
  });
});

describe('placementUserData (#3401)', () => {
  it('carries every field a placed object exposes, with the same defaults', () => {
    expect(placementUserData(place('a', 'brick'), brick)).toEqual({
      instanceId: 'a', template: brick, crop: {}, scale: 1,
      isCommunitySign: false, isCommunityCalendar: false, signStyle: null, groupId: null, bundleId: null, label: null,
    });
  });

  it('copies what the instance sets, reading either instanceId or id', () => {
    const data = placementUserData(
      { id: 'row-9', templateId: 'brick', crop: { x: 0.5 }, scale: 2, isCommunitySign: true, groupId: 'g', bundleId: 'b', label: 'L' },
      brick,
    );
    expect(data).toMatchObject({ instanceId: 'row-9', crop: { x: 0.5 }, scale: 2, isCommunitySign: true, groupId: 'g', bundleId: 'b', label: 'L' });
  });

  it('gives each placement its own crop object', () => {
    const instance = place('a', 'brick', { crop: { x: 1 } });
    const data = placementUserData(instance, brick);
    data.crop.x = 9;
    expect(instance.crop.x).toBe(1);
  });
});

describe('placementTopZ (#3402)', () => {
  const dims = { width: 2, depth: 2, height: 4 };
  it('reaches half the height above the centre when upright or turned about the vertical axis', () => {
    expect(placementTopZ(10, 0, 0, dims)).toBe(12);
    expect(placementTopZ(10, undefined, undefined, dims)).toBe(12);
  });
  it('uses half the diagonal when tilted, never less than the upright reach', () => {
    const tilted = placementTopZ(10, 0.3, 0, dims);
    expect(tilted).toBeCloseTo(10 + 0.5 * Math.hypot(2, 2, 4));
    expect(tilted).toBeGreaterThanOrEqual(placementTopZ(10, 0, 0, dims));
  });
});

describe('handleForInstanceHit (#3402)', () => {
  const handles = [{ id: 'a' }, { id: 'b' }];
  it('maps an instance index to its placement handle', () => {
    expect(handleForInstanceHit(handles, 1)).toBe(handles[1]);
    expect(handleForInstanceHit(handles, 0)).toBe(handles[0]);
  });
  it('is null for no handle list, a missing instance id or an out-of-range index', () => {
    expect(handleForInstanceHit(undefined, 0)).toBeNull();
    expect(handleForInstanceHit(handles, undefined)).toBeNull();
    expect(handleForInstanceHit(handles, 5)).toBeNull();
    expect(handleForInstanceHit(handles, 0.5)).toBeNull();
  });
});
