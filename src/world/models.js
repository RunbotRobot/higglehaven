import * as THREE from 'three';
import { restHiddenParts } from './restingParts.js';
import { standingDimensions } from '../../shared/standing-dimensions.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { cropGeometryFromEnd } from '../meshCrop.js';
import { skeletonSignatureFromBones } from '../skeletonSignature.js';
import { curvedPosition, flatPosition } from '../../worker/earthCurvature.js';
import { activeCatalog, LANDLET_SIDE_M } from './state.js';
import { placementUserData } from '../shop/instanceBatching.js';
import { TIER_FULL, TIER_MID, TIER_FAR } from '../shop/lodTier.js';
import { buildModelTiers } from '../modelTiers.js';
import { rememberNoMid, rememberedNoMid } from './tierMemory.js';
export { createPlacementHandle, handleHolderOf } from './placementHandle.js';
import { applyShipDim, setShipDim } from '../shop/shipDim.js';
import { applyCameraCutaway } from '../shop/cameraCutaway.js';
import { isPhysicalProduct, doesNotShipToMe, onShippingDestinationChange } from '../shop/shippingDestination.js';
import { markSharedModelResources, markSharedModelTextures, disposeOwnedMeshResources } from '../sharedModelResources.js';
import { applyMetalEnvironment, hasMetalSurface } from './productEnvironment.js';

// #2553 (part of #2504/#2500's src/main.js module split, see #2503's design
// comment for the full dependency map): the catalog-template -> Object3D
// pipeline and the ground plane -- model loading/caching, the box-fallback
// and crop/extensibility handling, level-of-detail versions, and dispose helpers, plus
// the one ground-plane Mesh every mode's own scene renders into. Depends
// only on world/state.js (activeCatalog, LANDLET_SIDE_M); this module
// exports `landlet` without adding it to any scene -- main.js forward-
// imports `scene` from world/scene.js (#2552) and does `scene.add(landlet)`
// itself, immediately after this import, preserving the exact original
// initialization order.

// docs/SPEC.md §1's Earth-curvature coordinate system (issue #135): bends
// a flat ground geometry's vertices onto the sphere via worker/
// earthCurvature.js's curvedPosition, treating the mesh's own local origin
// (0,0,0) as the tangent point on Earth's surface — correct for Build
// mode, which always renders a landlet in its own local scene regardless
// of that landlet's true position out in the wider world (unlike Shop
// mode's shared-world view, where curvature between landlets, not just
// within one, matters — a separate, larger piece of #133 this doesn't
// attempt). Genuinely imperceptible at a landlet's ~31.6m scale (see
// clampToLandlet's own comment on this) — this is about the underlying
// geometry being correct, not a visible effect, per #135's own note not
// to over-build visual fidelity here.
// #2851 (leaf of #2373, Option C real terrain): `heightOffsetM` is a
// second, independent height contribution composed additively with
// curvedPosition's own Earth-curvature sag -- not a replacement for it.
// Real elevation data (worker/lib/world-generation.js's
// applyRealElevationClassification, via #2850's own elevationAt) is
// sampled far coarser than a single landlet's own footprint, so this is
// intentionally one uniform offset applied to every vertex, giving a
// landlet-level height step rather than a true intra-landlet slope --
// the real ingested data doesn't support finer variation than that yet
// (see that function's own comment). Defaults to 0 so every pre-#2851
// call site (previews, synthetic ground shapes with no real landlet
// position behind them) is unaffected.
export function curveGroundGeometry(geometry, heightOffsetM = 0) {
  const position = geometry.attributes.position;
  for (let i = 0; i < position.count; i++) {
    const curved = curvedPosition({ x: position.getX(i), y: position.getY(i), z: position.getZ(i) + heightOffsetM });
    position.setXYZ(i, curved.x, curved.y, curved.z);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
}

// curveGroundGeometry's own inverse for a raycast hit: `landlet`'s
// geometry is now the curved surface, so a hit against it lands on that
// curve rather than the flat plane every other coordinate in this file
// (placement, measuring, clamping) still assumes — convert back via
// flatPosition before any of that math ever sees the point.
export function flatGroundHitPoint(hit) {
  const flat = flatPosition(hit.point);
  return new THREE.Vector3(flat.x, flat.y, flat.z);
}

// #220 (biome ground texture): #219's own real classification-data
// pipeline (worker/geoData.js, scripts/ingest-geo-data.mjs) never actually
// landed a `biome` field on a landlet — it only ever shipped water/
// buildable landType (already given its own distinct look), and its
// ingestion script has never been run against real data at all. Every
// landlet this game currently generates therefore falls into exactly the
// "no real classification" bucket #220 itself calls out needing a
// fallback for — so rather than invent a speculative per-biome system
// with nothing real to key off (the same call PR #238 already made for
// this same issue), this just replaces the flat single-color ground
// fill with a textured "default/unclassified" one.
//
// #2371 (sub-issue of #2368) is that real per-biome lookup, now that
// #2369/#2370 actually landed a `biome` column with real ingested data
// behind it. 'lowland' deliberately keeps the exact same palette as the
// default/unclassified bucket below: it's the common, ordinary case
// (#2370's own real ingestion run classified 87% of its sampled area as
// lowland), not a visual change from today's world. near_water/upland/
// alpine each get their own base color/speckle palette, picked by eye
// against each band's real-world character (marshy/lush near water,
// progressively drier/rockier moving upslope) — the same "lower fidelity
// bar" (docs/SPEC.md §8) every other real-world classification in this
// app already uses, not a precise biome model.
//
// Generated on a canvas rather than loaded from an image asset (matching
// makeDimensionLabelSprite's own CanvasTexture precedent elsewhere in
// this file) — small random dabs in a few close shades over a base fill
// read as mottled ground without needing real art. colorSpace must be
// set explicitly: THREE.Texture defaults to NoColorSpace, which reads a
// canvas's colors washed-out/oversaturated against everything else in
// the scene using the sRGB pipeline.
const DEFAULT_GROUND_TEXTURE_PALETTE = { base: '#6ca42e', speckles: ['#7cb83a', '#5c9424', '#82c244', '#568c20'] };
const GROUND_TEXTURE_PALETTES = {
  near_water: { base: '#4a8f6b', speckles: ['#5aa87d', '#3d7a5a', '#6bc294', '#2f6548'] },
  upland: { base: '#8a9a4a', speckles: ['#9aab56', '#78873c', '#a7b863', '#687532'] },
  alpine: { base: '#9c9488', speckles: ['#aba398', '#8a8276', '#b8b0a4', '#766e64'] },
};
const cachedGroundTextures = new Map(); // palette key ('default' or a real biome) -> CanvasTexture
export function createGroundTexture(biome = null) {
  const key = GROUND_TEXTURE_PALETTES[biome] ? biome : 'default';
  if (cachedGroundTextures.has(key)) return cachedGroundTextures.get(key);
  const { base, speckles } = GROUND_TEXTURE_PALETTES[biome] ?? DEFAULT_GROUND_TEXTURE_PALETTE;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < 4000; i++) {
    ctx.fillStyle = speckles[i % speckles.length];
    const w = 1 + Math.random() * 2;
    const h = 3 + Math.random() * 4;
    ctx.fillRect(Math.random() * canvas.width, Math.random() * canvas.height, w, h);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(8, 8);
  texture.colorSpace = THREE.SRGBColorSpace;
  cachedGroundTextures.set(key, texture);
  return texture;
}

// THREE.ShapeGeometry's own UV convention is "world uvs" — literally each
// vertex's raw local-space (x, y) in meters, not normalized to [0, 1] the
// way PlaneGeometry/CircleGeometry's UVs are (three.js's own ShapeGeometry
// source: `uvs.push(vertex.x, vertex.y)`). createGroundTexture()'s shared
// texture.repeat (8, 8) was tuned against landletGeometry's PlaneGeometry
// just below, whose UVs really do run 0..1 across its own LANDLET_SIDE_M
// width — applied to a ShapeGeometry instead, those raw-meter UVs make the
// same texture repeat hundreds of times across a landlet-sized shape, far
// more than the GPU's mipmap minification can resolve, which washes the
// whole surface out to a near-flat average color instead of visible grass
// speckle (Control Room: "I see the grass ground texture load, then it
// reverts to the old plain green plane" once applyLandletShape swaps in a
// real landlet's ShapeGeometry). Dividing by LANDLET_SIDE_M puts a
// ShapeGeometry's UVs back in that same "one unit per landlet-width" space
// PlaneGeometry's naturally are, so the shared texture.repeat gives the
// same physical tile density either way.
export function normalizeGroundShapeUVs(geometry) {
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) / LANDLET_SIDE_M, uv.getY(i) / LANDLET_SIDE_M);
  }
  uv.needsUpdate = true;
}

