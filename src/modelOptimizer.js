// Shrinks an uploaded model file in the browser — the user's own device
// compute — before it ever reaches the network. This exists because
// Cloudflare Workers' free tier gives a request only ~10ms of CPU time,
// nowhere near enough for mesh decimation or texture recompression, so
// doing this server-side isn't viable on the free tier. The browser has
// no such limit.
//
// #1621: a URL-import mode used to exist (the Worker fetching a link
// server-side) and would have bypassed this pipeline entirely, since the
// browser never saw the bytes -- but it was removed outright (see
// worker/lib/models.js's handleModelUpload, "A URL-import mode ... used to
// live here too, dropped for now") over SSRF exposure and because few
// real links were directly fetchable anyway. It's gone, not just unused,
// so there is no longer any model-ingestion path in this codebase that
// skips this pipeline: every source -- a direct file pick, an .fbx
// conversion (convertFbxToGlb below), and the video-to-3D generation
// pipeline (worker/lib/video-generation.js's storeTripoModelOutput, #1619)
// -- ends up back in the browser as an ordinary fetchable /uploads/... URL
// and goes through optimizeModelFile the same way a picked file does (see
// src/main.js's handleUploadFileStep, which the video-to-3D entry point
// feeds a synthetic File the same way) before POST /api/models ever sees
// it. A raw video-to-3D mesh is exactly the "undecimated photogrammetry
// mesh in the hundreds of thousands [of vertices]" case
// LARGE_MESH_VERTEX_WARNING_THRESHOLD below already anticipates.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { LoadingManager, Group } from 'three';
// The simplifier itself (a locally patched SimplifyModifier that carries
// uv1/uv2/uv3 through decimation) and its guards moved to geometrySimplify.js.
import { countTriangles, simplifyGeometryOnePass } from './geometrySimplify.js';
import { FAR_DETAIL_TEXTURE_NAME } from './modelTiers.js';

// Real-time web/mobile products should be tiny (see catalog.js's own
// comments) — a few thousand triangles is already generous detail for
// something viewed from a few meters away in-world. Applied per-mesh,
// not to the model as a whole, so a multi-part model doesn't get starved
// by budget spent on its least important piece.
const TARGET_TRIANGLES_PER_MESH = 8000;
const MAX_TEXTURE_SIZE = 1024;

// SimplifyModifier's edge-collapse search is roughly O(vertices) per
// removal, so total cost is roughly O(vertices removed x vertices) — fine
// for tens of thousands of vertices, but a raw, undecimated photogrammetry
// mesh in the hundreds of thousands (or millions) could take a genuinely
// long time on a phone. There's no good way to know how long without
// trying, so this is surfaced as a warning rather than a refusal.
const LARGE_MESH_VERTEX_WARNING_THRESHOLD = 150000;

const gltfLoader = new GLTFLoader();
const gltfExporter = new GLTFExporter();

// #4813: GLTFExporter writes every texture as PNG unless the texture says otherwise, and a model's maps are 83 to 93% of its
// bytes (measured on the live catalog; a phone standing in the fleet's lándlet downloads 14.8 MB of models, 12 MB of it
// three-to-four-megabyte textured fulls). A fully opaque map is several times smaller as JPEG at the exporter's own quality
// (0.92). Two kinds go: colour maps (map, emissiveMap), and occlusion/roughness/metalness maps (measured on the real "Wall -
// White": 0.25% mean error, and a lit render of the wall at close range and at a grazing light differs by at most 1.2%, far
// inside the version generator's own limits). A normal map does NOT (3 degrees mean and 10 degrees at the 99th percentile
// of surface direction error would show as blocky shading), and neither do bump, alpha, light or displacement maps, any
// texture that carries a transparent pixel, or an image one of those also reads.
const KEEP_PNG_MAP_KEYS = ['normalMap', 'bumpMap', 'alphaMap', 'lightMap', 'displacementMap'];
const COLOUR_MAP_KEYS = ['map', 'emissiveMap'];
const PACKED_DATA_MAP_KEYS = ['roughnessMap', 'metalnessMap', 'aoMap'];
const MAX_OPAQUE_SCAN_PIXELS = 16 * 1024 * 1024;

