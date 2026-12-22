import { describe, it, expect } from 'vitest';
import { createTurntable, AUTO_TURN_RAD_PER_S, SWIPE_RAD_PER_PX, RESUME_DELAY_MS, EASE_BACK_MS } from './cardTurntable.js';

// Real frames are short; one step is clamped (a stalled frame is not a leap), so time passes in 50 ms frames.
function run(t, ms) { for (let left = ms; left > 0; left -= 50) t.step(Math.min(50, left)); }

describe('the product card turntable (#5495)', () => {
  it('turns slowly by itself: a full turn in about fifteen seconds', () => {
    const t = createTurntable();
    run(t, 15000);
    expect(Math.min(t.angle, 2 * Math.PI - t.angle)).toBeCloseTo(0, 1); // back where it began (wrapped)
    const half = createTurntable();
    run(half, 7500);
    expect(half.angle).toBeCloseTo(Math.PI, 1);
    expect(AUTO_TURN_RAD_PER_S).toBeCloseTo((2 * Math.PI) / 15, 6);
  });

  it('turns by hand with a swipe, following the finger, and holds still while it is held', () => {
    const t = createTurntable();
    t.grab();
    t.drag(100);
    expect(t.angle).toBeCloseTo(100 * SWIPE_RAD_PER_PX, 6);
    const held = t.angle;
    run(t, 1000); // finger still down: no automatic turn
    expect(t.angle).toBeCloseTo(held, 6);
    t.drag(-100);
    expect(t.angle).toBeCloseTo(0, 6);
  });

  it('ignores a move with no finger down, and a move that is not a number', () => {
    const t = createTurntable();
    t.drag(50);
    expect(t.angle).toBe(0);
    t.grab();
    t.drag(NaN);
    expect(t.angle).toBe(0);
  });

  it('resumes the slow turn a moment after the finger lifts, easing up to speed', () => {
    const t = createTurntable();
    t.grab(); t.release();
    const at = t.angle;
    run(t, RESUME_DELAY_MS); // still waiting
    expect(t.angle).toBeCloseTo(at, 6);
    expect(t.autoTurning).toBe(false);
    run(t, EASE_BACK_MS / 2);
    const mid = t.angle - at;
    expect(mid).toBeGreaterThan(0);
    expect(t.autoTurning).toBe(true);
    // Fully eased in, one second turns it by the slow speed and no more.
    run(t, EASE_BACK_MS);
    const before = t.angle;
    run(t, 1000);
    expect(t.angle - before).toBeCloseTo(AUTO_TURN_RAD_PER_S, 3);
    // And the ease-in turned it less than full speed would have over that half-ramp.
    expect(mid).toBeLessThan(AUTO_TURN_RAD_PER_S * (EASE_BACK_MS / 2 / 1000));
  });

  it('a second swipe during the wait starts the wait again', () => {
    const t = createTurntable();
    t.grab(); t.release();
    run(t, 1000);
    t.grab(); t.drag(10); t.release();
    const at = t.angle;
    run(t, 1000);
    expect(t.angle).toBeCloseTo(at, 6);
  });

  it('does not turn by itself under reduced motion, but a swipe still works', () => {
    const t = createTurntable({ reducedMotion: true });
    run(t, 20000);
    expect(t.angle).toBe(0);
    expect(t.autoTurning).toBe(false);
    t.grab(); t.drag(40); t.release(); run(t, 20000);
    expect(t.angle).toBeCloseTo(40 * SWIPE_RAD_PER_PX, 6);
    t.setReducedMotion(false);
    run(t, 5000);
    expect(t.angle).toBeGreaterThan(40 * SWIPE_RAD_PER_PX);
  });

  it('keeps the angle within one turn, and a stalled frame is not a leap', () => {
    const t = createTurntable();
    t.grab(); t.drag(10000); t.drag(-30000);
    expect(t.angle).toBeGreaterThanOrEqual(0);
    expect(t.angle).toBeLessThan(2 * Math.PI);
    const s = createTurntable();
    s.step(60000); // a minute-long stall counts as a quarter second
    expect(s.angle).toBeCloseTo(AUTO_TURN_RAD_PER_S * 0.25, 6);
  });
});
