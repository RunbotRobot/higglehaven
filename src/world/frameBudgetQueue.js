// #3396: "Moving, looking and drawing never wait on loading." World content
// (building a placed item, setting its level of detail, disposing it) used to be
// processed in one uninterrupted loop, so hundreds of items froze the screen and
// left the controls where they were. This queue runs small units of that work
// for at most a few milliseconds per frame, then hands the rest to the next
// frame, nearest and largest first.
//
// A unit is a function (it may be async). The queue:
//  - runs units in priority order (lower number first, ties in the order they
//    were queued);
//  - runs at least one unit per frame, so work always makes progress, and stops
//    as soon as the frame's time is spent, so a frame overshoots its budget by
//    at most one unit;
//  - awaits a unit that returns a promise before starting the next one (a model
//    still downloading holds its place without blocking anything else);
//  - a unit may name a `ready` promise (a model it will build from, still downloading): the unit takes no place in the
//    order until that promise settles, so one slow download no longer holds every unit behind it (#5685: under a 4x
//    slower CPU one unit's wait held 37 others for 38 s). Its place among the others is by priority once it is ready,
//    and the download itself costs the frame nothing;
//  - lets a whole group of pending units be dropped at once (a load that was
//    superseded by an unload), and keeps going if a unit throws;
//  - run() queues a unit and returns a promise for its result, for a caller
//    that has to know when its own work finished (#3427: undo rebuilding items).
//
// Dependency-free, with the clock and the frame scheduler passed in, so it runs
// in the plain vitest pool.

export class DroppedWorkError extends Error {
  constructor() {
    super('Queued world work was dropped before it ran.');
    this.name = 'DroppedWorkError';
  }
}

const DEFAULT_BUDGET_MS = 4; // the part of a frame world content may use, where frames are quick
// #5678: the budget is a share of the frame, not a fixed time. Four milliseconds is a quarter of a frame at sixty frames a
// second, and on a device (or a scene) that manages ten it is a twenty-fifth: world content then arrives six times more slowly,
// for no gain anyone could see. A large lándlet measured fourteen to forty seconds of empty field on a machine whose frames
// take a third of a second. So a tick may use DEFAULT_BUDGET_SHARE of the time the page lately took between this queue's
// ticks, never less than budgetMs and never more than DEFAULT_BUDGET_CAP_MS (well under a long task). The time is measured from
// the end of one tick to the start of the next, so the queue's own work is not counted and cannot feed itself, and the
// shortest of the last three is used, so one hitch (a collection, a tab coming back) changes nothing.
const DEFAULT_BUDGET_SHARE = 0.2;
const DEFAULT_BUDGET_CAP_MS = 20;
const GAPS_KEPT = 3;
// A wait longer than this between ticks is not a frame (the queue was empty, or the tab was hidden): the history starts again.
const GAP_RESET_MS = 2000;

