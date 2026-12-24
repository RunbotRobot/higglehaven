import { describe, expect, it } from 'vitest';
import { instanceDiffersFromSnapshot } from './snapshotDiff.js';

const placed = (over = {}) => ({
  instanceId: 'a', landletId: 'l', templateId: 't', x: 1, y: 2, z: 0, rotationX: 0, rotationY: 0, rotationZ: 0.5,
  label: null, crop: null, scale: 1, isCommunitySign: false, isCommunityCalendar: false, signStyle: null, groupId: null, bundleId: null, ...over,
});

describe('which products an Undo has to save (#5594)', () => {
  it('a product the snapshot leaves as it stands is not saved again', () => {
    expect(instanceDiffersFromSnapshot(placed(), placed())).toBe(false);
    // What a restore does not put back on a surviving mesh is not a reason to save it.
    expect(instanceDiffersFromSnapshot(placed({ label: 'now' }), placed({ label: 'then' }))).toBe(false);
    expect(instanceDiffersFromSnapshot(placed({ groupId: 'g1' }), placed({ groupId: null }))).toBe(false);
    // A snapshot from before a field existed reads as the default.
    expect(instanceDiffersFromSnapshot(placed(), placed({ scale: undefined, isCommunitySign: undefined, signStyle: undefined }))).toBe(false);
  });

  it('a moved, turned, resized, trimmed or re-flagged product is', () => {
    for (const over of [
      { x: 1.1 }, { y: 0 }, { z: 3 }, { rotationX: 0.1 }, { rotationY: 0.1 }, { rotationZ: 0 }, { scale: 2 },
      { crop: { minX: 0, maxX: 0.5 } }, { isCommunitySign: true }, { isCommunityCalendar: true }, { signStyle: { font: 'round' } },
    ]) {
      expect(instanceDiffersFromSnapshot(placed(), placed(over)), JSON.stringify(over)).toBe(true);
    }
    expect(instanceDiffersFromSnapshot(placed({ crop: { minX: 0, maxX: 0.5 } }), placed({ crop: { minX: 0, maxX: 0.5 } }))).toBe(false);
  });
});
