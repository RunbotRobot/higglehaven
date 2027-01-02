// Turns a loaded three.js model into its two cheaper versions (#3413, part of
// #3412 "Real models at every distance"):
//
//   mid: about a tenth of the triangles, materials kept, textures downsized.
//   far: tens to about two hundred triangles for the whole model, meshes
//        merged into one, colour baked into vertex colours, one material, no
//        textures. It keeps the item's silhouette and colour, which is what
//        reads from altitude.
//
// No DOM, no network, no module-level side effects: it runs in the seller's
// browser at upload, in the viewer's browser for a product whose tiers do
// not exist yet, and in node for the backfill. Anything that needs a canvas
// (reading a decoded image's pixels) is injectable and degrades to "leave
// the texture alone" when there is none.
//
// The work is chunkable (#3396): modelTierSteps is a generator that yields
// after every simplification pass, and buildModelTiers runs it inside a
// per-slice time budget, handing control back between slices. A single
// simplification pass is not interruptible, so the budget is "stop after the
// pass that crossed it".
//
// Rules shared with the upload optimiser, through geometrySimplify.js:
//   - a skinned mesh is never touched (#1552), so a model that contains one
//     is returned as itself for both tiers;
//   - one pass never removes more than the safe fraction of a mesh (#2744),
//     so reaching a small target takes several passes, each checked for a
//     degenerate result.
// The result is never empty and never a stand-in box: a model too small to
// simplify, or one this module declines to touch, returns its own geometry.
import {
  Box3,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  Float32BufferAttribute,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  DoubleSide,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
  CanvasTexture,
} from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { silhouetteFidelitySteps, isFaithful, FAR_HEAVIER_LIMITS, FIDELITY_SLICE_TRIANGLES } from './tierFidelity.js';
import { SKY_LIT_KEY, reflectsSky } from './skyLit.js';
import {
  boundaryEdgeCountSteps, countTriangles, isSkinnedGeometry, simplifyGeometryOnePassSteps,
  MAX_SINGLE_PASS_VERTEX_REMOVAL_FRACTION,
} from './geometrySimplify.js';

// ---- Tunables (one place, so the leaves that measure and tune them agree) ----

// Mid: roughly a tenth of the full model's triangles, kept inside a floor
// (below it a small model just keeps its own geometry) and a ceiling (a
// very dense model is still capped, since mid is for middle distance).
export const MID_TRIANGLE_FRACTION = 0.1;
export const MID_MIN_TRIANGLES = 48;
export const MID_MAX_TRIANGLES = 4000;
// No single part of a mid model is cut below this many triangles, so a
// multi-part model's small parts are not reduced to slivers.
export const MID_MIN_TRIANGLES_PER_MESH = 12;
// #4062: a mid version that does not still read as the model (src/tierFidelity.js: the silhouette from
// the six axes) is thrown away and a gentler one is tried: this fraction of the triangles, then the next.
// A model that fails every rung keeps its own geometry for mid. The target ceiling grows with each rung.
export const MID_FRACTION_LADDER = [MID_TRIANGLE_FRACTION, 0.25, 0.5];
export const MID_TEXTURE_MAX_SIZE = 256;
// #4302: when locking a mesh's open borders is what keeps its mid version far above its target (the brick: a
// shell of 2,507 open edges, which stuck at half its triangles), a second mid version is built in which the
// borders slide along themselves instead. No original border point may end up further from the border that
// replaces it than this fraction of the model's own diagonal (in the model's space, whatever the scale of
// the mesh or of the node it hangs from), smallest first. That version is an extra candidate: it is used
// only if it passes the same fidelity check as every mid version (src/tierFidelity.js); otherwise the locked
// version stands, exactly as before.
export const MID_SLIDE_BORDER_LADDER = [0.005, 0.01, 0.02];
// A locked result within this multiple of its target is good enough: no sliding is tried.
const MID_SLIDE_STUCK_FACTOR = 1.5;
// It is the borders that keep it there when the open edges left in the locked result are at least this
// fraction of its triangles.
const MID_SLIDE_BORDER_SHARE = 0.25;
// A mesh of more triangles than this is never retried (each retry is up to three more full passes).
export const MID_SLIDE_MAX_TRIANGLES = 30000;
// Directions the far fallback (the support hull) takes its extreme points in: the six axes, twelve
// edges and eight corners of a box, so the hull has at most 26 points and about fifty triangles.
const HULL_DIRECTIONS = (() => {
  const dirs = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) dirs.push(new Vector3(x, y, z).normalize());
  return dirs;
})();

// Far: a few dozen to about two hundred triangles for the whole model.
export const FAR_TRIANGLE_FRACTION = 0.01;
export const FAR_MIN_TRIANGLES = 24;
export const FAR_MAX_TRIANGLES = 200;
// #4111: the far budget a model that fails at FAR_MAX_TRIANGLES and as an outline may be tried at, as multiples of it
// (one step: nothing heavier than three times the usual far budget is ever a far version).
export const FAR_BUDGET_STEPS = [3];
// Fewest triangles one part keeps in the far model. When a model has more
// parts than the budget can give this to, the smallest parts (by bounding
// volume) are left out of the far model; the bounding-box fit below keeps
// the overall extent right.
export const FAR_MIN_TRIANGLES_PER_MESH = 4;
// The far model's bounding box must stay within this fraction of the full
// model's box diagonal on every side, so an item does not visibly shrink or
// grow when it changes tier. Past it, the far geometry is refitted exactly.
export const FAR_BBOX_TOLERANCE = 0.03;

// Simplification stops when a pass removes less than this fraction of what
// is left (it is stuck), or after this many passes.
const MAX_SIMPLIFY_PASSES = 12;
// #3528: how much of a mesh one pass may remove, tried in this order: the
// simplifier's own cap, then a gentler pass if that one tore the mesh.
const PASS_REMOVAL_FRACTIONS = [MAX_SINGLE_PASS_VERTEX_REMOVAL_FRACTION, 0.2];
// A pass may add this many hole edges before it counts as a tear (rounding in
// the weld, not a real hole).
const HOLE_TOLERANCE_EDGES = 2;
const MIN_PASS_PROGRESS = 0.98;
// A pass that leaves fewer triangles than this is treated as degenerate
// (#2744) and discarded in favour of the previous result.
const MIN_RESULT_TRIANGLES = 4;

// Colour baking: a mesh with at least this many vertices is sampled from its
// texture at each vertex; a sparser one would only catch a few texels, so it
// uses the texture's mean colour instead.
const TEXTURE_SAMPLE_MIN_VERTICES = 200;
const TEXTURE_MEAN_GRID = 16;
const FALLBACK_BASE_COLOR = 0xcccccc;

// Time slice for buildModelTiers: stop and hand control back after the
// simplification pass that crosses this.
export const DEFAULT_FRAME_BUDGET_MS = 8;

const DEGENERATE_EXTENT = 1e-9;

// ---- Small helpers ----

function collectMeshes(model) {
  const meshes = [];
  model.traverse((obj) => {
    if (obj.isMesh && obj.geometry && obj.geometry.attributes && obj.geometry.attributes.position) meshes.push(obj);
  });
  return meshes;
}

function isSkinnedMesh(mesh) {
  return !!mesh.isSkinnedMesh || isSkinnedGeometry(mesh.geometry);
}

function sharedModel(model) {
  return { object: model, sharesFullModel: true };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function positionsAreFinite(geometry) {
  const pos = geometry.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    if (!Number.isFinite(pos.getX(i)) || !Number.isFinite(pos.getY(i)) || !Number.isFinite(pos.getZ(i))) return false;
  }
  return true;
}

// Repeats simplification passes on one geometry until it is at the target,
// stuck, or out of passes. Yields many times within every pass (#3483) so a
// caller can enforce a frame budget. Never modifies or disposes the input; returns either the
// input itself or a geometry this function created.
export function* simplifyToTarget(geometry, targetTriangles, options = {}) {
  let current = geometry;
  // #3528: a pass that opens new holes in the mesh is not kept. A shopper saw a
  // toilet "all jagged with holes" from a distance: the full model is closed, its
  // mid version had more than half its edges on a hole, because each pass is
  // allowed to tear a little and twelve passes compound it. So after every pass
  // the number of edges on a hole is counted; a pass that adds any is tried
  // again removing less, and if that tears too the result stops there: a
  // heavier simpler version with no holes beats a lighter one with them.
  let currentBoundary = yield* boundaryEdgeCountSteps(current);
  for (let pass = 0; pass < MAX_SIMPLIFY_PASSES; pass++) {
    const before = countTriangles(current);
    if (before <= targetTriangles) break;
    let next = null;
    let nextBoundary = 0;
    for (const fraction of PASS_REMOVAL_FRACTIONS) {
      const candidate = yield* simplifyGeometryOnePassSteps(current, targetTriangles, fraction, options);
      yield;
      if (!candidate) break;
      const count = yield* boundaryEdgeCountSteps(candidate);
      if (count <= currentBoundary + HOLE_TOLERANCE_EDGES) {
        next = candidate;
        nextBoundary = count;
        break;
      }
      candidate.dispose();
    }
    if (!next) break;
    const after = countTriangles(next);
    if (after < MIN_RESULT_TRIANGLES || !positionsAreFinite(next) || after >= before * MIN_PASS_PROGRESS) {
      next.dispose();
      break;
    }
    if (current !== geometry) current.dispose();
    current = next;
    currentBoundary = nextBoundary;
  }
  return current;
}

// ---- Texture pixels (injectable, canvas-free by default where possible) ----

// Default reader for a decoded browser image (HTMLImageElement, ImageBitmap,
// canvas). Returns null where no canvas exists (node, workers without
// OffscreenCanvas) or the image cannot be read (cross-origin, closed).
function readImagePixelsWithCanvas(image) {
  const width = image.width;
  const height = image.height;
  if (!(width > 0) || !(height > 0)) return null;
  let canvas = null;
  if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(width, height);
  else if (typeof document !== 'undefined') {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  }
  if (!canvas) return null;
  try {
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const imageData = ctx.getImageData(0, 0, width, height);
    return { data: imageData.data, width, height };
  } catch {
    return null;
  }
}

