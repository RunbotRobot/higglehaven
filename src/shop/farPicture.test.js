import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { FAR_DETAIL_TEXTURE_NAME } from '../modelTiers.js';
import { partsCarrySidesPicture, objectCarriesSidesPicture, setFarPictured } from './farPicture.js';

function texture(name) {
  const map = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  map.name = name;
  return map;
}
const pictured = () => new THREE.MeshStandardMaterial({ map: texture(FAR_DETAIL_TEXTURE_NAME) });
const flat = () => new THREE.MeshStandardMaterial({ vertexColors: true });
const part = (material) => ({ geometry: new THREE.BufferGeometry(), material });

describe('a far version that carries its sides\' picture (#5845)', () => {
  it('is known by the picture\'s name on a part\'s material, and by nothing else', () => {
    expect(partsCarrySidesPicture([part(pictured())])).toBe(true);
    expect(partsCarrySidesPicture([part(flat())])).toBe(false);
    // Some other texture (a model light enough to be its own far version keeps its own) is not the picture.
    expect(partsCarrySidesPicture([part(new THREE.MeshStandardMaterial({ map: texture('wood') }))])).toBe(false);
    expect(partsCarrySidesPicture([part([flat(), pictured()])])).toBe(true);
    expect(partsCarrySidesPicture([])).toBe(false);
    expect(partsCarrySidesPicture(undefined)).toBe(false);
  });

  it('is found on a far version attached to one placed model', () => {
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BufferGeometry(), pictured()));
    expect(objectCarriesSidesPicture(group)).toBe(true);
    const plain = new THREE.Group();
    plain.add(new THREE.Mesh(new THREE.BufferGeometry(), flat()));
    expect(objectCarriesSidesPicture(plain)).toBe(false);
    expect(objectCarriesSidesPicture(null)).toBe(false);
  });
});

describe('a set is judged at a lone product\'s sizes only when every far version it can show carries the picture (#5845)', () => {
  const member = (state, far) => ({ state, far });
  const stateOf = (m) => m.state;
  const farOf = (m) => m.far;
  const isPictured = (far) => far === 'pictured';

  it('every member ready and pictured: yes', () => {
    expect(setFarPictured([member('ready', 'pictured'), member('ready', 'pictured')], stateOf, farOf, isPictured)).toBe(true);
  });
  it('one flat far version among them: no', () => {
    expect(setFarPictured([member('ready', 'pictured'), member('ready', 'flat')], stateOf, farOf, isPictured)).toBe(false);
  });
  it('versions not asked for yet, or still loading: no, until they are in', () => {
    expect(setFarPictured([member('ready', 'pictured'), member(undefined, null)], stateOf, farOf, isPictured)).toBe(false);
    expect(setFarPictured([member('loading', null), member('ready', 'pictured')], stateOf, farOf, isPictured)).toBe(false);
  });
  it('a product with no reduced versions, or with no far version, never shows one and does not count', () => {
    expect(setFarPictured([member('none', null), member('ready', 'pictured')], stateOf, farOf, isPictured)).toBe(true);
    expect(setFarPictured([member('ready', null), member('ready', 'pictured')], stateOf, farOf, isPictured)).toBe(true);
  });
});
