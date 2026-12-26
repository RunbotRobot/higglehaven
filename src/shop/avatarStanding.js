// #5841 (owner: their worn avatar walked facing left although they had set its orientation): a worn model is stood the way its
// seller stood it, then turned half a revolution so the front the seller chose leads the way the avatar travels.
//
// The seller's turn is `metadata.orientation` (three angles in radians, applied as the same XYZ Euler a placed copy takes in Build,
// src/world/models.js). Before this the worn model ignored it and only took the fixed half turn for a standard glTF model, so a
// model the seller had turned to put its front toward the camera walked sideways. With no orientation (null), the result is exactly
// the old fixed half turn.
import * as THREE from 'three';

const ANGLES = ['rotationX', 'rotationY', 'rotationZ'];
const UP = new THREE.Vector3(0, 0, 1);

// Normalises whatever came over the wire to { rotationX, rotationY, rotationZ } (finite numbers) or null (none, or all zero).
export function normalizeAvatarOrientation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const key of ANGLES) out[key] = Number.isFinite(raw[key]) ? raw[key] : 0;
  return ANGLES.every((key) => out[key] === 0) ? null : out;
}

// The model's own turn: the seller's Euler first, then the half turn about the vertical (outermost, so it always puts the seller's
// front along the direction of travel).
export function avatarStandingQuaternion(orientation, frontYawRad) {
  const o = normalizeAvatarOrientation(orientation);
  const seller = new THREE.Quaternion();
  if (o) seller.setFromEuler(new THREE.Euler(o.rotationX, o.rotationY, o.rotationZ, 'XYZ'));
  const front = new THREE.Quaternion().setFromAxisAngle(UP, frontYawRad);
  return front.multiply(seller);
}

// Stands a loaded avatar container. Call before measuring its box: a quarter turn about the left-right axis changes its height.
export function standAvatarModel(container, orientation, frontYawRad) {
  container.quaternion.copy(avatarStandingQuaternion(orientation, frontYawRad));
}
