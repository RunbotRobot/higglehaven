// #5867: an avatar made from a picture is offered at a person's height.
import { describe, it, expect } from 'vitest';
import { scaledToPersonHeight, AVATAR_PERSON_HEIGHT_M } from './avatarDefaultSize.js';

describe('an avatar made from a picture is offered at a person\'s height (#5867)', () => {
  it('scales a three-foot model to 1.7 m and keeps its proportions', () => {
    const made = { width: 0.2, depth: 0.5, height: 0.914 }; // three feet tall, arms along depth
    const offered = scaledToPersonHeight(made);
    expect(offered.height).toBeCloseTo(AVATAR_PERSON_HEIGHT_M, 6);
    expect(offered.width / offered.height).toBeCloseTo(made.width / made.height, 6);
    expect(offered.depth / offered.height).toBeCloseTo(made.depth / made.height, 6);
    expect(made.height).toBe(0.914); // the measured size is not touched
  });

  it('scales a too-tall model down too, and takes another height when asked', () => {
    expect(scaledToPersonHeight({ width: 1, depth: 1, height: 4 }).height).toBeCloseTo(1.7, 6);
    expect(scaledToPersonHeight({ width: 1, depth: 1, height: 4 }, 1).depth).toBeCloseTo(0.25, 6);
  });

  it('leaves a model with no usable height as it was', () => {
    const odd = { width: 1, depth: 1, height: 0 };
    expect(scaledToPersonHeight(odd)).toBe(odd);
    expect(scaledToPersonHeight(null)).toBe(null);
  });
});
