// #6073: the wizard's preview shows an avatar's idle and, on a tap, its walk, through the world's own clip code.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createWalkPreview } from './walkPreview.js';

function rig() {
  const model = new THREE.Group();
  const hips = new THREE.Bone();
  hips.name = 'Hips';
  model.add(hips);
  return model;
}
const clip = (name, forward = 0) => new THREE.AnimationClip(name, 1, [
  new THREE.VectorKeyframeTrack('Hips.position', [0, 0.5, 1], [0, 0, 0, forward / 2, 0.1, 0, forward, 0, 0]),
]);

function clockHarness() {
  let t = 0;
  const queue = [];
  let id = 0;
  return {
    now: () => t,
    frame: (fn) => { id += 1; queue.push({ id, fn }); return id; },
    cancelFrame: (n) => { const i = queue.findIndex((q) => q.id === n); if (i >= 0) queue.splice(i, 1); },
    step(ms) { t += ms; const q = queue.splice(0); q.forEach((x) => x.fn()); },
    pending: () => queue.length,
  };
}

describe('the walk preview (#6073)', () => {
  it('shows nothing for a model with no idle or walk clip', () => {
    const h = clockHarness();
    const walk = createWalkPreview({ model: rig(), animations: [clip('Spin')], render: () => {}, ...h });
    expect(walk.canWalk).toBe(false);
    expect(walk.state()).toBe('none');
    expect(h.pending()).toBe(0);
    expect(walk.toggle()).toBe(false);
  });

  it('plays the idle, and the walk after a tap, and the idle again after another', () => {
    const h = clockHarness();
    let frames = 0;
    const walk = createWalkPreview({ model: rig(), animations: [clip('Idle'), clip('Walk', 2)], render: () => { frames += 1; }, ...h });
    expect(walk.canWalk).toBe(true);
    expect(walk.state()).toBe('idle');
    h.step(16);
    expect(frames).toBe(1);
    expect(walk.toggle()).toBe(true);
    expect(walk.state()).toBe('walk');
    h.step(16);
    expect(frames).toBe(2);
    expect(walk.toggle()).toBe(false);
    expect(walk.state()).toBe('idle');
  });

  it('plays the walk in place: the forward travel is taken off the hips', () => {
    const h = clockHarness();
    const model = rig();
    const walk = createWalkPreview({ model, animations: [clip('Idle'), clip('Walk', 2)], render: () => {}, ...h });
    walk.toggle();
    for (let i = 0; i < 40; i += 1) h.step(25);
    // the clip itself travels 2 m; the preview's mesh must not have left its place
    expect(Math.abs(model.getObjectByName('Hips').position.x)).toBeLessThan(0.5);
  });

  it('picks the clips again when the seller changes which clip plays which role, and keeps walking', () => {
    const h = clockHarness();
    const walk = createWalkPreview({ model: rig(), animations: [clip('Idle'), clip('Walk', 2), clip('Stroll', 2)], render: () => {}, ...h });
    walk.toggle();
    walk.setClipRoles({ idle: 'Idle', walk: 'Stroll', fly: null, engaged: null });
    expect(walk.walking).toBe(true);
    expect(walk.state()).toBe('walk');
  });

  it('stops its frame loop when it is thrown away', () => {
    const h = clockHarness();
    const walk = createWalkPreview({ model: rig(), animations: [clip('Idle')], render: () => {}, ...h });
    expect(h.pending()).toBe(1);
    walk.dispose();
    expect(h.pending()).toBe(0);
    h.step(16);
    expect(h.pending()).toBe(0);
  });
});
