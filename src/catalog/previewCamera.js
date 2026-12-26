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
  return () => {
    controls.removeEventListener('change', keepModelInView);
    canvas.removeEventListener('dblclick', reset);
  };
}