// PlaneGeometry already lies flat in the XY plane by default — which is
// now our ground plane (Z-up), so unlike before, no rotation is needed. This
// square is only a placeholder shown before bootstrap() resolves which
// landlet is actually being built on — applyLandletShape() (main.js, still
// there pending claim/flow.js's own extraction of shapeForLandlet) swaps
// the geometry for the real polygon once that's known. The mesh itself
// (and its raycasting target) has to exist immediately, since ground-click
// placement can happen before that fetch resolves. Not added to any scene
// here — main.js does `scene.add(landlet)` itself right after importing
// this (see this module's own header comment for why).
const landletGeometry = new THREE.PlaneGeometry(LANDLET_SIDE_M, LANDLET_SIDE_M);
curveGroundGeometry(landletGeometry);
// DoubleSide so the plane stays visible from below during dev orbiting;
// the finished game will never let a shopper get under the ground plane.
const landletMaterial = new THREE.MeshStandardMaterial({ map: createGroundTexture(), side: THREE.DoubleSide });
export const landlet = new THREE.Mesh(landletGeometry, landletMaterial);

export function findTemplate(templateId) {
  return activeCatalog.find((template) => template.templateId === templateId);
}

// Real product models (glTF/.glb — see public/models/ and catalog.js's
// modelUrl fields), not a generic box standing in for every product.
// Loaded once per URL and cached; every placed instance after the first
// gets a clone of the cached scene instead of re-fetching/re-parsing it.
// Cached by the raw parsed GLTF (not just its .scene) so a caller that
// also needs .animations (#682's avatar rig convention — see
// loadModelAnimations below) never triggers a second fetch/parse for the
// same URL.
const gltfLoader = new GLTFLoader();
const modelGltfCache = new Map(); // modelUrl -> Promise<GLTF>

// #2438: a failed load used to cache the REJECTED promise just as
// permanently as a successful one — a single transient failure (a dropped
// request, an R2 read racing right behind the upload that created this
// exact file) poisoned this URL for the rest of the tab's session, since
// every later caller (a second placed instance of the same template, a
// later view of the same product) got handed the same already-rejected
// promise instead of a fresh attempt. Deleting the cache entry the moment
// it rejects — before the rejection ever reaches this call's own caller —
// means only the failing attempt itself sees that rejection; the next call
// for the same url finds the cache empty again and genuinely retries.
function loadModelGltf(url) {
  if (!modelGltfCache.has(url)) {
    modelGltfCache.set(url, gltfLoader.loadAsync(url)
      // #5018: a model's textures are sent to the graphics card one frame at a time before it is handed out (see texturePreupload.js).
      .then(async (gltf) => {
        if (modelPreupload) await modelPreupload(gltf.scene);
        return gltf;
      })
      .catch((err) => {
        modelGltfCache.delete(url);
        throw err;
      }));
  }
  return modelGltfCache.get(url);
}

// #5018: set once by the app (src/main.js) with the renderer's pre-upload; left null in tests and anywhere there is no renderer.
let modelPreupload = null;
export function setModelPreupload(fn) {
  modelPreupload = typeof fn === 'function' ? fn : null;
}

function loadModelScene(url) {
  return loadModelGltf(url).then((gltf) => gltf.scene);
}

// #5767: a placed product's metal reflects the world's sky. Set once by the app (src/main.js) with a function that answers
// the renderer's baked sky (src/world/productEnvironment.js productEnvironmentTexture), or null where it cannot be made;
// left unset in tests and anywhere there is no renderer, where nothing is lit.
let skyEnvironmentSource = null;
export function setSkyEnvironmentSource(fn) {
  skyEnvironmentSource = typeof fn === 'function' ? fn : null;
  skyLightDecisions.clear();
}

// Decided once for a product (its model and its stored versions) and given to every copy as it is made, before the copy is
// handed to whoever asked for it, so nothing changes brightness after it is on screen. The versions of a product are lit
// where they are prepared (loadTierScenes), so their copies carry it too.
//
// "A change of version is never something a person can see": a product is lit only when its far version will be lit with
// it. A far version made since #5767 carries its model's surface and a mark (src/skyLit.js), and one built here in the
// browser is always such a version; a far version stored before that is a plain darkened colour, and would sit beside a
// brighter full model, so a product with one stays exactly as it was until its versions are regenerated. A product with
// no metal is never touched and never asks for the bake.
//
// The decision reads only what is already loaded: a product with a stored far version is judged by that version (a
// distant lándlet draws far versions and must not fetch full models to find out), and one without by its full model,
// which the caller has just loaded. It never adds a request for a model file (#2438's recovery counts them).
const skyLightDecisions = new Map(); // versions key -> Promise<boolean>
const versionsKeyOf = (template) => `${template.modelUrl}|${template.modelMidUrl ?? ''}|${template.modelFarUrl ?? ''}`;
export function prepareSkyLight(template) {
  if (!skyEnvironmentSource || !template?.modelUrl) return Promise.resolve(false);
  const key = versionsKeyOf(template);
  if (!skyLightDecisions.has(key)) {
    const decision = decideSkyLight(template).catch(() => {
      // A model that did not load says nothing about its surface: the next copy asks again.
      if (skyLightDecisions.get(key) === decision) skyLightDecisions.delete(key);
      return false;
    });
    skyLightDecisions.set(key, decision);
  }
  return skyLightDecisions.get(key);
}
async function decideSkyLight(template) {
  const judged = await loadModelScene(template.modelFarUrl || template.modelUrl);
  return hasMetalSurface(judged) && !!skyEnvironmentSource?.();
}
// Gives one copy of a product (or one of its prepared versions) the sky when the product is lit. Returns the copy.
// A copy with no metal of its own is handed back at once, with nothing asked: most products, and a far version from before.
async function lightIfSkyLit(object, template) {
  if (!object || !skyEnvironmentSource || !hasMetalSurface(object)) return object;
  if (await prepareSkyLight(template)) applyMetalEnvironment(object, skyEnvironmentSource?.());
  return object;
}

// #5685: a promise that settles once the model an instance will be built from has been fetched and read (the same cached
// load the build uses), or null when there is nothing to wait for (flooring, a cropped model, a template with no file).
// It never rejects: a download that failed is the build's own to retry and to report. The world queue holds a unit back
// until this settles, so one slow download no longer keeps every unit behind it from running.
export function modelReadyFor(instance) {
  const template = findTemplate(instance.templateId);
  if (!template?.modelUrl || isFlooringTemplate(template) || extensibleAxes(template)) return null;
  return prefetchModelScene(template.modelUrl);
}

