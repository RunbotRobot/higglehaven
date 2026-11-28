// #4702: the bounds on a product's size, read by the Confirm dimensions step, the resize panel and the Worker.
import { describe, expect, it } from 'vitest';
import { MIN_PRODUCT_SIDE_M, MAX_PRODUCT_SIDE_M, productSizeProblem, dimensionsProblem } from '../shared/model-limits.js';

describe('product size limits (#4702)', () => {
  it('accepts every real product size, including the smallest board and a 100 m wall', () => {
    expect(productSizeProblem(0.038, 'width')).toBeNull();
    expect(productSizeProblem(100, 'width')).toBeNull();
    expect(productSizeProblem(MIN_PRODUCT_SIDE_M, 'width')).toBeNull();
    expect(productSizeProblem(MAX_PRODUCT_SIDE_M, 'width')).toBeNull();
  });
  it('names the limit in metres or millimetres', () => {
    expect(productSizeProblem(1e9, 'width')).toBe('The width can be at most 1,000 m.');
    expect(productSizeProblem(1e-7, 'height')).toBe('The height must be at least 1 mm.');
  });
  it('reports the first side that is out of bounds, and nothing for sizes that are not numbers yet', () => {
    expect(dimensionsProblem({ width: 1, depth: 5000, height: 1 })).toBe('The depth can be at most 1,000 m.');
    expect(dimensionsProblem({ width: 1, depth: 1, height: 1 })).toBeNull();
    expect(productSizeProblem(Number.NaN, 'width')).toBeNull();
  });
});
