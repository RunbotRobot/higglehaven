import { describe, expect, it } from 'vitest';
import { VOICE_IDLE_POLL_MS, VOICE_NEARBY_GRACE_MS, voicePollIntervalMs, voicePollIsFast } from './voicePollRate.js';

const idle = { peerCount: 0, inFriendChannel: false, nearbyAt: 0, now: 100000 };

describe('voice poll rate (#5663)', () => {
  it('is slow with nobody near, no peer and no friend channel', () => {
    expect(voicePollIsFast(idle)).toBe(false);
    expect(voicePollIntervalMs(1200, idle)).toBe(VOICE_IDLE_POLL_MS);
  });

  it('is fast while a peer is open or a friend channel is joined', () => {
    expect(voicePollIntervalMs(1200, { ...idle, peerCount: 1 })).toBe(1200);
    expect(voicePollIntervalMs(1200, { ...idle, inFriendChannel: true })).toBe(1200);
  });

  it('is fast the moment an avatar is in range, and for a short grace after it leaves', () => {
    expect(voicePollIsFast({ ...idle, nearbyAt: idle.now })).toBe(true);
    expect(voicePollIsFast({ ...idle, nearbyAt: idle.now - (VOICE_NEARBY_GRACE_MS - 1) })).toBe(true);
    expect(voicePollIsFast({ ...idle, nearbyAt: idle.now - VOICE_NEARBY_GRACE_MS })).toBe(false);
  });

  it('keeps the idle wait well above the fast one', () => {
    expect(VOICE_IDLE_POLL_MS).toBeGreaterThanOrEqual(10000);
  });
});
