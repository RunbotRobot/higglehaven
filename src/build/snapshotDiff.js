// #5594: Undo and Redo swap the whole layout for an earlier one, and used to send every product on the lándlet back to the
// server each time, changed or not. On a lándlet of nine hundred bricks that is nine requests one after another, with Undo and
// Redo greyed until the last returns, so a second tap did nothing: it read as a history one step deep. This says whether a
// placed product differs from the snapshot in anything a restore puts back, so only those are saved.
//
// The fields are the ones applySnapshotLocally restores on a mesh that survives the jump (pose, crop, scale, the sign and
// calendar flags, the sign's lettering). A label or a bundle link is not restored there, so it is not compared here.
const PLAIN_FIELDS = ['x', 'y', 'z', 'rotationX', 'rotationY', 'rotationZ'];

export function instanceDiffersFromSnapshot(current, target) {
  for (const field of PLAIN_FIELDS) {
    if (current[field] !== target[field]) return true;
  }
  if ((current.scale ?? 1) !== (target.scale ?? 1)) return true;
  if ((current.isCommunitySign ?? false) !== (target.isCommunitySign ?? false)) return true;
  if ((current.isCommunityCalendar ?? false) !== (target.isCommunityCalendar ?? false)) return true;
  if (JSON.stringify(current.crop ?? null) !== JSON.stringify(target.crop ?? null)) return true;
  if (JSON.stringify(current.signStyle ?? null) !== JSON.stringify(target.signStyle ?? null)) return true;
  return false;
}
