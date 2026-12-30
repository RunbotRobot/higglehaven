// #5782 (leaf d): the far figure of a worn avatar. The scene part takes its loader, so a fake one stands in for the model file.
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createFarAvatarFigures, FAR_FIGURE_RETRY_MS } from './farAvatarFigures.js';
import { farFigureOf, chooseFigureUrls, FAR_FIGURE_URLS_CAP } from './farPeopleLook.js';

function figureOf(parts = 2) {
  const holder = new THREE.Group();
  for (let i = 0; i < parts; i += 1) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    mesh.position.set(0, 0, i);
    holder.add(mesh);
  }
  holder.updateMatrixWorld(true);
  return holder;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('farFigureOf and chooseFigureUrls', () => {
  it('keeps a well-formed figure and reads anything else as none', () => {
    expect(farFigureOf({ url: '/uploads/models/a.glb', orientation: { rotationX: 0, rotationY: 1.5, rotationZ: 0 } })).toEqual({ url: '/uploads/models/a.glb', orientation: { rotationX: 0, rotationY: 1.5, rotationZ: 0 } });
    expect(farFigureOf({ url: '/uploads/models/a.glb' })).toEqual({ url: '/uploads/models/a.glb', orientation: null });
    expect(farFigureOf({ url: '/m.glb', orientation: { rotationY: 'x' } }).orientation).toEqual({ rotationX: 0, rotationY: 0, rotationZ: 0 });
    for (const bad of [null, undefined, 'x', {}, { url: 7 }, { url: 'https://elsewhere.test/a.glb' }, { url: `/${'a'.repeat(400)}` }]) expect(farFigureOf(bad)).toBeNull();
  });

  it('chooses each distinct file once, in the order given, up to the cap', () => {
    const people = ['/a', '/b', '/a', '/c', '/d', '/e'].map((url) => ({ figure: { url } })).concat([{ figure: null }]);
    expect(chooseFigureUrls(people)).toEqual(['/a', '/b', '/c', '/d']);
    expect(chooseFigureUrls(people)).toHaveLength(FAR_FIGURE_URLS_CAP);
    expect(chooseFigureUrls([{ figure: null }, {}])).toEqual([]);
  });
});

describe('createFarAvatarFigures', () => {
  it('loads each file once, then draws everyone who wears it by instancing its meshes', async () => {
    const scene = new THREE.Scene();
    const loadFigure = vi.fn(async () => figureOf(2));
    const figures = createFarAvatarFigures(scene, { loadFigure, capacity: 10 });
    const people = [{ figure: { url: '/a', orientation: null } }, { figure: { url: '/a', orientation: null } }];
    figures.prepare(people, 0);
    figures.prepare(people, 1);
    expect(loadFigure).toHaveBeenCalledTimes(1);
    expect(figures.has('/a')).toBe(false); // not drawn until the file is in
    figures.begin();
    expect(figures.add('/a', new THREE.Matrix4())).toBe(false);
    await settle();
    expect(figures.has('/a')).toBe(true);
    expect(scene.children.filter((c) => c.isInstancedMesh)).toHaveLength(2); // one instanced mesh per mesh of the figure
    figures.begin();
    const place = new THREE.Matrix4().makeTranslation(100, 0, 0);
    expect(figures.add('/a', place)).toBe(true);
    expect(figures.add('/a', place)).toBe(true);
    figures.end();
    const [first, second] = scene.children.filter((c) => c.isInstancedMesh);
    expect([first.count, second.count]).toEqual([2, 2]);
    const at = new THREE.Matrix4();
    first.getMatrixAt(0, at);
    expect(new THREE.Vector3().setFromMatrixPosition(at).x).toBe(100);
    second.getMatrixAt(0, at);
    expect(new THREE.Vector3().setFromMatrixPosition(at).z).toBe(1); // the part's own place in the figure is kept
  });

  it('holds at most the cap of distinct files and gives a person past it the neutral figure', async () => {
    const scene = new THREE.Scene();
    const loadFigure = vi.fn(async () => figureOf(1));
    const figures = createFarAvatarFigures(scene, { loadFigure, capacity: 4 });
    figures.prepare(['/a', '/b', '/c', '/d', '/e'].map((url) => ({ figure: { url } })), 0);
    await settle();
    expect(loadFigure).toHaveBeenCalledTimes(FAR_FIGURE_URLS_CAP);
    expect(figures.has('/e')).toBe(false);
  });

  it('does not ask again for a file that failed until the wait is over, and draws nobody as it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scene = new THREE.Scene();
    const loadFigure = vi.fn(async () => { throw new Error('404'); });
    const figures = createFarAvatarFigures(scene, { loadFigure, capacity: 4 });
    const people = [{ figure: { url: '/a' } }];
    figures.prepare(people, 0);
    await settle();
    figures.prepare(people, FAR_FIGURE_RETRY_MS - 1);
    expect(loadFigure).toHaveBeenCalledTimes(1);
    figures.prepare(people, FAR_FIGURE_RETRY_MS + 1);
    expect(loadFigure).toHaveBeenCalledTimes(2);
    expect(figures.has('/a')).toBe(false);
    warn.mockRestore();
  });

  it('a figure with no mesh counts as failed, and dispose takes everything out of the scene', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scene = new THREE.Scene();
    let calls = 0;
    const loadFigure = vi.fn(async () => (calls++ === 0 ? new THREE.Group() : figureOf(1)));
    const figures = createFarAvatarFigures(scene, { loadFigure, capacity: 4 });
    figures.prepare([{ figure: { url: '/empty' } }, { figure: { url: '/b' } }], 0);
    await settle();
    expect(figures.has('/empty')).toBe(false);
    expect(figures.has('/b')).toBe(true);
    figures.dispose();
    expect(scene.children.filter((c) => c.isInstancedMesh)).toHaveLength(0);
    warn.mockRestore();
  });
});
