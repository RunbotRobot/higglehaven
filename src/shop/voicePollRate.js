// #5663 (leaf of #5654, capacity): how often the voice signalling and friend-channel polls ask the server. Every
// person who has passed the government ID check used to ask both every 1.2 s while the tab was open, with nobody to
// talk to: about 100 requests a minute, against a free plan of 100,000 Worker requests a day. Fast is kept for the
// moments there is something to hear; otherwise the polls are slow. DOM-free, so it is unit tested.

// While nobody is near and no friend channel is joined: only enough to notice that a friend has started a channel.
export const VOICE_IDLE_POLL_MS = 15000;
// After the last avatar was in voice range, keep polling fast this long so a connection that is just opening is not
// cut off from its answers by the person stepping away for a moment.
export const VOICE_NEARBY_GRACE_MS = 5000;

// `nearbyAt` is when an avatar was last inside voice range (0 for never), on the same clock as `now`.
export function voicePollIsFast({ peerCount, inFriendChannel, nearbyAt, now }) {
  if (peerCount > 0 || inFriendChannel) return true;
  return nearbyAt > 0 && now - nearbyAt < VOICE_NEARBY_GRACE_MS;
}

// The wait between two polls of one kind: the fast interval while there is something to hear, the idle one otherwise.
export function voicePollIntervalMs(fastMs, state) {
  return voicePollIsFast(state) ? fastMs : VOICE_IDLE_POLL_MS;
}
