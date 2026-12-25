import { describe, expect, it } from 'vitest';
import { isArrowTap, AXIS_TAP_MAX_MS, AXIS_TAP_MAX_TRAVEL_PX } from './axisTap.js';

describe('an arrow press is a tap only when it was short and still (#5741)', () => {
  it('a quick still press nudges', () => {
    expect(isArrowTap({ maxTravelPx: 1, heldMs: 120 })).toBe(true);
    expect(isArrowTap({ maxTravelPx: AXIS_TAP_MAX_TRAVEL_PX, heldMs: AXIS_TAP_MAX_MS })).toBe(true);
  });
  it('a press held over the limit while lining a product up is a drag, however still', () => {
    expect(isArrowTap({ maxTravelPx: 0, heldMs: 800 })).toBe(false);
    expect(isArrowTap({ maxTravelPx: 0, heldMs: AXIS_TAP_MAX_MS + 1 })).toBe(false);
  });
  it('a press that went past the travel limit and came back is a drag, not a tap', () => {
    expect(isArrowTap({ maxTravelPx: AXIS_TAP_MAX_TRAVEL_PX + 1, heldMs: 100 })).toBe(false);
  });
});
