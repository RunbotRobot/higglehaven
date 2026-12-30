// Stores a product's reduced models beside its full one (#3414, Model tiers
// 2/7, part of #3412). The tiers themselves are built by src/modelTiers.js
// (#3413); this module is the seller-side glue: turn the optimised model into
// its mid and far .glb files, upload them, and hand back the two URLs the
// product will name.
//
// Everything here is best effort. A model the builder declines (a skinned
// avatar, one already small enough) simply has no tier of that kind, and any
// failure along the way leaves the product with fewer tiers, never with a
// failed upload: the viewer falls back to the full model for a missing tier.
//
// The browser-only pieces (parse a .glb, export one, wait for a frame) are
// injectable so the orchestration can be tested without a canvas.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { buildModelTiers, MID_TEXTURE_MAX_SIZE } from '../modelTiers.js';
import { buildAvatarFarFigure, hasSkinnedMesh } from '../skinnedBake.js';
import { rescaleModelFile, markOpaqueColourMapsAsJpeg } from '../modelOptimizer.js';
import { uploadModelFile } from '../api.js';

const GLB_TYPE = 'model/gltf-binary';

async function nextAnimationFrame() {
  if (typeof requestAnimationFrame === 'function') {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  } else {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const defaultDeps = {
  async parseModel(blob) {
    const gltf = await new GLTFLoader().parseAsync(await blob.arrayBuffer(), '');
    return gltf.scene;
  },
  // #5782: an avatar's file with its clips beside its scene, which is where the still figure's pose comes from.
  async parseAvatar(blob) {
    const gltf = await new GLTFLoader().parseAsync(await blob.arrayBuffer(), '');
    gltf.scene.animations = gltf.animations || [];
    return gltf.scene;
  },
  async exportGlb(object, options) {
    markOpaqueColourMapsAsJpeg(object); // #4813: the mid version's 256px colour maps were PNG too
    const buffer = await new GLTFExporter().parseAsync(object, { binary: true, ...options });
    return new Blob([buffer], { type: GLB_TYPE });
  },
  buildTiers: buildModelTiers,
  buildFigure: buildAvatarFarFigure,
  nextFrame: nextAnimationFrame,
  rescale: rescaleModelFile,
  upload: uploadModelFile,
  fetchBlob: async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Couldn't read ${url}`);
    return response.blob();
  },
};

// Builds the mid and far versions of an optimised full model and returns
// { mid, far } as Blobs, each null when there is nothing worth storing: the
// builder returned the full model itself, or the exported file is not smaller
// than the full one (the server refuses a reduction that is no smaller).
export async function generateModelTierBlobs(fullBlob, { onProgress, ...overrides } = {}) {
  const deps = { ...defaultDeps, ...overrides };
  onProgress?.('Preparing distance versions…');
  const scene = await deps.parseModel(fullBlob);
  const tiers = await deps.buildTiers(scene, { nextFrame: deps.nextFrame });
  const out = { mid: null, far: null, skinned: Boolean(scene) && hasSkinnedMesh(scene) }; // #5782: `skinned` says a still figure is what to make instead
  for (const [name, tier, options] of [
    ['mid', tiers.mid, { maxTextureSize: MID_TEXTURE_MAX_SIZE }],
    ['far', tiers.far, {}],
  ]) {
    if (!tier || tier.sharesFullModel) continue;
    const blob = await deps.exportGlb(tier.object, options);
    if (blob.size > 0 && blob.size < fullBlob.size) out[name] = blob;
  }
  return out;
}

// #5782: the far figure of an avatar, as a .glb: the avatar stood still in its idle pose (or as it rests) and reduced to what a person
// is from far off (src/skinnedBake.js). `clipRoles` is the seller's stored choice of clips for this file, if any. Resolves to
// { blob, pose, triangles } or to null when there is nothing worth storing: the file has no skeleton, the figure could not be made
// light (a far figure is drawn for everyone in view who wears the avatar, so a heavy one is refused here and the plain far figure
// stands in), or its file is not smaller than the avatar's own.
//
// The limit is 1,200 triangles. The far version of a still model is at most 600 (three times the usual far budget, src/modelTiers.js);
// where none that light reads as the model, the builder answers its next lightest faithful version, and that is the figure. Measured on
// the three avatars worn on the live site on 2026-12-30: 598 and 600 for two of them, and 1,079 for a figure standing arms out with no
// clip, whose thin arms no 600-triangle version kept. At 600 that avatar had no figure at all and stayed the neutral stand-in, which is
// the thing a far figure is for avoiding. The far ring draws at most forty people in at most four different figures
// (FAR_FIGURE_URLS_CAP), so the most this can ask of a frame is 48,000 triangles, with forty people in view all wearing the heaviest.
export const AVATAR_FAR_FIGURE_MAX_TRIANGLES = 1200;
export async function generateAvatarFarFigureBlob(fullBlob, { clipRoles = null, ...overrides } = {}) {
  const deps = { ...defaultDeps, ...overrides };
  const scene = await deps.parseAvatar(fullBlob);
  const figure = await deps.buildFigure(scene, { clipRoles, nextFrame: deps.nextFrame });
  if (!figure) return null;
  try {
    if (!(figure.triangles?.far > 0) || figure.triangles.far > AVATAR_FAR_FIGURE_MAX_TRIANGLES) return null;
    const blob = await deps.exportGlb(figure.object, {});
    return blob.size > 0 && blob.size < fullBlob.size ? { blob, pose: figure.pose, triangles: figure.triangles } : null;
  } finally {
    figure.dispose?.();
  }
}

// Generates and uploads the tiers of a full model that is already stored.
// Resolves to { modelMidUrl, modelFarUrl } with null for any tier that could
// not be made or stored; it never rejects.
export async function createAndUploadModelTiers(fullBlob, fullSizeBytes, { onProgress, shouldContinue, ...overrides } = {}) {
  const deps = { ...defaultDeps, ...overrides };
  const result = { modelMidUrl: null, modelFarUrl: null };
  try {
    const blobs = await generateModelTierBlobs(fullBlob, { onProgress, ...overrides });
    // #5782: a model with a skeleton has no reduced versions of its own (the builder declines it), so its far version is a still figure of it:
    // the avatar stood in its idle pose and reduced (generateAvatarFarFigureBlob). Stored where any product's far version is stored.
    if (blobs.skinned && !blobs.far) {
      try {
        const figure = await generateAvatarFarFigureBlob(fullBlob, { clipRoles: overrides.clipRoles ?? null, ...overrides });
        if (figure) blobs.far = figure.blob;
      } catch (err) {
        console.warn('Could not make a far figure of the avatar; continuing without it:', err);
      }
    }
    for (const [name, field] of [['mid', 'modelMidUrl'], ['far', 'modelFarUrl']]) {
      if (!blobs[name]) continue;
      if (shouldContinue && !shouldContinue()) return result;
      try {
        const stored = await deps.upload(new File([blobs[name]], `${name}.glb`, { type: GLB_TYPE }), { tier: name });
        if (stored.sizeBytes < fullSizeBytes) result[field] = stored.modelUrl;
      } catch (err) {
        console.warn(`Could not store the ${name} version of the model; continuing without it:`, err);
      }
    }
  } catch (err) {
    console.warn('Could not prepare distance versions of the model; continuing without them:', err);
  }
  return result;
}

// A seller who resizes a product rescales its full model (rescaleModelFile
// bakes the scale into the file), so its reduced versions have to follow or
// they would draw at the old size. Each tier is rescaled by the same factor and
// stored again; a tier that fails or would no longer be smaller than the new
// full model is dropped. Resolves to { modelMidUrl, modelFarUrl }; never rejects.
export async function rescaleAndUploadModelTiers({ modelMidUrl, modelFarUrl }, scaleFactor, fullSizeBytes, overrides = {}) {
  const deps = { ...defaultDeps, ...overrides };
  const result = { modelMidUrl: null, modelFarUrl: null };
  for (const [name, field, url] of [['mid', 'modelMidUrl', modelMidUrl], ['far', 'modelFarUrl', modelFarUrl]]) {
    if (!url) continue;
    try {
      const rescaled = await deps.rescale(await deps.fetchBlob(url), scaleFactor);
      const stored = await deps.upload(new File([rescaled], `${name}.glb`, { type: GLB_TYPE }), { tier: name });
      if (stored.sizeBytes < fullSizeBytes) result[field] = stored.modelUrl;
    } catch (err) {
      console.warn(`Could not resize the ${name} version of the model; continuing without it:`, err);
    }
  }
  return result;
}
