// #5277: the three rotation rings (red and green tilt, blue turns), drawn once for every place a thing is turned by hand: Build's selected
// product (src/build/scene.js) and, from the next slice, a seller's product in the Sell showroom. One definition, so the two cannot drift
// ("One model, not a hybrid"). Returns a TransformControls in rotate mode with exactly the three rings; the caller adds `getHelper()` to
// its scene and wires its own dragging-changed behaviour.
import { TransformControls } from 'three/addons/controls/TransformControls.js';

export function createRotationRings(camera, domElement) {
  const rings = new TransformControls(camera, domElement);
  rings.setMode('rotate');
  // #4118: all three rings are on the selected item (red and green tilt, blue turns); a handle on the thing itself is the way, and
  // typed fields may sit beside it for exact values.
  // The free-turn ball (XYZE) is not offered: its pick area is a sphere around the item, which would take a press that means "drag the item"
  // (#3689) and is not one of the three rings the owner asked for.
  rings.showXYZE = false;
  // ...and neither is the outer view ring (E, a screen-roll ring a good deal wider than the three): it comes back whenever all three axes are
  // shown, and a tap on empty ground that lands near its circle would grab it instead of deselecting. Taking its handle and its picker out of
  // the gizmo leaves exactly the three rings.
  for (const group of [rings._gizmo.gizmo.rotate, rings._gizmo.picker.rotate]) {
    for (const handle of [...group.children]) if (handle.name === 'E') group.remove(handle);
  }
  return rings;
}
