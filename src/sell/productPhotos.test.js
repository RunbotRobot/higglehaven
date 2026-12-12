import { describe, it, expect } from 'vitest';
import { fitWithin, movedOrder } from './productPhotos.js';

describe('product photos (#5286)', () => {
  it('shrinks the long side to 1280 and keeps the shape', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1280, height: 960 });
    expect(fitWithin(3000, 4000)).toEqual({ width: 960, height: 1280 });
  });
  it('never enlarges a small picture and never returns a zero side', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(100000, 10)).toEqual({ width: 1280, height: 1 });
  });
  it('moves a photo one place and leaves the ends alone', () => {
    expect(movedOrder(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(movedOrder(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    const ids = ['a', 'b'];
    expect(movedOrder(ids, 0, -1)).toBe(ids);
    expect(movedOrder(ids, 1, 1)).toBe(ids);
  });
});