// Downloads for units held back by modelReadyFor go a few at a time, in the order they were asked for (callers ask nearest
// first), so a big lándlet does not start hundreds of requests at once and a far model does not pass a near one.
const PREFETCH_PARALLEL = 6;
let prefetchActive = 0;
const prefetchLine = [];
const prefetchByUrl = new Map(); // modelUrl -> the one promise every unit of that model waits on
function prefetchModelScene(url) {
  return prefetchOnce(url, () => loadModelScene(url));
}
function prefetchOnce(key, load) {
  if (prefetchByUrl.has(key)) return prefetchByUrl.get(key);
  const promise = new Promise((resolve) => {
    const start = () => {
      prefetchActive += 1;
      load().then(() => {}, () => {}).then(() => {
        prefetchActive -= 1;
        prefetchByUrl.delete(key);
        prefetchLine.shift()?.();
        resolve();
      });
    };
    if (prefetchActive < PREFETCH_PARALLEL) start();
    else prefetchLine.push(start);
  });
  prefetchByUrl.set(key, promise);
  return promise;
}

// #5685: the same for a batch of placements of one product, which also needs its mid and far versions before it is done.
export function batchReadyFor(instance) {
  const model = modelReadyFor(instance);
  if (!model) return null;
  const template = findTemplate(instance.templateId);
  const tiers = prefetchOnce(`tiers|${template.modelUrl}|${template.modelMidUrl ?? ''}|${template.modelFarUrl ?? ''}`, () => loadTierScenes(template));
  return Promise.all([model, tiers]).then(() => {});
}

// #4602: a placement of a physical product carries the ship dim of its own template (an avatar, an animation or a
// digital good never does). Keyed by template, not by model file: a duplicated product shares its file and may ship
// to different places. The numbers are brought up to date when the catalog array is replaced.
let syncedFor = null;
function dimmable(template) {
  if (syncedFor !== activeCatalog) {
    syncedFor = activeCatalog;
    syncShipDim();
  }
  return !!template && isPhysicalProduct(template);
}

// One number per product: whether it is dimmed for this shopper (shipDim.js). Run when the catalog is replaced and
// whenever the destination or the switch changes; a material made later finds its product's number already right.
function syncShipDim() {
  setShipDim(activeCatalog.filter(isPhysicalProduct).map((template) => ({ key: template.templateId, dim: doesNotShipToMe(template) })));
}
onShippingDestinationChange(syncShipDim);

// #682 (sub-issue of #679/#680/#681): the named animation clips (if any)
// an uploaded model carries — idle/walk/fly, per the convention documented
// in docs/SPEC.md's "Avatar rig/animation clip convention" — for
// createCustomShopAvatar to drive via AnimationMixer, and for the upload
// wizard to surface at upload time (showUploadDimensionPreview).
export function loadModelAnimations(url) {
  return loadModelGltf(url).then((gltf) => gltf.animations);
}

// #1162 (sub-issue of #1161, sellable avatar animations): a deterministic
// signature of a model's skeleton — its bone names and parent/child
// hierarchy — computed at upload time (showUploadDimensionPreview) and
// persisted on the catalog template (skeletonSignature) alongside
// modelSizeBytes, so a future standalone animation upload (#1163) and the
// shop/equip UI (#1164) can compare two models' signatures for
// compatibility by simple string equality rather than re-fetching and
// re-parsing both models every time.
//
// Exact equality, not a fuzzy/partial match: Three.js's AnimationMixer
// binds each keyframe track to a bone by name alone, so an animation
// plays correctly against a different file's skeleton only when the two
// skeletons share the exact same bone names in the exact same hierarchy
// — anything looser risks a silently broken retarget (limbs not moving,
// or moving through the wrong pivot) with no error to warn the shopper.
// Root bones (no bone parent — normally just one, a hips/root joint, but
// not assumed) and the rest (as parent>child edges) are each gathered and
// sorted independently so the signature doesn't depend on the order bones
// happen to appear in the file, then hashed to a fixed-length digest —
// compact for storage, and content-opaque since a rig's bone names aren't
// meaningful to store verbatim.
//
// Returns null for a model with no skeleton at all (an ordinary rigid
// prop) — same "nothing to report" shape loadModelAnimations already
// uses for a model with zero animation clips.
//
// #1233: the actual root/edge-sorting-and-hashing logic lives in the pure,
// dependency-free skeletonSignatureFromBones (src/skeletonSignature.js),
// extracted out of this function so it's directly unit-testable in the
// workerd test pool (see vitest.config.js's own note on why code importing
// three.js can't live there) — this function keeps only the three.js-
// dependent part (loading the GLTF, finding the SkinnedMesh).
export async function computeSkeletonSignature(url) {
  const gltf = await loadModelGltf(url);
  let skinnedMesh = null;
  gltf.scene.traverse((child) => {
    if (!skinnedMesh && child.isSkinnedMesh) skinnedMesh = child;
  });
  if (!skinnedMesh) return null;
  return skeletonSignatureFromBones(skinnedMesh.skeleton.bones);
}

// glTF is authored Y-up by convention (whatever tool exported it — Blender,
// etc.) — our scene is Z-up (see camera.up.set above), and nothing about
// loading a glTF file auto-corrects that; the raw vertex data just gets
// used as-is. Wrapping the loaded scene in a container and rotating *that
// inner copy* +90 degrees about X converts "up" from the model's Y to the
// container's Z, so the container's own position/rotation.z then behaves
// exactly like every other product's. This is the real correction any
// future genuine seller-uploaded model will also need, not a shortcut
// specific to these placeholder assets — which is why the placeholder
// models here are deliberately authored in standard Y-up space rather than
// pre-rotated to dodge it.
// skeletonSafe (#3230): Object3D.clone() leaves every clone of a skinned mesh
// sharing the original's skeleton, so a mixer driving one instance would move
// them all. Other players' avatars each get their own AnimationMixer, so they
// ask for SkeletonUtils.clone, which rebinds each clone to its own bones.
// Opt-in so every other caller (placed products, the shopper's own avatar)
// keeps exactly the clone it always had.
export async function loadModelInstance(url, options) {
  return instantiateScene(await loadModelScene(url), options);
}

