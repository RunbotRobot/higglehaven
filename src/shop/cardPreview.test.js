import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { createCardPreview, previewCameraPlacement, previewPixelSize, flipRows, PREVIEW_SIZE_PX, PREVIEW_MIN_INTERVAL_MS } from './cardPreview.js';
import { cameraCutawayState, setCameraCutaway, CAMERA_CUT_DEPTH_M } from './cameraCutaway.js';

function fakeRenderer() {
  const calls = [];
  let target = null;
  let color = new THREE.Color(0x123456);
  let alpha = 1;
  return {
    calls,
    getRenderTarget: () => target,
    setRenderTarget: (t) => { calls.push(['setRenderTarget', t ? 'preview' : null]); target = t; },
    getClearColor: (c) => c.copy(color),
    getClearAlpha: () => alpha,
    setClearColor: (c, a) => { calls.push(['setClearColor', new THREE.Color(c).getHex(), a]); color = new THREE.Color(c); alpha = a; },
    clear: () => calls.push(['clear']),
    render: () => calls.push(['render']),
    readRenderTargetPixelsAsync: vi.fn(async (_t, _x, _y, w, h, buf) => { buf.fill(7); buf[0] = 1; return buf; }),
    get target() { return target; },
    get clearAlpha() { return alpha; },
  };
}
const box = () => new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
const make = (renderer, extra = {}) => {
  const dispose = vi.fn();
  const createMesh = vi.fn(async () => box());
  return { preview: createCardPreview({ renderer, createMesh, disposeObject: dispose, ...extra }), dispose, createMesh };
};

