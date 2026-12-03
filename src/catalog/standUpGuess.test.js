import { describe, expect, it } from 'vitest';
import { standUpGuess, STAND_UP_ROTATION_X } from './standUpGuess.js';
import { nextOrientation } from '../sell/orientationStep.js';

const lying = { width: 0.5, depth: 1.8, height: 0.4 };

describe('standUpGuess', () => {
  it('offers to stand up a lying avatar or animation', () => {
    expect(standUpGuess(lying, { avatar: true })).toEqual({ rotationX: STAND_UP_ROTATION_X, rotationY: 0, rotationZ: 0 });
    expect(standUpGuess(lying, { animation: true })?.rotationX).toBe(STAND_UP_ROTATION_X);
  });
  it('never guesses for an ordinary product, whatever its shape', () => {
    expect(standUpGuess(lying, {})).toBeNull();
    expect(standUpGuess(lying)).toBeNull();
  });
  it('leaves an avatar that already stands, or is only somewhat long, alone', () => {
    expect(standUpGuess({ width: 0.5, depth: 0.4, height: 1.8 }, { avatar: true })).toBeNull();
    expect(standUpGuess({ width: 0.5, depth: 0.7, height: 0.6 }, { avatar: true })).toBeNull();
    expect(standUpGuess({ width: 1.8, depth: 1.9, height: 0.4 }, { avatar: true })).toBeNull();
  });
  it('refuses unreadable dimensions', () => {
    expect(standUpGuess(null, { avatar: true })).toBeNull();
    expect(standUpGuess({ width: 0, depth: 2, height: 1 }, { avatar: true })).toBeNull();
    expect(standUpGuess({ width: NaN, depth: 2, height: 1 }, { avatar: true })).toBeNull();
  });
  it('is a value the server accepts and the Turn button continues from', () => {
    expect(STAND_UP_ROTATION_X).toBeLessThanOrEqual(Math.PI * 2);
    const next = nextOrientation({ orientation: standUpGuess(lying, { avatar: true }) });
    expect(next.rotationX).toBe(0); // one more quarter turn comes back to upright
  });
});
