// #5758 slice 2: what a generated avatar file must carry before it is kept, read from the GLB's own JSON (no three.js: this runs in the Worker).
// The same questions an uploaded avatar is asked (src/catalog/upload.js, src/avatarClipNames.js): a skeleton the mesh is bound to, and the clips our
// loader plays as idle and walk. Pure: bytes in, a plain report out. Size and format are checked before this (validateGlb).
import { matchAvatarClips } from '../../src/avatarClipNames.js';

const GLB_JSON_CHUNK = 0x4e4f534a;

export function readGlbJson(bytes) {
  const view = new DataView(bytes instanceof ArrayBuffer ? bytes : bytes.buffer, bytes.byteOffset ?? 0, bytes.byteLength);
  if (view.byteLength < 20 || view.getUint32(16, true) !== GLB_JSON_CHUNK) return null;
  const length = view.getUint32(12, true);
  const slice = new Uint8Array(view.buffer, view.byteOffset + 20, Math.min(length, view.byteLength - 20));
  try { return JSON.parse(new TextDecoder().decode(slice).trimEnd()); } catch { return null; }
}

// -> { skins, joints, clipNames, roles: { idle, walk }, ok, missing } where `missing` names what is wrong in our own words' keys:
// 'skeleton' (no skin, or a skin with no joints) and 'idle' / 'walk' (no clip our loader would play for that role).
export function inspectAvatarGlb(bytes) {
  const json = readGlbJson(bytes) || {};
  const skins = Array.isArray(json.skins) ? json.skins : [];
  const joints = skins.reduce((n, skin) => n + (Array.isArray(skin?.joints) ? skin.joints.length : 0), 0);
  const clipNames = (Array.isArray(json.animations) ? json.animations : []).map((a, i) => (typeof a?.name === 'string' && a.name ? a.name : `animation ${i}`));
  const matched = matchAvatarClips(clipNames, ['idle', 'walk']);
  const missing = [];
  if (skins.length === 0 || joints === 0) missing.push('skeleton');
  if (matched.idle === null) missing.push('idle');
  if (matched.walk === null) missing.push('walk');
  return { skins: skins.length, joints, clipNames, roles: { idle: matched.idle, walk: matched.walk }, ok: missing.length === 0, missing };
}