describe('the product card view (#5495)', () => {
  it('sizes by the device pixel ratio, capped at two', () => {
    expect(previewPixelSize(1)).toBe(PREVIEW_SIZE_PX);
    expect(previewPixelSize(2)).toBe(PREVIEW_SIZE_PX * 2);
    expect(previewPixelSize(3)).toBe(PREVIEW_SIZE_PX * 2);
    expect(previewPixelSize(0)).toBe(PREVIEW_SIZE_PX);
  });

  it('puts the camera farther from a bigger product, and never closer than a floor', () => {
    const small = previewCameraPlacement(1);
    const big = previewCameraPlacement(2);
    expect(Math.hypot(big.x, big.y, big.z)).toBeCloseTo(2 * Math.hypot(small.x, small.y, small.z), 6);
    expect(previewCameraPlacement(0).x).toBeGreaterThan(0);
    expect(previewCameraPlacement(NaN).z).toBeGreaterThan(0);
  });

  it('flips rows so the top of the picture comes first', () => {
    const px = Uint8Array.from([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]); // 2x2: bottom row 1,2, top row 3,4
    expect(Array.from(flipRows(px, 2, 2))).toEqual([3, 3, 3, 3, 4, 4, 4, 4, 1, 1, 1, 1, 2, 2, 2, 2]);
  });

  it('draws nothing before a product is shown, then draws the product alone into its own target and restores the renderer', async () => {
    const renderer = fakeRenderer();
    const { preview } = make(renderer);
    expect(await preview.draw(0, 1000)).toBeNull();
    expect(await preview.show({ templateId: 't1' })).toBe(true);
    const frame = await preview.draw(1, 1000);
    expect(frame.width).toBe(PREVIEW_SIZE_PX);
    expect(frame.data).toBeInstanceOf(Uint8ClampedArray);
    expect(frame.data.length).toBe(PREVIEW_SIZE_PX * PREVIEW_SIZE_PX * 4);
    const names = renderer.calls.map((c) => c.join(':'));
    expect(names).toEqual(['setRenderTarget:preview', 'setClearColor:0:0', 'clear', 'render', 'setRenderTarget:', `setClearColor:${0x123456}:1`]);
    expect(renderer.target).toBeNull();
    expect(renderer.clearAlpha).toBe(1);
    // the top row of the result is the last row read (flipped): the first byte written (1) is bottom-left, so it ends on the last row
    expect(frame.data[0]).toBe(7);
    expect(frame.data[frame.data.length - PREVIEW_SIZE_PX * 4]).toBe(1);
  });

  it('draws the product with the walking camera\'s cut-away off, and leaves the cut-away as it was (#6051)', async () => {
    // The product stands a few centimetres from this view's own camera, inside the cone the cut-away drops: with the cut on, the
    // whole product was discarded and the card showed only its fog while the person walked.
    const renderer = fakeRenderer();
    let depthAtRender = null;
    renderer.render = () => { depthAtRender = cameraCutawayState().depthM; };
    const { preview } = make(renderer);
    await preview.show({ templateId: 't1' });
    setCameraCutaway(true, { feetZ: 0 });
    await preview.draw(0, 1000);
    expect(depthAtRender).toBe(0);
    expect(cameraCutawayState().depthM).toBe(CAMERA_CUT_DEPTH_M);
    setCameraCutaway(false);
  });

  it('turns the product about the vertical by the angle it is given, and centres it first', async () => {
    const renderer = fakeRenderer();
    const object = box();
    object.position.set(5, 5, 5); // a product whose model is not centred
    const createMesh = vi.fn(async () => object);
    const preview = createCardPreview({ renderer, createMesh, disposeObject: vi.fn() });
    await preview.show({ templateId: 't1' });
    await preview.draw(0.75, 1000);
    expect(object.parent.rotation.z).toBeCloseTo(0.75, 6);
    const centre = new THREE.Box3().setFromObject(object).getCenter(new THREE.Vector3());
    expect(centre.length()).toBeLessThan(1e-6);
  });

  it('passes how the seller stood the product to the model builder', async () => {
    const { preview, createMesh } = make(fakeRenderer());
    await preview.show({ templateId: 't9' }, { rotationX: 1, rotationY: 2, rotationZ: 3 });
    expect(createMesh).toHaveBeenCalledWith(expect.objectContaining({ templateId: 't9', rotationX: 1, rotationY: 2, rotationZ: 3, x: 0, y: 0, z: 0 }));
  });

  it('draws at most thirty times a second, and skips a frame while the last one is still being read back', async () => {
    const renderer = fakeRenderer();
    let release;
    let held = true; // only the first readback is held back
    renderer.readRenderTargetPixelsAsync = vi.fn(() => (held
      ? new Promise((resolve) => { held = false; release = resolve; })
      : Promise.resolve()));
    const { preview } = make(renderer);
    await preview.show({ templateId: 't1' });
    const first = preview.draw(0, 1000);
    expect(await preview.draw(0, 1000 + PREVIEW_MIN_INTERVAL_MS + 5)).toBeNull(); // a readback is on its way
    expect(renderer.readRenderTargetPixelsAsync).toHaveBeenCalledTimes(1);
    release();
    expect(await first).not.toBeNull();
    expect(await preview.draw(0, 1000 + 5)).toBeNull(); // too soon after the last draw
    expect(await preview.draw(0, 1000 + PREVIEW_MIN_INTERVAL_MS + 1)).not.toBeNull();
  });

  it('a product shown after another wins, and the one that arrives late is freed', async () => {
    const renderer = fakeRenderer();
    const dispose = vi.fn();
    const slow = box();
    let finishSlow;
    const createMesh = vi.fn((instance) => (instance.templateId === 'slow'
      ? new Promise((resolve) => { finishSlow = () => resolve(slow); })
      : Promise.resolve(box())));
    const preview = createCardPreview({ renderer, createMesh, disposeObject: dispose });
    const first = preview.show({ templateId: 'slow' });
    expect(await preview.show({ templateId: 'fast' })).toBe(true);
    finishSlow();
    expect(await first).toBe(false);
    expect(dispose).toHaveBeenCalledWith(slow);
  });

  it('says false for a product with no model, and frees the model and the target on dispose', async () => {
    const renderer = fakeRenderer();
    const none = createCardPreview({ renderer, createMesh: async () => null, disposeObject: vi.fn() });
    expect(await none.show({ templateId: 'x' })).toBe(false);
    expect(none.ready).toBe(false);
    const { preview, dispose } = make(renderer);
    await preview.show({ templateId: 't1' });
    expect(preview.ready).toBe(true);
    preview.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(preview.ready).toBe(false);
    expect(await preview.draw(0, 5000)).toBeNull();
  });
});
