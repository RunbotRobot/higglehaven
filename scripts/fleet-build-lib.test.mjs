import { describe, it, expect } from 'vitest';
import buildSource from './fleet-build.mjs?raw';
import {
  FLEET_LANDLET_ID, FleetBuildError, assertLandletAllowed, assertPublishable, checkPlacements, chunk, idPrefix, idsToRemove, planWrites, readSpec,
  versionName, zoneCounts,
} from './fleet-build-lib.mjs';

// #5576 (leaf T of #5572): the refusals that keep one zone's script inside its own lines on the fleet's shared lándlet.
const SQUARE = [{ x: -10, y: -10 }, { x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }];
const BRICK = { dimensions: { width: 0.185, depth: 0.354, height: 0.111 }, metadata: {} };
const spec = (placements, extra = {}) => ({ zone: 'pilot', landletId: FLEET_LANDLET_ID, templateId: 'brick', placements, ...extra });

describe('zone names and ids', () => {
  it('prefixes every id with the zone', () => {
    expect(idPrefix('pilot')).toBe('fb-pilot-');
    expect(idPrefix('g1')).toBe('fb-g1-');
  });

  it('refuses a name that is not a plain zone code', () => {
    for (const bad of ['', 'Pilot', 'a-b', 'a_b', 'a b', '../x', 'waytoolongzonecode', undefined, 7]) {
      expect(() => idPrefix(bad)).toThrow(FleetBuildError);
    }
  });

  it('numbers placements in order, so a re-run places the same ids', () => {
    const read = readSpec(spec([{ x: 0, y: 0 }, { x: 1, y: 0, z: 0.5 }]));
    expect(read.placements.map((p) => p.instanceId)).toEqual(['fb-pilot-1', 'fb-pilot-2']);
    expect(read.placements[1]).toMatchObject({ x: 1, y: 0, z: 0.5, rotationX: 0, rotationY: 0, rotationZ: 0, landletId: FLEET_LANDLET_ID, templateId: 'brick' });
  });

  it('refuses an id that does not start with the zone prefix, or is only the prefix', () => {
    expect(() => readSpec(spec([{ id: 'fb-other-1', x: 0, y: 0 }]))).toThrow(/must start with "fb-pilot-"/);
    expect(() => readSpec(spec([{ id: 'some-other-product', x: 0, y: 0 }]))).toThrow(/must start with/);
    expect(() => readSpec(spec([{ id: 'fb-pilot-', x: 0, y: 0 }]))).toThrow(/must start with/);
    expect(() => readSpec(spec([{ id: 'fb-pilot2-1', x: 0, y: 0 }]))).toThrow(/must start with/);
  });

  it('refuses a repeated id, a missing field and a number that is not one', () => {
    expect(() => readSpec(spec([{ id: 'fb-pilot-a', x: 0, y: 0 }, { id: 'fb-pilot-a', x: 1, y: 0 }]))).toThrow(/used twice/);
    expect(() => readSpec(spec([]))).toThrow(/no placements/);
    expect(() => readSpec({ ...spec([{ x: 0, y: 0 }]), templateId: undefined })).toThrow(/templateId/);
    expect(() => readSpec({ ...spec([{ x: 0, y: 0 }]), landletId: '' })).toThrow(/landletId/);
    expect(() => readSpec(spec([{ x: 'a', y: 0 }]))).toThrow(/x is not a number/);
    expect(() => readSpec(spec([{ x: 0, y: Infinity }]))).toThrow(/y is not a number/);
    expect(() => readSpec(spec([{ x: 0, y: 0, scale: 0 }]))).toThrow(/scale/);
  });
});

describe('which lándlet', () => {
  it('writes only to the fleet lot on the live site, any lándlet on a local server', () => {
    expect(() => assertLandletAllowed(FLEET_LANDLET_ID, { isLocal: false })).not.toThrow();
    expect(() => assertLandletAllowed('starter-landlet', { isLocal: false })).toThrow(/only writes to central-mosaic-012/);
    expect(() => assertLandletAllowed('starter-landlet', { isLocal: true })).not.toThrow();
  });
});

