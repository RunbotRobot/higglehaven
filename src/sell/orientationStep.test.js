import { describe, expect, it } from 'vitest';
import { nextOrientation, metadataWithNextOrientation } from './orientationStep.js';

describe('nextOrientation (#5027)', () => {
  it('turns an unset product a quarter about X', () => {
    expect(nextOrientation(undefined)).toEqual({ rotationX: Math.PI / 2, rotationY: 0, rotationZ: 0 });
  });
  it('comes back to exactly upright after four taps', () => {
    let m = {};
    for (let i = 0; i < 4; i++) m = metadataWithNextOrientation(m);
    expect(m.orientation.rotationX).toBe(0);
  });
  it('keeps the other angles and the rest of the metadata', () => {
    const out = metadataWithNextOrientation({ leanTarget: 1, orientation: { rotationX: Math.PI / 2, rotationY: 0.5, rotationZ: -0.25 } });
    expect(out.leanTarget).toBe(1);
    expect(out.orientation).toEqual({ rotationX: Math.PI, rotationY: 0.5, rotationZ: -0.25 });
  });
  it('treats junk as zero', () => {
    expect(nextOrientation({ orientation: { rotationX: 'x', rotationY: null } })).toEqual({ rotationX: Math.PI / 2, rotationY: 0, rotationZ: 0 });
  });
});

import { saveableOrientation } from './orientationStep.js';
describe('saveableOrientation (#5277)', () => {
  it('keeps each angle inside one full turn and lands float noise on exactly 0', () => {
    expect(saveableOrientation({ rotationX: 1e-12, rotationY: -1e-12, rotationZ: 0.5 })).toEqual({ rotationX: 0, rotationY: 0, rotationZ: 0.5 });
    expect(saveableOrientation({ rotationX: 100, rotationY: -100, rotationZ: 3 })).toEqual({ rotationX: Math.PI * 2, rotationY: -Math.PI * 2, rotationZ: 3 });
  });
  it('turns anything that is not a number into 0 and accepts nothing', () => {
    expect(saveableOrientation({ rotationX: NaN, rotationY: undefined, rotationZ: 'a' })).toEqual({ rotationX: 0, rotationY: 0, rotationZ: 0 });
    expect(saveableOrientation()).toEqual({ rotationX: 0, rotationY: 0, rotationZ: 0 });
  });
});
