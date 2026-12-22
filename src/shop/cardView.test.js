import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';

// ImageData is a browser class; the test only needs its shape.
globalThis.ImageData = globalThis.ImageData || class { constructor(data, width, height) { this.data = data; this.width = width; this.height = height; } };

import { createCardView } from './cardView.js';

function fakeCanvas() {
  const listeners = new Map();
  const context = { clearRect: vi.fn(), putImageData: vi.fn() };
  return {
    dataset: {}, width: 0, height: 0,
    getContext: () => context,
    addEventListener: (name, fn) => listeners.set(name, [...(listeners.get(name) ?? []), fn]),
    setPointerCapture: vi.fn(),
    fire(name, event = {}) { for (const fn of listeners.get(name) ?? []) fn({ stopPropagation: vi.fn(), preventDefault: vi.fn(), ...event }); },
    listeners, context,
  };
}
function fakeRenderer() {
  let target = null;
  let color = new THREE.Color(0);
  let alpha = 1;
  return {
    getRenderTarget: () => target, setRenderTarget: (t) => { target = t; },
    getClearColor: (c) => c.copy(color), getClearAlpha: () => alpha, setClearColor: (c, a) => { color = new THREE.Color(c); alpha = a; },
    clear() {}, render: vi.fn(),
    readRenderTargetPixelsAsync: vi.fn(async (_t, _x, _y, _w, _h, buf) => buf),
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
function make(extra = {}) {
  const canvas = fakeCanvas();
  const renderer = fakeRenderer();
  const dispose = vi.fn();
  const view = createCardView({
    canvas, renderer, createMesh: async () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()), disposeObject: dispose,
    devicePixelRatio: () => 1, reducedMotion: () => false, pageVisible: () => true, ...extra,
  });
  return { canvas, renderer, dispose, view };
}

describe('the product card view on the card (#5495)', () => {
  it('shows fog on open, then the product once a frame has been painted', async () => {
    const { canvas, view } = make();
    expect(canvas.dataset.state).toBe('closed');
    view.open({ templateId: 't1' });
    expect(canvas.dataset.state).toBe('fog');
    expect(canvas.width).toBe(96);
    view.tick(1000); // not ready yet: nothing painted
    expect(canvas.context.putImageData).not.toHaveBeenCalled();
    await flush();
    expect(view.ready).toBe(true);
    view.tick(1100);
    await flush();
    expect(canvas.context.putImageData).toHaveBeenCalledTimes(1);
    expect(canvas.dataset.state).toBe('ready');
  });

  it('leaves the fog, and paints nothing, for a product with no model', async () => {
    const { canvas, view } = make({ createMesh: async () => null });
    view.open({ templateId: 'none' });
    await flush();
    view.tick(1000); view.tick(1100); await flush();
    expect(view.ready).toBe(false);
    expect(canvas.context.putImageData).not.toHaveBeenCalled();
    expect(canvas.dataset.state).toBe('fog');
  });

  it('turns by hand with a swipe on the view, which stops there and reaches nothing else', async () => {
    const { canvas, renderer, view } = make();
    view.open({ templateId: 't1' });
    await flush();
    const down = { pointerId: 1, clientX: 100 };
    canvas.fire('pointerdown', down);
    const move = { pointerId: 1, clientX: 140 };
    canvas.fire('pointermove', move);
    view.tick(1000); await flush();
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(1);
    // the turn is applied to the product the next frame is drawn with
    expect(renderer.render).toHaveBeenCalledTimes(1);
    for (const name of ['touchstart', 'touchmove', 'mousedown', 'click']) {
      const event = { stopPropagation: vi.fn() };
      for (const fn of canvas.listeners.get(name)) fn(event);
      expect(event.stopPropagation).toHaveBeenCalled();
    }
    const pointerEvent = { pointerId: 1, clientX: 0, stopPropagation: vi.fn() };
    for (const fn of canvas.listeners.get('pointerdown')) fn(pointerEvent);
    expect(pointerEvent.stopPropagation).toHaveBeenCalled();
    canvas.fire('pointerup', { pointerId: 1 });
  });

  it('ignores another finger while one is turning it', async () => {
    const { canvas, view } = make();
    view.open({ templateId: 't1' });
    await flush();
    canvas.fire('pointerdown', { pointerId: 1, clientX: 0 });
    const other = { pointerId: 2, clientX: 50, stopPropagation: vi.fn() };
    for (const fn of canvas.listeners.get('pointermove')) fn(other);
    expect(other.stopPropagation).not.toHaveBeenCalled();
  });

  it('turns with the arrow keys, and not with other keys', async () => {
    const { canvas, view } = make();
    view.open({ templateId: 't1' });
    await flush();
    const right = { key: 'ArrowRight', preventDefault: vi.fn() };
    for (const fn of canvas.listeners.get('keydown')) fn(right);
    expect(right.preventDefault).toHaveBeenCalled();
    const other = { key: 'Escape', preventDefault: vi.fn() };
    for (const fn of canvas.listeners.get('keydown')) fn(other);
    expect(other.preventDefault).not.toHaveBeenCalled();
  });

  it('hears the arrow keys on the card, not on the view, and leaves a field its own arrow keys', async () => {
    const card = fakeCanvas();
    const { canvas, view } = make({ keyElement: card });
    expect(canvas.listeners.get('keydown')).toBeUndefined();
    view.open({ templateId: 't1' });
    await flush();
    const right = { key: 'ArrowRight', preventDefault: vi.fn(), target: { tagName: 'BUTTON' } };
    for (const fn of card.listeners.get('keydown')) fn(right);
    expect(right.preventDefault).toHaveBeenCalled();
    const typing = { key: 'ArrowLeft', preventDefault: vi.fn(), target: { tagName: 'INPUT' } };
    for (const fn of card.listeners.get('keydown')) fn(typing);
    expect(typing.preventDefault).not.toHaveBeenCalled();
  });

  it('draws nothing while the view is hidden (the card\'s More is open)', async () => {
    const { canvas, renderer, view } = make();
    view.open({ templateId: 't1' });
    await flush();
    canvas.hidden = true;
    view.tick(1000); await flush();
    expect(renderer.render).not.toHaveBeenCalled();
    canvas.hidden = false;
    view.tick(1100); await flush();
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });

  it('draws nothing while the page is hidden, and nothing once closed, and frees the model on close', async () => {
    let visible = true;
    const { canvas, renderer, dispose, view } = make({ pageVisible: () => visible });
    view.open({ templateId: 't1' });
    await flush();
    visible = false;
    view.tick(1000); await flush();
    expect(renderer.render).not.toHaveBeenCalled();
    visible = true;
    view.close();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(canvas.dataset.state).toBe('closed');
    view.tick(2000); await flush();
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('a second product opened at once replaces the first, and a late first answer does not make the view ready', async () => {
    let finishFirst;
    const createMesh = vi.fn((instance) => (instance.templateId === 'first'
      ? new Promise((resolve) => { finishFirst = () => resolve(new THREE.Mesh()); })
      : Promise.resolve(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()))));
    const { view } = make({ createMesh });
    view.open({ templateId: 'first' });
    view.open({ templateId: 'second' });
    await flush();
    expect(view.ready).toBe(true);
    finishFirst();
    await flush();
    expect(view.ready).toBe(true); // still the second product's
  });
});
