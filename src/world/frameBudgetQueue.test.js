import { describe, expect, it } from 'vitest';
import { DroppedWorkError, createFrameBudgetQueue } from './frameBudgetQueue.js';

// A fake clock and frame scheduler: a "frame" runs only when the test says so.
function harness({ budgetMs = 4 } = {}) {
  let clock = 0;
  const frames = [];
  const errors = [];
  const queue = createFrameBudgetQueue({
    budgetMs,
    now: () => clock,
    schedule: (callback) => frames.push(callback),
    onError: (error) => errors.push(error),
  });
  return {
    queue,
    errors,
    advance: (ms) => { clock += ms; },
    frameCount: () => frames.length,
    // Run the next scheduled frame to completion; false if none was scheduled.
    async runFrame() {
      const callback = frames.shift();
      if (!callback) return false;
      await callback();
      return true;
    },
    async runAllFrames() {
      let n = 0;
      while (await this.runFrame()) n += 1;
      return n;
    },
  };
}

describe('frameBudgetQueue (#3396)', () => {
  it('runs units in priority order, ties in the order queued', async () => {
    const h = harness({ budgetMs: 1000 });
    const order = [];
    h.queue.enqueue(() => order.push('c'), { priority: 5 });
    h.queue.enqueue(() => order.push('a1'), { priority: 1 });
    h.queue.enqueue(() => order.push('b'), { priority: 3 });
    h.queue.enqueue(() => order.push('a2'), { priority: 1 });
    await h.runAllFrames();
    expect(order).toEqual(['a1', 'a2', 'b', 'c']);
  });

  it('stops a frame once its time is spent, and carries the rest to the next frame', async () => {
    const h = harness({ budgetMs: 4 });
    const ran = [];
    for (let i = 0; i < 6; i += 1) h.queue.enqueue(() => { h.advance(2); ran.push(i); }, { priority: i });
    await h.runFrame();
    expect(ran).toEqual([0, 1]); // 2 ms each: the 4 ms budget is spent after two
    await h.runFrame();
    expect(ran).toEqual([0, 1, 2, 3]);
    expect(h.queue.pending()).toBe(2);
    await h.runAllFrames();
    expect(ran).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('never runs past the budget by more than one unit', async () => {
    const h = harness({ budgetMs: 4 });
    for (let i = 0; i < 40; i += 1) h.queue.enqueue(() => h.advance(1.5), { priority: i });
    await h.runAllFrames();
    expect(h.queue.stats().longestTickMs).toBeLessThanOrEqual(4 + 1.5);
  });

  it('always runs at least one unit per frame, even one longer than the budget', async () => {
    const h = harness({ budgetMs: 4 });
    const ran = [];
    h.queue.enqueue(() => { h.advance(50); ran.push('slow'); }, { priority: 1 });
    h.queue.enqueue(() => ran.push('next'), { priority: 2 });
    await h.runFrame();
    expect(ran).toEqual(['slow']);
    await h.runFrame();
    expect(ran).toEqual(['slow', 'next']);
  });

  it('schedules one frame at a time, and none when idle', async () => {
    const h = harness();
    expect(h.frameCount()).toBe(0);
    h.queue.enqueue(() => {});
    h.queue.enqueue(() => {});
    expect(h.frameCount()).toBe(1);
    await h.runAllFrames();
    expect(h.frameCount()).toBe(0);
    expect(h.queue.pending()).toBe(0);
  });

  it('drops every pending unit of a group and leaves the others', async () => {
    const h = harness({ budgetMs: 1000 });
    const ran = [];
    const loadA = { name: 'load A' };
    const loadB = { name: 'load B' };
    for (let i = 0; i < 3; i += 1) h.queue.enqueue(() => ran.push(`A${i}`), { group: loadA, priority: i });
    for (let i = 0; i < 2; i += 1) h.queue.enqueue(() => ran.push(`B${i}`), { group: loadB, priority: i + 10 });
    expect(h.queue.dropGroup(loadA)).toBe(3);
    expect(h.queue.pending()).toBe(2);
    await h.runAllFrames();
    expect(ran).toEqual(['B0', 'B1']);
  });

  it('dropping a group that is gone, or already empty, is harmless', () => {
    const h = harness();
    expect(h.queue.dropGroup({})).toBe(0);
    const group = {};
    h.queue.enqueue(() => {}, { group });
    h.queue.dropGroup(group);
    expect(h.queue.dropGroup(group)).toBe(0);
  });

  it('a unit that is already running when its group is dropped finishes', async () => {
    const h = harness({ budgetMs: 1000 });
    const group = {};
    const ran = [];
    h.queue.enqueue(() => { ran.push('first'); h.queue.dropGroup(group); }, { group, priority: 1 });
    h.queue.enqueue(() => ran.push('second'), { group, priority: 2 });
    await h.runAllFrames();
    expect(ran).toEqual(['first']);
  });

  it('awaits an async unit before starting the next one', async () => {
    const h = harness({ budgetMs: 1000 });
    const log = [];
    h.queue.enqueue(async () => {
      log.push('start 1');
      await Promise.resolve();
      await Promise.resolve();
      log.push('end 1');
    }, { priority: 1 });
    h.queue.enqueue(() => log.push('2'), { priority: 2 });
    await h.runAllFrames();
    expect(log).toEqual(['start 1', 'end 1', '2']);
  });

  describe('a unit whose download is not ready takes no place in the order (#5685)', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('lets the units behind it run, and runs it once its download is ready', async () => {
      const h = harness({ budgetMs: 1000 });
      const log = [];
      let download;
      h.queue.enqueue(() => log.push('1'), { priority: 1, ready: new Promise((resolve) => { download = resolve; }) });
      h.queue.enqueue(() => log.push('2'), { priority: 2 });
      h.queue.enqueue(() => log.push('3'), { priority: 3 });
      await h.runAllFrames();
      expect(log).toEqual(['2', '3']);
      expect(h.queue.stats().waiting).toBe(1);
      download();
      await settle();
      await h.runAllFrames();
      expect(log).toEqual(['2', '3', '1']);
      expect(h.queue.stats().waiting).toBe(0);
      expect(h.queue.pending()).toBe(0);
    });

    it('keeps priority order among the units once they are ready', async () => {
      const h = harness({ budgetMs: 1000 });
      const log = [];
      let first;
      let second;
      h.queue.enqueue(() => log.push('far'), { priority: 5, ready: new Promise((resolve) => { first = resolve; }) });
      h.queue.enqueue(() => log.push('near'), { priority: 1, ready: new Promise((resolve) => { second = resolve; }) });
      first();
      second();
      await settle();
      await h.runAllFrames();
      expect(log).toEqual(['near', 'far']);
    });

    it('does not ask for a frame every frame while nothing is ready', async () => {
      const h = harness({ budgetMs: 1000 });
      let download;
      h.queue.enqueue(() => {}, { ready: new Promise((resolve) => { download = resolve; }) });
      expect(h.frameCount()).toBe(0);
      await h.runAllFrames();
      expect(h.frameCount()).toBe(0);
      download();
      await settle();
      expect(h.frameCount()).toBe(1);
    });

    it('a failed download still releases the unit, which reports it itself', async () => {
      const h = harness({ budgetMs: 1000 });
      const log = [];
      let fail;
      h.queue.enqueue(() => log.push('ran'), { ready: new Promise((resolve, reject) => { fail = reject; }) });
      fail(new Error('download failed'));
      await settle();
      await h.runAllFrames();
      expect(log).toEqual(['ran']);
    });

    it('dropping its group while it waits drops it, and leaves the rest running', async () => {
      const h = harness({ budgetMs: 1000 });
      const log = [];
      let download;
      h.queue.enqueue(() => log.push('dropped'), { group: 'a', ready: new Promise((resolve) => { download = resolve; }) });
      h.queue.enqueue(() => log.push('kept'), { group: 'b' });
      expect(h.queue.dropGroup('a')).toBe(1);
      await h.runAllFrames();
      expect(log).toEqual(['kept']);
      download();
      await settle();
      await h.runAllFrames();
      expect(log).toEqual(['kept']);
      expect(h.queue.stats().waiting).toBe(0);
      expect(h.queue.pending()).toBe(0);
    });

    it('records the longest a unit waited', async () => {
      const h = harness({ budgetMs: 1000 });
      let download;
      h.queue.enqueue(() => {}, { ready: new Promise((resolve) => { download = resolve; }) });
      h.advance(700);
      download();
      await settle();
      expect(h.queue.stats().waitingLongestMs).toBe(700);
    });
  });

  it('keeps going when a unit throws, and reports the error', async () => {
    const h = harness({ budgetMs: 1000 });
    const ran = [];
    h.queue.enqueue(() => { throw new Error('boom'); }, { priority: 1 });
    h.queue.enqueue(async () => { throw new Error('async boom'); }, { priority: 2 });
    h.queue.enqueue(() => ran.push('after'), { priority: 3 });
    await h.runAllFrames();
    expect(ran).toEqual(['after']);
    expect(h.errors.map((e) => e.message)).toEqual(['boom', 'async boom']);
  });

  it('runs a unit queued from inside another unit', async () => {
    const h = harness({ budgetMs: 1000 });
    const ran = [];
    h.queue.enqueue(() => {
      ran.push('outer');
      h.queue.enqueue(() => ran.push('inner'), { priority: 0 });
    }, { priority: 1 });
    await h.runAllFrames();
    expect(ran).toEqual(['outer', 'inner']);
  });

  it('drain runs everything at once, ignoring the budget', async () => {
    const h = harness({ budgetMs: 1 });
    const ran = [];
    for (let i = 0; i < 5; i += 1) h.queue.enqueue(() => { h.advance(10); ran.push(i); }, { priority: i });
    await h.queue.drain();
    expect(ran).toEqual([0, 1, 2, 3, 4]);
    expect(h.queue.pending()).toBe(0);
  });

  it('counts the frames and units it ran', async () => {
    const h = harness({ budgetMs: 4 });
    for (let i = 0; i < 5; i += 1) h.queue.enqueue(() => h.advance(2), { priority: i });
    await h.runAllFrames();
    expect(h.queue.stats()).toMatchObject({ unitsRun: 5, ticks: 3, pending: 0 });
  });

  describe('run (#3427)', () => {
    it('resolves with the unit\'s result once a frame has run it', async () => {
      const h = harness();
      const promise = h.queue.run(() => 42);
      let settled = false;
      promise.then(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false); // nothing runs until a frame does
      await h.runAllFrames();
      await expect(promise).resolves.toBe(42);
    });

    it('awaits an async unit and resolves with its value', async () => {
      const h = harness();
      const promise = h.queue.run(async () => { await Promise.resolve(); return 'built'; });
      await h.runAllFrames();
      await expect(promise).resolves.toBe('built');
    });

    it('rejects the promise when the unit throws, without calling onError, and keeps going', async () => {
      const h = harness({ budgetMs: 1000 });
      const failing = h.queue.run(() => { throw new Error('boom'); });
      const after = h.queue.run(() => 'still ran');
      await h.runAllFrames();
      await expect(failing).rejects.toThrow('boom');
      await expect(after).resolves.toBe('still ran');
      expect(h.errors).toEqual([]);
    });

    it('orders run units with enqueued ones by priority', async () => {
      const h = harness({ budgetMs: 1000 });
      const order = [];
      h.queue.enqueue(() => order.push('enqueued-late'), { priority: 9 });
      const a = h.queue.run(() => { order.push('run-1'); }, { priority: 1 });
      const b = h.queue.run(() => { order.push('run-2'); }, { priority: 1 });
      await h.runAllFrames();
      await Promise.all([a, b]);
      expect(order).toEqual(['run-1', 'run-2', 'enqueued-late']);
    });

    it('queues many units up front and finishes them across frames inside the budget', async () => {
      const h = harness({ budgetMs: 4 });
      const promises = Array.from({ length: 10 }, (_, i) => h.queue.run(() => { h.advance(1); return i; }));
      const frames = await h.runAllFrames();
      expect(frames).toBeGreaterThan(1); // not all in one tick
      await expect(Promise.all(promises)).resolves.toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    it('rejects with DroppedWorkError when its group is dropped before it ran', async () => {
      const h = harness();
      const group = {};
      const promise = h.queue.run(() => 'never', { group });
      const caught = promise.catch((error) => error);
      expect(h.queue.dropGroup(group)).toBe(1);
      expect(await caught).toBeInstanceOf(DroppedWorkError);
    });
  });
});

// #5678: the budget is a share of the frame where frames are slow, so a slow device (or a heavy scene) does not also load
// several times more slowly. Each unit here takes 2 ms; a "frame" is the wait the test puts between two ticks.
describe('frameBudgetQueue: the budget is a share of a slow frame (#5678)', () => {
  // Runs `frames` ticks with `gapMs` between them and returns how many units each tick ran.
  async function unitsPerTick(h, gaps) {
    const counts = [];
    let ran = 0;
    for (let i = 0; i < 400; i += 1) h.queue.enqueue(() => { h.advance(2); ran += 1; });
    for (const gapMs of gaps) {
      const before = ran;
      await h.runFrame();
      counts.push(ran - before);
      h.advance(gapMs);
    }
    return counts;
  }

  it('at sixty frames a second nothing changes: four milliseconds a frame', async () => {
    const h = harness();
    expect(await unitsPerTick(h, [12, 12, 12, 12, 12, 12])).toEqual([2, 2, 2, 2, 2, 2]);
    expect(h.queue.stats().tickBudgetMs).toBe(4);
  });

  it('once three frames in a row have been slow, a tick may use a fifth of one, up to twenty milliseconds', async () => {
    const h = harness();
    // 50 ms between ticks: a fifth is 10 ms, five units. The first three ticks are still measuring.
    expect(await unitsPerTick(h, [50, 50, 50, 50, 50])).toEqual([2, 2, 2, 5, 5]);
    const slow = harness();
    // A third of a second between ticks (the machine that measured #5678): the cap, ten units a tick, five times the old rate.
    expect(await unitsPerTick(slow, [300, 300, 300, 300, 300])).toEqual([2, 2, 2, 10, 10]);
    expect(slow.queue.stats().tickBudgetMs).toBe(20);
  });

  it('one hitch among quick frames changes nothing, and quick frames bring the budget straight back down', async () => {
    const h = harness();
    expect(await unitsPerTick(h, [12, 12, 12, 900, 12, 12, 12])).toEqual([2, 2, 2, 2, 2, 2, 2]);
    const recovering = harness();
    expect(await unitsPerTick(recovering, [300, 300, 300, 300, 12, 12])).toEqual([2, 2, 2, 10, 10, 2]);
  });

  it('a wait that is not a frame (an empty queue, a hidden tab) starts the measuring again', async () => {
    const h = harness();
    expect(await unitsPerTick(h, [300, 300, 300, 300, 5000, 300, 300])).toEqual([2, 2, 2, 10, 10, 2, 2]);
    // The queue ran dry, then work arrived after a long quiet: the first ticks are at the floor again.
    const dry = harness();
    let ran = 0;
    for (let round = 0; round < 2; round += 1) {
      for (let i = 0; i < 2; i += 1) dry.queue.enqueue(() => { dry.advance(2); ran += 1; });
      await dry.runAllFrames();
      dry.advance(300);
    }
    for (let i = 0; i < 20; i += 1) dry.queue.enqueue(() => { dry.advance(2); ran += 1; });
    const before = ran;
    await dry.runFrame();
    expect(ran - before).toBe(2);
  });

  it('tells a unit that works in slices what is left of the larger budget', async () => {
    const h = harness();
    const left = [];
    for (let i = 0; i < 5; i += 1) {
      h.queue.enqueue(() => { left.push(h.queue.tickRemainingMs()); h.advance(2); }, { priority: i * 10 });
      h.queue.enqueue(() => { h.advance(40); }, { priority: i * 10 + 1 }); // ends each tick
    }
    for (let i = 0; i < 5; i += 1) { await h.runFrame(); h.advance(300); }
    expect(left).toEqual([4, 4, 4, 20, 20]);
  });
});
