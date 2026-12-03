import { describe, it, expect } from 'vitest';
import { chooseSignFace, writingArea, wrapText, flowNotes } from './signSurfaceLayout.js';

const box = (x, y, z) => ({ min: { x: -x / 2, y: -y / 2, z: -z / 2 }, max: { x: x / 2, y: y / 2, z: z / 2 } });
const measure = (s) => s.length; // one unit per character

describe('chooseSignFace (#5026)', () => {
  it('takes the largest upright face, on the + side of its axis', () => {
    const wide = chooseSignFace(box(2, 0.1, 1)); // a whiteboard: wide in x, thin in y
    expect(wide.normal).toEqual({ x: 0, y: 1, z: 0 });
    expect(wide.width).toBe(2);
    expect(wide.height).toBe(1);
    expect(wide.centre.y).toBeCloseTo(0.05);
    const side = chooseSignFace(box(0.1, 2, 1));
    expect(side.normal).toEqual({ x: 1, y: 0, z: 0 });
    expect(side.width).toBe(2);
  });
  it('gives nothing for an item too small to write on', () => {
    expect(chooseSignFace(box(0.1, 0.1, 0.1))).toBeNull();
  });
  it('leaves a margin all round', () => {
    const area = writingArea({ width: 2, height: 1 });
    expect(area.width).toBeLessThan(2);
    expect(area.height).toBeLessThan(1);
    expect(area.width / 2).toBeCloseTo(area.height / 1);
  });
});

describe('wrapText', () => {
  it('wraps on words and breaks a word longer than a line', () => {
    expect(wrapText('aa bb cc dd', 5, measure)).toEqual(['aa bb', 'cc dd']);
    expect(wrapText('abcdefghij', 4, measure)).toEqual(['abcd', 'efgh', 'ij']);
  });
  it('gives no lines for blank text', () => {
    expect(wrapText('   ', 5, measure)).toEqual([]);
  });
});

describe('flowNotes', () => {
  it('puts the newest note first', () => {
    const lines = flowNotes(['old note', 'new note'], 20, 10, measure);
    expect(lines.map((l) => l.text)).toEqual(['new note', 'old note']);
  });
  it('stops when the next note does not fit and cuts a long one with an ellipsis', () => {
    const lines = flowNotes(['one', 'two two two two two two'], 7, 2, measure);
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines.at(-1).text.endsWith('…')).toBe(true);
    expect(lines.every((l) => l.text.length <= 7)).toBe(true);
  });
  it('draws nothing when not even one line fits', () => {
    expect(flowNotes(['hello'], 10, 0, measure)).toEqual([]);
  });
});
