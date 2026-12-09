import { describe, expect, it } from 'vitest';
import { visibleHeightWhileKeyboardUp } from './visibleArea.js';

// #5183: the visible height is published only while a keyboard covers the page.
describe('visible height under a phone keyboard (#5183)', () => {
  it('is the visual viewport height when the keyboard has shrunk it', () => {
    expect(visibleHeightWhileKeyboardUp({ innerHeight: 844, visualHeight: 489.6, visualOffsetTop: 0 })).toBe(490);
  });

  it('is nothing when no keyboard is up (the CSS falls back to dvh)', () => {
    expect(visibleHeightWhileKeyboardUp({ innerHeight: 844, visualHeight: 844, visualOffsetTop: 0 })).toBe(null);
    expect(visibleHeightWhileKeyboardUp({ innerHeight: 844, visualHeight: 845, visualOffsetTop: 0 })).toBe(null);
  });

  it('is nothing while the page is pinch-zoomed, whose smaller visual viewport is not a keyboard', () => {
    expect(visibleHeightWhileKeyboardUp({ innerHeight: 844, visualHeight: 422, visualOffsetTop: 0, scale: 2 })).toBe(null);
  });

  it('counts a page that has panned down inside the layout viewport (offset top) as covered only by what is below the view', () => {
    expect(visibleHeightWhileKeyboardUp({ innerHeight: 844, visualHeight: 490, visualOffsetTop: 354 })).toBe(null);
    expect(visibleHeightWhileKeyboardUp({ innerHeight: 844, visualHeight: 490, visualOffsetTop: 100 })).toBe(490);
  });
});
