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
// distanceOf(object): metres from the point looked at (undefined counts as farthest).
// attach(object): attaches one product's versions. sliceMs: how long one drain may go on attaching.
export function createAttachQueue({ distanceOf, attach, sliceMs, now = () => performance.now() }) {
  let queue = []; // farthest first once ordered
  let ordered = true;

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
    // Attaches the nearest for about sliceMs, at least one. Returns how many it attached.
    drain() {
      if (queue.length === 0) return 0;
      if (!ordered) {
        if (queue.length > 1) order();
        else ordered = true;
      }
      const startMs = now();
      let attached = 0;
      do {
        attach(queue.pop());
        attached += 1;
      } while (queue.length > 0 && now() - startMs < sliceMs);
      return attached;
    },
  };
}
