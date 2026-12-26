// #5495 (leaf 2): the product card's own view of a product, drawn by the page's one renderer.
//
// The issue's rule: one renderer, no second WebGL context (src/main.js's catalog thumbnails make one; this must not). So the
// product is drawn alone into one small WebGLRenderTarget on the shared renderer, and the pixels come back with
// readRenderTargetPixelsAsync (no stall) for the card to paint into a 2D canvas it owns. This file is only that: build the scene,
// frame the product, draw one frame at an angle, hand back the pixels, free everything. The turning is src/shop/cardTurntable.js;
// the card slot, the swipe and the fog arrival are the next slice, and nothing imports this yet.
//
// Everything outside three.js is passed in (the renderer, the function that builds a product's best model, the one that frees it) so
// it is tested with a fake renderer and no GPU. The model is the best version the product has (createMeshForInstance), never a cheaper
// tier ("A change of version is never something a person can see"), standing the way its seller stood it (placementRotation).
import * as THREE from 'three';
import { mountProductEnvironment } from '../world/productEnvironment.js';

export const PREVIEW_SIZE_PX = 144; // a card-sized square, before the device pixel ratio
export const PREVIEW_MAX_PIXEL_RATIO = 2;
export const PREVIEW_MIN_INTERVAL_MS = 1000 / 30; // at most 30 draws a second
const FRAMING = 2.6; // camera distance, in bounding-sphere radii (the catalog thumbnail's own framing)
const MIN_RADIUS = 0.05;

// Where the camera sits for a product whose bounding sphere has `radius`, looking at the origin (z is up in this world).
export function previewCameraPlacement(radius) {
  const dist = Math.max(Number(radius) || 0, MIN_RADIUS) * FRAMING;
  return { x: dist * 0.75, y: -dist * 0.95, z: dist * 0.65 };
}

// The square's side in device pixels for a device pixel ratio: capped so a dense screen does not cost more than it shows.
export function previewPixelSize(devicePixelRatio, cssSize = PREVIEW_SIZE_PX) {
  const ratio = Math.min(Math.max(Number(devicePixelRatio) || 1, 1), PREVIEW_MAX_PIXEL_RATIO);
  return Math.round(cssSize * ratio);
}

// Pixels read from a render target start at the bottom row; an image starts at the top. Returns a new array, rows flipped.
export function flipRows(pixels, width, height) {
  const out = new Uint8ClampedArray(pixels.length);
  const stride = width * 4;
  for (let row = 0; row < height; row += 1) {
    out.set(pixels.subarray((height - 1 - row) * stride, (height - row) * stride), row * stride);
  }
  return out;
}

const ENVIRONMENT_DELAY_MS = 1500; // after a card has opened (its bloom is well under a second)

export function createCardPreview({ renderer, createMesh, disposeObject, devicePixelRatio = 1, cssSize = PREVIEW_SIZE_PX }) {
  const size = previewPixelSize(devicePixelRatio, cssSize);
  const target = new THREE.WebGLRenderTarget(size, size, { depthBuffer: true });
  target.texture.colorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const ambient = new THREE.AmbientLight(0xffffff, 0.9);
  scene.add(ambient);
  const sun = new THREE.DirectionalLight(0xffffff, 0.8);
  sun.position.set(2, -3, 4);
  scene.add(sun);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100);
  camera.up.set(0, 0, 1);
  const buffer = new Uint8Array(size * size * 4);
  const pivot = new THREE.Group(); // turned about the vertical axis; the product stands inside it as its seller stood it
  scene.add(pivot);

  let model = null;
  let loading = 0; // a counter, so a product shown after another wins when the first one's model arrives late
  let reading = false; // a readback is on its way: a frame is skipped, never queued behind it
  let lastDrawMs = -Infinity;
  let disposed = false;
  let environmentTimer = null; // #5767: the sky environment is mounted a moment after the first frame, never inside the card's bloom

  function removeModel() {
    if (!model) return;
    pivot.remove(model);
    disposeObject(model);
    model = null;
  }

  return {
    size,
    get ready() { return model !== null; },
    // Builds the view of `template`'s product (its best model, standing as its seller stood it). Resolves true when it is ready to draw,
    // false when the product has no model or another product was shown meanwhile.
    async show(template, standing = {}) {
      const mine = ++loading;
      removeModel();
      const object = await createMesh({
        templateId: template.templateId, x: 0, y: 0, z: 0,
        rotationX: standing.rotationX ?? 0, rotationY: standing.rotationY ?? 0, rotationZ: standing.rotationZ ?? 0, crop: {},
      });
      if (disposed || mine !== loading || !object) {
        if (object) disposeObject(object);
        return false;
      }
      pivot.add(object);
      pivot.updateMatrixWorld(true);
      const sphere = new THREE.Box3().setFromObject(pivot).getBoundingSphere(new THREE.Sphere());
      object.position.sub(sphere.center); // the middle of the product on the axis it turns about
      pivot.updateMatrixWorld(true);
      const place = previewCameraPlacement(sphere.radius);
      camera.position.set(place.x, place.y, place.z);
      camera.lookAt(0, 0, 0);
      model = object;
      return true;
    },
    // Draws one frame with the product turned `angleRad` about the vertical, and resolves with `{ width, height, data }` (top row first,
    // ready for ImageData), or null when nothing was drawn (no product yet, too soon since the last draw, a readback still on its way).
    async draw(angleRad, nowMs) {
      if (disposed || !model || reading) return null;
      if (nowMs - lastDrawMs < PREVIEW_MIN_INTERVAL_MS) return null;
      lastDrawMs = nowMs;
      if (environmentTimer === null) {
        // #5767: the first bake compiles shaders and can stall the page for a good while on a slow machine (CI's software GL held a Build card
        // from finishing its bloom), so metal gets its sky just after the card has opened, not while it opens. The next frame picks it up.
        environmentTimer = setTimeout(() => { if (!disposed) mountProductEnvironment(scene, renderer, { ambient }); }, ENVIRONMENT_DELAY_MS);
      }
      pivot.rotation.z = angleRad;
      const previousTarget = renderer.getRenderTarget();
      const previousColor = renderer.getClearColor(new THREE.Color());
      const previousAlpha = renderer.getClearAlpha();
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0); // transparent: the card's own colours show behind the product
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(previousTarget);
      renderer.setClearColor(previousColor, previousAlpha);
      reading = true;
      try {
        await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size, buffer);
      } finally {
        reading = false;
      }
      if (disposed || !model) return null;
      return { width: size, height: size, data: flipRows(buffer, size, size) };
    },
    // The card closed: the model, the scene's lights and the one render target go.
    dispose() {
      disposed = true;
      if (environmentTimer !== null) clearTimeout(environmentTimer);
      loading += 1;
      removeModel();
      target.dispose();
    },
  };
}