function imageIsFullyOpaque(image) {
  try {
    const width = image?.width;
    const height = image?.height;
    if (!width || !height || width * height > MAX_OPAQUE_SCAN_PIXELS) return false;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, width, height).data;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) return false;
    return true;
  } catch {
    return false; // unreadable: leave it as the PNG it would have been
  }
}

// Returns how many textures were marked for JPEG.
export function markOpaqueColourMapsAsJpeg(scene) {
  const keepPngImages = new Set();
  const candidates = new Set();
  scene.traverse((child) => {
    if (!child.isMesh) return;
    for (const material of Array.isArray(child.material) ? child.material : [child.material]) {
      if (!material) continue;
      for (const key of KEEP_PNG_MAP_KEYS) if (material[key]?.image) keepPngImages.add(material[key].image);
      for (const key of PACKED_DATA_MAP_KEYS) if (material[key]?.image) candidates.add(material[key]);
      // A colour map of a transparent or cut-out material may be read for its alpha: leave those alone.
      if (material.transparent || material.alphaTest > 0) continue;
      for (const key of COLOUR_MAP_KEYS) if (material[key]?.image) candidates.add(material[key]);
    }
  });
  const opacityByImage = new Map();
  let marked = 0;
  for (const texture of candidates) {
    const image = texture.image;
    if (keepPngImages.has(image) || texture.isCompressedTexture || texture.isDataTexture) continue;
    // #5747: a far version's picture of its six sides holds shares of a colour, side by side; a lossy re-encode would
    // smear one side into the next. It is 72 x 48, so there is nothing to save either.
    if (texture.name === FAR_DETAIL_TEXTURE_NAME) continue;
    if (!opacityByImage.has(image)) opacityByImage.set(image, imageIsFullyOpaque(image));
    if (!opacityByImage.get(image)) continue;
    texture.userData = { ...texture.userData, mimeType: 'image/jpeg' };
    marked += 1;
  }
  return marked;
}

// #1166: lets a seller pick a plain .fbx (e.g. a Mixamo character) in the
// upload wizard with no Blender step required. Runs entirely in the
// uploading seller's own browser -- only the resulting .glb ever reaches
// the server, matching optimizeModelFile's own "the Worker's free-tier
// ~10ms CPU budget can't do this" reasoning above, and keeping storage
// format exactly as it already is (.glb only, never .fbx).
//
// FBXLoader.parse() is synchronous and can throw outright on a variant it
// doesn't handle -- unlike optimizeModelFile's optimization step, a failure
// here leaves nothing usable to fall back to (there's no original .glb
// underneath an .fbx pick), so the caller must treat a thrown error as
// fatal to this upload attempt, not a degrade-gracefully case.
// #3300: FBXLoader.parse() is synchronous but the textures it builds load
// asynchronously (embedded images become blob:/data: URLs the browser
// decodes later), so exporting straight away hit GLTFExporter with images
// that had no pixel data yet: "No valid image data found". The converter
// now waits for its own LoadingManager to go idle first, then drops any
// texture that still has no usable image so one bad map can't sink the
// whole upload. onTexturesSkipped(count) lets the caller tell the seller.
const FBX_TEXTURE_WAIT_MS = 30000;

function textureIsUsable(tex) {
  const img = tex.image;
  if (!img) return false;
  if (tex.isDataTexture || tex.isCompressedTexture) return !!img.data;
  if (typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement) {
    return img.complete && img.naturalWidth > 0;
  }
  if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) return img.width > 0;
  return (img.width || 0) > 0;
}

function dropUnusableTextures(group) {
  const dropped = new Set();
  group.traverse((obj) => {
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const mat of mats) {
      for (const key of Object.keys(mat)) {
        const tex = mat[key];
        if (!tex || !tex.isTexture) continue;
        if (!textureIsUsable(tex)) {
          dropped.add(tex);
          mat[key] = null;
          mat.needsUpdate = true;
        }
      }
    }
  });
  return dropped.size;
}

