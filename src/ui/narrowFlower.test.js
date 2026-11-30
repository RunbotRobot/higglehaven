import { describe, it, expect } from 'vitest';
import { narrowVariantFromSearch } from './narrowFlower.js';

describe('narrow flower variants (#4891)', () => {
  it('reads the switch from the address', () => {
    expect(narrowVariantFromSearch('?narrow=grid')).toBe('grid');
    expect(narrowVariantFromSearch('?x=1&narrow=leave')).toBe('leave');
  });
  it('ignores anything else', () => {
    expect(narrowVariantFromSearch('')).toBeNull();
    expect(narrowVariantFromSearch('?narrow=')).toBeNull();
    expect(narrowVariantFromSearch('?narrow=toString')).toBeNull();
    expect(narrowVariantFromSearch('?narrow=nope')).toBeNull();
  });
});
