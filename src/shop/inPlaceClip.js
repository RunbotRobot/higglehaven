// #5867 (owner recording 2026-12-27): the first avatar made from a picture strode off the side of the screen and snapped back every walk
// loop. The provider's walk clip carries the figure's own forward travel on its root (or hips) position track, and the app moves the
// avatar itself, so the mesh walked away from the person and came back when the clip looped. A worn avatar's clips are played IN PLACE:
// the travel is taken out of the root and hips position tracks, and the vertical bob stays. It is the same for the shopper's own avatar
// and everyone else's body ("One event in the world looks the same to everyone who sees it"), and for any avatar, not only one made
// from a picture: an uploaded model with root motion walked away the same way.
//
// playInPlace(clip, model) returns the clip itself when no root or hips position track moves sideways (nothing is touched that is not
// broken), else a copy whose such tracks keep only their component along the model's own up, measured in the track's own frame (the
// Armature of a Blender export is often turned a quarter revolution, so "up" for the root bone is not its local y). Every other track,
// the quaternions and the positions of every other bone (an IK target moves relative to the hips on purpose), is left as authored.
// Pure three.js math, no clock and no DOM.
import * as THREE from 'three';

const MODEL_UP = new THREE.Vector3(0, 1, 0); // a glTF model's up, in the model's own frame
const ROOT_BONE_NAME = /(^|[^a-z])(root|hips?|pelvis|cog)([^a-z]|$)/i;
const MOVES_SIDEWAYS_M = 0.02; // below this much travel on a track the clip is already in place

const done = new WeakMap(); // source clip -> the clip to play (the same one when nothing moved sideways)

// A bone whose position the clip may move the whole figure with: the top bone of the skeleton, or one named for the hips or root.
function carriesRootMotion(node) {
  if (!node) return false;
  return !(node.parent && node.parent.isBone) || ROOT_BONE_NAME.test(node.name || '');
}

// The model's up, written in the frame the node's own position is given in (its parent's frame, inside the model).
function upInParentFrame(node, model) {
  const chain = new THREE.Quaternion();
  for (let n = node.parent; n && n !== model; n = n.parent) chain.premultiply(n.quaternion);
  return MODEL_UP.clone().applyQuaternion(chain.invert());
}

function sidewaysTravel(values, up) {
  let largest = 0;
  for (let i = 3; i < values.length; i += 3) {
    const dx = values[i] - values[0];
    const dy = values[i + 1] - values[1];
    const dz = values[i + 2] - values[2];
    const along = dx * up.x + dy * up.y + dz * up.z;
    largest = Math.max(largest, Math.hypot(dx - along * up.x, dy - along * up.y, dz - along * up.z));
  }
  return largest;
}

function keepOnlyUp(track, up) {
  const values = Array.from(track.values);
  const x0 = values[0];
  const y0 = values[1];
  const z0 = values[2];
  for (let i = 0; i < values.length; i += 3) {
    const along = (values[i] - x0) * up.x + (values[i + 1] - y0) * up.y + (values[i + 2] - z0) * up.z;
    values[i] = x0 + along * up.x;
    values[i + 1] = y0 + along * up.y;
    values[i + 2] = z0 + along * up.z;
  }
  return new THREE.VectorKeyframeTrack(track.name, Array.from(track.times), values, track.getInterpolation());
}

export function playInPlace(clip, model) {
  if (!clip || !model || !Array.isArray(clip.tracks)) return clip;
  if (done.has(clip)) return done.get(clip);
  let changed = false;
  const tracks = clip.tracks.map((track) => {
    if (track.ValueTypeName !== 'vector' || !track.name.endsWith('.position') || track.times.length < 2) return track;
    const node = model.getObjectByName(track.name.slice(0, -'.position'.length));
    if (!carriesRootMotion(node)) return track;
    const up = upInParentFrame(node, model);
    if (!(sidewaysTravel(track.values, up) > MOVES_SIDEWAYS_M)) return track;
    changed = true;
    return keepOnlyUp(track, up);
  });
  const result = changed ? new THREE.AnimationClip(clip.name, clip.duration, tracks, clip.blendMode) : clip;
  done.set(clip, result);
  return result;
}

// For a test: how far the root and hips of this clip travel away from their start, sideways to the model's up.
export function rootTravel(clip, model) {
  let largest = 0;
  for (const track of clip.tracks) {
    if (track.ValueTypeName !== 'vector' || !track.name.endsWith('.position') || track.times.length < 2) continue;
    const node = model.getObjectByName(track.name.slice(0, -'.position'.length));
    if (carriesRootMotion(node)) largest = Math.max(largest, sidewaysTravel(track.values, upInParentFrame(node, model)));
  }
  return largest;
}
