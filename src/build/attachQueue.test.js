// #6098: the queue of products waiting for their cheaper versions in Build.
import { describe, expect, it } from 'vitest';
import { createAttachQueue } from './attachQueue.js';

// A clock the test moves: reading a distance and attaching a product each cost what the test says.
function setup({ count, readCostMs = 0, attachCostMs = 1, sliceMs = 4, waitShare, maxSliceMs }) {
  let nowMs = 0;
  let reads = 0;
  const attached = [];
  const queue = createAttachQueue({
    sliceMs,
    waitShare,
    maxSliceMs,
    now: () => nowMs,
    distanceOf(object) { reads += 1; nowMs += readCostMs; return object.dist; },
    attach(object) { attached.push(object); nowMs += attachCostMs; },
  });
  const objects = Array.from({ length: count }, (_, index) => ({ name: `p${index}`, dist: (index * 7919) % count }));
  objects.forEach((object) => queue.push(object));
  return { queue, objects, attached, reads: () => reads, resetReads: () => { reads = 0; }, pass: (ms) => { nowMs += ms; } };
}

describe('the attach queue', () => {
  it('attaches the nearest first', () => {
    const { queue, attached } = setup({ count: 50, attachCostMs: 0.5, sliceMs: 4 });
    expect(queue.drain()).toBe(8);
    expect(attached.map((object) => object.dist)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(queue.size).toBe(42);
  });

  // The fault: 5,800 bricks waiting, and putting them in order took longer than the slice, so a drain
  // attached nothing and the next one sorted again.
  it('attaches a full slice of products however long putting a long queue in order took', () => {
    const { queue, attached } = setup({ count: 5800, readCostMs: 0.01, attachCostMs: 1, sliceMs: 4 }); // 58 ms to read the distances
    expect(queue.drain()).toBe(4);
    expect(attached.map((object) => object.dist)).toEqual([0, 1, 2, 3]);
  });

  it('puts the queue in order once, not on every drain', () => {
    const { queue, reads, resetReads } = setup({ count: 5800 });
    queue.drain();
    expect(reads()).toBe(5800);
    resetReads();
    for (let i = 0; i < 20; i++) queue.drain();
    expect(reads()).toBe(0);
    expect(queue.size).toBe(5800 - 21 * 4);
  });

  it('attaches at least one product a drain even when one attach is longer than the slice', () => {
    const { queue, attached } = setup({ count: 10, attachCostMs: 9, sliceMs: 4 });
    expect(queue.drain()).toBe(1);
    expect(queue.drain()).toBe(1);
    expect(attached.map((object) => object.dist)).toEqual([0, 1]);
  });

  it('takes a product added later in its place, and orders again when the distances moved', () => {
    const { queue, objects, attached, reads, resetReads } = setup({ count: 20, attachCostMs: 4 });
    queue.drain(); // dist 0
    queue.push({ name: 'new', dist: 0.5 });
    queue.drain();
    expect(attached[1].name).toBe('new');
    // The point looked at moves to the far end: what was farthest is now nearest.
    objects.forEach((object) => { object.dist = 100 - object.dist; });
    resetReads();
    queue.drain(); // not told yet: still the old order
    expect(attached[2].dist).toBe(100 - 1);
    expect(reads()).toBe(0);
    queue.moved();
    queue.drain();
    expect(attached[3].dist).toBe(100 - 19);
    expect(reads()).toBe(18); // 21 pushed, three attached
  });

  it('keeps products whose distance is not known for last, in the order they were added', () => {
    let nowMs = 0;
    const attached = [];
    const queue = createAttachQueue({ sliceMs: 100, now: () => nowMs, distanceOf: (object) => object.dist, attach: (object) => { attached.push(object.name); nowMs += 1; } });
    [{ name: 'a' }, { name: 'b', dist: 3 }, { name: 'c' }, { name: 'd', dist: 1 }, { name: 'e', dist: NaN }].forEach((object) => queue.push(object));
    expect(queue.drain()).toBe(5);
    expect(attached).toEqual(['d', 'b', 'a', 'c', 'e']);
    expect(queue.drain()).toBe(0);
  });

  // #6098, second slice: where the main thread is busy between the queue's turns, a turn may use a share of the wait.
  describe('a drain that had to wait for its turn', () => {
    const options = { count: 1000, attachCostMs: 1, sliceMs: 4, waitShare: 0.1, maxSliceMs: 32 };

    it('takes the plain slice when turns come quickly', () => {
      const { queue, pass } = setup(options);
      expect(queue.drain()).toBe(4);
      pass(4);
      expect(queue.drain()).toBe(4);
      pass(30);
      expect(queue.drain()).toBe(4); // a tenth of 30 ms is under the slice
    });

    it('takes a tenth of a long wait, and never more than the cap', () => {
      const { queue, pass } = setup(options);
      queue.drain();
      pass(200);
      expect(queue.drain()).toBe(20);
      pass(600);
      expect(queue.drain()).toBe(32);
      pass(5000);
      expect(queue.drain()).toBe(32);
    });

    it('takes the plain slice on the first drain after the queue was empty, however long the page was quiet', () => {
      const { queue, pass } = setup({ ...options, count: 3 });
      expect(queue.drain()).toBe(3); // emptied
      pass(60000);
      for (let i = 0; i < 100; i++) queue.push({ name: `late${i}`, dist: i });
      pass(500);
      expect(queue.drain()).toBe(4);
    });

    it('keeps the fixed slice when no share is given', () => {
      const { queue, pass } = setup({ count: 100, attachCostMs: 1, sliceMs: 4 });
      queue.drain();
      pass(1000);
      expect(queue.drain()).toBe(4);
    });
  });
});
