import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { markOpaqueColourMapsAsJpeg } from './modelOptimizer.js';
import { FAR_DETAIL_TEXTURE_NAME } from './modelTiers.js';

// The opacity check draws the image on a canvas; here every image reads back fully opaque.
function stubOpaqueCanvas() {
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({
        drawImage() {},
        getImageData: (x, y, width, height) => ({ data: new Uint8Array(width * height * 4).fill(255) }),
      }),
    }),
  };
}
const meshWith = (texture) => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ map: texture }));
const loadedTexture = (name = '') => { const texture = new THREE.Texture({ width: 72, height: 48 }); texture.name = name; return texture; };

describe('a far version\'s picture of its six sides is never re-encoded lossily (#5747)', () => {
  afterEach(() => { delete globalThis.document; });

  it('an ordinary opaque colour map is marked for JPEG, and the far picture read back from a file is left as it is', () => {
    stubOpaqueCanvas();
    const ordinary = loadedTexture('wood');
    const sides = loadedTexture(FAR_DETAIL_TEXTURE_NAME);
    const scene = new THREE.Group();
    scene.add(meshWith(ordinary), meshWith(sides));
    expect(markOpaqueColourMapsAsJpeg(scene)).toBe(1);
    expect(ordinary.userData.mimeType).toBe('image/jpeg');
    expect(sides.userData.mimeType).toBeUndefined();
  });
});