// #5018: the same read in horizontal strips, yielding between them, so a 2048 x 2048 texture (about 16 MB of pixels) is
// not one 70 to 85 ms task on a phone-class CPU, which the frame budget above (#3483) cannot split. The picture is
// drawn and read a strip at a time (on one canvas a strip tall), about BOX_SLICE_SOURCE_PIXELS pixels each. `makeCanvas(width, height)` is injectable for
// tests and defaults to an OffscreenCanvas or a canvas element. A canvas that was made to be read from is software-backed,
// so the strips do not each wait on the GPU. Returns { data, width, height } or null, like readImagePixelsWithCanvas.
export function* readImagePixelsInSlices(image, makeCanvas = defaultMakeCanvas) {
  const width = image && image.width;
  const height = image && image.height;
  if (!(width > 0) || !(height > 0)) return null;
  const rows = Math.max(1, Math.min(height, Math.floor(BOX_SLICE_SOURCE_PIXELS / width)));
  // One strip tall, used again for every strip: a canvas as big as the picture is itself a 40 ms task to make at a phone's speed.
  const canvas = makeCanvas(width, rows);
  if (!canvas) return null;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const data = new Uint8ClampedArray(width * height * 4);
    yield; // zero-filling the 16 MB the strips are copied into is a task of its own
    for (let y = 0; y < height; y += rows) {
      const strip = Math.min(rows, height - y);
      ctx.clearRect(0, 0, width, rows);
      ctx.drawImage(image, 0, y, width, strip, 0, 0, width, strip);
      data.set(ctx.getImageData(0, 0, width, strip).data, y * width * 4);
      if (y + strip < height) yield;
    }
    return { data, width, height };
  } catch {
    return null;
  }
}

function defaultMakeCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return null;
}

// #3521: a canvas holding RGBA8 pixels, or null where no canvas exists. The
// glTF exporter merges a separate metalness map and roughness map by drawing
// both into a canvas (`drawImage`), which a DataTexture's raw pixel array cannot
// be, so a downsized texture has to carry something drawable where the browser
// can make one.
function canvasImageFromPixels(data, width, height) {
  let canvas = null;
  if (typeof document !== 'undefined') canvas = document.createElement('canvas');
  else if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(width, height);
  if (!canvas) return null;
  try {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
    return canvas;
  } catch {
    return null;
  }
}

// RGBA8 pixels of a texture, row 0 first, or null if unreadable. A
// DataTexture-style image ({data, width, height}) is read directly, with no
// canvas; anything else goes through readImagePixels.
export function readTexturePixels(texture, readImagePixels = readImagePixelsWithCanvas) {
  const image = texture && texture.image;
  if (!image) return null;
  const { width, height } = image;
  if (!(width > 0) || !(height > 0)) return null;
  if (image.data) {
    return image.data.length === width * height * 4 ? { data: image.data, width, height } : null;
  }
  return readImagePixels(image);
}

// Area-average (box filter) downsample of RGBA8 pixels to the given size.
//
// #3483: a generator that yields after about BOX_SLICE_SOURCE_PIXELS source
// pixels have been read, so one large texture is spread across frames instead of
// being a single task (a 4096 x 4096 texture is sixteen million pixels).
const BOX_SLICE_SOURCE_PIXELS = 1 << 18;
function* boxDownsample(pixels, newWidth, newHeight) {
  const { data, width, height } = pixels;
  const out = new Uint8Array(newWidth * newHeight * 4);
  let sincePause = 0;
  for (let y = 0; y < newHeight; y++) {
    const y0 = Math.floor((y * height) / newHeight);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / newHeight));
    for (let x = 0; x < newWidth; x++) {
      const x0 = Math.floor((x * width) / newWidth);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / newWidth));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * width + sx) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          a += data[i + 3];
          n++;
        }
      }
      const o = (y * newWidth + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = Math.round(a / n);
      sincePause += n;
    }
    if (sincePause >= BOX_SLICE_SOURCE_PIXELS) {
      sincePause = 0;
      yield;
    }
  }
  return out;
}

// A smaller copy of a texture, or the texture itself when it is already
// small enough or its pixels cannot be read.
function* downsizeTexture(texture, maxSize, getPixels, makeImage) {
  const pixels = getPixels(texture);
  yield; // #3483: reading a large image back is a task of its own
  if (!pixels) return texture;
  const longest = Math.max(pixels.width, pixels.height);
  if (longest <= maxSize) return texture;
  const scale = maxSize / longest;
  const newWidth = Math.max(1, Math.floor(pixels.width * scale));
  const newHeight = Math.max(1, Math.floor(pixels.height * scale));
  const data = yield* boxDownsample(pixels, newWidth, newHeight);
  // Drawable where a canvas exists (#3521), raw pixels otherwise (node, workers).
  const image = makeImage(data, newWidth, newHeight);
  const out = image ? new CanvasTexture(image) : new DataTexture(data, newWidth, newHeight, RGBAFormat, UnsignedByteType);
  out.name = texture.name;
  out.colorSpace = texture.colorSpace;
  out.wrapS = texture.wrapS;
  out.wrapT = texture.wrapT;
  out.flipY = texture.flipY;
  out.channel = texture.channel;
  out.offset.copy(texture.offset);
  out.repeat.copy(texture.repeat);
  out.center.copy(texture.center);
  out.rotation = texture.rotation;
  out.generateMipmaps = true;
  out.minFilter = LinearMipmapLinearFilter;
  out.magFilter = LinearFilter;
  out.needsUpdate = true;
  return out;
}

// A copy of the material with every over-sized texture replaced by a smaller
// one, or the material itself when nothing needed shrinking. Cached so
// meshes that share a material keep sharing it in the mid model.
function* downsizeMaterial(material, maxSize, getPixels, cache, makeImage) {
  if (!material) return material;
  if (cache.has(material)) return cache.get(material);
  let replaced = null;
  for (const key of Object.keys(material)) {
    const value = material[key];
    if (!value || !value.isTexture) continue;
    // #4813: one smaller copy per source texture. Two materials (or two slots) that share a texture used to get
    // a copy each, and the exporter then wrote the same picture into the model once per copy (a door's mid
    // version carried three of its textures three times, a third of its size). `cache` also holds materials;
    // a texture and a material are never the same object, so one map serves both.
    let smaller = cache.get(value);
    if (!smaller) {
      smaller = yield* downsizeTexture(value, maxSize, getPixels, makeImage);
      cache.set(value, smaller);
    }
    if (smaller !== value) {
      if (!replaced) replaced = material.clone();
      replaced[key] = smaller;
    }
  }
  const result = replaced || material;
  cache.set(material, result);
  return result;
}

// ---- Mid ----

// #4302: simplifies `geometry` again with its open borders free to slide along themselves, smallest tolerance
// first, stopping at the first that gets within MID_SLIDE_STUCK_FACTOR of the target; of all that were tried,
// the smallest result wins. `tolerances` are lengths in the geometry's own units.
function* slideBordersToTarget(geometry, targetTriangles, tolerances) {
  let best = geometry;
  for (const tolerance of tolerances) {
    const candidate = yield* simplifyToTarget(geometry, targetTriangles, { lockBorders: false, slideBorders: tolerance });
    if (countTriangles(candidate) < countTriangles(best)) {
      if (best !== geometry) best.dispose();
      best = candidate;
    } else if (candidate !== geometry) {
      candidate.dispose();
    }
    if (countTriangles(best) <= targetTriangles * MID_SLIDE_STUCK_FACTOR) break;
  }
  return best;
}

// #4302: the sliding tolerances for one mesh, as lengths in its geometry's own units: the fractions of the
// model's diagonal (in the model's space, so a small part of a big model and a scaled node get the same
// tolerance a person would see), divided by how much the mesh is scaled into that space.
function slideTolerancesFor(root, mesh, ladder) {
  root.updateWorldMatrix(false, true);
  const size = new Box3().setFromObject(root).getSize(new Vector3());
  const diagonal = size.length();
  const scale = Math.cbrt(Math.abs(mesh.matrixWorld.determinant()));
  if (!(diagonal > DEGENERATE_EXTENT) || !(scale > DEGENERATE_EXTENT)) return [];
  return ladder.map((fraction) => (fraction * diagonal) / scale);
}

// slideStuck: null for the ordinary (locked) version, which also reports in `stuck` the meshes whose borders
// are what keep them above their target; a Set of mesh indices for the sliding version, which re-does those
// meshes with sliding borders and leaves the rest exactly as the locked version made them.
function* buildMid(model, meshes, options, getPixels, rung = 0, slideStuck = null) {
  const makeImage = options.makeImage ?? canvasImageFromPixels;
  const total = meshes.reduce((sum, mesh) => sum + countTriangles(mesh.geometry), 0);
  const fraction = (options.midFractionLadder ?? MID_FRACTION_LADDER)[rung] ?? MID_TRIANGLE_FRACTION;
  const target = clamp(Math.round(total * fraction), MID_MIN_TRIANGLES, MID_MAX_TRIANGLES * (rung + 1));

  const clone = model.clone(true);
  const cloneMeshes = collectMeshes(clone);
  const maxTextureSize = options.midTextureMaxSize ?? MID_TEXTURE_MAX_SIZE;
  const materialCache = new Map();
  let changed = false;
  const stuck = new Set();

  for (let i = 0; i < cloneMeshes.length; i++) {
    const cloneMesh = cloneMeshes[i];
    const geometry = cloneMesh.geometry;
    const triangles = countTriangles(geometry);
    if (total > target) {
      const meshTarget = Math.max(MID_MIN_TRIANGLES_PER_MESH, Math.round((triangles * target) / total));
      if (triangles > meshTarget) {
        const lockBorders = options.lockBorders ?? true;
        let simplified;
        if (slideStuck && slideStuck.has(i)) {
          simplified = yield* slideBordersToTarget(geometry, meshTarget, slideTolerancesFor(clone, cloneMesh, options.slideBorderLadder ?? MID_SLIDE_BORDER_LADDER));
        } else {
          simplified = yield* simplifyToTarget(geometry, meshTarget, { lockBorders });
          // #4302: the borders are what keep it from the target: note it, for a sliding version to try.
          if (!slideStuck && options.slideBorders !== false && lockBorders && triangles <= MID_SLIDE_MAX_TRIANGLES
            && countTriangles(simplified) > meshTarget * MID_SLIDE_STUCK_FACTOR
            && (yield* boundaryEdgeCountSteps(simplified)) >= countTriangles(simplified) * MID_SLIDE_BORDER_SHARE) stuck.add(i);
        }
        if (simplified !== geometry) {
          cloneMesh.geometry = simplified;
          changed = true;
        }
      }
    }
    const materials = Array.isArray(cloneMesh.material) ? cloneMesh.material : [cloneMesh.material];
    const resized = [];
    for (const material of materials) resized.push(yield* downsizeMaterial(material, maxTextureSize, getPixels, materialCache, makeImage));
    if (resized.some((material, index) => material !== materials[index])) {
      cloneMesh.material = Array.isArray(cloneMesh.material) ? resized : resized[0];
      changed = true;
    }
  }

  // Nothing to shrink: the full model is the mid model. No copy to hold.
  if (!changed) return { ...sharedModel(model), stuck };
  return { object: clone, sharesFullModel: false, stuck };
}