// What loadModelInstance does with an already-loaded scene: a per-placement
// clone with its own materials, stood up into the Z-up scene and recentered on
// its own origin. Also how a placement gets its mid and far versions (#3416),
// whether they were loaded from storage or built in the browser.
export function instantiateScene(cachedScene, { skeletonSafe = false, template = null } = {}) {
  // #5030: a placed rigged model (an avatar bought and placed as an item) is a skinned mesh too. Object3D.clone() leaves its clone
  // bound to the cached original's bones, which stand at the origin, so the figure was drawn there (about 1.5 m from the box
  // Build drew where the item was placed, upright while the figure lay down) and could not be picked. Any scene with a skinned
  // mesh is cloned with its own bones; one without keeps the plain clone it always had.
  let hasSkin = skeletonSafe;
  if (!hasSkin) cachedScene.traverse((child) => { if (child.isSkinnedMesh) hasSkin = true; });
  const model = hasSkin ? cloneSkinned(cachedScene) : cachedScene.clone();
  // Object3D.clone() shares materials/geometries by reference. Geometry
  // being shared is fine (read-only), but materials need independent
  // copies per instance so a future per-material tweak on one placed
  // instance (recoloring, damage states, etc.) can't leak into every other
  // instance sharing the same cached material.
  model.traverse((child) => {
    if (child.isMesh) {
      // #1560: geometry and texture maps stay shared with the cached source.
      markSharedModelResources(child);
      child.material = Array.isArray(child.material)
        ? child.material.map((material) => material.clone())
        : child.material.clone();
    }
  });
  if (!skeletonSafe && dimmable(template)) applyShipDim(model, template.templateId);
  // #6051: a placed product (not a worn avatar) is not drawn between the Shop camera and the avatar.
  if (!skeletonSafe) applyCameraCutaway(model);
  model.rotation.x = Math.PI / 2;
  // #5030: a skinned mesh's box is measured through its bones' matrices, which are stale until they are updated: measured now, a
  // freshly cloned figure came out upright and unturned, and the box was kept for good. Bring them up to date and drop any kept box.
  // Worn avatars (skeletonSafe) keep the measure they always had.
  if (hasSkin && !skeletonSafe) {
    model.updateMatrixWorld(true);
    model.traverse((child) => {
      if (!child.isSkinnedMesh) return;
      child.skeleton.update();
      // #5018: a source whose bounds were worked out at load (texturePreupload.js boundSkinnedMeshes, bones up to date, in the mesh's
      // own space) hands them to every copy; only a source without them has its copy work them out afresh.
      if (child.userData.boundsAtBind) return;
      child.boundingBox = null;
      child.boundingSphere = null;
    });
  }

  // Every placeholder model in this file is deliberately authored centered
  // on its own local origin, so "z = height / 2 rests it on the ground"
  // (see createMeshForInstance) holds by construction. A real uploaded
  // model can't be trusted to follow that convention — RealityScan (and
  // photogrammetry tools generally) keep whatever pivot the original
  // capture volume had, which does not move back to the geometry's center
  // after cropping away part of a scan. An uncentered model was exactly
  // this: cropping ~1.5in off the bottom of a 3in scan left the remaining
  // geometry sitting off-center relative to its own origin, so the
  // declared (correctly measured) height was right but the visual mesh
  // rendered shifted from where the collision system placed it — the
  // brick appeared to float exactly by the cropped-away amount whenever
  // Snap rested it on the ground. Recentering here, once per loaded
  // instance, makes the convention hold for any model regardless of the
  // source tool's own pivot.
  const box = new THREE.Box3().setFromObject(model);
  const center = box.getCenter(new THREE.Vector3());
  model.position.sub(center);

  const container = new THREE.Group();
  container.add(model);
  // #682: the actual loaded node, for a caller (createCustomShopAvatar)
  // that needs to bind a THREE.AnimationMixer to the same hierarchy the
  // model's own animation clips (if any) were authored against — the
  // wrapping container itself was never part of that hierarchy.
  container.userData.model = model;
  return container;
}

// axis ('x'/'y'/'z', matching how BoxGeometry's three arguments map onto
// this scene below) -> { minM } declared by the seller on a template that
// can be shortened, e.g. a brick or lumber board cut down to fit a gap
// (see docs/API.md). Lives in the template's existing metadata_json rather
// than needing its own column — same place `placeholder: true` already
// lives.
export function extensibleAxes(template) {
  return template.metadata?.extensible || null;
}

// The length actually in effect for one axis of an instance: the builder's
// crop override if it has cropped that axis, else the template's full
// (seller-uploaded maximum) size.
export function effectiveLength(template, instance, axis, dimensionKey) {
  return instance.crop?.[axis] ?? template.dimensions[dimensionKey];
}

// A placed mesh's real, current footprint — its template's dimensions with
// any crop (mesh.userData.crop, set in createMeshForInstance) and uniform
// Resize scale (mesh.userData.scale) applied. Collision, landlet-bounds
// clamping, and stacking all need this rather than the template's raw
// dimensions, or a cropped/resized item would still claim its full
// template-declared footprint for those purposes.
export function meshDimensions(mesh) {
  const { template, crop, scale = 1 } = mesh.userData;
  // Every caller here — clampToLandlet's own minimum-z floor, collision
  // resolution, the group-move bounds clamp, alignment assist's own
  // half-extent — needs to agree a flooring mesh is genuinely thin, not
  // whatever height the seller declared for the (unused, for flooring)
  // full-size model. Defined once here rather than special-cased at every
  // call site.
  if (isFlooringTemplate(template)) {
    return { width: template.dimensions.width, depth: template.dimensions.depth, height: FLOORING_THICKNESS_M };
  }
  // #5027: a model stood up by a quarter turn about X or Y takes the ground
  // (and the height) it has standing, read from the instance's own rotation.
  return standingDimensions({
    width: (crop?.x ?? template.dimensions.width) * scale,
    depth: (crop?.y ?? template.dimensions.depth) * scale,
    height: (crop?.z ?? template.dimensions.height) * scale,
  }, mesh.rotation?.x, mesh.rotation?.y);
}

// #3412 / #3416 (Model tiers): a placed item is always its own model, in one of
// three versions of it: the full model, a mid version (about a tenth of the
// triangles) and a far version (a few dozen to about two hundred). Nothing
// stands in for it as a box. A product with stored versions (modelMidUrl /
// modelFarUrl on its template) loads them; one without has them built once in
// the viewer's browser from its full model (src/modelTiers.js), inside the frame
// budget, and cached for the session. Either way the versions of a product are
// prepared once and every placement gets its own clone, like the full model.
const tierScenesCache = new Map(); // template versions -> Promise<{ mid, far }>

// #6107: how much of a frame the build made in a viewer's browser may take. The builder's own default (8 ms a frame)
// is for a seller waiting at the upload step. A shopper is walking: on the live site a product of 11,000 triangles
// with no stored versions took 8 ms of every frame for about ten seconds of phone time, on every visit near it.
// The viewer's build gets a share of the time that passes instead: a tenth of the wait since its last slice, never
// under 2 ms and never over the builder's 8. At sixty frames a second that is 2 ms a frame, which leaves the frame to
// the world; where frames come slowly (a weak device, software GL) a slice is a small part of a wait that is already
// there, and the build is not left for minutes. The product stands as its full model until it is done, as before.
export const VIEWER_TIER_BUILD_BUDGET_MS = 2;
export const VIEWER_TIER_BUILD_SHARE = 0.1;
export const VIEWER_TIER_BUILD_BUDGET_MAX_MS = 8;
export function viewerTierBuildBudgetMs(waitedMs) {
  return Math.min(VIEWER_TIER_BUILD_BUDGET_MAX_MS, Math.max(VIEWER_TIER_BUILD_BUDGET_MS, waitedMs * VIEWER_TIER_BUILD_SHARE));
}

// A promise chain so only one in-browser build runs at a time: each one is cut
// into slices that yield to rendering (#3396), and two at once would double the
// share of every frame they take.
let tierBuildTail = Promise.resolve();

function nextAnimationFrame() {
  return new Promise((resolve) => {
    // requestAnimationFrame does not fire in a hidden tab; the timer keeps a
    // build moving there, slowly.
    const timer = setTimeout(resolve, 50);
    requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
  });
}

// #6034: which stored versions a placed copy may step down to. A model with a skeleton has at most one stored version, its still
// far figure (src/skinnedBake.js, #5782): the avatar stood in its idle pose, made for a person wearing it who is seen from far off.
// A placed copy is drawn as the file rests, with no clip playing (#5030), which for most rigged files is arms out to the sides, so
// stepping down to that figure would change the product's pose as a shopper walks toward it. A placed copy of a model with a
// skeleton therefore stays on its full model at every distance, as it did before it had a figure.
export function storedVersionsForPlacedCopy(stored, full) {
  let skinned = false;
  full?.traverse?.((child) => { if (child.isSkinnedMesh) skinned = true; });
  return skinned ? { mid: null, far: null } : stored;
}

