// #6098: the queue of placed products whose cheaper versions have loaded and wait to be attached, nearest
// to the point looked at first (what the builder looks at leaves the wait first).
//
// It used to be one array sorted from scratch at the start of every drain, with the sort counted against
// the drain's few milliseconds. With 5,800 bricks waiting on the fleet's lándlet the sort was the whole
// slice at phone speed: of 60 drains in the first 20 seconds of Build, 5 attached anything, and ten
// bricks in all had their versions when the hold of #4003 ran out and everything drew from its full model.
//
// So the order is worked out only when it can have changed (something was added, or the caller says the
// distances moved), from distances read once each; the nearest is taken off the end; the slice's clock
// starts after the ordering; and every drain attaches at least one, so no drain is all overhead.
//
// A drain that had to wait for its turn may go on longer (#6098, second slice). The queue drains on its own timers, and
// where the main thread is busy between them (on the fleet's lándlet under software GL a frame of 5,000 full bricks took
// 0.6 to 4 s) a fixed few milliseconds a turn left the versions minutes away, while those versions are what makes the
// frames cheap. So a drain may use waitShare of the time the queue has waited since the last drain ended, never less
// than sliceMs and never more than maxSliceMs: nothing changes where turns come quickly, and where they come once in
// half a second the cost is a bounded tenth on top of a wait that is already there. The first drain after the queue was
// empty has waited for nothing and gets the plain slice, so a burst arriving on a quiet page is not one long task.
//
// distanceOf(object): metres from the point looked at (undefined counts as farthest).
// attach(object): attaches one product's versions. sliceMs: how long one drain may go on attaching.
export function createAttachQueue({ distanceOf, attach, sliceMs, waitShare = 0, maxSliceMs = sliceMs, now = () => performance.now() }) {
  let queue = []; // farthest first once ordered
  let ordered = true;
  let waitingSinceMs = null; // when the last drain ended with products still waiting

  function order() {
    const count = queue.length;
    const keys = new Float64Array(count);
    const places = new Array(count);
    for (let i = 0; i < count; i++) {
      const distance = distanceOf(queue[i]);
      keys[i] = Number.isFinite(distance) ? distance : Infinity;
      places[i] = i;
    }
    // Farthest first; among equals the one added first stays nearer the end, so it is attached first.
    places.sort((a, b) => (keys[b] - keys[a]) || (b - a));
    const next = new Array(count);
    for (let i = 0; i < count; i++) next[i] = queue[places[i]];
    queue = next;
    ordered = true;
  }

  return {
    get size() { return queue.length; },
    push(object) {
      queue.push(object);
      ordered = false;
    },
    // The distances changed enough that the order may be wrong (the point looked at moved).
    moved() {
      if (queue.length > 1) ordered = false;
    },
    // Attaches the nearest for about sliceMs (longer after a long wait, see above), at least one. Returns how many it attached.
    drain() {
      if (queue.length === 0) return 0;
      const waitedMs = waitingSinceMs === null ? 0 : now() - waitingSinceMs;
      const budgetMs = Math.min(maxSliceMs, Math.max(sliceMs, waitedMs * waitShare));
      if (!ordered) {
        if (queue.length > 1) order();
        else ordered = true;
      }
      const startMs = now();
      let attached = 0;
      do {
        attach(queue.pop());
        attached += 1;
      } while (queue.length > 0 && now() - startMs < budgetMs);
      waitingSinceMs = queue.length > 0 ? now() : null;
      return attached;
    },
  };
}
