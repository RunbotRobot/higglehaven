// #5018 (owner's phone, 2026-12-02): flying while models load held the screen for 150 to 290 ms at a time. One of the long frames
// (236 ms, 148 ms of it in texSubImage2D) is the FIRST DRAW of a model: three.js sends a texture to the graphics card the first time it
// is drawn, so a model with several large textures sends them all inside one frame. "Moving, looking and drawing never wait on
// loading" (#3396): this hands each of a freshly loaded model's textures to the graphics card on its own animation frame
// (one per frame), before the model is ever placed, so by its first draw they are already there. Textures are shared between every placed copy of a model, so this runs once per texture, not once per copy.
//
// The renderer and the frame clock are passed in. A texture that cannot be sent early is simply left to the first draw, as before.
import { Box3, Sphere, Vector3 } from 'three';
const done = new WeakSet(); // textures already handed over

const TEXTURE_KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'lightMap', 'displacementMap'];

export function texturesOf(root) {
  const found = new Set();
  root.traverse((node) => {
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of materials) {
      if (!material) continue;
      for (const key of TEXTURE_KEYS) {
        const texture = material[key];
        if (texture && texture.isTexture && texture.image && !done.has(texture)) found.add(texture);
      }
    }
  });
  return [...found];
}

// The next animation frame, or a short timeout when the tab is hidden and frames are not coming (a hidden tab loads slowly, never
// stalls). Not the world work queue (frameBudgetQueue.js): that queue runs one unit at a time and waits for each, and a unit that is
// itself waiting for a model to load (as a build unit is) would then wait for an upload queued behind it.
export function nextFrame() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; resolve(); } };
    requestAnimationFrame(finish);
    setTimeout(finish, 120);
  });
}

// #5018: the same first-frame cost for a rigged model (an avatar): the renderer's frustum test needs the skinned mesh's bounding
// sphere, and three works it out the first time the mesh is drawn by sending EVERY vertex through its bones (122 ms in one frame at a
// phone's speed, seen in the arrival profile). A clone copies its source's sphere (SkinnedMesh.copy), so the sphere of the loaded
// scene is worked out here instead, the same way three does it, a few milliseconds of vertices at a time across frames, and every
// avatar cloned from the scene starts with it. Once per loaded scene, not once per copy.
const SPHERE_SLICE_MS = 4;
const SPHERE_CHECK_EVERY = 256;
const spheres = new WeakSet();
export async function boundSkinnedMeshes(root, { frame = nextFrame, now = () => performance.now() } = {}) {
  const meshes = [];
  root.traverse((node) => { if (node.isSkinnedMesh && node.boundingSphere === null && !spheres.has(node)) meshes.push(node); });
  if (meshes.length === 0) return 0;
  root.updateMatrixWorld(true);
  const point = new Vector3();
  for (const mesh of meshes) {
    spheres.add(mesh);
    mesh.skeleton.update();
    const position = mesh.geometry.getAttribute('position');
    const sphere = new Sphere();
    sphere.makeEmpty();
    const box = new Box3(); // the bounding box is the same walk through the bones: Box3.setFromObject asks for it (70 ms a copy at a phone's speed)
    let sliceStart = now();
    for (let i = 0; i < position.count; i++) {
      mesh.getVertexPosition(i, point);
      sphere.expandByPoint(point);
      box.expandByPoint(point);
      if (i % SPHERE_CHECK_EVERY === SPHERE_CHECK_EVERY - 1 && now() - sliceStart >= SPHERE_SLICE_MS) {
        await frame();
        sliceStart = now();
      }
    }
    if (mesh.boundingSphere === null) mesh.boundingSphere = sphere;
    if (mesh.boundingBox === null) mesh.boundingBox = box;
    // Worked out on a scene whose bones were brought up to date first, in the mesh's own space: a clone's are the same, so
    // instantiateScene keeps what the clone copied instead of working them out again per placed copy (userData is copied by clone()).
    mesh.userData.boundsAtBind = true;
  }
  return meshes.length;
}

// Returns a function: given a loaded scene, resolves once every one of its textures has had its own frame.
export function createTexturePreuploader({ renderer, frame = nextFrame }) {
  return async function preupload(root) {
    const textures = texturesOf(root);
    for (const texture of textures) done.add(texture);
    for (const texture of textures) {
      await frame();
      try { renderer.initTexture(texture); } catch (error) { /* left to the first draw, as before */ }
    }
    try { await boundSkinnedMeshes(root, { frame }); } catch (error) { /* left to the first draw, as before */ }
    return textures.length;
  };
}
