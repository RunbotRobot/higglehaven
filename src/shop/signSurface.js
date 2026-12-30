// #5026 leaf a (owner, 2026-12-02): a community sign's notes are written on a surface of the product itself. A flat panel
// is fitted to one face of the item (the largest upright face; the builder chooses it in leaf b), lit and fogged like the
// item, and carries the notes newest first, wrapped to its width. One canvas texture per sign, redrawn only when its notes
// change. The layout is src/shop/signSurfaceLayout.js (pure, unit-tested); this file draws it.
import * as THREE from 'three';
import { chooseSignFace, writingArea, flowNotes, signSizeFactor, fitLetterPx, writingTopPx } from './signSurfaceLayout.js';
import { SIGN_PANEL_COLOUR, signInk, signFace, signFont } from './signWriting.js';
import { loadWordmarkFace } from '../ui/wordmark.js';

const PIXELS_PER_METRE = 256;
const MAX_TEXTURE_PX = 1024;
const SMALL_FACE_PIXELS_PER_METRE = 2048;
const SURFACE_OFFSET_M = 0.004; // off the face, so the panel never fights the item's own surface for the same pixels
const LETTER_HEIGHT_M = 0.09;
// #6032: the smallest letters a face too small for the builder's size steps down to, so that the newest note is written whole:
// the lettering of a label on a real thing that size, read from a step or two away.
const MIN_LETTER_HEIGHT_M = 0.02;
const LINE_SPACING = 1.25;
const PADDING_FACTOR = 0.4;

// The item's own bounding box in its own (unscaled) frame, from the geometry of the meshes it carries. Null when it has none.
export function localBoundingBox(object) {
  object.updateMatrixWorld(true);
  const inverse = object.matrixWorld.clone().invert();
  const box = new THREE.Box3();
  const part = new THREE.Box3();
  object.traverse((child) => {
    if (!child.isMesh || !child.geometry) return;
    if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
    part.copy(child.geometry.boundingBox).applyMatrix4(child.matrixWorld.clone().premultiply(inverse));
    box.union(part);
  });
  return box.isEmpty() ? null : box;
}

// Where a panel sits in the item's own frame: the plane faces +Z with +Y up, so turn it to the face's outward normal with
// the item's Z as up (the text then reads left to right for someone looking at the face), and stand it just off the face.
export function faceTransform(face) {
  const normal = new THREE.Vector3(face.normal.x, face.normal.y, face.normal.z);
  const up = new THREE.Vector3(0, 0, 1);
  const right = new THREE.Vector3().crossVectors(up, normal);
  const local = new THREE.Matrix4().makeBasis(right, up, normal);
  local.setPosition(face.centre.x + normal.x * SURFACE_OFFSET_M, face.centre.y + normal.y * SURFACE_OFFSET_M, face.centre.z);
  return local;
}

// The panel for `object`'s notes (an array of strings, oldest first), or null when there is nothing to write or no face to
// write on. The panel is placed in the same parent frame as `object` (copying its transform), so it needs no per-frame work.
export function makeSignSurface(object, notes, { asChild = false } = {}) {
  if (!notes.length) return null;
  const box = localBoundingBox(object);
  if (!box) return null;
  const style = object.userData?.signStyle || {}; // #5026 leaf b: the builder's printing surface and size (null = defaults)
  const face = chooseSignFace(box, style.surface);
  if (!face) return null;
  const area = writingArea(face);

  // #6032: a face under half a metre (a brick) gets up to the full texture across, so small writing is still sharp.
  const longest = Math.max(area.width, area.height);
  const scale = Math.min(MAX_TEXTURE_PX / longest, longest < 0.5 ? SMALL_FACE_PIXELS_PER_METRE : PIXELS_PER_METRE);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(8, Math.round(area.width * scale));
  canvas.height = Math.max(8, Math.round(area.height * scale));
  const ctx = canvas.getContext('2d');
  // #6032: the letters never grow past what lets one line stand on this face (a line needs its spacing and two paddings),
  // so a note on a small face is smaller writing, not missing writing.
  const wantedPx = Math.max(10, Math.round(LETTER_HEIGHT_M * signSizeFactor(style.size) * scale));
  const oneLinePx = Math.max(4, Math.min(wantedPx, Math.floor(canvas.height / (LINE_SPACING + PADDING_FACTOR * 2))));
  const smallFace = oneLinePx < wantedPx;
  // #5026 leaf b: the builder's lettering and colour (the lándlet wordmark's faces and inks). Drawn once in the plain face while
  // the chosen one loads (off the frame, with the FontFace API), then again when it arrives; nothing waits on the download.
  const paint = () => {
    ctx.fillStyle = SIGN_PANEL_COLOUR;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // #6032: where the face is too small for the builder's size, the letters step down until the newest note is written whole
    // (fitLetterPx). Worked out at each painting: the builder's lettering, when it arrives, is not as wide as the plain face.
    const fontPx = !smallFace ? oneLinePx : fitLetterPx({
      newestNote: notes[notes.length - 1],
      maxPx: oneLinePx,
      minPx: Math.max(4, MIN_LETTER_HEIGHT_M * scale),
      widthPx: canvas.width,
      heightPx: canvas.height,
      measureAt: (px) => { ctx.font = signFont(style.lettering, px); return (text) => ctx.measureText(text).width; },
      paddingOf: (px) => px * PADDING_FACTOR,
      lineOf: (px) => px * LINE_SPACING,
    });
    const linePx = fontPx * LINE_SPACING;
    const padding = fontPx * PADDING_FACTOR;
    ctx.font = signFont(style.lettering, fontPx);
    ctx.fillStyle = signInk(style.colour);
    ctx.textBaseline = 'top';
    const measure = (text) => ctx.measureText(text).width;
    const lineCount = Math.floor((canvas.height - padding * 2) / linePx);
    const lines = flowNotes(notes, canvas.width - padding * 2, lineCount, measure);
    let y = writingTopPx({ lines, fontPx, linePx, heightPx: canvas.height, padding, centred: smallFace });
    for (const line of lines) {
      y += line.gapBefore * linePx;
      ctx.fillText(line.text, padding, y);
      y += linePx;
    }
    return lines;
  };
  const lines = paint();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  if (signFace(style.lettering)) {
    loadWordmarkFace(style.lettering).then((ok) => {
      if (!ok) return;
      paint();
      texture.needsUpdate = true;
    });
  }
  const material = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.9, metalness: 0, transparent: true, opacity: 0 });
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(area.width, area.height), material);

  const local = faceTransform(face);
  panel.matrixAutoUpdate = false;
  if (asChild) {
    // #5026 leaf c: Build puts the panel on the item itself, so it moves, turns and scales with it and is disposed with it.
    panel.matrix.copy(local);
  } else {
    object.updateMatrix();
    panel.matrix.multiplyMatrices(object.matrix, local);
  }
  panel.userData.isSignSurface = true;
  return { panel, lines: lines.length, faceWidthM: face.width, faceHeightM: face.height };
}
