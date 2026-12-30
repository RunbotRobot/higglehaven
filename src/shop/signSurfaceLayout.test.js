import { describe, it, expect } from 'vitest';
import { chooseSignFace, writingArea, wrapText, flowNotes, signSizeFactor, otherNotesForCard, fitLetterPx, writingTopPx } from './signSurfaceLayout.js';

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
    expect(chooseSignFace(box(0.03, 0.03, 0.03))).toBeNull();
  });
  it('writes on a brick (#6032): 18 x 35 x 11 cm takes its larger upright face', () => {
    const face = chooseSignFace(box(0.354, 0.185, 0.11));
    expect(face).not.toBeNull();
    expect(face.width).toBeCloseTo(0.354);
    expect(face.height).toBeCloseTo(0.11);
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

describe('a builder-chosen face and size (#5026 leaf b)', () => {
  it('puts the words on the named face, looking the way it is named', () => {
    const b = box(2, 0.1, 1);
    const neg = chooseSignFace(b, 'neg-y');
    expect(neg.normal).toEqual({ x: 0, y: -1, z: 0 });
    expect(neg.centre.y).toBeCloseTo(-0.05);
    expect(chooseSignFace(b, 'pos-y').centre.y).toBeCloseTo(0.05);
    const side = chooseSignFace(box(0.5, 2, 1), 'neg-x');
    expect(side.normal).toEqual({ x: -1, y: 0, z: 0 });
    expect(side.width).toBe(2);
    expect(side.centre.x).toBeCloseTo(-0.25);
  });
  it('treats auto and an unknown choice as the largest face', () => {
    expect(chooseSignFace(box(2, 0.1, 1), 'auto')).toEqual(chooseSignFace(box(2, 0.1, 1)));
    expect(chooseSignFace(box(2, 0.1, 1), undefined).normal).toEqual({ x: 0, y: 1, z: 0 });
  });
  it('never swaps a named face that is too small for another one', () => {
    expect(chooseSignFace(box(2, 0.03, 1), 'pos-x')).toBeNull(); // the thin side, 0.03 wide
  });
  it('scales the lettering by size', () => {
    expect(signSizeFactor('small')).toBeLessThan(1);
    expect(signSizeFactor('medium')).toBe(1);
    expect(signSizeFactor('large')).toBeGreaterThan(1);
    expect(signSizeFactor(undefined)).toBe(1);
  });
});

describe('otherNotesForCard (#5026 leaf d)', () => {
  const post = (n, userId) => ({ postId: `p${n}`, userId, authorLabel: `A${n}`, text: `note ${n}` });
  it('lists every note by other people, newest first, with no cap, and leaves out the viewer\'s own', () => {
    const posts = Array.from({ length: 12 }, (_, i) => post(i + 1, i === 3 ? 'me' : `u${i + 1}`));
    const list = otherNotesForCard(posts, 'me');
    expect(list).toHaveLength(11);
    expect(list[0]).toEqual({ postId: 'p12', label: 'A12', text: 'note 12' });
    expect(list[list.length - 1].postId).toBe('p1');
    expect(list.some((entry) => entry.postId === 'p4')).toBe(false);
  });
  it('does not reorder the sign\'s own list', () => {
    const posts = [post(1, 'a'), post(2, 'b')];
    otherNotesForCard(posts, 'me');
    expect(posts.map((p) => p.postId)).toEqual(['p1', 'p2']);
  });
});

describe('the letter size on a face too small for the builder\'s size (#6032)', () => {
  // A brick's side as the surface draws it: 31.2 x 9.8 cm of writing area at 2048 px a metre. Letters about 0.55 of their
  // height wide, a margin of 0.4 of a letter, a line 1.25 letters tall (src/shop/signSurface.js).
  const brick = {
    widthPx: 639, heightPx: 200, maxPx: 97, minPx: 41,
    measureAt: (px) => (text) => text.length * px * 0.55,
    paddingOf: (px) => px * 0.4,
    lineOf: (px) => px * 1.25,
  };
  const linesAt = (note, px) => wrapText(note, brick.widthPx - brick.paddingOf(px) * 2, brick.measureAt(px));
  const roomAt = (px) => Math.floor((brick.heightPx - brick.paddingOf(px) * 2) / brick.lineOf(px));

  it('a twenty-character note on a brick is written whole, in smaller letters, where the largest letters showed eleven characters', () => {
    const note = 'This is a test note.';
    expect(linesAt(note, brick.maxPx).length).toBeGreaterThan(roomAt(brick.maxPx)); // at the largest size it was cut
    const px = fitLetterPx({ ...brick, newestNote: note });
    expect(px).toBeLessThan(brick.maxPx);
    expect(px).toBeGreaterThanOrEqual(brick.minPx);
    expect(linesAt(note, px).length).toBeLessThanOrEqual(roomAt(px));
    expect(flowNotes([note], brick.widthPx - brick.paddingOf(px) * 2, roomAt(px), brick.measureAt(px)).map((line) => line.text).join(' ')).toBe(note);
  });

  it('keeps the largest letters for a note they already show whole', () => {
    expect(fitLetterPx({ ...brick, newestNote: 'Hi there' })).toBe(brick.maxPx);
    expect(fitLetterPx({ ...brick, newestNote: '' })).toBe(brick.maxPx);
  });

  it('picks the largest size that shows the note whole, not the smallest', () => {
    const px = fitLetterPx({ ...brick, newestNote: 'This is a test note.' });
    const larger = Math.ceil(px / 0.92) + 1;
    expect(linesAt('This is a test note.', larger).length).toBeGreaterThan(roomAt(larger));
  });

  it('stops at the smallest letters, where a note too long for the face is cut as before', () => {
    const long = 'word '.repeat(56).trim();
    const px = fitLetterPx({ ...brick, newestNote: long });
    expect(px).toBe(brick.minPx);
    const shown = flowNotes([long], brick.widthPx - brick.paddingOf(px) * 2, roomAt(px), brick.measureAt(px));
    expect(shown.at(-1).text.endsWith('…')).toBe(true);
  });

  it('never answers more than the largest size, whatever the smallest is said to be', () => {
    expect(fitLetterPx({ ...brick, minPx: 500, newestNote: 'word '.repeat(56).trim() })).toBe(brick.maxPx);
  });
});

describe('where the writing starts down a face (#6032)', () => {
  const one = [{ text: 'This is a test note.', noteStart: true, gapBefore: 0 }];
  it('runs from the top margin on a face that takes the builder\'s size', () => {
    expect(writingTopPx({ lines: one, fontPx: 40, linePx: 50, heightPx: 200, padding: 16, centred: false })).toBe(16);
  });
  it('stands one line in the middle of a small face', () => {
    expect(writingTopPx({ lines: one, fontPx: 40, linePx: 50, heightPx: 200, padding: 16, centred: true })).toBe(80); // 80 above, 40 of letters, 80 below
  });
  it('stands several lines, and the gap between two notes, in the middle together', () => {
    const two = [...one, { text: 'Second', noteStart: true, gapBefore: 0.5 }];
    // one line pitch and half a gap between the tops (75), then the last line's letters (40): a block of 115 in 200
    expect(writingTopPx({ lines: two, fontPx: 40, linePx: 50, heightPx: 200, padding: 16, centred: true })).toBe(42.5);
  });
  it('never starts above the margin, and has nothing to place when there are no lines', () => {
    const many = Array.from({ length: 4 }, () => one[0]);
    expect(writingTopPx({ lines: many, fontPx: 40, linePx: 50, heightPx: 200, padding: 16, centred: true })).toBe(16);
    expect(writingTopPx({ lines: [], fontPx: 40, linePx: 50, heightPx: 200, padding: 16, centred: true })).toBe(16);
  });
});
