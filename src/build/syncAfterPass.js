// #6102: the batching sync runs on the frame after the version pass, not inside it.
//
// The quarter-second version pass (src/build/lod.js) used to call the batching sync (src/build/batching.js) as its last
// step, so four times a second one frame carried both: on the fleet's lándlet (5,873 bricks) about 9.5 ms of pass and
// 4.6 ms of sync at phone speed on top of the frame's own 5 ms, over the 16.7 ms a frame has, and far more on a pass
// that changed a wall's version (the sync then rebuilds its groups). Nothing reads the sync's outcome within the pass,
// and until the sync runs a batch goes on drawing what it drew, so the sync can wait for the next frame: the two halves
// then fall in two frames, each of which fits.
//
// A forced pass (a first load, a test's tick) is followed by its sync at once, as before: its caller reads the outcome.
export function createSyncAfterPass(sync) {
  let due = null; // the items the last pass considered, while their sync has not run
  return {
    // From the pass, as its onTicked.
    passed(objects, forced = false) {
      if (forced) { due = null; sync(objects); return; }
      due = objects;
    },
    // Each frame, before a pass may run (the pass reuses the list it handed over).
    frame() {
      if (due === null) return false;
      const objects = due;
      due = null;
      sync(objects);
      return true;
    },
    get due() { return due !== null; },
  };
}
