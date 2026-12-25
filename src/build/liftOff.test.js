import { describe, it, expect } from 'vitest';
import { noteLiftSample, restPointAtLift } from './liftOff.js';

function trailOf(samples) {
  const trail = [];
  for (const [x, y, t] of samples) noteLiftSample(trail, x, y, t);
  return trail;
}

describe('where a drag ends when the finger lifts (#5741)', () => {
  it('takes the rest point when a still finger drifts in the last moments', () => {
    // moving to 100,100, resting from t=700 (no events while it rests), then a shifted last sample at lift (t=1000)
    const trail = trailOf([[80, 90, 600], [100, 100, 700], [106, 100, 990], [107, 100, 1000]]);
    expect(restPointAtLift(trail, 1000)).toMatchObject({ x: 100, y: 100 });
  });
  it('leaves a lift with no drift alone', () => {
    const trail = trailOf([[80, 90, 600], [100, 100, 700], [101, 100, 1000]]);
    expect(restPointAtLift(trail, 1000)).toBe(null);
  });
  it('leaves a finger that was still moving at speed alone (a flick)', () => {
    const trail = trailOf([[10, 10, 880], [30, 10, 900], [60, 10, 930], [90, 10, 960], [120, 10, 990], [130, 10, 1000]]);
    expect(restPointAtLift(trail, 1000)).toBe(null);
  });
  it('leaves a slow steady slide alone (it never rested)', () => {
    const trail = trailOf([[100, 100, 860], [104, 100, 890], [108, 100, 920], [112, 100, 950], [116, 100, 980], [118, 100, 1000]]);
    expect(restPointAtLift(trail, 1000)).toBe(null);
  });
  it('treats a sample only in the final moments as the drift, with the rest from before', () => {
    const trail = trailOf([[50, 50, 300], [200, 120, 400], [200, 120, 430], [200, 121, 480], [212, 124, 995]]);
    expect(restPointAtLift(trail, 1000)).toMatchObject({ x: 200, y: 121 });
  });
  it('hands back the rest sample itself, with what the caller stored on it', () => {
    const trail = trailOf([[80, 90, 600], [100, 100, 700], [107, 100, 1000]]);
    trail[1].snap = 'state at rest';
    expect(restPointAtLift(trail, 1000).sample.snap).toBe('state at rest');
  });
  it('has nothing to say about a single sample', () => {
    expect(restPointAtLift(trailOf([[1, 1, 990]]), 1000)).toBe(null);
  });
  it('keeps only the recent past', () => {
    const trail = trailOf([[0, 0, 0], [1, 1, 100], [2, 2, 700], [3, 3, 900]]);
    expect(trail[0].t).toBeGreaterThanOrEqual(100);
    expect(trail.length).toBeLessThanOrEqual(3);
  });
});