async function loadTierScenesUncached(template) {
  let stored = { mid: null, far: null };
  for (const [name, url] of [['mid', template.modelMidUrl], ['far', template.modelFarUrl]]) {
    if (!url) continue;
    try {
      stored[name] = await loadModelScene(url);
    } catch (err) {
      console.warn(`Failed to load the ${name} model of "${template.templateId}" (${url}), building it instead:`, err);
    }
  }
  if (stored.mid && stored.far) {
    for (const scene of [stored.mid, stored.far]) await lightIfSkyLit(scene, template); // #5767
    return stored;
  }
  let built = null;
  let failed = false;
  try {
    const full = await loadModelScene(template.modelUrl);
    stored = storedVersionsForPlacedCopy(stored, full);
    // #6107: a model whose middle version failed every rung on an earlier visit goes straight to the far version (an empty ladder).
    const noMid = rememberedNoMid(template.modelUrl);
    const run = tierBuildTail.then(() => buildModelTiers(full, { nextFrame: nextAnimationFrame, frameBudgetMs: viewerTierBuildBudgetMs, ...(noMid ? { midFractionLadder: [] } : {}) }));
    tierBuildTail = run.catch(() => {});
    built = await run;
    if (built.midNone) rememberNoMid(template.modelUrl);
  } catch (err) {
    failed = true;
    console.warn(`Failed to build the reduced models of "${template.templateId}", keeping its full model:`, err);
  }
  // A model the builder declines to simplify (skinned, or already tiny) comes
  // back as itself: that tier is the full model, so there is nothing to add.
  const pick = (name) => stored[name] || (built && !built[name].sharesFullModel ? built[name].object : null);
  const tiers = { mid: pick('mid'), far: pick('far') };
  // #5767: the versions of a product that is lit are lit with it (prepareSkyLight has the rule). Not after a failed
  // load: there is nothing to judge by, and asking would fetch the model again.
  if (!failed) for (const scene of [tiers.mid, tiers.far]) await lightIfSkyLit(scene, template);
  // #4309: a failed load is not an answer. loadTierScenes forgets this result after a pause.
  if (failed) Object.defineProperty(tiers, 'failed', { value: true });
  return tiers;
}

// #4309: how long a result that came from a failed load is kept before the next caller tries again.
export const TIER_SCENES_RETRY_AFTER_MS = 15000;

// Resolves to { mid, far }: the cached scene of each reduced version, or null
// where an item should simply stay on its full model. Never rejects.
export function loadTierScenes(template) {
  if (!template.modelUrl) return Promise.resolve({ mid: null, far: null });
  const key = `${template.modelUrl}|${template.modelMidUrl ?? ''}|${template.modelFarUrl ?? ''}`;
  if (!tierScenesCache.has(key)) {
    const result = loadTierScenesUncached(template).catch(() => {
      const none = { mid: null, far: null };
      Object.defineProperty(none, 'failed', { value: true });
      return none;
    });
    tierScenesCache.set(key, result);
    // #4309: one dropped request used to leave this product on its full model for the whole visit.
    result.then((tiers) => {
      if (tiers.failed) setTimeout(() => { if (tierScenesCache.get(key) === result) tierScenesCache.delete(key); }, TIER_SCENES_RETRY_AFTER_MS);
    });
  }
  return tierScenesCache.get(key);
}

// #2399: THREE.Raycaster's own tree walk (see intersect() in its source)
// never checks `.visible` — only `.layers`, and then each object's own
// raycast() return value. A plain no-op raycast override returns
// `undefined`, not `false`, which still lets the walk recurse into that
// object's own children — not enough to hide a real model's top-level
// child when it's often a Group wrapping several meshes, not a single
// Mesh. Returning exactly `false` stops that recursion outright, so a
// hidden object (and everything under it) never contributes a hit;
// deleting our own override restores whatever raycast method that
// object's own class actually defines (Mesh.prototype.raycast, or the
// inert Object3D.prototype.raycast for a plain Group), without having to
// know or store which one that was.
export function setLodChildHitTestable(child, hitTestable) {
  if (hitTestable) delete child.raycast;
  else child.raycast = () => false;
}

// Adds an item's mid and far versions as hidden children of its own object
// (rather than swapping the object, so every other per-object hook —
// entry.objects, sign/calendar/review registration, userData — keeps working
// unchanged). `scenes` is loadTierScenes' result. An item with no reduced
// version at all (both null) is left as it was: it stays on its full model at
// every distance.
export function attachInstanceTiers(object, scenes) {
  const template = object.userData?.template ?? null;
  const tiers = {};
  for (const name of [TIER_MID, TIER_FAR]) {
    if (!scenes[name]) continue;
    const container = instantiateScene(scenes[name], { template });
    container.visible = false;
    setLodChildHitTestable(container, false);
    object.add(container);
    tiers[name] = container;
  }
  if (!tiers.mid && !tiers.far) return false;
  object.userData.lodTiers = tiers;
  return true;
}

// Shows one version of an item and hides the others, keeping hit-testability in
// sync with visibility on both sides (#2399) — without this, the visible side of
// a switch could tap-miss (an invisible version still absorbing the hit) while
// the hidden side keeps catching every tap meant for whichever the shopper can
// actually see. Returns the tier now shown: a version the item does not have
// falls back: far to mid when there is one, otherwise the full model; mid to the full model (#4111).
// A no-op returning 'full' for an item with no reduced versions.
//
// #3494: with `crossfades` (src/shop/tierCrossfade.js) the version being left
// stays drawn, no longer hit-testable, while the new one dissolves in; the
// crossfade hides it at the end. Without it, or when it declines, the swap is
// instant.
export function setInstanceLodState(object, tier, crossfades) {
  const tiers = object.userData.lodTiers;
  if (!tiers) return TIER_FULL;
  let shown = tier;
  if (shown === TIER_FAR && !tiers.far) shown = tiers.mid ? TIER_MID : TIER_FULL;
  // #4111: a product with no mid version stays on its full model across the whole mid range. It used to
  // drop to far there, so a model the generator could not simplify (every rung failed its check) was drawn
  // as its roughest version at 60 to 75 px, where the owner saw a white, faceted toilet.
  if (shown === TIER_MID && !tiers.mid) shown = TIER_FULL;
  const tierOf = (child) => (child === tiers.mid ? TIER_MID : child === tiers.far ? TIER_FAR : TIER_FULL);
  const previous = object.userData.lodShown;
  const incoming = object.children.filter((child) => tierOf(child) === shown);
  // #5251: a fade turned round half way (the version being left is the one wanted again) runs back from the level it
  // reached instead of snapping to whole and starting over.
  let fading = previous !== undefined && previous !== shown && !!crossfades?.retarget?.(object, incoming);
  if (!fading) {
    // A swap during a fade settles the fade first, so one item never shows three versions.
    crossfades?.finish(object);
    const outgoing = object.children.filter((child) => tierOf(child) !== shown && child.visible);
    fading = previous !== undefined && previous !== shown && !!crossfades?.start(object, outgoing, incoming);
  }
  for (const child of object.children) {
    const visible = tierOf(child) === shown;
    if (!fading) child.visible = visible;
    setLodChildHitTestable(child, visible);
  }
  object.userData.lodShown = shown;
  return shown;
}

export const AXIS_DIMENSION_KEY = { x: 'width', y: 'depth', z: 'height' };
export const AXIS_LIST = ['x', 'y', 'z'];

