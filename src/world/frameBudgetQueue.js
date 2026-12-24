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
//  - a unit that returns a promise (a model still downloading) steps aside: the
//    queue starts the next unit instead of waiting, up to `maxInFlight` waiting
//    units at once, so one slow download no longer holds every unit behind it
//    (#5685: under a 4x slower CPU one wait held 37 units for 38 s). Units are
//    started in priority order; a wait that is over continues on its own.
//    maxInFlight: 1 gives the old one-at-a-time behaviour;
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
const DEFAULT_MAX_IN_FLIGHT = 4; // units waiting on a download or the like at once (#5685)

export function createFrameBudgetQueue({
  budgetMs = DEFAULT_BUDGET_MS,
  maxInFlight = DEFAULT_MAX_IN_FLIGHT,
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
  let inFlight = 0; // started units still waiting on a promise
  let longestWaitMs = 0;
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
    if (scheduled || ticking || live === 0 || inFlight >= maxInFlight) return; // a unit that settles asks again
    scheduled = true;
    schedule(tick);
  }

  async function runEntry(entry) {
    release(entry);
    live -= 1;
    unitsRun += 1;
    try {
      await entry.unit();
    } catch (error) {
      onError(error);
    }
  }

  // Start an entry. A unit that finishes at once is done; one that returns a promise is left to finish on its own: it
  // counts toward maxInFlight until it settles, and settling asks for another tick.
  function startEntry(entry) {
    release(entry);
    live -= 1;
    unitsRun += 1;
    let result;
    try {
      result = entry.unit();
    } catch (error) {
      onError(error);
      return;
    }
    if (result && typeof result.then === 'function') {
      inFlight += 1;
      const startedAt = now();
      const settle = () => {
        inFlight -= 1;
        const waited = now() - startedAt;
        if (waited > longestWaitMs) longestWaitMs = waited;
        requestTick();
      };
      result.then(settle, (error) => {
        onError(error);
        settle();
      });
    }
  }

  function tick() {
    scheduled = false;
    if (ticking) return;
    ticking = true;
    ticks += 1;
    const start = now();
    tickStart = start;
    tickBudgetMs = budgetForTick(start);
    try {
      while (heap.length && inFlight < maxInFlight) {
        const entry = pop();
        if (entry.dropped) continue;
        startEntry(entry);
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
  function enqueue(unit, { priority = 0, group = null } = {}) {
    const entry = { priority, seq: seq += 1, unit, group, dropped: false };
    push(entry);
    live += 1;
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
    stats: () => ({ ticks, unitsRun, longestTickMs, pending: live, tickBudgetMs, inFlight, longestWaitMs }),
  };
}

// The shared queue every mode's loaders use.
export const worldWorkQueue = createFrameBudgetQueue();
