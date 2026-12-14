// #5265: what the seller's delete confirmation says first, from the server's counts (how many lándlets hold a copy, how many of them are the seller's own).
export function deleteConfirmationMessage(name, preview) {
  const landlets = Number(preview?.landlets) || 0;
  if (landlets === 0) return `Delete "${name}"? This can't be undone.`;
  const yours = Math.min(Number(preview?.yourLandlets) || 0, landlets);
  const count = landlets === 1 ? '1 lándlet' : `${landlets} lándlets`;
  const whose = yours === 0 ? '' : yours === landlets ? (landlets === 1 ? ' (yours)' : ' (all of them yours)') : ` (${yours} of them yours)`;
  const told = yours === landlets ? 'It stays listed under your Removed products.' : 'Their builders will be told.';
  return `Delete "${name}"? It is placed on ${count}${whose}. Deleting it takes it off ${landlets === 1 ? 'that lándlet' : 'them'}. ${told} This can't be undone.`;
}