describe('placements are checked before the first write', () => {
  const context = { landlet: { polygon: SQUARE }, levels: [], template: BRICK };

  it('lets placements inside the outline and the height range through', () => {
    const { placements } = readSpec(spec([{ x: 0, y: 0, z: 0.0555 }, { x: 9.5, y: 9.5, z: 4.9 }]));
    expect(() => checkPlacements(placements, context)).not.toThrow();
  });

  it('refuses the whole run and lists the offenders, outline and height alike', () => {
    const { placements } = readSpec(spec([{ x: 0, y: 0 }, { x: 11, y: 0 }, { x: 0, y: 0, z: 6 }, { x: 0, y: -12 }]));
    let message = '';
    try { checkPlacements(placements, context); } catch (error) { message = error.message; }
    expect(message).toMatch(/3 placement\(s\) refused, nothing was written/);
    expect(message).toContain('fb-pilot-2: (11, 0) is outside the lándlet');
    expect(message).toContain('fb-pilot-3: z 6 is outside the height range');
    expect(message).toContain('fb-pilot-4');
    expect(message).not.toContain('fb-pilot-1:');
  });

  it('allows what a bought level allows, as the server does', () => {
    const { placements } = readSpec(spec([{ x: 0, y: 0, z: 12 }]));
    expect(() => checkPlacements(placements, context)).toThrow(/height range/);
    expect(() => checkPlacements(placements, { ...context, levels: [1] })).not.toThrow();
  });

  it('refuses when the template cannot be read, rather than guessing', () => {
    const { placements } = readSpec(spec([{ x: 0, y: 0 }]));
    expect(() => checkPlacements(placements, { ...context, template: null })).toThrow(/template could not be read/);
  });

  it('holds a lándlet with no usable outline to the square alone, as the server does', () => {
    const bare = { ...context, landlet: { polygon: [] } };
    const inside = readSpec(spec([{ x: 15, y: 0 }])).placements;
    const outside = readSpec(spec([{ x: 16, y: 0 }])).placements;
    expect(() => checkPlacements(inside, bare)).not.toThrow();
    expect(() => checkPlacements(outside, bare)).toThrow(/outside the lándlet's outline/);
  });
});

describe('a re-run places nothing twice', () => {
  const { placements } = readSpec(spec([{ x: 1, y: 2, z: 0.0555 }, { x: 2, y: 2, z: 0.0555 }, { x: 3, y: 2, z: 0.0555 }]));
  const standing = (placement, extra = {}) => ({ ...placement, updatedAt: '2026-12-23T00:00:00.000Z', ...extra });

  it('creates what is new, leaves what stands as specified, and moves the rest with the updatedAt it saw', () => {
    const plan = planWrites(placements, [standing(placements[0]), standing(placements[1], { x: 2.5 })]);
    expect(plan.create.map((p) => p.instanceId)).toEqual(['fb-pilot-3']);
    expect(plan.unchanged).toBe(1);
    expect(plan.update).toHaveLength(1);
    expect(plan.update[0]).toMatchObject({ instanceId: 'fb-pilot-2', x: 2, expectedUpdatedAt: '2026-12-23T00:00:00.000Z' });
  });

  it('places nothing at all the second time', () => {
    const plan = planWrites(placements, placements.map((p) => standing(p)));
    expect(plan).toEqual({ create: [], update: [], unchanged: 3 });
  });
});

describe('batches and removal', () => {
  it('sends at most 100 at a time', () => {
    const list = Array.from({ length: 250 }, (_, i) => i);
    expect(chunk(list).map((part) => part.length)).toEqual([100, 100, 50]);
    expect(chunk([])).toEqual([]);
  });

  it('removes only the zone\'s own prefix, whatever else the draft holds', () => {
    const draft = ['fb-pilot-1', 'fb-pilot-2', 'fb-pilot2-1', 'fb-bay-1', 'draft-tree', 'abc-123', 'fb-pilot'].map((instanceId) => ({ instanceId }));
    expect(idsToRemove('pilot', draft)).toEqual(['fb-pilot-1', 'fb-pilot-2']);
    expect(() => idsToRemove('Pilot', draft)).toThrow(FleetBuildError);
  });
});

describe('publishing (#5611)', () => {
  it('counts what the draft holds by zone before anything is published', () => {
    const draft = ['fb-pilot-1', 'fb-pilot-2', 'fb-bay-1', 'abc-123', 'fb-'].map((instanceId) => ({ instanceId }));
    expect([...zoneCounts(draft)]).toEqual([['pilot', 2], ['bay', 1], ['other', 2]]);
  });

  it('refuses an empty draft and a bad version name', () => {
    expect(() => assertPublishable([])).toThrow(/nothing to publish/);
    expect(() => assertPublishable([{ instanceId: 'fb-a-1' }])).not.toThrow();
    expect(() => versionName('   ')).toThrow(/empty/);
    expect(() => versionName('x'.repeat(101))).toThrow(/longer than 100/);
    expect(versionName(undefined, new Date('2026-12-23T20:45:30Z'))).toBe('Fleet build 2026-12-23 20:45Z');
    expect(versionName('  The arcade  ')).toBe('The arcade');
  });
});

describe('the command', () => {
  it('can never write anywhere but the lot it is checked against, and never uses the draft replacement or a version restore', () => {
    // the only writes to a lándlet's own routes are the two that publish (#5611): save a version, activate it; never the draft
    const landletWrites = buildSource.match(/call\('(?:PUT|POST|DELETE|PATCH)', `\/landlets\/[^`]*`/g) ?? [];
    expect(landletWrites.length).toBe(2);
    expect(landletWrites.every((write) => /\/versions(\/|`)/.test(write) && !/\/draft/.test(write))).toBe(true);
    expect(buildSource).not.toMatch(/archived-versions|\/restore/); // a restore of an old version is never offered
    expect(buildSource).not.toMatch(/call\('PUT'/);
    expect(buildSource).toMatch(/assertLandletAllowed\(spec\.landletId/);
    expect(buildSource).toMatch(/assertLandletAllowed\(landletId/);
    expect(buildSource).toMatch(/\/instances\/batch/);
  });
});
