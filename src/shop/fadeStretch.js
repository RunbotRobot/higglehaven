// #5251: a way to LOOK at a version fade. A fade runs 300 to 400 ms, too short to catch in a still, and `slow:` in
// scripts/live-site.mjs only stretches CSS animations, not these. Opening the page with `?fadeSlow=10` runs every
// version fade (single products and batched placements) ten times slower, so a burst of stills across one switch
// shows the blend at several steps. Nothing else changes; without the parameter the factor is 1 and nothing reads
// anything. A stretched fade holds the cohort caps for longer, so a very long wall may wait (and, past the wait limit of
// src/shop/batchCrossfade.js, swap at once) sooner than it would at full speed: use it on a few placements, not on a wall
// of hundreds. Held to 1..30 so a stray value cannot leave a fade running for minutes.
export const FADE_STRETCH_MAX = 30;

export function fadeStretchFromSearch(search) {
  try {
    const raw = new URLSearchParams(search ?? '').get('fadeSlow');
    if (raw === null) return 1;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 1) return 1;
    return Math.min(value, FADE_STRETCH_MAX);
  } catch {
    return 1;
  }
}

export function fadeStretch() {
  return typeof window === 'undefined' ? 1 : fadeStretchFromSearch(window.location?.search);
}
