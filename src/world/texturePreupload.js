// #5018 (owner's phone, 2026-12-02): flying while models load held the screen for 150 to 290 ms at a time. One of the long frames
// (236 ms, 148 ms of it in texSubImage2D) is the FIRST DRAW of a model: three.js sends a texture to the graphics card the first time it
// is drawn, so a model with several large textures sends them all inside one frame. "Moving, looking and drawing never wait on
// loading" (#3396): this hands each of a freshly loaded model's textures to the graphics card on its own animation frame
// (one per frame), before the model is ever placed, so by its first draw they are already there. Textures are shared between every placed copy of a model, so this runs once per texture, not once per copy.
//
// The renderer and the frame clock are passed in. A texture that cannot be sent early is simply left to the first draw, as before.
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

// Returns a function: given a loaded scene, resolves once every one of its textures has had its own frame.
export function createTexturePreuploader({ renderer, frame = nextFrame }) {
  return async function preupload(root) {
    const textures = texturesOf(root);
    for (const texture of textures) done.add(texture);
    for (const texture of textures) {
      await frame();
      try { renderer.initTexture(texture); } catch (error) { /* left to the first draw, as before */ }
    }
    return textures.length;
  };
}
