import { describe, expect, it } from 'vitest';
import { presencePollIntervalMs, SHOP_PRESENCE_POLL_INTERVAL_MS, SHOP_PRESENCE_QUIET_POLL_INTERVAL_MS } from './presencePollRate.js';

describe('how often the Shop asks who is near (#5659)', () => {
  it('asks once a second while someone is near, whatever the avatar is doing', () => {
    for (const flightState of ['grounded', 'flying', 'landing']) {
      expect(presencePollIntervalMs({ quietArea: null, flightState })).toBe(SHOP_PRESENCE_POLL_INTERVAL_MS);
    }
  });

  it('asks slowly when the area is empty, on the ground and in flight', () => {
    expect(presencePollIntervalMs({ quietArea: 'some-landlet', flightState: 'grounded' })).toBe(SHOP_PRESENCE_QUIET_POLL_INTERVAL_MS);
    expect(presencePollIntervalMs({ quietArea: 'some-landlet', flightState: 'flying' })).toBe(SHOP_PRESENCE_QUIET_POLL_INTERVAL_MS);
  });

  // The landing spot is chosen from who is standing there on the tick the avatar lands; a slow poll could miss someone who
  // arrived a moment before (the landing-spot e2e failed on exactly this once the slow rate reached claimed lándlets).
  it('never asks slowly while landing, even in an area that was empty', () => {
    expect(presencePollIntervalMs({ quietArea: 'some-landlet', flightState: 'landing' })).toBe(SHOP_PRESENCE_POLL_INTERVAL_MS);
    expect(SHOP_PRESENCE_POLL_INTERVAL_MS * 2).toBeLessThanOrEqual(2000); // two asks inside the two seconds a landing takes
  });
});
