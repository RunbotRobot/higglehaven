// #5845: does a far version carry the picture of its model's six sides (src/modelTiers.js, #5747)? A far version
// made before that is its model's outline in one colour per side, which reads as a different thing once a wall's
// bricks are more than a few pixels wide (#4113); one that carries the picture holds up at the sizes a lone product
// takes its far version at, so a set of them is judged at those sizes (src/shop/lodTier.js nextSetTier).
// The picture is known by its name, which a stored model file keeps (src/modelOptimizer.js).
import { FAR_DETAIL_TEXTURE_NAME } from '../modelTiers.js';

function materialHasPicture(material) {
  const materials = Array.isArray(material) ? material : [material];
  return materials.some((one) => !!(one && one.map && one.map.name === FAR_DETAIL_TEXTURE_NAME));
}

// `parts`: a batch version's parts ({ geometry, material }). True when any part carries the picture: a far version is
// one mesh, and the picture is laid on all of it or on none.
export function partsCarrySidesPicture(parts) {
  return Array.isArray(parts) && parts.some((part) => part && materialHasPicture(part.material));
}

// The same for a far version attached to one placed model (an Object3D).
export function objectCarriesSidesPicture(object) {
  let found = false;
  if (object && typeof object.traverse === 'function') object.traverse((node) => { if (!found && node.isMesh && materialHasPicture(node.material)) found = true; });
  return found;
}

// Whether a set's far versions all carry the picture. `members`: the set's placements; `stateOf(member)` is how far its
// versions have got ('ready', 'none', 'loading' or undefined) and `farOf(member)` what its far version is: { parts } for
// a batched placement, an Object3D for a single one, null when the product has none. A member whose versions are not in
// yet makes the answer no (cautious until known); one whose product has no far version at all never shows one, so it
// does not count either way.
export function setFarPictured(members, stateOf, farOf, pictured) {
  for (const member of members) {
    const state = stateOf(member);
    if (state === 'none') continue;
    if (state !== 'ready') return false;
    const far = farOf(member);
    if (!far) continue;
    if (!pictured(far)) return false;
  }
  return true;
}
