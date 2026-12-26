import { describe, it, expect } from 'vitest';
import { startAxisPress, noteAxisPress, isArrowTap, AXIS_TAP_MAX_TRAVEL_PX, AXIS_TAP_MAX_MS } from './axisTap.js';

describe('a press on a movement arrow (#5741)', () => {
  it('is a tap when it is short and still', () => {
    const press = startAxisPress(100, 100, 1000);
    expect(isArrowTap(press, 102, 101, 1000 + 120)).toBe(true);
  });
  it('is a drag when it was held, however still (the owner held for over a second to place a brick)', () => {
    const press = startAxisPress(100, 100, 1000);
    expect(isArrowTap(press, 100, 100, 1000 + 1200)).toBe(false);
    expect(isArrowTap(startAxisPress(0, 0, 0), 0, 0, AXIS_TAP_MAX_MS)).toBe(true);
    expect(isArrowTap(startAxisPress(0, 0, 0), 0, 0, AXIS_TAP_MAX_MS + 1)).toBe(false);
  });
  it('is a drag when the finger went out and came back (the greatest travel counts, not the net)', () => {
    const press = startAxisPress(100, 100, 1000);
    noteAxisPress(press, 100 + AXIS_TAP_MAX_TRAVEL_PX + 12, 100);
    noteAxisPress(press, 101, 100);
    expect(isArrowTap(press, 101, 100, 1000 + 100)).toBe(false);
  });
  it('is a drag when the finger moved more than the limit', () => {
    expect(isArrowTap(startAxisPress(0, 0, 0), AXIS_TAP_MAX_TRAVEL_PX + 1, 0, 50)).toBe(false);
    expect(isArrowTap(startAxisPress(0, 0, 0), AXIS_TAP_MAX_TRAVEL_PX, 0, 50)).toBe(true);
  });
});

import { isStartOfPinch, PINCH_CANCEL_MAX_TRAVEL_PX, PINCH_CANCEL_MAX_MS } from './axisTap.js';
describe('#5756: a second finger on a drag only just begun', () => {
  it('cancels a drag that has barely moved and just started', () => {
    expect(isStartOfPinch({ at: 1000, maxTravelPx: 2 }, 1100)).toBe(true);
    expect(isStartOfPinch({ at: 1000, maxTravelPx: PINCH_CANCEL_MAX_TRAVEL_PX }, 1000 + PINCH_CANCEL_MAX_MS)).toBe(true);
  });
  it('leaves a drag that has travelled, or has been held, alone', () => {
    expect(isStartOfPinch({ at: 1000, maxTravelPx: 30 }, 1100)).toBe(false);
    expect(isStartOfPinch({ at: 1000, maxTravelPx: 1 }, 1000 + PINCH_CANCEL_MAX_MS + 1)).toBe(false);
  });
  it('has nothing to cancel without a first press', () => {
    expect(isStartOfPinch(null, 1000)).toBe(false);
  });
});
