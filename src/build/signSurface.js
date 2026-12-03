// #5026 leaf c (owner, 2026-12-02; also item 2 of #5025): Build draws a sign's notes on the item the way Shop does, so a builder sees
// which of their items are signs and chooses lettering against the real notes. The panel is a child of the item (it moves, turns and
// scales with it and is disposed with it), cannot be picked (a tap on the words selects the item beneath, as before) and is full
// strength: Shop fades it with distance, Build does not. A sign with no notes yet shows one placeholder line, in Build only.
// Notes are read once when the item comes into the scene, and again when the card or the list reports a change.
import { fetchSignPosts } from '../api.js';
import { makeSignSurface } from '../shop/signSurface.js';

export const BUILD_SIGN_PLACEHOLDER = 'Notes left here will be written on this sign.';

const tokens = new WeakMap(); // mesh -> the latest request, so a slow read never draws over a newer one

function removePanel(mesh) {
  for (const child of [...mesh.children]) {
    if (!child.userData?.isSignSurface) continue;
    mesh.remove(child);
    child.material?.map?.dispose();
    child.material?.dispose();
    child.geometry?.dispose();
  }
}

export function drawBuildSignSurface(mesh, posts) {
  removePanel(mesh);
  if (!mesh.userData.isCommunitySign) return null;
  const notes = posts.length ? posts.map((post) => post.text) : [BUILD_SIGN_PLACEHOLDER];
  const surface = makeSignSurface(mesh, notes, { asChild: true });
  if (!surface) return null;
  surface.panel.raycast = () => {}; // never picked: selecting a sign is a tap on the item
  surface.panel.material.opacity = 1;
  mesh.add(surface.panel);
  return surface.panel;
}

// Read the sign's notes and draw them; nothing is drawn (and a stale panel is removed) when the item is not a sign.
export async function syncBuildSignSurface(mesh) {
  const instanceId = mesh?.userData?.instanceId;
  if (!instanceId) return;
  if (!mesh.userData.isCommunitySign) {
    tokens.delete(mesh);
    removePanel(mesh);
    return;
  }
  const token = {};
  tokens.set(mesh, token);
  let posts = [];
  try {
    ({ posts } = await fetchSignPosts(instanceId));
  } catch {
    // a failed read draws the placeholder: the list itself says why when it is opened
  }
  if (tokens.get(mesh) !== token) return; // a newer read owns the panel now
  drawBuildSignSurface(mesh, posts);
}

// metadataModals.js (which imports the Build scene) reports a sign being switched on or off and its list changing by event.
document.addEventListener('hh-sign-changed', (event) => {
  const mesh = event.detail?.mesh;
  if (mesh) syncBuildSignSurface(mesh);
});
