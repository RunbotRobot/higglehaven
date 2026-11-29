import { describe, it, expect } from 'vitest';
import { ENGAGED_AFTER_MS, noteProductCardOpened, noteProductCardClosed, isEngagedOnProductCard } from './cardAttention.js';

describe('engaged: a product card held open (#4390)', () => {
  it('is false with no card, false for a glance, true once it has been open long enough', () => {
    noteProductCardClosed();
    expect(isEngagedOnProductCard(10_000)).toBe(false);
    noteProductCardOpened(10_000);
    expect(isEngagedOnProductCard(10_000 + ENGAGED_AFTER_MS - 1)).toBe(false);
    expect(isEngagedOnProductCard(10_000 + ENGAGED_AFTER_MS)).toBe(true);
  });

  it('ends the moment the card closes, and a different product restarts the count', () => {
    noteProductCardOpened(0);
    expect(isEngagedOnProductCard(ENGAGED_AFTER_MS + 1)).toBe(true);
    noteProductCardOpened(ENGAGED_AFTER_MS + 1);
    expect(isEngagedOnProductCard(ENGAGED_AFTER_MS + 2)).toBe(false);
    noteProductCardClosed();
    expect(isEngagedOnProductCard(10 * ENGAGED_AFTER_MS)).toBe(false);
  });

  it('carries nothing about which product is open', () => {
    noteProductCardOpened(0);
    // The module has no argument for a product and exports nothing that returns one.
    expect(noteProductCardOpened.length).toBe(1);
    noteProductCardClosed();
  });
});
