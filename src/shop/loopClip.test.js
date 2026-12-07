// #5024: a looping clip whose last pose is not its first restarts with a cut. closeClipLoop closes the seam and touches nothing else.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { closeClipLoop, largestSeamJump } from './loopClip.js';

function quatTrack(name, angles) {
  const times = angles.map((_, i) => i * 0.1);
  const values = [];
  for (const a of angles) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), a);
    values.push(q.x, q.y, q.z, q.w);
  }
  return new THREE.QuaternionKeyframeTrack(`${name}.quaternion`, times, values);
}
function posTrack(name, ys) {
  const times = ys.map((_, i) => i * 0.1);
  const values = ys.flatMap((y) => [0, y, 0]);
  return new THREE.VectorKeyframeTrack(`${name}.position`, times, values);
}

// The largest change of any track between two neighbouring samples inside the clip, sampled at 60 fps.
function largestStepPerFrame(clip) {
  let largest = 0;
  for (const track of clip.tracks) {
    const interpolant = track.createInterpolant();
    const quaternion = track.ValueTypeName === 'quaternion';
    let previous = Array.from(interpolant.evaluate(0));
    for (let t = 1 / 60; t <= clip.duration + 1e-9; t += 1 / 60) {
      const now = Array.from(interpolant.evaluate(Math.min(t, clip.duration)));
      let d;
      if (quaternion) {
        let dot = 0;
        for (let k = 0; k < 4; k += 1) dot += previous[k] * now[k];
        d = 2 * Math.acos(Math.min(1, Math.abs(dot)));
      } else {
        d = Math.hypot(...now.map((v, k) => v - previous[k]));
      }
      largest = Math.max(largest, d);
      previous = now;
    }
  }
  return largest;
}

describe('closeClipLoop (#5024)', () => {
  it('leaves a clip that already loops cleanly exactly as it is (the same object)', () => {
    const clip = new THREE.AnimationClip('idle', 1, [
      quatTrack('Spine', [0, 0.05, 0.1, 0.05, 0]),
      posTrack('Hips', [1, 1.02, 1.04, 1.02, 1]),
    ]);
    expect(largestSeamJump(clip)).toBe(0);
    expect(closeClipLoop(clip)).toBe(clip);
  });

  it('closes a clip whose last pose is not its first: the seam is gone and nothing moves faster than inside the clip', () => {
    const ramp = (from, to) => Array.from({ length: 30 }, (_, i) => from + ((to - from) * i) / 29);
    const clip = new THREE.AnimationClip('idle', 2.9, [
      quatTrack('Spine', ramp(0, 0.3)), // ends 0.3 rad away from where it started, in small steps
      posTrack('Hips', ramp(1, 1.2)), // and 0.2 m higher
    ]);
    expect(largestSeamJump(clip)).toBeGreaterThan(0.1);
    const closedClip = closeClipLoop(clip);
    expect(closedClip).not.toBe(clip);
    expect(largestSeamJump(closedClip)).toBe(0); // first and last values are the same
    expect(closedClip.duration).toBeLessThan(clip.duration); // the tail was folded into the opening
    // The check the owner's recording failed: one frame before the end, to the start of the next pass, is no bigger a move than any
    // other frame in the closed clip (the sampling at 60 fps and the blend leave a small margin over the median step).
    for (const track of closedClip.tracks) {
      const interpolant = track.createInterpolant();
      const before = Array.from(interpolant.evaluate(closedClip.duration - 1 / 60));
      const after = Array.from(interpolant.evaluate(0));
      const quaternion = track.ValueTypeName === 'quaternion';
      let seam;
      if (quaternion) {
        let dot = 0;
        for (let k = 0; k < 4; k += 1) dot += before[k] * after[k];
        seam = 2 * Math.acos(Math.min(1, Math.abs(dot)));
      } else {
        seam = Math.hypot(...after.map((v, k) => v - before[k]));
      }
      const own = largestStepPerFrame(new THREE.AnimationClip('t', closedClip.duration, [track]));
      expect(seam).toBeLessThanOrEqual(own * 1.01 + 1e-6);
    }
  });

  it('answers the same clip with the same closed clip each time, so a mixer keeps one action per clip', () => {
    const clip = new THREE.AnimationClip('idle', 2.9, [posTrack('Hips', Array.from({ length: 30 }, (_, i) => 1 + i * 0.01))]);
    expect(closeClipLoop(clip)).toBe(closeClipLoop(clip));
  });

  it('leaves alone anything that is not a clip with a length', () => {
    expect(closeClipLoop(null)).toBe(null);
    const empty = new THREE.AnimationClip('empty', 0, []);
    expect(closeClipLoop(empty)).toBe(empty);
  });
});