// ---- Fidelity (#4062) ----

function triangleArea(p, at) {
  const ux = p[at + 3] - p[at], uy = p[at + 4] - p[at + 1], uz = p[at + 5] - p[at + 2];
  const vx = p[at + 6] - p[at], vy = p[at + 7] - p[at + 1], vz = p[at + 8] - p[at + 2];
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

// #4111: the mean colour a mesh shows when lit: material colour x mean vertex colour x mean texture
// colour, scaled and lit as the far bake does (shadingOf), linear RGB. The far version's own vertex colours
// already hold all of that and its material is plain white, so the same product reads right for both.
function litColorOf(mesh, getPixels) {
  const material = materialForMesh(mesh);
  const base = material && material.color ? material.color.clone() : new Color(FALLBACK_BASE_COLOR);
  const vertexColor = mesh.geometry.attributes.color;
  if (vertexColor && (!material || material.vertexColors)) {
    // Area-weighted, as the silhouette is: a mesh with many small triangles in one colour must not outweigh
    // a large flat one.
    const geometry = mesh.geometry;
    const position = geometry.attributes.position;
    const index = geometry.index;
    const count = index ? index.count : position.count;
    const pa = new Vector3(), pb = new Vector3(), pc = new Vector3();
    let total = 0, r = 0, g = 0, b = 0;
    for (let t = 0; t + 2 < count; t += 3) {
      const ia = index ? index.getX(t) : t, ib = index ? index.getX(t + 1) : t + 1, ic = index ? index.getX(t + 2) : t + 2;
      pa.fromBufferAttribute(position, ia); pb.fromBufferAttribute(position, ib); pc.fromBufferAttribute(position, ic);
      const area = pb.sub(pa).cross(pc.sub(pa)).length() * 0.5;
      total += area;
      r += area * (vertexColor.getX(ia) + vertexColor.getX(ib) + vertexColor.getX(ic)) / 3;
      g += area * (vertexColor.getY(ia) + vertexColor.getY(ib) + vertexColor.getY(ic)) / 3;
      b += area * (vertexColor.getZ(ia) + vertexColor.getZ(ib) + vertexColor.getZ(ic)) / 3;
    }
    if (total > 0) { base.r *= r / total; base.g *= g / total; base.b *= b / total; }
  }
  const map = material && material.map ? material.map : null;
  const pixels = map && getPixels ? getPixels(map) : null;
  // A texture whose pixels cannot be read gives no colour to compare, not a wrong one.
  if (map && !pixels) return null;
  if (pixels) {
    const mean = textureMeanOverSurface(mesh.geometry, map, pixels, metalShadeOf(material, getPixels, map));
    base.r *= mean.r; base.g *= mean.g; base.b *= mean.b;
  }
  const { diffuseScale, emissive } = shadingOf(material);
  return [base.r * diffuseScale + emissive.r, base.g * diffuseScale + emissive.g, base.b * diffuseScale + emissive.b];
}

// The triangles of `object`'s visible meshes in the object's own root space, as the flat batches
// src/tierFidelity.js compares. A mesh whose material is single-sided shows only its front faces.
export function fidelityBatches(object, getPixels = null) {
  const job = fidelityBatchesSteps(object, getPixels);
  let step = job.next();
  while (!step.done) step = job.next();
  return step.value;
}

// #6107: the same read as a generator, yielding every FIDELITY_SLICE_TRIANGLES triangles and after each mesh's colour:
// on an 11,000-triangle model it was one step of tens of milliseconds, twice for every version judged.
export function* fidelityBatchesSteps(object, getPixels = null) {
  object.updateWorldMatrix(true, true);
  const rootInverse = object.matrixWorld.clone().invert();
  const matrix = new Matrix4();
  const point = new Vector3();
  const batches = [];
  for (const mesh of collectMeshes(object)) {
    if (mesh.visible === false) continue;
    const geometry = mesh.geometry;
    const position = geometry.attributes.position;
    const index = geometry.index;
    const count = index ? index.count : position.count;
    matrix.multiplyMatrices(rootInverse, mesh.matrixWorld);
    const mirrored = matrix.determinant() < 0;
    const positions = new Float32Array(Math.floor(count / 3) * 9);
    let area = 0;
    let sincePause = 0;
    for (let t = 0; t + 2 < count; t += 3) {
      if (++sincePause >= FIDELITY_SLICE_TRIANGLES) { sincePause = 0; yield; }
      for (let k = 0; k < 3; k++) {
        // A mirrored transform flips the winding; undo it so "front" is what the viewer sees.
        const corner = mirrored && k > 0 ? 3 - k : k;
        const vertex = index ? index.getX(t + corner) : t + corner;
        point.fromBufferAttribute(position, vertex).applyMatrix4(matrix);
        const at = (t / 3) * 9 + k * 3;
        positions[at] = point.x;
        positions[at + 1] = point.y;
        positions[at + 2] = point.z;
      }
      area += triangleArea(positions, (t / 3) * 9);
    }
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    batches.push({
      positions,
      doubleSided: materials.some((material) => material && material.side === DoubleSide),
      area,
      color: litColorOf(mesh, getPixels), // #4111: what this mesh looks like lit, to check a version's colour
    });
    yield; // #6107: a mesh's colour reads its texture's pixels, a step of its own
  }
  return batches;
}

// #6107: a generator, so the check is cut into steps like the rest of the job. A caller's own check
// (options.tierCheck, the tests') may be plain and return a boolean, or a generator of its own.
function* tierIsFaithfulSteps(fullBatches, object, tier, getPixels = null) {
  const batches = yield* fidelityBatchesSteps(object, getPixels);
  return isFaithful(yield* silhouetteFidelitySteps(fullBatches, batches), tier);
}

// A far version made of the model's own outline: the convex hull of its extreme points in 26 directions
// (about fifty triangles), coloured from the model's own baked colours at those points. It covers
// everything the model covers from any side, which is the thing a far version must do; it is used only
// when the ordinary simplified far version failed the check, so a model that simplifies well never gets it.
function buildHullFar(parts) {
  const extremes = new Map();
  for (const direction of HULL_DIRECTIONS) {
    let best = null;
    let bestValue = -Infinity;
    const probe = new Vector3();
    for (const part of parts) {
      const position = part.geometry.attributes.position;
      for (let i = 0; i < position.count; i++) {
        probe.fromBufferAttribute(position, i);
        const value = probe.dot(direction);
        if (value > bestValue) {
          bestValue = value;
          best = { part, i };
        }
      }
    }
    if (best) extremes.set(`${parts.indexOf(best.part)}:${best.i}`, best);
  }
  const points = [];
  const colorOf = new Map();
  for (const { part, i } of extremes.values()) {
    const position = part.geometry.attributes.position;
    const color = part.geometry.attributes.color;
    const vertex = new Vector3().fromBufferAttribute(position, i);
    points.push(vertex);
    colorOf.set(vertex, color ? new Color(color.getX(i), color.getY(i), color.getZ(i)) : new Color(FALLBACK_BASE_COLOR));
  }
  if (points.length < 4) return null;
  let hull;
  try {
    hull = new ConvexHull().setFromPoints(points);
  } catch (_) {
    return null;
  }
  const positions = [];
  const colors = [];
  const nearestColor = (target) => {
    let best = null;
    let bestDistance = Infinity;
    for (const vertex of points) {
      const distance = vertex.distanceToSquared(target);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = vertex;
      }
    }
    return colorOf.get(best);
  };
  for (const face of hull.faces) {
    const corners = [];
    let edge = face.edge;
    do {
      corners.push(edge.head().point);
      edge = edge.next;
    } while (edge !== face.edge);
    for (let i = 1; i + 1 < corners.length; i++) {
      for (const corner of [corners[0], corners[i], corners[i + 1]]) {
        positions.push(corner.x, corner.y, corner.z);
        const color = nearestColor(corner);
        colors.push(color.r, color.g, color.b);
      }
    }
  }
  if (positions.length < 9) return null;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

// #4111: a model of unlit materials (KHR_materials_unlit loads as MeshBasicMaterial) is drawn without
// light, so its far version is too: a lit far version shaded a model that has no shading anywhere else.
// `surface` (#5767): { metalness, roughness, skyLit } when the far version carries its model's own surface (farSurfaceOf).
function farObject(geometry, unlit = false, map = null, surface = null) {
  const carried = unlit ? null : surface;
  const material = unlit
    ? new MeshBasicMaterial({ vertexColors: true, side: DoubleSide })
    : new MeshStandardMaterial({ vertexColors: true, roughness: carried ? carried.roughness : 1, metalness: carried ? carried.metalness : 0, side: DoubleSide });
  if (map) material.map = map; // #5747: the six sides' detail, as a ratio to the vertex colours
  if (carried && carried.skyLit) material.userData[SKY_LIT_KEY] = true; // the world gives this version the sky as it gives the full model
  const mesh = new Mesh(geometry, material);
  mesh.name = 'far';
  const group = new Group();
  group.name = 'farTier';
  group.add(mesh);
  return { object: group, sharesFullModel: false, ...(carried ? { surface: carried } : {}) };
}

// ---- Far ----

function materialForMesh(mesh) {
  const material = mesh.material;
  if (!Array.isArray(material)) return material;
  // A multi-material mesh (FBX imports): use the material that covers the
  // most triangles. glTF models arrive as one material per mesh.
  const geometry = mesh.geometry;
  if (!geometry.groups || geometry.groups.length === 0) return material[0];
  let best = geometry.groups[0];
  for (const group of geometry.groups) if (group.count > best.count) best = group;
  return material[best.materialIndex] || material[0];
}

function toLinear(texture, r, g, b, target) {
  if (texture.colorSpace === SRGBColorSpace) return target.setRGB(r / 255, g / 255, b / 255, SRGBColorSpace);
  return target.setRGB(r / 255, g / 255, b / 255);
}

function meanTextureColor(texture, pixels) {
  const sum = new Color(0, 0, 0);
  const tmp = new Color();
  const { data, width, height } = pixels;
  for (let gy = 0; gy < TEXTURE_MEAN_GRID; gy++) {
    const y = Math.min(height - 1, Math.floor(((gy + 0.5) * height) / TEXTURE_MEAN_GRID));
    for (let gx = 0; gx < TEXTURE_MEAN_GRID; gx++) {
      const x = Math.min(width - 1, Math.floor(((gx + 0.5) * width) / TEXTURE_MEAN_GRID));
      const i = (y * width + x) * 4;
      toLinear(texture, data[i], data[i + 1], data[i + 2], tmp);
      sum.r += tmp.r;
      sum.g += tmp.g;
      sum.b += tmp.b;
    }
  }
  const n = TEXTURE_MEAN_GRID * TEXTURE_MEAN_GRID;
  return sum.setRGB(sum.r / n, sum.g / n, sum.b / n);
}

// #4111 (the owner's recording of the brick wall): the mean colour of the texture over the part of it the
// SURFACE shows, weighted by each triangle's own area, so a texture atlas or a large flat face counts as much
// as it covers and no more. This is what a far version of a textured mesh is coloured with. Sampled at four
// points of each triangle (its middle and three points near its corners), with every Nth triangle taken when
// a mesh has more than TEXTURE_AREA_MEAN_MAX_TRIANGLES. A mesh with no UVs falls back to the whole-texture mean.
const TEXTURE_AREA_MEAN_MAX_TRIANGLES = 20000;
const TEXTURE_AREA_SAMPLE_POINTS = [[1 / 3, 1 / 3], [0.8, 0.1], [0.1, 0.8], [0.1, 0.1]];
export function textureMeanOverSurface(geometry, texture, pixels, shade = null) {
  const uv = geometry.attributes.uv;
  const position = geometry.attributes.position;
  if (!uv || !position) return meanTextureColor(texture, pixels);
  const index = geometry.index;
  const count = index ? index.count : position.count;
  const triangles = Math.floor(count / 3);
  const stride = Math.max(1, Math.ceil(triangles / TEXTURE_AREA_MEAN_MAX_TRIANGLES));
  const pa = new Vector3(), pb = new Vector3(), pc = new Vector3();
  const tmp = new Color();
  let total = 0, r = 0, g = 0, b = 0;
  for (let t = 0; t < triangles; t += stride) {
    const ia = index ? index.getX(t * 3) : t * 3, ib = index ? index.getX(t * 3 + 1) : t * 3 + 1, ic = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    pa.fromBufferAttribute(position, ia); pb.fromBufferAttribute(position, ib); pc.fromBufferAttribute(position, ic);
    const area = pb.sub(pa).cross(pc.sub(pa)).length() * 0.5;
    if (!(area > 0)) continue;
    let tr = 0, tg = 0, tb = 0;
    for (const [wb, wc] of TEXTURE_AREA_SAMPLE_POINTS) {
      const wa = 1 - wb - wc;
      const u = wa * uv.getX(ia) + wb * uv.getX(ib) + wc * uv.getX(ic);
      const v = wa * uv.getY(ia) + wb * uv.getY(ib) + wc * uv.getY(ic);
      sampleTexture(texture, pixels, u, v, tmp);
      const k = metalDarkening(shade, u, v);
      tr += tmp.r * k; tg += tmp.g * k; tb += tmp.b * k;
    }
    const n = TEXTURE_AREA_SAMPLE_POINTS.length;
    total += area;
    r += area * tr / n; g += area * tg / n; b += area * tb / n;
  }
  if (!(total > 0)) return meanTextureColor(texture, pixels);
  return new Color(r / total, g / total, b / total);
}

function wrapCoordinate(value, wrap) {
  if (wrap === ClampToEdgeWrapping) return clamp(value, 0, 1);
  return value - Math.floor(value);
}

function sampleTexture(texture, pixels, u, v, target) {
  const { data, width, height } = pixels;
  const wu = wrapCoordinate(u, texture.wrapS);
  const wv = wrapCoordinate(texture.flipY ? 1 - v : v, texture.wrapT);
  const x = Math.min(width - 1, Math.floor(wu * width));
  const y = Math.min(height - 1, Math.floor(wv * height));
  const i = (y * width + x) * 4;
  return toLinear(texture, data[i], data[i + 1], data[i + 2], target);
}

// #4111: a metalness map says WHERE a model is metal. The far material is not metal, so a metal region it draws from
// its base colour comes out much lighter than the full model, which (no environment light here) draws metal from the
// sun and sky only: the owner's "Toilet - Very Dirty" is metallic 1 with a metal/roughness texture, dark and grimy in
// full and pale beige in its far version (colour shift 0.39). The map is read at the same texture coordinates as the
// base colour map (three reads metalness from the blue channel, times the factor), and the colour sampled there is
// darkened as a scalar metalness is (FAR_METAL_DARKENING). null when there is no readable metalness map beside a
// base colour map that uses the same UV set: a scalar alone is handled by shadingOf as before.
function metalShadeOf(material, getPixels, albedoMap) {
  const metalMap = material && material.metalnessMap;
  if (!metalMap || !getPixels || !albedoMap) return null;
  if ((metalMap.channel || 0) !== (albedoMap.channel || 0)) return null;
  const pixels = getPixels(metalMap);
  if (!pixels) return null;
  const factor = typeof material.metalness === 'number' ? clamp(material.metalness, 0, 1) : 1;
  return { map: metalMap, pixels, factor };
}
const METAL_SAMPLE = new Color();
function metalDarkening(shade, u, v) {
  if (!shade) return 1;
  sampleTexture(shade.map, shade.pixels, u, v, METAL_SAMPLE);
  return 1 - FAR_METAL_DARKENING * clamp(shade.factor * METAL_SAMPLE.b, 0, 1);
}

// #5767: a far version carries its model's own surface, not a colour darkened to imitate it.
//
// Until now a metal model's far version was a plain, rough, non-metal surface in a colour darkened by FAR_METAL_DARKENING, to
// look like a metal that has nothing to reflect. That is a guess at one lighting: under the Shop's sun and ambient light, stood
// up as placed, the far versions of the built-in models that are metal throughout (bench, bookshelf, fence, mailbox, rug) were
// 0.18 to 0.24 off their full models in mean colour at 30 px, and once the world gives metal its sky (#5767) no multiple of a
// colour follows a reflection that does not depend on the sun. So the far version keeps the true base colour and takes the
// model's mean metalness and roughness, and three.js lights it by the same rule as the full model: with the sun, with ambient
// light, and with the sky wherever the world lights the full model (its material is marked, src/skyLit.js). The figures are
// in the pull request that made the change and on #5767.
//
// Roughness is never below FAR_SURFACE_MIN_ROUGHNESS: a flat far face as glossy as a curved one flashes whole when the sun's
// glint crosses it, where the full model shows a small moving highlight. `farSurface: false` in the options, or false here,
// makes far versions as they were. Stored versions change only when they are regenerated, which is the owner's yes.
export const FAR_SURFACE_DEFAULT = true;
export const FAR_SURFACE_MIN_ROUGHNESS = 0.5;

// The mean metalness and roughness of what a model shows, by area: a scalar as it is, a map read over the surface it covers
// (three.js reads metalness from the blue channel and roughness from the green, times the factor).
function meanSurfaceOf(visible, getPixels) {
  let total = 0, metal = 0, rough = 0;
  const pa = new Vector3(), pb = new Vector3(), pc = new Vector3();
  for (const mesh of visible) {
    const material = materialForMesh(mesh);
    if (!material || !material.isMeshStandardMaterial) continue;
    const geometry = mesh.geometry;
    const position = geometry.attributes.position;
    if (!position) continue;
    const index = geometry.index;
    const count = index ? index.count : position.count;
    let area = 0;
    const stride = Math.max(1, Math.ceil(count / 3 / TEXTURE_AREA_MEAN_MAX_TRIANGLES)) * 3;
    for (let t = 0; t + 2 < count; t += stride) {
      const ia = index ? index.getX(t) : t, ib = index ? index.getX(t + 1) : t + 1, ic = index ? index.getX(t + 2) : t + 2;
      pa.fromBufferAttribute(position, ia); pb.fromBufferAttribute(position, ib); pc.fromBufferAttribute(position, ic);
      area += pb.sub(pa).cross(pc.sub(pa)).length() * 0.5;
    }
    area *= mesh.matrixWorld.getMaxScaleOnAxis() ** 2;
    const factor = typeof material.metalness === 'number' ? clamp(material.metalness, 0, 1) : 0;
    let share = factor;
    const metalMap = material.metalnessMap;
    const pixels = metalMap && getPixels ? getPixels(metalMap) : null;
    if (metalMap && pixels) share = factor * clamp(textureMeanOverSurface(geometry, metalMap, pixels).b, 0, 1);
    const roughFactor = typeof material.roughness === 'number' ? clamp(material.roughness, 0, 1) : 1;
    let roughShare = roughFactor;
    const roughMap = material.roughnessMap;
    const roughPixels = roughMap && getPixels ? getPixels(roughMap) : null;
    if (roughMap && roughPixels) roughShare = roughFactor * clamp(textureMeanOverSurface(geometry, roughMap, roughPixels).g, 0, 1);
    total += area;
    metal += area * share;
    rough += area * roughShare;
  }
  return total > 0 ? { metalness: metal / total, roughness: rough / total } : { metalness: 0, roughness: 1 };
}

// The surface a far version carries, or null when the model has no metal at all (its far version stays as it always was).
function farSurfaceOf(visible, getPixels) {
  const materials = visible.map((mesh) => materialForMesh(mesh)).filter((material) => material && material.isMeshStandardMaterial);
  if (!materials.some((material) => typeof material.metalness === 'number' && material.metalness > 0)) return null;
  // A metalness map that marks nothing as metal still makes its material one the world lights, so the far version is
  // carried and marked all the same, with a metalness of 0.
  const mean = meanSurfaceOf(visible, getPixels);
  return {
    metalness: clamp(mean.metalness, 0, 1),
    roughness: clamp(Math.max(mean.roughness, FAR_SURFACE_MIN_ROUGHNESS), 0, 1),
    skyLit: materials.some((material) => reflectsSky(material)),
  };
}

// #4111: the far colour is what the full model looks like lit, not its raw base colour. This world has
// no environment light, so a metal surface is drawn from its sun and sky light only, much darker than
// its base colour, while the far material (metalness 0) drew that same base colour at full strength: a
// metal fixture turned white at mid distance. A metal keeps a floor of its colour for the highlights a
// flat far surface cannot show. A metalness map is read where there is a base colour map beside it (metalShadeOf);
// without one, a scalar of 1 beside a map says nothing about where the metal is. Emission is added, since the far material is not emissive.
const FAR_METAL_DARKENING = 0.65;
const FAR_CREASE_ANGLE = (75 * Math.PI) / 180; // a coarse far mesh turns 50 to 70 degrees between faces on a curve; a box edge (90) stays sharp
function shadingOf(material, keepMetal = false) {
  const metalness = !keepMetal && material && !material.metalnessMap && typeof material.metalness === 'number' ? clamp(material.metalness, 0, 1) : 0;
  const emissive = material && material.emissive && !material.emissiveMap
    ? material.emissive.clone().multiplyScalar(material.emissiveIntensity ?? 1)
    : new Color(0, 0, 0);
  return { diffuseScale: 1 - FAR_METAL_DARKENING * metalness, emissive };
}

// A copy of the geometry carrying only position (and index) plus a baked
// linear-colour attribute: material colour x texture x existing vertex colour.
function bakeColoredGeometry(mesh, getPixels, { flat = false, keepMetal = false } = {}) {
  const source = mesh.geometry;
  const position = source.attributes.position;
  const count = position.count;
  const material = materialForMesh(mesh);

  const base = material && material.color ? material.color.clone() : new Color(FALLBACK_BASE_COLOR);
  // #4111: a colour attribute is drawn only when the material asks for it; baking it in regardless made
  // far versions a different colour from the model they stand for.
  const vertexColor = !material || material.vertexColors ? source.attributes.color : null;
  const uv = source.attributes.uv;
  const map = material && material.map ? material.map : null;
  const pixels = map ? getPixels(map) : null;
  // #4111: a far version keeps about twenty vertices, and the GPU blends between them: a colour taken at each
  // vertex's own texel is whatever few texels sat under those corners (the brick's pale rim), and the blend
  // between a light and a dark corner is a gradient the model does not have. When the version is a heavy
  // reduction (`flat`), each mesh takes the mean of its texture over the surface it shows instead.
  const sampled = !flat && !!(pixels && uv && count >= TEXTURE_SAMPLE_MIN_VERTICES);
  const metalShade = pixels && !keepMetal ? metalShadeOf(material, getPixels, map) : null;
  const mean = pixels && !sampled ? (flat ? textureMeanOverSurface(source, map, pixels, metalShade) : meanTextureColor(map, pixels)) : null;
  const { diffuseScale, emissive } = shadingOf(material, keepMetal);

  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const tmp = new Color();
  for (let i = 0; i < count; i++) {
    positions[i * 3] = position.getX(i);
    positions[i * 3 + 1] = position.getY(i);
    positions[i * 3 + 2] = position.getZ(i);
    let r = base.r;
    let g = base.g;
    let b = base.b;
    if (vertexColor) {
      r *= vertexColor.getX(i);
      g *= vertexColor.getY(i);
      b *= vertexColor.getZ(i);
    }
    if (sampled) {
      sampleTexture(map, pixels, uv.getX(i), uv.getY(i), tmp);
      const k = metalDarkening(metalShade, uv.getX(i), uv.getY(i));
      r *= tmp.r * k;
      g *= tmp.g * k;
      b *= tmp.b * k;
    } else if (mean) {
      r *= mean.r;
      g *= mean.g;
      b *= mean.b;
    }
    colors[i * 3] = r * diffuseScale + emissive.r;
    colors[i * 3 + 1] = g * diffuseScale + emissive.g;
    colors[i * 3 + 2] = b * diffuseScale + emissive.b;
  }

  const baked = new BufferGeometry();
  baked.setAttribute('position', new Float32BufferAttribute(positions, 3));
  baked.setAttribute('color', new Float32BufferAttribute(colors, 3));
  if (source.index) {
    const indexArray = source.index.array;
    baked.setIndex(Array.from(indexArray));
  }
  return baked;
}

// The simplifier may carry extra attributes through; mergeGeometries needs
// every part to have exactly the same set, so keep only what the far model uses.
function positionAndColorOnly(geometry) {
  for (const name of Object.keys(geometry.attributes)) {
    if (name !== 'position' && name !== 'color') geometry.deleteAttribute(name);
  }
  return geometry;
}

function boxVolume(box) {
  const size = box.getSize(new Vector3());
  return size.x * size.y * size.z;
}

// Maps the far geometry's bounding box onto the full model's, axis by axis,
// but only when it has drifted past FAR_BBOX_TOLERANCE of the diagonal.
function fitBoundingBox(geometry, targetBox) {
  geometry.computeBoundingBox();
  const farBox = geometry.boundingBox;
  const diagonal = targetBox.getSize(new Vector3()).length();
  if (!(diagonal > DEGENERATE_EXTENT)) return;
  const tolerance = diagonal * FAR_BBOX_TOLERANCE;
  const drifted =
    Math.abs(farBox.min.x - targetBox.min.x) > tolerance || Math.abs(farBox.max.x - targetBox.max.x) > tolerance
    || Math.abs(farBox.min.y - targetBox.min.y) > tolerance || Math.abs(farBox.max.y - targetBox.max.y) > tolerance
    || Math.abs(farBox.min.z - targetBox.min.z) > tolerance || Math.abs(farBox.max.z - targetBox.max.z) > tolerance;
  if (!drifted) return;

  const farSize = farBox.getSize(new Vector3());
  const targetSize = targetBox.getSize(new Vector3());
  const scale = new Vector3(1, 1, 1);
  for (const axis of ['x', 'y', 'z']) {
    // A flat axis (a plane) has nothing to scale; it is only translated.
    if (farSize[axis] > DEGENERATE_EXTENT && targetSize[axis] > DEGENERATE_EXTENT) scale[axis] = targetSize[axis] / farSize[axis];
  }
  const matrix = new Matrix4()
    .makeTranslation(targetBox.min.x, targetBox.min.y, targetBox.min.z)
    .multiply(new Matrix4().makeScale(scale.x, scale.y, scale.z))
    .multiply(new Matrix4().makeTranslation(-farBox.min.x, -farBox.min.y, -farBox.min.z));
  geometry.applyMatrix4(matrix);
}

// #4302 (#4111): a far version of a textured model took ONE colour for the whole mesh, the mean over its surface, so
// a model whose faces differ read wrong from the side a person actually looks from: the live "Brick - Orange" has a
// pale rim (top, bottom, ends) and dark front and back faces, its mean came out terracotta, and its far version drew
// as a flat peach block against a dark brown brick (colour shift 0.27 from the front, 0.43 from the end). A person on
// the ground sees the large dark faces. So the model's mean colour is also taken per facing: for each of six axis
// directions, the area-weighted mean colour of the surface that faces that way (soft, so a curve blends instead of
// stepping), and each triangle of the far version is coloured by its own normal's blend of them, as a ratio to the
// overall mean so that a mesh's own hue and any other mesh's colour are kept. A model with no texture to read has one
// colour per face already and is left as it is.
const FACING_AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const FACING_MAX_TRIANGLES = 20000;
const FACING_MIN_MEAN = 1e-4;

function facingWeights(nx, ny, nz, out) {
  let sum = 0;
  for (let k = 0; k < 6; k++) {
    const d = nx * FACING_AXES[k][0] + ny * FACING_AXES[k][1] + nz * FACING_AXES[k][2];
    const w = d > 0 ? d * d : 0;
    out[k] = w;
    sum += w;
  }
  if (!(sum > 0)) { out.fill(0); return false; }
  for (let k = 0; k < 6; k++) out[k] /= sum;
  return true;
}

// -> { bins: [[r,g,b] | null] x 6, overall: [r,g,b] } in the same units the textures are sampled in (linear), or
// null when no visible mesh has a texture to read.
// #6107: a generator, yielding every FACING_SLICE_TRIANGLES sampled triangles (up to FACING_MAX_TRIANGLES of them, each
// sampling a texture): on an 11,000-triangle model it was one step of about 17 ms.
const FACING_SLICE_TRIANGLES = 2500;
function* facingColorTable(visible, getPixels, rootInverse, keepMetal = false) {
  let textured = false;
  const binSum = Array.from({ length: 6 }, () => [0, 0, 0]);
  const binArea = new Array(6).fill(0);
  const overall = [0, 0, 0];
  let overallArea = 0;
  const w = new Array(6).fill(0);
  const pa = new Vector3(), pb = new Vector3(), pc = new Vector3(), n = new Vector3();
  const tmp = new Color();
  for (const mesh of visible) {
    const material = materialForMesh(mesh);
    const map = material && material.map ? material.map : null;
    const pixels = map && getPixels ? getPixels(map) : null;
    const geometry = mesh.geometry;
    const position = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    if (!position) continue;
    const base = material && material.color ? material.color : new Color(FALLBACK_BASE_COLOR);
    const vertexColor = !material || material.vertexColors ? geometry.attributes.color : null;
    const useTexture = !!(pixels && uv);
    if (useTexture) textured = true;
    const metalShade = useTexture && !keepMetal ? metalShadeOf(material, getPixels, map) : null;
    const matrix = new Matrix4().multiplyMatrices(rootInverse, mesh.matrixWorld);
    const index = geometry.index;
    const count = index ? index.count : position.count;
    const triangles = Math.floor(count / 3);
    const stride = Math.max(1, Math.ceil(triangles / FACING_MAX_TRIANGLES));
    let sincePause = 0;
    for (let t = 0; t < triangles; t += stride) {
      if (++sincePause >= FACING_SLICE_TRIANGLES) { sincePause = 0; yield; }
      const ia = index ? index.getX(t * 3) : t * 3, ib = index ? index.getX(t * 3 + 1) : t * 3 + 1, ic = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      pa.fromBufferAttribute(position, ia).applyMatrix4(matrix);
      pb.fromBufferAttribute(position, ib).applyMatrix4(matrix);
      pc.fromBufferAttribute(position, ic).applyMatrix4(matrix);
      n.subVectors(pb, pa).cross(pc.sub(pa));
      const twice = n.length();
      if (!(twice > 0)) continue;
      const area = twice * 0.5;
      n.divideScalar(twice);
      let r = base.r, g = base.g, b = base.b;
      if (vertexColor) {
        r *= (vertexColor.getX(ia) + vertexColor.getX(ib) + vertexColor.getX(ic)) / 3;
        g *= (vertexColor.getY(ia) + vertexColor.getY(ib) + vertexColor.getY(ic)) / 3;
        b *= (vertexColor.getZ(ia) + vertexColor.getZ(ib) + vertexColor.getZ(ic)) / 3;
      }
      if (useTexture) {
        let tr = 0, tg = 0, tb = 0;
        for (const [wb, wc] of TEXTURE_AREA_SAMPLE_POINTS) {
          const wa = 1 - wb - wc;
          const u = wa * uv.getX(ia) + wb * uv.getX(ib) + wc * uv.getX(ic);
          const v = wa * uv.getY(ia) + wb * uv.getY(ib) + wc * uv.getY(ic);
          sampleTexture(map, pixels, u, v, tmp);
          const k = metalDarkening(metalShade, u, v);
          tr += tmp.r * k; tg += tmp.g * k; tb += tmp.b * k;
        }
        const samples = TEXTURE_AREA_SAMPLE_POINTS.length;
        r *= tr / samples; g *= tg / samples; b *= tb / samples;
      }
      overall[0] += area * r; overall[1] += area * g; overall[2] += area * b;
      overallArea += area;
      if (!facingWeights(n.x, n.y, n.z, w)) continue;
      for (let k = 0; k < 6; k++) {
        if (!(w[k] > 0)) continue;
        binSum[k][0] += area * w[k] * r; binSum[k][1] += area * w[k] * g; binSum[k][2] += area * w[k] * b;
        binArea[k] += area * w[k];
      }
    }
  }
  if (!textured || !(overallArea > 0)) return null;
  const mean = overall.map((v) => v / overallArea);
  // A direction that hardly any surface faces has nothing of its own to say: it takes the overall mean.
  const bins = binSum.map((sum, k) => (binArea[k] > overallArea * 0.02 ? sum.map((v) => v / binArea[k]) : null));
  return { bins, overall: mean };
}

// Multiplies each triangle's vertex colours by (the blend of the facing means for its normal) / (the overall mean).
// `geometry` is non-indexed (every triangle owns its three vertices) and in the space the table was taken in.
function recolourByFacing(geometry, table) {
  const position = geometry.attributes.position;
  const color = geometry.attributes.color;
  if (!position || !color || geometry.index) return;
  const w = new Array(6).fill(0);
  const pa = new Vector3(), pb = new Vector3(), pc = new Vector3(), n = new Vector3();
  const { bins, overall } = table;
  for (let t = 0; t + 2 < position.count; t += 3) {
    pa.fromBufferAttribute(position, t); pb.fromBufferAttribute(position, t + 1); pc.fromBufferAttribute(position, t + 2);
    n.subVectors(pb, pa).cross(pc.sub(pa));
    const twice = n.length();
    if (!(twice > 0) || !facingWeights(n.x / twice, n.y / twice, n.z / twice, w)) continue;
    const blend = [0, 0, 0];
    for (let k = 0; k < 6; k++) {
      if (!(w[k] > 0)) continue;
      const source = bins[k] || overall;
      blend[0] += w[k] * source[0]; blend[1] += w[k] * source[1]; blend[2] += w[k] * source[2];
    }
    for (let c = 0; c < 3; c++) {
      if (!(overall[c] > FACING_MIN_MEAN)) continue;
      const ratio = blend[c] / overall[c];
      for (let v = 0; v < 3; v++) {
        const attribute = c === 0 ? 'setX' : (c === 1 ? 'setY' : 'setZ');
        const read = c === 0 ? 'getX' : (c === 1 ? 'getY' : 'getZ');
        color[attribute](t + v, color[read](t + v) * ratio);
      }
    }
  }
  color.needsUpdate = true;
}

// #5747: a far version of a heavy model is one colour per side, which is right when it is a few pixels tall and
// plainly flat when a budget puts it closer (the brick: its box in its average colour, none of the speckle; 0.14
// colour shift and 0.17 pixel difference against the real model at any size). The simplifier cannot make a lighter
// textured brick (1,458 triangles is its floor), so the look is carried another way: a small picture of each of the
// model's six sides, taken from the full model as that side shows it (the nearest surface along the axis, with its
// texture), laid on the far version's own shape. The vertices of a side hold that side's brightest colour and the
// picture holds each texel as a share of it (so every number stays between 0 and 1, as a model file expects), and
// the two multiply back to the texel's colour. From far off, where the picture averages out, a side is its own mean
// colour, as it always was; close up the detail is there. Something that draws the far version without its picture
// shows the side's brightest colour, not a wrong one.
// On for every version made from now on (an upload, or a viewer building the versions of a product that has none
// stored); `farDetail: false` in the options, or false here, makes far versions as they were. Stored versions are not
// touched: they change only when they are regenerated, which is the owner's yes.
export const FAR_DETAIL_DEFAULT = true;
export const FAR_DETAIL_CELL = 24; // texels a side, per facing: 72 x 48 for the whole picture
// The picture's name, which a model file carries: its texels are shares of a colour, six sides to a picture, so it is
// never re-encoded lossily when a stored far version is written again (src/modelOptimizer.js keeps it as it is).
export const FAR_DETAIL_TEXTURE_NAME = 'hh-far-sides';
const FAR_DETAIL_MIN_COVER = 0.2; // a side that the model covers less than this of gets no picture of its own
const FAR_DETAIL_SLICE_TRIANGLES = 4000; // yield after this many, so a big model is spread across frames (#3396)

// The six pictures: for each facing, FAR_DETAIL_CELL squared linear RGB texels (NaN where nothing was hit) and the
// mean of the texels that were. null when no visible mesh has a texture to read (a model of plain colours already
// has one colour per face and gains nothing).
function* facingDetailImages(visible, getPixels, rootInverse, box, keepMetal = false) {
  const N = FAR_DETAIL_CELL;
  const size = [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
  const min = [box.min.x, box.min.y, box.min.z];
  if (size.some((v) => !(v > DEGENERATE_EXTENT))) return null;
  const cells = FACING_AXES.map(() => ({ rgb: new Float32Array(N * N * 3).fill(NaN), depth: new Float32Array(N * N).fill(-Infinity) }));
  let textured = false;
  const pa = new Vector3(), pb = new Vector3(), pc = new Vector3(), n = new Vector3();
  const tmp = new Color();
  let sincePause = 0;
  for (const mesh of visible) {
    const material = materialForMesh(mesh);
    const map = material && material.map ? material.map : null;
    const pixels = map && getPixels ? getPixels(map) : null;
    const geometry = mesh.geometry;
    const position = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    if (!position) continue;
    const base = material && material.color ? material.color : new Color(FALLBACK_BASE_COLOR);
    const vertexColor = !material || material.vertexColors ? geometry.attributes.color : null;
    const useTexture = !!(pixels && uv);
    if (useTexture) textured = true;
    const metalShade = useTexture && !keepMetal ? metalShadeOf(material, getPixels, map) : null;
    const bothSides = !!(material && material.side === DoubleSide);
    const matrix = new Matrix4().multiplyMatrices(rootInverse, mesh.matrixWorld);
    const index = geometry.index;
    const count = index ? index.count : position.count;
    for (let t = 0; t + 2 < count; t += 3) {
      const ia = index ? index.getX(t) : t, ib = index ? index.getX(t + 1) : t + 1, ic = index ? index.getX(t + 2) : t + 2;
      pa.fromBufferAttribute(position, ia).applyMatrix4(matrix);
      pb.fromBufferAttribute(position, ib).applyMatrix4(matrix);
      pc.fromBufferAttribute(position, ic).applyMatrix4(matrix);
      n.subVectors(pb, pa).cross(new Vector3().subVectors(pc, pa));
      if (!(n.lengthSq() > 0)) continue;
      const P = [[pa.x, pa.y, pa.z], [pb.x, pb.y, pb.z], [pc.x, pc.y, pc.z]];
      const normal = [n.x, n.y, n.z];
      let cr = base.r, cg = base.g, cb = base.b;
      if (vertexColor) {
        cr *= (vertexColor.getX(ia) + vertexColor.getX(ib) + vertexColor.getX(ic)) / 3;
        cg *= (vertexColor.getY(ia) + vertexColor.getY(ib) + vertexColor.getY(ic)) / 3;
        cb *= (vertexColor.getZ(ia) + vertexColor.getZ(ib) + vertexColor.getZ(ic)) / 3;
      }
      for (let k = 0; k < 6; k++) {
        const axis = k >> 1;
        const sign = k % 2 === 0 ? 1 : -1;
        const facing = normal[axis] * sign;
        if (!(facing > 0) && !(bothSides && facing < 0)) continue; // turned away from this side, or edge on
        const ua = (axis + 1) % 3, va = (axis + 2) % 3;
        // In texel units: texel i sits at min + i / (N - 1) of the way across.
        const x = P.map((q) => ((q[ua] - min[ua]) / size[ua]) * (N - 1));
        const y = P.map((q) => ((q[va] - min[va]) / size[va]) * (N - 1));
        const area = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0]);
        if (!(Math.abs(area) > 1e-12)) continue;
        const i0 = Math.max(0, Math.ceil(Math.min(x[0], x[1], x[2]) - 0.5)), i1 = Math.min(N - 1, Math.floor(Math.max(x[0], x[1], x[2]) + 0.5));
        const j0 = Math.max(0, Math.ceil(Math.min(y[0], y[1], y[2]) - 0.5)), j1 = Math.min(N - 1, Math.floor(Math.max(y[0], y[1], y[2]) + 0.5));
        const cell = cells[k];
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            // Barycentric weights of the texel's centre; a texel just outside a thin triangle is pulled onto it, so
            // a model of slivers still paints the grid.
            let wb = ((i - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (j - y[0])) / area;
            let wc = ((x[1] - x[0]) * (j - y[0]) - (i - x[0]) * (y[1] - y[0])) / area;
            let wa = 1 - wb - wc;
            const slack = 0.5 / Math.sqrt(Math.abs(area));
            if (wa < -slack || wb < -slack || wc < -slack) continue;
            wa = Math.max(0, wa); wb = Math.max(0, wb); wc = Math.max(0, wc);
            const total = wa + wb + wc;
            wa /= total; wb /= total; wc /= total;
            const depth = sign * (wa * P[0][axis] + wb * P[1][axis] + wc * P[2][axis]);
            const at = j * N + i;
            if (!(depth > cell.depth[at])) continue;
            cell.depth[at] = depth;
            let r = cr, g = cg, b = cb;
            if (useTexture) {
              const u = wa * uv.getX(ia) + wb * uv.getX(ib) + wc * uv.getX(ic);
              const v = wa * uv.getY(ia) + wb * uv.getY(ib) + wc * uv.getY(ic);
              sampleTexture(map, pixels, u, v, tmp);
              const dark = metalDarkening(metalShade, u, v);
              r *= tmp.r * dark; g *= tmp.g * dark; b *= tmp.b * dark;
            }
            cell.rgb[at * 3] = r; cell.rgb[at * 3 + 1] = g; cell.rgb[at * 3 + 2] = b;
          }
        }
      }
      if (++sincePause >= FAR_DETAIL_SLICE_TRIANGLES) { sincePause = 0; yield; }
    }
  }
  if (!textured) return null;
  return cells.map(({ rgb }) => {
    const mean = [0, 0, 0];
    let hit = 0;
    for (let at = 0; at < N * N; at++) {
      if (Number.isNaN(rgb[at * 3])) continue;
      hit++;
      mean[0] += rgb[at * 3]; mean[1] += rgb[at * 3 + 1]; mean[2] += rgb[at * 3 + 2];
    }
    if (hit < N * N * FAR_DETAIL_MIN_COVER) return null;
    const side = mean.map((v) => v / hit);
    // The brightest texel of each channel, which every texel is stored as a share of.
    const top = [...side];
    for (let at = 0; at < N * N; at++) {
      if (Number.isNaN(rgb[at * 3])) continue;
      for (let c = 0; c < 3; c++) if (rgb[at * 3 + c] > top[c]) top[c] = rgb[at * 3 + c];
    }
    return { rgb, mean: side, top };
  });
}

