import { describe, it, expect } from 'vitest';
import { createTouchLiftLog, TOUCH_LIFT_LOG_MAX_LIFTS, TOUCH_LIFT_LOG_MAX_SAMPLES } from './touchLiftLog.js';

const touch = (pointerId, clientX, clientY, extra = {}) => ({ pointerType: 'touch', pointerId, clientX, clientY, pressure: 0.5, width: 20, height: 22, ...extra });

describe('the log of how a touch lifted (#5741)', () => {
  it('keeps the samples before a lift relative to where the finger went down, with what the phone said of pressure and size', () => {
    const log = createTouchLiftLog();
    log.down(touch(1, 100, 200), 1000);
    log.move(touch(1, 104, 200), 1100);
    log.move(touch(1, 104.26, 200.04, { pressure: 0.31, width: 14, height: 15 }), 2180);
    log.move(touch(1, 110, 203, { pressure: 0.1, width: 6, height: 7 }), 2195);
    log.up(touch(1, 110, 203, { pressure: 0 }), 2200);
    const [lift] = log.get();
    expect(lift).toMatchObject({ type: 'touch', cancelled: false, heldMs: 1200, pressureVaried: true, sizeVaried: true });
    expect(lift.samples).toEqual([
      { msBeforeLift: 1200, dx: 0, dy: 0, pressure: 0.5, width: 20, height: 22 },
      { msBeforeLift: 1100, dx: 4, dy: 0, pressure: 0.5, width: 20, height: 22 },
      { msBeforeLift: 20, dx: 4.3, dy: 0, pressure: 0.31, width: 14, height: 15 },
      { msBeforeLift: 5, dx: 10, dy: 3, pressure: 0.1, width: 6, height: 7 },
    ]);
  });

  it('says when a phone reports one pressure and one size for the whole press', () => {
    const log = createTouchLiftLog();
    log.down(touch(7, 10, 10), 0);
    log.move(touch(7, 30, 10), 50);
    log.up(touch(7, 30, 10), 80);
    expect(log.get()[0]).toMatchObject({ pressureVaried: false, sizeVaried: false });
  });

  it('keeps only the last samples of a long press and only the last lifts', () => {
    const log = createTouchLiftLog();
    log.down(touch(1, 0, 0), 0);
    for (let i = 1; i <= 100; i++) log.move(touch(1, i, 0), i * 10);
    log.up(touch(1, 100, 0), 1010);
    const [long] = log.get();
    expect(long.samples).toHaveLength(TOUCH_LIFT_LOG_MAX_SAMPLES);
    expect(long.samples.at(-1)).toMatchObject({ msBeforeLift: 10, dx: 100 });
    for (let n = 2; n <= 12; n++) { log.down(touch(n, n, 0), 2000 + n); log.up(touch(n, n, 0), 2001 + n); }
    expect(log.get()).toHaveLength(TOUCH_LIFT_LOG_MAX_LIFTS);
    expect(log.get().at(-1).heldMs).toBe(1);
  });

  it('follows each finger apart, marks a touch the browser took away, and ignores a mouse', () => {
    const log = createTouchLiftLog();
    log.down({ pointerType: 'mouse', pointerId: 9, clientX: 5, clientY: 5 }, 0);
    log.up({ pointerType: 'mouse', pointerId: 9, clientX: 5, clientY: 5 }, 10);
    log.down(touch(1, 0, 0), 0);
    log.down(touch(2, 300, 300), 5);
    log.move(touch(2, 310, 300), 20);
    log.up(touch(2, 310, 300), 30, true);
    log.up(touch(1, 0, 0), 40);
    const lifts = log.get();
    expect(lifts.map((lift) => [lift.cancelled, lift.heldMs, lift.samples.at(-1).dx])).toEqual([[true, 25, 10], [false, 40, 0]]);
    // What is handed out is a copy.
    lifts[0].samples[0].dx = 999;
    expect(log.get()[0].samples[0].dx).toBe(0);
  });

  it('copes with events that carry no numbers', () => {
    const log = createTouchLiftLog();
    log.down({ pointerType: 'pen', pointerId: 3 }, 0);
    log.move({ pointerType: 'pen', pointerId: 3, clientX: NaN, pressure: undefined }, 5);
    log.up({ pointerType: 'pen', pointerId: 3 }, 9);
    log.up({ pointerType: 'pen', pointerId: 3 }, 12); // a second lift of the same pointer is nothing
    log.move({ pointerType: 'touch', pointerId: 44, clientX: 1, clientY: 1 }, 20); // a move with no press is nothing
    expect(log.get()).toHaveLength(1);
    expect(log.get()[0].samples[0]).toEqual({ msBeforeLift: 9, dx: 0, dy: 0, pressure: 0, width: 0, height: 0 });
  });
});
