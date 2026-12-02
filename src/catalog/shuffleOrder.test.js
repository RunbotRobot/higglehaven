import { describe, it, expect } from 'vitest';
import { newShuffleSeed, shuffleKey, shuffledIds } from './shuffleOrder.js';

const ids = Array.from({ length: 200 }, (_, i) => `template-${String(i).padStart(4, '0')}`);

describe('shuffledIds (#5028)', () => {
  it('is a permutation: every product once, none dropped', () => {
    const out = shuffledIds(ids, 12345);
    expect(out).toHaveLength(ids.length);
    expect(new Set(out)).toEqual(new Set(ids));
  });
  it('is the same for the same seed and different for another', () => {
    expect(shuffledIds(ids, 7)).toEqual(shuffledIds(ids, 7));
    expect(shuffledIds(ids, 7)).not.toEqual(shuffledIds(ids, 8));
  });
  it('is not alphabetical, and the first ten differ between openings', () => {
    const a = shuffledIds(ids, 1);
    const b = shuffledIds(ids, 2);
    expect(a).not.toEqual([...ids]);
    expect(a.slice(0, 10)).not.toEqual(b.slice(0, 10));
  });
  it('gives every product a fair chance of the first place across seeds', () => {
    const firsts = new Set();
    for (let seed = 1; seed <= 400; seed += 1) firsts.add(shuffledIds(ids, seed)[0]);
    expect(firsts.size).toBeGreaterThan(80); // about 200 * (1 - e^-2) = 173 expected
  });
  it('a product added mid-opening does not move the others', () => {
    const before = shuffledIds(ids, 99);
    const after = shuffledIds([...ids, 'template-new'], 99).filter((id) => id !== 'template-new');
    expect(after).toEqual(before);
  });
  it('keys are unsigned 32-bit and the seed is too', () => {
    const key = shuffleKey('abc', 4294967295);
    expect(Number.isInteger(key) && key >= 0 && key < 2 ** 32).toBe(true);
    const seed = newShuffleSeed();
    expect(Number.isInteger(seed) && seed >= 0 && seed < 2 ** 32).toBe(true);
  });
});
