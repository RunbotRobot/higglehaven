// #5841 (owner: their worn avatar walked facing left although they had set its orientation): the turn a seller gave a product
// (`metadata.orientation`, three angles in radians, validated by worker/lib/catalog.js) is sent with the equipped avatar, so the
// client stands the worn model the way its seller stood it. null when the seller set none, so the client keeps its own front.
export function avatarOrientationFromMetadataJson(text) {
  if (!text) return null;
  let metadata;
  try { metadata = JSON.parse(text); } catch { return null; }
  const orientation = metadata && typeof metadata === 'object' ? metadata.orientation : null;
  if (!orientation || typeof orientation !== 'object') return null;
  const angle = (value) => (Number.isFinite(value) ? value : 0);
  const out = { rotationX: angle(orientation.rotationX), rotationY: angle(orientation.rotationY), rotationZ: angle(orientation.rotationZ) };
  return out.rotationX === 0 && out.rotationY === 0 && out.rotationZ === 0 ? null : out;
}