// Ground/flooring products (docs/SPEC.md §3: "placing a specific real
// flooring/sod product replaces [the default grass] within that
// footprint") — a template opts in via metadata.flooring (toggled in the
// Seller modal), not a separate catalog field, the same lightweight
// pattern extensibleAxes already uses for metadata.extensible. Always
// renders as a thin flat plane at true ground level regardless of the
// template's own declared height or whether it has a real uploaded model
// — true texture-masking of the shared ground mesh within an arbitrary
// footprint is a real rendering problem or its own; a thin tinted slab
// reads as "this patch of ground is now this product" without it, the
// same simplification a placeholder box already stands in for any product
// with no real model.
export const FLOORING_THICKNESS_M = 0.02;
export function isFlooringTemplate(template) {
  return template.metadata?.flooring === true;
}

// Downsamples a texture to a single pixel via an offscreen canvas to get
// its overall average color — a cheap, dependency-free way to get "this
// product's actual color" for a real uploaded model, whose catalog
// template.color is usually just the upload flow's generic gray
// placeholder rather than a color anyone actually picked (see
// loadCroppedModelInstance's own use of this). Returns null for a
// materialless mesh or a texture whose image hasn't finished decoding yet
// (shouldn't happen in practice — GLTFLoader resolves textures before a
// model's load promise does — but a null-safe fallback costs nothing).
function averageTextureColor(texture) {
  const image = texture?.image;
  if (!image || !image.width || !image.height) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return new THREE.Color(r / 255, g / 255, b / 255);
}

// For an extensible template that has a real model: loads it via
// loadModelInstance (its usual Y-up-correction/recenter pipeline), then —
// for each axis this particular instance is actually cropped shorter than
// the template's declared maximum on (a template can declare more than
// one extensible axis, see extensibleAxes, though most instances of it
// won't be cropped on all of them at once) — bakes each mesh's
// accumulated transform into its own geometry (putting it in the same
// container-local space effectiveLength's width/depth/height already
// describe) and runs it through meshCrop.js's plane clipper, once per
// cropped axis. Cropping only ever removes material from the +axis end
// (see meshCrop.js's own doc comment for why, and why the far end's cap
// is never a fabricated flat disc) — see docs/API.md's "Extensible
// products" section. Returns the container unmodified when there's
// nothing to crop on any axis, so a full-length instance of an
// extensible template still renders exactly like a normal one, model
// and all.
async function loadCroppedModelInstance(template, instance) {
  const container = await loadModelInstance(template.modelUrl, { template });
  const extensible = extensibleAxes(template);
  if (!extensible) return container;

  const croppedAxes = ['x', 'y', 'z'].filter((axis) => {
    if (!extensible[axis]) return false;
    const dimensionKey = AXIS_DIMENSION_KEY[axis];
    const fullLength = template.dimensions[dimensionKey];
    const cropLength = effectiveLength(template, instance, axis, dimensionKey);
    return cropLength < fullLength - 1e-6;
  });
  if (croppedAxes.length === 0) return container;

  container.updateMatrixWorld(true);
  const meshes = [];
  container.traverse((child) => {
    if (child.isMesh) meshes.push(child);
  });

  // Cropping only the +axis end leaves the remaining geometry's true
  // center drifting toward -axis as cropLength shrinks — but every
  // consumer of a placed mesh's own position (collision, landlet-bounds
  // clamping, ...) assumes position IS the center, the same convention
  // the box-fallback and uniformly-Resize-scaled cases already follow by
  // construction. Translating the geometry back by that same drift
  // restores that invariant: `position` continues to mark the true
  // center of whatever's actually rendered, exactly like every other
  // item type. (#272: this used to also push an equal-and-opposite
  // offset onto this inner group, which canceled the translate below
  // back out to a no-op — leaving a cropped real model's rendered
  // footprint silently off-center from what collision/landlet-bounds
  // clamping assumed.) Each cropped axis's own offset is independent of
  // the others (different vector components), so accumulating them into
  // one shift and applying it once, after every axis has been cropped,
  // is equivalent to applying each axis's own shift right after its own
  // crop — simpler to just do once at the end.
  const shift = [0, 0, 0];
  for (const axis of croppedAxes) {
    const axisIndex = { x: 0, y: 1, z: 2 }[axis];
    const dimensionKey = AXIS_DIMENSION_KEY[axis];
    const fullLength = template.dimensions[dimensionKey];
    const cropLength = effectiveLength(template, instance, axis, dimensionKey);
    const recenterOffset = (cropLength - fullLength) / 2;
    shift[axisIndex] = -recenterOffset;
  }

  // The manufactured backing cap (materialIndex 1 — see meshCrop.js) is
  // meant to stay fully hidden behind the real, relocated end cap, but a
  // real scanned cross-section — especially one that isn't a simple
  // rectangular prism — can still leave some of it exposed even after
  // cropGeometryFromEnd's own bounding-box coverage fit, which can only
  // correct a size mismatch, not reshape a patch to a hole's actual
  // (possibly irregular) outline. Rendering that sliver with the SAME
  // textured material as the real surface used to mean sampling whatever
  // texel happens to sit at the flat cap's UV(0,0) — an arbitrary,
  // sometimes bizarrely-colored patch of the product's own texture atlas
  // showing up out of context. template.color is scarcely better for a
  // real uploaded model: it's near-universally the upload flow's generic
  // placeholder swatch (`#999999`), not this product's actual color, so a
  // visible sliver still read as a flat industrial-gray patch rather than
  // "an ordinary surface" of the same product. Sampling the real
  // material's own texture down to its average color instead means any
  // exposed sliver blends into the surrounding real surface's actual tone
  // — still not textured detail, but no longer an obviously wrong color.
  // DoubleSide: a genuinely holey real scan (see this block's own comment
  // above) can let a grazing view ray slip past the backing cap's front
  // face without a clean hit — rendering its normally-invisible backface
  // instead of falling through to empty space/background is a cheap,
  // strictly-better hardening regardless of any one model's own defects.
  const inner = new THREE.Group();
  for (const mesh of meshes) {
    let geometry = mesh.geometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    // Cropping two or three axes on the same instance runs this same
    // geometry through cropGeometryFromEnd once per axis in turn — each
    // pass only ever touches its own axis's coordinate, so an
    // already-cropped x range is untouched by a following z crop and
    // vice versa (see cropGeometryFromEnd's own doc comment: it assumes
    // its axis is currently centered at 0, which chaining preserves
    // since a crop on one axis never moves another axis's coordinates).
    // The one real cost of chaining rather than cropping fresh geometry
    // per axis: a later pass's toTriangleList normalizes every triangle
    // it sees back to "real surface," including an earlier pass's own
    // fabricated backing-cap sliver near a shared corner — a small,
    // already-meant-to-be-hidden patch occasionally rendering with the
    // real texture instead of its flat backing color, not the always-
    // preserved surface a builder actually sees.
    for (const axis of croppedAxes) {
      const axisIndex = { x: 0, y: 1, z: 2 }[axis];
      const dimensionKey = AXIS_DIMENSION_KEY[axis];
      const fullLength = template.dimensions[dimensionKey];
      const cropLength = effectiveLength(template, instance, axis, dimensionKey);
      geometry = cropGeometryFromEnd(geometry, axisIndex, cropLength, fullLength);
    }
    geometry.translate(shift[0], shift[1], shift[2]);
    const originalMaterial = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const backingColor = averageTextureColor(originalMaterial?.map) || new THREE.Color(template.color);
    const backingMaterial = new THREE.MeshStandardMaterial({ color: backingColor, side: THREE.DoubleSide });
    const croppedMesh = new THREE.Mesh(geometry, [originalMaterial, backingMaterial]);
    // #1560: the cropped geometry is this instance's own, but originalMaterial
    // is a clone whose texture maps still belong to the cached model, so a
    // teardown frees the geometry and the materials but not those textures.
    markSharedModelTextures(croppedMesh);
    inner.add(croppedMesh);
  }
  const result = new THREE.Group();
  result.add(inner);
  return result;
}

