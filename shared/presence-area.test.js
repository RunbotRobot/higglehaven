import { describe, expect, it } from 'vitest';
import { presenceReadAreaIds, presenceAreaId, presenceCellId, isPresenceCellId, PRESENCE_CELL_M } from './presence-area.js';

describe('the area a person is present in (#5500)', () => {
  it('is the lándlet they stand on, of any status, and otherwise a cell of the ground', () => {
    expect(presenceAreaId({ landletId: 'greenbelt-12', status: 'greenbelt' }, 5, 5)).toBe('greenbelt-12');
    expect(presenceAreaId({ landletId: 'claimed-1', status: 'claimed' }, 5, 5)).toBe('claimed-1');
    expect(presenceAreaId(null, 5, 5)).toBe('cell:0:0');
    expect(presenceAreaId(undefined, -1, 130)).toBe('cell:-1:2');
  });

  it('names a cell the same for everyone in it, and a different one across its edge', () => {
    expect(presenceCellId(0, 0)).toBe(presenceCellId(PRESENCE_CELL_M - 0.01, PRESENCE_CELL_M - 0.01));
    expect(presenceCellId(PRESENCE_CELL_M, 0)).not.toBe(presenceCellId(0, 0));
    expect(presenceCellId(-0.01, 0)).toBe('cell:-1:0');
  });

  it('has no cell for a position that is not a number', () => {
    expect(presenceCellId(NaN, 0)).toBeNull();
    expect(presenceAreaId(null, Infinity, 0)).toBeNull();
  });

  it('recognises only a well-formed cell id, so an arbitrary string is never taken as one', () => {
    expect(isPresenceCellId('cell:3:-2')).toBe(true);
    for (const bad of ['cell:', 'cell:a:b', 'cell:1:2:3', 'Cell:1:2', 'cell:1', 'greenbelt-1', 'cell:1234567:0', '', null, 5]) {
      expect(isPresenceCellId(bad)).toBe(false);
    }
  });
});

describe('the areas read for a person (#5500)', () => {
  it('is the cell and its eight neighbours on open ground', () => {
    const ids = presenceReadAreaIds('cell:0:0');
    expect(ids).toHaveLength(9);
    expect(ids).toContain('cell:0:0');
    expect(ids).toContain('cell:-1:1');
    expect(ids).toContain('cell:1:-1');
    expect(ids).not.toContain('cell:2:0');
  });

  it('is only itself on a lándlet', () => {
    expect(presenceReadAreaIds('greenbelt-12')).toEqual(['greenbelt-12']);
  });
});
