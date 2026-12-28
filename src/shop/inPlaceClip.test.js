// #5867: a worn avatar's walk clip carried the figure's own forward travel, so the mesh strode away from the person every loop.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { playInPlace, rootTravel } from './inPlaceClip.js';

// model -> Armature (turned a quarter revolution, as a Blender export often is) -> Hips -> LeftHand, plus a top bone "Root" beside it.
function rigged({ armatureTurn = 0 } = {}) {
  const model = new THREE.Group();
  const armature = new THREE.Group();
  armature.name = 'Armature';
  armature.rotation.x = armatureTurn;
  const hips = new THREE.Bone();
  hips.name = 'Hips';
  const hand = new THREE.Bone();
  hand.name = 'LeftHand';
  hips.add(hand);
  armature.add(hips);
  model.add(armature);
  return { model, hips, hand };
}
const track = (name, rows) => new THREE.VectorKeyframeTrack(`${name}.position`, rows.map((_, i) => i * 0.25), rows.flat());
const rowsOf = (t) => Array.from({ length: t.times.length }, (_, i) => Array.from(t.values.slice(i * 3, i * 3 + 3)));

describe('a worn avatar plays its clips in place (#5867)', () => {
  it('takes the forward travel off the hips and keeps the vertical bob', () => {
    const { model } = rigged();
    const walk = new THREE.AnimationClip('walk', 1, [track('Hips', [[0, 1, 0], [0, 1.05, 0.5], [0, 1, 1.0], [0, 1.05, 1.5]])]);
    expect(rootTravel(walk, model)).toBeGreaterThan(1);
    const inPlace = playInPlace(walk, model);
    expect(rootTravel(inPlace, model)).toBeLessThan(1e-6);
    rowsOf(inPlace.tracks[0]).forEach((r, i) => expect(r[1]).toBeCloseTo([1, 1.05, 1, 1.05][i], 5)); // the bob is as authored
    expect(rowsOf(inPlace.tracks[0]).map((r) => r[2])).toEqual([0, 0, 0, 0]); // the stride is gone
  });

  it('measures up in the frame the bone is given in: an armature turned a quarter revolution', () => {
    const { model } = rigged({ armatureTurn: Math.PI / 2 }); // the model's up is the armature's local -z (or +z)
    const walk = new THREE.AnimationClip('walk', 1, [track('Hips', [[0, 0, 1], [0.6, 0, 1.1], [1.2, 0, 1], [1.8, 0, 1.1]])]);
    const inPlace = playInPlace(walk, model);
    expect(rootTravel(inPlace, model)).toBeLessThan(1e-6);
    expect(rowsOf(inPlace.tracks[0]).map((r) => r[0])).toEqual([0, 0, 0, 0]); // the sideways x travel is gone
    const ups = rowsOf(inPlace.tracks[0]).map((r) => r[2]);
    expect(Math.max(...ups) - Math.min(...ups)).toBeGreaterThan(0.05); // the vertical component, whichever axis it is, survived
  });

  it('leaves a clip that already walks in place, and every other bone, exactly as authored', () => {
    const { model } = rigged();
    const inPlaceAlready = new THREE.AnimationClip('walk', 1, [track('Hips', [[0, 1, 0], [0, 1.05, 0], [0, 1, 0]])]);
    expect(playInPlace(inPlaceAlready, model)).toBe(inPlaceAlready);
    const handMoves = new THREE.AnimationClip('walk', 1, [track('LeftHand', [[0, 0, 0], [0, 0, 0.6], [0, 0, 0]])]);
    expect(playInPlace(handMoves, model)).toBe(handMoves); // an arm's own position is not root motion
    const spin = new THREE.AnimationClip('idle', 1, [new THREE.QuaternionKeyframeTrack('Hips.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.1, 0, 0.995])]);
    expect(playInPlace(spin, model)).toBe(spin);
  });

  it('keeps every other track of a clip that is changed, and never edits the source clip', () => {
    const { model } = rigged();
    const rotation = new THREE.QuaternionKeyframeTrack('Hips.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.1, 0, 0.995]);
    const walk = new THREE.AnimationClip('walk', 1, [track('Hips', [[0, 1, 0], [0, 1, 1]]), rotation]);
    const before = Array.from(walk.tracks[0].values);
    const inPlace = playInPlace(walk, model);
    expect(inPlace).not.toBe(walk);
    expect(inPlace.tracks[1]).toBe(rotation);
    expect(inPlace.duration).toBe(1);
    expect(Array.from(walk.tracks[0].values)).toEqual(before);
    expect(playInPlace(walk, model)).toBe(inPlace); // once per clip
  });

  it('is a no-op without a model or a clip', () => {
    expect(playInPlace(null, null)).toBe(null);
    const walk = new THREE.AnimationClip('walk', 1, []);
    expect(playInPlace(walk, null)).toBe(walk);
  });
});

describe('a clip taken in place stands where the idle clip stands (#5914)', () => {
  it('blends out to idle without a sidestep: the walk\'s sideways position is where the idle starts, not its own first key', () => {
    const { model } = rigged();
    // the figure's front is +x; the idle starts at z = -0.127 while the walk's first key stands at z = -0.023 (the owner's avatar, in metres)
    const idle = new THREE.AnimationClip('idle', 1, [track('Hips', [[0.007, 0.527, -0.127], [0.007, 0.527, 0.0], [0.007, 0.527, -0.127]])]);
    const walk = new THREE.AnimationClip('walk', 1, [track('Hips', [[0.007, 0.5, -0.023], [0.76, 0.52, -0.01], [1.5, 0.5, -0.023]])]);
    const own = playInPlace(walk, model);
    rowsOf(own.tracks[0]).forEach((r) => expect(r[2]).toBeCloseTo(-0.023, 5)); // as before: its own line
    const beside = playInPlace(walk, model, idle);
    rowsOf(beside.tracks[0]).forEach((r, i) => {
      expect(r[2]).toBeCloseTo(-0.127, 5); // the sideways place idle starts at
      expect(r[0]).toBeCloseTo(0.007, 5);
      expect(r[1]).toBeCloseTo([0.5, 0.52, 0.5][i], 5); // the bob is as authored
    });
    expect(rootTravel(beside, model)).toBeLessThan(1e-6);
  });

  it('plays the idle clip as it is, and keeps the first-key fallback when there is no idle', () => {
    const { model } = rigged();
    const idle = new THREE.AnimationClip('idle', 1, [track('Hips', [[0, 1, 0], [0, 1.02, 0.001]])]);
    expect(playInPlace(idle, model, idle)).toBe(idle);
    const walk = new THREE.AnimationClip('walk', 1, [track('Hips', [[0, 1, 0.2], [0, 1.05, 1.0], [0, 1, 1.8]])]);
    rowsOf(playInPlace(walk, model, null).tracks[0]).forEach((r) => expect(r[2]).toBeCloseTo(0.2, 5));
  });
});
