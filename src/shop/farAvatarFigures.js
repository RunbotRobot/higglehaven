// #5782 (leaf d): the far figure of a worn avatar, drawn for the people who wear one. The server names the file (worker/lib/far-presence.js:
// `figure: { url, orientation }` on a far row, `farModelUrl` on a near person), a still, reduced model of the avatar made at its upload
// or by the backfill. This module loads each distinct file once, stands it as the near body is stood (the seller's turn, the front to +y,
// the feet at z=0: the page gives it a `loadFigure` that does that, so the two cannot differ), and draws every person who wears it by
// instancing its meshes: one draw call per mesh of the figure however many people wear it. At most FAR_FIGURE_URLS_CAP distinct files
// are held at once; a person whose file is not ready yet, failed to load, or is past that cap is drawn as the neutral figure, as before.
// Pure parts (farFigureOf, chooseFigureUrls) are tested without a scene; the scene part takes its loader, so it is tested with a fake one.
import * as THREE from 'three';
import { chooseFigureUrls, FAR_FIGURE_URLS_CAP } from './farPeopleLook.js';

export { FAR_FIGURE_URLS_CAP };

export const FAR_FIGURE_RETRY_MS = 60_000; // a file that failed to load is not asked for again for this long

const meshesOf = (container) => {
  const parts = [];
  container.updateMatrixWorld(true);
  container.traverse((child) => {
    if (child.isMesh && !child.isSkinnedMesh && child.geometry && child.material) parts.push(child);
  });
  return parts;
};

export function createFarAvatarFigures(scene, { loadFigure, capacity }) {
  const held = new Map(); // url -> { parts: [{ mesh, base }], container } once loaded
  const loading = new Set();
  const failedAt = new Map();
  const matrix = new THREE.Matrix4();
  let disposed = false;

  const release = (url) => {
    const figure = held.get(url);
    if (!figure) return;
    for (const { mesh } of figure.parts) { scene.remove(mesh); mesh.dispose(); }
    figure.dispose?.();
    held.delete(url);
  };

  async function load(url, orientation, nowMs) {
    loading.add(url);
    try {
      const container = await loadFigure(url, orientation);
      if (disposed) { container?.traverse?.((c) => { c.geometry?.dispose?.(); }); return; }
      const parts = meshesOf(container).map((source) => {
        const mesh = new THREE.InstancedMesh(source.geometry, source.material, capacity);
        mesh.count = 0;
        mesh.frustumCulled = false; // instances span the world
        mesh.name = 'far-people-avatar';
        scene.add(mesh);
        return { mesh, base: source.matrixWorld.clone() };
      });
      if (parts.length === 0) throw new Error('the far figure has no mesh');
      held.set(url, { parts, container, dispose: () => container.traverse((c) => { c.geometry?.dispose?.(); }) });
    } catch (error) {
      console.warn('far figure not drawn, the neutral figure stands in:', url, error?.message || error);
      failedAt.set(url, nowMs);
    } finally {
      loading.delete(url);
    }
  }

  return {
    // The people about to be drawn: start loading any file not held, drop held files nobody now needs when room is wanted.
    prepare(people, nowMs) {
      const wanted = chooseFigureUrls(people);
      for (const url of [...held.keys()]) if (!wanted.includes(url) && held.size + loading.size >= FAR_FIGURE_URLS_CAP) release(url);
      for (const url of wanted) {
        if (held.has(url) || loading.has(url)) continue;
        if (failedAt.has(url) && nowMs - failedAt.get(url) < FAR_FIGURE_RETRY_MS) continue;
        if (held.size + loading.size >= FAR_FIGURE_URLS_CAP) continue;
        const person = people.find((p) => p.figure?.url === url);
        load(url, person.figure.orientation ?? null, nowMs);
      }
    },
    has(url) { return held.has(url); },
    begin() { for (const figure of held.values()) for (const { mesh } of figure.parts) mesh.count = 0; },
    // Draw one person at `personMatrix` (position, heading and growth); false when their file is not held.
    add(url, personMatrix) {
      const figure = held.get(url);
      if (!figure) return false;
      for (const { mesh, base } of figure.parts) {
        if (mesh.count >= capacity) return true;
        matrix.multiplyMatrices(personMatrix, base);
        mesh.setMatrixAt(mesh.count, matrix);
        mesh.count += 1;
      }
      return true;
    },
    end() { for (const figure of held.values()) for (const { mesh } of figure.parts) mesh.instanceMatrix.needsUpdate = true; },
    clear() { for (const url of [...held.keys()]) release(url); },
    heldCount() { return held.size; },
    dispose() { disposed = true; for (const url of [...held.keys()]) release(url); },
  };
}
