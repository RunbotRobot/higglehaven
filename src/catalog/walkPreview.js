// #6073 (left from #5758): the seller sees an avatar stand and, on a tap, walk in the wizard's preview before anything is listed.
// The clips are chosen by the same role matching and played by the same code the world uses for a worn avatar (pickAvatarClips,
// playInPlace, closeClipLoop), so what the seller sees is what a shopper will see: which way it faces as it moves, whether the mesh
// tears, whether it slides. Nothing here draws a control: a model with no idle or walk clip gets nothing, and the tap is the only way in.
import * as THREE from 'three';
import { pickAvatarClips } from '../avatarClipNames.js';
import { closeClipLoop } from '../shop/loopClip.js';
import { playInPlace } from '../shop/inPlaceClip.js';

const TAP_MAX_MOVE_PX = 8;
const TAP_MAX_MS = 500;

// `model`: the node the clips are bound to (the container's userData.model, as for a worn avatar). `animations`: every clip of the file.
// `render`: draws one frame. `frame`/`cancelFrame`: requestAnimationFrame and its cancel (injected so a test can drive time).
export function createWalkPreview({ model, animations, clipRoles = null, render, frame = (fn) => requestAnimationFrame(fn), cancelFrame = (id) => cancelAnimationFrame(id), now = () => performance.now() }) {
  const clock = new THREE.Clock(false);
  let mixer = null;
  let actions = {};
  let walking = false;
  let handle = null;
  let last = 0;
  let disposed = false;

  function build(roles) {
    stopLoop();
    mixer?.stopAllAction();
    mixer = null;
    actions = {};
    const picked = pickAvatarClips(animations, ['idle', 'walk'], roles);
    if (!model || !(picked.idle || picked.walk)) return;
    mixer = new THREE.AnimationMixer(model);
    for (const state of ['idle', 'walk']) {
      if (picked[state]) actions[state] = mixer.clipAction(closeClipLoop(playInPlace(picked[state], model, picked.idle)));
    }
    play(walking && actions.walk ? 'walk' : 'idle');
    startLoop();
  }

  function play(state) {
    const next = actions[state];
    if (!next) return;
    for (const [name, action] of Object.entries(actions)) if (name !== state) action.fadeOut?.(0.15);
    next.reset().fadeIn(0.15).play();
  }

  function tick() {
    handle = null;
    if (disposed || !mixer) return;
    const t = now();
    mixer.update(Math.min((t - last) / 1000, 0.1));
    last = t;
    render();
    handle = frame(tick);
  }
  function startLoop() { if (handle === null && mixer && !disposed) { last = now(); handle = frame(tick); } }
  function stopLoop() { if (handle !== null) { cancelFrame(handle); handle = null; } }

  build(clipRoles);

  return {
    // A walk clip is there to show (the idle alone is shown without anything to tap).
    get canWalk() { return !!actions.walk; },
    get walking() { return walking; },
    toggle() {
      if (!actions.walk) return false;
      walking = !walking;
      play(walking ? 'walk' : 'idle');
      return walking;
    },
    // The seller changed which clip plays which role: pick again, keeping whether it is walking if there is still a walk to show.
    setClipRoles(roles) {
      const wasWalking = walking;
      walking = false;
      build(roles);
      if (wasWalking && actions.walk) { walking = true; play('walk'); }
    },
    dispose() { disposed = true; stopLoop(); mixer?.stopAllAction(); mixer = null; actions = {}; },
    // For a test or a live look: which of the two is playing.
    state() { return !mixer ? 'none' : walking && actions.walk ? 'walk' : actions.idle ? 'idle' : 'walk'; },
  };
}

// A tap on the preview (no drag, short, one finger) is the one way to start and stop the walk. Returns what takes it off again.
export function onPreviewTap(canvas, handler) {
  let down = null;
  const onDown = (event) => { down = event.isPrimary === false ? null : { x: event.clientX, y: event.clientY, at: performance.now() }; };
  const onUp = (event) => {
    if (!down) return;
    const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
    const held = performance.now() - down.at;
    down = null;
    if (moved <= TAP_MAX_MOVE_PX && held <= TAP_MAX_MS) handler();
  };
  const onCancel = () => { down = null; };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onCancel);
  return () => {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onCancel);
  };
}
