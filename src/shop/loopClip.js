// #5024 (owner recording 2026-12-02): an avatar's idle animation jumped at its loop point, every time. A clip whose last pose is not
// its first pose restarts with a cut: one frame where every bone snaps. Authors rarely close a loop exactly (a trimmed export, a
// frame off at the end, a clip drawn as a pose study), and the app plays every clip on a loop, so the fix is here, for every
// clip the same way and for the shopper's own avatar and for everyone else's body alike ("One event in the world looks the same
// to everyone who sees it").
//
// closeClipLoop(clip) returns the clip itself when it already loops cleanly (the first and last values of every track differ by
// no more than neighbouring keyframes inside the clip do: nothing is touched that is not broken). Otherwise it returns a new,
// slightly shorter clip whose end equals its start: the last `window` seconds are folded into the first `window` seconds by a
// blend from the tail into the opening, so the motion continues through the seam instead of cutting. Quaternions blend by slerp,
// everything else by lerp. Pure three.js math, no clock and no DOM.
import * as THREE from 'three';

const MAX_WINDOW_S = 0.3; // how long the end takes to settle into the start
const MAX_WINDOW_FRACTION = 0.4; // never more than this share of a short clip
const SAMPLE_STEP_S = 1 / 60; // the resolution of the blended opening
const JUMP_OVER_STEP = 1.5; // a seam bigger than this many times the clip's largest step between keys is a cut
const JUMP_FLOOR = 1e-3; // below this the seam is not visible whatever the clip's own steps are (radians, metres, scale)

const closed = new WeakMap(); // source clip -> the clip to play (the same one when it was already closed)

function isQuaternionTrack(track) {
  return track.ValueTypeName === 'quaternion';
}

// How far apart two values are: the angle between quaternions, the distance for everything else.
function distance(track, a, b) {
  const n = track.getValueSize();
  if (isQuaternionTrack(track)) {
    let dot = 0;
    for (let k = 0; k < 4; k += 1) dot += a[k] * b[k];
    return 2 * Math.acos(Math.min(1, Math.abs(dot)));
  }
  let sum = 0;
  for (let k = 0; k < n; k += 1) sum += (a[k] - b[k]) ** 2;
  return Math.sqrt(sum);
}

function valueAt(track, index) {
  const n = track.getValueSize();
  return track.values.slice(index * n, index * n + n);
}

// Whether this track's seam is a cut: its first and last values differ by more than its own largest step between keys.
function seamJump(track) {
  const count = track.times.length;
  if (count < 2) return 0;
  const jump = distance(track, valueAt(track, 0), valueAt(track, count - 1));
  let largestStep = 0;
  for (let i = 1; i < count; i += 1) largestStep = Math.max(largestStep, distance(track, valueAt(track, i - 1), valueAt(track, i)));
  return jump > Math.max(JUMP_FLOOR, JUMP_OVER_STEP * largestStep) ? jump : 0;
}

function blend(track, out, a, b, alpha) {
  const n = track.getValueSize();
  if (isQuaternionTrack(track)) {
    const qa = new THREE.Quaternion(a[0], a[1], a[2], a[3]);
    const qb = new THREE.Quaternion(b[0], b[1], b[2], b[3]);
    qa.slerp(qb, alpha);
    out.push(qa.x, qa.y, qa.z, qa.w);
    return;
  }
  for (let k = 0; k < n; k += 1) out.push(a[k] + (b[k] - a[k]) * alpha);
}

function closeTrack(track, loopS, windowS) {
  const interpolant = track.createInterpolant();
  const at = (t) => Array.from(interpolant.evaluate(t));
  const times = [];
  const values = [];
  // The opening: from the tail's value at t = loopS (where the clip now ends) to the clip's own opening value at t = windowS.
  const steps = Math.max(1, Math.round(windowS / SAMPLE_STEP_S));
  for (let i = 0; i < steps; i += 1) {
    const t = (i / steps) * windowS;
    const alpha = t / windowS;
    const smooth = alpha * alpha * (3 - 2 * alpha);
    times.push(t);
    blend(track, values, at(loopS + t), at(t), smooth);
  }
  // The rest of the clip as authored, up to where it now ends.
  for (let i = 0; i < track.times.length; i += 1) {
    const t = track.times[i];
    if (t < windowS || t >= loopS) continue;
    times.push(t);
    values.push(...valueAt(track, i));
  }
  times.push(loopS);
  values.push(...at(loopS)); // equals the first value: the loop is closed
  const Track = track.constructor;
  return new Track(track.name, times, values, track.getInterpolation());
}

export function closeClipLoop(clip) {
  if (!clip || !(clip.duration > 0) || !Array.isArray(clip.tracks)) return clip;
  if (closed.has(clip)) return closed.get(clip);
  let broken = false;
  for (const track of clip.tracks) {
    if (track.times.length >= 2 && seamJump(track) > 0) { broken = true; break; }
  }
  let result = clip;
  if (broken) {
    const windowS = Math.min(MAX_WINDOW_S, clip.duration * MAX_WINDOW_FRACTION);
    const loopS = clip.duration - windowS;
    const tracks = clip.tracks.map((track) => (track.times.length >= 2 ? closeTrack(track, loopS, windowS) : track));
    result = new THREE.AnimationClip(clip.name, loopS, tracks, clip.blendMode);
  }
  closed.set(clip, result);
  return result;
}

// For a test: the largest seam of any track of the clip, in the track's own units (0 when the loop is clean).
export function largestSeamJump(clip) {
  let largest = 0;
  for (const track of clip.tracks) largest = Math.max(largest, seamJump(track));
  return largest;
}