// Builds the Object3D for a placed instance: its catalog template's real
// model if it has one (cropped via loadCroppedModelInstance when the
// template is extensible and this instance actually is cropped), falling
// back to a colored box (still used by any template without a model yet,
// and if a model fails to load or crop). Resting on the ground (z = height
// / 2) by default since a fresh instance has no saved z yet.
//
// BoxGeometry's arguments are always (X-size, Y-size, Z-size) regardless of
// which axis a scene treats as "up" — it has no idea about camera.up. Since
// Z is our vertical axis, `height` (the product's real-world tallness) has
// to go in the third argument, not the second.
// #3254: one failed model fetch (a dropped request on a phone, an R2 read
// racing the upload) used to turn a placed product into its grey placeholder
// box for the rest of the tab's session, because nothing ever asked again and
// the only trace was a console warning. A second attempt after a short pause
// recovers the transient cases; a persistent failure still falls through to the
// box exactly as before. Exported delay so tests can shorten it.
export const MODEL_LOAD_RETRY_DELAY_MS = 1000;
async function withOneModelLoadRetry(load, templateId) {
  try {
    return await load();
  } catch (err) {
    console.warn(`Model load for "${templateId}" failed, retrying once:`, err);
    await new Promise((resolve) => setTimeout(resolve, MODEL_LOAD_RETRY_DELAY_MS));
    return load();
  }
}

// #4253: a model that could not be loaded is drawn as a box for now, and brought back by trying again in the background
// (a dropped request or a file still being written usually passes within a minute), never left as a box for the whole
// session. The box is a Group holding a box mesh, so the real model can take its place inside the same object that
// Build and Shop already hold, with nothing for them to swap.
const MODEL_RECOVERY_DELAYS_MS = [15000, 45000, 120000, 300000];
const modelRecoveryStats = { pending: 0, recovered: 0, gaveUp: 0 };
if (typeof window !== 'undefined') window.__modelRecoveryStats = modelRecoveryStats;

function scheduleModelRecovery(object, load, templateId) {
  const delays = (typeof window !== 'undefined' && window.__testModelRecoveryDelaysMs) || MODEL_RECOVERY_DELAYS_MS;
  modelRecoveryStats.pending += 1;
  let attempt = 0;
  const tryAgain = async () => {
    try {
      const recovered = await load();
      const box = object.userData.fallbackBox;
      if (box) {
        object.remove(box);
        box.geometry.dispose();
        box.material.dispose();
      }
      for (const child of [...recovered.children]) object.add(child);
      object.userData.model = recovered.userData.model;
      object.userData.fallbackBox = null;
      modelRecoveryStats.pending -= 1;
      modelRecoveryStats.recovered += 1;
    } catch (err) {
      attempt += 1;
      if (attempt >= delays.length) {
        console.warn(`Model for "${templateId}" still would not load after ${attempt} later tries; leaving its box.`, err);
        modelRecoveryStats.pending -= 1;
        modelRecoveryStats.gaveUp += 1;
        return;
      }
      setTimeout(tryAgain, delays[attempt]);
    }
  };
  setTimeout(tryAgain, delays[0]);
}

// `knownTemplate` is for a ghost of a removed product (#4201), which the builder's catalog no longer lists.
export async function createMeshForInstance(instance, knownTemplate = null) {
  const template = knownTemplate ?? findTemplate(instance.templateId);
  if (!template) {
    // Catalog and instance list came from different sources (e.g. one
    // fetched from the API, the other loaded from a stale local cache) and
    // disagree on templateIds. bootstrap() below fetches both together
    // specifically to avoid this, but a defensive skip here is cheap
    // insurance against crashing the whole scene over one bad instance.
    console.warn(`No catalog template "${instance.templateId}" — skipping instance ${instance.instanceId ?? instance.id}`);
    return null;
  }
  if (isFlooringTemplate(template)) {
    // A deliberately separate, much simpler path — no model loading, no
    // crop/extensibility, no uniform-scale legacy handling (none of the
    // Resize/Trim tools apply to flooring — it's always its own declared
    // footprint, always thin, always at the ground). Only x/y and
    // rotationZ from the instance are meaningful; z is always the fixed
    // ground thickness regardless of what's stored (see the
    // objectChange handler's own flooring clamp for why a stale non-zero
    // z from before this feature existed, or a stray drag, can't stick).
    const width = template.dimensions.width;
    const depth = template.dimensions.depth;
    const geometry = new THREE.BoxGeometry(width, depth, FLOORING_THICKNESS_M);
    const material = new THREE.MeshStandardMaterial({ color: template.color });
    const object = new THREE.Mesh(geometry, material);
    object.position.set(instance.x ?? 0, instance.y ?? 0, FLOORING_THICKNESS_M / 2);
    object.rotation.z = instance.rotationZ ?? 0;
    object.userData.instanceId = instance.instanceId ?? instance.id;
    object.userData.template = template;
    object.userData.crop = {};
    object.userData.scale = 1;
    object.userData.label = instance.label ?? null;
    // #2764: carried through purely so a grouping already set on the row
    // (via POST /api/instances/group) survives being rebuilt into a mesh —
    // same reasoning as label/crop/scale just above. Read by
    // selectOnly/toggleInSelection (src/build/scene.js) to expand a
    // selection to every mesh sharing the same groupId.
    object.userData.groupId = instance.groupId ?? null;
    // #3327: the saved bundle this placement is linked to, if any.
    object.userData.bundleId = instance.bundleId ?? null;
    return object;
  }
  const width = effectiveLength(template, instance, 'x', 'width');
  const depth = effectiveLength(template, instance, 'y', 'depth');
  const height = effectiveLength(template, instance, 'z', 'height');
  let object;
  // #5767: a copy takes the sky (when its product is lit) as part of being loaded, so the first load and a later recovery alike.
  const loadModel = async () => lightIfSkyLit(await (extensibleAxes(template)
    ? loadCroppedModelInstance(template, instance)
    : loadModelInstance(template.modelUrl, { template })), template);
  let modelFailed = false;
  if (template.modelUrl) {
    try {
      object = await withOneModelLoadRetry(loadModel, template.templateId);
    } catch (err) {
      modelFailed = true;
      console.warn(`Failed to load model for "${template.templateId}" (${template.modelUrl}), falling back to a colored box:`, err);
    }
  }
  if (!object) {
    const geometry = new THREE.BoxGeometry(width, depth, height);
    const material = new THREE.MeshStandardMaterial({ color: template.color });
    const box = new THREE.Mesh(geometry, material);
    object = new THREE.Group();
    object.add(box);
    object.userData.fallbackBox = box;
    if (modelFailed) scheduleModelRecovery(object, loadModel, template.templateId);
  }
  object.position.set(instance.x ?? 0, instance.y ?? 0, instance.z ?? height / 2);
  object.rotation.set(instance.rotationX ?? 0, instance.rotationY ?? 0, instance.rotationZ ?? 0);
  // The instance's userData (id, template, crop, scale, sign/calendar flags,
  // groupId, bundleId, label) comes from placementUserData so a geometry-free
  // handle (createPlacementHandle, src/world/placementHandle.js) carries exactly the same fields.
  // Notes on individual fields, kept from where they were set one by one:
  // - crop is Trim's per-axis override; scale is a uniform factor builders can
  //   no longer set (Resize was removed from Build mode) but existing
  //   instances still carry a non-1 value and must keep rendering at it.
  // - isCommunitySign / isCommunityCalendar are per-instance flags (docs/API.md's
  //   "Community signs" / "Community calendar"), unlike flooring's per-template
  //   one; flooring has its own branch above and can't also be one.
  // - groupId (#2764) and bundleId (#3327) are carried through so a grouping or
  //   saved-bundle link already on the row survives being rebuilt into a mesh.
  // - label is not editable in Build mode yet (#1294), carried through so a
  //   value already on the row round-trips.
  Object.assign(object.userData, placementUserData(instance, template));
  // Applied to the whole returned object (box fallback or real model container
  // alike) so it scales everything uniformly, position included via Object3D's
  // own transform.
  object.scale.setScalar(object.userData.scale);
  // #1254: exposes the real rendered bounding-box size of whichever
  // instance's mesh this function last built — e2e-only, same "expose a
  // minimal hook purely for test verification" precedent as
  // window.__friendsMapPoints (#1229). Lets a test confirm meshCrop.js's
  // crop actually shrank the right axis (and left the others untouched)
  // or that rescaleModelFile's uniform rescale actually took effect on the
  // real file, rather than only checking a persisted number.
  const extentBox = new THREE.Box3().setFromObject(object);
  const extentSize = new THREE.Vector3();
  extentBox.getSize(extentSize);
  // #5495: only a real placed instance sets it; the product card's own turning view builds a mesh with no instance id, which must not
  // overwrite the last real one a test reads.
  if (object.userData.instanceId !== undefined) {
    window.__lastInstanceExtent = {
      instanceId: object.userData.instanceId, x: extentSize.x, y: extentSize.y, z: extentSize.z,
    };
  }
  // #6094: its hidden parts (the versions not shown, or all of them when a batch draws it) are left out of the
  // every-frame matrix pass until it moves or gains a part.
  return restHiddenParts(object);
}