function linearToSrgbByte(value) {
  const v = clamp(value, 0, 1);
  return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * (v ** (1 / 2.4)) - 0.055));
}

// Lays the six pictures on a far geometry (non-indexed, with a colour per vertex, in the space the pictures were
// taken in): every triangle takes the side its normal faces most, its vertices take that side's brightest colour and
// texture coordinates into that side's cell, whose texels are shares of that colour (a texel nothing was hit at is
// the side's mean). A side with no picture keeps the colours the geometry came with, against a cell of plain one.
// Returns the picture as a texture, or null when there is nothing to lay (no side had a picture).
function applyFacingDetail(geometry, images, box) {
  const position = geometry.attributes.position;
  const color = geometry.attributes.color;
  if (!position || !color || geometry.index || !images || images.every((image) => !image)) return null;
  const N = FAR_DETAIL_CELL;
  const width = N * 3, height = N * 2;
  const data = new Uint8Array(width * height * 4);
  for (let k = 0; k < 6; k++) {
    const image = images[k];
    const x0 = (k % 3) * N, y0 = Math.floor(k / 3) * N;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const out = ((y0 + j) * width + x0 + i) * 4;
        for (let c = 0; c < 3; c++) {
          if (!image || !(image.top[c] > FACING_MIN_MEAN)) { data[out + c] = 255; continue; }
          const value = image.rgb[(j * N + i) * 3 + c];
          data[out + c] = linearToSrgbByte((Number.isNaN(value) ? image.mean[c] : value) / image.top[c]);
        }
        data[out + 3] = 255;
      }
    }
  }
  const size = [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
  const min = [box.min.x, box.min.y, box.min.z];
  const uvs = new Float32Array(position.count * 2);
  const pa = new Vector3(), pb = new Vector3(), pc = new Vector3(), n = new Vector3();
  for (let t = 0; t + 2 < position.count; t += 3) {
    pa.fromBufferAttribute(position, t); pb.fromBufferAttribute(position, t + 1); pc.fromBufferAttribute(position, t + 2);
    n.subVectors(pb, pa).cross(new Vector3().subVectors(pc, pa));
    const normal = [n.x, n.y, n.z];
    let k = 0;
    let best = -Infinity;
    for (let f = 0; f < 6; f++) {
      const facing = normal[f >> 1] * (f % 2 === 0 ? 1 : -1);
      if (facing > best) { best = facing; k = f; }
    }
    const axis = k >> 1;
    const ua = (axis + 1) % 3, va = (axis + 2) % 3;
    const image = images[k];
    const corners = [pa, pb, pc];
    for (let v = 0; v < 3; v++) {
      const q = [corners[v].x, corners[v].y, corners[v].z];
      const u01 = clamp((q[ua] - min[ua]) / size[ua], 0, 1);
      const v01 = clamp((q[va] - min[va]) / size[va], 0, 1);
      // Texel centres run from the first to the last texel of the cell, so the cell next door never bleeds in.
      uvs[(t + v) * 2] = ((k % 3) * N + 0.5 + u01 * (N - 1)) / width;
      uvs[(t + v) * 2 + 1] = (Math.floor(k / 3) * N + 0.5 + v01 * (N - 1)) / height;
      if (image) {
        color.setXYZ(
          t + v,
          image.top[0] > FACING_MIN_MEAN ? image.top[0] : color.getX(t + v),
          image.top[1] > FACING_MIN_MEAN ? image.top[1] : color.getY(t + v),
          image.top[2] > FACING_MIN_MEAN ? image.top[2] : color.getZ(t + v),
        );
      }
    }
  }
  color.needsUpdate = true;
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  const texture = new DataTexture(data, width, height, RGBAFormat, UnsignedByteType);
  texture.name = FAR_DETAIL_TEXTURE_NAME;
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

function* buildFar(model, meshes, getPixels, fullBatches, options = {}) {
  const visible = meshes.filter((mesh) => mesh.visible !== false);
  if (visible.length === 0) return sharedModel(model);

  model.updateWorldMatrix(true, true);
  const rootInverse = model.matrixWorld.clone().invert();

  // Everything in the root's own space, with colour baked in.
  const parts = [];
  const fullBox = new Box3();
  // #4111: known before baking, from the meshes themselves: is this a heavy reduction (see bakeColoredGeometry)?
  const sourceTriangles = visible.reduce((sum, mesh) => sum + countTriangles(mesh.geometry), 0);
  const flat = sourceTriangles > FAR_MAX_TRIANGLES;
  // #4302: only a heavy reduction takes one colour per mesh, so only it needs the per-facing correction.
  // #5767: a model with metal in it gives its far version its own surface (see FAR_SURFACE_DEFAULT).
  const farMetal = (options.farSurface ?? FAR_SURFACE_DEFAULT) ? farSurfaceOf(visible, getPixels) : null;
  const keepMetal = !!farMetal;
  const facing = flat ? yield* facingColorTable(visible, getPixels, rootInverse, keepMetal) : null;
  yield; // #6107: the set-up below is several steps of tens of milliseconds on a model of ten thousand triangles
  // #5747: a heavy reduction of a textured model also carries a small picture of each side (options.farDetail).
  let detail = null;
  for (const mesh of visible) {
    const baked = bakeColoredGeometry(mesh, getPixels, { flat, keepMetal });
    baked.applyMatrix4(new Matrix4().multiplyMatrices(rootInverse, mesh.matrixWorld));
    baked.computeBoundingBox();
    fullBox.union(baked.boundingBox);
    parts.push({ geometry: baked, triangles: countTriangles(baked), volume: boxVolume(baked.boundingBox) });
    yield;
  }
  const total = parts.reduce((sum, part) => sum + part.triangles, 0);
  if (total === 0) return sharedModel(model);
  if (flat && (options.farDetail ?? FAR_DETAIL_DEFAULT)) detail = yield* facingDetailImages(visible, getPixels, rootInverse, fullBox, keepMetal);

  const unlit = visible.every((mesh) => {
    const material = materialForMesh(mesh);
    return !!(material && material.isMeshBasicMaterial);
  });

  // One attempt at the model's own simplified far version at a given triangle budget: null when it is not faithful.
  // A model already within the budget keeps its own geometry (merged, coloured).
  const attempt = function* (budget) {
    // The usual budget takes a hundredth of the model (within FAR_MIN_TRIANGLES..FAR_MAX_TRIANGLES); a larger one, tried
    // only after that failed, takes the whole of it.
    const target = total <= budget ? total : (budget === FAR_MAX_TRIANGLES ? clamp(Math.round(total * FAR_TRIANGLE_FRACTION), FAR_MIN_TRIANGLES, budget) : budget);

    // Too many parts to give each its minimum: keep the biggest ones.
    let kept = parts;
    if (total > target && parts.length * FAR_MIN_TRIANGLES_PER_MESH > target) {
      const limit = Math.max(1, Math.floor(target / FAR_MIN_TRIANGLES_PER_MESH));
      kept = parts
        .map((part, index) => ({ part, index }))
        .sort((a, b) => b.part.volume - a.part.volume || a.index - b.index)
        .slice(0, limit)
        .sort((a, b) => a.index - b.index)
        .map((entry) => entry.part);
    }
    const keptTotal = kept.reduce((sum, part) => sum + part.triangles, 0);

    const simplifiedParts = [];
    for (const part of kept) {
      let geometry = part.geometry;
      if (total > target) {
        const partTarget = Math.max(FAR_MIN_TRIANGLES_PER_MESH, Math.round((target * part.triangles) / keptTotal));
        geometry = yield* simplifyToTarget(part.geometry, partTarget);
      }
      simplifiedParts.push(positionAndColorOnly(geometry.index ? geometry.toNonIndexed() : geometry));
      yield;
    }

    const joined = mergeGeometries(simplifiedParts, false);
    yield;
    if (!joined || countTriangles(joined) === 0) return null;
    if (facing) recolourByFacing(joined, facing);
    yield;
    // #4111: a far version is joined triangle by triangle, so plain vertex normals made every face its own
    // flat shade: a rounded fixture read as a faceted one. Shared corners are smoothed unless the surface
    // turns sharply there (a box's edge stays an edge), as a smooth-shaded full model shows it.
    const merged = toCreasedNormals(joined, FAR_CREASE_ANGLE);
    yield;
    fitBoundingBox(merged, fullBox);
    merged.computeBoundingBox();
    merged.computeBoundingSphere();

    // #4062: a far version must still read as the model from every side. Single-sided drawing hid whatever
    // the simplifier left facing the wrong way, so the far material draws both sides; and a version that
    // still fails (a noisy open scan simplified to fifty triangles covered 0 to 36% of itself) is replaced
    // by the model's own outline.
    const simplified = farObject(merged, unlit, detail ? applyFacingDetail(merged, detail, fullBox) : null, farMetal);
    return (yield* tierIsFaithfulSteps(fullBatches, simplified.object, budget === FAR_MAX_TRIANGLES ? 'far' : FAR_HEAVIER_LIMITS, getPixels)) ? simplified : null;
  };

  // #4111 (a person must not see the version change): the order is the cost order. The usual budget first; then the
  // model's own outline (a few dozen triangles); then more triangles, three times the usual budget,
  // spent only on a model the cheaper ones could not stand for (a toilet's tank and bowl, which an outline fills in).
  // null means not even that held: the caller uses a more detailed version.
  const first = yield* attempt(FAR_MAX_TRIANGLES);
  if (first) return first;
  const hull = buildHullFar(parts);
  if (hull && facing) recolourByFacing(hull, facing);
  if (hull) {
    const outline = farObject(hull, unlit, detail ? applyFacingDetail(hull, detail, fullBox) : null, farMetal);
    if (yield* tierIsFaithfulSteps(fullBatches, outline.object, 'far', getPixels)) return outline;
  }
  for (const step of FAR_BUDGET_STEPS) {
    if (total <= FAR_MAX_TRIANGLES) break; // the first attempt already held the whole model
    const heavier = yield* attempt(FAR_MAX_TRIANGLES * step);
    if (heavier) return heavier;
  }
  return null;
}

// ---- Public API ----

function triangleCountOf(object) {
  let total = 0;
  for (const mesh of collectMeshes(object)) total += countTriangles(mesh.geometry);
  return total;
}

// The chunkable form: yields after every simplification pass and returns
// { mid, far, stats } when done. mid and far are { object, sharesFullModel }:
// when sharesFullModel is true the object is the input model itself (nothing
// to shrink, or a skinned model left alone), so do not dispose it twice.
//
// options.readImagePixels(image) -> { data, width, height } | null reads a
// decoded image's RGBA8 pixels (the default uses a canvas where one exists);
// options.makeImage(data, width, height) -> a drawable image or null makes the
// image a downsized texture carries (the default is a canvas where one exists);
// options.midTextureMaxSize overrides MID_TEXTURE_MAX_SIZE.
export function* modelTierSteps(model, options = {}) {
  const meshes = collectMeshes(model);
  const full = meshes.reduce((sum, mesh) => sum + countTriangles(mesh.geometry), 0);

  if (meshes.length === 0 || full === 0 || meshes.some(isSkinnedMesh)) {
    return { mid: sharedModel(model), far: sharedModel(model), stats: { full, mid: full, far: full } };
  }

  const pixelCache = new Map();
  // #5018: read each decoded picture in strips before anything asks for its pixels, so the reads below find them cached.
  // A reader a test passes in keeps its own (whole-image) read.
  if (!options.readImagePixels) {
    for (const mesh of meshes) {
      for (const material of [].concat(mesh.material || [])) {
        for (const key of Object.keys(material || {})) {
          const texture = material[key];
          if (!texture || !texture.isTexture || pixelCache.has(texture) || !texture.image || texture.image.data) continue;
          pixelCache.set(texture, yield* readImagePixelsInSlices(texture.image));
        }
      }
    }
  }
  const getPixels = (texture) => {
    if (!pixelCache.has(texture)) pixelCache.set(texture, readTexturePixels(texture, options.readImagePixels));
    return pixelCache.get(texture);
  };

  // #4062: every simpler version is checked against the full model (src/tierFidelity.js). A mid version
  // that fails is retried gentler (MID_FRACTION_LADDER) and ends at the model's own geometry; a far version
  // that fails falls back to the model's outline, then to the mid version.
  const fullBatches = yield* fidelityBatchesSteps(model, getPixels);
  // options.tierCheck(fullBatches, object, tier, getPixels) -> boolean replaces the fidelity check (tests).
  const customCheck = options.tierCheck;
  const check = function* (...args) {
    if (!customCheck) return yield* tierIsFaithfulSteps(...args);
    const verdict = customCheck(...args);
    return verdict && typeof verdict.next === 'function' ? yield* verdict : verdict;
  };
  let mid = null;
  const slide = { attempts: 0, used: false };
  const midLadder = options.midFractionLadder ?? MID_FRACTION_LADDER; // #5845: a caller (scripts/render-model-tiers.mjs --mid-ladder) may try its own rungs to see what a lighter middle version would cost
  for (let rung = 0; rung < midLadder.length && !mid; rung++) {
    const candidate = yield* buildMid(model, meshes, options, getPixels, rung);
    // #4302: the borders are what keep some mesh above its target: a second version slides them. It is an
    // extra candidate and only wins if it passes the check; otherwise the locked one is judged as ever.
    if (candidate.stuck && candidate.stuck.size > 0) {
      // #4302: the whole ladder first (it ends at the largest tolerance that was needed); when that one fails the
      // check, the same ladder without its largest rung, and so on down to the smallest tolerance alone, so a
      // gentler slide that would have passed is not lost to one that went too far. Each step that is tried
      // costs at most as many simplifier passes as it has rungs (3 + 2 + 1 for the shipped ladder), and the
      // first to pass wins.
      const ladder = options.slideBorderLadder ?? MID_SLIDE_BORDER_LADDER;
      let lastCount = -1;
      for (let rungs = Math.max(1, ladder.length); rungs >= 1 && !mid; rungs--) {
        slide.attempts++;
        const sliding = yield* buildMid(model, meshes, { ...options, slideBorderLadder: ladder.slice(0, rungs) }, getPixels, rung, candidate.stuck);
        if (sliding.sharesFullModel) continue;
        const count = triangleCountOf(sliding.object);
        // The same triangle count as the step above is the same version: it already failed, do not judge it twice.
        if (count === lastCount) continue;
        lastCount = count;
        // A sliding mid is rebuilt from the original geometry: it must be strictly lighter than the locked one,
        // or it is not worth having (a heavier version passes the fidelity check trivially).
        if (count < triangleCountOf(candidate.object) && (yield* check(fullBatches, sliding.object, 'mid', getPixels))) {
          mid = sliding;
          slide.used = true;
        }
      }
      if (mid) continue;
    }
    if (candidate.sharesFullModel || (yield* check(fullBatches, candidate.object, 'mid', getPixels))) mid = candidate;
  }
  // #6107: every rung was tried and failed its check (an empty ladder tries none, so it says nothing). The caller may keep
  // that answer for this model between visits (src/world/tierMemory.js) and pass an empty ladder next time.
  const midNone = !mid && midLadder.length > 0;
  if (!mid) mid = sharedModel(model);
  let far = yield* buildFar(model, meshes, getPixels, fullBatches, options);
  if (!far) far = mid.sharesFullModel ? sharedModel(model) : { object: mid.object.clone(true), sharesFullModel: false };
  return { mid, far, stats: { full, mid: triangleCountOf(mid.object), far: triangleCountOf(far.object) }, slide, midNone };
}

// Runs the whole job at once.
export function buildModelTiersSync(model, options = {}) {
  const job = modelTierSteps(model, options);
  let step = job.next();
  while (!step.done) step = job.next();
  return step.value;
}

// Runs the job in slices of at most about frameBudgetMs, awaiting nextFrame()
// between slices so a caller can keep rendering (#3396). nextFrame defaults
// to a macrotask; a browser caller passes requestAnimationFrame.
// #6107: frameBudgetMs may be a function of how long the wait for the next frame was (ms), so a caller can give the
// job a share of the time that passes instead of a fixed slice; it is asked once before the first slice with 0.
export async function buildModelTiers(model, options = {}) {
  const fixedBudgetMs = typeof options.frameBudgetMs === 'number' ? options.frameBudgetMs : DEFAULT_FRAME_BUDGET_MS;
  const budgetAfter = typeof options.frameBudgetMs === 'function' ? options.frameBudgetMs : () => fixedBudgetMs;
  const now = options.now ?? (() => performance.now());
  const nextFrame = options.nextFrame ?? (() => new Promise((resolve) => setTimeout(resolve, 0)));
  const job = modelTierSteps(model, options);
  let sliceStart = now();
  let budgetMs = budgetAfter(0);
  let step = job.next();
  while (!step.done) {
    if (now() - sliceStart >= budgetMs) {
      const pausedAt = now();
      await nextFrame();
      sliceStart = now();
      budgetMs = budgetAfter(sliceStart - pausedAt);
    }
    step = job.next();
  }
  return step.value;
}