export async function convertFbxToGlb(file, onProgress, { onTexturesSkipped } = {}) {
  onProgress?.('Reading file…');
  // #2977: lets an e2e test simulate a slow conversion deterministically,
  // same reasoning as window.__testUploadPreviewLoadDelayMs (#1465) --
  // this is real synchronous client-side CPU work, so there's no in-flight
  // network request here to delay via page.route(). Always undefined
  // outside of that one test.
  if (window.__testFbxConvertDelayMs) {
    await new Promise((resolve) => setTimeout(resolve, window.__testFbxConvertDelayMs));
  }
  const arrayBuffer = await file.arrayBuffer();

  onProgress?.('Converting from FBX…');
  // A manager per call, so waiting for "all textures loaded" can't be
  // confused by another conversion's loads.
  const manager = new LoadingManager();
  manager.addHandler(/\.tga$/i, new TGALoader(manager));
  let idle = Promise.resolve();
  manager.onStart = () => {
    idle = new Promise((resolve) => { manager.onLoad = resolve; });
  };
  const fbxLoader = new FBXLoader(manager);
  // Empty path (second arg): there's no server URL for FBXLoader to
  // resolve a relative external texture reference against here, so an .fbx
  // whose textures aren't embedded in the file itself converts without
  // them. Geometry, skeleton, and animation data carry over regardless.
  const group = fbxLoader.parse(arrayBuffer, '');
  // A failed texture still ends its manager item, so onLoad fires either
  // way. The timeout is only a backstop.
  await Promise.race([idle, new Promise((resolve) => setTimeout(resolve, FBX_TEXTURE_WAIT_MS))]);
  const skipped = dropUnusableTextures(group);
  if (skipped > 0) onTexturesSkipped?.(skipped);

  onProgress?.('Re-encoding as glTF…');
  // #2744: GLTFExporter only writes the animation clips it's explicitly
  // handed via options.animations -- it never reads them off the source
  // object itself, so omitting this silently drops every clip FBXLoader
  // attached to `group.animations` (Mixamo and similar rigs always carry
  // theirs this way), even though the skeleton/geometry convert over fine.
  const resultBuffer = await gltfExporter.parseAsync(group, { binary: true, animations: group.animations });
  return new Blob([resultBuffer], { type: 'model/gltf-binary' });
}