// #3402 (part of #3398): the model of a template as drawable parts, for a batch
// of placements drawn by shared instanced meshes. One load for the whole batch.
// Returns { container, parts: [{ geometry, material, matrix }] } where matrix is
// each mesh's matrix inside the container (the placement's own transform is
// applied on top, per instance). `container` owns the cloned materials and must
// be disposed with the batch. Returns null when the model cannot be drawn this
// way (it failed to load, has no meshes, or is skinned/animated), and the
// caller falls back to ordinary per-item meshes.
export async function loadBatchSource(template) {
  let container;
  try {
    container = await withOneModelLoadRetry(async () => lightIfSkyLit(await loadModelInstance(template.modelUrl, { template }), template), template.templateId); // #5767
  } catch (err) {
    console.warn(`Failed to load model for batch "${template.templateId}" (${template.modelUrl}):`, err);
    return null;
  }
  container.updateMatrixWorld(true);
  const parts = [];
  let drawable = true;
  container.traverse((child) => {
    if (child.isSkinnedMesh) drawable = false;
    else if (child.isMesh) parts.push({ geometry: child.geometry, material: child.material, matrix: child.matrixWorld.clone() });
  });
  if (!drawable || parts.length === 0) {
    disposeObject(container);
    return null;
  }
  return { container, parts };
}

// #3478 (part of #3418, #3412): the model a distant landlet's copy of a product
// is drawn from. The far version if the product has one, else the mid version,
// else the full model (a product the builder declined to simplify is already
// tiny), standing in the same container the full model does so the placement
// transform applies unchanged. Same shape as loadBatchSource: { container,
// parts }, with `container` owning its cloned materials (geometry stays shared
// with the cache) and disposed by the caller. Null when there is nothing
// drawable (no model, failed to load, skinned).
export async function loadFarViewSource(template) {
  if (!template?.modelUrl) return null;
  const scenes = await loadTierScenes(template);
  const cached = scenes.far || scenes.mid;
  if (!cached) return loadBatchSource(template);
  const container = instantiateScene(cached, { template });
  container.updateMatrixWorld(true);
  const parts = [];
  let drawable = true;
  container.traverse((child) => {
    if (child.isSkinnedMesh) drawable = false;
    else if (child.isMesh) parts.push({ geometry: child.geometry, material: child.material, matrix: child.matrixWorld.clone() });
  });
  if (!drawable || parts.length === 0) {
    disposeObject(container);
    return null;
  }
  return { container, parts };
}

// #3403: the drawable parts of a product's mid and far versions, for the level-of-detail sets of a
// batch of identical placements (src/shop/batchTiers.js). Resolves to { mid, far }, each
// { container, parts } or null where the product has no such version (or it cannot be drawn
// instanced, e.g. skinned): that placement simply stays on the nearest version it has. The scenes
// are the cached ones loadTierScenes prepares once per product; each gets one clone here that
// owns the parts' materials for this batch, released with it.
export async function loadBatchTierSources(template) {
  const scenes = await loadTierScenes(template);
  const out = { mid: null, far: null };
  for (const name of ['mid', 'far']) {
    const cached = scenes[name];
    if (!cached) continue;
    const container = instantiateScene(cached, { template });
    container.updateMatrixWorld(true);
    const parts = [];
    let drawable = true;
    container.traverse((child) => {
      if (child.isSkinnedMesh) drawable = false;
      else if (child.isMesh) parts.push({ geometry: child.geometry, material: child.material, matrix: child.matrixWorld.clone() });
    });
    if (!drawable || parts.length === 0) {
      disposeObject(container);
      continue;
    }
    out[name] = { container, parts };
  }
  return out;
}

// #1359: material.dispose() releases the material's own WebGL program/
// uniform resources but never the THREE.Texture instances it references
// (map, normalMap, roughnessMap, ... — any PBR map a real uploaded GLTF/GLB
// can carry). Iterating the material's own properties and disposing
// whatever's a real Texture (duck-typed via isTexture, same idiom sprite
// cleanup elsewhere in this file already uses for .map specifically) covers
// every current and future map property without hardcoding each name.
export function disposeMaterialTextures(material) {
  for (const value of Object.values(material)) {
    // #5767: the sky a metal surface reflects is one texture shared by every such material; it outlives any one model.
    if (value?.isTexture && !value.userData?.sharedEnvironment) value.dispose();
  }
}

// A product's Object3D might be a single Mesh (the box fallback) or a
// Group wrapping a loaded model's own node hierarchy — traverse either way
// rather than assuming a flat single-mesh shape, since a real seller-
// uploaded model could have any number of parts/materials.
export function disposeObject(object) {
  object.traverse((child) => {
    // #1370: a THREE.Sprite (e.g. a billboard label) is neither isMesh nor
    // does it carry .geometry to dispose — only its SpriteMaterial (and the
    // CanvasTexture that material's own .map holds) needs cleanup, which
    // disposeMaterialTextures already covers generically.
    if (child.isSprite) {
      if (child.material) {
        disposeMaterialTextures(child.material);
        child.material.dispose();
      }
      return;
    }
    if (!child.isMesh) return;
    // #1560: a loaded-model clone's geometry/textures belong to the cached
    // source shared by every clone -- free only its own cloned materials.
    disposeOwnedMeshResources(child, disposeMaterialTextures);
  });
}

// #4484: how many products' models this page is holding (the full model files and the reduced versions), read by
// window.__shopMemoryNow (src/shop/mode.js). Read only.
if (typeof window !== 'undefined') window.__modelCacheSizes = () => ({ modelsCached: modelGltfCache.size, tierSetsCached: tierScenesCache.size });
