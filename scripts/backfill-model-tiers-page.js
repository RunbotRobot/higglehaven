// Browser side of the model tiers backfill (#3415, part of #3412). Loaded by
// scripts/backfill-model-tiers-page.html in headless Chromium so the mid and
// far versions are made by exactly the code an upload runs (the 1/7 core, via
// the 2/7 glue), not by a node copy of it: a node three.js has no canvas, so
// it could not keep or downsize a model's textures.
//
// One entry point, window.backfillTiers(base64Glb), resolves to
// { skinned, mid, far } with each tier as base64 or null.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { generateModelTierBlobs, generateAvatarFarFigureBlob } from '/src/catalog/modelTierUpload.js';
import { boundaryEdgeCountSteps } from '/src/geometrySimplify.js';

const GLB_TYPE = 'model/gltf-binary';

function base64ToBlob(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: GLB_TYPE });
}

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function hasSkinnedMesh(scene) {
  let skinned = false;
  scene.traverse((object) => { if (object.isSkinnedMesh) skinned = true; });
  return skinned;
}

window.backfillTiers = async (base64Glb) => {
  const fullBlob = base64ToBlob(base64Glb);
  let skinned = false;
  const tiers = await generateModelTierBlobs(fullBlob, {
    async parseModel(blob) {
      const gltf = await new GLTFLoader().parseAsync(await blob.arrayBuffer(), '');
      skinned = hasSkinnedMesh(gltf.scene);
      return gltf.scene;
    },
    // A background tab may not get animation frames; a timer always fires.
    nextFrame: () => new Promise((resolve) => setTimeout(resolve, 0)),
  });
  // A skinned model (an avatar) is not a placed item and is never reduced.
  if (skinned) return { skinned: true, mid: null, far: null };
  return {
    skinned: false,
    mid: tiers.mid ? await blobToBase64(tiers.mid) : null,
    far: tiers.far ? await blobToBase64(tiers.far) : null,
  };
};

// #5782: the far figure of an avatar (a model with a skeleton), made by exactly the code an upload runs: the avatar stood still in its
// idle pose, or as it rests, and reduced. Resolves to { figure, pose, triangles } with the figure as base64, or to null when the file
// has no skeleton or no light figure could be made of it. `clipRoles` is the seller's stored choice of clips for this file, if any.
window.backfillFarFigure = async (base64Glb, clipRoles = null) => {
  const made = await generateAvatarFarFigureBlob(base64ToBlob(base64Glb), {
    clipRoles,
    nextFrame: () => new Promise((resolve) => setTimeout(resolve, 0)),
  });
  return made ? { figure: await blobToBase64(made.blob), pose: made.pose, triangles: made.triangles } : null;
};

// #3527: how many edges of a .glb sit on a hole, summed over its meshes (see
// boundaryEdgeCountSteps). The redo of cracked tiers compares a stored tier's
// count with the full model's.
window.countHoleEdges = async (base64Glb) => {
  const gltf = await new GLTFLoader().parseAsync(await base64ToBlob(base64Glb).arrayBuffer(), '');
  let holes = 0;
  const meshes = [];
  gltf.scene.traverse((object) => { if (object.isMesh && object.geometry?.attributes?.position) meshes.push(object); });
  for (const mesh of meshes) {
    const steps = boundaryEdgeCountSteps(mesh.geometry);
    for (;;) {
      const step = steps.next();
      if (step.done) { holes += step.value; break; }
    }
  }
  return holes;
};

window.backfillTiersReady = true;
