// #5027 (slice 4): a fresh catalog placement stands as its seller set; a copy keeps its own rotation; nothing is applied later.
import { describe, expect, it } from 'vitest';
import { placementRotation } from './placementRotation.js';

const lyingAvatar = { metadata: { orientation: { rotationX: Math.PI / 2, rotationZ: 0.5 } } };

describe('placementRotation (#5027)', () => {
  it('gives a fresh placement the angles the seller set, a missing angle being 0', () => {
    expect(placementRotation(lyingAvatar)).toEqual({ rotationX: Math.PI / 2, rotationY: 0, rotationZ: 0.5 });
    expect(placementRotation(lyingAvatar, { crop: { x: 1 }, scale: 2 })).toEqual({ rotationX: Math.PI / 2, rotationY: 0, rotationZ: 0.5 });
  });
  it('stands a product with no orientation upright, as every item was before', () => {
    expect(placementRotation({})).toEqual({ rotationX: 0, rotationY: 0, rotationZ: 0 });
    expect(placementRotation({ metadata: {} })).toEqual({ rotationX: 0, rotationY: 0, rotationZ: 0 });
    expect(placementRotation(null)).toEqual({ rotationX: 0, rotationY: 0, rotationZ: 0 });
  });
  it('keeps a copy as it is: any rotation in the overrides means paste or duplicate, and the product is not applied again', () => {
    expect(placementRotation(lyingAvatar, { rotationZ: 1 })).toEqual({ rotationX: 0, rotationY: 0, rotationZ: 1 });
    expect(placementRotation(lyingAvatar, { rotationX: 0, rotationY: 0, rotationZ: 0 })).toEqual({ rotationX: 0, rotationY: 0, rotationZ: 0 });
  });
  it('ignores a stored angle that is not a number', () => {
    expect(placementRotation({ metadata: { orientation: { rotationX: 'x', rotationY: null, rotationZ: Infinity } } })).toEqual({ rotationX: 0, rotationY: 0, rotationZ: 0 });
  });
  it('is a function of the product as it is now: a later change touches only items placed after it', () => {
    const product = { metadata: { orientation: { rotationX: 1 } } };
    const placedBefore = placementRotation(product);
    product.metadata.orientation = { rotationX: 2 };
    expect(placedBefore.rotationX).toBe(1); // the placed item's own copy does not follow the product
    expect(placementRotation(product).rotationX).toBe(2);
  });
});