export function createFrameBudgetQueue({
  budgetMs = DEFAULT_BUDGET_MS,
  budgetShare = DEFAULT_BUDGET_SHARE,
  budgetCapMs = DEFAULT_BUDGET_CAP_MS,
  now = () => performance.now(),
  schedule = (callback) => requestAnimationFrame(callback),
  onError = (error) => console.error('Queued world work failed:', error),
} = {}) {
  const heap = []; // entries { priority, seq, unit, group, dropped }
  const byGroup = new Map(); // group -> Set of live entries
  let seq = 0;
  let live = 0; // entries queued and not dropped or run
  let running = null; // the unit being awaited now: { label, startedAt } (#5685: names what holds a tick)
  let waiting = 0; // of those, held out of the order until their `ready` promise settles
  let waitingLongestMs = 0; // the longest any unit waited for its `ready`
  let scheduled = false; // a frame tick has been asked for
  let ticking = false; // a tick is running (possibly awaiting an async unit)
  let ticks = 0;
  let unitsRun = 0;
  let longestTickMs = 0;
  let tickStart = null; // when the running tick began (null between ticks)
  let lastTickEnd = null; // when the last tick ended, while another was already asked for
  const gaps = []; // the last few waits from a tick's end to the next tick's start
  let tickBudgetMs = budgetMs; // what the running (or next) tick may use

  // #5678: see DEFAULT_BUDGET_SHARE. Called at the start of a tick.
  function budgetForTick(start) {
    if (lastTickEnd === null || start - lastTickEnd > GAP_RESET_MS) {
      gaps.length = 0;
    } else {
      gaps.push(start - lastTickEnd);
      if (gaps.length > GAPS_KEPT) gaps.shift();
    }
    if (gaps.length < GAPS_KEPT) return budgetMs;
    return Math.min(Math.max(budgetMs, budgetShare * Math.min(...gaps)), Math.max(budgetMs, budgetCapMs));
  }

  const before = (a, b) => a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq);

  function push(entry) {
    heap.push(entry);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!before(heap[i], heap[parent])) break;
      [heap[i], heap[parent]] = [heap[parent], heap[i]];
      i = parent;
    }
  }

  function pop() {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        const right = left + 1;
        let smallest = i;
        if (left < heap.length && before(heap[left], heap[smallest])) smallest = left;
        if (right < heap.length && before(heap[right], heap[smallest])) smallest = right;
        if (smallest === i) break;
        [heap[i], heap[smallest]] = [heap[smallest], heap[i]];
        i = smallest;
      }
    }
    return top;
  }

  function release(entry) {
    if (entry.group === null) return;
    const set = byGroup.get(entry.group);
    if (!set) return;
    set.delete(entry);
    if (!set.size) byGroup.delete(entry.group);
  }

  function requestTick() {
    if (scheduled || ticking || live - waiting <= 0) return; // nothing but units still waiting for their download
    scheduled = true;
    schedule(tick);
  }

  async function runEntry(entry) {
    release(entry);
    live -= 1;
    unitsRun += 1;
    running = { label: entry.label, startedAt: now() };
    try {
      await entry.unit();
    } catch (error) {
      onError(error);
    } finally {
      running = null;
    }
  }

  async function tick() {
    scheduled = false;
    if (ticking) return;
    ticking = true;
    ticks += 1;
    const start = now();
    tickStart = start;
    tickBudgetMs = budgetForTick(start);
    try {
      while (heap.length) {
        const entry = pop();
        if (entry.dropped) continue;
        await runEntry(entry);
        if (now() - start >= tickBudgetMs) break;
      }
    } finally {
      ticking = false;
      tickStart = null;
      const end = now();
      const spent = end - start;
      if (spent > longestTickMs) longestTickMs = spent;
      // Only a tick that is followed straight away by another measures a frame; an empty queue leaves no gap to read.
      lastTickEnd = live > 0 ? end : null;
    }
    requestTick();
  }

  // Queue a unit. `priority`: lower runs first. `group`: anything usable as a
  // Map key (a landlet entry, a load token) so dropGroup can cancel it later.
  function enqueue(unit, { priority = 0, group = null, ready = null, label = '' } = {}) {
    const entry = { priority, seq: seq += 1, unit, group, dropped: false, label };
    live += 1;
    if (ready && typeof ready.then === 'function') {
      // Held out of the order until the promise settles (either way: a failed download is the unit's own to report).
      waiting += 1;
      entry.isWaiting = true;
      const arrive = () => {
        if (entry.isWaiting) {
          entry.isWaiting = false;
          waiting -= 1;
        }
        waitingLongestMs = Math.max(waitingLongestMs, now() - entry.queuedAt);
        if (!entry.dropped) push(entry);
        requestTick();
      };
      entry.queuedAt = now();
      ready.then(arrive, arrive);
    } else {
      push(entry);
    }
    if (group !== null) {
      if (!byGroup.has(group)) byGroup.set(group, new Set());
      byGroup.get(group).add(entry);
    }
    requestTick();
    return entry;
  }

  // Like enqueue, but returns a promise for the unit's result. A unit that
  // throws rejects the promise (it is the caller's to handle, so onError is not
  // called); a unit whose group is dropped before it ran rejects with
  // DroppedWorkError so nobody waits forever.
  function run(unit, options = {}) {
    return new Promise((resolve, reject) => {
      const entry = enqueue(async () => {
        try {
          resolve(await unit());
        } catch (error) {
          reject(error);
        }
      }, options);
      entry.onDrop = () => reject(new DroppedWorkError());
    });
  }

  // Cancel every pending unit of a group. A unit already running finishes.
  function dropGroup(group) {
    const set = byGroup.get(group);
    if (!set) return 0;
    let dropped = 0;
    for (const entry of set) {
      if (entry.dropped) continue;
      entry.dropped = true;
      live -= 1;
      if (entry.isWaiting) {
        entry.isWaiting = false;
        waiting -= 1;
      }
      dropped += 1;
      entry.onDrop?.();
    }
    byGroup.delete(group);
    return dropped;
  }

  // Run everything now, ignoring the budget. For tests, and for the rare caller
  // that must see the work finished (never the render loop).
  async function drain() {
    while (heap.length) {
      const entry = pop();
      if (entry.dropped) continue;
      await runEntry(entry);
    }
  }

  return {
    enqueue,
    run,
    dropGroup,
    drain,
    pending: () => live,
    // #4483: what is left of the running tick's budget (the whole budget between ticks). A unit that does its work in
    // slices of its own sizes the first one by this, so it does not take a second budget after others used the first.
    tickRemainingMs: () => (tickStart === null ? budgetMs : Math.max(0, tickBudgetMs - (now() - tickStart))),
    // #4391: whether a group still has work waiting (an item not yet built).
    hasPending: (group) => (byGroup.get(group)?.size ?? 0) > 0,
    stats: () => ({ ticks, unitsRun, longestTickMs, pending: live, tickBudgetMs, waiting, waitingLongestMs, running: running ? { label: running.label, ms: now() - running.startedAt } : null }),
  };
}

// The shared queue every mode's loaders use.
export const worldWorkQueue = createFrameBudgetQueue();
