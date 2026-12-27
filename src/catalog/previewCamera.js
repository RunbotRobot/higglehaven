// #5785: the model preview in Add a product and in My products' edit size turns with one finger and zooms, and now also slides and zooms
// toward the fingers, so a seller can look closely at the top of a tall model. The same gestures as every other turning view
// ("A gesture means the same thing every time"): one finger turns, two fingers slide and pinch, right-drag or Shift-drag slides, the wheel zooms
// toward the pointer, and a double tap or double click brings the whole model back.
import * as THREE from 'three';

// How far the view's centre may be slid from the model's own centre: the model's bounding radius, so sliding stops with the model still
// partly in view and it cannot be lost. Pure, so it is tested without a camera.
export function clampPanOffset(target, radius) {
  const length = Math.hypot(target.x, target.y, target.z);
  if (!(radius > 0) || length <= radius) return { x: 0, y: 0, z: 0 };
  const excess = (length - radius) / length;
  const back = (v) => (v === 0 ? 0 : -v * excess); // no negative zero
  return { x: back(target.x), y: back(target.y), z: back(target.z) };
}

const DOUBLE_TAP_MS = 350; // two taps within this are a double tap
const DOUBLE_TAP_SLOP_PX = 12; // a touch that moves further than this is a turn or a slide, not a tap

// A touch that went down and came up: is it a still tap, and with the tap before it, a double tap? Pure, so the timing is tested without a page.
// `down` and `up` are { x, y, t }; `lastTap` is the previous still tap's { x, y, t } or null. Returns { double, lastTap }: the tap to remember next.
export function readTap(down, up, lastTap) {
  const still = Math.hypot(up.x - down.x, up.y - down.y) <= DOUBLE_TAP_SLOP_PX && up.t - down.t <= 300;
  if (!still) return { double: false, lastTap: null };
  if (lastTap && up.t - lastTap.t <= DOUBLE_TAP_MS && Math.hypot(up.x - lastTap.x, up.y - lastTap.y) <= DOUBLE_TAP_SLOP_PX * 3) return { double: true, lastTap: null };
  return { double: false, lastTap: { x: up.x, y: up.y, t: up.t } };
}

// Applies the gestures to an OrbitControls made for the preview. `render` draws a frame; the returned function takes the listeners off.
export function enablePreviewPanAndZoom(controls, camera, canvas, radius, render) {
  controls.enablePan = true;
  controls.screenSpacePanning = true; // slides across the screen, not along the ground, so "up" is up on a model that stands on its back
  controls.zoomToCursor = true;
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  controls.saveState();
  const keepModelInView = () => {
    const move = clampPanOffset(controls.target, radius);
    if (move.x === 0 && move.y === 0 && move.z === 0) return;
    controls.target.x += move.x; controls.target.y += move.y; controls.target.z += move.z;
    camera.position.x += move.x; camera.position.y += move.y; camera.position.z += move.z;
    render();
  };
  controls.addEventListener('change', keepModelInView);
  const reset = () => { controls.reset(); render(); };
  canvas.addEventListener('dblclick', reset);
  // A double tap with a finger: a phone browser does not send dblclick for it (found in the phone-size walk of #5785: two real taps left the
  // view where it was), so two quick still touches close together bring the whole model back, the same as the double click does.
  let down = null;
  let lastTap = null;
  const onDown = (event) => {
    if (event.pointerType === 'mouse') return;
    down = { id: event.pointerId, x: event.clientX, y: event.clientY, t: event.timeStamp };
  };
  const onUp = (event) => {
    if (event.pointerType === 'mouse' || !down || down.id !== event.pointerId) return;
    const result = readTap(down, { x: event.clientX, y: event.clientY, t: event.timeStamp }, lastTap);
    down = null;
    lastTap = result.lastTap;
    if (result.double) reset();
  };
  const onCancel = () => { down = null; lastTap = null; };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onCancel);
  // Read by scripts/live-site.mjs (#5785: where the view stands and how far the camera is, before and after a pinch, a slide or a double tap).
  // Only while a preview is attached; the newest one wins, the same way the shared canvas does.
  const pose = () => ({
    target: { x: controls.target.x, y: controls.target.y, z: controls.target.z },
    distance: camera.position.distanceTo(controls.target),
    radius,
  });
  if (typeof window !== 'undefined') window.__testPreviewPose = pose;
  return () => {
    if (typeof window !== 'undefined' && window.__testPreviewPose === pose) delete window.__testPreviewPose;
    controls.removeEventListener('change', keepModelInView);
    canvas.removeEventListener('dblclick', reset);
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onCancel);
  };
}
