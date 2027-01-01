// #6093: a set of handles (three.js transform controls) that is not shown costs nothing.
//
// The move axes, the turn rings and the trim handles of Build, and the turn rings of a Sell card, each have a helper that
// is added to the scene once and stays there in every mode. three.js does not stop its every-frame matrix pass at what is
// not visible, and the controls' own pass moves, turns and scales every handle to face the camera each time: more than
// 300 objects for the four sets, 0.8 ms of every Shop frame at phone speed, for handles nobody can see.
//
// So a helper rests while it is not visible: its pass is skipped. The moment it is shown (attach() shows it, and Build
// shows and hides the move axes itself) its handles are brought up to date there and then, not at the next frame, so a
// press that arrives before a frame has been drawn still finds each handle where it will be drawn.
//
// Its own file, importing nothing, so it can be unit-tested with a plain three.js object.
export function restWhileHidden(helper) {
  const pass = helper.updateMatrixWorld;
  let shown = helper.visible;
  helper.restsWhileHidden = true; // read by the scene count of scripts/live-site.mjs
  helper.updateMatrixWorld = function updateMatrixWorldUnlessHidden(force) {
    if (shown) pass.call(this, force);
  };
  Object.defineProperty(helper, 'visible', {
    configurable: true,
    enumerable: true,
    get() { return shown; },
    set(value) {
      const was = shown;
      shown = value;
      // Brought up to date now, unless the thing it is attached to is not in the scene yet: the controls' pass complains
      // about that, and the next frame's pass, which is when it was always first worked out, finds it in place.
      const attached = helper.controls?.object;
      if (value && !was && (!attached || attached.parent)) pass.call(helper, true);
    },
  });
  return helper;
}
