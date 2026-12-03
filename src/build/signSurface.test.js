// #5026 leaf c: Build draws a sign's notes on the item; the pieces that are not canvas work.
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

vi.mock('../api.js', () => ({ fetchSignPosts: vi.fn(async () => ({ posts: [{ text: 'hello' }] })) }));
const fakeCanvas = { width: 0, height: 0, getContext: () => ({ measureText: (t) => ({ width: t.length * 6 }), fillRect() {}, fillText() {}, set font(_) {}, set fillStyle(_) {}, set textBaseline(_) {} }) };
globalThis.document = { createElement: () => ({ ...fakeCanvas }), addEventListener() {} };

const { drawBuildSignSurface, syncBuildSignSurface, BUILD_SIGN_PLACEHOLDER } = await import('./signSurface.js');

function signMesh() {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 1), new THREE.MeshBasicMaterial());
  mesh.userData = { instanceId: 'i1', isCommunitySign: true };
  return mesh;
}
const panels = (mesh) => mesh.children.filter((c) => c.userData.isSignSurface);

describe('Build sign surface', () => {
  it('draws one panel as a child of a sign, full strength and not pickable', () => {
    const mesh = signMesh();
    const panel = drawBuildSignSurface(mesh, [{ text: 'hello' }]);
    expect(panels(mesh)).toHaveLength(1);
    expect(panel.material.opacity).toBe(1);
    const hits = [];
    panel.raycast(new THREE.Raycaster(), hits);
    expect(hits).toEqual([]);
  });
  it('draws a placeholder line, in Build only, when the sign has no notes', () => {
    const mesh = signMesh();
    expect(drawBuildSignSurface(mesh, [])).not.toBeNull();
    expect(BUILD_SIGN_PLACEHOLDER).toMatch(/Notes/);
  });
  it('draws nothing, and removes an old panel, once the item is not a sign', () => {
    const mesh = signMesh();
    drawBuildSignSurface(mesh, [{ text: 'a' }]);
    mesh.userData.isCommunitySign = false;
    expect(drawBuildSignSurface(mesh, [{ text: 'a' }])).toBeNull();
    expect(panels(mesh)).toHaveLength(0);
  });
  it('redraws in place: a second draw leaves one panel', async () => {
    const mesh = signMesh();
    await syncBuildSignSurface(mesh);
    await syncBuildSignSurface(mesh);
    expect(panels(mesh)).toHaveLength(1);
  });
});