// onProgress(status) is called with short human-readable status strings as
// the pipeline moves through its stages, so the caller can show something
// other than a frozen-looking screen during the (synchronous, potentially
// slow) decimation step.
export async function optimizeModelFile(file, onProgress) {
  onProgress?.('Reading file…');
  const arrayBuffer = await file.arrayBuffer();

  onProgress?.('Parsing model…');
  const gltf = await gltfLoader.parseAsync(arrayBuffer, '');
  const scene = gltf.scene;

  let largestMeshVertexCount = 0;
  scene.traverse((child) => {
    if (child.isMesh) largestMeshVertexCount = Math.max(largestMeshVertexCount, child.geometry.attributes.position.count);
  });
  if (largestMeshVertexCount > LARGE_MESH_VERTEX_WARNING_THRESHOLD) {
    onProgress?.(`Reducing a large model (${largestMeshVertexCount.toLocaleString()} vertices) — this may take a while…`);
    // Let the status text above actually paint before the main thread
    // blocks on simplification — otherwise the browser may never get a
    // chance to render it.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  } else {
    onProgress?.('Reducing model detail…');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  let trianglesBefore = 0;
  let trianglesAfter = 0;

  scene.traverse((child) => {
    if (!child.isMesh) return;
    const geometry = child.geometry;
    const triangleCount = countTriangles(geometry);
    trianglesBefore += triangleCount;

    if (triangleCount <= TARGET_TRIANGLES_PER_MESH) {
      trianglesAfter += triangleCount;
      return;
    }

    // #1552 / #1682 / #2744: the skinned-mesh skip, the merged-vertex count
    // and the single-pass removal cap all live in simplifyGeometryOnePass
    // (src/geometrySimplify.js, shared with the model-tier builder, #3413).
    const simplified = simplifyGeometryOnePass(geometry, TARGET_TRIANGLES_PER_MESH);
    if (!simplified) {
      trianglesAfter += triangleCount;
      return;
    }
    geometry.dispose();
    child.geometry = simplified;
    trianglesAfter += countTriangles(simplified);
  });

  onProgress?.('Re-encoding model…');
  markOpaqueColourMapsAsJpeg(scene); // #4813
  // #2744: same reasoning as convertFbxToGlb's own comment above --
  // GLTFExporter never pulls animation clips off the source scene on its
  // own, so leaving options.animations unset here silently discarded every
  // clip gltfLoader.parseAsync just handed back as `gltf.animations`
  // (docs/SPEC.md's "Avatar rig/animation clip convention" idle/walk/fly
  // clips among them) on every single upload, regardless of model size --
  // the skeleton/geometry itself survives re-export fine, so nothing else
  // here ever surfaced this as a failure. An equipped custom avatar with
  // real clips therefore always rendered correctly but never animated,
  // moving only as a rigid whole via root motion.
  const resultBuffer = await gltfExporter.parseAsync(scene, { binary: true, maxTextureSize: MAX_TEXTURE_SIZE, animations: gltf.animations });

  return {
    blob: new Blob([resultBuffer], { type: 'model/gltf-binary' }),
    trianglesBefore,
    trianglesAfter,
    bytesBefore: file.size,
    bytesAfter: resultBuffer.byteLength,
  };
}

// Bakes a uniform scale into a model file's own geometry, permanently
// changing its real-world size rather than just how it's labeled.
//
// Every consumer of a catalog template's dimensions — createMeshForInstance
// (footprint/collision math) and especially loadCroppedModelInstance
// (which cuts an extensible axis at an *absolute* meter offset taken
// straight from template.dimensions, in the model's own local coordinate
// space) — assumes a template's declared width/depth/height are exactly
// the loaded model's own rendered size. If a seller's confirmed dimensions
// (see main.js's upload dimensions step) differ from the model's raw
// measured size, that assumption breaks: the declared size would be right
// but the visible model — and any crop math — would silently stay at the
// old size. Rescaling the actual file here, once, at upload time keeps
// that "declared == rendered" invariant true everywhere else without
// touching any of that other code.
//
// Scaling each top-level child's own .scale (rather than the root
// THREE.Scene's) is deliberate: a bare Scene has no transform in the glTF
// spec, so GLTFExporter has nothing to write a scale onto for one — every
// *node* under it does, which is what each of scene.children actually is.
// #5278: `scaleFactor` is a number (the uniform resize below) or { x, y, z }, a stretch per side in the FILE's own axes (the file is
// Y-up: x is the width, y the height, z the depth). A stretch is written as one wrapping node with that non-uniform scale and every
// original root inside it, so it is right for rotated and multi-part models alike (scaling each root's own scale would stretch a rotated
// one along its own axes). The uniform path keeps the node structure the rest of the app and its tests rely on.
export async function rescaleModelFile(file, scaleFactor) {
  const arrayBuffer = await file.arrayBuffer();
  const gltf = await gltfLoader.parseAsync(arrayBuffer, '');
  if (scaleFactor && typeof scaleFactor === 'object') {
    const wrapper = new Group();
    wrapper.name = 'size-stretch';
    wrapper.scale.set(scaleFactor.x, scaleFactor.y, scaleFactor.z);
    for (const child of [...gltf.scene.children]) wrapper.add(child);
    gltf.scene.add(wrapper);
    const stretched = await gltfExporter.parseAsync(gltf.scene, { binary: true, animations: gltf.animations });
    return new Blob([stretched], { type: 'model/gltf-binary' });
  }
  for (const child of gltf.scene.children) {
    // #1583: scaling only .scale is correct for a single root (anchored at
    // its own local origin), but leaves multiple sibling roots' relative
    // offsets fixed instead of scaling with them — a multi-part model (or
    // a Mixamo-style rig, whose Armature/SkinnedMesh are separate sibling
    // roots) would drift apart or overlap instead of scaling as a whole.
    child.position.multiplyScalar(scaleFactor);
    child.scale.multiplyScalar(scaleFactor);
  }
  // #2744: same reasoning as optimizeModelFile's own comment above --
  // GLTFExporter needs animation clips passed explicitly, or re-exporting
  // the scene (as this rescale step always does) silently drops them.
  const resultBuffer = await gltfExporter.parseAsync(gltf.scene, { binary: true, animations: gltf.animations });
  return new Blob([resultBuffer], { type: 'model/gltf-binary' });
}
