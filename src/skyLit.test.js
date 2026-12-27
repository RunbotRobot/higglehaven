// #5767: one rule for which surfaces the world gives its sky to, read by the world and by the maker of far versions.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { METAL_THRESHOLD, SKY_LIT_KEY, reflectsSky } from './skyLit.js';
import { isMetalMaterial } from './world/productEnvironment.js';
import { buildModelTiersSync } from './modelTiers.js';

describe('which surfaces reflect the sky', () => {
  it('a scalar metalness above a little, a metalness map with a factor above zero, or a far version marked as made from one', () => {
    expect(reflectsSky(null)).toBe(false);
    expect(reflectsSky({ metalness: METAL_THRESHOLD })).toBe(false);
    expect(reflectsSky({ metalness: METAL_THRESHOLD + 0.01 })).toBe(true);
    expect(reflectsSky({ metalness: 1, metalnessMap: {} })).toBe(true);
    expect(reflectsSky({ metalness: 0, metalnessMap: {} })).toBe(false);
    expect(reflectsSky({ metalness: 0, userData: { [SKY_LIT_KEY]: true } })).toBe(true);
    expect(reflectsSky({ metalness: 0, userData: {} })).toBe(false);
  });
  it('the world asks the same rule', () => {
    const marked = new THREE.MeshStandardMaterial({ metalness: 0 });
    marked.userData[SKY_LIT_KEY] = true;
    expect(isMetalMaterial(marked)).toBe(true);
    expect(isMetalMaterial(new THREE.MeshStandardMaterial({ metalness: 0 }))).toBe(false);
    expect(isMetalMaterial(new THREE.MeshLambertMaterial())).toBe(false);
  });
});

describe('a far version made from a metal model', () => {
  // A model file keeps a material's userData as glTF `extras` and three.js reads it back; the tool's --through-file run
  // (scripts/render-model-tiers.mjs, in a browser, where a file can be written) is the check of that round trip.
  it('carries its metalness, its roughness and the mark the world reads', () => {
    const material = new THREE.MeshStandardMaterial({ color: 0x808080, metalness: 1, roughness: 0.3 });
    const model = new THREE.Group();
    model.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material));
    const { far } = buildModelTiersSync(model);
    expect(far.sharesFullModel).toBe(false);
    let farMaterial = null;
    far.object.traverse((child) => { if (child.isMesh) farMaterial = child.material; });
    expect(farMaterial.metalness).toBe(1);
    expect(farMaterial.roughness).toBe(0.5);
    expect(farMaterial.userData).toEqual({ [SKY_LIT_KEY]: true });
    expect(isMetalMaterial(farMaterial)).toBe(true);
  });
});
