import { describe, expect, it } from 'vitest';
import { MAX_PICTURE_BYTES, defaultAssignments, assignView, slotPictures, swapNote, emptySlotProblem, pictureViewsWarning, picturesProblem } from './pictureViews.js';

const pic = (name, size = 1000, type = 'image/jpeg') => ({ name, size, type });

describe('picturesProblem (#5677)', () => {
  it('says nothing when nothing is chosen, and when four or more good pictures are', () => {
    expect(picturesProblem([])).toBeNull();
    expect(picturesProblem([pic('a.jpg'), pic('b.jpg'), pic('c.png', 5, 'image/png'), pic('d.webp', 5, 'image/webp')])).toBeNull();
  });
  it('names a file that is not a picture, and states the size limit', () => {
    expect(picturesProblem([pic('a.jpg'), pic('notes.pdf', 10, 'application/pdf')])).toMatch(/^notes\.pdf is not a picture/);
    expect(picturesProblem([pic('huge.jpg', MAX_PICTURE_BYTES + 1), pic('b.jpg'), pic('c.jpg'), pic('d.jpg')])).toMatch(/huge\.jpg is over the 25 MB limit/);
  });
  it('asks for at least four, saying how many were chosen', () => {
    expect(picturesProblem([pic('a.jpg'), pic('b.jpg')])).toBe('Choose at least 4 pictures, one for each side of the product. You chose 2.');
  });
});

describe('the four slots (#5677)', () => {
  it('start with the first four pictures in the order chosen, and leave a slot empty when fewer were chosen', () => {
    expect(defaultAssignments(6)).toEqual([0, 1, 2, 3, null, null]);
    expect(slotPictures(defaultAssignments(2))).toEqual([0, 1, null, null]);
    // #5787: choosing a held view swaps; a view is never held twice
    const r = assignView([0, 1, 2, 3, null], 4, 2);
    expect(r.assignments).toEqual([0, 1, null, 3, 2]);
    expect(r.swappedWith).toBe(2);
    expect(swapNote(r.assignments, 4, 2)).toBe('Picture 5 is now the Back view. Picture 3 is not used.');
    const t = assignView([0, 1, 2, 3], 0, 2);
    expect(t.assignments).toEqual([2, 1, 0, 3]);
    expect(swapNote(t.assignments, 0, 2)).toBe('Picture 1 is now the Back view, and picture 3 is now the Front view.');
    expect(assignView([0, 1, 2, 3], 0, null).assignments).toEqual([null, 1, 2, 3]);
    expect(assignView([0, 1], 0, 0).swappedWith).toBeNull();
  });
  it('stop the seller on the first empty slot, by name, and on nothing else', () => {
    expect(emptySlotProblem([0, 1, null, 3])).toBe('Choose a picture for the Back view.');
    expect(emptySlotProblem([0, 1, 2, 3])).toBeNull();
  });
  it('warn, and never stop, when two views are the same picture', () => {
    const a = new Array(32 * 32 * 3).fill(10);
    const b = new Array(32 * 32 * 3).fill(200);
    expect(pictureViewsWarning({ thumbs: [a, b, a.slice(), b.slice()] })?.text).toMatch(/choose a different picture/);
    const c = new Array(32 * 32 * 3).fill(90);
    const d = new Array(32 * 32 * 3).fill(250);
    expect(pictureViewsWarning({ thumbs: [a, b, c, d] })).toBeNull();
  });
});
